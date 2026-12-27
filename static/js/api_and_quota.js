/* Tanuki — API client, account/tier feature gating, AI provider resolution, quota meters, and user UI sync. */

import { CURRENT_SCHEMA_VERSION, DRIVE_DATA_FILENAME, DRIVE_FOLDER_NAME } from "../storage.js";
import { CURRENT_METADATA_VERSION } from "../wardrobe_utils.js";
import {
  $,
  $$,
  AI_PROVIDER_META,
  DEFAULT_COMFORT_TEMP_MAX_F,
  DEFAULT_COMFORT_TEMP_MIN_F,
  actions,
  esc,
  getLegacyPref,
  isAdminOrDeveloper,
  recordSessionError,
  sessionErrorLog,
  state,
  toast,
  updateSystemErrorBadge,
} from "./state.js";
import { syncShopCheckScanStatus } from "./calendar_and_shopcheck.js";
import {
  isItemOutdated,
  normalizeAboutMe,
  renderStylistAboutMeBar,
  syncComfortRangeUI,
  updateSkinDepthSwatch,
} from "./color_and_items.js";
import { applyAppearanceSettings, shrinkDataUrlForScan } from "./image_processing.js";
import { updateStorageIndicators } from "./storage_sync.js";
import { renderSavedPieceIdeas } from "./stylist_and_explore.js";
import { renderStagedItems } from "./upload_scan.js";
import { setSettingsTab } from "./wardrobe_view.js";

export { isAdminOrDeveloper } from "./state.js";

/**
 * Checks whether a named feature flag is enabled for the active user account.
 * @param {string} featureKey - Feature flag key to test.
 * @returns {boolean} `true` if enabled or if the user is an admin/developer.
 */
export function hasFeature(featureKey) {
  if (isAdminOrDeveloper()) return true;
  return Boolean(state.access?.features?.[featureKey]);
}

/**
 * Sends a JSON API request to the backend with auth/tier headers, error logging, and response parsing.
 * @param {string} path - API route path (e.g., `"/api/scan"`).
 * @param {RequestInit} [options={}] - Fetch options including method, headers, and body.
 * @returns {Promise<Object>} Parsed JSON response payload.
 */
