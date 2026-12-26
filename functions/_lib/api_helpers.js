/**
 * Shared helpers for Cloudflare Pages Functions API routes:
 * JSON responses, server key extraction, OAuth bearer verification,
 * secret redaction, quota warnings, and usage tracking.
 */

import { getUserUsage, recordUserUsage } from "./quota.js";

export const FREE_TIER_EXHAUSTED_RE = /quota|rate limit|429|resource_exhausted/i;

export const FREE_TIER_EXHAUSTED_MSG =
  "Shared Free Tier Vision AI quota is temporarily exhausted (no paid credits were used). Using Local Smart Scan until Google's Free Tier resets — or add your own API key in Settings.";

export const TEXT_VISION_FEATURES = [
  "Photo Scan",
  "Stylist",
  "Trip Planner",
  "Piece Suggester",
  "Look Concepts",
];

/**
 * Create a JSON HTTP `Response` with `no-store` caching headers.
 * @param {number} status - HTTP status code.
 * @param {any} payload - JSON-serializable response body.
 * @returns {Response} Web Standard `Response` object.
 */
export function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Extract trimmed server-side AI API keys from the Cloudflare Pages environment bindings.
 * @param {Record<string, any>} [env={}] - Cloudflare Pages environment object.
 * @returns {{gemini_free: string, gemini_paid: string, openai: string, claude: string}} Normalized server AI keys.
 */
export function getServerAiKeys(env = {}) {
  const src = env || {};
  return {
    gemini_free: String(src.GEMINI_FREE_API_KEY || "").trim(),
    gemini_paid: String(src.GEMINI_PAID_API_KEY || src.GEMINI_API_KEY || "").trim(),
    openai: String(src.OPENAI_API_KEY || "").trim(),
    claude: String(src.CLAUDE_API_KEY || "").trim(),
  };
}

/**
 * Return an array of configured server-side AI key values for secret redaction.
 * @param {Record<string, any>} [env={}] - Cloudflare Pages environment object.
 * @returns {string[]} Array of raw server key strings.
 */
export function getServerKeyList(env = {}) {
  const serverKeys = getServerAiKeys(env);
  return [
    serverKeys.gemini_free,
    serverKeys.gemini_paid,
    serverKeys.openai,
    serverKeys.claude,
  ];
}

/**
 * Format the weekly Free/Paid vision scan quota exceeded warning message.
 * @param {Record<string, any>} usage - Current user usage record from `quota.js`.
 * @returns {string} User-facing warning message.
 */
export function scanQuotaWarning(usage) {
  return `Weekly Paid Tier AI scan limit reached (${usage.scans_used}/${usage.scan_limit} this week). Resets Monday 00:00 UTC — fell back to Local Smart Scan, or add your own API key in Settings.`;
}

/**
 * Format the weekly Studio Photo image quota exceeded warning message.
 * @param {Record<string, any>} usage - Current user usage record from `quota.js`.
 * @returns {string} User-facing warning message.
 */
export function studioQuotaWarning(usage) {
  return `Weekly Paid Tier Studio Photo limit reached (${usage.images_used}/${usage.image_limit} this week). Resets Monday 00:00 UTC — use $0 Free Cutout or add your own API key in Settings.`;
}

/**
 * Format the weekly Virtual Try-On image quota exceeded warning message.
 * @param {Record<string, any>} usage - Current user usage record from `quota.js`.
 * @returns {string} User-facing warning message.
 */
export function tryonQuotaWarning(usage) {
  return `Weekly Paid Tier Virtual Try-On limit reached (${usage.images_used}/${usage.image_limit} this week). Resets Monday 00:00 UTC — or add your own API key in Settings.`;
}

/**
 * Format the lifetime Paid Tier image spend-cap warning message.
 * @param {Record<string, any>} usage - Current user usage record from `quota.js`.
 * @returns {string} User-facing spend-cap warning message.
 */