export async function api(path, options = {}) {
  const devOverride = isAdminOrDeveloper() ? getLegacyPref(localStorage, "tanuki_dev_tier_override") : null;
  const accessToken = state.gdrive?.accessToken;
  const headers = {
    "Content-Type": "application/json",
    ...(state.access?.email ? { "X-Tanuki-User-Email": state.access.email } : {}),
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    ...(devOverride === "0" || devOverride === "1" || devOverride === "2" || devOverride === "3"
      ? { "X-Tanuki-Dev-Tier": devOverride }
      : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(path, {
    ...options,
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const statusHint =
      res.status === 413
        ? "Request payload was too large (413)."
        : res.status === 503
        ? "Service temporarily unavailable (503) — please retry in a moment."
        : `Request failed (${res.status})`;
    const errMsg = data.error || statusHint;
    recordSessionError({
      kind: "api",
      label: `API ${res.status}`,
      route: path,
      status: res.status,
      message: errMsg,
      detail: JSON.stringify(data, null, 2),
    });
    throw new Error(errMsg);
  }
  return data;
}

/**
 * Verifies account access tier, feature flags, and developer status with `/api/access/check`.
 * @param {string} email - User email address to verify.
 * @returns {Promise<Object>} Access payload returned by the backend.
 */
export async function verifyAccountAccess(email) {
  const clean = String(email || "").trim().toLowerCase();
  const res = await fetch("/api/access/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: clean }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.allowed) {
    return {
      allowed: false,
      email: clean,
      is_developer: false,
      role: "blocked",
      features: {},
      error: data.error || "This account is not on the allowlist.",
    };
  }
  return data;
}

/**
 * Runs a live backend and storage health check and renders diagnostic status tiles for admins/developers.
 * @returns {Promise<void>}
 */
export async function runSystemHealthCheck() {
  if (!isAdminOrDeveloper()) return;
  const grid = $("#system-health-grid");
  if (!grid) return;
  const started = performance.now();
  let apiStatus = "Checking…";
  let apiOk = false;
  let latencyMs = null;
  let healthJson = null;
  try {
    const resp = await fetch("/api/health", { cache: "no-store" });
    latencyMs = Math.round(performance.now() - started);
    healthJson = await resp.json().catch(() => ({}));
    apiOk = resp.ok;
    apiStatus = resp.ok ? `OK (${resp.status}) · ${latencyMs} ms` : `HTTP ${resp.status}`;
  } catch (err) {
    latencyMs = Math.round(performance.now() - started);
    apiStatus = `Unreachable (${err?.message || "network error"})`;
    recordSessionError({
      kind: "api",
      label: "Health Check Failed",
      route: "/api/health",
      message: err?.message || "Could not reach /api/health",
      detail: err?.stack || "",
    });
  }

  const staleCount = state.wardrobe.filter(isItemOutdated).length;
  const storagePath =
    state.storageMode === "gdrive"
      ? state.gdrive?.getStorageDisplayPath?.() || `${DRIVE_FOLDER_NAME}/${DRIVE_DATA_FILENAME}`
      : "IndexedDB (Local Browser)";
  const hasFreeKey = Boolean(state.serverConfig?.has_server_free_vision_key);
  const hasPaidKey = Boolean(state.serverConfig?.has_server_paid_image_key);
  const hasOpenAi = Boolean(state.serverConfig?.has_server_openai_key);
  const hasClaude = Boolean(state.serverConfig?.has_server_claude_key);
  const tiles = [
    { label: "API Health", value: apiStatus, tone: apiOk ? "ok" : "warn" },
    { label: "Storage", value: storagePath, tone: state.storageMode === "gdrive" && state.gdrive?.hasLegacyNames ? "warn" : "ok" },
    { label: "Versions", value: `Schema v${CURRENT_SCHEMA_VERSION} · Meta v${CURRENT_METADATA_VERSION}`, tone: "neutral" },
    { label: "Closet", value: `${state.wardrobe.length} items · ${staleCount} stale`, tone: staleCount > 0 ? "warn" : "ok" },
    { label: "Free Vision Key", value: hasFreeKey ? "Configured" : "Not set", tone: hasFreeKey ? "ok" : "warn" },
    { label: "Paid Image Key", value: hasPaidKey ? "Configured" : "Not set", tone: hasPaidKey ? "ok" : "warn" },
    { label: "OpenAI / Claude Keys", value: `${hasOpenAi ? "OpenAI ✓" : "OpenAI —"} · ${hasClaude ? "Claude ✓" : "Claude —"}`, tone: "neutral" },
    { label: "Session Errors", value: `${sessionErrorLog.length} captured`, tone: sessionErrorLog.length > 0 ? "warn" : "ok" },
  ];
  if (healthJson?.runtime) {
    tiles.push({ label: "Backend Runtime", value: String(healthJson.runtime), tone: "neutral" });
  }
  grid.innerHTML = tiles
    .map(
      (t) => `<div class="system-health-card is-${t.tone}">
        <span class="system-health-label">${esc(t.label)}</span>
        <strong class="system-health-value">${esc(t.value)}</strong>
      </div>`
    )
    .join("");
}

/**
 * Reads the active developer tier override from local storage when signed in as an admin/developer.
 * @returns {number|null} Overridden tier number (`0`–`3`), or `null` when no override is active.
 */
export function getDevTierOverride() {
  if (!isAdminOrDeveloper()) return null;
  const raw = getLegacyPref(localStorage, "tanuki_dev_tier_override");
  return raw === "0" ? 0 : raw === "1" ? 1 : raw === "2" ? 2 : 3;
}

/**
 * Checks whether the current user has access to the Fashion Trends / Explore feature.
 * @returns {boolean} `true` if fashion trends access is granted.
 */
export function hasFashionTrendsAccess() {
  if (isAdminOrDeveloper()) return getDevTierOverride() >= 1;
  return Boolean(state.access?.features?.fashion_trends ?? !state.access?.is_guest);
}

/**
 * Checks whether the current user has access to the AI Trip Planner feature.
 * @returns {boolean} `true` if trip planner access is granted.
 */
export function hasTripPlannerAccess() {
  if (isAdminOrDeveloper()) return getDevTierOverride() >= 2;
  return Boolean(state.access?.features?.trip_planner);
}

/**
 * Checks whether the current user has access to the Closet Piece Suggester feature.
 * @returns {boolean} `true` if piece suggester access is granted.
 */
export function hasPieceSuggesterAccess() {
  if (isAdminOrDeveloper()) return getDevTierOverride() >= 2;
  return Boolean(state.access?.features?.piece_suggester);
}

/**
 * Checks whether the current user is permitted to use the host/owner-managed AI API keys.
 * @returns {boolean} `true` if owner AI key access is granted.
 */
export function hasOwnerAiKeyAccess() {
  if (isAdminOrDeveloper()) return getDevTierOverride() >= 2;
  return Boolean(state.access?.features?.owner_ai_key);
}

/**
 * Checks whether the current user has unlimited (uncapped) AI usage privileges.
 * @returns {boolean} `true` if unlimited AI access is granted.
 */
export function hasUnlimitedAiAccess() {
  if (isAdminOrDeveloper()) return getDevTierOverride() >= 3;
  return Boolean(state.access?.features?.unlimited_ai);
}

/**
 * Checks whether the server is configured with a free vision/text AI key.
 * @returns {boolean} `true` if a server free vision key is available.
 */
export function hasServerFreeVisionKey() {
  return Boolean(state.serverConfig?.has_server_free_vision_key);
}

/**
 * Checks whether the server is configured with a paid image-generation AI key.
 * @returns {boolean} `true` if a server paid image key is available.
 */
export function hasServerPaidImageKey() {
  return Boolean(state.serverConfig?.has_server_paid_image_key);
}

/**
 * Lists AI providers configured on the backend server environment.
 * @returns {string[]} Array of configured provider identifiers (`"gemini"`, `"openai"`, `"claude"`).
 */
export function getConfiguredServerProviders() {
  return ["gemini", "openai", "claude"].filter((p) => Boolean(state.serverConfig?.[`has_server_${p}_key`]));
}

/**
 * Lists server-configured AI providers available to the current user based on owner-key access.
 * @returns {string[]} Array of usable server provider identifiers.
 */
export function getServerAiProviders() {
  if (!hasOwnerAiKeyAccess()) return [];
  return hasServerFreeVisionKey() ? ["gemini"] : [];
}

/**
 * Returns the user's configured scan photo processing mode (`"original"`, `"free-cutout"`, or `"ai-studio"`).
 * @returns {string} Active scan photo mode.
 */
export function getScanPhotoMode() {
  const mode = state.settings?.scan_photo_mode;
  return ["free-cutout", "ai-studio", "original"].includes(mode) ? mode : "free-cutout";
}

/**
 * Retrieves the user's stored personal API key for a given AI provider.
 * @param {string} provider - Provider identifier (`"gemini"`, `"openai"`, or `"claude"`).
 * @returns {string} Trimmed API key string, or empty string if unset.
 */
export function getProviderKey(provider) {
  if (state.access?.is_guest) return "";
  const meta = AI_PROVIDER_META[provider];
  if (!meta) return "";
  return String(state.settings[meta.keyField] || "").trim();
}

/**
 * Retrieves the user's stored personal Google Gemini API key.
 * @returns {string} Trimmed Gemini API key, or empty string if unset.
 */
export function getUserGeminiKey() {
  return getProviderKey("gemini");
}

/**
 * Lists AI providers for which the user has connected a personal API key.
 * @returns {string[]} Array of connected provider identifiers.
 */
export function getConnectedProviders() {
  return ["gemini", "openai", "claude"].filter((p) => Boolean(getProviderKey(p)));
}

/**
 * Resolves the active text/vision AI provider and key source (`"user"`, `"owner"`, or `"none"`).
 * @returns {{provider: string|null, source: string}} Active text provider resolution.
 */
export function getActiveTextProvider() {
  const pref = String(state.settings.ai_provider || "auto").toLowerCase();
  if (AI_PROVIDER_META[pref] && getProviderKey(pref)) {
    return { provider: pref, key: getProviderKey(pref), label: AI_PROVIDER_META[pref].shortName };
  }
  for (const p of ["gemini", "openai", "claude"]) {
    const key = getProviderKey(p);
    if (key) return { provider: p, key, label: AI_PROVIDER_META[p].shortName };
  }
  return { provider: "", key: "", label: "" };
}

/**
 * Resolves the active image-generation AI provider and key source (`"user"`, `"owner"`, or `"none"`).
 * @returns {{provider: string|null, source: string}} Active image provider resolution.
 */
export function getActiveImageProvider() {
  const prefImg = String(state.settings.image_provider || "auto").toLowerCase();
  if (["openai", "gemini"].includes(prefImg) && getProviderKey(prefImg)) {
    return { provider: prefImg, key: getProviderKey(prefImg), label: AI_PROVIDER_META[prefImg].shortName };
  }
  const prefTxt = String(state.settings.ai_provider || "auto").toLowerCase();
  if (["openai", "gemini"].includes(prefTxt) && getProviderKey(prefTxt)) {
    return { provider: prefTxt, key: getProviderKey(prefTxt), label: AI_PROVIDER_META[prefTxt].shortName };
  }
  if (getProviderKey("openai")) {
    return { provider: "openai", key: getProviderKey("openai"), label: AI_PROVIDER_META.openai.shortName };
  }
  if (getProviderKey("gemini")) {
    return { provider: "gemini", key: getProviderKey("gemini"), label: AI_PROVIDER_META.gemini.shortName };
  }
  return { provider: "", key: "", label: "" };
}

/**
 * Checks whether any usable text/vision AI provider is available (personal or owner key).
 * @returns {boolean} `true` if text/vision AI is available.
 */
export function hasEffectiveTextAi() {
  return Boolean(getActiveTextProvider().key) || getServerAiProviders().length > 0;
}

/**
 * Checks whether any usable image-generation AI provider is available for studio photos or try-on.
 * @returns {boolean} `true` if image-generation AI is available.
 */
export function hasEffectiveImageAi() {
  return (
    Boolean(getActiveImageProvider().key) ||
    (hasOwnerAiKeyAccess() && hasServerPaidImageKey())
  );
}

/**
 * Checks whether text/vision AI calls are currently using the owner-managed server key.
 * @returns {boolean} `true` when using the owner key for text/vision.
 */
export function isUsingOwnerKeyForText() {
  return (
    !getActiveTextProvider().key &&
    hasOwnerAiKeyAccess() &&
    hasServerFreeVisionKey()
  );
}

/**
 * Checks whether image-generation AI calls are currently using the owner-managed server key.
 * @returns {boolean} `true` when using the owner key for image generation.
 */
export function isUsingOwnerKeyForImage() {
  return (
    !getActiveImageProvider().key &&
    hasOwnerAiKeyAccess() &&
    hasServerPaidImageKey()
  );
}

/**
 * Builds concise UI label and detail strings describing the active owner-managed AI key tier.
 * @returns {{label: string, detail: string}} Formatted badge label and explanatory detail.
 */
export function getOwnerKeyLabelParts() {
  const freeVision = hasServerFreeVisionKey();
  const paidImg = hasServerPaidImageKey();
  const paidImgProviders = [
    state.serverConfig?.has_server_openai_key ? "OpenAI" : "",
    state.serverConfig?.has_server_gemini_key ? "Gemini" : "",
  ]
    .filter(Boolean)
    .join(" / ");
  return {
    freeVision,
    paidImg,
    paidImgLabel: paidImg ? `Paid Studio Image Key${paidImgProviders ? ` (${paidImgProviders})` : ""}` : "",
  };
}

/**
 * Merges a freshly returned quota payload into application state and refreshes quota UI meters.
 * @param {Object} quota - Quota object returned by backend API responses.
 * @returns {void}
 */
export function applyQuotaUpdate(quota) {
  if (quota && typeof quota === "object") {
    state.quota = quota;
    renderQuotaMeters();
  }
}

/**
 * Formats an ISO UTC quota reset timestamp into a concise local date/time label.
 * @param {string} resetsAtUtc - ISO-8601 UTC timestamp string.
 * @returns {string} Human-readable local date/time string, or empty string on parse failure.
 */
export function formatQuotaResetUtc(resetsAtUtc) {
  if (!resetsAtUtc) return "Resets Mon 00:00 UTC";
  const d = new Date(resetsAtUtc);
  if (Number.isNaN(d.getTime())) return "Resets Mon 00:00 UTC";
  const datePart = d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return `Resets Mon 00:00 UTC (${datePart})`;
}

/**
 * Renders owner-key scan/image quota progress meters across Account, Upload, and Explore views.
 * @returns {void}
 */
export function renderQuotaMeters() {
  const containers = [$("#upload-quota-meter"), $("#account-quota-box")].filter(Boolean);
  if (!containers.length) return;
  const isGuest = Boolean(state.access?.is_guest);
  const isDev = isAdminOrDeveloper();
  const isSignedIn = Boolean(state.access?.allowed || isGuest);
  if (!isSignedIn) {
    containers.forEach((el) => {
      el.classList.add("hidden");
      el.innerHTML = "";
    });
    return;
  }
  const effectiveTier = isGuest ? 0 : isDev ? getDevTierOverride() : Number(state.access?.tier ?? 1);
  const unlimited = hasUnlimitedAiAccess();
  const { freeVision, paidImg } = getOwnerKeyLabelParts();
  const q = state.quota;
  const scanLimit = Number(q?.scan_limit ?? state.serverConfig?.owner_weekly_scan_limit ?? 100) || 100;
  const imageLimit = Number(q?.image_limit ?? state.serverConfig?.owner_weekly_image_limit ?? 100) || 100;
  const scansUsed = Math.max(0, Number(q?.scans_used ?? 0));
  const imagesUsed = Math.max(0, Number(q?.images_used ?? 0));
  const scansRemaining = Math.max(0, Number(q?.scans_remaining ?? scanLimit - scansUsed));
  const imagesRemaining = Math.max(0, Number(q?.images_remaining ?? imageLimit - imagesUsed));
  const kvTag = q && q.kv_backed === false ? " · Memory counter" : "";
  const resetText = `${formatQuotaResetUtc(q?.resets_at_utc)}${kvTag}`;
  const paidSpendLimitCents = Math.max(
    1,
    Number(q?.paid_spend_limit_cents ?? state.serverConfig?.owner_paid_spend_limit_cents ?? 1000)
  );
  const paidSpendCents = Math.max(0, Number(q?.paid_spend_cents ?? 0));
  const paidSpendRemainingCents = Math.max(
    0,
    Number(q?.paid_spend_remaining_cents ?? paidSpendLimitCents - paidSpendCents)
  );
  const paidSpendUsd =
    typeof q?.paid_spend_usd === "string" && q.paid_spend_usd
      ? q.paid_spend_usd
      : (paidSpendCents / 100).toFixed(2);
  const paidSpendLimitUsd =
    typeof q?.paid_spend_limit_usd === "string" && q.paid_spend_limit_usd
      ? q.paid_spend_limit_usd
      : typeof state.serverConfig?.owner_paid_spend_limit_usd === "string" && state.serverConfig.owner_paid_spend_limit_usd
      ? state.serverConfig.owner_paid_spend_limit_usd
      : (paidSpendLimitCents / 100).toFixed(2);
  const paidSpendRemainingUsd = (paidSpendRemainingCents / 100).toFixed(2);
  const paidSpendCapReached = Boolean(q?.paid_spend_cap_reached) || paidSpendCents >= paidSpendLimitCents;

  const keyPillsHtml = `
    <div class="quota-key-pills">
      <span class="quota-key-pill ${freeVision ? "is-ready" : "is-missing"}">${freeVision ? "✓" : "○"} Free Vision Key ($0)</span>
      <span class="quota-key-pill ${paidImg ? "is-ready" : "is-missing"}">${paidImg ? "✓" : "○"} Paid Studio Image Key</span>
    </div>
  `;

  let html = "";
  if (unlimited) {
    html = `
      <div class="quota-meter-head">
        <span class="quota-meter-title">✓ Admin Account — No Quotas</span>
        <span class="quota-meter-reset">Tier 3 · Admin</span>
      </div>
      <div class="quota-meter-row">
        <strong>Unlimited AI scans &amp; studio photos</strong>
        <span>No weekly limits</span>
      </div>
      ${keyPillsHtml}
    `;
  } else if (effectiveTier === 2) {
    const scanPct = Math.min(100, scanLimit > 0 ? Math.round((scansUsed / scanLimit) * 100) : 0);
    const imgPct = Math.min(100, imageLimit > 0 ? Math.round((imagesUsed / imageLimit) * 100) : 0);
    const spendPct = Math.min(100, Math.round((paidSpendCents / paidSpendLimitCents) * 100));
    const scanBarCls = scanPct >= 100 ? "is-full" : scanPct >= 80 ? "is-warn" : "";
    const imgBarCls = imgPct >= 100 ? "is-full" : imgPct >= 80 ? "is-warn" : "";
    const spendBarCls = paidSpendCapReached || spendPct >= 100 ? "is-full" : spendPct >= 80 ? "is-warn" : "";
    html = `
      <div class="quota-meter-head">
        <span class="quota-meter-title">Weekly Owner AI Quota (Tier 2 · Paid)</span>
        <span class="quota-meter-reset">${esc(resetText)}</span>
      </div>
      <div class="quota-meter-grid">
        <div class="quota-meter-item">
          <div class="quota-meter-row">
            <strong>Weekly AI Scans</strong>
            <span>${scansUsed} / ${scanLimit} (${scansRemaining} left)</span>
          </div>
          <div class="quota-bar-track" role="progressbar" aria-valuenow="${scansUsed}" aria-valuemin="0" aria-valuemax="${scanLimit}" aria-label="Weekly AI Scans used">
            <div class="quota-bar-fill ${scanBarCls}" style="width:${scanPct}%"></div>
          </div>
        </div>
        <div class="quota-meter-item">
          <div class="quota-meter-row">
            <strong>Weekly Studio Photos</strong>
            <span>${imagesUsed} / ${imageLimit} (${imagesRemaining} left)</span>
          </div>
          <div class="quota-bar-track" role="progressbar" aria-valuenow="${imagesUsed}" aria-valuemin="0" aria-valuemax="${imageLimit}" aria-label="Weekly Studio Photos used">
            <div class="quota-bar-fill ${imgBarCls}" style="width:${imgPct}%"></div>
          </div>
        </div>
        <div class="quota-meter-item">
          <div class="quota-meter-row">
            <strong>Paid Studio Budget (Lifetime Cap)</strong>
            <span>$${esc(paidSpendUsd)} / $${esc(paidSpendLimitUsd)} (${paidSpendCapReached ? "Cap reached" : `$${esc(paidSpendRemainingUsd)} left`})</span>
          </div>
          <div class="quota-bar-track" role="progressbar" aria-valuenow="${paidSpendCents}" aria-valuemin="0" aria-valuemax="${paidSpendLimitCents}" aria-label="Paid Studio Budget used">
            <div class="quota-bar-fill ${spendBarCls}" style="width:${spendPct}%"></div>
          </div>
        </div>
      </div>
      ${keyPillsHtml}
      <p class="quota-meter-note">Estimated owner-key spend — hard-capped at $${esc(paidSpendLimitUsd)} (Admin unlimited, BYOK unthrottled). Google Cloud Billing balances can't be read directly from an API key, so this tracks estimated server-side spend (~$0.04 Gemini 1K / ~$0.02–$0.05 OpenAI). Local cutouts &amp; $0 Free Vision scans keep working after the cap.</p>
    `;
  } else {
    html = `
      <div class="quota-meter-head">
        <span class="quota-meter-title">Owner AI Keys Locked (${effectiveTier === 0 ? "Tier 0 · Guest" : "Tier 1 · Free"})</span>
        <span class="quota-meter-reset">Local &amp; Cutout Unlimited</span>
      </div>
      <p class="quota-meter-note">Owner AI keys are reserved for Paid &amp; Admin tiers. <strong>Local Smart Scan</strong> and <strong>$0 Free Browser Cutout</strong> are unlimited${
        effectiveTier === 0
          ? ". Sign in with an allowlisted Google account to add a personal API key with zero site throttling."
          : ", and adding a personal Gemini, OpenAI, or Claude API key in Settings unlocks AI with zero site throttling."
      }</p>
    `;
  }

  containers.forEach((el) => {
    el.innerHTML = html;
    el.classList.remove("hidden");
  });
}

/**
 * Fetches the current user's live weekly AI quota status from `/api/quota` and refreshes UI meters.
 * @returns {Promise<Object|null>} Quota payload, or `null` if unavailable or failed.
 */
export async function loadUserQuota() {
  if (!state.access?.email && !state.access?.is_guest) return null;
  try {
    const data = await api("/api/quota");
    if (data && typeof data === "object") {
      state.quota = data;
      if (typeof data.has_server_free_vision_key === "boolean") {
        state.serverConfig.has_server_free_vision_key = data.has_server_free_vision_key;
      }
      if (typeof data.has_server_paid_image_key === "boolean") {
        state.serverConfig.has_server_paid_image_key = data.has_server_paid_image_key;
      }
      renderQuotaMeters();
      return data;
    }
  } catch {
    renderQuotaMeters();
  }
  return null;
}

/**
 * Renders the developer/admin AI usage and spend breakdown table inside the Developer settings card.
 * @returns {void}
 */
export function renderAdminUsage() {
  const summaryEl = $("#admin-usage-summary");
  const wrapEl = $("#admin-usage-table-wrap");
  if (!summaryEl || !wrapEl) return;
  const data = state.adminUsage;
  if (!data) {
    summaryEl.innerHTML = "";
    wrapEl.innerHTML = `<p class="admin-usage-empty">No usage snapshot loaded yet. Click ↻ Refresh to fetch this week's stats.</p>`;
    return;
  }
  const scanLimit = Number(data.scan_limit ?? 100);
  const imageLimit = Number(data.image_limit ?? 100);
  const spendLimitUsd = data.paid_spend_limit_usd || "10.00";
  const totalSpendUsd = data.total_spend_usd || "0.00";
  summaryEl.innerHTML = [
    `<span class="stat-pill">Week: <strong>${esc(data.week_key || "—")}</strong></span>`,
    `<span class="stat-pill">Scans: <strong>${Number(data.total_scans ?? 0)}</strong></span>`,
    `<span class="stat-pill">Studio Photos: <strong>${Number(data.total_images ?? 0)}</strong></span>`,
    `<span class="stat-pill">Est. Spend: <strong>$${esc(totalSpendUsd)}</strong></span>`,
    `<span class="stat-pill">Free-Tier 429s: <strong>${Number(data.total_free_tier_hits ?? 0)}</strong></span>`,
    `<span class="stat-pill">Paid Cap: <strong>${scanLimit}/${imageLimit} wk · $${esc(spendLimitUsd)} cap</strong></span>`,
    `<span class="stat-pill">Store: <strong>${data.kv_backed ? "Cloudflare KV" : "Memory"}</strong></span>`,
  ].join("");

  const users = Array.isArray(data.users) ? data.users : [];
  if (!users.length) {
    wrapEl.innerHTML = `<p class="admin-usage-empty">No AI usage recorded for ${esc(data.week_key || "this week")} yet.</p>`;
    return;
  }
  const rowsHtml = users
    .map((u) => {
      const updatedStr = u.updated_at ? new Date(u.updated_at).toLocaleString() : "—";
      const tierLabel = `T${Number(u.tier ?? 0)} · ${u.role || "user"}`;
      const userSpendUsd = u.paid_spend_usd || ((Number(u.paid_spend_cents ?? 0) || 0) / 100).toFixed(2);
      return `
        <tr>
          <td>${esc(u.email || "unknown")}</td>
          <td>${esc(tierLabel)}</td>
          <td>${Number(u.scans_used ?? 0)}</td>
          <td>${Number(u.images_used ?? 0)}</td>
          <td>$${esc(userSpendUsd)}</td>
          <td>${Number(u.free_tier_hits ?? 0)}</td>
          <td>${esc(updatedStr)}</td>
          <td>
            <div class="admin-row-actions">
              <button type="button" class="btn btn-secondary btn-sm admin-row-reset-btn" data-admin-reset-email="${esc(u.email || "")}">Reset</button>
              <button type="button" class="btn btn-danger btn-sm admin-row-reset-btn" data-admin-reset-spend-email="${esc(u.email || "")}">Reset Spend</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
  wrapEl.innerHTML = `
    <table class="admin-usage-table" aria-label="All users weekly AI usage">
      <thead>
        <tr>
          <th>Email</th>
          <th>Tier</th>
          <th>Scans</th>
          <th>Studio Photos</th>
          <th>Est. Spend</th>
          <th>Free-Tier 429s</th>
          <th>Updated</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

/**
 * Fetches global per-user AI usage metrics from `/api/admin/usage` for admin/developer inspection.
 * @returns {Promise<Object|null>} Admin usage payload, or `null` if unauthorized or failed.
 */
export async function loadAdminUsage() {
  if (!isAdminOrDeveloper()) return null;
  const wrapEl = $("#admin-usage-table-wrap");
  try {
    const data = await api("/api/admin/usage", {
      headers: { "X-Tanuki-Dev-Tier": "3" },
    });
    state.adminUsage = data;
    renderAdminUsage();
    return data;
  } catch (err) {
    if (wrapEl) {
      wrapEl.innerHTML = `<p class="admin-usage-empty">Could not load usage: ${esc(err?.message || "request failed")}</p>`;
    }
    return null;
  }
}

/**
 * Resets a specific user's weekly scan/image quota (and optionally monthly spend) via `/api/admin/usage/reset`.
 * @param {string} email - Target user email address.
 * @param {boolean} [resetSpend=false] - Whether to also reset the monthly spend counter.
 * @returns {Promise<void>}
 */
export async function resetAdminUserQuota(email, resetSpend = false) {
  const target = String(email || "").trim().toLowerCase();
  if (!target || !isAdminOrDeveloper()) return;
  try {
    await api("/api/admin/usage/reset", {
      method: "POST",
      headers: { "X-Tanuki-Dev-Tier": "3" },
      body: JSON.stringify({ email: target, reset_spend: Boolean(resetSpend) }),
    });
    await Promise.all([loadUserQuota(), loadAdminUsage()]);
    toast(
      resetSpend
        ? `Reset weekly counter and lifetime est. spend for ${target}.`
        : `Reset weekly AI counter for ${target}.`
    );
  } catch (err) {
    toast(`Could not reset counter: ${err?.message || "request failed"}`, true);
  }
}

/**
 * Checks whether any AI provider (personal or owner key) is active for text/vision tasks.
 * @returns {boolean} `true` if any AI provider is active.
 */
export function isAnyAiActive() {
  return hasEffectiveTextAi();
}

/**
 * Checks whether AI is currently active (compatibility wrapper around `hasEffectiveTextAi`).
 * @returns {boolean} `true` if text/vision AI is active.
 */
export function isGeminiAiActive() {
  return isAnyAiActive();
}

/**
 * Constructs the AI provider preference and personal key fields payload sent to AI backend endpoints.
 * @returns {Object} Request payload containing active provider preferences and any user-supplied API keys.
 */
export function getAiPayload() {
  return {
    ai_provider: String(state.settings.ai_provider || "auto"),
    image_provider: String(state.settings.image_provider || "auto"),
    gemini_api_key: getProviderKey("gemini"),
    openai_api_key: getProviderKey("openai"),
    claude_api_key: getProviderKey("claude"),
  };
}

/**
 * Validates an AI provider API key against `/api/verify-key` while updating modal error and submit button state.
 * @param {string} provider - Provider identifier (`"gemini"`, `"openai"`, or `"claude"`).
 * @param {string} keyVal - Candidate API key entered by the user.
 * @param {HTMLElement|null} errorEl - Inline error display element.
 * @param {HTMLButtonElement|null} submitBtn - Submit button to disable during verification.
 * @param {string} idleLabel - Default button text to restore after verification completes.
 * @returns {Promise<boolean>} `true` if the key passed server validation.
 */
export async function verifyProviderKeyBeforeSave(provider, keyVal, errorEl, submitBtn, idleLabel) {
  if (errorEl) {
    errorEl.textContent = "";
    errorEl.classList.add("hidden");
  }
  if (!keyVal) return true;
  const provName = AI_PROVIDER_META[provider]?.name || "AI";
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = `Verifying ${provName} key...`;
  }
  try {
    await api("/api/ai/verify-key", {
      method: "POST",
      body: JSON.stringify({ provider, api_key: keyVal }),
    });
    return true;
  } catch (err) {
    const msg = err?.message || `Could not verify ${provName} API key.`;
    if (errorEl) {
      errorEl.textContent = msg;
      errorEl.classList.remove("hidden");
    }
    toast(msg, true);
    return false;
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = idleLabel;
    }
  }
}

/**
 * Validates a Google Gemini API key before saving (shorthand wrapper around `verifyProviderKeyBeforeSave`).
 * @param {string} keyVal - Candidate Gemini API key.
 * @param {HTMLElement|null} errorEl - Inline error display element.
 * @param {HTMLButtonElement|null} submitBtn - Submit button to toggle while validating.
 * @param {string} idleLabel - Default submit button label.
 * @returns {Promise<boolean>} `true` if the Gemini key is valid.
 */
export async function verifyGeminiKeyBeforeSave(keyVal, errorEl, submitBtn, idleLabel) {
  return verifyProviderKeyBeforeSave("gemini", keyVal, errorEl, submitBtn, idleLabel);
}

export const lastCheckedKeys = { gemini: "", openai: "", claude: "" };

export const lastFeatureResults = { gemini: null, openai: null, claude: null };

/**
 * Requests an AI-generated clean studio garment photo from `/api/studio-photo` and applies quota updates.
 * @param {Object} [options={}] - Studio photo request options (`sourceDataUrl`, `side`, `itemName`, `category`, `subcategory`, `primaryColor`, `extraContext`).
 * @returns {Promise<Object>} Backend studio photo response containing `image_data` and metadata.
 */
export async function requestStudioPhoto({
  sourceDataUrl,
  side = "front",
  itemName = "",
  category = "",
  subcategory = "",
  primaryColor = "",
  extraContext = "",
} = {}) {
  const refDataUrl = await shrinkDataUrlForScan(sourceDataUrl, 768, 0.85);
  const res = await api("/api/studio-photo", {
    method: "POST",
    body: JSON.stringify({
      image_data: refDataUrl,
      side,
      item_name: itemName,
      category,
      subcategory,
      primary_color: primaryColor,
      extra_context: extraContext,
      ...getAiPayload(),
    }),
  });
  if (res?.quota) {
    applyQuotaUpdate(res.quota);
  }
  if (res.imageUrl) {
    const compactStudio = await shrinkDataUrlForScan(res.imageUrl, 720, 0.86);
    return { ...res, imageUrl: compactStudio };
  }
  return res;
}

/**
 * Synchronizes active highlight state on the scan photo mode selector cards with the current setting.
 * @returns {void}
 */
export function syncPhotoModeCards() {
  const mode = getScanPhotoMode();
  const selectEl = $("#scan-photo-mode");
  if (selectEl && selectEl.value !== mode) {
    selectEl.value = mode;
  }
  $$("[data-photo-mode-card]").forEach((btn) => {
    const active = btn.dataset.photoModeCard === mode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-checked", active ? "true" : "false");
  });
}

/**
 * Updates the Upload view's photo enhancement mode bar, badge copy, and availability notices for the active AI tier.
 * @returns {void}
 */
export function syncStudioPhotoOptionUI() {
  const selectEl = $("#scan-photo-mode");
  const hint = $("#scan-studio-photo-hint");
  const mode = getScanPhotoMode();
  if (selectEl) {
    selectEl.value = mode;
  }
  syncPhotoModeCards();
  if (!hint) return;
  const frontCount = state.stagedItems.length;
  const backCount = state.stagedItems.filter((s) => Boolean(s.back)).length;
  const totalPhotos = frontCount + backCount;

  if (mode === "free-cutout") {
    const countNote = totalPhotos > 0 ? ` Ready for ${totalPhotos} staged photo${totalPhotos === 1 ? "" : "s"} (Front & Back) with no API key.` : " Runs on Front & Back with no API key.";
    hint.textContent = `$0 on-device cutout (RMBG-1.4) · first run downloads ~44 MB once & caches locally.${countNote}`;
    return;
  }
  if (mode === "original") {
    hint.textContent = "$0 — original photos will be kept as-is.";
    return;
  }
  const activeImg = getActiveImageProvider();
  const usingOwnerImg = isUsingOwnerKeyForImage();
  if (!hasEffectiveImageAi()) {
    hint.textContent = getProviderKey("claude")
      ? "Claude does not generate images. Add a Paid Gemini or OpenAI key in Settings — or switch to Free Blank-BG Cutout ($0)."
      : isUsingOwnerKeyForText()
      ? "Owner Free Vision Key ($0) handles scanning only — no Paid Studio Image Key is configured. Add a personal Paid Gemini/OpenAI key or use Free Blank-BG Cutout ($0)."
      : "Requires a Paid Gemini (~$0.034–$0.04/photo), OpenAI (~$0.01–$0.05/photo), or Owner Paid Studio Image Key — or switch to Free Blank-BG Cutout ($0).";
    return;
  }
  if (usingOwnerImg) {
    const { paidImgLabel } = getOwnerKeyLabelParts();
    const quotaNote = hasUnlimitedAiAccess()
      ? " · Admin Unlimited"
      : state.quota && Number.isFinite(Number(state.quota.images_remaining))
      ? ` · ${state.quota.images_remaining}/${state.quota.image_limit ?? 100} left this week`
      : "";
    hint.textContent =
      totalPhotos > 0
        ? `✓ Owner ${paidImgLabel}${quotaNote} ready for ${totalPhotos} staged photo${totalPhotos === 1 ? "" : "s"} (Front & Back).`
        : `✓ Owner ${paidImgLabel}${quotaNote} ready for Front & Back blank-background studio photos.`;
    return;
  }
  const checked = lastFeatureResults[activeImg.provider];
  const isFresh = checked && lastCheckedKeys[activeImg.provider] === activeImg.key;
  if (isFresh && checked.image_gen?.paid_tier_required) {
    hint.textContent = `${activeImg.label} Free Tier detected — enable Paid Tier billing (~$0.034–$0.04/photo) or add an OpenAI key for blank-background studio photos.`;
    return;
  }
  if (totalPhotos > 0) {
    const lo = activeImg.provider === "openai" ? 0.01 : 0.034;
    const hi = activeImg.provider === "openai" ? 0.05 : 0.04;
    const range = `~$${(totalPhotos * lo).toFixed(2)}–$${(totalPhotos * hi).toFixed(2)}`;
    hint.textContent =
      activeImg.provider === "openai"
        ? `Est. ~$0.01–$0.05/photo · ${range} for ${totalPhotos} staged photo${totalPhotos === 1 ? "" : "s"} (OpenAI API credits).`
        : `Est. ~$0.034–$0.04/photo · ${range} for ${totalPhotos} staged photo${totalPhotos === 1 ? "" : "s"} (Gemini Paid Tier).`;
    return;
  }
  if (isFresh && checked.image_gen?.ok) {
    hint.textContent = `Ready — uses ${activeImg.label} (${checked.image_gen.model || "image model"}) · est. ${activeImg.provider === "openai" ? "~$0.01–$0.05" : "~$0.034–$0.04"}/photo.`;
  } else {
    hint.textContent = `Will use ${activeImg.label} for Front & Back blank-background photos · est. ${activeImg.provider === "openai" ? "~$0.01–$0.05/photo (OpenAI API credits)" : "~$0.034–$0.04/photo (requires Gemini Paid Tier billing)"}.`;
  }
}

/**
 * Renders the Explore view's AI tier capability badge and key connection callout.
 * @returns {void}
 */
export function renderExploreTierInfo() {
  const bar = $("#explore-tier-info");
  if (!bar) return;
  const isGuest = Boolean(state.access?.is_guest);
  const hasAnyAi = isAnyAiActive();
  bar.classList.remove("is-paid-ready", "is-free-only");
  if (isGuest || !hasAnyAi) {
    bar.innerHTML = "";
    bar.classList.add("hidden");
    return;
  }
  if (isUsingOwnerKeyForImage()) {
    const quotaTag = hasUnlimitedAiAccess()
      ? " (Admin · Unlimited)"
      : state.quota && Number.isFinite(Number(state.quota.images_remaining))
      ? ` (${state.quota.images_remaining}/${state.quota.image_limit ?? 100} left this week)`
      : "";
    bar.classList.add("is-paid-ready");
    bar.innerHTML = `<span class="explore-tier-info-body"><strong>✓ Owner Paid Studio Image Key Active${esc(quotaTag)}:</strong> Paid image generation is enabled for Studio Garment Photos, custom AI Lookbook photos, and Virtual Try-On${isUsingOwnerKeyForText() ? ", paired with the $0 Free Vision Key for concepts." : "."}</span>`;
    bar.classList.remove("hidden");
    return;
  }
  const activeImg = getActiveImageProvider();
  const activeTxt = getActiveTextProvider();
  if (!activeImg.key) {
    const txtLabel = activeTxt.label || "Owner Free Vision Key ($0)";
    bar.classList.add("is-free-only");
    bar.innerHTML = `
      <span class="explore-tier-info-body"><strong>${esc(txtLabel)} · Text/Vision Only:</strong> <strong>+ Generate AI Look</strong> creates AI styling concepts with curated stock photos. No Paid Studio Image Key is active — add a personal <strong>ChatGPT (OpenAI)</strong> or <strong>Paid Gemini</strong> key in Settings to unlock Studio Garment Photos, AI Lookbook photos &amp; Virtual Try-On.</span>
      <button type="button" class="btn btn-sm btn-secondary" data-check-gemini-features="true">Manage AI Keys →</button>
    `;
    bar.classList.remove("hidden");
    return;
  }
  const hasFreshCheck = Boolean(lastFeatureResults[activeImg.provider] && lastCheckedKeys[activeImg.provider] === activeImg.key);
  const ig = hasFreshCheck ? (lastFeatureResults[activeImg.provider].image_gen || {}) : null;

  if (ig?.ok) {
    bar.classList.add("is-paid-ready");
    bar.innerHTML = `<span class="explore-tier-info-body"><strong>✓ ${esc(activeImg.label)} Image AI Ready:</strong> Your key supports Studio Garment Photos, AI look concepts, custom AI Lookbook photos, and Virtual Try-On.</span>`;
  } else if (ig?.paid_tier_required) {
    bar.classList.add("is-free-only");
    bar.innerHTML = `
      <span class="explore-tier-info-body"><strong>Free Tier Gemini Key Detected:</strong> <strong>+ Generate AI Look</strong> creates AI styling concepts with curated stock photos. Enable Google AI Studio Paid Tier billing or add an OpenAI key to unlock custom AI photos &amp; Virtual Try-On.</span>
      <button type="button" class="btn btn-sm btn-secondary" data-check-gemini-features="true">View Details in Settings →</button>
    `;
  } else {
    bar.innerHTML = `
      <span class="explore-tier-info-body"><strong>AI Image Note (${esc(activeImg.label)}):</strong> ${activeImg.provider === "gemini" ? "Free Gemini keys generate look concepts (stock photos) &amp; verify your model photo. Studio Garment Photos, custom AI look photos &amp; Virtual Try-On require Paid Tier billing." : "OpenAI API credits power Studio Garment Photos, custom AI look photos &amp; Virtual Try-On (separate from ChatGPT Plus)."}</span>
      <button type="button" class="btn btn-sm btn-secondary" data-check-gemini-features="true">Test Key Tier in Settings →</button>
    `;
  }
  bar.classList.remove("hidden");
}

/**
 * Clears cached capability-check results and hides the feature check panel for a given AI provider.
 * @param {string} provider - Provider identifier (`"gemini"`, `"openai"`, or `"claude"`).
 * @returns {void}
 */
export function resetProviderFeatureCheck(provider) {
  if (!AI_PROVIDER_META[provider]) return;
  lastCheckedKeys[provider] = "";
  lastFeatureResults[provider] = null;
  const box = $(`#${provider}-feature-check-results`);
  if (box) {
    box.innerHTML = "";
    box.classList.add("hidden");
  }
  renderExploreTierInfo();
  syncStudioPhotoOptionUI();
}

/**
 * Resets cached feature-check UI state for the Google Gemini provider.
 * @returns {void}
 */
export function resetGeminiFeatureCheck() {
  resetProviderFeatureCheck("gemini");
}

/**
 * Builds the HTML markup for a single capability check status row in the API key panel.
 * @param {string} label - Feature or capability name.
 * @param {string} statusClass - CSS modifier class (`is-ok`, `is-warn`, `is-err`, etc.).
 * @param {string} statusText - Short status pill label.
 * @param {string} [detail=""] - Optional explanatory detail text.
 * @returns {string} HTML string for the feature check row.
 */
export function renderGeminiFeatureCheckRow(label, statusClass, statusText, detail = "") {
  return `
    <div class="gemini-feature-row">
      <span class="gemini-feature-name">${esc(label)}</span>
      <span class="gemini-feature-badge ${esc(statusClass)}">${esc(statusText)}</span>
      ${detail ? `<p class="gemini-feature-detail">${esc(detail)}</p>` : ""}
    </div>
  `;
}

/**
 * Renders detailed text/vision and image-generation capability check results for a connected AI provider.
 * @param {string} provider - Provider identifier.
 * @param {Object} res - Capability check response returned by `/api/check-features`.
 * @returns {void}
 */
export function renderProviderFeatureCheckResults(provider, res) {
  lastFeatureResults[provider] = res || null;
  const box = $(`#${provider}-feature-check-results`);
  if (!box) {
    renderExploreTierInfo();
    syncStudioPhotoOptionUI();
    return;
  }
  const tv = res?.text_vision || {};
  const ig = res?.image_gen || {};
  const tvOk = Boolean(tv.ok);
  const igOk = Boolean(ig.ok);

  const tvStatusClass = tvOk ? "is-pass" : "is-fail";
  const tvStatusText = tvOk
    ? (tv.model ? `✓ Working (${tv.model})` : "✓ Working")
    : "Unavailable";
  const tvDetail = tvOk ? "" : (tv.error || "Text and vision check failed.");

  const igStatusClass = igOk
    ? "is-pass"
    : ig.paid_tier_required || ig.unsupported_by_provider
    ? "is-warn"
    : "is-fail";
  const igStatusText = igOk
    ? (ig.model ? `✓ Working (${ig.model})` : "✓ Working")
    : ig.unsupported_by_provider
    ? "Not Supported"
    : ig.paid_tier_required
    ? "Paid Tier Required"
    : "Unavailable";
  const igDetail = igOk
    ? ""
    : ig.unsupported_by_provider
    ? (ig.error || "This provider does not offer native image generation.")
    : ig.paid_tier_required
    ? (ig.error
        ? `${ig.error} Free Tier keys still generate AI look concepts paired with curated stock photos; enable billing in Google AI Studio or add an OpenAI key to unlock Studio Garment Photos, custom AI photos & Virtual Try-On.`
        : "Free Tier keys still generate AI look concepts paired with curated stock photos. Enable Paid Tier billing in Google AI Studio or add an OpenAI key to unlock Studio Garment Photos, custom AI photos & Virtual Try-On.")
    : (ig.error || "");

  box.innerHTML = [
    renderGeminiFeatureCheckRow(
      "Photo Scan, Stylist, Trip Planner, Piece Suggester & Look Concepts",
      tvStatusClass,
      tvStatusText,
      tvDetail
    ),
    renderGeminiFeatureCheckRow(
      "Studio Garment Photos, AI Lookbook Photos & Virtual Try-On",
      igStatusClass,
      igStatusText,
      igDetail
    ),
  ].join("");
  box.classList.remove("hidden");
  renderExploreTierInfo();
  syncStudioPhotoOptionUI();
}

/**
 * Probes `/api/check-features` for a connected AI provider and displays live free/paid tier capability status.
 * @param {string} provider - Provider identifier (`"gemini"`, `"openai"`, or `"claude"`).
 * @param {Object} [options={}] - Execution options (`silentToast`).
 * @returns {Promise<Object|null>} Feature check result payload, or `null` if skipped or failed.
 */
export async function runProviderFeatureCheck(provider, { silentToast = false } = {}) {
  const meta = AI_PROVIDER_META[provider];
  if (!meta) return null;
  const btn = $(`#${provider}-test-features-btn`);
  const box = $(`#${provider}-feature-check-results`);
  const apiKey = getProviderKey(provider);
  if (!apiKey) {
    resetProviderFeatureCheck(provider);
    if (!silentToast) toast(`Add a ${meta.name} API key in Settings first.`, true);
    return null;
  }
  if (btn?.disabled) return null;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Testing...";
  }
  lastCheckedKeys[provider] = "";
  lastFeatureResults[provider] = null;
  if (box) {
    box.innerHTML = `<div class="gemini-feature-detail">Checking which AI features your ${esc(meta.shortName)} key supports...</div>`;
    box.classList.remove("hidden");
  }
  try {
    const res = await api("/api/ai/check-features", {
      method: "POST",
      body: JSON.stringify({ provider, api_key: apiKey }),
    });
    if (getProviderKey(provider) !== apiKey) return null;
    lastCheckedKeys[provider] = apiKey;
    renderProviderFeatureCheckResults(provider, res);
    return res;
  } catch (err) {
    if (getProviderKey(provider) !== apiKey) return null;
    const msg = err?.message || `Could not test ${meta.name} AI features.`;
    lastCheckedKeys[provider] = apiKey;
    renderProviderFeatureCheckResults(provider, {
      text_vision: { ok: false, error: msg },
      image_gen: { ok: false, paid_tier_required: false, unsupported_by_provider: provider === "claude", error: msg },
    });
    if (!silentToast) toast(msg, true);
    return null;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Test AI Features";
    }
  }
}

/**
 * Runs a live capability check for the user's connected Gemini API key.
 * @param {Object} [opts] - Options forwarded to `runProviderFeatureCheck`.
 * @returns {Promise<Object|null>} Feature check result payload, or `null`.
 */
export async function runGeminiFeatureCheck(opts) {
  return runProviderFeatureCheck("gemini", opts);
}

/**
 * Synchronizes all user profile, access tier, AI provider, settings form, quota, and developer UI elements with state.
 * @returns {void}
 */
export function syncUserUI() {
  const s = state.settings;
  const isGuest = Boolean(state.access?.is_guest);
  const isDev = isAdminOrDeveloper();
  const devTier = getDevTierOverride();
  const activeTxt = getActiveTextProvider();
  const activeImg = getActiveImageProvider();
  const hasPersonalText = Boolean(activeTxt.key);
  const usingOwnerText = isUsingOwnerKeyForText();
  const usingOwnerImg = isUsingOwnerKeyForImage();
  const hasEffectiveText = hasEffectiveTextAi();
  const hasEffectiveImg = hasEffectiveImageAi();
  const ownerKeyAccess = hasOwnerAiKeyAccess();
  const unlimitedAi = hasUnlimitedAiAccess();
  const hasFreeVision = hasServerFreeVisionKey();
  const hasPaidImage = hasServerPaidImageKey();
  const serverKeysReady = hasFreeVision || hasPaidImage;
  const scanLimitCfg = Number(state.serverConfig?.owner_weekly_scan_limit ?? 100);
  const imageLimitCfg = Number(state.serverConfig?.owner_weekly_image_limit ?? 100);
  const hasGemini = hasEffectiveText;
  const effectiveTier = isGuest ? 0 : isDev ? devTier : Number(state.access?.tier ?? 1);

  const ownerBadgeHtml = ownerKeyAccess
    ? hasFreeVision && hasPaidImage
      ? `<span class="owner-key-badge is-active">✓ Free Vision ($0) + Paid Image${unlimitedAi ? " · Unlimited" : ""}</span>`
      : hasFreeVision
      ? `<span class="owner-key-badge is-active">✓ Free Vision ($0) · No Paid Image Key</span>`
      : hasPaidImage
      ? `<span class="owner-key-badge is-pending">Paid Image Ready · No Free Vision Key</span>`
      : `<span class="owner-key-badge is-pending">Owner Keys: Not set in Cloudflare yet</span>`
    : `<span class="owner-key-badge is-locked">Owner Keys: Locked (${effectiveTier === 0 ? "Guest" : "Free"} Tier)</span>`;

  $("#sidebar-user-name").textContent = s.name || "My Wardrobe";
  $("#sidebar-avatar").textContent = (s.name || "T").charAt(0).toUpperCase();
  $("#sidebar-ai-mode").textContent = hasPersonalText
    ? `${activeTxt.label} Vision Active`
    : usingOwnerText
    ? unlimitedAi
      ? "Free Vision ($0) · Unlimited"
      : "Owner Free Vision ($0)"
    : "Basic Scan";

  $("#gemini-key-field-wrap")?.classList.toggle("hidden", isGuest);
  $("#guest-ai-notice")?.classList.toggle("hidden", !isGuest);
  $("#setting-custom-model-wrap")?.classList.toggle("hidden", isGuest);
  $("#about-me-guest-photo-note")?.classList.toggle("hidden", !isGuest);
  $("#explore-generate-btn")?.classList.toggle("hidden", isGuest);
  $("#explore-weekly-ai-btn")?.classList.toggle("hidden", !isAdminOrDeveloper());
  $("#settings-tab-system")?.classList.toggle("hidden", !isDev);
  updateSystemErrorBadge();
  if (!isDev && state.activeSettingsTab === "system") {
    setSettingsTab("basic");
  }
  $("#explore-upload-photo-btn")?.classList.toggle("hidden", isGuest);
  if (isGuest) $("#explore-custom-model-chip")?.classList.add("hidden");

  const showApiReminder = !isGuest && !hasEffectiveText;
  $("#upload-api-reminder")?.classList.toggle("hidden", !showApiReminder);
  $("#scan-compare-cta-wrap")?.classList.add("hidden");
  $("#stylist-api-reminder")?.classList.toggle("hidden", !showApiReminder);
  $("#explore-api-reminder")?.classList.toggle("hidden", !showApiReminder);
  renderExploreTierInfo();
  $("#trip-api-reminder")?.classList.toggle("hidden", !showApiReminder);
  $("#suggester-api-reminder")?.classList.toggle("hidden", !showApiReminder);
  $("#trip-ai-active-banner")?.classList.toggle("hidden", !hasEffectiveText);
  $("#suggester-ai-active-banner")?.classList.toggle("hidden", !hasEffectiveText);
  [
    $("#trip-ai-pill"),
    $("#suggester-ai-pill"),
  ].forEach((pill) => {
    if (!pill) return;
    pill.textContent = hasPersonalText
      ? `${activeTxt.label} AI Enabled`
      : usingOwnerText
      ? "Owner Free Vision ($0)"
      : "Basic Rules";
    pill.classList.toggle("ai-active-pill", hasEffectiveText);
    pill.classList.toggle("ai-fallback-pill", !hasEffectiveText);
  });
  const genBtn = $("#explore-generate-btn");
  if (genBtn) {
    genBtn.disabled = !hasEffectiveText;
    genBtn.title = hasPersonalText
      ? activeImg.key
        ? `Generates an AI look concept (${activeTxt.label}) & custom photo (${activeImg.label})`
        : `Generates an AI look concept (${activeTxt.label}); add OpenAI or Paid Gemini for custom AI photos`
      : usingOwnerText
      ? `Generates an AI look concept using Owner Free Vision Key ($0)${usingOwnerImg ? " & Paid Studio Image Key photo" : ""}`
      : "Add a Gemini, ChatGPT (OpenAI), or Claude key in Settings";
  }
  const instr = $("#gemini-key-instructions");
  if (instr) instr.open = false;

  const hasFashionTrends = hasFashionTrendsAccess();
  const hasTripPlanner = hasTripPlannerAccess();
  const hasPieceSuggester = hasPieceSuggesterAccess();
  $("#nav-explore-tier-badge")?.classList.toggle("hidden", hasFashionTrends);
  $$("[data-explore-tier-badge]").forEach((el) => el.classList.toggle("hidden", hasFashionTrends));
  $("#explore-locked-card")?.classList.toggle("hidden", hasFashionTrends);
  $("#explore-body")?.classList.toggle("hidden", !hasFashionTrends);
  const tierBadge = $("#sidebar-tier-badge");
  if (tierBadge) {
    tierBadge.textContent =
      effectiveTier === 0
        ? "Tier 0 · Guest"
        : effectiveTier === 3
        ? "Tier 3 · Admin"
        : effectiveTier === 2
        ? "Tier 2 · Paid"
        : "Tier 1 · Free";
  }
  const tierBanner = $("#account-tier-banner");
  if (tierBanner) {
    if (effectiveTier === 0) {
      tierBanner.innerHTML =
        `<strong>Account Tier: Tier 0 — Guest (Lowest Tier)${isDev ? " (Admin Preview)" : ""}.</strong> Includes Local Browser Storage (up to 200 items), <strong>$0 Free Browser Cutout</strong>, Local Smart Scan, Outfit Stylist, Saved Looks, and Wardrobe Stats. <strong>No Fashion Trends, Cloud Storage, Owner AI Keys, personal API keys, or Trip Planner.</strong> ${ownerBadgeHtml}`;
    } else if (effectiveTier === 1) {
      tierBanner.innerHTML =
        `<strong>Account Tier: Tier 1 — Free${isDev ? " (Admin Preview)" : ""}.</strong> Includes up to 400 items, Google Drive Cloud Storage, Fashion Trends, <strong>$0 Free Browser Cutout</strong>, and personal BYOK API keys (Gemini, OpenAI, Claude — zero site throttling). <strong>No Owner AI Keys, Trip Planner, or Piece Suggester.</strong> ${ownerBadgeHtml}`;
    } else if (effectiveTier === 2) {
      tierBanner.innerHTML =
        `<strong>Account Tier: Tier 2 — Paid${isDev ? " (Admin Preview)" : ""}.</strong> Includes all Free features plus <strong>Trip Planner &amp; Smart Packing</strong>, <strong>Wardrobe Piece Suggester</strong>, and Owner AI Keys (${scanLimitCfg} scans/wk on Free Vision Key + ${imageLimitCfg} studio photos/wk on Paid Image Key; resets Mon 00:00 UTC). Personal BYOK keys are unthrottled. ${ownerBadgeHtml}`;
    } else {
      tierBanner.innerHTML =
        `<strong>Account Tier: Tier 3 — Admin (Unlimited).</strong> Full access to all features, <strong>Unlimited AI Quota (zero throttling)</strong> on Owner Free Vision ($0) &amp; Paid Studio Image keys, plus the All-Users Weekly AI Usage dashboard below. ${ownerBadgeHtml}`;
    }
  }
  $("#nav-trip-tier-badge")?.classList.toggle("hidden", hasTripPlanner);
  $("#trip-locked-card")?.classList.toggle("hidden", hasTripPlanner);
  $("#trip-planner-body")?.classList.toggle("hidden", !hasTripPlanner);
  $("#nav-suggester-tier-badge")?.classList.toggle("hidden", hasPieceSuggester);
  $$("[data-suggester-tier-badge]").forEach((el) => el.classList.toggle("hidden", hasPieceSuggester));
  $("#suggester-locked-card")?.classList.toggle("hidden", hasPieceSuggester);
  $("#suggester-body")?.classList.toggle("hidden", !hasPieceSuggester);
  if ($("#trip-temp-unit-label")) {
    $("#trip-temp-unit-label").textContent = s.preferred_unit === "C" ? "°C" : "°F";
  }
  if (hasTripPlanner && typeof actions.renderSavedTrips === "function") {
    actions.renderSavedTrips();
  }
  if (hasPieceSuggester && typeof renderSavedPieceIdeas === "function") {
    renderSavedPieceIdeas();
  }

  $("#sidebar-dev-badge").classList.toggle("hidden", !isDev);
  $("#developer-card").classList.toggle("hidden", !isDev);
  if (isDev) {
    $("#dev-account-email").textContent = state.access.email;
    const effectiveFeatures = {
      ...(state.access.features || {}),
      tier: devTier,
      fashion_trends: hasFashionTrends,
      trip_planner: hasTripPlanner,
      piece_suggester: hasPieceSuggester,
      owner_ai_key: ownerKeyAccess,
      unlimited_ai: unlimitedAi,
      admin_usage_view: devTier >= 3,
      free_vision_key: hasFreeVision,
      paid_image_key: hasPaidImage,
      server_keys_ready: serverKeysReady,
    };
    $("#dev-flags-list").innerHTML =
      Object.entries(effectiveFeatures)
        .map(([k, v]) => `<span class="stat-pill">${esc(k)}: <strong>${typeof v === "boolean" ? (v ? "ON" : "OFF") : esc(String(v))}</strong></span>`)
        .join("") + ownerBadgeHtml;
    $$("#dev-tier-pills .pill").forEach((p) => {
      p.classList.toggle("active", Number(p.dataset.devTier) === devTier);
    });
  }

  $("#set-name").value = s.name || "";
  $("#set-unit").value = s.preferred_unit || "F";
  $("#set-city").value = s.default_city || "";

  const am = normalizeAboutMe(s.about_me);
  if ($("#set-skin-depth")) $("#set-skin-depth").value = am.skin_depth;
  if ($("#set-skin-undertone")) $("#set-skin-undertone").value = am.skin_undertone;
  if ($("#set-face-shape")) $("#set-face-shape").value = am.face_shape;
  if ($("#set-body-build")) $("#set-body-build").value = am.body_build;
  if ($("#set-height")) $("#set-height").value = am.height;
  if ($("#set-weight")) $("#set-weight").value = am.weight;
  if ($("#set-silhouette-goal")) $("#set-silhouette-goal").value = am.silhouette_goal;
  if ($("#set-comfort-temp-min")) {
    $("#set-comfort-temp-min").value = String(am.comfort_temp_min_f ?? DEFAULT_COMFORT_TEMP_MIN_F);
  }
  if ($("#set-comfort-temp-max")) {
    $("#set-comfort-temp-max").value = String(am.comfort_temp_max_f ?? DEFAULT_COMFORT_TEMP_MAX_F);
  }
  syncComfortRangeUI();
  if ($("#set-style-notes")) $("#set-style-notes").value = am.style_notes;
  if ($("#set-use-photo-for-stylist")) {
    $("#set-use-photo-for-stylist").checked = am.use_photo_for_stylist !== false;
    $("#set-use-photo-for-stylist").disabled = !s.explore_model_photo;
  }
  updateSkinDepthSwatch(am.skin_depth);
  renderStylistAboutMeBar();

  const connectedProviders = getConnectedProviders();
  $("#ai-provider-routing")?.classList.toggle("hidden", isGuest || connectedProviders.length === 0);
  $("#save-provider-routing-btn")?.classList.toggle("hidden", isGuest || connectedProviders.length === 0);
  if ($("#set-ai-provider")) $("#set-ai-provider").value = s.ai_provider || "auto";
  if ($("#set-image-provider")) $("#set-image-provider").value = s.image_provider || "auto";
  actions.refreshSettingsDirtyState?.();

  for (const prov of ["gemini", "openai", "claude"]) {
    const keyVal = getProviderKey(prov);
    const hasProv = Boolean(keyVal);
    const masked = keyVal.length >= 4 ? `••••${keyVal.slice(-4)}` : "";
    $(`#${prov}-key-saved-card`)?.classList.toggle("hidden", !hasProv);
    $(`#${prov}-key-empty-card`)?.classList.toggle("hidden", hasProv);
    if (!hasProv || keyVal !== lastCheckedKeys[prov]) {
      resetProviderFeatureCheck(prov);
    }
    const metaEl = $(`#${prov}-key-saved-meta`);
    if (metaEl) {
      metaEl.textContent = hasProv
        ? `Saved key (${masked}) in your ${state.storageMode === "gdrive" ? "Google Drive" : "browser"}. ${
            prov === "claude"
              ? "Text & vision AI active (no native image generation)."
              : prov === "openai"
              ? 'Use "Test AI Features" to verify Vision & GPT Image credits.'
              : 'Text & vision AI active — use "Test AI Features" to verify Paid Tier image support.'
          }`
        : "";
    }
  }
  syncStudioPhotoOptionUI();

  $("#temp-unit-label").textContent = s.preferred_unit === "C" ? "°C" : "°F";
  if (s.default_city && !$("#wx-city").value) {
    $("#wx-city").value = s.default_city;
  }
  if (state.activeView === "stylist") {
    actions.ensureStylistWeatherLoaded?.();
  }

  $("#ai-status-banner").innerHTML = hasPersonalText
    ? `<strong>${esc(activeTxt.label)} AI Vision Ready:</strong> Your photos are scanned with your personal ${esc(activeTxt.label)} key (zero site throttling)${hasEffectiveImg ? ` and AI studio photos use <strong>${esc(activeImg.key ? activeImg.label : "Owner Paid Studio Image Key")}</strong>` : ""}. Saved only to your storage.${ownerKeyAccess ? ` ${ownerBadgeHtml}` : ""}`
    : usingOwnerText
    ? `<strong>Owner Free Vision Key Active ($0):</strong> Scans &amp; text run on the site's non-billed Gemini Free Vision key${
        usingOwnerImg
          ? " · <strong>Paid Studio Image Key</strong> enabled for AI studio photos"
          : " · no Paid Studio Image Key set (use $0 Free Browser Cutout or add a personal image key)"
      }${unlimitedAi ? " · <strong>Admin Unlimited</strong>" : ` · ${scanLimitCfg} scans/wk cap`}. ${ownerBadgeHtml}`
    : isGuest
    ? "<strong>Basic Scan (Guest):</strong> Works right away on this device with $0 Free Browser Cutout. Sign in with Google to connect personal Gemini, OpenAI, or Claude keys."
    : `<strong>Basic Scan Active:</strong> No personal AI API key is set${ownerKeyAccess && !hasFreeVision ? " (Owner Free Vision Key not configured)" : ""}, so Tanuki uses its built-in scanner alongside <strong>$0 Free Browser Cutout</strong>. ${ownerBadgeHtml}`;

  const quotaDisclaimer = $("#ai-quota-disclaimer");
  if (quotaDisclaimer) {
    quotaDisclaimer.classList.toggle("hidden", !hasPersonalText);
    if (hasPersonalText) {
      quotaDisclaimer.innerHTML =
        activeTxt.provider === "openai"
          ? "<strong>OpenAI API Specs &amp; Est. Cost:</strong> Vision scans cost ~$0.21–$0.40 per 400 photos (384px JPEG, mini models). Blank-background Studio Photos use GPT Image 1024px JPEG at <code>low</code> quality (~$0.01–$0.05/photo; ~$4–$20 per 400). Uses prepaid <code>platform.openai.com</code> credits — separate from ChatGPT Plus."
          : activeTxt.provider === "claude"
          ? "<strong>Claude API Specs &amp; Est. Cost:</strong> Vision scans use fast Haiku models (~$0.07–$0.15 per 400 photos on Haiku 5.5; legacy Haiku 4.5 ~$0.70/400). Uses prepaid <code>console.anthropic.com</code> credits — separate from Claude Pro. Claude has no native image generation; pair with OpenAI or Paid Gemini for Studio Garment Photos."
          : "<strong>Gemini API Specs &amp; Est. Cost:</strong> Vision scans resize to 384px (~755–910 tokens/photo) — <strong>$0 on Free Tier</strong> (~15/min, ~500–1,000/day; Google may train on Free Tier prompts) or ~$0.20–$0.30 per 400 scans on Paid Tier. Studio Garment Photos require Paid Tier billing (~$0.034–$0.04/photo; ~$13.60–$16.00 per 400).";
    } else {
      quotaDisclaimer.innerHTML = "";
    }
  }

  const uploadStatusPill = $("#upload-status-summary-pill");
  if (uploadStatusPill) {
    uploadStatusPill.textContent = hasPersonalText
      ? `${activeTxt.label} AI Ready`
      : usingOwnerText
      ? "Owner Free Vision ($0)"
      : isGuest
      ? "Basic Scan (Guest)"
      : "Basic Scan · No AI Key";
    uploadStatusPill.classList.toggle("ai-active-pill", hasEffectiveText);
    uploadStatusPill.classList.toggle("ai-fallback-pill", !hasEffectiveText);
  }
  if ($("#upload-view-title")) {
    $("#upload-view-title").textContent = hasGemini ? "Add & AI Scan Pieces" : "Add & Local Scan Pieces";
  }
  if ($("#scan-guidelines-title")) {
    $("#scan-guidelines-title").textContent = "Photo Guidelines & Setup Tips";
  }
  if ($("#drop-zone-sub")) {
    $("#drop-zone-sub").textContent = hasGemini
      ? "JPG, PNG, WebP · Up to 30 photos per batch · Pair Front + Back before AI scan."
      : "JPG, PNG, WebP · Up to 30 photos per batch · Pair Front + Back before Local Scan.";
  }
  if ($("#wardrobe-rescan-all-btn")) {
    $("#wardrobe-rescan-all-btn").textContent = hasGemini ? "↻ Rescan All with AI" : "↻ Rescan All (Basic Scan)";
  }
  if ($("#rescan-item-btn")) {
    $("#rescan-item-btn").textContent = hasGemini ? "↻ Re-scan with AI" : "↻ Re-scan (Basic Scan)";
  }
  const pdpPhotoRescanBtn = $("#pdp-photo-rescan-btn");
  const pdpPhotoRescanBanner = $("#pdp-photo-rescan-banner");
  if (pdpPhotoRescanBtn && pdpPhotoRescanBanner && !pdpPhotoRescanBanner.classList.contains("hidden") && !pdpPhotoRescanBtn.disabled) {
    const bannerSide = pdpPhotoRescanBanner.dataset.rescanSide || "back";
    pdpPhotoRescanBtn.textContent = hasGemini
      ? (bannerSide === "back" ? "↻ Rescan Front + Back with AI" : "↻ Rescan with AI")
      : (bannerSide === "back" ? "↻ Rescan Front + Back (Basic Scan)" : "↻ Rescan (Basic Scan)");
  }
  const bulkRescanBtn = $("#wardrobe-bulk-rescan-btn");
  if (bulkRescanBtn) {
    const selCount = state.selectedWardrobeIds ? state.selectedWardrobeIds.size : 0;
    const baseLabel = hasGemini ? "↻ Rescan Selected with AI" : "↻ Rescan Selected (Basic Scan)";
    bulkRescanBtn.textContent = selCount > 0 ? `${baseLabel} (${selCount})` : baseLabel;
  }
  const stagedScanBtn = $("#start-staged-scan-btn");
  if (stagedScanBtn) {
    const n = state.stagedItems.length;
    const noun = n === 1 ? "Piece" : "Pieces";
    stagedScanBtn.textContent = hasGemini ? `Scan ${n} ${noun} with AI` : `Scan ${n} ${noun} (Basic Scan)`;
  }
  if (state.stagedItems.length && typeof renderStagedItems === "function") {
    renderStagedItems();
  }

  syncUploadCalmDefaults();
  applyAppearanceSettings();
  updateStorageIndicators();
  renderQuotaMeters();
  syncShopCheckScanStatus();
}

/**
 * Syncs the Upload view's calm/compact default layout state based on staged items and scan queue length.
 * @returns {void}
 */
export function syncUploadCalmDefaults() {
  const guidelines = $("#view-upload .scan-guidelines-card");
  if (guidelines) {
    guidelines.open = false;
  }
  const compare = $("#view-upload .scan-compare-card");
  if (compare) {
    compare.open = false;
  }
  const status = $("#upload-status-details");
  if (status) {
    status.open = false;
  }
}