export function spendCapWarning(usage) {
  const limitUsd = String(usage?.paid_spend_limit_usd || "10.00");
  const spentUsd = String(usage?.paid_spend_usd || "0.00");
  return `Paid Tier $${limitUsd} studio image budget reached ($${spentUsd} / $${limitUsd} lifetime owner key spend). Browsing, local cutouts, and $0 vision scans continue — or add your own API key in Settings.`;
}

/**
 * Parse a Bearer access token from an incoming request's `Authorization` header.
 * @param {Headers|null|undefined} headers - Request headers object.
 * @returns {{hasBearer: boolean, token: string}} Presence flag and extracted token string.
 */
export function extractBearerToken(headers) {
  const authHeader = String(headers?.get?.("Authorization") || "").trim();
  if (!authHeader) return { hasBearer: false, token: "" };
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    return { hasBearer: true, token: authHeader.slice(7).trim() };
  }
  return { hasBearer: false, token: "" };
}

/**
 * Fetch a JSON endpoint with an `AbortController` timeout, returning null on any failure.
 * @param {string} url - Target URL to fetch.
 * @param {RequestInit} [options={}] - Fetch options.
 * @param {number} [timeoutMs=5000] - Abort timeout in milliseconds.
 * @returns {Promise<Record<string, any>|null>} Parsed JSON body or null on HTTP/network error.
 */
async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verify that a Google OAuth Bearer token belongs to the claimed email address
 * via Google Drive About or OAuth2 tokeninfo endpoints.
 * @param {string} token - Google OAuth access token.
 * @param {string} expectedEmail - Claimed user email address.
 * @returns {Promise<boolean>} True if the token resolves to `expectedEmail`.
 */
export async function verifyGoogleBearerEmail(token, expectedEmail) {
  const expected = String(expectedEmail || "").trim().toLowerCase();
  if (!token || !expected) return false;

  const aboutData = await fetchJsonWithTimeout(
    "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)",
    { headers: { Authorization: `Bearer ${token}` } },
    5000
  );
  const driveEmail = String(aboutData?.user?.emailAddress || "").trim().toLowerCase();
  if (driveEmail) {
    return driveEmail === expected;
  }

  const infoData = await fetchJsonWithTimeout(
    `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`,
    {},
    5000
  );
  const infoEmail = String(infoData?.email || "").trim().toLowerCase();
  if (infoEmail) {
    return infoEmail === expected;
  }

  return false;
}

/**
 * Recursively replace any matching secret strings inside strings, arrays, or objects with `[REDACTED]`.
 * @param {any} value - Value to sanitize.
 * @param {string[]} secrets - List of secret values to strip.
 * @returns {any} Sanitized clone of `value`.
 */
export function redactSecrets(value, secrets) {
  const active = (secrets || []).filter((s) => s && s.length >= 6);
  if (!active.length) return value;
  if (typeof value === "string") {
    let out = value;
    for (const s of active) {
      if (out.includes(s)) out = out.split(s).join("[REDACTED]");
    }
    return out;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, active));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactSecrets(v, active);
    }
    return out;
  }
  return value;
}

/**
 * Resolve effective per-request AI keys, isolating personal keys from owner-supplied keys
 * and enforcing weekly scan/image quotas and lifetime paid image spend caps.
 * @param {Record<string, any>} body - Parsed JSON request body.
 * @param {Record<string, any>} access - Evaluated user access profile from `access.js`.
 * @param {Request} request - Incoming HTTP request.
 * @param {Record<string, any>} [env={}] - Cloudflare Pages environment bindings.
 * @param {"vision"|"image"|"explore"|"check"} [purpose="vision"] - Key isolation purpose.
 * @returns {Promise<Record<string, any>>} Resolved API keys, owner-key flags, and quota/spend-cap state.
 */
export async function resolveEffectiveAiKeys(body, access, request, env = {}, purpose = "vision") {
  const userGemini = String(body?.gemini_api_key || "").trim();
  const userOpenai = String(body?.openai_api_key || "").trim();
  const userClaude = String(body?.claude_api_key || "").trim();

  const hasAnyPersonal = Boolean(userGemini || userOpenai || userClaude);
  const hasPersonalImage = Boolean(userGemini || userOpenai);

  const serverKeys = getServerAiKeys(env);
  const features = access?.features || {};
  let ownerKeyAllowed = Boolean(features.owner_ai_key);
  const unlimitedAi = Boolean(features.unlimited_ai);
  const email = String(access?.email || "");

  let needsFallback = false;
  if (purpose === "vision") {
    needsFallback = !hasAnyPersonal && Boolean(serverKeys.gemini_free);
  } else if (purpose === "image") {
    needsFallback = !hasPersonalImage && Boolean(serverKeys.gemini_paid || serverKeys.openai);
  } else if (purpose === "explore") {
    needsFallback =
      (!hasAnyPersonal && Boolean(serverKeys.gemini_free)) ||
      (!hasPersonalImage && Boolean(serverKeys.gemini_paid || serverKeys.openai));
  } else if (purpose === "check") {
    needsFallback = Boolean(
      serverKeys.gemini_free || serverKeys.gemini_paid || serverKeys.openai || serverKeys.claude
    );
  }

  if (ownerKeyAllowed && needsFallback) {
    const { hasBearer, token } = extractBearerToken(request?.headers);
    if (hasBearer) {
      ownerKeyAllowed = await verifyGoogleBearerEmail(token, email);
    } else if (String(env?.REQUIRE_OAUTH_FOR_OWNER_KEY || "").trim().toLowerCase() === "true") {
      ownerKeyAllowed = false;
    }
  }

  if (purpose === "check") {
    if (ownerKeyAllowed && needsFallback) {
      return {
        gemini_free_api_key: serverKeys.gemini_free,
        gemini_paid_api_key: serverKeys.gemini_paid,
        openai_api_key: serverKeys.openai,
        claude_api_key: serverKeys.claude,
        using_owner_key: true,
      };
    }
    return {
      gemini_free_api_key: "",
      gemini_paid_api_key: "",
      openai_api_key: "",
      claude_api_key: "",
      using_owner_key: false,
    };
  }

  let geminiKey = userGemini;
  let geminiImageKey = undefined;
  let openaiKey = userOpenai;
  let claudeKey = userClaude;
  let usingOwnerKey = false;
  let usedOwnerFreeVision = false;
  let usedOwnerPaidImage = false;
  let quotaExceeded = false;
  let spendCapExceeded = false;
  let quotaWarning = null;
  let imageQuotaExceeded = false;
  let imageSpendCapExceeded = false;
  let imageQuotaWarning = null;
  let usage = null;

  if (ownerKeyAllowed && needsFallback) {
    usage = await getUserUsage(email, access, env);
  }

  if (purpose === "vision") {
    if (!hasAnyPersonal && ownerKeyAllowed && serverKeys.gemini_free) {
      if (!unlimitedAi && usage.scans_used >= usage.scan_limit) {
        quotaExceeded = true;
        quotaWarning = scanQuotaWarning(usage);
      } else {
        geminiKey = serverKeys.gemini_free;
        usingOwnerKey = true;
        usedOwnerFreeVision = true;
      }
    }
  } else if (purpose === "image") {
    if (!hasPersonalImage && ownerKeyAllowed && (serverKeys.gemini_paid || serverKeys.openai)) {
      if (!unlimitedAi && usage.paid_spend_cap_reached) {
        quotaExceeded = true;
        spendCapExceeded = true;
        quotaWarning = spendCapWarning(usage);
      } else if (!unlimitedAi && usage.images_used >= usage.image_limit) {
        quotaExceeded = true;
        quotaWarning = studioQuotaWarning(usage);
      } else {
        if (serverKeys.gemini_paid) geminiKey = serverKeys.gemini_paid;
        if (serverKeys.openai) openaiKey = serverKeys.openai;
        usingOwnerKey = true;
        usedOwnerPaidImage = true;
      }
    }
  } else if (purpose === "explore") {
    geminiImageKey = hasPersonalImage ? userGemini : "";
    if (!hasAnyPersonal && ownerKeyAllowed && serverKeys.gemini_free) {
      if (!unlimitedAi && usage.scans_used >= usage.scan_limit) {
        quotaExceeded = true;
        quotaWarning = scanQuotaWarning(usage);
      } else {
        geminiKey = serverKeys.gemini_free;
        usingOwnerKey = true;
        usedOwnerFreeVision = true;
      }
    }
    if (!hasPersonalImage && ownerKeyAllowed && (serverKeys.gemini_paid || serverKeys.openai)) {
      if (!unlimitedAi && usage.paid_spend_cap_reached) {
        imageQuotaExceeded = true;
        imageSpendCapExceeded = true;
        imageQuotaWarning = spendCapWarning(usage);
        geminiImageKey = "";
      } else if (!unlimitedAi && usage.images_used >= usage.image_limit) {
        imageQuotaExceeded = true;
        imageQuotaWarning = studioQuotaWarning(usage);
        geminiImageKey = "";
      } else {
        geminiImageKey = serverKeys.gemini_paid;
        if (serverKeys.openai) openaiKey = serverKeys.openai;
        usingOwnerKey = true;
        usedOwnerPaidImage = true;
      }
    }
  }

  return {
    gemini_api_key: geminiKey,
    gemini_image_api_key: geminiImageKey,
    openai_api_key: openaiKey,
    claude_api_key: claudeKey,
    using_owner_key: usingOwnerKey,
    used_owner_free_vision: usedOwnerFreeVision,
    used_owner_paid_image: usedOwnerPaidImage,
    quota_exceeded: quotaExceeded,
    spend_cap_exceeded: spendCapExceeded,
    quota_warning: quotaWarning,
    image_quota_exceeded: imageQuotaExceeded,
    image_spend_cap_exceeded: imageSpendCapExceeded,
    image_quota_warning: imageQuotaWarning,
    quota: usage,
  };
}

/**
 * Update a vision endpoint's result flags and record KV/in-memory usage counters when owner free vision was used.
 * @param {Record<string, any>} result - Mutable AI feature result object.
 * @param {Record<string, any>} effKeys - Effective key resolution output from `resolveEffectiveAiKeys`.
 * @param {Record<string, any>} access - Evaluated user access profile.
 * @param {Record<string, any>} env - Cloudflare Pages environment bindings.
 * @param {object} [options={}] - Tracking options.
 * @param {string} [options.sourceKey="ai_source"] - Result property holding the AI source string.
 * @param {boolean} [options.chargeWhenNoWarning=true] - Whether to charge a scan when no warning is present.
 * @returns {Promise<Record<string, any>>} Updated user usage summary.
 */
export async function applyVisionUsageTracking(
  result,
  effKeys,
  access,
  env,
  { sourceKey = "ai_source", chargeWhenNoWarning = true } = {}
) {
  const email = String(access?.email || "");
  if (effKeys.quota_exceeded) {
    result.quota_exceeded = true;
    result.ai_warning = effKeys.quota_warning;
    return await getUserUsage(email, access, env);
  }
  if (effKeys.used_owner_free_vision) {
    const warn = String(result.ai_warning || "");
    if (warn && FREE_TIER_EXHAUSTED_RE.test(warn)) {
      result.free_tier_exhausted = true;
      result.ai_warning = FREE_TIER_EXHAUSTED_MSG;
      return await recordUserUsage(email, access, { freeTierHitsDelta: 1 }, env);
    }
    const src = String(result[sourceKey] || "");
    if (
      src === "gemini" ||
      (chargeWhenNoWarning &&
        !warn &&
        !["quality-check", "local-smart-scan", "local", "smart-engine"].includes(src))
    ) {
      return await recordUserUsage(email, access, { scansDelta: 1 }, env);
    }
  }
  return await getUserUsage(email, access, env);
}
