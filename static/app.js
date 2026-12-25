/* Tanuki — Smart Wardrobe & AI Outfit Stylist Frontend (Zero-Server-Storage Architecture) */

import {
  CURRENT_SCHEMA_VERSION,
  DRIVE_FOLDER_NAME,
  DRIVE_DATA_FILENAME,
  GoogleDriveStore,
  LocalBrowserStore,
} from "./storage.js";
import {
  todayPlainDateStr,
  parsePlainDate,
  formatPlainDate,
  comparePlainDates,
  shiftYearMonth,
  daysInYearMonth,
  formatMonthLabel,
  formatReadableDate,
  buildMonthGrid,
  computeOutfitWearInsights,
} from "./calendar_utils.js";
import {
  PALETTE_CATALOG,
  VALID_MODES,
  VALID_PALETTES,
  resolveEffectiveTheme,
  applyAppearance,
  loadSavedAppearance,
  watchSystemTheme,
} from "./theme_system.js";
import {
  computeBatchDeleteImpact,
  applyBatchDelete,
  MAX_UPLOAD_BATCH_SIZE,
  enforceUploadBatchCap,
  CURRENT_METADATA_VERSION,
  assessItemMetadataFreshness,
  summarizeStaleWardrobe,
  scorePhotoQualityMetrics,
  isExactFingerprintMatch,
  findPreScanExactDuplicate,
} from "./wardrobe_utils.js";

function getLegacyPref(store, key) {
  const cur = store.getItem(key);
  if (cur !== null) return cur;
  return key.startsWith("tanuki_") ? store.getItem("atelier_" + key.slice(7)) : null;
}

function removePrefWithLegacy(store, key) {
  store.removeItem(key);
  if (key.startsWith("tanuki_")) store.removeItem("atelier_" + key.slice(7));
}

function normalizeModePref(rawMode) {
  const clean = String(rawMode || "").trim().toLowerCase();
  const mapped = clean === "system" ? "auto" : clean;
  return VALID_MODES.includes(mapped) ? mapped : "light";
}

function normalizePalettePref(rawPalette, fallback = "classic") {
  const clean = String(rawPalette || "").trim().toLowerCase();
  return VALID_PALETTES.includes(clean) ? clean : fallback;
}

function readInitialAppearancePrefs() {
  const saved = loadSavedAppearance();
  const hasV1 = Boolean(getLegacyPref(localStorage, "tanuki_appearance_v1"));
  const legacyMode = getLegacyPref(localStorage, "tanuki_theme");
  const mode = hasV1 ? saved.mode : normalizeModePref(legacyMode || saved.mode);
  const palette = normalizePalettePref(saved.palette, "classic");
  return {
    theme: mode,
    theme_mode: mode,
    theme_palette: palette,
    theme_light_palette: normalizePalettePref(saved.lightPalette, palette),
    theme_dark_palette: normalizePalettePref(saved.darkPalette, palette),
    theme_light_wells: Boolean(saved.lightWells),
  };
}

function resolveSettingsAppearance(source = {}, fallbackToSaved = false) {
  const saved = readInitialAppearancePrefs();
  const rawMode = source.theme_mode ?? source.theme ?? (fallbackToSaved ? saved.theme_mode : "light");
  const mode = normalizeModePref(rawMode);
  const palette = normalizePalettePref(source.theme_palette ?? (fallbackToSaved ? saved.theme_palette : "classic"), "classic");
  const lightPalette = normalizePalettePref(
    source.theme_light_palette ?? (fallbackToSaved ? saved.theme_light_palette : palette),
    palette
  );
  const darkPalette = normalizePalettePref(
    source.theme_dark_palette ?? (fallbackToSaved ? saved.theme_dark_palette : palette),
    palette
  );
  const lightWells =
    typeof source.theme_light_wells === "boolean"
      ? source.theme_light_wells
      : fallbackToSaved
      ? saved.theme_light_wells
      : false;
  return { mode, palette, lightPalette, darkPalette, lightWells };
}

const FALLBACK_SUBCATEGORIES = {
  tops: ["T-Shirt", "Button-Up Shirt", "Crewneck Sweater", "Turtleneck", "Cardigan", "Hoodie / Sweatshirt", "Knit Top", "Polo", "Tank / Camisole", "Blouse"],
  bottoms: ["Straight Jeans", "Wide-Leg Jeans", "Slim Jeans", "Tailored Trousers", "Chinos", "Shorts", "Midi Skirt", "Mini Skirt", "Joggers / Sweatpants", "Cargo Pants"],
  outerwear: ["Overcoat", "Trench Coat", "Blazer", "Field / Utility Jacket", "Bomber Jacket", "Denim Jacket", "Leather Jacket", "Puffer / Parka", "Rain Shell"],
  dresses: ["Midi Dress", "Maxi Dress", "Mini Dress", "Slip Dress", "Shirt Dress", "Jumpsuit / Romper"],
  shoes: ["Low-Top Sneakers", "Running Sneakers", "Chelsea Boots", "Lace-Up Boots", "Loafers", "Dress Shoes / Oxfords", "Heels / Pumps", "Sandals / Slides", "Flats / Mules"],
  accessories: ["Tote Bag", "Crossbody Bag", "Backpack", "Belt", "Scarf", "Hat / Cap", "Beanie", "Watch / Jewelry", "Sunglasses"],
};

const FALLBACK_FASHION_COLORS = [
  { name: "Obsidian Black", hex: "#18181B", undertone: "neutral", is_neutral: true },
  { name: "Charcoal", hex: "#3F3F46", undertone: "cool", is_neutral: true },
  { name: "Heather Grey", hex: "#9CA3AF", undertone: "cool", is_neutral: true },
  { name: "Silver Mist", hex: "#D1D5DB", undertone: "cool", is_neutral: true },
  { name: "Crisp White", hex: "#FAFAFA", undertone: "neutral", is_neutral: true },
  { name: "Ivory", hex: "#F5F0E6", undertone: "warm", is_neutral: true },
  { name: "Butter Cream", hex: "#F3E5AB", undertone: "warm", is_neutral: true },
  { name: "Sand", hex: "#D6C5B3", undertone: "warm", is_neutral: true },
  { name: "Oatmeal", hex: "#C8B8A6", undertone: "warm", is_neutral: true },
  { name: "Camel", hex: "#C19A6B", undertone: "warm", is_neutral: true },
  { name: "Cognac", hex: "#9A5B32", undertone: "warm", is_neutral: true },
  { name: "Espresso", hex: "#3D2B1F", undertone: "warm", is_neutral: true },
  { name: "Chocolate", hex: "#5C3A21", undertone: "warm", is_neutral: true },
  { name: "Taupe", hex: "#8B7D70", undertone: "neutral", is_neutral: true },
  { name: "Midnight Navy", hex: "#1E293B", undertone: "cool", is_neutral: true },
  { name: "Classic Navy", hex: "#1E3A5F", undertone: "cool", is_neutral: true },
  { name: "Denim Blue", hex: "#4A6FA5", undertone: "cool", is_neutral: false },
  { name: "Slate Blue", hex: "#64748B", undertone: "cool", is_neutral: true },
  { name: "Powder Blue", hex: "#93C5FD", undertone: "cool", is_neutral: false },
  { name: "Cobalt", hex: "#2563EB", undertone: "cool", is_neutral: false },
  { name: "Teal", hex: "#0F766E", undertone: "cool", is_neutral: false },
  { name: "Forest Green", hex: "#1B4332", undertone: "cool", is_neutral: false },
  { name: "Olive", hex: "#556B2F", undertone: "warm", is_neutral: true },
  { name: "Sage", hex: "#8FA98F", undertone: "cool", is_neutral: false },
  { name: "Emerald", hex: "#059669", undertone: "cool", is_neutral: false },
  { name: "Burgundy", hex: "#6B1D2F", undertone: "warm", is_neutral: false },
  { name: "Oxblood", hex: "#4A1525", undertone: "warm", is_neutral: false },
  { name: "Crimson", hex: "#B91C1C", undertone: "warm", is_neutral: false },
  { name: "Terracotta", hex: "#B45309", undertone: "warm", is_neutral: false },
  { name: "Rust", hex: "#9A3412", undertone: "warm", is_neutral: false },
  { name: "Coral", hex: "#E07A5F", undertone: "warm", is_neutral: false },
  { name: "Blush Pink", hex: "#F4C2C2", undertone: "warm", is_neutral: false },
  { name: "Dusty Rose", hex: "#C08497", undertone: "cool", is_neutral: false },
  { name: "Mauve", hex: "#9D758C", undertone: "cool", is_neutral: false },
  { name: "Plum", hex: "#581C87", undertone: "cool", is_neutral: false },
  { name: "Lavender", hex: "#C4B5FD", undertone: "cool", is_neutral: false },
  { name: "Mustard", hex: "#D97706", undertone: "warm", is_neutral: false },
  { name: "Khaki", hex: "#C3B091", undertone: "warm", is_neutral: true },
  { name: "Stone", hex: "#D6D3D1", undertone: "neutral", is_neutral: true },
];

const DEFAULT_ABOUT_ME = {
  skin_depth: "",
  skin_undertone: "",
  face_shape: "",
  height: "",
  weight: "",
  body_build: "",
  silhouette_goal: "",
  style_notes: "",
  use_photo_for_stylist: true,
};
const SKIN_DEPTH_HEX = {
  fair: "#F5DEC8",
  light: "#EBC8A6",
  medium: "#D2A379",
  tan: "#B07C52",
  deep: "#6D442B",
};
const ABOUT_ME_LABELS = {
  skin_depth: { fair: "Fair", light: "Light", medium: "Medium", tan: "Tan", deep: "Deep" },
  skin_undertone: { warm: "Warm", cool: "Cool", neutral: "Neutral", olive: "Olive" },
  face_shape: { oval: "Oval", round: "Round", square: "Square", heart: "Heart", long: "Long" },
  body_build: { slim: "Slim", athletic: "Athletic", average: "Average", broad: "Broad", fuller: "Fuller / Plus" },
  silhouette_goal: {
    streamline: "Streamline",
    elongate: "Elongate",
    structure: "Add Structure",
    balanced: "Balanced",
    relaxed: "Relaxed",
  },
};

const state = {
  storageMode: null, // "local" | "gdrive"
  gdrive: null,
  access: {
    allowed: false,
    email: "",
    is_developer: false,
    role: "blocked",
    features: {},
  },
  serverConfig: {
    google_client_id: "",
    has_server_gemini_key: false,
    has_server_openai_key: false,
    has_server_claude_key: false,
    has_server_free_vision_key: false,
    has_server_paid_image_key: false,
    owner_weekly_scan_limit: 100,
    owner_weekly_image_limit: 100,
    owner_paid_spend_limit_cents: 1000,
    owner_paid_spend_limit_usd: "10.00",
    kv_quota_enabled: false,
    default_subcategories: FALLBACK_SUBCATEGORIES,
    fashion_colors: FALLBACK_FASHION_COLORS,
  },
  quota: null,
  adminUsage: null,
  settings: {
    name: "My Wardrobe",
    email: "",
    preferred_unit: "F",
    default_city: "",
    gemini_api_key: "",
    openai_api_key: "",
    claude_api_key: "",
    ai_provider: "auto",
    image_provider: "auto",
    auto_studio_photos: true,
    scan_photo_mode: "free-cutout",
    custom_subcategories: {},
    ...readInitialAppearancePrefs(),
    font_size: getLegacyPref(localStorage, "tanuki_font_size") || "md",
    compact_grid: getLegacyPref(localStorage, "tanuki_compact_grid") === "true",
    default_view: "wardrobe",
    explore_model_gender: getLegacyPref(localStorage, "tanuki_explore_gender") || "female",
    explore_model_photo: "",
    about_me: { ...DEFAULT_ABOUT_ME },
    saved_trends: [],
    saved_piece_ideas: [],
    weekly_trends: null,
  },
  wardrobe: [],
  outfits: [],
  calendarLogs: [],
  calendarYear: Number(todayPlainDateStr().slice(0, 4)),
  calendarMonth: Number(todayPlainDateStr().slice(5, 7)),
  calendarSelectedDate: todayPlainDateStr(),
  calendarMode: "saved",
  calendarCustomSelectedIds: [],
  calendarCustomSearch: "",
  calendarScanState: null,
  trends: [],
  recommendations: [],
  activeView: "wardrobe",
  catFilter: "all",
  subcatFilter: "all",
  brandFilter: "all",
  seasonFilter: "all",
  weatherFilter: "all",
  colorFilters: [],
  sortBy: "date",
  sortDir: "desc",
  searchQuery: "",
  favOnly: false,
  weatherCondition: "sunny",
  stagedItems: [],
  selectedStagedIds: [],
  scanQueue: [],
  isScanningBatch: false,
  isSavingQueue: false,
  blockingSaveActive: false,
  editColors: [],
  editPhotoSide: "front",
  editPhotoPreviewOriginal: false,
  editingItemId: null,
  pendingSaveOutfitIndex: null,
  pendingSwap: null,
  exploreCategory: "all",
  exploreExamples: [],
  siteWeeklyTrends: null,
  tryOnImages: {},
  activeInspiration: null,
  shopCheck: {
    mode: "photo",
    photo: null,
    productUrl: "",
    productMeta: null,
    urlWarning: "",
    blockedNotice: "",
    loading: false,
    result: null,
    candidate: null,
    addedToWardrobe: false,
    savedToWishlist: false,
  },
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const WARDROBE_PLACEHOLDER_IMG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 375"><rect width="300" height="375" fill="#f3f1ed"/><path d="M112 132l24-16c6 8 22 8 28 0l24 16 18 18-14 26-14-7v72h-56v-72l-14 7-14-26 18-18z" fill="#e5e0d8" stroke="#9ca3af" stroke-width="4" stroke-linejoin="round"/><text x="150" y="274" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#78716c">No photo</text></svg>'
  );

function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function toast(msg, isError = false) {
  const root = $("#toast-root");
  if (!root) return;
  const el = document.createElement("div");
  el.className = `toast${isError ? " error" : ""}`;
  el.setAttribute("role", isError ? "alert" : "status");
  el.setAttribute("aria-live", isError ? "assertive" : "polite");
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => el.remove(), isError ? 6000 : 3500);
}

let _lastGlobalErrMsg = "";
let _lastGlobalErrAt = 0;
const MAX_SESSION_ERRORS = 50;
const sessionErrorLog = [];

function recordSessionError(entry = {}) {
  const rawMsg = String(entry.message || "Unknown error").trim();
  if (!rawMsg) return;
  const cleanEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    kind: entry.kind === "api" ? "api" : "runtime",
    label: String(entry.label || (entry.kind === "api" ? "API Error" : "Runtime Error")),
    message: rawMsg.length > 400 ? `${rawMsg.slice(0, 397)}…` : rawMsg,
    detail: entry.detail ? String(entry.detail).slice(0, 1800) : "",
    route: entry.route ? String(entry.route).slice(0, 120) : "",
    status: Number.isFinite(Number(entry.status)) ? Number(entry.status) : null,
    view: state.activeView || "unknown",
  };
  sessionErrorLog.unshift(cleanEntry);
  if (sessionErrorLog.length > MAX_SESSION_ERRORS) {
    sessionErrorLog.length = MAX_SESSION_ERRORS;
  }
  updateSystemErrorBadge();
  if (state.activeSettingsTab === "system" && isAdminOrDeveloper()) {
    renderSystemErrorLog();
  }
}

function updateSystemErrorBadge() {
  const badge = $("#settings-system-err-badge");
  if (!badge) return;
  const count = sessionErrorLog.length;
  badge.textContent = String(count);
  badge.classList.toggle("hidden", count === 0 || !isAdminOrDeveloper());
}

function renderSystemErrorLog() {
  const wrap = $("#system-error-log-list");
  if (!wrap) return;
  const filterVal = $("#system-errors-filter")?.value || "all";
  const rows =
    filterVal === "all"
      ? sessionErrorLog
      : sessionErrorLog.filter((e) => e.kind === filterVal);
  if (!rows.length) {
    wrap.innerHTML = `<div class="system-error-empty">No ${filterVal === "all" ? "" : `${esc(filterVal)} `}errors captured in this session.</div>`;
    return;
  }
  wrap.innerHTML = rows
    .map((entry) => {
      const timeStr = new Date(entry.timestamp).toLocaleTimeString();
      const meta = [
        entry.status ? `HTTP ${entry.status}` : "",
        entry.route || "",
        `view: ${entry.view}`,
      ]
        .filter(Boolean)
        .join(" · ");
      const detailHtml = entry.detail
        ? `<details class="system-error-detail"><summary>Details / Stack Trace</summary><pre>${esc(entry.detail)}</pre></details>`
        : "";
      return `<article class="system-error-item is-${esc(entry.kind)}">
        <div class="system-error-top">
          <span class="system-error-badge is-${esc(entry.kind)}">${esc(entry.label)}</span>
          <span class="system-error-meta">${esc(timeStr)}${meta ? ` · ${esc(meta)}` : ""}</span>
        </div>
        <p class="system-error-msg">${esc(entry.message)}</p>
        ${detailHtml}
      </article>`;
    })
    .join("");
}

async function runSystemHealthCheck() {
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

function showGlobalErrorToast(rawErr, { label = "Runtime Error", kind = "runtime" } = {}) {
  const name = rawErr?.name || "";
  if (name === "AbortError") return;
  const msg = String(rawErr?.message || rawErr || "").trim();
  if (!msg || msg === "Script error." || /ResizeObserver loop/i.test(msg)) return;
  recordSessionError({
    kind,
    label,
    message: msg,
    detail: rawErr?.stack || "",
  });
  const now = Date.now();
  if (msg === _lastGlobalErrMsg && now - _lastGlobalErrAt < 4000) return;
  _lastGlobalErrMsg = msg;
  _lastGlobalErrAt = now;
  const shortMsg = msg.length > 160 ? `${msg.slice(0, 157)}…` : msg;
  toast(`Something went wrong: ${shortMsg}`, true);
}

function bindGlobalErrorHandlers() {
  window.addEventListener("error", (event) => {
    // Ignore missing image/resource load errors (handled via inline fallbacks).
    if (event.target && event.target !== window) return;
    showGlobalErrorToast(event.error || event.message, { label: "Runtime Error", kind: "runtime" });
  });
  window.addEventListener("unhandledrejection", (event) => {
    showGlobalErrorToast(event.reason, { label: "Unhandled Promise", kind: "runtime" });
  });
}

bindGlobalErrorHandlers();

function isAdminOrDeveloper() {
  return Boolean(state.access?.is_developer || state.access?.is_admin);
}

function hasFeature(featureKey) {
  if (isAdminOrDeveloper()) return true;
  return Boolean(state.access?.features?.[featureKey]);
}

async function api(path, options = {}) {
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
    const errMsg = data.error || `Request failed (${res.status})`;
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

async function verifyAccountAccess(email) {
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

function toDisplayTemp(tempF) {
  if (state.settings?.preferred_unit === "C") {
    return `${Math.round(((tempF - 32) * 5) / 9)}°C`;
  }
  return `${Math.round(tempF)}°F`;
}

function inputTempToF(val) {
  const num = Number(val);
  if (Number.isNaN(num)) return 68;
  if (state.settings?.preferred_unit === "C") {
    return Math.round((num * 9) / 5 + 32);
  }
  return Math.round(num);
}

function fToInputTemp(tempF) {
  if (state.settings?.preferred_unit === "C") {
    return Math.round(((tempF - 32) * 5) / 9);
  }
  return Math.round(tempF);
}

/* ---------- COLOR SCIENCE & SUBCATEGORY HELPERS ---------- */

function hexToRgb(hex) {
  const clean = String(hex || "#3F3F46").trim().replace(/^#/, "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return [63, 63, 70];
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function nearestFashionColor(hex) {
  const [r1, g1, b1] = hexToRgb(hex);
  const palette = state.serverConfig.fashion_colors?.length
    ? state.serverConfig.fashion_colors
    : FALLBACK_FASHION_COLORS;
  let best = palette[0];
  let bestDist = Infinity;
  for (const entry of palette) {
    const [r2, g2, b2] = hexToRgb(entry.hex);
    const rmean = (r1 + r2) / 2;
    const dr = r1 - r2;
    const dg = g1 - g2;
    const db = b1 - b2;
    const dist = Math.sqrt((2 + rmean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rmean) / 256) * db * db);
    if (dist < bestDist) {
      bestDist = dist;
      best = entry;
    }
  }
  return best;
}

function normalizeItemColors(item) {
  const raw = Array.isArray(item?.colors) ? item.colors : [];
  const hexes = [];
  for (const c of raw) {
    const hx = typeof c === "string" ? c : c?.hex;
    if (hx && /^#[0-9a-fA-F]{6}$/.test(hx.trim())) {
      hexes.push(hx.trim().toUpperCase());
    }
  }
  if (!hexes.length) {
    const p = String(item?.primary_hex || "#3F3F46").trim().toUpperCase();
    hexes.push(/^#[0-9A-F]{6}$/.test(p) ? p : "#3F3F46");
    const s = String(item?.secondary_hex || "").trim().toUpperCase();
    if (/^#[0-9A-F]{6}$/.test(s) && s !== hexes[0]) {
      hexes.push(s);
    }
  }
  const unique = Array.from(new Set(hexes));
  return unique.map((hx) => ({
    hex: hx,
    name: nearestFashionColor(hx).name,
  }));
}

function categoryUsesFit(category) {
  return !["shoes", "accessories"].includes(String(category || "").toLowerCase());
}

function getMaterialLabel(category) {
  return categoryUsesFit(category) ? "Fabric" : "Material";
}

function getDefaultMaterial(category) {
  const cat = String(category || "").toLowerCase();
  if (cat === "shoes" || cat === "accessories") return "Leather";
  return "Cotton";
}

function isItemOutdated(item) {
  return assessItemMetadataFreshness(item, {
    currentMetadataVersion: CURRENT_METADATA_VERSION,
    currentSchemaVersion: CURRENT_SCHEMA_VERSION,
  }).isStale;
}

function upgradeWardrobeItem(item, stampCurrent = false) {
  const colors = normalizeItemColors(item);
  const cat = item.category || "tops";
  const defaults = getSubcategoriesForCategory(cat);
  const subcat = (item.subcategory || "").trim() || defaults[0] || "Everyday Piece";
  const upgraded = {
    ...item,
    brand: (item.brand || "").trim(),
    category: cat,
    subcategory: subcat,
    colors,
    primary_hex: colors[0].hex,
    primary_color: colors[0].name,
    fabric: (item.fabric || "").trim() || getDefaultMaterial(cat),
    fit: categoryUsesFit(cat) ? ((item.fit || "").trim() || "Regular") : "",
    formality: Number.isFinite(Number(item.formality)) ? Number(item.formality) : 3,
    temp_min_f: Number.isFinite(Number(item.temp_min_f)) ? Number(item.temp_min_f) : 45,
    temp_max_f: Number.isFinite(Number(item.temp_max_f)) ? Number(item.temp_max_f) : 80,
    weather_tags: Array.isArray(item.weather_tags) ? item.weather_tags : [],
    style_tags: Array.isArray(item.style_tags) ? item.style_tags : [],
    seasons: Array.isArray(item.seasons) && item.seasons.length ? item.seasons : ["all"],
    wear_count: Number.isFinite(Number(item.wear_count)) ? Number(item.wear_count) : 0,
  };
  if (stampCurrent) {
    upgraded.schema_version = CURRENT_SCHEMA_VERSION;
    upgraded.metadata_version = CURRENT_METADATA_VERSION;
  }
  return upgraded;
}

async function syncOutdatedWardrobeItems() {
  const outdatedCount = state.wardrobe.filter(isItemOutdated).length;
  if (!outdatedCount) {
    toast("All wardrobe items are already up to date.");
    return;
  }
  state.wardrobe = state.wardrobe.map((item) =>
    isItemOutdated(item) ? upgradeWardrobeItem(item, true) : item
  );
  await persistAll();
  renderWardrobe();
  renderStats();
  toast(`Synced ${outdatedCount} ${outdatedCount === 1 ? "item" : "items"} to the latest wardrobe format.`);
}

function upgradeOutfit(outfit) {
  return {
    ...outfit,
    item_ids: Array.isArray(outfit?.item_ids) ? outfit.item_ids : [],
    tips_applied: Array.isArray(outfit?.tips_applied) ? outfit.tips_applied : [],
    is_favorite: Boolean(outfit?.is_favorite),
    wear_count: Number.isFinite(Number(outfit?.wear_count)) ? Number(outfit.wear_count) : 0,
  };
}

function normalizeAboutMe(raw = null) {
  const r = raw && typeof raw === "object" ? raw : {};
  const pickEnum = (val, map) => {
    const clean = String(val || "").trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(map, clean) ? clean : "";
  };
  return {
    skin_depth: pickEnum(r.skin_depth, ABOUT_ME_LABELS.skin_depth),
    skin_undertone: pickEnum(r.skin_undertone, ABOUT_ME_LABELS.skin_undertone),
    face_shape: pickEnum(r.face_shape, ABOUT_ME_LABELS.face_shape),
    height: String(r.height || "").trim().slice(0, 24),
    weight: String(r.weight || "").trim().slice(0, 24),
    body_build: pickEnum(r.body_build, ABOUT_ME_LABELS.body_build),
    silhouette_goal: pickEnum(r.silhouette_goal, ABOUT_ME_LABELS.silhouette_goal),
    style_notes: String(r.style_notes || "").trim().slice(0, 160),
    use_photo_for_stylist: r.use_photo_for_stylist !== false,
  };
}

function hasAboutMeDetails(am) {
  const a = am && typeof am === "object" ? am : DEFAULT_ABOUT_ME;
  return Boolean(
    a.skin_depth ||
      a.skin_undertone ||
      a.face_shape ||
      a.height ||
      a.weight ||
      a.body_build ||
      a.silhouette_goal ||
      a.style_notes
  );
}

function getAboutMePayload() {
  const am = normalizeAboutMe(state.settings.about_me);
  return hasAboutMeDetails(am) ? am : null;
}

function getAboutMeAiFields({ includePhoto = false } = {}) {
  const aboutMe = getAboutMePayload();
  const photo = String(state.settings.explore_model_photo || "").trim();
  const canSendPhoto =
    includePhoto &&
    !state.access?.is_guest &&
    Boolean(photo) &&
    state.settings.about_me?.use_photo_for_stylist !== false &&
    hasEffectiveTextAi();
  return {
    ...(aboutMe ? { about_me: aboutMe } : {}),
    ...(canSendPhoto ? { user_photo_data: photo } : {}),
  };
}

function updateSkinDepthSwatch(val) {
  const swatch = $("#skin-depth-swatch");
  if (!swatch) return;
  const hex = SKIN_DEPTH_HEX[String(val || "").trim().toLowerCase()] || "";
  swatch.style.background = hex || "transparent";
  swatch.classList.toggle("is-empty", !hex);
}

function renderStylistAboutMeBar() {
  const bar = $("#stylist-about-me-bar");
  const tagsEl = $("#stylist-about-tags");
  const editBtn = $("#stylist-edit-about-me-btn");
  if (!bar || !tagsEl) return;

  const am = normalizeAboutMe(state.settings.about_me);
  const isGuest = Boolean(state.access?.is_guest);
  const hasPhoto = Boolean(String(state.settings.explore_model_photo || "").trim());
  const photoVisionActive = hasPhoto && !isGuest && am.use_photo_for_stylist !== false;
  const hasDetails = hasAboutMeDetails(am);

  if (!hasDetails && !photoVisionActive) {
    if (isGuest) {
      bar.classList.add("hidden");
      tagsEl.innerHTML = "";
      return;
    }
    bar.classList.remove("hidden");
    tagsEl.innerHTML = `<span class="muted">Add optional About Me profile for personalized AI styling</span>`;
    if (editBtn) editBtn.textContent = "Set Up →";
    return;
  }

  const tags = [];
  const depthLabel = ABOUT_ME_LABELS.skin_depth[am.skin_depth];
  const underLabel = ABOUT_ME_LABELS.skin_undertone[am.skin_undertone];
  if (depthLabel && underLabel) {
    tags.push(`<span class="stat-pill">${esc(`${depthLabel} · ${underLabel}`)}</span>`);
  } else if (depthLabel) {
    tags.push(`<span class="stat-pill">${esc(`${depthLabel} skin`)}</span>`);
  } else if (underLabel) {
    tags.push(`<span class="stat-pill">${esc(`${underLabel} undertone`)}</span>`);
  }
  if (am.face_shape) {
    tags.push(`<span class="stat-pill">${esc(`${ABOUT_ME_LABELS.face_shape[am.face_shape]} face`)}</span>`);
  }
  if (am.body_build) {
    tags.push(`<span class="stat-pill">${esc(`${ABOUT_ME_LABELS.body_build[am.body_build]} build`)}</span>`);
  }
  if (am.height) tags.push(`<span class="stat-pill">${esc(am.height)}</span>`);
  if (am.weight) tags.push(`<span class="stat-pill">${esc(am.weight)}</span>`);
  if (am.silhouette_goal) {
    tags.push(`<span class="stat-pill">${esc(ABOUT_ME_LABELS.silhouette_goal[am.silhouette_goal])}</span>`);
  }
  if (am.style_notes) {
    const shortNote = am.style_notes.length > 36 ? `${am.style_notes.slice(0, 35)}…` : am.style_notes;
    tags.push(`<span class="stat-pill" title="${esc(am.style_notes)}">${esc(shortNote)}</span>`);
  }
  if (photoVisionActive) {
    tags.push(`<span class="about-tier-tag is-free">Profile Photo · Free Vision</span>`);
  }

  tagsEl.innerHTML = tags.join("");
  if (editBtn) editBtn.textContent = "Edit About Me →";
  bar.classList.remove("hidden");
}

function migrateSettings(raw = {}, fallbacks = {}) {
  const s = raw && typeof raw === "object" ? raw : {};
  const ap = resolveSettingsAppearance(s, true);
  return {
    ...s,
    name: s.name || fallbacks.name || "My Wardrobe",
    email: s.email || fallbacks.email || "",
    preferred_unit: s.preferred_unit || "F",
    default_city: s.default_city || "",
    gemini_api_key: s.gemini_api_key || "",
    openai_api_key: s.openai_api_key || "",
    claude_api_key: s.claude_api_key || "",
    ai_provider: ["auto", "gemini", "openai", "claude"].includes(s.ai_provider) ? s.ai_provider : "auto",
    image_provider: ["auto", "openai", "gemini"].includes(s.image_provider) ? s.image_provider : "auto",
    auto_studio_photos: s.auto_studio_photos !== false,
    scan_photo_mode: ["free-cutout", "ai-studio", "original"].includes(s.scan_photo_mode) ? s.scan_photo_mode : "free-cutout",
    custom_subcategories: s.custom_subcategories && typeof s.custom_subcategories === "object" ? s.custom_subcategories : {},
    theme: ap.mode,
    theme_mode: ap.mode,
    theme_palette: ap.palette,
    theme_light_palette: ap.lightPalette,
    theme_dark_palette: ap.darkPalette,
    theme_light_wells: ap.lightWells,
    font_size: s.font_size || getLegacyPref(localStorage, "tanuki_font_size") || "md",
    compact_grid: s.compact_grid ?? (getLegacyPref(localStorage, "tanuki_compact_grid") === "true"),
    default_view: s.default_view || "wardrobe",
    explore_model_gender: s.explore_model_gender || getLegacyPref(localStorage, "tanuki_explore_gender") || "female",
    explore_model_photo: s.explore_model_photo || "",
    about_me: normalizeAboutMe(s.about_me),
    saved_trends: Array.isArray(s.saved_trends) ? s.saved_trends : [],
    saved_trips: Array.isArray(s.saved_trips) ? s.saved_trips : [],
    saved_piece_ideas: Array.isArray(s.saved_piece_ideas) ? s.saved_piece_ideas : [],
    weekly_trends: s.weekly_trends || null,
    schema_version: CURRENT_SCHEMA_VERSION,
    setup_completed: true,
  };
}

function getSubcategoriesForCategory(cat) {
  const baseMap = state.serverConfig.default_subcategories || FALLBACK_SUBCATEGORIES;
  const list = [...(baseMap[cat] || [])];
  const seen = new Set(list.map((s) => s.toLowerCase()));

  const addUnique = (val) => {
    const clean = String(val || "").trim();
    if (!clean) return;
    if (!seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      list.push(clean);
    }
  };

  (state.settings.custom_subcategories?.[cat] || []).forEach(addUnique);
  state.wardrobe.filter((i) => i.category === cat).forEach((i) => addUnique(i.subcategory));
  state.scanQueue.filter((q) => q.category === cat).forEach((q) => addUnique(q.subcategory));
  return list;
}

function getAllSubcategoriesMap() {
  const cats = ["tops", "bottoms", "outerwear", "dresses", "shoes", "accessories"];
  return Object.fromEntries(cats.map((c) => [c, getSubcategoriesForCategory(c)]));
}

async function registerCustomSubcategory(cat, rawName, options = {}) {
  const cleaned = String(rawName || "")
    .trim()
    .slice(0, 50)
    .split(/\s+/)
    .map((w) => (w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ");
  if (!cleaned) return null;

  const existing = getSubcategoriesForCategory(cat);
  const match = existing.find((s) => s.toLowerCase() === cleaned.toLowerCase());
  if (match) return match;

  if (!state.settings.custom_subcategories) {
    state.settings.custom_subcategories = {};
  }
  if (!Array.isArray(state.settings.custom_subcategories[cat])) {
    state.settings.custom_subcategories[cat] = [];
  }
  state.settings.custom_subcategories[cat].push(cleaned);
  if (!options.skipPersist) {
    await persistSettingsOnly();
  }
  return cleaned;
}

function populateSubcategorySelect(selectEl, cat, selectedSubcat = "") {
  const options = getSubcategoriesForCategory(cat);
  let target = String(selectedSubcat || "").trim();
  if (target) {
    const found = options.find((o) => o.toLowerCase() === target.toLowerCase());
    if (found) {
      target = found;
    } else {
      options.push(target);
    }
  } else {
    target = options[0] || "";
  }

  selectEl.innerHTML =
    options.map((opt) => `<option value="${esc(opt)}" ${opt === target ? "selected" : ""}>${esc(opt)}</option>`).join("") +
    `<option value="__new__">+ Create New Subcategory...</option>`;
}

function pickNewColor(anchorEl, onPicked) {
  const editor = anchorEl?.closest?.(".field")?.querySelector?.(".color-chips-editor");
  const picker = document.createElement("input");
  picker.type = "color";
  picker.value = "#3F3F46";

  let tempChip = null;
  if (editor) {
    tempChip = document.createElement("div");
    tempChip.className = "color-picker-chip";
    tempChip.innerHTML = `<span class="chip-color-label">New Color</span>`;
    tempChip.prepend(picker);
    editor.appendChild(tempChip);
    void tempChip.offsetWidth;
  } else {
    const rect = anchorEl?.getBoundingClientRect?.();
    picker.style.position = "fixed";
    picker.style.left = `${rect ? Math.max(8, Math.round(rect.left)) : 16}px`;
    picker.style.top = `${rect ? Math.max(8, Math.round(rect.bottom + 4)) : 16}px`;
    picker.style.width = "28px";
    picker.style.height = "28px";
    picker.style.opacity = "0.01";
    picker.style.zIndex = "999";
    document.body.appendChild(picker);
    void picker.offsetWidth;
  }

  let committed = false;
  const removeEl = () => (tempChip || picker).remove();
  const cleanup = () => setTimeout(removeEl, 50);

  picker.addEventListener("change", () => {
    if (committed) return;
    committed = true;
    const hx = picker.value.toUpperCase();
    onPicked({ hex: hx, name: nearestFashionColor(hx).name });
    cleanup();
  });
  picker.addEventListener("cancel", cleanup);
  picker.addEventListener("blur", () => {
    setTimeout(() => {
      const target = tempChip || picker;
      if (!committed && document.body.contains(target)) target.remove();
    }, 300);
  });

  try {
    if (typeof picker.showPicker === "function") {
      picker.showPicker();
    } else {
      picker.click();
    }
  } catch {
    picker.click();
  }
}

/* ---------- BLOCKING SAVE OVERLAY ---------- */

function formatBytesLabel(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${Math.round(n)} B`;
}

function createDriveProgressReporter(basePct, spanPct, labelPrefix = "Uploading to Google Drive") {
  return ({ phase, loaded = 0, total = 0, percent = 0, attempt = 0 } = {}) => {
    if (phase === "retrying") {
      updateBlockingSaveOverlay({
        status: `Connection hiccup — retrying Google Drive (${attempt})…`,
        progress: basePct,
        confirming: true,
      });
      return;
    }
    if (phase === "confirming") {
      const sizeText = total > 0 ? ` (${formatBytesLabel(total)})` : "";
      updateBlockingSaveOverlay({
        status: `Uploaded${sizeText} — waiting for Google Drive to confirm…`,
        progress: Math.min(97, Math.round(basePct + spanPct)),
        confirming: true,
      });
      return;
    }
    const ratio = total > 0 ? Math.min(1, loaded / total) : Math.min(1, percent / 100);
    const mapped = Math.min(95, Math.round(basePct + ratio * spanPct));
    const detail = total > 0
      ? `${formatBytesLabel(loaded)} / ${formatBytesLabel(total)}`
      : `${Math.round(ratio * 100)}%`;
    updateBlockingSaveOverlay({
      status: `${labelPrefix}… ${detail}`,
      progress: mapped,
      confirming: false,
    });
  };
}

function showBlockingSaveOverlay({
  title = "Saving to your wardrobe now…",
  status = "Preparing pieces…",
  note = "Please wait — don't close this tab or click anything until saving finishes.",
  progress = 0,
  confirming = false,
} = {}) {
  state.blockingSaveActive = true;
  document.body?.setAttribute("aria-busy", "true");
  const overlay = $("#blocking-save-overlay");
  const titleEl = $("#blocking-save-title");
  const statusEl = $("#blocking-save-status");
  const noteEl = $("#blocking-save-note");
  const pctEl = $("#blocking-save-pct");
  const barEl = $("#blocking-save-bar-fill");
  const pct = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
  if (titleEl) titleEl.textContent = title;
  if (statusEl) statusEl.textContent = status;
  if (noteEl) noteEl.textContent = note;
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (barEl) {
    barEl.style.width = `${pct}%`;
    barEl.classList.toggle("is-confirming", Boolean(confirming));
  }
  overlay?.classList.remove("hidden");
}

function updateBlockingSaveOverlay({ title, status, note, progress, confirming } = {}) {
  if (title !== undefined) {
    const titleEl = $("#blocking-save-title");
    if (titleEl) titleEl.textContent = title;
  }
  if (status !== undefined) {
    const statusEl = $("#blocking-save-status");
    if (statusEl) statusEl.textContent = status;
  }
  if (note !== undefined) {
    const noteEl = $("#blocking-save-note");
    if (noteEl) noteEl.textContent = note;
  }
  if (progress !== undefined) {
    const pct = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
    const pctEl = $("#blocking-save-pct");
    if (pctEl) pctEl.textContent = `${pct}%`;
    const barEl = $("#blocking-save-bar-fill");
    if (barEl) barEl.style.width = `${pct}%`;
  }
  if (confirming !== undefined) {
    const barEl = $("#blocking-save-bar-fill");
    if (barEl) barEl.classList.toggle("is-confirming", Boolean(confirming));
  }
}

function hideBlockingSaveOverlay() {
  state.blockingSaveActive = false;
  document.body?.removeAttribute("aria-busy");
  const barEl = $("#blocking-save-bar-fill");
  if (barEl) barEl.classList.remove("is-confirming");
  $("#blocking-save-overlay")?.classList.add("hidden");
}

/* ---------- STORAGE PERSISTENCE ABSTRACTION ---------- */

async function persistAll(options = {}) {
  if (state.storageMode === "gdrive" && state.gdrive) {
    await state.gdrive.saveAll(
      {
        items: state.wardrobe,
        outfits: state.outfits,
        calendar_logs: state.calendarLogs,
        settings: state.settings,
      },
      {
        onProgress: typeof options?.onUploadProgress === "function" ? options.onUploadProgress : null,
      }
    );
    updateStorageIndicators();
  } else {
    await LocalBrowserStore.replaceAll({
      items: state.wardrobe,
      outfits: state.outfits,
      calendar_logs: state.calendarLogs,
      settings: state.settings,
    });
  }
}

async function persistCalendarLog(entry) {
  const idx = state.calendarLogs.findIndex((c) => c.id === entry.id);
  if (idx >= 0) {
    state.calendarLogs[idx] = entry;
  } else {
    state.calendarLogs.unshift(entry);
  }
  state.calendarLogs.sort((a, b) => comparePlainDates(b.date || "", a.date || "") || (b.created_at || "").localeCompare(a.created_at || ""));
  if (state.storageMode === "gdrive") {
    await persistAll();
  } else {
    await LocalBrowserStore.saveCalendarLog(entry);
  }
}

async function removeCalendarLog(entryId) {
  state.calendarLogs = state.calendarLogs.filter((c) => c.id !== entryId);
  if (state.storageMode === "gdrive") {
    await persistAll();
  } else {
    await LocalBrowserStore.deleteCalendarLog(entryId);
  }
}

async function persistSettingsOnly() {
  if (state.storageMode === "gdrive") {
    await persistAll();
  } else {
    await LocalBrowserStore.saveSettings(state.settings);
  }
}

async function persistItem(item, options = {}) {
  const normalized = upgradeWardrobeItem(item);
  const prevWardrobe = [...state.wardrobe];
  const idx = state.wardrobe.findIndex((i) => i.id === normalized.id);
  if (idx >= 0) {
    state.wardrobe[idx] = normalized;
  } else {
    state.wardrobe.unshift(normalized);
  }
  try {
    if (state.storageMode === "gdrive") {
      await persistAll({ onUploadProgress: options?.onUploadProgress });
    } else {
      await LocalBrowserStore.saveItem(normalized);
    }
  } catch (err) {
    state.wardrobe = prevWardrobe;
    throw err;
  }
}

async function persistItemsBatch(items, options = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const normalizedList = list.map((item) => upgradeWardrobeItem(item));
  const prevWardrobe = [...state.wardrobe];
  const existingIds = new Set(state.wardrobe.map((i) => String(i.id)));
  const additions = [];
  const seenBatchIds = new Set();

  for (const normalized of normalizedList) {
    const idKey = String(normalized.id);
    if (seenBatchIds.has(idKey)) continue;
    seenBatchIds.add(idKey);
    if (existingIds.has(idKey)) {
      const existingIdx = state.wardrobe.findIndex((i) => String(i.id) === idKey);
      if (existingIdx >= 0) state.wardrobe[existingIdx] = normalized;
    } else {
      additions.push(normalized);
      existingIds.add(idKey);
    }
  }
  if (additions.length) {
    state.wardrobe = [...additions, ...state.wardrobe];
  }

  try {
    if (state.storageMode === "gdrive" && state.gdrive) {
      await persistAll({ onUploadProgress: options?.onUploadProgress });
    } else {
      for (let i = 0; i < normalizedList.length; i += 1) {
        const normalized = normalizedList[i];
        await LocalBrowserStore.saveItem(normalized);
        if (typeof options?.onLocalProgress === "function") {
          options.onLocalProgress(i + 1, normalizedList.length, normalized);
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    return normalizedList;
  } catch (err) {
    state.wardrobe = prevWardrobe;
    throw err;
  }
}

async function removeItem(itemId, options = {}) {
  const prevWardrobe = [...state.wardrobe];
  state.wardrobe = state.wardrobe.filter((i) => i.id !== itemId);
  try {
    if (state.storageMode === "gdrive") {
      await persistAll({ onUploadProgress: options?.onUploadProgress });
    } else {
      await LocalBrowserStore.deleteItem(itemId);
    }
  } catch (err) {
    state.wardrobe = prevWardrobe;
    throw err;
  }
}

async function persistOutfit(outfit) {
  const idx = state.outfits.findIndex((o) => o.id === outfit.id);
  if (idx >= 0) {
    state.outfits[idx] = outfit;
  } else {
    state.outfits.unshift(outfit);
  }
  if (state.storageMode === "gdrive") {
    await persistAll();
  } else {
    await LocalBrowserStore.saveOutfit(outfit);
  }
}

async function removeOutfit(outfitId) {
  state.outfits = state.outfits.filter((o) => o.id !== outfitId);
  if (state.storageMode === "gdrive") {
    await persistAll();
  } else {
    await LocalBrowserStore.deleteOutfit(outfitId);
  }
}

/* ---------- IMAGE COMPRESSION & MULTI-COLOR EXTRACTION ---------- */

function rgbToHex(r, g, b) {
  const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function rgbDist(hexA, hexB) {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

async function computeFileSha256(file) {
  try {
    if (!file || typeof file.arrayBuffer !== "function" || !crypto?.subtle) return "";
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return "";
  }
}

function processImageFile(file) {
  return new Promise((resolve, reject) => {
    const hashPromise = computeFileSha256(file);
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Unsupported image format."));
      img.onload = async () => {
        const maxDim = 720;
        let w = img.naturalWidth || 600;
        let h = img.naturalHeight || 600;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);

        const sampleW = 64;
        const sampleH = 64;
        const mini = document.createElement("canvas");
        mini.width = sampleW;
        mini.height = sampleH;
        const mctx = mini.getContext("2d");
        mctx.drawImage(canvas, 0, 0, sampleW, sampleH);
        const pixels = mctx.getImageData(0, 0, sampleW, sampleH).data;

        const buckets = new Map();
        const x0 = Math.floor(sampleW * 0.22);
        const x1 = Math.floor(sampleW * 0.78);
        const y0 = Math.floor(sampleH * 0.18);
        const y1 = Math.floor(sampleH * 0.82);
        let totalSampled = 0;
        let lumSum = 0;

        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const idx = (y * sampleW + x) * 4;
            if (pixels[idx + 3] < 120) continue;
            totalSampled += 1;
            const r = pixels[idx];
            const g = pixels[idx + 1];
            const b = pixels[idx + 2];
            lumSum += 0.299 * r + 0.587 * g + 0.114 * b;
            const key = `${Math.round(r / 28) * 28},${Math.round(g / 28) * 28},${Math.round(b / 28) * 28}`;
            const cur = buckets.get(key) || { count: 0, rSum: 0, gSum: 0, bSum: 0 };
            cur.count += 1;
            cur.rSum += r;
            cur.gSum += g;
            cur.bSum += b;
            buckets.set(key, cur);
          }
        }

        const sorted = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
        const extractedHexes = [];
        const minCount = Math.max(8, totalSampled * 0.11);

        for (const bucket of sorted) {
          const hx = rgbToHex(bucket.rSum / bucket.count, bucket.gSum / bucket.count, bucket.bSum / bucket.count);
          if (extractedHexes.length === 0) {
            extractedHexes.push(hx);
          } else if (
            bucket.count >= minCount &&
            extractedHexes.length < 4 &&
            extractedHexes.every((prev) => rgbDist(prev, hx) >= 52)
          ) {
            extractedHexes.push(hx);
          }
        }
        if (!extractedHexes.length) extractedHexes.push("#3F3F46");

        const dataUrl = canvas.toDataURL("image/jpeg", 0.80);
        const scanMaxDim = 384;
        let sw = w;
        let sh = h;
        if (sw > scanMaxDim || sh > scanMaxDim) {
          const scanScale = scanMaxDim / Math.max(sw, sh);
          sw = Math.max(1, Math.round(sw * scanScale));
          sh = Math.max(1, Math.round(sh * scanScale));
        }
        let scanDataUrl;
        if (sw === w && sh === h) {
          scanDataUrl = canvas.toDataURL("image/jpeg", 0.78);
        } else {
          const scanCanvas = document.createElement("canvas");
          scanCanvas.width = sw;
          scanCanvas.height = sh;
          const sctx = scanCanvas.getContext("2d");
          sctx.drawImage(canvas, 0, 0, sw, sh);
          scanDataUrl = scanCanvas.toDataURL("image/jpeg", 0.78);
        }
        const fingerprint = computeCanvasFingerprint(canvas);
        imageFingerprintCache.set(dataUrl, fingerprint);
        const photoQuality = evaluateCanvasPhotoQuality(
          canvas,
          img.naturalWidth || w,
          img.naturalHeight || h
        );
        const originalHash = await hashPromise;
        resolve({
          dataUrl,
          scanDataUrl,
          originalHash,
          fingerprint,
          photoQuality,
          dominantHex: extractedHexes[0],
          secondaryHex: extractedHexes[1] || "",
          extractedHexes,
          filename: file.name,
          stats: {
            width: img.naturalWidth || w,
            height: img.naturalHeight || h,
            uniqueBuckets: buckets.size,
            meanBrightness: totalSampled ? Math.round(lumSum / totalSampled) : 128,
          },
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function shrinkDataUrlForScan(dataUrl, maxDim = 384, quality = 0.78) {
  if (
    !dataUrl ||
    typeof dataUrl !== "string" ||
    !dataUrl.startsWith("data:image/") ||
    dataUrl.startsWith("data:image/svg")
  ) {
    return Promise.resolve(dataUrl || "");
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(dataUrl);
    img.onload = () => {
      try {
        const origW = img.naturalWidth || 0;
        const origH = img.naturalHeight || 0;
        if (!origW || !origH || (origW <= maxDim && origH <= maxDim)) {
          resolve(dataUrl);
          return;
        }
        const scale = maxDim / Math.max(origW, origH);
        const w = Math.max(1, Math.round(origW * scale));
        const h = Math.max(1, Math.round(origH * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      } catch {
        resolve(dataUrl);
      }
    };
    img.src = dataUrl;
  });
}

const imageFingerprintCache = new Map();
const photoQualityCache = new Map();

const PHOTO_QUALITY_TIPS = {
  sharpness: "Tip: hold steady or tap to focus for a sharper shot.",
  lighting: "Tip: brighter, even daylight improves color and detail accuracy.",
  contrast: "Tip: shoot against a plain wall or floor that contrasts with the piece.",
  framing: "Tip: step back slightly so the whole item fits with margin.",
};

function photoQualityTierLabel(tier) {
  if (tier === "great") return "Great";
  if (tier === "good") return "Good";
  return "Low";
}

function formatPhotoQualityMeta(q) {
  if (!q) return "";
  const hasLocal = typeof q.local_score === "number" && Number.isFinite(q.local_score);
  const hasAi = typeof q.ai_score === "number" && Number.isFinite(q.ai_score);
  if (hasLocal && hasAi) return `Local ${q.local_score}% · AI ${q.ai_score}%`;
  if (hasLocal) return `Local ${q.local_score}%`;
  if (hasAi) return `AI ${q.ai_score}%`;
  return "";
}

function isApparelCategory(category) {
  return !["shoes", "accessories"].includes(String(category || "").toLowerCase());
}

function syncPhotoQualityFlags(quality, { category, hasBack } = {}) {
  if (!quality || typeof quality !== "object") return null;
  const score =
    typeof quality.score === "number" && Number.isFinite(quality.score)
      ? Math.max(0, Math.min(100, Math.round(quality.score)))
      : null;
  const recommendRetake = score !== null && score < 70;
  const isApparel = isApparelCategory(category);
  const recommendBack =
    !hasBack && isApparel && (recommendRetake || Boolean(quality.recommend_back_photo));
  return {
    ...quality,
    score,
    tier: score === null ? null : score >= 85 ? "great" : score >= 70 ? "good" : "low",
    recommend_retake: recommendRetake,
    recommend_back_photo: recommendBack,
  };
}

function evaluateCanvasPhotoQuality(canvas, naturalW, naturalH) {
  const S = 128;
  const off = document.createElement("canvas");
  off.width = S;
  off.height = S;
  const ctx = off.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#f4f4f4";
  ctx.fillRect(0, 0, S, S);
  ctx.drawImage(canvas, 0, 0, S, S);
  const data = ctx.getImageData(0, 0, S, S).data;

  const total = S * S;
  const lum = new Float32Array(total);
  const hist = new Uint32Array(256);
  let lumSum = 0;

  const cx0 = Math.floor(S * 0.2);
  const cx1 = Math.floor(S * 0.8);
  const cy0 = Math.floor(S * 0.2);
  const cy1 = Math.floor(S * 0.8);
  let centerClipCount = 0;
  let centerDarkCount = 0;
  let centerBrightCount = 0;
  let centerBlownCount = 0;

  const f0 = Math.floor(S * 0.25);
  const f1 = Math.floor(S * 0.75);
  let fR = 0;
  let fG = 0;
  let fB = 0;
  let fL = 0;
  let fCount = 0;

  const ringMargin = Math.floor(S * 0.1);
  let bR = 0;
  let bG = 0;
  let bB = 0;
  let bL = 0;
  let bL2 = 0;
  let bCount = 0;

  const rimR = [];
  const rimG = [];
  const rimB = [];

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const p = i * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      lum[i] = l;
      lumSum += l;
      hist[Math.min(255, Math.max(0, Math.round(l)))] += 1;

      if (x >= cx0 && x < cx1 && y >= cy0 && y < cy1) {
        centerClipCount += 1;
        if (l < 18) centerDarkCount += 1;
        else if (l > 244) centerBrightCount += 1;
        if (l >= 253) centerBlownCount += 1;
      }

      if (x >= f0 && x < f1 && y >= f0 && y < f1) {
        fR += r;
        fG += g;
        fB += b;
        fL += l;
        fCount += 1;
      }

      if (x < ringMargin || x >= S - ringMargin || y < ringMargin || y >= S - ringMargin) {
        bR += r;
        bG += g;
        bB += b;
        bL += l;
        bL2 += l * l;
        bCount += 1;
      }

      if (x < 2 || x >= S - 2 || y < 2 || y >= S - 2) {
        rimR.push(r);
        rimG.push(g);
        rimB.push(b);
      }
    }
  }

  // 1. Sharpness metrics (mean center edge + 95th-percentile silhouette/seam edge)
  const ex0 = Math.floor(S * 0.15);
  const ex1 = Math.floor(S * 0.85);
  const ey0 = Math.floor(S * 0.15);
  const ey1 = Math.floor(S * 0.85);
  let edgeSum = 0;
  let sharpCount = 0;
  const edgeSamples = [];
  for (let y = ey0; y < ey1; y++) {
    for (let x = ex0; x < ex1; x++) {
      const i = y * S + x;
      const c = lum[i];
      const left = lum[i - 1];
      const right = lum[i + 1];
      const up = lum[i - S];
      const down = lum[i + S];
      const lap = Math.abs(4 * c - left - right - up - down);
      const grad = Math.abs(right - left) + Math.abs(down - up);
      const e = lap * 0.6 + grad * 0.4;
      edgeSamples.push(e);
      if (x >= cx0 && x < cx1 && y >= cy0 && y < cy1) {
        edgeSum += e;
        sharpCount += 1;
      }
    }
  }
  edgeSamples.sort((a, b) => a - b);
  const edgeP95 = edgeSamples.length ? edgeSamples[Math.floor(edgeSamples.length * 0.95)] : 0;
  const meanEdge = sharpCount ? edgeSum / sharpCount : 0;

  // 2. Lighting metrics
  const meanLum = lumSum / total;
  const p05Target = total * 0.05;
  const p95Target = total * 0.95;
  let cum = 0;
  let p05 = 0;
  let p95 = 255;
  let gotP05 = false;
  for (let v = 0; v < 256; v++) {
    cum += hist[v];
    if (!gotP05 && cum >= p05Target) {
      p05 = v;
      gotP05 = true;
    }
    if (cum >= p95Target) {
      p95 = v;
      break;
    }
  }
  const dynRange = Math.max(0, p95 - p05);
  const darkRatio = centerClipCount ? centerDarkCount / centerClipCount : 0;
  const brightRatio = centerClipCount ? centerBrightCount / centerClipCount : 0;
  const blownRatio = centerClipCount ? centerBlownCount / centerClipCount : 0;

  // 3. Contrast & studio-background uniformity metrics
  const meanBR = bCount ? bR / bCount : 0;
  const meanBG = bCount ? bG / bCount : 0;
  const meanBB = bCount ? bB / bCount : 0;
  const meanBL = bCount ? bL / bCount : 0;
  const borderLumStd = bCount ? Math.sqrt(Math.max(0, bL2 / bCount - meanBL * meanBL)) : 0;
  const meanFR = fCount ? fR / fCount : 0;
  const meanFG = fCount ? fG / fCount : 0;
  const meanFB = fCount ? fB / fCount : 0;
  const meanFL = fCount ? fL / fCount : 0;

  // 4. Framing metrics
  const maxDim = Math.max(Number(naturalW) || 0, Number(naturalH) || 0);
  const sortNum = (a, b) => a - b;
  rimR.sort(sortNum);
  rimG.sort(sortNum);
  rimB.sort(sortNum);
  const midIdx = Math.floor(rimR.length / 2);
  const medR = rimR[midIdx] ?? 128;
  const medG = rimG[midIdx] ?? 128;
  const medB = rimB[midIdx] ?? 128;
  let perimCount = 0;
  let busyCount = 0;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      if (x !== 0 && x !== S - 1 && y !== 0 && y !== S - 1) continue;
      const p = (y * S + x) * 4;
      perimCount += 1;
      if (Math.hypot(data[p] - medR, data[p + 1] - medG, data[p + 2] - medB) > 42) {
        busyCount += 1;
      }
    }
  }
  const edgeBusyRatio = perimCount ? busyCount / perimCount : 0;
  const scored = scorePhotoQualityMetrics({
    meanEdge,
    edgeP95,
    meanLum,
    dynRange,
    darkRatio,
    brightRatio,
    blownRatio,
    meanBR,
    meanBG,
    meanBB,
    meanBL,
    borderLumStd,
    meanFR,
    meanFG,
    meanFB,
    meanFL,
    maxDim,
    edgeBusyRatio,
  });
  const tip = scored.tier === "great" ? "" : PHOTO_QUALITY_TIPS[scored.weakestFactor] || "";
  return { ...scored, tip };
}

function evaluateDataUrlPhotoQuality(dataUrl) {
  if (
    !dataUrl ||
    typeof dataUrl !== "string" ||
    !dataUrl.startsWith("data:image/") ||
    dataUrl.startsWith("data:image/svg")
  ) {
    return Promise.resolve(null);
  }
  const cacheKey = `${dataUrl.length}:${dataUrl.slice(0, 64)}:${dataUrl.slice(-32)}`;
  if (photoQualityCache.has(cacheKey)) {
    return Promise.resolve(photoQualityCache.get(cacheKey));
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const result = evaluateCanvasPhotoQuality(
          img,
          img.naturalWidth || img.width || 0,
          img.naturalHeight || img.height || 0
        );
        if (result) photoQualityCache.set(cacheKey, result);
        resolve(result);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function buildCombinedPhotoQuality({
  localQuality,
  aiScore,
  aiTip,
  aiRecommendBack,
  category,
  hasBack,
} = {}) {
  const localRaw = localQuality?.score;
  const localScore =
    typeof localRaw === "number" && Number.isFinite(localRaw)
      ? Math.max(0, Math.min(100, Math.round(localRaw)))
      : null;
  const aiNorm =
    typeof aiScore === "number" && Number.isFinite(aiScore)
      ? Math.max(0, Math.min(100, Math.round(aiScore)))
      : null;
  let score = null;
  if (localScore !== null && aiNorm !== null) {
    score = Math.round(localScore * 0.45 + aiNorm * 0.55);
  } else if (aiNorm !== null) {
    score = aiNorm;
  } else if (localScore !== null) {
    score = localScore;
  }
  const tier = score === null ? null : score >= 85 ? "great" : score >= 70 ? "good" : "low";
  const trimmedAiTip = typeof aiTip === "string" ? aiTip.trim() : "";
  const tip = trimmedAiTip || (tier === "great" ? "" : localQuality?.tip || "");
  const isApparel = isApparelCategory(category);
  const recommendRetake = score !== null && score < 70;
  const recommendBack = !hasBack && isApparel && (recommendRetake || Boolean(aiRecommendBack));
  return {
    score,
    local_score: localScore,
    ai_score: aiNorm,
    tier,
    tip,
    recommend_retake: recommendRetake,
    recommend_back_photo: recommendBack,
    breakdown: localQuality?.breakdown || null,
  };
}

function computeCanvasFingerprint(sourceEl) {
  const size = 32;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(sourceEl, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size).data;
  const fp = new Uint8Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const p = i * 4;
    fp[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
  }
  return fp;
}

function getImageFingerprint(imageDataUrl) {
  if (!imageDataUrl) return Promise.resolve(null);
  if (imageFingerprintCache.has(imageDataUrl)) {
    return Promise.resolve(imageFingerprintCache.get(imageDataUrl));
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const fp = computeCanvasFingerprint(img);
        imageFingerprintCache.set(imageDataUrl, fp);
        resolve(fp);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = imageDataUrl;
  });
}

function fingerprintSimilarityPct(fpA, fpB) {
  if (!fpA || !fpB || fpA.length !== fpB.length) return 0;
  let totalDiff = 0;
  for (let i = 0; i < fpA.length; i++) {
    totalDiff += Math.abs(fpA[i] - fpB[i]);
  }
  const meanDiff = totalDiff / fpA.length;
  return Math.max(0, Math.round((1 - meanDiff / 255) * 100));
}

async function findDuplicateMatch(candidate, existingPool) {
  const candFp = candidate.fingerprint || (await getImageFingerprint(candidate.image_data));
  const candName = String(candidate.name || "").trim().toLowerCase();
  const candCat = String(candidate.category || "").toLowerCase();
  const candSub = String(candidate.subcategory || "").toLowerCase();
  const candColor = String(candidate.primary_color || "").toLowerCase();

  let bestVisual = null;

  for (const existing of existingPool) {
    if (!existing) continue;
    if (
      (candidate.original_hash && existing.original_hash && candidate.original_hash === existing.original_hash) ||
      (existing.image_data && candidate.image_data && existing.image_data === candidate.image_data) ||
      (existing.original_image_data && candidate.original_image_data && existing.original_image_data === candidate.original_image_data)
    ) {
      return {
        item: existing,
        type: "exact",
        similarity: 100,
        reason: "Identical photo to an existing piece in your wardrobe.",
      };
    }

    if (candFp && existing.image_data) {
      const exFp = await getImageFingerprint(existing.image_data);
      // Guard against localized differences (buttons, chest logos, collars, prints) on same-color garments:
      // meanDiff alone rounds ~99% even when distinct details differ sharply.
      if (isExactFingerprintMatch(candFp, exFp)) {
        const sim = fingerprintSimilarityPct(candFp, exFp);
        if (!bestVisual || sim > bestVisual.similarity) {
          bestVisual = {
            item: existing,
            type: "visual",
            similarity: sim,
            reason: `Photo is ${sim}% identical to an existing wardrobe piece.`,
          };
        }
      }
    }
  }

  return bestVisual || null;
}

const FONT_SIZE_MAP = {
  sm: "14px",
  md: "15px",
  lg: "17px",
  xl: "19px",
};

function renderThemePaletteGrid(resolved) {
  const grid = $("#theme-palette-grid");
  if (!grid) return;
  const activeMode = resolved?.theme === "dark" ? "dark" : "light";
  const splitActive = resolved.lightPalette !== resolved.darkPalette;

  const statusEl = $("#theme-split-status");
  if (statusEl) {
    if (splitActive) {
      const lightName = PALETTE_CATALOG[resolved.lightPalette]?.name || resolved.lightPalette;
      const darkName = PALETTE_CATALOG[resolved.darkPalette]?.name || resolved.darkPalette;
      statusEl.textContent = `Split: ${lightName} (Light) · ${darkName} (Dark)`;
      statusEl.classList.remove("hidden");
    } else {
      statusEl.textContent = "";
      statusEl.classList.add("hidden");
    }
  }

  grid.innerHTML = VALID_PALETTES.map((key) => {
    const entry = PALETTE_CATALOG[key];
    if (!entry) return "";
    const tok = entry[activeMode] || entry.light;
    const isActive = resolved.palette === key;
    const lt = entry.light;
    const dk = entry.dark;
    return `
      <button type="button" class="theme-palette-card${isActive ? " active" : ""}" data-palette-choice="${esc(key)}" role="radio" aria-checked="${String(isActive)}" aria-label="${esc(entry.name)} palette — ${esc(entry.subtitle)}">
        <div class="theme-preview-window" style="background:${esc(tok.bg)};border-color:${esc(tok.border)};color:${esc(tok.ink)};" aria-hidden="true">
          <div class="theme-preview-sidebar" style="background:${esc(tok.surface)};border-right-color:${esc(tok.border)};">
            <span class="theme-preview-nav-line is-active" style="background:${esc(tok.accent)};opacity:1;"></span>
            <span class="theme-preview-nav-line"></span>
            <span class="theme-preview-nav-line"></span>
          </div>
          <div class="theme-preview-main">
            <span class="theme-preview-bar" style="background:${esc(tok.ink)};"></span>
            <div class="theme-preview-tiles">
              <span class="theme-preview-tile" style="background:${esc(tok.well)};border-color:${esc(tok.border)};"></span>
              <span class="theme-preview-tile" style="background:${esc(tok.well)};border-color:${esc(tok.border)};"></span>
              <span class="theme-preview-tile" style="background:${esc(tok.well)};border-color:${esc(tok.border)};"></span>
            </div>
          </div>
        </div>
        <div class="theme-palette-card-head">
          <span class="theme-palette-name">${esc(entry.name)}</span>
          <span class="theme-active-badge${isActive ? "" : " hidden"}">ACTIVE ✓</span>
        </div>
        <span class="theme-palette-sub">${esc(entry.subtitle)}</span>
        <div class="theme-palette-dots" aria-hidden="true">
          <span class="theme-palette-dot" title="Light background" style="background:${esc(lt.bg)};"></span>
          <span class="theme-palette-dot" title="Light accent" style="background:${esc(lt.accent)};"></span>
          <span class="theme-palette-dot" title="Dark background" style="background:${esc(dk.bg)};"></span>
          <span class="theme-palette-dot" title="Dark accent" style="background:${esc(dk.accent)};"></span>
        </div>
      </button>
    `;
  }).join("");
}

function applyAppearanceSettings() {
  const ap = resolveSettingsAppearance(state.settings, true);
  state.settings.theme = ap.mode;
  state.settings.theme_mode = ap.mode;
  state.settings.theme_palette = ap.palette;
  state.settings.theme_light_palette = ap.lightPalette;
  state.settings.theme_dark_palette = ap.darkPalette;
  state.settings.theme_light_wells = ap.lightWells;

  const fontSize = state.settings.font_size || "md";
  const compact = Boolean(state.settings.compact_grid);
  const exploreGender = state.settings.explore_model_gender === "male" ? "male" : "female";

  const resolved = applyAppearance(ap);
  document.documentElement.style.setProperty("--base-font-size", FONT_SIZE_MAP[fontSize] || "15px");
  document.documentElement.dataset.compact = compact ? "true" : "false";

  localStorage.setItem("tanuki_theme", resolved.mode);
  localStorage.setItem("tanuki_font_size", fontSize);
  localStorage.setItem("tanuki_compact_grid", compact ? "true" : "false");
  localStorage.setItem("tanuki_explore_gender", exploreGender);

  $$("#theme-pills [data-theme-choice], #auth-theme-pills [data-theme-choice], #gate-theme-pills [data-theme-choice], #setup-theme-pills [data-theme-choice]").forEach((btn) => {
    const btnMode = normalizeModePref(btn.dataset.themeChoice);
    const active = btnMode === resolved.mode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  if ($("#theme-light-palette")) $("#theme-light-palette").value = resolved.lightPalette;
  if ($("#theme-dark-palette")) $("#theme-dark-palette").value = resolved.darkPalette;
  if ($("#theme-light-wells-toggle")) $("#theme-light-wells-toggle").checked = Boolean(resolved.lightWells);
  if ($("#setup-theme")) $("#setup-theme").value = resolved.mode;
  renderThemePaletteGrid(resolved);

  $$("#explore-gender-pills [data-explore-gender], #setting-explore-gender-pills [data-explore-gender]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.exploreGender === exploreGender);
  });
  updateCustomModelPhotoUI();
  if ($("#set-font-size")) $("#set-font-size").value = fontSize;
  if ($("#set-default-view")) $("#set-default-view").value = state.settings.default_view || "wardrobe";
  if ($("#set-compact-grid")) $("#set-compact-grid").checked = compact;
}

function updateCustomModelPhotoUI() {
  const photo = String(state.settings.explore_model_photo || "");
  const hasPhoto = Boolean(photo);

  const chip = $("#explore-custom-model-chip");
  const chipThumb = $("#explore-custom-model-thumb");
  const exploreUploadBtn = $("#explore-upload-photo-btn");
  if (chip && chipThumb && exploreUploadBtn) {
    chip.classList.toggle("hidden", !hasPhoto);
    if (hasPhoto) chipThumb.src = photo;
    else chipThumb.removeAttribute("src");
    exploreUploadBtn.textContent = hasPhoto ? "Change Photo" : "+ My Model Photo";
  }

  const setThumb = $("#setting-model-photo-thumb");
  const setRemoveBtn = $("#setting-remove-model-btn");
  const setUploadBtn = $("#setting-upload-model-btn");
  if (setThumb && setRemoveBtn && setUploadBtn) {
    setThumb.classList.toggle("hidden", !hasPhoto);
    setRemoveBtn.classList.toggle("hidden", !hasPhoto);
    if (hasPhoto) setThumb.src = photo;
    else setThumb.removeAttribute("src");
    setUploadBtn.textContent = hasPhoto ? "Replace Person Photo" : "Upload Person Photo";
  }
  const photoToggle = $("#set-use-photo-for-stylist");
  if (photoToggle) photoToggle.disabled = !hasPhoto;
  renderStylistAboutMeBar();
}

function compressModelPhotoFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read photo file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Unsupported image format."));
      img.onload = () => {
        const maxDim = 512;
        let w = img.naturalWidth || 400;
        let h = img.naturalHeight || 400;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);

        // Compute lightweight local person/complexity stats for validation
        const sw = 64;
        const sh = 64;
        const mini = document.createElement("canvas");
        mini.width = sw;
        mini.height = sh;
        const mctx = mini.getContext("2d");
        mctx.drawImage(canvas, 0, 0, sw, sh);
        const px = mctx.getImageData(0, 0, sw, sh).data;
        const buckets = new Set();
        let skinCount = 0;
        let total = 0;
        for (let i = 0; i < px.length; i += 4) {
          if (px[i + 3] < 120) continue;
          total += 1;
          const r = px[i], g = px[i + 1], b = px[i + 2];
          buckets.add(`${Math.round(r / 24)},${Math.round(g / 24)},${Math.round(b / 24)}`);
          if (r > 85 && g > 38 && b > 20 && r > g && r > b && Math.abs(r - g) > 12 && Math.max(r, g, b) - Math.min(r, g, b) > 12) {
            skinCount += 1;
          }
        }
        resolve({
          dataUrl: canvas.toDataURL("image/jpeg", 0.78),
          stats: {
            width: img.naturalWidth || w,
            height: img.naturalHeight || h,
            uniqueBuckets: buckets.size,
            skinRatio: total ? skinCount / total : 0,
          },
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/* ---------- LAUNCH & STORAGE BOOTSTRAP ---------- */

async function bootstrap() {
  applyAppearanceSettings();
  watchSystemTheme(() => {
    if (normalizeModePref(state.settings.theme_mode || state.settings.theme) === "auto") {
      applyAppearanceSettings();
    }
  });
  try {
    const cfg = await api("/api/config");
    state.serverConfig = {
      ...state.serverConfig,
      ...cfg,
      default_subcategories: cfg.default_subcategories || FALLBACK_SUBCATEGORIES,
      fashion_colors: cfg.fashion_colors || FALLBACK_FASHION_COLORS,
    };
  } catch {
    // Keep embedded fallback config
  }

  // Show local-only Dev Test Sign-In shortcut only on localhost
  const isLocalHost = ["localhost", "127.0.0.1"].includes(window.location.hostname);
  $("#dev-test-signin-wrap").classList.toggle("hidden", !isLocalHost);

  // Every visitor starts on the Blocked / Password Gate page until unlocked
  const unlocked = getLegacyPref(sessionStorage, "tanuki_site_unlocked") === "true";
  if (!unlocked) {
    showBlockedScreen();
    return;
  }

  // If already unlocked in this session, auto-resume local/guest session or show Sign-In page
  const lastMode = getLegacyPref(localStorage, "tanuki_last_storage_mode");
  if (lastMode === "local") {
    const existing = await LocalBrowserStore.loadAll().catch(() => ({ settings: null }));
    const storedEmail = existing?.settings?.email || getLegacyPref(localStorage, "tanuki_last_email") || "";
    if (storedEmail === "guest@local.browser") {
      await enterGuestMode(true);
      return;
    }
    if (storedEmail) {
      await enterLocalStorage(storedEmail);
      return;
    }
  }

  showAuthScreen();
}

function showBlockedScreen() {
  state.access = { allowed: false, email: "", is_guest: false, is_developer: false, role: "blocked", features: {} };
  state.quota = null;
  state.adminUsage = null;
  renderQuotaMeters();
  $("#auth-screen").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  $("#app-shell").classList.add("hidden");
  $("#blocked-screen").classList.remove("hidden");
  $("#site-password-error").classList.add("hidden");
  $("#site-password-input").value = "";
}

function showAuthScreen(blockedEmail = "", blockedReason = "") {
  state.access = { allowed: false, email: blockedEmail || "", is_guest: false, is_developer: false, role: "blocked", features: {} };
  $("#blocked-screen").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  $("#app-shell").classList.add("hidden");
  $("#auth-screen").classList.remove("hidden");

  const statusEl = $("#auth-status-msg");
  const pill = $("#blocked-email-pill");
  const errEl = $("#gdrive-error");

  if (blockedEmail) {
    statusEl.textContent = "Sign in with an allowlisted Gmail account, or continue as a Guest locally.";
    pill.textContent = blockedEmail;
    pill.classList.remove("hidden");
    errEl.textContent = blockedReason || `'${blockedEmail}' is not on the Tanuki Wardrobe allowlist.`;
    errEl.classList.remove("hidden");
  } else {
    statusEl.textContent = "Sign in with an allowlisted Gmail account, or continue as a Guest locally.";
    pill.classList.add("hidden");
    errEl.classList.add("hidden");
  }
}

function showSetupScreen(allowDriveChoice = true) {
  $("#blocked-screen").classList.add("hidden");
  $("#auth-screen").classList.add("hidden");
  $("#app-shell").classList.add("hidden");
  $("#setup-screen").classList.remove("hidden");

  $("#setup-email-label").textContent = state.access.email;
  $("#setup-name").value = state.settings.name && state.settings.name !== "My Wardrobe"
    ? state.settings.name
    : state.access.email.split("@")[0];
  $("#setup-unit").value = state.settings.preferred_unit || "F";
  $("#setup-city").value = state.settings.default_city || "";
  $("#setup-theme").value = normalizeModePref(state.settings.theme_mode || state.settings.theme);
  $("#setup-gemini-key").value = state.settings.gemini_api_key || "";
  $("#setup-starter").checked = state.wardrobe.length === 0;

  const driveRadio = document.querySelector('input[name="setup-storage"][value="gdrive"]');
  const localRadio = document.querySelector('input[name="setup-storage"][value="local"]');
  if (driveRadio && localRadio) {
    driveRadio.disabled = !allowDriveChoice;
    if (!allowDriveChoice) {
      localRadio.checked = true;
    } else {
      driveRadio.checked = true;
    }
  }
}

async function enterLocalStorage(overrideEmail = "") {
  const emailInput = String(overrideEmail || "").trim().toLowerCase();
  if (!emailInput || !emailInput.includes("@")) {
    showAuthScreen();
    return false;
  }

  const access = await verifyAccountAccess(emailInput);
  if (!access.allowed) {
    removePrefWithLegacy(localStorage, "tanuki_last_storage_mode");
    removePrefWithLegacy(localStorage, "tanuki_last_email");
    showAuthScreen(emailInput, access.error);
    return false;
  }

  state.access = access;
  localStorage.setItem("tanuki_last_email", access.email);

  const existing = await LocalBrowserStore.loadAll();
  state.storageMode = "local";
  state.gdrive = null;
  localStorage.setItem("tanuki_last_storage_mode", "local");

  const sameAccount = (existing.settings?.email || "").toLowerCase() === access.email;
  const isExistingAccount = Boolean(
    sameAccount && (existing.settings?.setup_completed || existing.items?.length > 0)
  );

  const localAppearance = resolveSettingsAppearance(sameAccount ? existing.settings || {} : {}, true);
  state.settings = {
    name: (sameAccount && existing.settings?.name) || access.email.split("@")[0],
    email: access.email,
    preferred_unit: (sameAccount && existing.settings?.preferred_unit) || "F",
    default_city: (sameAccount && existing.settings?.default_city) || "",
    gemini_api_key: (sameAccount && existing.settings?.gemini_api_key) || "",
    openai_api_key: (sameAccount && existing.settings?.openai_api_key) || "",
    claude_api_key: (sameAccount && existing.settings?.claude_api_key) || "",
    ai_provider: (sameAccount && existing.settings?.ai_provider) || "auto",
    image_provider: (sameAccount && existing.settings?.image_provider) || "auto",
    auto_studio_photos: sameAccount ? existing.settings?.auto_studio_photos !== false : true,
    scan_photo_mode:
      sameAccount && ["free-cutout", "ai-studio", "original"].includes(existing.settings?.scan_photo_mode)
        ? existing.settings.scan_photo_mode
        : "free-cutout",
    custom_subcategories: (sameAccount && existing.settings?.custom_subcategories) || {},
    theme: localAppearance.mode,
    theme_mode: localAppearance.mode,
    theme_palette: localAppearance.palette,
    theme_light_palette: localAppearance.lightPalette,
    theme_dark_palette: localAppearance.darkPalette,
    theme_light_wells: localAppearance.lightWells,
    font_size: (sameAccount && existing.settings?.font_size) || getLegacyPref(localStorage, "tanuki_font_size") || "md",
    compact_grid: sameAccount ? Boolean(existing.settings?.compact_grid) : (getLegacyPref(localStorage, "tanuki_compact_grid") === "true"),
    default_view: (sameAccount && existing.settings?.default_view) || "wardrobe",
    explore_model_gender: (sameAccount && existing.settings?.explore_model_gender) || getLegacyPref(localStorage, "tanuki_explore_gender") || "female",
    explore_model_photo: (sameAccount && existing.settings?.explore_model_photo) || "",
    about_me: normalizeAboutMe(sameAccount ? existing.settings?.about_me : null),
    saved_trends: (sameAccount && Array.isArray(existing.settings?.saved_trends) && existing.settings.saved_trends) || [],
    weekly_trends: (sameAccount && existing.settings?.weekly_trends) || null,
    setup_completed: isExistingAccount,
  };
  state.wardrobe = sameAccount ? (existing.items || []).map(upgradeWardrobeItem) : [];
  state.outfits = sameAccount ? (existing.outfits || []) : [];
  state.calendarLogs = sameAccount && Array.isArray(existing.calendar_logs) ? existing.calendar_logs : [];

  if (!isExistingAccount) {
    showSetupScreen(false);
    return true;
  }

  await enterApp();
  return true;
}

async function enterGuestMode(silentResume = false) {
  const access = await verifyAccountAccess("guest@local.browser");
  state.access = access;
  state.storageMode = "local";
  state.gdrive = null;
  localStorage.setItem("tanuki_last_storage_mode", "local");
  localStorage.setItem("tanuki_last_email", access.email);

  const existing = await LocalBrowserStore.loadAll();
  const isGuestData = !existing.settings?.email || existing.settings.email === "guest@local.browser";

  const guestAppearance = resolveSettingsAppearance(isGuestData ? existing.settings || {} : {}, true);
  state.settings = {
    name: (isGuestData && existing.settings?.name) || "Guest Closet",
    email: "guest@local.browser",
    preferred_unit: (isGuestData && existing.settings?.preferred_unit) || "F",
    default_city: (isGuestData && existing.settings?.default_city) || "",
    gemini_api_key: (isGuestData && existing.settings?.gemini_api_key) || "",
    openai_api_key: (isGuestData && existing.settings?.openai_api_key) || "",
    claude_api_key: (isGuestData && existing.settings?.claude_api_key) || "",
    ai_provider: (isGuestData && existing.settings?.ai_provider) || "auto",
    image_provider: (isGuestData && existing.settings?.image_provider) || "auto",
    auto_studio_photos: isGuestData ? existing.settings?.auto_studio_photos !== false : true,
    scan_photo_mode:
      isGuestData && ["free-cutout", "ai-studio", "original"].includes(existing.settings?.scan_photo_mode)
        ? existing.settings.scan_photo_mode
        : "free-cutout",
    custom_subcategories: (isGuestData && existing.settings?.custom_subcategories) || {},
    theme: guestAppearance.mode,
    theme_mode: guestAppearance.mode,
    theme_palette: guestAppearance.palette,
    theme_light_palette: guestAppearance.lightPalette,
    theme_dark_palette: guestAppearance.darkPalette,
    theme_light_wells: guestAppearance.lightWells,
    font_size: (isGuestData && existing.settings?.font_size) || getLegacyPref(localStorage, "tanuki_font_size") || "md",
    compact_grid: isGuestData ? Boolean(existing.settings?.compact_grid) : false,
    default_view: (isGuestData && existing.settings?.default_view) || "wardrobe",
    explore_model_gender: (isGuestData && existing.settings?.explore_model_gender) || getLegacyPref(localStorage, "tanuki_explore_gender") || "female",
    explore_model_photo: (isGuestData && existing.settings?.explore_model_photo) || "",
    about_me: normalizeAboutMe(isGuestData ? existing.settings?.about_me : null),
    saved_trends: (isGuestData && Array.isArray(existing.settings?.saved_trends) && existing.settings.saved_trends) || [],
    weekly_trends: (isGuestData && existing.settings?.weekly_trends) || null,
    setup_completed: true,
  };
  state.wardrobe = isGuestData ? (existing.items || []).map(upgradeWardrobeItem) : [];
  state.outfits = isGuestData ? (existing.outfits || []) : [];
  state.calendarLogs = isGuestData && Array.isArray(existing.calendar_logs) ? existing.calendar_logs : [];

  if (state.wardrobe.length === 0) {
    await addStarterBundle();
  } else {
    await LocalBrowserStore.saveSettings(state.settings);
  }

  await enterApp();
  if (!silentResume) {
    toast("Guest Mode: Local browser storage only — sign in with Google for cloud storage.");
  }
}

async function enterGoogleDriveStorage(clientId) {
  const cleanId = (clientId || "").trim();
  if (!cleanId) {
    throw new Error("Google Sign-In is not configured on this host yet. You can use Continue as Guest for local storage.");
  }
  localStorage.setItem("tanuki_google_client_id", cleanId);
  const drive = new GoogleDriveStore(cleanId);
  const profile = await drive.connect("consent");

  const access = await verifyAccountAccess(profile.email || "");
  if (!access.allowed) {
    drive.disconnect();
    removePrefWithLegacy(localStorage, "tanuki_last_storage_mode");
    removePrefWithLegacy(localStorage, "tanuki_last_email");
    showAuthScreen(profile.email || "", access.error);
    return;
  }

  state.access = access;
  localStorage.setItem("tanuki_last_email", access.email);

  const [driveLoaded, localLoaded] = await Promise.all([
    drive.loadAll(),
    LocalBrowserStore.loadAll().catch(() => ({ items: [], outfits: [], calendar_logs: [], settings: null })),
  ]);

  const hasDriveAccount = Boolean(
    driveLoaded.settings?.setup_completed || (driveLoaded.items && driveLoaded.items.length > 0)
  );
  const hasLocalAccount = Boolean(
    (localLoaded.settings?.email || "").toLowerCase() === access.email &&
      (localLoaded.settings?.setup_completed || (localLoaded.items && localLoaded.items.length > 0))
  );

  // Prefer Google Drive if existing Drive data is found; otherwise resume local if user chose local earlier
  if (hasDriveAccount) {
    state.storageMode = "gdrive";
    state.gdrive = drive;
    localStorage.setItem("tanuki_last_storage_mode", "gdrive");
    state.settings = migrateSettings(driveLoaded.settings, {
      name: profile.name || access.email.split("@")[0],
      email: access.email,
    });
    state.wardrobe = (driveLoaded.items || []).map(upgradeWardrobeItem);
    state.outfits = (driveLoaded.outfits || []).map(upgradeOutfit);
    state.calendarLogs = Array.isArray(driveLoaded.calendar_logs) ? driveLoaded.calendar_logs : [];
    const needsSchemaUpgrade =
      Number(driveLoaded.version || 1) < CURRENT_SCHEMA_VERSION ||
      Number(driveLoaded.settings?.schema_version || 1) < CURRENT_SCHEMA_VERSION;
    if (needsSchemaUpgrade) {
      await persistAll().catch(() => {});
    }
    await enterApp();
    toast(
      needsSchemaUpgrade
        ? `Signed in with Google Drive — updated cloud storage to v${CURRENT_SCHEMA_VERSION} (${state.wardrobe.length} items preserved).`
        : `Signed in with Google Drive (${access.email}).`
    );
    maybePromptDriveRename();
    return;
  }

  if (hasLocalAccount) {
    drive.disconnect();
    await enterLocalStorage(access.email);
    toast(`Signed in to Local Browser storage (${access.email}).`);
    return;
  }

  // New signed-in Gmail user -> open First-Time Setup where they choose Google Drive or Local Browser
  state.gdrive = drive;
  state.storageMode = "gdrive";
  state.settings = {
    name: profile.name || access.email.split("@")[0],
    email: access.email,
    preferred_unit: "F",
    default_city: "",
    gemini_api_key: "",
    openai_api_key: "",
    claude_api_key: "",
    ai_provider: "auto",
    image_provider: "auto",
    auto_studio_photos: true,
    custom_subcategories: {},
    ...readInitialAppearancePrefs(),
    font_size: getLegacyPref(localStorage, "tanuki_font_size") || "md",
    compact_grid: getLegacyPref(localStorage, "tanuki_compact_grid") === "true",
    default_view: "wardrobe",
    explore_model_gender: getLegacyPref(localStorage, "tanuki_explore_gender") || "female",
    about_me: { ...DEFAULT_ABOUT_ME },
    scan_photo_mode: "free-cutout",
    setup_completed: false,
  };
  state.wardrobe = [];
  state.outfits = [];
  state.calendarLogs = [];
  showSetupScreen(true);
}

async function enterApp() {
  $("#blocked-screen").classList.add("hidden");
  $("#auth-screen").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  $("#app-shell").classList.remove("hidden");
  await loadTrends();
  syncUserUI();
  refreshSubcatFilterDropdown();
  renderWardrobe();
  renderSavedOutfits();
  renderCalendarView();
  renderStats();
  switchView(state.settings.default_view || state.activeView || "wardrobe");
  loadUserQuota();
  if (isAdminOrDeveloper()) {
    loadAdminUsage();
  }
}

function updateStorageIndicators() {
  const isDrive = state.storageMode === "gdrive";
  const isGuest = Boolean(state.access?.is_guest);
  const sidePill = $("#sidebar-storage-pill");
  const mobileBadge = $("#mobile-storage-badge");

  if (isDrive) {
    sidePill.textContent = "Google Drive · Cloud";
    sidePill.classList.remove("is-guest");
    mobileBadge.textContent = "Cloud";
  } else if (isGuest) {
    sidePill.textContent = "Guest · Local Only (No Cloud)";
    sidePill.classList.add("is-guest");
    mobileBadge.textContent = "Guest Local";
  } else {
    sidePill.textContent = "Local Browser · 0B on server";
    sidePill.classList.remove("is-guest");
    mobileBadge.textContent = "Local";
  }

  $("#wardrobe-storage-label").textContent = isDrive
    ? `your Google Drive (${state.settings.email || "synced"})`
    : isGuest
    ? "this browser only (Guest — sign in for cloud storage)"
    : "this browser's IndexedDB";

  $("#gdrive-upgrade-box").classList.toggle("hidden", isDrive || isGuest);
  $("#gdrive-connected-box").classList.toggle("hidden", !isDrive);
  const renameDriveBtn = $("#rename-gdrive-to-tanuki-btn");
  if (renameDriveBtn) {
    renameDriveBtn.classList.toggle("hidden", !(isDrive && state.gdrive?.hasLegacyNames));
  }
  updateStarterSeedButton();

  const drivePath =
    state.gdrive?.getStorageDisplayPath?.() || `${DRIVE_FOLDER_NAME}/${DRIVE_DATA_FILENAME}`;
  const syncedNote = state.gdrive?.lastSyncedAt
    ? ` Last synced: ${new Date(state.gdrive.lastSyncedAt).toLocaleTimeString()}.`
    : "";
  $("#storage-detail-box").innerHTML = isDrive
    ? `<strong>Google Drive Sync Active</strong> (${esc(state.settings.email || state.settings.name)}). Your closet lives in <code>${esc(drivePath)}</code> on your Drive.${esc(syncedNote)} <strong>Zero photos or wardrobe data are stored on our website server.</strong>`
    : isGuest
    ? `<strong>⚠️ Guest Mode (Local Browser Only):</strong> Your ${state.wardrobe.length} pieces and ${state.outfits.length} saved looks are stored <strong>only in this browser</strong>. Clearing browser data or switching devices will lose access — click <strong>Switch Storage / Sign Out</strong> below to sign in with an allowlisted account for Google Drive cloud storage.`
    : `<strong>Local Browser Storage (IndexedDB) Active.</strong> All ${state.wardrobe.length} pieces and ${state.outfits.length} saved looks are stored only on this device. <strong>Zero photos or wardrobe data are stored on our website server.</strong>`;
}

const DRIVE_RENAME_DEFERRED_KEY = "tanuki_drive_rename_deferred";

function maybePromptDriveRename({ force = false } = {}) {
  if (state.storageMode !== "gdrive" || !state.gdrive) {
    if (force) toast("Connect Google Drive first to rename your Drive folder.", true);
    return;
  }
  if (!state.gdrive.hasLegacyNames) {
    updateStorageIndicators();
    if (force) {
      toast(`Your Google Drive storage is already using ${DRIVE_FOLDER_NAME}/${DRIVE_DATA_FILENAME}.`);
    }
    return;
  }
  if (!force && localStorage.getItem(DRIVE_RENAME_DEFERRED_KEY) === "1") return;
  const currentEl = $("#drive-rename-current-path");
  const targetEl = $("#drive-rename-target-path");
  if (currentEl) currentEl.textContent = state.gdrive.getStorageDisplayPath();
  if (targetEl) targetEl.textContent = `${DRIVE_FOLDER_NAME}/${DRIVE_DATA_FILENAME}`;
  openModal("drive-rename-modal");
}

function getStarterWardrobeItems() {
  return (state.wardrobe || []).filter((item) => item?.ai_source === "starter-pack");
}

function updateStarterSeedButton() {
  const btn = $("#account-seed-btn");
  if (!btn) return;
  const starterCount = getStarterWardrobeItems().length;
  if (starterCount > 0) {
    btn.textContent = `Remove Starter Pieces (${starterCount})`;
    btn.classList.remove("btn-secondary");
    btn.classList.add("btn-danger");
  } else {
    btn.textContent = "Load 13 Starter Pieces";
    btn.classList.remove("btn-danger");
    btn.classList.add("btn-secondary");
  }
}

function getDevTierOverride() {
  if (!isAdminOrDeveloper()) return null;
  const raw = getLegacyPref(localStorage, "tanuki_dev_tier_override");
  return raw === "0" ? 0 : raw === "1" ? 1 : raw === "2" ? 2 : 3;
}

function hasFashionTrendsAccess() {
  if (isAdminOrDeveloper()) return getDevTierOverride() >= 1;
  return Boolean(state.access?.features?.fashion_trends ?? !state.access?.is_guest);
}

function hasTripPlannerAccess() {
  if (isAdminOrDeveloper()) return getDevTierOverride() >= 2;
  return Boolean(state.access?.features?.trip_planner);
}

function hasPieceSuggesterAccess() {
  if (isAdminOrDeveloper()) return getDevTierOverride() >= 2;
  return Boolean(state.access?.features?.piece_suggester);
}

function hasOwnerAiKeyAccess() {
  if (isAdminOrDeveloper()) return getDevTierOverride() >= 2;
  return Boolean(state.access?.features?.owner_ai_key);
}

function hasUnlimitedAiAccess() {
  if (isAdminOrDeveloper()) return getDevTierOverride() >= 3;
  return Boolean(state.access?.features?.unlimited_ai);
}

function hasServerFreeVisionKey() {
  return Boolean(state.serverConfig?.has_server_free_vision_key);
}

function hasServerPaidImageKey() {
  return Boolean(state.serverConfig?.has_server_paid_image_key);
}

function getConfiguredServerProviders() {
  return ["gemini", "openai", "claude"].filter((p) => Boolean(state.serverConfig?.[`has_server_${p}_key`]));
}

function getServerAiProviders() {
  if (!hasOwnerAiKeyAccess()) return [];
  return hasServerFreeVisionKey() ? ["gemini"] : [];
}

function getScanPhotoMode() {
  const mode = state.settings?.scan_photo_mode;
  return ["free-cutout", "ai-studio", "original"].includes(mode) ? mode : "free-cutout";
}

const AI_PROVIDER_META = {
  gemini: {
    name: "Google Gemini",
    shortName: "Gemini",
    keyField: "gemini_api_key",
    placeholder: "Paste your AQ. or AIza... Gemini API key",
    setupSummary: "How to get a Gemini API key (1-minute setup)",
    setupStepsHtml: `
      <li>Open <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener noreferrer">Google AI Studio (aistudio.google.com/app/apikey)</a> and sign in with your Google account. <em>(If it opens the Build page, click <strong>Dashboard → API keys</strong> in the bottom-left.)</em></li>
      <li>Click <strong>+ Create API key</strong> (top-right) and select <strong>Create API key in new project</strong> (or an existing project).</li>
      <li>Click <strong>Copy key</strong> (starts with <code>AQ.</code> or <code>AIza</code>), paste it above, and click <strong>Verify &amp; Save Key</strong>.</li>
    `,
    capabilitiesHtml: `
      <div class="gemini-tier-guide-row">
        <span class="gemini-tier-pill is-free">Free Tier</span>
        <span class="gemini-tier-guide-text">Photo Scan, Outfit Stylist, Trip Planner, Piece Suggester, Verify Person Photo &amp; AI Lookbook Concepts (~15/min, ~500–1,000/day). Note: Google may use Free Tier prompts to improve models.</span>
      </div>
      <div class="gemini-tier-guide-row">
        <span class="gemini-tier-pill is-paid">Paid Tier Only</span>
        <span class="gemini-tier-guide-text">Studio Garment Photos, AI Lookbook Photos &amp; Virtual Try-On (~$0.034–$0.04/photo; ~$13.60–$16.00 per 400 photos). Scans cost ~$0.20–$0.30 per 400 on Paid Tier.</span>
      </div>
      <div class="gemini-tier-guide-row">
        <span class="gemini-tier-pill is-neutral">Specs &amp; Limits</span>
        <span class="gemini-tier-guide-text">Models: <code>gemini-3.5-flash-lite</code> / <code>4-hydrogen</code> &amp; <code>3.1-flash-lite-image</code>. Requires Google AI Studio billing (separate from Google One AI Premium). <a href="https://ai.google.dev/gemini-api/docs/pricing" target="_blank" rel="noopener noreferrer">Official pricing ↗</a></span>
      </div>
    `,
    quotaNote:
      "Estimates only — check ai.google.dev/gemini-api/docs/pricing for exact rates. Free-tier scans use ~755–910 tokens/photo (~1,020–1,175 Front + Back); if quota runs out mid-batch, remaining scans fall back to Local Smart Scan.",
  },
  openai: {
    name: "ChatGPT (OpenAI)",
    shortName: "OpenAI",
    keyField: "openai_api_key",
    placeholder: "Paste your sk-... OpenAI API key",
    setupSummary: "How to get an OpenAI (ChatGPT) API key (1-minute setup)",
    setupStepsHtml: `
      <li>Open <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer">OpenAI Platform (platform.openai.com/api-keys)</a> and sign in.</li>
      <li>Open <strong>Settings → Billing</strong> and add pay-as-you-go API credits (note: a <strong>ChatGPT Plus</strong> subscription does <em>not</em> include API credits).</li>
      <li>Go back to <strong>API keys</strong>, click <strong>+ Create new secret key</strong>, copy the <code>sk-...</code> key, paste it above, and click <strong>Verify &amp; Save Key</strong>.</li>
    `,
    capabilitiesHtml: `
      <div class="gemini-tier-guide-row">
        <span class="gemini-tier-pill is-free">Vision &amp; Text</span>
        <span class="gemini-tier-guide-text">Photo Scan, Stylist, Trip Planner, Piece Suggester, Verify Person Photo &amp; Look Concepts (~$0.25–$0.40/1M in, $1.60–$2.00/1M out; ~$0.21–$0.40 per 400 scans).</span>
      </div>
      <div class="gemini-tier-guide-row">
        <span class="gemini-tier-pill is-paid">Image Gen</span>
        <span class="gemini-tier-guide-text">Studio Garment Photos (blank background Front &amp; Back), AI Lookbook Photos &amp; Try-On (~$0.01–$0.05/photo; ~$4–$8 low mini, up to ~$16–$20 standard per 400 photos).</span>
      </div>
      <div class="gemini-tier-guide-row">
        <span class="gemini-tier-pill is-neutral">Specs &amp; Limits</span>
        <span class="gemini-tier-guide-text">Models: <code>gpt-5-mini</code> / <code>4.1-mini</code> &amp; <code>gpt-image-1-mini</code> (1024×1024 JPEG, <code>low</code> quality). No free API tier; requires prepaid credits (<strong>separate from ChatGPT Plus</strong>). <a href="https://openai.com/api/pricing/" target="_blank" rel="noopener noreferrer">Official pricing ↗</a></span>
      </div>
    `,
    quotaNote:
      "Estimates only — check openai.com/api/pricing for exact rates. Tanuki uses mini models for scanning and low-quality 1024px JPEG outputs for studio photos (compressed to 720px locally) to keep credit usage low.",
  },
  claude: {
    name: "Claude (Anthropic)",
    shortName: "Claude",
    keyField: "claude_api_key",
    placeholder: "Paste your sk-ant-... Anthropic API key",
    setupSummary: "How to get a Claude (Anthropic) API key (1-minute setup)",
    setupStepsHtml: `
      <li>Open <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer">Anthropic Console (console.anthropic.com/settings/keys)</a> and sign in.</li>
      <li>Open <strong>Plans &amp; Billing</strong> and add pay-as-you-go API credits (note: a <strong>Claude Pro</strong> subscription does <em>not</em> include API credits).</li>
      <li>Return to <strong>API Keys</strong>, click <strong>Create Key</strong>, copy the <code>sk-ant-...</code> key, paste it above, and click <strong>Verify &amp; Save Key</strong>.</li>
    `,
    capabilitiesHtml: `
      <div class="gemini-tier-guide-row">
        <span class="gemini-tier-pill is-free">Vision &amp; Text</span>
        <span class="gemini-tier-guide-text">Photo Scan, Stylist, Trip Planner, Piece Suggester, Verify Person Photo &amp; Look Concepts (Haiku 5.5: ~$0.10/1M in, $0.50/1M out; ~$0.07–$0.15 per 400 scans, legacy 4.5 ~$0.70/400).</span>
      </div>
      <div class="gemini-tier-guide-row">
        <span class="gemini-tier-pill is-neutral">No Image Gen</span>
        <span class="gemini-tier-guide-text">No native image generation API. Pair with a Paid Gemini or ChatGPT (OpenAI) key for Studio Garment Photos, AI Lookbook Photos &amp; Virtual Try-On.</span>
      </div>
      <div class="gemini-tier-guide-row">
        <span class="gemini-tier-pill is-neutral">Specs &amp; Limits</span>
        <span class="gemini-tier-guide-text">Models: <code>claude-haiku-5-5</code> / <code>sonnet-5-6</code> / <code>haiku-4-5</code>. No free API tier; requires prepaid credits (<strong>separate from Claude Pro</strong>). <a href="https://docs.anthropic.com/en/docs/about-claude/pricing" target="_blank" rel="noopener noreferrer">Official pricing ↗</a></span>
      </div>
    `,
    quotaNote:
      "Estimates only — check docs.anthropic.com pricing for exact rates. Tanuki selects fast Haiku models first to keep vision scan costs low.",
  },
};

function getProviderKey(provider) {
  if (state.access?.is_guest) return "";
  const meta = AI_PROVIDER_META[provider];
  if (!meta) return "";
  return String(state.settings[meta.keyField] || "").trim();
}

function getUserGeminiKey() {
  return getProviderKey("gemini");
}

function getConnectedProviders() {
  return ["gemini", "openai", "claude"].filter((p) => Boolean(getProviderKey(p)));
}

function getActiveTextProvider() {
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

function getActiveImageProvider() {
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

function hasEffectiveTextAi() {
  return Boolean(getActiveTextProvider().key) || getServerAiProviders().length > 0;
}

function hasEffectiveImageAi() {
  return (
    Boolean(getActiveImageProvider().key) ||
    (hasOwnerAiKeyAccess() && hasServerPaidImageKey())
  );
}

function isUsingOwnerKeyForText() {
  return (
    !getActiveTextProvider().key &&
    hasOwnerAiKeyAccess() &&
    hasServerFreeVisionKey()
  );
}

function isUsingOwnerKeyForImage() {
  return (
    !getActiveImageProvider().key &&
    hasOwnerAiKeyAccess() &&
    hasServerPaidImageKey()
  );
}

function getOwnerKeyLabelParts() {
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

function applyQuotaUpdate(quota) {
  if (quota && typeof quota === "object") {
    state.quota = quota;
    renderQuotaMeters();
  }
}

function formatQuotaResetUtc(resetsAtUtc) {
  if (!resetsAtUtc) return "Resets Mon 00:00 UTC";
  const d = new Date(resetsAtUtc);
  if (Number.isNaN(d.getTime())) return "Resets Mon 00:00 UTC";
  const datePart = d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return `Resets Mon 00:00 UTC (${datePart})`;
}

function renderQuotaMeters() {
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

async function loadUserQuota() {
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

function renderAdminUsage() {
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

async function loadAdminUsage() {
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

async function resetAdminUserQuota(email, resetSpend = false) {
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

function isAnyAiActive() {
  return hasEffectiveTextAi();
}

function isGeminiAiActive() {
  return isAnyAiActive();
}

let bgRemovalModPromise = null;

async function runFreeCutoutOnDataUrl(sourceDataUrl, onStatus) {
  if (!bgRemovalModPromise) {
    bgRemovalModPromise = import("./bg_removal.js").catch((err) => {
      bgRemovalModPromise = null;
      throw err;
    });
  }
  const mod = await bgRemovalModPromise;
  return mod.createFreeStudioCutout(sourceDataUrl, { onStatus });
}

function getAiPayload() {
  return {
    ai_provider: String(state.settings.ai_provider || "auto"),
    image_provider: String(state.settings.image_provider || "auto"),
    gemini_api_key: getProviderKey("gemini"),
    openai_api_key: getProviderKey("openai"),
    claude_api_key: getProviderKey("claude"),
  };
}

let activeKeyModalProvider = "gemini";

async function verifyProviderKeyBeforeSave(provider, keyVal, errorEl, submitBtn, idleLabel) {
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

async function verifyGeminiKeyBeforeSave(keyVal, errorEl, submitBtn, idleLabel) {
  return verifyProviderKeyBeforeSave("gemini", keyVal, errorEl, submitBtn, idleLabel);
}

const lastCheckedKeys = { gemini: "", openai: "", claude: "" };
const lastFeatureResults = { gemini: null, openai: null, claude: null };

async function requestStudioPhoto({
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

function syncPhotoModeCards() {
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

function syncStudioPhotoOptionUI() {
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

function renderExploreTierInfo() {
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

function resetProviderFeatureCheck(provider) {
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

function resetGeminiFeatureCheck() {
  resetProviderFeatureCheck("gemini");
}

function renderGeminiFeatureCheckRow(label, statusClass, statusText, detail = "") {
  return `
    <div class="gemini-feature-row">
      <span class="gemini-feature-name">${esc(label)}</span>
      <span class="gemini-feature-badge ${esc(statusClass)}">${esc(statusText)}</span>
      ${detail ? `<p class="gemini-feature-detail">${esc(detail)}</p>` : ""}
    </div>
  `;
}

function renderProviderFeatureCheckResults(provider, res) {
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

async function runProviderFeatureCheck(provider, { silentToast = false } = {}) {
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

async function runGeminiFeatureCheck(opts) {
  return runProviderFeatureCheck("gemini", opts);
}

function syncUserUI() {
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
  if (hasTripPlanner && typeof renderSavedTrips === "function") {
    renderSavedTrips();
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

function syncUploadCalmDefaults() {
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

/* ---------- NAVIGATION ---------- */

const EXPLORE_SUBVIEWS = new Set(["explore", "shopcheck", "suggester"]);
const MOBILE_MORE_VIEWS = new Set(["upload", "saved", "trip", "stats", "account"]);

function openMobileMoreSheet() {
  const sheet = $("#mobile-more-sheet");
  const backdrop = $("#mobile-more-backdrop");
  const btn = $("#mobile-more-btn");
  if (!sheet || !backdrop) return;
  backdrop.classList.remove("hidden");
  sheet.classList.remove("hidden");
  if (btn) btn.setAttribute("aria-expanded", "true");
}

function closeMobileMoreSheet() {
  const sheet = $("#mobile-more-sheet");
  const backdrop = $("#mobile-more-backdrop");
  const btn = $("#mobile-more-btn");
  if (!sheet || !backdrop) return;
  backdrop.classList.add("hidden");
  sheet.classList.add("hidden");
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function setSettingsTab(tab) {
  const allowSystem = isAdminOrDeveloper();
  const next =
    tab === "system" && allowSystem
      ? "system"
      : tab === "advanced"
      ? "advanced"
      : "basic";
  state.activeSettingsTab = next;
  const basicTab = $("#settings-tab-basic");
  const advTab = $("#settings-tab-advanced");
  const sysTab = $("#settings-tab-system");
  const basicPanel = $("#settings-panel-basic");
  const advPanel = $("#settings-panel-advanced");
  const sysPanel = $("#settings-panel-system");
  const isBasic = next === "basic";
  const isAdv = next === "advanced";
  const isSys = next === "system";
  basicTab?.classList.toggle("active", isBasic);
  basicTab?.setAttribute("aria-selected", String(isBasic));
  advTab?.classList.toggle("active", isAdv);
  advTab?.setAttribute("aria-selected", String(isAdv));
  sysTab?.classList.toggle("active", isSys);
  sysTab?.setAttribute("aria-selected", String(isSys));
  basicPanel?.classList.toggle("hidden", !isBasic);
  advPanel?.classList.toggle("hidden", !isAdv);
  sysPanel?.classList.toggle("hidden", !isSys);
  if (isSys) {
    renderSystemErrorLog();
    runSystemHealthCheck();
  }
}

function switchView(viewName) {
  if (state.activeView === "wardrobe" && viewName !== "wardrobe" && state.wardrobeBackViewIds?.size) {
    state.wardrobeBackViewIds.clear();
  }
  closeMobileMoreSheet();
  state.activeView = viewName;
  const isExploreGroup = EXPLORE_SUBVIEWS.has(viewName);
  $$(".view").forEach((el) => {
    el.classList.toggle("hidden", el.id !== `view-${viewName}`);
    el.classList.toggle("active", el.id === `view-${viewName}`);
  });
  $$(".nav-btn, .mnav-btn").forEach((btn) => {
    if (btn.id === "mobile-more-btn") {
      btn.classList.toggle("active", MOBILE_MORE_VIEWS.has(viewName));
      return;
    }
    const target = btn.dataset.view;
    const isMatch = target === "explore" ? isExploreGroup : target === viewName;
    btn.classList.toggle("active", isMatch);
  });
  $$(".mobile-more-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });
  $$(".explore-subtab").forEach((btn) => {
    const active = btn.dataset.exploreSubview === viewName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });

  if (viewName === "wardrobe") {
    renderWardrobe();
  }
  if (viewName === "stylist") {
    populateAnchorSelect();
  } else if (viewName === "calendar") {
    renderCalendarView();
  } else if (viewName === "shopcheck") {
    syncShopCheckScanStatus();
  } else if (viewName === "explore") {
    renderExploreGrid();
    loadSiteWeeklyTrends();
  } else if (viewName === "stats") {
    renderStats();
  } else if (viewName === "upload") {
    syncUploadCalmDefaults();
    renderQuotaMeters();
  } else if (viewName === "account") {
    renderQuotaMeters();
    loadUserQuota();
    if (isAdminOrDeveloper()) {
      loadAdminUsage();
    }
  }
}

/* ---------- WARDROBE CATALOG & SUBCATEGORY FILTER ---------- */

function refreshSubcatFilterDropdown() {
  const sel = $("#wardrobe-subcat");
  const pool =
    state.catFilter === "all"
      ? state.wardrobe
      : state.wardrobe.filter((i) => i.category === state.catFilter);

  const subcats = Array.from(new Set(pool.map((i) => i.subcategory).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b)
  );
  if (state.subcatFilter !== "all" && !subcats.includes(state.subcatFilter)) {
    state.subcatFilter = "all";
  }

  sel.innerHTML =
    `<option value="all">All Subcategories</option>` +
    subcats
      .map((sc) => `<option value="${esc(sc)}" ${state.subcatFilter === sc ? "selected" : ""}>${esc(sc)}</option>`)
      .join("");
}

function refreshBrandFilterDropdown() {
  const brandCounts = new Map();
  for (const it of state.wardrobe) {
    const b = (it.brand || "").trim();
    if (b) brandCounts.set(b, (brandCounts.get(b) || 0) + 1);
  }
  const brands = Array.from(brandCounts.keys()).sort((a, b) => a.localeCompare(b));
  if (state.brandFilter !== "all" && !brandCounts.has(state.brandFilter)) {
    state.brandFilter = "all";
  }
  const html =
    `<option value="all">All Brands</option>` +
    brands
      .map((b) => `<option value="${esc(b)}" ${state.brandFilter === b ? "selected" : ""}>${esc(b)} (${brandCounts.get(b)})</option>`)
      .join("");
  const modalSel = $("#wardrobe-brand");
  if (modalSel) modalSel.innerHTML = html;
}

function refreshColorFilterChips() {
  const container = $("#wardrobe-color-filters");
  const clearBtn = $("#clear-color-filters-btn");
  if (!container) return;

  const colorMap = new Map();
  for (const item of state.wardrobe) {
    const seenForItem = new Set();
    for (const c of normalizeItemColors(item)) {
      const name = String(c?.name || "").trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seenForItem.has(key)) continue;
      seenForItem.add(key);
      if (!colorMap.has(key)) {
        colorMap.set(key, { key, name, hex: c?.hex || "#3F3F46", count: 0 });
      }
      colorMap.get(key).count += 1;
    }
  }

  const activeFilters = Array.isArray(state.colorFilters)
    ? state.colorFilters.filter((k) => colorMap.has(String(k).toLowerCase()))
    : [];
  state.colorFilters = activeFilters;
  const activeSet = new Set(activeFilters.map((k) => String(k).toLowerCase()));

  if (clearBtn) {
    clearBtn.classList.toggle("hidden", activeSet.size === 0);
  }

  const sorted = Array.from(colorMap.values()).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name)
  );
  if (!sorted.length) {
    container.innerHTML = `<span class="muted" style="font-size:0.8rem;">Add pieces to filter by color.</span>`;
    return;
  }

  container.innerHTML = sorted
    .map((c) => {
      const isActive = activeSet.has(c.key);
      return `<button type="button" class="filter-color-chip${isActive ? " active" : ""}" data-filter-color="${esc(c.key)}" aria-pressed="${String(isActive)}" title="Filter by ${esc(c.name)}"><span class="filter-color-dot" style="background:${esc(c.hex)}"></span><span>${esc(c.name)}</span><span class="filter-color-count">${c.count}</span></button>`;
    })
    .join("");
}

function getFilteredWardrobe() {
  let items = [...state.wardrobe];
  if (state.catFilter !== "all") {
    items = items.filter((i) => i.category === state.catFilter);
  }
  if (state.subcatFilter !== "all") {
    items = items.filter((i) => i.subcategory === state.subcatFilter);
  }
  if (state.brandFilter !== "all") {
    items = items.filter((i) => (i.brand || "").trim().toLowerCase() === state.brandFilter.toLowerCase());
  }
  if (state.seasonFilter !== "all") {
    items = items.filter((i) => (i.seasons || []).includes(state.seasonFilter));
  }
  if (state.weatherFilter !== "all") {
    items = items.filter((i) => (i.weather_tags || []).includes(state.weatherFilter));
  }
  if (Array.isArray(state.colorFilters) && state.colorFilters.length > 0) {
    const wanted = new Set(state.colorFilters.map((k) => String(k || "").trim().toLowerCase()).filter(Boolean));
    if (wanted.size > 0) {
      items = items.filter((i) =>
        normalizeItemColors(i).some((c) => wanted.has(String(c?.name || "").trim().toLowerCase()))
      );
    }
  }
  const q = state.searchQuery.toLowerCase().trim();
  if (q) {
    items = items.filter((i) => {
      const colors = normalizeItemColors(i);
      return (
        (i.name || "").toLowerCase().includes(q) ||
        (i.brand || "").toLowerCase().includes(q) ||
        (i.category || "").toLowerCase().includes(q) ||
        (i.subcategory || "").toLowerCase().includes(q) ||
        colors.some((c) => c.name.toLowerCase().includes(q)) ||
        (i.fabric || "").toLowerCase().includes(q) ||
        (i.pattern || "").toLowerCase().includes(q) ||
        (i.notes || "").toLowerCase().includes(q) ||
        (i.style_tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }
  const dir = state.sortDir === "asc" ? 1 : -1;
  if (state.sortBy === "worn") {
    items.sort((a, b) => dir * ((a.wear_count || 0) - (b.wear_count || 0)));
  } else if (state.sortBy === "color") {
    items.sort((a, b) => dir * (a.primary_color || "").localeCompare(b.primary_color || ""));
  } else if (state.sortBy === "category") {
    items.sort(
      (a, b) =>
        dir * ((a.category || "").localeCompare(b.category || "") || (a.name || "").localeCompare(b.name || ""))
    );
  } else if (state.sortBy === "name") {
    items.sort((a, b) => dir * (a.name || "").localeCompare(b.name || ""));
  } else {
    items.sort((a, b) => dir * (a.created_at || "").localeCompare(b.created_at || ""));
  }
  return items;
}

function renderColorBadgeHTML(item) {
  const colors = normalizeItemColors(item);
  const main = colors[0];
  const extraCount = colors.length - 1;
  return `
    <span class="color-badge">
      <span class="swatch-stack">
        ${colors
          .slice(0, 4)
          .map((c) => `<span class="swatch-mini" title="${esc(c.name)}" style="background:${esc(c.hex)}"></span>`)
          .join("")}
      </span>
      ${esc(main.name)}${extraCount > 0 ? ` +${extraCount}` : ""}
    </span>
  `;
}

function updateFilterBadge() {
  const count =
    (state.subcatFilter !== "all" ? 1 : 0) +
    (state.brandFilter !== "all" ? 1 : 0) +
    (state.seasonFilter !== "all" ? 1 : 0) +
    (state.weatherFilter !== "all" ? 1 : 0) +
    (Array.isArray(state.colorFilters) ? state.colorFilters.length : 0);
  const badge = $("#active-filter-badge");
  if (!badge) return;
  badge.textContent = String(count);
  badge.classList.toggle("hidden", count === 0);
}

function getDefaultSortDir(sortBy) {
  return sortBy === "date" || sortBy === "worn" ? "desc" : "asc";
}

function getSortDirLabel(sortBy, sortDir) {
  const isAsc = sortDir === "asc";
  if (sortBy === "date") return isAsc ? "↑ Oldest" : "↓ Newest";
  if (sortBy === "worn") return isAsc ? "↑ Least Worn" : "↓ Most Worn";
  return isAsc ? "↑ A–Z" : "↓ Z–A";
}

function syncWardrobeSortUI() {
  const sortVal = state.sortBy || "date";
  if ($("#wardrobe-sort-bar")) $("#wardrobe-sort-bar").value = sortVal;
  const label = getSortDirLabel(sortVal, state.sortDir || "desc");
  if ($("#wardrobe-sort-dir-btn")) $("#wardrobe-sort-dir-btn").textContent = label;
}

function syncWardrobeBulkBar() {
  const bar = $("#wardrobe-bulk-bar");
  const countEl = $("#wardrobe-bulk-count");
  const impactEl = $("#wardrobe-bulk-impact");
  const delBtn = $("#wardrobe-bulk-delete-btn");
  const rescanSelBtn = $("#wardrobe-bulk-rescan-btn");
  const rescanAllBtn = $("#wardrobe-rescan-all-btn");
  const modeBtn = $("#wardrobe-select-mode-btn");
  const validIds = new Set(state.wardrobe.map((i) => String(i.id)));
  if (state.selectedWardrobeIds) {
    for (const id of Array.from(state.selectedWardrobeIds)) {
      if (!validIds.has(String(id))) state.selectedWardrobeIds.delete(id);
    }
  }
  const hasItems = state.wardrobe.length > 0;
  if (!hasItems) {
    state.wardrobeSelectMode = false;
    state.selectedWardrobeIds = new Set();
  }
  const count = state.selectedWardrobeIds ? state.selectedWardrobeIds.size : 0;
  if (rescanAllBtn) rescanAllBtn.disabled = !hasItems;
  if (modeBtn) {
    modeBtn.disabled = !hasItems;
    modeBtn.classList.toggle("is-active", Boolean(state.wardrobeSelectMode));
    modeBtn.setAttribute("aria-pressed", String(Boolean(state.wardrobeSelectMode)));
    const labelSpan = modeBtn.querySelector("span");
    const modeLabel = state.wardrobeSelectMode ? (count > 0 ? `Done (${count})` : "Done") : "Select";
    if (labelSpan) labelSpan.textContent = modeLabel;
    else modeBtn.textContent = modeLabel;
  }
  if (bar) bar.classList.toggle("hidden", !state.wardrobeSelectMode);
  if (countEl) countEl.textContent = `${count} selected`;
  if (impactEl) {
    if (count > 0) {
      const impact = computeBatchDeleteImpact(
        state.selectedWardrobeIds,
        state.wardrobe,
        state.outfits,
        state.calendarLogs
      );
      impactEl.classList.remove("hidden");
      impactEl.classList.toggle("has-impact", impact.affectedOutfitCount > 0);
      impactEl.textContent =
        impact.affectedOutfitCount > 0
          ? `Affects ${impact.affectedOutfitCount} saved ${impact.affectedOutfitCount === 1 ? "outfit" : "outfits"}`
          : "No saved outfits affected";
    } else {
      impactEl.classList.add("hidden");
      impactEl.classList.remove("has-impact");
      impactEl.textContent = "";
    }
  }
  if (rescanSelBtn) {
    const baseLabel = isGeminiAiActive() ? "↻ Rescan Selected with AI" : "↻ Rescan Selected (Basic Scan)";
    rescanSelBtn.disabled = count === 0;
    rescanSelBtn.textContent = count > 0 ? `${baseLabel} (${count})` : baseLabel;
  }
  if (delBtn) {
    delBtn.disabled = count === 0;
    delBtn.textContent = count > 0 ? `Delete Selected (${count})` : "Delete Selected";
  }
}

function renderWardrobe() {
  refreshSubcatFilterDropdown();
  refreshBrandFilterDropdown();
  refreshColorFilterChips();
  updateFilterBadge();
  $$("#category-chips .chip").forEach((c) => {
    const isActive = c.dataset.cat === state.catFilter;
    c.classList.toggle("active", isActive);
    c.setAttribute("aria-selected", String(isActive));
    if (c.dataset.cat === "all") {
      c.textContent = `All (${state.wardrobe.length})`;
    }
  });

  if (!state.wardrobeViewMode) {
    state.wardrobeViewMode = getLegacyPref(localStorage, "tanuki_wardrobe_view_mode") || "grid";
  }
  const isListMode = state.wardrobeViewMode === "list";
  const grid = $("#wardrobe-grid");
  const empty = $("#wardrobe-empty");
  const summary = $("#wardrobe-summary");
  grid.classList.toggle("is-list", isListMode);
  $$("#wardrobe-view-toggle [data-wardrobe-view]").forEach((btn) => {
    const active = btn.dataset.wardrobeView === state.wardrobeViewMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  syncWardrobeSortUI();
  syncWardrobeBulkBar();

  const syncBanner = $("#wardrobe-sync-banner");
  const syncText = $("#wardrobe-sync-text");
  const syncBtn = $("#wardrobe-sync-btn");
  const rescanStaleBtn = $("#wardrobe-rescan-stale-btn");
  const selectStaleBtn = $("#wardrobe-select-stale-btn");
  if (syncBanner && syncText) {
    const staleSummary = summarizeStaleWardrobe(state.wardrobe, {
      currentMetadataVersion: CURRENT_METADATA_VERSION,
      currentSchemaVersion: CURRENT_SCHEMA_VERSION,
    });
    syncBanner.classList.toggle("hidden", staleSummary.staleCount === 0);
    if (staleSummary.staleCount > 0) {
      syncText.innerHTML = `<strong>${staleSummary.staleCount} ${staleSummary.staleCount === 1 ? "piece uses" : "pieces use"} older scan metadata (v${CURRENT_METADATA_VERSION} available):</strong> Your photos are still valid — rescan these pieces to fill in newer metadata tags, or keep using them as-is.`;
      if (rescanStaleBtn) {
        rescanStaleBtn.textContent = `${isGeminiAiActive() ? "↻ Rescan Stale with AI" : "↻ Rescan Stale (Basic Scan)"} (${staleSummary.staleCount})`;
      }
      if (selectStaleBtn) {
        selectStaleBtn.textContent = `Select Stale (${staleSummary.staleCount})`;
      }
      if (syncBtn) {
        syncBtn.textContent = "Fill Defaults (No Scan)";
      }
    }
  }

  const items = getFilteredWardrobe();

  $("#nav-wardrobe-count").textContent = state.wardrobe.length;

  const limit = getWardrobeItemLimit();
  if (!items.length) {
    grid.innerHTML = "";
    summary.innerHTML = `<span><strong>${state.wardrobe.length}${limit ? ` / ${limit}` : ""}</strong> total pieces${limit === null ? " · Unlimited" : ""}</span>`;
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  summary.innerHTML = `
    <span><strong>${items.length}</strong> ${items.length === 1 ? "piece" : "pieces"} shown · <strong>${state.wardrobe.length}${limit ? ` / ${limit}` : ""}</strong> total${limit === null ? " (Unlimited)" : ""}</span>
  `;

  const top20RankCount = Math.max(1, Math.ceil(state.wardrobe.length * 0.2));
  const mostWornIds = new Set(
    [...state.wardrobe]
      .filter((i) => (Number(i.wear_count) || 0) >= 5)
      .sort((a, b) => (Number(b.wear_count) || 0) - (Number(a.wear_count) || 0))
      .slice(0, top20RankCount)
      .map((i) => i.id)
  );

  grid.innerHTML = items
    .map((item) => {
      const isSelected = Boolean(state.wardrobeSelectMode && state.selectedWardrobeIds?.has(item.id));
      const hasBack = Boolean(item.back_image_data);
      const showBack = hasBack && Boolean(state.wardrobeBackViewIds?.has(item.id));
      const rawImgSrc = String((showBack ? item.back_image_data : item.image_data) || "").trim();
      const imgSrc = rawImgSrc || WARDROBE_PLACEHOLDER_IMG;
      const colors = normalizeItemColors(item);
      const visibleColors = colors.slice(0, 4);
      const extraColors = colors.length - visibleColors.length;
      const wearCount = Math.max(0, Number(item.wear_count) || 0);
      const isMostWorn = mostWornIds.has(item.id);
      const itemStale = isItemOutdated(item);
      const wearNotes = [];
      if (itemStale) wearNotes.push("Older metadata");
      if (item.manually_edited) wearNotes.push("Edited");
      const wearText = wearCount > 0 ? `${wearCount} ${wearCount === 1 ? "wear" : "wears"}` : "Unworn";
      const wearLine = wearNotes.length ? `${wearText} · ${wearNotes.join(" · ")}` : wearText;
      const listMetaHtml = isListMode
        ? `
          <div class="garment-list-meta">
            <div class="garment-meta">${esc(item.subcategory || item.category)} · ${esc(item.fabric)}${categoryUsesFit(item.category) && item.fit ? ` · ${esc(item.fit)}` : ""}</div>
            <div class="tag-row">
              ${colors.slice(0, 3).map((c) => `<span class="mini-tag">${esc(c.name)}</span>`).join("")}
              ${hasBack ? `<span class="mini-tag">Front + Back</span>` : ""}
              ${(item.seasons || []).slice(0, 4).map((s) => `<span class="mini-tag">${esc(s)}</span>`).join("")}
              ${itemStale ? `<span class="mini-tag is-sync-tag" title="Scanned before newer metadata fields were added — rescan to refresh tags">Older Metadata</span>` : ""}
            </div>
          </div>
        `
        : "";
      return `
      <article class="garment-card${state.wardrobeSelectMode ? " is-selectable" : ""}${isSelected ? " is-selected" : ""}" data-item-id="${esc(item.id)}" tabindex="0" aria-label="${esc(item.name)}${state.wardrobeSelectMode ? (isSelected ? " (selected)" : " (not selected)") : ""}">
        <div class="garment-media">
          ${state.wardrobeSelectMode ? `<span class="garment-select-check${isSelected ? " is-checked" : ""}" aria-hidden="true">${isSelected ? "✓" : ""}</span>` : ""}
          <img src="${esc(imgSrc)}" alt="${esc(item.name)}${showBack ? " (Back)" : ""}" loading="lazy" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${WARDROBE_PLACEHOLDER_IMG}';}" />
          ${
            hasBack
              ? `<button type="button" class="garment-fb-btn${showBack ? " is-back" : ""}" data-toggle-side="${esc(item.id)}" aria-pressed="${showBack}" aria-label="Show ${showBack ? "front" : "back"} photo of ${esc(item.name)}" title="${showBack ? "Showing back — click for front" : "Showing front — click for back"}">F/B</button>`
              : ""
          }
        </div>
        <div class="garment-body">
          <div class="garment-swatches" aria-label="Colors: ${esc(colors.map((c) => c.name).join(", "))}">
            ${visibleColors.map((c) => `<span class="garment-swatch" title="${esc(c.name)}" style="background:${esc(c.hex)}"></span>`).join("")}
            ${extraColors > 0 ? `<span class="garment-swatch-more">+${extraColors}</span>` : ""}
          </div>
          <div class="garment-brand">${item.brand ? esc(item.brand) : "&nbsp;"}</div>
          <h3 class="garment-title">${esc(item.name)}</h3>
          <div class="garment-meta-wears">${esc(wearLine)}</div>
          ${isMostWorn ? `<div class="garment-most-worn-tag">MOST WORN</div>` : ""}
          ${itemStale ? '<div class="garment-stale-tag" title="Scanned before newer metadata fields were added — rescan to refresh tags">OLDER METADATA</div>' : ""}
          ${listMetaHtml}
        </div>
      </article>
    `;
    })
    .join("");
}

/* ---------- EDIT MODAL (MULTI-COLOR & SUBCATEGORY SELECTOR) ---------- */

function renderEditColorsList() {
  const root = $("#edit-colors-list");
  root.innerHTML = state.editColors
    .map(
      (c, idx) => `
      <div class="color-picker-chip ${idx === 0 ? "is-main" : ""}" data-edit-color-idx="${idx}">
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" title="Click to change color">
          <input type="color" value="${esc(c.hex)}" aria-label="${idx === 0 ? "Main color picker" : `Additional color ${idx + 1} picker`}" />
          ${idx === 0 ? `<span class="chip-role-tag">Main</span>` : ""}
          <span class="chip-color-label">${esc(c.name)}</span>
        </label>
        ${
          state.editColors.length > 1
            ? `<button type="button" class="chip-remove-btn" data-remove-edit-color="${idx}" title="Remove color" aria-label="Remove color">✕</button>`
            : ""
        }
      </div>
    `
    )
    .join("");
}

const PDP_FORMALITY_NAMES = {
  1: "Lounge / Athletic",
  2: "Casual Everyday",
  3: "Smart Casual",
  4: "Business / Dressy",
  5: "Formal Event",
};

function capFirst(str) {
  const s = String(str || "").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

function formatWeatherTagLabel(tag) {
  return String(tag || "")
    .split("-")
    .map(capFirst)
    .join("-");
}

function renderPdpSummary(item) {
  if (!item) return;
  const breadcrumbEl = $("#pdp-breadcrumb");
  const brandEl = $("#pdp-brand");
  const titleEl = $("#pdp-title");
  const subEl = $("#pdp-sub");
  const fbBadge = $("#pdp-fb-badge");
  const fbCornerBtn = $("#pdp-fb-corner-btn");
  const tminLabelEl = $("#edit-tmin-label");
  const tmaxLabelEl = $("#edit-tmax-label");
  const tableEl = $("#pdp-specs-table");

  const catLabel = capFirst(item.category || "");
  const subLabel = String(item.subcategory || "").trim();

  const breadcrumbTrailEl = $("#pdp-breadcrumb-trail");
  if (breadcrumbTrailEl) {
    const trail = [catLabel, item.name || "Untitled Piece"].filter(Boolean).join(" / ");
    breadcrumbTrailEl.textContent = trail ? ` / ${trail}` : "";
  } else if (breadcrumbEl) {
    breadcrumbEl.textContent = ["← Wardrobe", catLabel, item.name || "Untitled Piece"].filter(Boolean).join(" / ");
  }
  if (brandEl) {
    const brandText = String(item.brand || "").trim();
    brandEl.textContent = brandText;
    brandEl.classList.toggle("hidden", !brandText);
  }
  if (titleEl) {
    titleEl.textContent = item.name || "Untitled Piece";
  }
  if (subEl) {
    subEl.textContent = [catLabel, subLabel].filter(Boolean).join(" / ");
  }
  const hasBack = Boolean(item.back_image_data);
  if (fbBadge) {
    fbBadge.classList.toggle("hidden", !hasBack);
  }
  if (fbCornerBtn) {
    const showBack = hasBack && state.editPhotoSide === "back" && !state.editPhotoPreviewOriginal;
    fbCornerBtn.classList.toggle("hidden", !hasBack);
    fbCornerBtn.classList.toggle("is-back", showBack);
    fbCornerBtn.setAttribute("aria-pressed", String(showBack));
    fbCornerBtn.title = showBack ? "Showing back — click for front" : "Showing front — click for back";
  }
  const isCelsius = state.settings?.preferred_unit === "C";
  if (tminLabelEl) tminLabelEl.textContent = isCelsius ? "Min °C" : "Min °F";
  if (tmaxLabelEl) tmaxLabelEl.textContent = isCelsius ? "Max °C" : "Max °F";
  const tminInput = $("#edit-tmin");
  const tmaxInput = $("#edit-tmax");
  if (tminInput) {
    tminInput.min = isCelsius ? "-30" : "-20";
    tminInput.max = isCelsius ? "50" : "120";
  }
  if (tmaxInput) {
    tmaxInput.min = isCelsius ? "-30" : "-20";
    tmaxInput.max = isCelsius ? "50" : "120";
  }

  if (tableEl) {
    const tbody = tableEl.querySelector("tbody") || tableEl;
    const rows = [];
    rows.push(["Category", [catLabel, subLabel].filter(Boolean).join(" · ") || "—"]);
    rows.push(["Pattern", String(item.pattern || "").trim() || "—"]);
    rows.push([getMaterialLabel(item.category), String(item.fabric || "").trim() || "—"]);
    if (categoryUsesFit(item.category)) {
      rows.push(["Fit / Cut", String(item.fit || "").trim() || "—"]);
    }
    const formLvl = Math.min(5, Math.max(1, Number(item.formality) || 2));
    rows.push(["Formality", `${formLvl} / 5 — ${PDP_FORMALITY_NAMES[formLvl] || "Casual"}`]);
    const tmin = Number.isFinite(Number(item.temp_min_f)) ? Number(item.temp_min_f) : 55;
    const tmax = Number.isFinite(Number(item.temp_max_f)) ? Number(item.temp_max_f) : 75;
    rows.push(["Temp Range", `${toDisplayTemp(tmin)} – ${toDisplayTemp(tmax)}`]);
    const seasons = Array.isArray(item.seasons) && item.seasons.length
      ? item.seasons.map(capFirst).join(", ")
      : "—";
    rows.push(["Seasons", seasons]);
    const weather = Array.isArray(item.weather_tags) && item.weather_tags.length
      ? item.weather_tags.map(formatWeatherTagLabel).join(", ")
      : "—";
    rows.push(["Weather", weather]);
    const styles = Array.isArray(item.style_tags) && item.style_tags.length
      ? item.style_tags.join(", ")
      : "—";
    rows.push(["Style Tags", styles]);
    const notesText = String(item.notes || "").trim();
    if (notesText) {
      rows.push(["Notes", notesText]);
    }
    tbody.innerHTML = rows
      .map(
        ([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`
      )
      .join("");
  }

  const activeId = item.id;
  if (item.front_photo_quality && item.front_photo_quality.score !== null) {
    const syncedQ = syncPhotoQualityFlags(item.front_photo_quality, {
      category: item.category,
      hasBack,
    });
    renderPdpPhotoQualityBox(item, syncedQ);
  } else {
    renderPdpPhotoQualityBox(item, null);
    const srcUrl = item.original_image_data || item.image_data;
    if (
      srcUrl &&
      typeof srcUrl === "string" &&
      srcUrl.startsWith("data:image/") &&
      !srcUrl.startsWith("data:image/svg")
    ) {
      evaluateDataUrlPhotoQuality(srcUrl).then((localQ) => {
        if (!localQ) return;
        const modal = $("#item-modal");
        if (!modal || modal.classList.contains("hidden")) return;
        if (state.editingItemId !== activeId) return;
        const liveItem = state.wardrobe.find((i) => i.id === activeId) || item;
        if (liveItem.front_photo_quality && liveItem.front_photo_quality.score !== null) return;
        const combined = buildCombinedPhotoQuality({
          localQuality: localQ,
          aiScore: null,
          aiTip: "",
          aiRecommendBack: false,
          category: liveItem.category,
          hasBack: Boolean(liveItem.back_image_data),
        });
        renderPdpPhotoQualityBox(liveItem, combined);
      });
    }
  }
  renderPdpStaleMetaBox(item);
}

function renderPdpStaleMetaBox(item) {
  const box = $("#pdp-stale-meta-box");
  if (!box) return;
  const freshness = assessItemMetadataFreshness(item, {
    currentMetadataVersion: CURRENT_METADATA_VERSION,
    currentSchemaVersion: CURRENT_SCHEMA_VERSION,
  });
  if (!freshness.isStale) {
    box.className = "pdp-stale-meta-box hidden";
    box.innerHTML = "";
    return;
  }
  const missingLabels = Array.isArray(freshness.missingFields)
    ? freshness.missingFields.map((f) => String(f || "").replace(/_/g, " ").trim()).filter(Boolean)
    : [];
  const missingHtml = missingLabels.length
    ? ` Missing: ${esc(missingLabels.join(", "))}.`
    : "";
  const fromVer = freshness.itemMetadataVersion || 1;
  box.className = "pdp-stale-meta-box";
  box.innerHTML = [
    `<div class="pdp-stale-meta-head">
      <span class="pdp-stale-meta-label">Older Scan Metadata</span>
      <span class="pdp-stale-meta-pill">v${esc(fromVer)} → v${esc(freshness.currentMetadataVersion)}</span>
    </div>`,
    `<p class="pdp-stale-meta-copy">Your photo is still valid and works across Tanuki, but this piece was scanned before newer metadata fields were added. Re-scan to refresh tags without replacing your photo.${missingHtml}</p>`,
    `<div class="pdp-stale-meta-actions">
      <button type="button" class="btn btn-secondary btn-sm" data-pdp-trigger="rescan-item">↻ Re-scan This Piece</button>
    </div>`,
  ].join("");
}

function renderPdpPhotoQualityBox(item, qualityObj) {
  const box = $("#pdp-photo-quality-box");
  if (!box) return;
  if (!qualityObj || qualityObj.score === null || !qualityObj.tier) {
    box.className = "pdp-photo-quality-box hidden";
    box.innerHTML = "";
    return;
  }
  const { score, tier } = qualityObj;
  const tierLabel = photoQualityTierLabel(tier);
  const meta = formatPhotoQualityMeta(qualityObj);
  const hasBack = Boolean(item?.back_image_data);
  const isApparel = isApparelCategory(item?.category);
  const canSuggestBack = !hasBack && isApparel;
  const recommendBack = canSuggestBack && (score < 70 || Boolean(qualityObj.recommend_back_photo));
  const tip = String(qualityObj.tip || "").trim();

  box.className = `pdp-photo-quality-box is-${tier}`;
  const parts = [
    `<div class="pdp-photo-quality-head">
      <span class="pdp-photo-quality-label">Photo Quality</span>
      <span class="photo-quality-pill is-${tier}">${score}% · ${tierLabel}</span>
      ${meta ? `<span class="pdp-photo-quality-meta">${esc(meta)}</span>` : ""}
    </div>`,
  ];
  if (score >= 70 && score < 85 && tip && !recommendBack) {
    parts.push(`<p class="photo-quality-tip">${esc(tip)}</p>`);
  }
  if (score < 70 || recommendBack) {
    const promptMsg =
      score < 70
        ? `Low photo clarity (${score}%) — taking a brighter, clearer front photo${canSuggestBack ? " or adding a Back Photo" : ""} can improve outfit matching.${tip ? ` ${tip}` : ""}`
        : `Adding a Back Photo can help capture back details for outfit matching.${tip ? ` ${tip}` : ""}`;
    parts.push(`<p class="photo-quality-tip">${esc(promptMsg)}</p>`);
    parts.push(
      `<div class="pdp-photo-quality-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-pdp-trigger="replace-front">↻ Replace Front Photo</button>
        ${canSuggestBack ? `<button type="button" class="btn btn-secondary btn-sm" data-pdp-trigger="add-back">+ Add Back Photo</button>` : ""}
      </div>`
    );
  }
  box.innerHTML = parts.join("");
}

function getDraftEditItemFromForm(baseItem) {
  const cat = $("#edit-category")?.value || baseItem?.category || "tops";
  const subRaw = $("#edit-subcategory")?.value || "";
  const subcat = subRaw && subRaw !== "__new__" ? subRaw : baseItem?.subcategory || "";
  return {
    ...(baseItem || {}),
    name: $("#edit-name")?.value.trim() || baseItem?.name || "",
    brand: $("#edit-brand")?.value.trim() || "",
    category: cat,
    subcategory: subcat,
    pattern: $("#edit-pattern")?.value.trim() || "",
    fabric: $("#edit-fabric")?.value.trim() || "",
    fit: categoryUsesFit(cat) ? ($("#edit-fit")?.value || "") : "",
    formality: Number($("#edit-formality")?.value || baseItem?.formality || 2),
    temp_min_f:
      $("#edit-tmin")?.value !== "" && $("#edit-tmin")?.value !== undefined
        ? inputTempToF($("#edit-tmin").value)
        : Number(baseItem?.temp_min_f ?? 55),
    temp_max_f:
      $("#edit-tmax")?.value !== "" && $("#edit-tmax")?.value !== undefined
        ? inputTempToF($("#edit-tmax").value)
        : Number(baseItem?.temp_max_f ?? 75),
    seasons: $$("#edit-seasons input:checked").map((c) => c.value),
    weather_tags: $$("#edit-weather-tags input:checked").map((c) => c.value),
    style_tags: ($("#edit-style-tags")?.value || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    notes: $("#edit-notes")?.value.trim() || "",
  };
}

function syncEditModalPhotoUI(item) {
  const hasBack = Boolean(item?.back_image_data);
  const tabs = $("#edit-photo-tabs");
  const backBtn = $("#edit-back-photo-btn");
  const rmBackBtn = $("#edit-remove-back-btn");
  if (tabs) tabs.classList.add("hidden");
  if (backBtn) backBtn.textContent = hasBack ? "↻ Replace Back Photo" : "+ Add Back Photo";
  if (rmBackBtn) rmBackBtn.classList.toggle("hidden", !hasBack);
  if (!hasBack) state.editPhotoSide = "front";
  const side = state.editPhotoSide === "back" && hasBack ? "back" : "front";
  $$("#edit-photo-tabs [data-edit-photo-side]").forEach((btn) => {
    const active = btn.dataset.editPhotoSide === side && !state.editPhotoPreviewOriginal;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });

  const activeUrl = side === "back" ? item?.back_image_data : item?.image_data;
  const origUrl = side === "back" ? item?.original_back_image_data : item?.original_image_data;
  const hasDistinctOrig = Boolean(origUrl && origUrl !== activeUrl);
  if (!hasDistinctOrig) state.editPhotoPreviewOriginal = false;
  const isViewingOrig = Boolean(state.editPhotoPreviewOriginal && hasDistinctOrig);

  const imgEl = $("#edit-img");
  if (imgEl) {
    imgEl.src = (isViewingOrig ? origUrl : activeUrl) || WARDROBE_PLACEHOLDER_IMG;
    const labelSide = isViewingOrig ? "Original" : side === "back" ? "Back" : "Front";
    imgEl.alt = `${item?.name || "Garment"} (${labelSide})`;
  }

  const badgeEl = $("#pdp-photo-badge");
  if (badgeEl) {
    const isStudio = side === "back" ? Boolean(item?.studio_generated_back) : Boolean(item?.studio_generated_front);
    const photoMode = side === "back" ? item?.photo_mode_back : item?.photo_mode_front;
    let badgeText = "";
    if (isViewingOrig) {
      badgeText = "Original";
    } else if (isStudio || photoMode === "ai-studio") {
      badgeText = "Studio Photo";
    } else if (photoMode === "free-cutout") {
      badgeText = "Free Cutout · $0";
    } else if (hasDistinctOrig) {
      badgeText = "Original";
    }
    badgeEl.textContent = badgeText;
    badgeEl.classList.toggle("hidden", !badgeText);
  }

  const rail = $("#pdp-thumb-rail");
  if (rail && item) {
    const parts = [];
    const frontActive = side === "front" && !isViewingOrig;
    parts.push(
      `<button type="button" class="pdp-thumb-btn${frontActive ? " is-active" : ""}" data-pdp-thumb="front" role="tab" aria-selected="${frontActive ? "true" : "false"}" aria-label="Front photo" title="Front"><img src="${esc(item.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="Front" /></button>`
    );
    if (hasBack) {
      const backActive = side === "back" && !isViewingOrig;
      parts.push(
        `<button type="button" class="pdp-thumb-btn${backActive ? " is-active" : ""}" data-pdp-thumb="back" role="tab" aria-selected="${backActive ? "true" : "false"}" aria-label="Back photo" title="Back"><img src="${esc(item.back_image_data)}" alt="Back" /></button>`
      );
    } else {
      parts.push(
        `<button type="button" class="pdp-thumb-btn pdp-thumb-add" data-pdp-thumb="add-back" aria-label="Add back photo" title="Add back photo"><span>+ Back</span></button>`
      );
    }
    if (hasDistinctOrig) {
      parts.push(
        `<button type="button" class="pdp-thumb-btn${isViewingOrig ? " is-active" : ""}" data-pdp-thumb="original" role="tab" aria-selected="${isViewingOrig ? "true" : "false"}" aria-label="Preview original photo" title="Original"><img src="${esc(origUrl)}" alt="Original" /></button>`
      );
    }
    rail.innerHTML = parts.join("");
  }

  const cutoutBtn = $("#edit-cutout-photo-btn");
  if (cutoutBtn) {
    cutoutBtn.textContent = side === "back" ? "✂ Free Cutout Back ($0)" : "✂ Free Cutout Front ($0)";
  }
  const rebuildBtn = $("#edit-rebuild-photo-toggle-btn");
  if (rebuildBtn) {
    rebuildBtn.textContent = side === "back" ? "✨ Rebuild Back Photo" : "✨ Rebuild Front Photo";
  }
  $("#edit-rebuild-revert-btn")?.classList.toggle("hidden", !hasDistinctOrig);
  const fbBadge = $("#pdp-fb-badge");
  if (fbBadge) fbBadge.classList.toggle("hidden", !hasBack);
  const fbCornerBtn = $("#pdp-fb-corner-btn");
  if (fbCornerBtn) {
    const showBack = hasBack && side === "back" && !isViewingOrig;
    fbCornerBtn.classList.toggle("hidden", !hasBack);
    fbCornerBtn.classList.toggle("is-back", showBack);
    fbCornerBtn.setAttribute("aria-pressed", String(showBack));
    fbCornerBtn.title = showBack ? "Showing back — click for front" : "Showing front — click for back";
  }
}

function syncEditCategoryMetadataFields(category) {
  const usesFit = categoryUsesFit(category);
  const fitField = $("#edit-fit-field");
  const metaRow = $("#edit-meta-three-col");
  const fabricLabel = $("#edit-fabric-label");
  if (fitField) fitField.classList.toggle("hidden", !usesFit);
  if (metaRow) {
    metaRow.classList.remove("three-col");
    metaRow.classList.add("two-col");
  }
  if (fabricLabel) fabricLabel.textContent = getMaterialLabel(category);
}

function showPdpPhotoRescanBanner(side = "back") {
  const banner = $("#pdp-photo-rescan-banner");
  const textEl = $("#pdp-photo-rescan-text");
  const btn = $("#pdp-photo-rescan-btn");
  const hintEl = $("#pdp-photo-rescan-hint");
  if (!banner) return;
  if (textEl) {
    textEl.textContent =
      side === "back"
        ? "Back photo added — rescan with Front + Back to refresh details?"
        : "Front photo updated — rescan to refresh details?";
  }
  if (btn) {
    btn.disabled = false;
    btn.textContent = isGeminiAiActive()
      ? (side === "back" ? "↻ Rescan Front + Back with AI" : "↻ Rescan with AI")
      : (side === "back" ? "↻ Rescan Front + Back (Basic Scan)" : "↻ Rescan (Basic Scan)");
  }
  if (hintEl) hintEl.value = "";
  banner.dataset.rescanSide = side;
  banner.classList.remove("hidden");
}

function hidePdpPhotoRescanBanner() {
  const banner = $("#pdp-photo-rescan-banner");
  const hintEl = $("#pdp-photo-rescan-hint");
  if (banner) {
    banner.classList.add("hidden");
    delete banner.dataset.rescanSide;
  }
  if (hintEl) hintEl.value = "";
}

function openItemModal(itemId) {
  const item = state.wardrobe.find((i) => i.id === itemId);
  if (!item) return;

  state.editingItemId = item.id;
  $("#edit-id").value = item.id;
  $("#delete-confirm-box")?.classList.add("hidden");
  $("#delete-item-btn")?.classList.remove("hidden");
  $("#edit-rebuild-photo-box")?.classList.add("hidden");
  if ($("#edit-rebuild-context")) $("#edit-rebuild-context").value = "";
  hidePdpPhotoRescanBanner();
  ["pdp-acc-studio", "pdp-acc-edit", "pdp-acc-danger"].forEach((accId) => {
    const el = $(`#${accId}`);
    if (el) el.open = false;
  });

  state.editPhotoSide = "front";
  state.editPhotoPreviewOriginal = false;
  syncEditModalPhotoUI(item);
  renderPdpSummary(item);
  $("#edit-wear-count").textContent = item.wear_count || 0;
  if ($("#wear-dec-btn")) $("#wear-dec-btn").disabled = (item.wear_count || 0) <= 0;
  $("#edit-name").value = item.name;
  $("#edit-brand").value = item.brand || "";
  $("#edit-category").value = item.category;

  $("#edit-new-subcat-wrap").classList.add("hidden");
  $("#edit-new-subcat-input").value = "";
  populateSubcategorySelect($("#edit-subcategory"), item.category, item.subcategory);

  state.editColors = normalizeItemColors(item).map((c) => ({ ...c }));
  renderEditColorsList();

  $("#edit-pattern").value = item.pattern || "Solid";
  $("#edit-fabric").value = item.fabric || getDefaultMaterial(item.category);
  $("#edit-fit").value = item.fit || "Regular";
  syncEditCategoryMetadataFields(item.category);
  $("#edit-formality").value = String(item.formality || 2);
  $("#edit-tmin").value = fToInputTemp(item.temp_min_f);
  $("#edit-tmax").value = fToInputTemp(item.temp_max_f);
  $("#edit-style-tags").value = (item.style_tags || []).join(", ");
  $("#edit-notes").value = item.notes || "";

  $$("#edit-seasons input[type='checkbox']").forEach((cb) => {
    cb.checked = (item.seasons || []).includes(cb.value);
  });
  $$("#edit-weather-tags input[type='checkbox']").forEach((cb) => {
    cb.checked = (item.weather_tags || []).includes(cb.value);
  });

  $("#item-modal").classList.remove("hidden");
}

function openModal(id) {
  const el = $(`#${id}`);
  if (el) el.classList.remove("hidden");
}

function closeModal(id) {
  if (id === "gemini-key-modal" && state.verifyingGeminiKey) return;
  if (id === "item-modal") state.editingItemId = null;
  $(`#${id}`).classList.add("hidden");
}

function openAiKeyModal(provider = "gemini") {
  if (state.access?.is_guest) {
    toast("Sign in with Google to connect personal AI API keys.", true);
    return;
  }
  const prov = AI_PROVIDER_META[provider] ? provider : "gemini";
  const meta = AI_PROVIDER_META[prov];
  activeKeyModalProvider = prov;
  const hasKey = Boolean(getProviderKey(prov));

  const titleEl = $("#gemini-key-modal-title");
  if (titleEl) titleEl.textContent = `${hasKey ? "Replace" : "Add"} ${meta.name} API Key`;
  const labelEl = $("#gemini-key-modal-label");
  if (labelEl) labelEl.textContent = `${meta.name} API Key`;
  const input = $("#modal-gemini-key");
  if (input) {
    input.value = "";
    input.placeholder = meta.placeholder;
  }
  const instr = $("#gemini-key-instructions");
  if (instr) instr.open = false;
  const summaryEl = $("#gemini-key-instructions-summary");
  if (summaryEl) summaryEl.textContent = meta.setupSummary;
  const listEl = $("#gemini-key-instructions-list");
  if (listEl) listEl.innerHTML = meta.setupStepsHtml;
  const capEl = $("#modal-provider-capabilities");
  if (capEl) capEl.innerHTML = meta.capabilitiesHtml;
  const quotaEl = $("#modal-gemini-quota-note");
  if (quotaEl) quotaEl.textContent = meta.quotaNote;
  const errEl = $("#modal-gemini-error");
  if (errEl) {
    errEl.textContent = "";
    errEl.classList.add("hidden");
  }
  $("#gemini-key-modal")?.classList.remove("hidden");
  input?.focus();
}

function openGeminiKeyModal() {
  openAiKeyModal("gemini");
}

/* ---------- UPLOAD & AI SCAN QUEUE ---------- */

function getWardrobeItemLimit() {
  if (state.access?.is_developer || state.access?.role === "developer") return null;
  if (typeof state.access?.max_wardrobe_items === "number") return state.access.max_wardrobe_items;
  return state.access?.is_guest || state.access?.email === "guest@local.browser" ? 200 : 400;
}

async function refreshStagedDuplicates() {
  const wardrobeEntries = [];
  for (const item of state.wardrobe) {
    if (!item) continue;
    const fp = item.image_data ? await getImageFingerprint(item.image_data) : null;
    wardrobeEntries.push({
      id: item.id,
      name: item.name,
      original_hash: item.original_hash || "",
      image_data: item.image_data || "",
      original_image_data: item.original_image_data || "",
      fingerprint: fp,
    });
  }
  const earlierStaged = [];
  for (const staged of state.stagedItems) {
    const cand = {
      originalHash: staged.front?.originalHash || "",
      dataUrl: staged.front?.dataUrl || "",
      fingerprint: staged.front?.fingerprint || null,
    };
    const match = findPreScanExactDuplicate(cand, wardrobeEntries, earlierStaged);
    staged.preScanDuplicate = match;
    if (!match) staged.duplicateKeepAnyway = false;
    earlierStaged.push({
      stagedId: staged.stagedId,
      filename: staged.front?.filename || "photo",
      originalHash: cand.originalHash,
      dataUrl: cand.dataUrl,
      fingerprint: cand.fingerprint,
    });
  }
}

async function handleSelectedFiles(fileList, opts = {}) {
  const cap = enforceUploadBatchCap(fileList, state.stagedItems.length, {
    maxBatchSize: MAX_UPLOAD_BATCH_SIZE,
  });
  if (cap.accepted.length === 0) {
    if (cap.batchFull && cap.skippedForBatchCap > 0) {
      toast(
        `Batch limit reached (${MAX_UPLOAD_BATCH_SIZE}/${MAX_UPLOAD_BATCH_SIZE} staged). Scan or clear this batch before adding more photos.`,
        true
      );
    } else if (!opts.hadFolderDrop && cap.skippedNonImage > 0) {
      toast(
        `Only image files (JPG, PNG, WebP) can be staged — batch-select up to ${MAX_UPLOAD_BATCH_SIZE} photos.`,
        true
      );
    }
    return;
  }

  const limit = getWardrobeItemLimit();
  if (limit !== null) {
    const remaining = limit - (state.wardrobe.length + state.stagedItems.length);
    if (remaining <= 0) {
      toast(
        state.stagedItems.length > 0
          ? `Wardrobe limit reached (${state.wardrobe.length} saved + ${state.stagedItems.length} staged / ${limit} items). Scan, pair Front+Back, or delete existing pieces before adding more.`
          : `Wardrobe limit reached (${state.wardrobe.length}/${limit} items). Delete an existing piece before adding more.`,
        true
      );
      return;
    }
    if (cap.accepted.length > remaining) {
      toast(
        `You have ${remaining} slot${remaining === 1 ? "" : "s"} left under your ${limit}-item limit. Pair Front+Back photos or remove extras before scanning.`,
        true
      );
    }
  }

  let stagedAdded = 0;
  for (const file of cap.accepted) {
    try {
      const processed = await processImageFile(file);
      state.stagedItems.push({
        stagedId: uid(),
        front: processed,
        back: null,
        userCategory: "",
      });
      stagedAdded += 1;
    } catch (err) {
      toast(`Could not load ${file.name}: ${err.message}`, true);
    }
  }

  await refreshStagedDuplicates();
  renderStagedItems();
  if (!stagedAdded) return;
  const dupCount = state.stagedItems.filter((s) => s.preScanDuplicate && !s.duplicateKeepAnyway).length;
  $("#staged-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
  if (cap.skippedForBatchCap > 0) {
    toast(
      `Staged ${stagedAdded} ${stagedAdded === 1 ? "photo" : "photos"} (${MAX_UPLOAD_BATCH_SIZE}-photo batch limit reached). ${cap.skippedForBatchCap} extra photo${cap.skippedForBatchCap === 1 ? "" : "s"} skipped — add them in your next batch.`,
      true
    );
  } else if (dupCount > 0) {
    toast(
      `Staged ${stagedAdded} ${stagedAdded === 1 ? "photo" : "photos"} — ${dupCount} exact duplicate${dupCount === 1 ? "" : "s"} flagged before AI scanning.`,
      true
    );
  } else if (cap.skippedNonImage > 0 && !opts.hadFolderDrop) {
    toast(
      `Staged ${stagedAdded} ${stagedAdded === 1 ? "photo" : "photos"} (${cap.skippedNonImage} non-image skipped) — set types or pair Front + Back, then click Scan.`
    );
  } else {
    toast(
      `Staged ${stagedAdded} ${stagedAdded === 1 ? "photo" : "photos"} — set types or pair Front + Back, then click Scan.`
    );
  }
}

function updateStagedPairButton() {
  const btn = $("#pair-staged-btn");
  if (!btn) return;
  const selected = state.selectedStagedIds
    .map((id) => state.stagedItems.find((s) => s.stagedId === id))
    .filter(Boolean);
  const canPair =
    selected.length === 2 &&
    !selected[0].back &&
    !selected[1].back &&
    !["shoes", "accessories"].includes(selected[0].userCategory) &&
    !["shoes", "accessories"].includes(selected[1].userCategory);
  btn.disabled = !canPair;
}

function renderStagedItems() {
  const sec = $("#staged-section");
  const grid = $("#staged-grid");
  const countEl = $("#staged-count");
  const limitEl = $("#staged-limit");
  const noticeEl = $("#staged-batch-notice");
  const dropZone = $("#drop-zone");
  const pickBtn = $("#pick-photos-btn");
  const scanBtn = $("#start-staged-scan-btn");
  if (!sec || !grid) return;

  const hasGemini = isGeminiAiActive();
  const isBatchFull = state.stagedItems.length >= MAX_UPLOAD_BATCH_SIZE;
  if (countEl) countEl.textContent = state.stagedItems.length;
  if (limitEl) limitEl.textContent = String(MAX_UPLOAD_BATCH_SIZE);
  if (noticeEl) noticeEl.classList.toggle("hidden", !isBatchFull);
  if (dropZone) dropZone.classList.toggle("is-batch-full", isBatchFull);
  if (pickBtn) {
    pickBtn.textContent = isBatchFull
      ? `Batch Full (${MAX_UPLOAD_BATCH_SIZE} / ${MAX_UPLOAD_BATCH_SIZE})`
      : "Choose Photos / Camera";
  }
  const dupCount = state.stagedItems.filter((s) => s.preScanDuplicate && !s.duplicateKeepAnyway).length;
  const scanCount = state.stagedItems.length - dupCount;
  const dupBanner = $("#staged-dup-banner");
  const dupText = $("#staged-dup-text");
  if (dupBanner) dupBanner.classList.toggle("hidden", dupCount === 0);
  if (dupText && dupCount > 0) {
    dupText.textContent = `${dupCount} exact duplicate ${dupCount === 1 ? "photo already exists" : "photos already exist"} — will be skipped before AI scanning unless you check "Keep Anyway".`;
  }
  if (scanBtn) {
    const noun = scanCount === 1 ? "Piece" : "Pieces";
    scanBtn.textContent = hasGemini ? `Scan ${scanCount} ${noun} with AI` : `Scan ${scanCount} ${noun} (Basic Scan)`;
    scanBtn.disabled = Boolean(state.isScanningBatch) || scanCount === 0;
  }

  if (!state.stagedItems.length) {
    sec.classList.add("hidden");
    grid.innerHTML = "";
    state.selectedStagedIds = [];
    updateStagedPairButton();
    return;
  }

  sec.classList.remove("hidden");
  grid.innerHTML = state.stagedItems
    .map((item) => {
      const isSelected = state.selectedStagedIds.includes(item.stagedId);
      const canPair = !item.back && !["shoes", "accessories"].includes(item.userCategory);
      const q = item.front?.photoQuality;
      const qualityHtml =
        q && typeof q.score === "number"
          ? `<div class="photo-quality-row">
              <span class="photo-quality-pill is-${q.tier}">Front ${q.score}% · ${photoQualityTierLabel(q.tier)}</span>
              ${q.score >= 70 && q.score < 85 && q.tip ? `<span class="photo-quality-tip">${esc(q.tip)}</span>` : ""}
              ${
                q.score < 70
                  ? `<div class="photo-quality-alert">Low front photo clarity (${q.score}%). ${canPair ? "Retake a clearer shot or pair a Back Photo to improve matching." : "Consider retaking in brighter, even light."}${q.tip ? ` ${esc(q.tip)}` : ""}</div>`
                  : ""
              }
            </div>`
          : "";
      const isDup = Boolean(item.preScanDuplicate && !item.duplicateKeepAnyway);
      const dupHtml = item.preScanDuplicate
        ? `<div class="staged-dup-alert">
            <span>${esc(item.preScanDuplicate.reason)}</span>
            <label class="checkbox-row staged-dup-keep-row">
              <input type="checkbox" data-staged-dup-keep="${esc(item.stagedId)}" ${item.duplicateKeepAnyway ? "checked" : ""} />
              <span>Keep Anyway</span>
            </label>
          </div>`
        : "";
      return `
      <article class="staged-card ${isSelected ? "is-selected" : ""} ${isDup ? "is-duplicate" : ""}" data-staged-id="${esc(item.stagedId)}">
        <div class="staged-photos-row ${item.back ? "has-pair" : ""}">
          <div class="staged-photo-box">
            <img src="${esc(item.front.dataUrl)}" alt="Front photo" />
            <span class="staged-side-tag">Front</span>
          </div>
          ${
            item.back
              ? `
            <div class="staged-photo-box">
              <img src="${esc(item.back.dataUrl)}" alt="Back photo" />
              <span class="staged-side-tag">Back</span>
            </div>`
              : ""
          }
        </div>
        ${dupHtml}
        ${qualityHtml}
        <label class="field">
          <span>Type / Category (Optional)</span>
          <select data-staged-cat="${esc(item.stagedId)}">
            <option value="" ${!item.userCategory ? "selected" : ""}>${hasGemini ? "Auto (Let AI decide)" : "Auto (Basic Scan)"}</option>
            ${["tops", "bottoms", "outerwear", "dresses", "shoes", "accessories"]
              .map((c) => `<option value="${c}" ${item.userCategory === c ? "selected" : ""}>${c[0].toUpperCase() + c.slice(1)}</option>`)
              .join("")}
          </select>
        </label>
        <div class="staged-actions-row">
          ${
            item.back
              ? `
            <button type="button" class="btn btn-sm btn-secondary" data-staged-swap="${esc(item.stagedId)}" title="Swap Front and Back photos" aria-label="Swap Front and Back photos">⇄ Swap F/B</button>
            <button type="button" class="btn btn-sm btn-secondary" data-staged-unpair="${esc(item.stagedId)}">Unpair</button>
          `
              : `
            <label class="checkbox-row" style="font-size:0.8rem;" title="${canPair ? "Select 2 pieces to pair as Front + Back" : "Only available for clothing items"}">
              <input type="checkbox" data-staged-select="${esc(item.stagedId)}" aria-label="Select photo to pair as Front or Back" ${isSelected ? "checked" : ""} ${canPair ? "" : "disabled"} />
              <span>${canPair ? "Pair F/B" : "Single photo"}</span>
            </label>
          `
          }
          <button type="button" class="btn btn-sm btn-danger" data-staged-remove="${esc(item.stagedId)}">Remove</button>
        </div>
      </article>
    `;
    })
    .join("");
  updateStagedPairButton();
  syncStudioPhotoOptionUI();
}

async function runStagedBatchScan() {
  if (state.isScanningBatch || !state.stagedItems.length) return;
  const limit = getWardrobeItemLimit();
  if (limit !== null && state.wardrobe.length >= limit) {
    toast(`Wardrobe limit reached (${state.wardrobe.length}/${limit} items).`, true);
    return;
  }

  const hint = "";
  const progBanner = $("#batch-progress-banner");
  const progText = $("#batch-progress-text");
  const progPct = $("#batch-progress-pct");
  const progFill = $("#batch-progress-fill");
  const scanBtn = $("#start-staged-scan-btn");
  const pickBtn = $("#pick-photos-btn");
  const skippedDupCount = state.stagedItems.filter((s) => s.preScanDuplicate && !s.duplicateKeepAnyway).length;
  const itemsToScan = state.stagedItems.filter((s) => !s.preScanDuplicate || s.duplicateKeepAnyway);
  if (!itemsToScan.length) {
    progBanner.classList.add("hidden");
    toast("All staged photos are exact duplicates — remove them or check 'Keep Anyway' before scanning.", true);
    return;
  }
  if (skippedDupCount > 0) {
    toast(`Skipping ${skippedDupCount} exact duplicate ${skippedDupCount === 1 ? "photo" : "photos"} before AI scanning.`);
  }
  const total = itemsToScan.length;
  const activeTxt = getActiveTextProvider();
  const activeImg = getActiveImageProvider();
  const hadUserKey = hasEffectiveTextAi();
  const textScanLabel = activeTxt.key ? activeTxt.label : isUsingOwnerKeyForText() ? "Owner Free Vision ($0)" : "";
  const photoMode = getScanPhotoMode();
  const wantAiStudio = photoMode === "ai-studio" && hasEffectiveImageAi();
  const wantFreeCutout = photoMode === "free-cutout";
  let completed = 0;
  let cutoutStatusText = "";
  const buildStatusText = () => {
    const modeTag = wantAiStudio ? " + AI studio photos" : wantFreeCutout ? " + free cutouts" : "";
    const statusSuffix = cutoutStatusText ? ` (${cutoutStatusText})` : "";
    return `${hadUserKey ? `${textScanLabel} scanning` : "Local scanning"}${modeTag} ${completed} of ${total} ${total === 1 ? "piece" : "pieces"}...${statusSuffix}`;
  };
  const updateProgress = () => {
    const pct = Math.round((completed / total) * 100);
    const msg = buildStatusText();
    progText.textContent = msg;
    progPct.textContent = `${pct}%`;
    progFill.style.width = `${pct}%`;
    updateBlockingSaveOverlay({ status: msg, progress: pct });
  };

  state.isScanningBatch = true;
  if (scanBtn) scanBtn.disabled = true;
  if (pickBtn) pickBtn.disabled = true;
  progBanner.classList.remove("hidden");
  showBlockingSaveOverlay({
    title: hadUserKey ? "Running AI scan now…" : "Running Basic Scan now…",
    status: buildStatusText(),
    note: "Please wait — don't close this tab or click anything until scanning finishes.",
    progress: 0,
  });
  updateProgress();

  try {

  const results = new Array(total).fill(null);
  const subcatMap = getAllSubcategoriesMap();
  let cursor = 0;
  let batchAiWarning = null;
  let quotaHit = false;
  let ownerWeeklyQuotaHit = false;
  let ownerFreeTierHit = false;
  let byokQuotaHit = false;
  let studioImageBlocked = false;
  let studioWeeklyQuotaHit = false;
  let studioSpendCapHit = false;
  let studioWarning = null;
  let studioGeneratedCount = 0;
  let usedOwnerKeyForStudio = false;
  let cutoutWarning = null;
  let cutoutGeneratedCount = 0;
  const concurrency = Math.min(3, total);

  const worker = async () => {
    while (cursor < total) {
      const idx = cursor++;
      const staged = itemsToScan[idx];
      const usedKeyThisItem = hadUserKey && !quotaHit;
      const aiPayload = usedKeyThisItem ? getAiPayload() : {};
      try {
        const res = await api("/api/analyze", {
          method: "POST",
          body: JSON.stringify({
            image_data: staged.front.scanDataUrl || staged.front.dataUrl,
            back_image_data: staged.back?.scanDataUrl || staged.back?.dataUrl || "",
            user_category: staged.userCategory || "",
            image_stats: staged.front.stats || null,
            filename: staged.front.filename,
            hint,
            dominant_hex: staged.front.dominantHex,
            secondary_hex: staged.front.secondaryHex,
            extracted_hexes: staged.front.extractedHexes,
            existing_subcategories: subcatMap,
            ...aiPayload,
          }),
        });
        if (res.quota) {
          applyQuotaUpdate(res.quota);
        }
        const analysis = res.analysis || {};
        const frontPhotoQuality = buildCombinedPhotoQuality({
          localQuality: staged.front.photoQuality || null,
          aiScore: analysis.front_photo_quality_pct ?? res.front_photo_quality_pct ?? null,
          aiTip: analysis.photo_quality_tip ?? res.photo_quality_tip ?? "",
          aiRecommendBack: Boolean(analysis.recommend_back_photo ?? res.recommend_back_photo),
          category: analysis.category || staged.userCategory || "tops",
          hasBack: Boolean(staged.back?.dataUrl),
        });
        if (analysis.quota_exceeded) {
          ownerWeeklyQuotaHit = true;
          quotaHit = true;
          if (!batchAiWarning && analysis.ai_warning) batchAiWarning = analysis.ai_warning;
        } else if (analysis.free_tier_exhausted) {
          ownerFreeTierHit = true;
          quotaHit = true;
          if (!batchAiWarning && analysis.ai_warning) batchAiWarning = analysis.ai_warning;
        } else if (analysis.ai_warning) {
          if (!batchAiWarning) batchAiWarning = analysis.ai_warning;
          if (/quota|rate limit|429|resource_exhausted|insufficient/i.test(analysis.ai_warning)) {
            quotaHit = true;
            if (activeTxt.key) byokQuotaHit = true;
          }
        }
        const fellBackFromAi =
          hadUserKey &&
          !["gemini", "openai", "claude"].includes(analysis.ai_source) &&
          analysis.quality_ok !== false &&
          (quotaHit || Boolean(analysis.ai_warning));
        if (analysis.quality_ok === false) {
          results[idx] = {
            tempId: uid(),
            image_data: staged.front.dataUrl,
            back_image_data: staged.back?.dataUrl || "",
            original_image_data: staged.front.scanDataUrl || staged.front.dataUrl,
            original_back_image_data: staged.back ? (staged.back.scanDataUrl || staged.back.dataUrl) : "",
            studio_generated_front: false,
            studio_generated_back: false,
            photo_mode_front: "original",
            photo_mode_back: "original",
            front_photo_quality: frontPhotoQuality,
            original_hash: staged.front.originalHash || "",
            fingerprint: staged.front.fingerprint,
            qualityRejected: true,
            qualityReason:
              analysis.quality_reason ||
              (hadUserKey
                ? "Photo is not clear enough for AI scan. Enter details manually or discard."
                : "Photo is not clear enough for Local Smart Scan. Enter details manually or discard."),
            name: staged.front.filename.replace(/\.[^.]+$/, "") || "Custom Piece",
            category: staged.userCategory || "tops",
            subcategory: getSubcategoriesForCategory(staged.userCategory || "tops")[0],
            colors: [{ name: "Charcoal", hex: staged.front.dominantHex || "#3F3F46" }],
            pattern: "Solid",
            fabric: "Cotton",
            fit: "Regular",
            formality: 2,
            seasons: ["spring", "fall"],
            temp_min_f: 50,
            temp_max_f: 80,
            weather_tags: [],
            style_tags: [],
            ai_source: analysis.ai_source || "quality-check",
          };
        } else {
          let frontImgUrl = staged.front.dataUrl;
          let backImgUrl = staged.back?.dataUrl || "";
          let studioFrontDone = false;
          let studioBackDone = false;
          let photoModeFront = "original";
          let photoModeBack = "original";
          const origFront = staged.front.scanDataUrl || staged.front.dataUrl;
          const origBack = staged.back ? (staged.back.scanDataUrl || staged.back.dataUrl) : "";

          if (wantFreeCutout) {
            const onCutoutStatus = (msg) => {
              cutoutStatusText = String(msg || "").trim();
              updateProgress();
            };
            try {
              const frontCut = await runFreeCutoutOnDataUrl(origFront, onCutoutStatus);
              if (frontCut?.imageUrl && !frontCut.isEmpty) {
                frontImgUrl = frontCut.imageUrl;
                photoModeFront = "free-cutout";
                cutoutGeneratedCount += 1;
              } else if (frontCut?.isEmpty && !cutoutWarning) {
                cutoutWarning = "Detected an empty cutout — kept original photo.";
              }
              if (origBack) {
                const backCut = await runFreeCutoutOnDataUrl(origBack, onCutoutStatus);
                if (backCut?.imageUrl && !backCut.isEmpty) {
                  backImgUrl = backCut.imageUrl;
                  photoModeBack = "free-cutout";
                  cutoutGeneratedCount += 1;
                } else if (backCut?.isEmpty && !cutoutWarning) {
                  cutoutWarning = "Detected an empty back cutout — kept original photo.";
                }
              }
            } catch (cutErr) {
              if (!cutoutWarning) cutoutWarning = cutErr?.message || "On-device cutout failed.";
            } finally {
              cutoutStatusText = "";
            }
          } else if (wantAiStudio && !studioImageBlocked) {
            const normColors = normalizeItemColors(analysis);
            const commonMeta = {
              itemName: analysis.name || "",
              category: analysis.category || staged.userCategory || "",
              subcategory: analysis.subcategory || "",
              primaryColor: normColors[0]?.name || "",
            };
            try {
              const jobs = [
                requestStudioPhoto({ sourceDataUrl: origFront, side: "front", ...commonMeta }),
              ];
              if (origBack) {
                jobs.push(requestStudioPhoto({ sourceDataUrl: origBack, side: "back", ...commonMeta }));
              }
              const [frontStudio, backStudio] = await Promise.all(jobs);
              if (frontStudio?.quota) applyQuotaUpdate(frontStudio.quota);
              if (backStudio?.quota) applyQuotaUpdate(backStudio.quota);
              if (frontStudio?.spend_cap_exceeded || backStudio?.spend_cap_exceeded) {
                studioSpendCapHit = true;
                studioImageBlocked = true;
                loadUserQuota();
              }
              if (frontStudio?.quota_exceeded || backStudio?.quota_exceeded) {
                studioWeeklyQuotaHit = true;
                studioImageBlocked = true;
              }
              if (frontStudio?.imageUrl) {
                frontImgUrl = frontStudio.imageUrl;
                studioFrontDone = true;
                photoModeFront = "ai-studio";
                studioGeneratedCount += 1;
                if (frontStudio.used_owner_key || isUsingOwnerKeyForImage()) usedOwnerKeyForStudio = true;
              } else if (frontStudio?.warning) {
                if (!studioWarning) studioWarning = frontStudio.warning;
                if (frontStudio.spend_cap_exceeded || frontStudio.quota_exceeded || frontStudio.paid_tier_required || frontStudio.unsupported_by_provider || /quota|credit|billing|429|spend cap/i.test(frontStudio.warning)) {
                  studioImageBlocked = true;
                }
              }
              if (backStudio?.imageUrl) {
                backImgUrl = backStudio.imageUrl;
                studioBackDone = true;
                photoModeBack = "ai-studio";
                studioGeneratedCount += 1;
                if (backStudio.used_owner_key || isUsingOwnerKeyForImage()) usedOwnerKeyForStudio = true;
              } else if (backStudio?.warning && !studioWarning) {
                studioWarning = backStudio.warning;
              }
            } catch (studioErr) {
              if (!studioWarning) studioWarning = studioErr?.message || "Studio photo generation failed.";
            }
          }

          results[idx] = {
            tempId: uid(),
            image_data: frontImgUrl,
            back_image_data: backImgUrl,
            original_image_data: origFront,
            original_back_image_data: origBack,
            studio_generated_front: studioFrontDone,
            studio_generated_back: studioBackDone,
            photo_mode_front: photoModeFront,
            photo_mode_back: photoModeBack,
            front_photo_quality: frontPhotoQuality,
            original_hash: staged.front.originalHash || "",
            fingerprint: staged.front.fingerprint,
            ...analysis,
            usedQuotaFallback: fellBackFromAi,
            colors: normalizeItemColors(analysis),
            clarificationQuestion: analysis.clarification_question || "",
            clarificationField: analysis.clarification_field || "",
            clarificationOptions: Array.isArray(analysis.clarification_options) ? analysis.clarification_options : [],
            clarificationAnswered: false,
          };
        }
      } catch (err) {
        results[idx] = {
          tempId: uid(),
          image_data: staged.front.dataUrl,
          back_image_data: staged.back?.dataUrl || "",
          front_photo_quality: buildCombinedPhotoQuality({
            localQuality: staged.front.photoQuality || null,
            aiScore: null,
            aiTip: "",
            aiRecommendBack: false,
            category: staged.userCategory || "tops",
            hasBack: Boolean(staged.back?.dataUrl),
          }),
          fingerprint: staged.front.fingerprint,
          qualityRejected: true,
          qualityReason: `${hadUserKey ? "AI scan" : "Local scan"} failed (${err.message}). You can enter the item details manually below.`,
          name: staged.front.filename.replace(/\.[^.]+$/, "") || "Custom Piece",
          category: staged.userCategory || "tops",
          subcategory: getSubcategoriesForCategory(staged.userCategory || "tops")[0],
          colors: [{ name: "Charcoal", hex: staged.front.dominantHex || "#3F3F46" }],
          pattern: "Solid",
          fabric: "Cotton",
          fit: "Regular",
          formality: 2,
          seasons: ["spring", "fall"],
          temp_min_f: 50,
          temp_max_f: 80,
          weather_tags: [],
          style_tags: [],
          ai_source: "manual-backup",
        };
      } finally {
        completed += 1;
        updateProgress();
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  const quotaBanner = $("#scan-quota-banner");
  const validResults = results.filter(Boolean);
  const geminiScannedCount = validResults.filter((r) => ["gemini", "openai", "claude"].includes(r.ai_source)).length;
  const fallbackScannedCount = validResults.filter((r) => r.usedQuotaFallback).length;

  if (quotaBanner) {
    const notes = [];
    const keptPart = geminiScannedCount
      ? `${geminiScannedCount} ${geminiScannedCount === 1 ? "piece was" : "pieces were"} scanned by AI and kept.`
      : "";
    const scanCap = Number(state.quota?.scan_limit ?? state.serverConfig?.owner_weekly_scan_limit ?? 100);
    const imgCap = Number(state.quota?.image_limit ?? state.serverConfig?.owner_weekly_image_limit ?? 100);
    if (ownerWeeklyQuotaHit) {
      notes.push(`<strong>Weekly Paid Tier Limit Reached (${scanCap}/wk):</strong> ${keptPart} Remaining piece(s) fell back to <strong>Local Smart Scan</strong> — resets Mon 00:00 UTC. Add a personal BYOK API key for unthrottled scans.`);
    }
    if (ownerFreeTierHit) {
      notes.push(`<strong>Shared Free Tier Vision AI Exhausted ($0 paid credits spent):</strong> ${keptPart} Fell back to <strong>Local Smart Scan</strong> until Google Free Tier resets.`);
    }
    if (byokQuotaHit && fallbackScannedCount > 0 && !ownerWeeklyQuotaHit && !ownerFreeTierHit) {
      notes.push(`<strong>Personal AI Key Quota Reached Mid-Batch:</strong> ${keptPart} ${fallbackScannedCount} ${fallbackScannedCount === 1 ? "piece" : "pieces"} fell back to <strong>Local Smart Scan</strong> so nothing was lost.`);
    } else if (fallbackScannedCount > 0 && !ownerWeeklyQuotaHit && !ownerFreeTierHit && !byokQuotaHit) {
      notes.push(`<strong>AI Fallback Used Mid-Batch:</strong> ${keptPart} ${fallbackScannedCount} ${fallbackScannedCount === 1 ? "piece" : "pieces"} fell back to <strong>Local Smart Scan</strong> so nothing was lost.`);
    }
    if (cutoutWarning) {
      notes.push(`<strong>Free Cutout Notice:</strong> Kept original photo(s) — ${esc(cutoutWarning)}`);
    }
    if (cutoutGeneratedCount > 0) {
      notes.push(`<strong>✓ Created ${cutoutGeneratedCount} free blank-BG ${cutoutGeneratedCount === 1 ? "cutout" : "cutouts"} ($0 on-device)</strong>. Use <strong>Cutout</strong>, <strong>Rebuild</strong>, or <strong>Revert</strong> on any card to adjust.`);
    }
    if (studioSpendCapHit) {
      const capUsd = state.quota?.paid_spend_limit_usd || state.serverConfig?.owner_paid_spend_limit_usd || "10.00";
      notes.push(`<strong>Paid Studio Budget Cap Reached ($${esc(capUsd)}):</strong> Kept original photo(s) — <strong>$0 Free Blank-BG Cutout</strong> &amp; $0 Free Vision scans keep working after the cap.`);
    } else if (studioWeeklyQuotaHit) {
      notes.push(`<strong>Studio Photo Weekly Limit Reached (${imgCap}/wk):</strong> Kept original photo(s) — <strong>$0 Free Blank-BG Cutout</strong> is still available. Weekly cap resets Mon 00:00 UTC.`);
    } else if (studioWarning) {
      notes.push(`<strong>Studio Photo Notice:</strong> Kept original photo(s) — ${esc(studioWarning)}`);
    }
    if (studioGeneratedCount > 0) {
      notes.push(`<strong>✓ Generated ${studioGeneratedCount} clean studio ${studioGeneratedCount === 1 ? "photo" : "photos"}</strong>${usedOwnerKeyForStudio ? " (via Owner Paid Studio Image Key)" : ""} on a blank background. Use <strong>Rebuild</strong> on any card to adjust with extra context or revert.`);
    }
    if (notes.length) {
      quotaBanner.innerHTML = `<span>${notes.join("<br />")}</span>`;
      quotaBanner.classList.remove("hidden");
    } else {
      quotaBanner.classList.add("hidden");
      quotaBanner.innerHTML = "";
    }
  }
  renderQuotaMeters();
  if (ownerWeeklyQuotaHit) {
    toast("Weekly Paid Tier scan limit reached — fell back to Local Smart Scan (resets Mon 00:00 UTC).", true);
  } else if (ownerFreeTierHit) {
    toast("Shared Free Tier Vision AI exhausted ($0 spent) — fell back to Local Smart Scan.", true);
  } else if (batchAiWarning) {
    toast(`AI fallback: ${batchAiWarning} Used Local Smart Scan for remaining pieces.`, true);
  }
  if (validResults.length) {
    updateBlockingSaveOverlay({ status: "Checking for duplicates…", progress: 96 });
    let dupCount = 0;
    let rejectedCount = 0;
    const pool = [...state.wardrobe, ...state.scanQueue];
    for (const item of validResults) {
      if (item.qualityRejected) {
        rejectedCount += 1;
        continue;
      }
      const match = await findDuplicateMatch(item, pool);
      if (match) {
        item.duplicateMatch = match;
        item.duplicateConfirmed = false;
        dupCount += 1;
      }
      pool.push(item);
    }

    state.stagedItems = [];
    state.selectedStagedIds = [];
    renderStagedItems();
    state.scanQueue.push(...validResults);
    renderScanQueue();
    updateBlockingSaveOverlay({ status: "Scan complete!", progress: 100 });
    $("#scan-queue-section").scrollIntoView({ behavior: "smooth", block: "start" });

    if (rejectedCount > 0 || dupCount > 0) {
      toast(
        `Scanned ${validResults.length} piece(s) — ${rejectedCount} need manual entry/retake, ${dupCount} possible duplicate(s) flagged.`,
        true
      );
    } else {
      toast(`Scanned ${validResults.length} ${validResults.length === 1 ? "piece" : "pieces"} — review & confirm below to add to wardrobe.`);
    }
  }
  } finally {
    state.isScanningBatch = false;
    hideBlockingSaveOverlay();
    if (pickBtn) pickBtn.disabled = false;
    if (scanBtn) {
      const remDup = state.stagedItems.filter((s) => s.preScanDuplicate && !s.duplicateKeepAnyway).length;
      scanBtn.disabled = state.stagedItems.length - remDup <= 0;
    }
    setTimeout(() => progBanner.classList.add("hidden"), 800);
  }
}

function syncQueueHeaderButtons() {
  const saveAllBtn = $("#save-all-queue-btn");
  const clearBtn = $("#clear-queue-btn");
  const eligibleCount = state.scanQueue.filter((q) => !q?.qualityRejected).length;
  if (saveAllBtn) {
    saveAllBtn.disabled = Boolean(state.isSavingQueue) || eligibleCount === 0;
    saveAllBtn.textContent =
      eligibleCount > 0
        ? `Confirm & Add All (${eligibleCount})`
        : "Confirm & Add All to Wardrobe";
  }
  if (clearBtn) {
    clearBtn.disabled = Boolean(state.isSavingQueue) || state.scanQueue.length === 0;
  }
}

function renderScanQueue() {
  const sec = $("#scan-queue-section");
  const container = $("#scan-queue");
  $("#queue-count").textContent = state.scanQueue.length;
  if (!state.scanQueue.length) {
    sec.classList.add("hidden");
    $("#scan-quota-banner")?.classList.add("hidden");
    container.innerHTML = "";
    syncQueueHeaderButtons();
    return;
  }
  sec.classList.remove("hidden");
  syncQueueHeaderButtons();

  const renderQueueCard = (q, idx) => {
    const colors = normalizeItemColors(q);
    const subcatOptions = getSubcategoriesForCategory(q.category || "tops");
    if (q.subcategory && !subcatOptions.some((s) => s.toLowerCase() === q.subcategory.toLowerCase())) {
      subcatOptions.push(q.subcategory);
    }
    const dup = q.duplicateMatch;
    const showDupWarning = dup && !q.duplicateConfirmed;
    const showQuestion = q.clarificationQuestion && !q.clarificationAnswered && !q.qualityRejected;
    const pq = q.front_photo_quality
      ? syncPhotoQualityFlags(q.front_photo_quality, {
          category: q.category,
          hasBack: Boolean(q.back_image_data),
        })
      : null;
    const pqCanSuggestBack = !q.back_image_data && isApparelCategory(q.category);
    const pqMeta = formatPhotoQualityMeta(pq);
    const pqHtml =
      pq && pq.score !== null
        ? `<div class="photo-quality-row">
            <span class="photo-quality-pill is-${pq.tier}">${pq.score}% · ${photoQualityTierLabel(pq.tier)}</span>
            ${pqMeta ? `<span class="photo-quality-meta">${esc(pqMeta)}</span>` : ""}
            ${pq.score >= 70 && pq.score < 85 && pq.tip && !(pq.recommend_back_photo && pqCanSuggestBack) ? `<span class="photo-quality-tip">${esc(pq.tip)}</span>` : ""}
            ${
              pq.score < 70
                ? `<div class="photo-quality-alert">Low front photo clarity (${pq.score}%). ${pqCanSuggestBack ? "Retake a clearer shot or add a Back Photo." : "Consider retaking in brighter, even light."}${pq.tip ? ` ${esc(pq.tip)}` : ""}</div>`
                : pq.recommend_back_photo && pqCanSuggestBack
                ? `<div class="photo-quality-alert is-suggest">Adding a Back Photo can help capture back details for outfit matching.${pq.tip ? ` ${esc(pq.tip)}` : ""}</div>`
                : ""
            }
          </div>`
        : "";
    return `
      <div class="queue-card ${showDupWarning ? "is-duplicate" : ""}" data-q-idx="${idx}">
        <div class="queue-media-col">
          <div class="queue-thumb">
            <div class="queue-thumb-stack">
              <img src="${esc(q.image_data)}" alt="${esc(q.name)} (Front)" />
              ${
                q.back_image_data
                  ? `<div class="queue-back-thumb"><img src="${esc(q.back_image_data)}" alt="${esc(q.name)} (Back)" /><span class="staged-side-tag">Back</span></div>`
                  : ""
              }
            </div>
          </div>
          ${
            q.studio_generated_front || q.studio_generated_back || q.photo_mode_front === "free-cutout" || q.photo_mode_back === "free-cutout"
              ? `<div class="queue-badges" style="margin-top:6px;display:flex;gap:4px;flex-wrap:wrap;">
                  ${q.photo_mode_front === "free-cutout" || q.photo_mode_back === "free-cutout" ? `<span class="cutout-badge">✂ Free Cutout ($0)</span>` : ""}
                  ${q.studio_generated_front || q.studio_generated_back ? `<span class="studio-badge">✓ Studio Clean</span>` : ""}
                </div>`
              : ""
          }
          ${pqHtml}
          <div class="queue-photo-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-q-cutout="${idx}:front" title="Create a $0 blank-background cutout in your browser">✂ Cutout Front</button>
            ${
              q.back_image_data
                ? `<button type="button" class="btn btn-secondary btn-sm" data-q-cutout="${idx}:back" title="Create a $0 blank-background cutout in your browser">✂ Cutout Back</button>`
                : ""
            }
            <button type="button" class="btn btn-secondary btn-sm" data-q-rebuild-toggle="${idx}:front" title="Regenerate front photo on a clean blank studio background">✨ Rebuild Front</button>
            ${
              q.back_image_data
                ? `<button type="button" class="btn btn-secondary btn-sm" data-q-rebuild-toggle="${idx}:back" title="Regenerate back photo on a clean blank studio background">✨ Rebuild Back</button>`
                : ""
            }
            ${
              q.original_image_data && q.image_data !== q.original_image_data
                ? `<button type="button" class="btn btn-secondary btn-sm" data-q-revert-photo="${idx}:front">Revert Front</button>`
                : ""
            }
            ${
              q.original_back_image_data && q.back_image_data && q.back_image_data !== q.original_back_image_data
                ? `<button type="button" class="btn btn-secondary btn-sm" data-q-revert-photo="${idx}:back">Revert Back</button>`
                : ""
            }
          </div>
          ${
            q.rebuildSide
              ? `<div class="queue-rebuild-panel">
                  <label class="field">
                    <span style="font-size:0.76rem;">Extra Context for ${q.rebuildSide === "back" ? "Back" : "Front"} (Optional)</span>
                    <input type="text" data-q-rebuild-input="${idx}:${q.rebuildSide}" placeholder="e.g. navy hoodie, keep logo..." />
                  </label>
                  <div class="rebuild-photo-actions">
                    <button type="button" class="btn btn-primary btn-sm" data-q-rebuild-run="${idx}:${q.rebuildSide}">Generate</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-q-rebuild-cancel="${idx}">Cancel</button>
                  </div>
                  <small class="rebuild-cost-note">Uses 1 image gen (~$0.034–$0.04 Paid Gemini · ~$0.01–$0.05 OpenAI).</small>
                </div>`
              : ""
          }
        </div>
        <div class="queue-fields">
          ${
            q.qualityRejected
              ? `
            <div class="queue-rejected-banner" role="alert">
              <strong>${q.ai_source === "gemini" || (isGeminiAiActive() && !q.usedQuotaFallback) ? "Photo Rejected by AI Scan" : "Photo Rejected by Local Scan"}</strong>
              <p style="margin:0;font-size:0.84rem;">${esc(q.qualityReason || "Photo is not clear enough to scan.")}</p>
              <div class="queue-rescan-row">
                <input type="text" class="queue-rescan-hint" data-q-rescan-hint="${idx}" value="${esc(q.rescanHint || "")}" placeholder="Optional context (e.g. white boxy tee, dark navy shirt, brand, fabric)..." aria-label="Additional context for AI rescan" />
                <button type="button" class="btn btn-sm btn-primary" data-q-rescan="${idx}">↻ Rescan</button>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn-sm btn-secondary" data-q-manual="${idx}">Enter Details Manually</button>
                <button type="button" class="btn btn-sm btn-danger" data-q-remove="${idx}">Discard Photo</button>
              </div>
            </div>
          `
              : `
          ${
            showQuestion
              ? `
            <div class="queue-question-banner">
              <strong>AI Quick Question</strong>
              <p style="margin:0;font-size:0.84rem;">${esc(q.clarificationQuestion)}</p>
              <div class="quick-pills">
                ${(q.clarificationOptions || [])
                  .map(
                    (opt) =>
                      `<button type="button" class="pill" data-q-answer="${idx}:${esc(opt)}">${esc(opt)}</button>`
                  )
                  .join("")}
              </div>
              <div class="queue-rescan-row">
                <input type="text" class="queue-rescan-hint" data-q-rescan-hint="${idx}" value="${esc(q.rescanHint || "")}" placeholder="Optional extra info for AI rescan (e.g. color, brand, cut)..." aria-label="Additional context for AI rescan" />
                <button type="button" class="btn btn-sm btn-primary" data-q-rescan="${idx}">↻ Rescan</button>
              </div>
            </div>
          `
              : ""
          }
          ${
            showDupWarning
              ? `
            <div class="queue-duplicate-banner" role="alert">
              <div class="queue-dup-content">
                ${
                  dup.item.image_data
                    ? `<img class="queue-dup-existing-thumb" src="${esc(dup.item.image_data)}" alt="${esc(dup.item.name)}" />`
                    : ""
                }
                <div class="queue-dup-text">
                  <strong>${dup.type === "metadata" ? "Possible Duplicate Item" : "Duplicate Photo Detected"}</strong>
                  <p>${esc(dup.reason)} Matches existing: <strong>${esc(dup.item.name)}</strong> (${esc(dup.item.category)} · ${esc(dup.item.primary_color || "Neutral")}).</p>
                </div>
              </div>
              <div class="queue-dup-actions">
                <button type="button" class="btn btn-sm btn-danger" data-q-remove="${idx}">Remove Duplicate</button>
                <button type="button" class="btn btn-sm btn-secondary" data-q-keep-dup="${idx}">Keep &amp; Add Anyway</button>
                ${
                  !dup.item.back_image_data && !["shoes", "accessories"].includes(dup.item.category)
                    ? `<button type="button" class="btn btn-sm btn-secondary" data-q-attach-back="${idx}">Attach as Back Photo</button>`
                    : ""
                }
              </div>
            </div>
          `
              : ""
          }
          <div class="queue-top-row">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="source-pill">${q.manualBackup ? "Manual Entry" : q.usedQuotaFallback ? "Basic Scan (Quota Reached)" : q.ai_source === "gemini" ? "Gemini Vision Scan" : q.ai_source === "openai" ? "OpenAI Vision Scan" : q.ai_source === "claude" ? "Claude Vision Scan" : "Color + Smart Scan"}</span>
              ${q.back_image_data ? `<span class="source-pill">Front + Back</span>` : ""}
              ${
                dup && q.duplicateConfirmed
                  ? `<span class="source-pill is-kept-dup">Confirmed Keep</span>`
                  : ""
              }
            </div>
            <button type="button" class="btn btn-sm btn-danger" data-q-remove="${idx}">Discard</button>
          </div>
          <div class="two-col">
            <label class="field">
              <span>Name</span>
              <input type="text" data-q-field="name" value="${esc(q.name)}" />
            </label>
            <label class="field">
              <span>Brand (Optional)</span>
              <input type="text" data-q-field="brand" value="${esc(q.brand || "")}" placeholder="e.g. Nike, Uniqlo" />
            </label>
          </div>
          <div class="two-col">
            <label class="field">
              <span>Category</span>
              <select data-q-field="category">
                ${["tops", "bottoms", "outerwear", "dresses", "shoes", "accessories"]
                  .map((c) => `<option value="${c}" ${q.category === c ? "selected" : ""}>${c[0].toUpperCase() + c.slice(1)}</option>`)
                  .join("")}
              </select>
            </label>
            <div class="field">
              <span>Subcategory</span>
              <select data-q-field="subcategory">
                ${subcatOptions
                  .map(
                    (sc) =>
                      `<option value="${esc(sc)}" ${
                        (q.subcategory || "").toLowerCase() === sc.toLowerCase() ? "selected" : ""
                      }>${esc(sc)}</option>`
                  )
                  .join("")}
                <option value="__new__">+ Create New Subcategory...</option>
              </select>
              <div class="inline-input-group hidden" data-q-new-subcat-wrap="${idx}">
                <input type="text" data-q-new-subcat-input="${idx}" placeholder="New subcategory..." />
                <button type="button" class="btn btn-secondary btn-sm" data-q-add-subcat="${idx}">Add</button>
              </div>
            </div>
          </div>

          <div class="field">
            <div class="field-label-row">
              <span>Colors (Main + Optional Extra)</span>
              <button type="button" class="btn btn-secondary btn-sm" data-q-add-color="${idx}">+ Add Color</button>
            </div>
            <div class="color-chips-editor">
              ${colors
                .map(
                  (c, cIdx) => `
                  <div class="color-picker-chip ${cIdx === 0 ? "is-main" : ""}" data-q-color-chip="${idx}:${cIdx}">
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" title="Click to change color">
                      <input type="color" data-q-color-picker="${idx}:${cIdx}" value="${esc(c.hex)}" aria-label="${cIdx === 0 ? "Main color picker" : `Additional color ${cIdx + 1} picker`}" />
                      ${cIdx === 0 ? `<span class="chip-role-tag">Main</span>` : ""}
                      <span class="chip-color-label">${esc(c.name)}</span>
                    </label>
                    ${
                      colors.length > 1
                        ? `<button type="button" class="chip-remove-btn" data-q-remove-color="${idx}:${cIdx}" title="Remove color" aria-label="Remove color">✕</button>`
                        : ""
                    }
                  </div>
                `
                )
                .join("")}
            </div>
          </div>

          <div class="${categoryUsesFit(q.category) ? "three-col" : "two-col"}">
            <label class="field">
              <span>${getMaterialLabel(q.category)}</span>
              <input type="text" data-q-field="fabric" value="${esc(q.fabric || getDefaultMaterial(q.category))}" />
            </label>
            ${
              categoryUsesFit(q.category)
                ? `<label class="field">
              <span>Fit / Cut</span>
              <select data-q-field="fit">
                ${["Slim", "Regular", "Relaxed", "Oversized", "Tailored", "Boxy", "Straight", "Wide"]
                  .map((f) => `<option value="${f}" ${(q.fit || "Regular") === f ? "selected" : ""}>${f}</option>`)
                  .join("")}
              </select>
            </label>`
                : ""
            }
            <label class="field">
              <span>Formality (1–5)</span>
              <select data-q-field="formality">
                ${[1, 2, 3, 4, 5]
                  .map((n) => `<option value="${n}" ${Number(q.formality) === n ? "selected" : ""}>${n}</option>`)
                  .join("")}
              </select>
            </label>
          </div>
          <div class="two-col">
            <div class="field">
              <span>Seasons</span>
              <div class="toggle-group" data-q-seasons="${idx}">
                ${["spring", "summer", "fall", "winter"]
                  .map(
                    (s) =>
                      `<label class="toggle-pill"><input type="checkbox" value="${s}" ${(q.seasons || []).includes(s) ? "checked" : ""} /><span>${s[0].toUpperCase() + s.slice(1)}</span></label>`
                  )
                  .join("")}
              </div>
            </div>
            <div class="field">
              <span>Weather Tags</span>
              <div class="toggle-group" data-q-weather="${idx}">
                ${["breathable", "waterproof", "water-resistant", "windproof", "insulated"]
                  .map(
                    (w) =>
                      `<label class="toggle-pill"><input type="checkbox" value="${w}" ${(q.weather_tags || []).includes(w) ? "checked" : ""} /><span>${formatWeatherTagLabel(w)}</span></label>`
                  )
                  .join("")}
              </div>
            </div>
          </div>
          <label class="field">
            <span>Style Tags</span>
            <input type="text" data-q-field="style_tags" value="${esc((q.style_tags || []).join(", "))}" />
          </label>
          <div style="display:flex;justify-content:flex-end;">
            <button type="button" class="btn btn-primary" data-q-save="${idx}">Save Piece to Closet</button>
          </div>
          `
          }
        </div>
      </div>
    `;
  };

  const indexed = state.scanQueue.map((q, idx) => ({ q, idx }));
  const needsAttention = indexed.filter(
    ({ q }) =>
      q.qualityRejected ||
      (q.clarificationQuestion && !q.clarificationAnswered) ||
      (q.duplicateMatch && !q.duplicateConfirmed)
  );
  const readyItems = indexed.filter((entry) => !needsAttention.includes(entry));

  const sectionsHtml = [];
  if (needsAttention.length) {
    const active = needsAttention[0];
    const stackClass =
      needsAttention.length >= 3
        ? " has-stack has-stack-2"
        : needsAttention.length === 2
        ? " has-stack"
        : "";
    sectionsHtml.push(`
      <div class="scan-group-section">
        <div class="scan-group-head">
          <h3>Needs Your Attention <span class="nav-badge">Card 1 of ${needsAttention.length}</span></h3>
          <span class="muted" style="font-size:0.82rem;">Answer or resolve this card to move it to Ready to Save and reveal the next one.</span>
        </div>
        <div class="scan-flashcard-deck${stackClass}">
          ${renderQueueCard(active.q, active.idx)}
        </div>
      </div>
    `);
  }
  if (readyItems.length) {
    const openAttr = needsAttention.length === 0 ? " open" : "";
    sectionsHtml.push(`
      <details class="scan-ready-group"${openAttr}>
        <summary class="scan-ready-summary">
          <span>Ready to Save <span class="nav-badge">${readyItems.length}</span></span>
          <small class="muted">Tap to collapse/expand</small>
        </summary>
        <div class="stack-form">
          ${readyItems.map(({ q, idx }) => renderQueueCard(q, idx)).join("")}
        </div>
      </details>
    `);
  }
  container.innerHTML = sectionsHtml.join("");
}

function syncQueueDomFieldsToState(idx) {
  const card = document.querySelector(`.queue-card[data-q-idx="${idx}"]`);
  const item = state.scanQueue[idx];
  if (!card || !item) return item;
  card.querySelectorAll("[data-q-field]").forEach((el) => {
    const key = el.dataset.qField;
    if (key === "style_tags") {
      item[key] = el.value.split(",").map((s) => s.trim()).filter(Boolean);
    } else if (key === "formality") {
      item[key] = Number(el.value);
    } else if (key === "subcategory" && el.value === "__new__") {
      // Keep previous subcategory until custom one is submitted
    } else {
      item[key] = el.value;
    }
  });
  const seasonCbs = card.querySelectorAll(`[data-q-seasons="${idx}"] input:checked`);
  if (seasonCbs.length) {
    item.seasons = Array.from(seasonCbs).map((c) => c.value);
  }
  const wxCbs = card.querySelectorAll(`[data-q-weather="${idx}"] input`);
  if (wxCbs.length) {
    item.weather_tags = Array.from(wxCbs).filter((c) => c.checked).map((c) => c.value);
  }
  return item;
}

async function buildWardrobeItemFromQueueEntry(idx, { skipSubcatPersist = false } = {}) {
  const edited = syncQueueDomFieldsToState(idx);
  const newSubInput = document.querySelector(`[data-q-new-subcat-input="${idx}"]`);
  if (newSubInput && newSubInput.value.trim()) {
    const created = await registerCustomSubcategory(edited.category, newSubInput.value, {
      skipPersist: skipSubcatPersist,
    });
    if (created) edited.subcategory = created;
  }

  const colors = normalizeItemColors(edited);
  const now = new Date().toISOString();
  return {
    id: uid(),
    name: edited.name,
    brand: (edited.brand || "").trim(),
    category: edited.category,
    subcategory: edited.subcategory || getSubcategoriesForCategory(edited.category)[0],
    colors,
    primary_color: colors[0].name,
    primary_hex: colors[0].hex,
    pattern: edited.pattern || (colors.length > 1 ? "Multi-Tone" : "Solid"),
    fabric: edited.fabric || getDefaultMaterial(edited.category),
    fit: categoryUsesFit(edited.category) ? (edited.fit || "Regular") : "",
    formality: Number(edited.formality) || 2,
    seasons: edited.seasons || ["spring", "fall"],
    temp_min_f: Number(edited.temp_min_f) || 50,
    temp_max_f: Number(edited.temp_max_f) || 80,
    weather_tags: edited.weather_tags || [],
    style_tags: edited.style_tags || [],
    notes: edited.notes || "",
    image_data: edited.image_data,
    back_image_data: edited.back_image_data || "",
    original_image_data: edited.original_image_data || "",
    original_back_image_data: edited.original_back_image_data || "",
    original_hash: edited.original_hash || "",
    studio_generated_front: Boolean(edited.studio_generated_front),
    studio_generated_back: Boolean(edited.studio_generated_back),
    photo_mode_front: edited.photo_mode_front || (edited.studio_generated_front ? "ai-studio" : "original"),
    photo_mode_back: edited.photo_mode_back || (edited.studio_generated_back ? "ai-studio" : "original"),
    front_photo_quality: edited.front_photo_quality
      ? syncPhotoQualityFlags(edited.front_photo_quality, {
          category: edited.category,
          hasBack: Boolean(edited.back_image_data),
        })
      : null,
    ai_source: edited.ai_source || "local-smart-scan",
    ai_confidence: edited.ai_confidence || 0.8,
    manually_edited: true,
    schema_version: CURRENT_SCHEMA_VERSION,
    metadata_version: CURRENT_METADATA_VERSION,
    wear_count: 0,
    created_at: now,
    updated_at: now,
  };
}

async function saveQueueItem(idx) {
  if (state.isSavingQueue) return false;
  const limit = getWardrobeItemLimit();
  if (limit !== null && state.wardrobe.length >= limit) {
    toast(
      `Wardrobe limit reached (${limit}/${limit} items). Delete an existing piece before adding more.`,
      true
    );
    return false;
  }
  const currentQ = state.scanQueue[idx];
  if (!currentQ) return false;
  if (currentQ.qualityRejected) {
    toast(`"${currentQ.name}" was rejected by AI. Click 'Enter Details Manually' to fill it in or Discard it.`, true);
    return false;
  }

  state.isSavingQueue = true;
  syncQueueHeaderButtons();
  $$("[data-q-save]").forEach((btn) => { btn.disabled = true; });
  showBlockingSaveOverlay({
    title: "Saving to your wardrobe now…",
    status: `Preparing "${currentQ.name || "piece"}"…`,
    note: state.storageMode === "gdrive"
      ? "Syncing to Google Drive — please don't click anything until saving finishes."
      : "Saving to browser storage — please wait.",
    progress: 10,
  });

  try {
    const newItem = await buildWardrobeItemFromQueueEntry(idx);
    updateBlockingSaveOverlay({
      status: state.storageMode === "gdrive"
        ? `Uploading "${newItem.name}" to Google Drive…`
        : `Saving "${newItem.name}" to browser storage…`,
      progress: 20,
    });
    await persistItem(newItem, {
      onUploadProgress: createDriveProgressReporter(20, 76, `Uploading "${newItem.name}"`),
    });
    state.scanQueue.splice(idx, 1);
    updateBlockingSaveOverlay({ status: `Saved "${newItem.name}"!`, progress: 100, confirming: false });
    renderScanQueue();
    renderWardrobe();
    renderStats();
    updateStorageIndicators();
    toast(`Saved "${newItem.name}".`);
    return true;
  } catch (err) {
    toast(err?.message || "Could not save piece to wardrobe.", true);
    return false;
  } finally {
    state.isSavingQueue = false;
    hideBlockingSaveOverlay();
    syncQueueHeaderButtons();
    $$("[data-q-save]").forEach((btn) => { btn.disabled = false; });
  }
}

async function saveAllQueueItems() {
  if (state.isSavingQueue || !state.scanQueue.length) return;
  const unresolvedDups = state.scanQueue.filter((q) => q.duplicateMatch && !q.duplicateConfirmed);
  if (
    unresolvedDups.length > 0 &&
    !confirm(
      `${unresolvedDups.length} scanned photo(s) look like duplicates of existing wardrobe items. Keep and add them anyway? (Click Cancel to review or remove them first.)`
    )
  ) {
    return;
  }

  const allEligibleIndices = [];
  for (let i = 0; i < state.scanQueue.length; i += 1) {
    if (!state.scanQueue[i]?.qualityRejected) {
      allEligibleIndices.push(i);
    }
  }
  if (!allEligibleIndices.length) {
    toast("No ready pieces to add. Resolve or discard rejected items first.", true);
    return;
  }

  const limit = getWardrobeItemLimit();
  const remainingSlots = limit !== null ? Math.max(0, limit - state.wardrobe.length) : allEligibleIndices.length;
  if (remainingSlots <= 0) {
    toast(
      `Wardrobe limit reached (${limit}/${limit} items). Delete an existing piece before adding more.`,
      true
    );
    return;
  }
  const targetIndices = allEligibleIndices.slice(0, remainingSlots);
  const skippedForLimit = allEligibleIndices.length - targetIndices.length;
  const rejectedCount = state.scanQueue.length - allEligibleIndices.length;

  state.isSavingQueue = true;
  syncQueueHeaderButtons();
  $$("[data-q-save]").forEach((btn) => { btn.disabled = true; });
  const isDriveMode = state.storageMode === "gdrive" && Boolean(state.gdrive);
  const prepCapPct = isDriveMode ? 15 : 25;
  showBlockingSaveOverlay({
    title: "Saving to your wardrobe now…",
    status: `Preparing 1 of ${targetIndices.length}…`,
    note: isDriveMode
      ? "Uploading all pieces in one Google Drive sync — please don't close this tab or click anything."
      : "Saving all pieces to browser storage — please wait.",
    progress: 2,
  });

  try {
    const newItems = [];
    for (let k = 0; k < targetIndices.length; k += 1) {
      const qIdx = targetIndices[k];
      const previewName = state.scanQueue[qIdx]?.name || `piece ${k + 1}`;
      const prepPct = Math.round(((k + 1) / targetIndices.length) * prepCapPct);
      updateBlockingSaveOverlay({
        status: `Preparing ${k + 1} of ${targetIndices.length}: ${previewName}…`,
        progress: prepPct,
        confirming: false,
      });
      const built = await buildWardrobeItemFromQueueEntry(qIdx, { skipSubcatPersist: true });
      newItems.push(built);
      if ((k + 1) % 3 === 0 || k === targetIndices.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    const pieceWord = newItems.length === 1 ? "piece" : "pieces";
    updateBlockingSaveOverlay({
      status: isDriveMode
        ? `Uploading ${newItems.length} ${pieceWord} to Google Drive…`
        : `Saving 1 of ${newItems.length} ${pieceWord}…`,
      progress: prepCapPct,
      confirming: false,
    });

    await persistItemsBatch(newItems, {
      onUploadProgress: createDriveProgressReporter(
        prepCapPct,
        81,
        `Uploading ${newItems.length} ${pieceWord} to Google Drive`
      ),
      onLocalProgress: (done, total, savedItem) => {
        const localPct = Math.round(prepCapPct + (done / total) * (98 - prepCapPct));
        updateBlockingSaveOverlay({
          status: `Saving ${done} of ${total}: ${savedItem?.name || "piece"}…`,
          progress: localPct,
          confirming: false,
        });
      },
    });

    updateBlockingSaveOverlay({
      status: `Saved ${newItems.length} ${pieceWord}!`,
      progress: 100,
      confirming: false,
    });

    const savedSet = new Set(targetIndices);
    state.scanQueue = state.scanQueue.filter((_, idx) => !savedSet.has(idx));
    renderScanQueue();
    renderWardrobe();
    renderStats();
    updateStorageIndicators();

    const extras = [];
    if (rejectedCount > 0) extras.push(`${rejectedCount} rejected left in queue`);
    if (skippedForLimit > 0) extras.push(`${skippedForLimit} skipped due to wardrobe limit (${limit})`);
    toast(
      extras.length
        ? `Added ${newItems.length} ${pieceWord} (${extras.join(", ")}).`
        : `Added ${newItems.length} ${pieceWord} to your wardrobe.`
    );
    if (state.scanQueue.length === 0) {
      switchView("wardrobe");
    }
  } catch (err) {
    toast(err?.message || "Could not save items to wardrobe. Please try again.", true);
  } finally {
    state.isSavingQueue = false;
    hideBlockingSaveOverlay();
    syncQueueHeaderButtons();
    $$("[data-q-save]").forEach((btn) => { btn.disabled = false; });
  }
}

/* ---------- STYLIST & WEATHER ---------- */

async function loadTrends() {
  const data = await api("/api/trends");
  state.trends = data.trends || [];
  const sel = $("#trend-select");
  const optionsHtml = state.trends
    .map((t) => `<option value="${esc(t.key)}">${esc(t.label)}</option>`)
    .join("");
  sel.innerHTML = optionsHtml;
  const sugSel = $("#suggester-trend");
  if (sugSel) sugSel.innerHTML = optionsHtml;
  updateTrendDesc();
}

function updateTrendDesc() {
  const key = $("#trend-select").value;
  const found = state.trends.find((t) => t.key === key);
  $("#trend-desc").textContent = found ? found.description : "";
}

function populateAnchorSelect() {
  const sel = $("#anchor-select");
  const current = sel.value;
  sel.innerHTML =
    `<option value="">Any piece in wardrobe</option>` +
    state.wardrobe
      .map((i) => `<option value="${esc(i.id)}">${esc(i.name)} (${esc(i.primary_color)})</option>`)
      .join("");
  if (current) sel.value = current;
}

function getEffectiveTimeOfDay() {
  const specific = ($("#stylist-specific-time")?.value || "").trim();
  return specific || state.timeOfDay || "all_day";
}

function getEffectiveStylistWeather() {
  const tod = getEffectiveTimeOfDay();
  const wx = state.stylistWeather;
  let tempF = inputTempToF($("#wx-temp").value);
  let condition = state.weatherCondition || "sunny";

  if (wx && Array.isArray(wx.slots) && wx.slots.length) {
    const byLabel = Object.fromEntries(wx.slots.map((s) => [String(s.label || "").toLowerCase(), s]));
    if (tod === "morning" && byLabel.morning) {
      tempF = byLabel.morning.temp_f;
      condition = byLabel.morning.condition;
    } else if (tod === "afternoon" && byLabel.afternoon) {
      tempF = byLabel.afternoon.temp_f;
      condition = byLabel.afternoon.condition;
    } else if ((tod === "night" || tod === "evening") && byLabel.evening) {
      tempF = byLabel.evening.temp_f;
      condition = byLabel.evening.condition;
    } else if (tod === "day") {
      const daySlots = [byLabel.morning, byLabel.afternoon].filter(Boolean);
      if (daySlots.length) {
        tempF = Math.round(daySlots.reduce((sum, s) => sum + Number(s.temp_f || 65), 0) / daySlots.length);
        const rainSlot = daySlots.find((s) => s.condition === "rainy" || s.condition === "snowy");
        condition = rainSlot ? rainSlot.condition : (byLabel.afternoon?.condition || condition);
      }
    }
  }
  return { tempF, condition, timeOfDay: tod };
}

async function generateOutfits() {
  if (!state.activeInspiration) {
    $("#stylist-inspiration-banner")?.classList.add("hidden");
  }
  const btn = $("#generate-outfits-btn");
  btn.disabled = true;
  btn.textContent = "Styling...";
  try {
    const { tempF, condition, timeOfDay } = getEffectiveStylistWeather();
    const lightWardrobe = state.wardrobe.map(({ image_data, ...meta }) => meta);
    const data = await api("/api/recommend", {
      method: "POST",
      body: JSON.stringify({
        wardrobe: lightWardrobe,
        occasion: $("#occ-input").value.trim(),
        temp_f: tempF,
        condition,
        time_of_day: timeOfDay,
        trend: $("#trend-select").value || "balanced",
        anchor_item_id: $("#anchor-select").value || null,
        limit: 3,
        ...getAiPayload(),
        ...getAboutMeAiFields({ includePhoto: true }),
      }),
    });

    const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
    state.recommendations = (data.outfits || []).map((o) => ({
      ...o,
      items: o.items.map((it) => byId.get(it.id) || it),
      swap_options: Object.fromEntries(
        Object.entries(o.swap_options || {}).map(([cat, alts]) => [
          cat,
          alts.map((a) => byId.get(a.id) || a),
        ])
      ),
    }));
    renderStylistResults();
    if (data.ai_warning) {
      toast(`AI Stylist fallback: ${data.ai_warning} Used built-in styling notes.`, true);
    }
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Style My Outfits";
  }
}

async function generateSurpriseOutfit() {
  if (!state.wardrobe.length) {
    toast("Add a few pieces to your wardrobe first!", true);
    return;
  }
  const btn = $("#surprise-me-btn");
  state.activeInspiration = null;
  btn.disabled = true;
  btn.textContent = "Surprising...";
  try {
    const trendPool = state.trends.length
      ? state.trends
      : [
          { key: "balanced", label: "Current Mix (2026 Editorial)" },
          { key: "quiet-luxury", label: "Quiet Luxury & Tailoring" },
          { key: "90s-relaxed", label: "90s Relaxed Heritage" },
          { key: "espresso-burgundy", label: "Espresso, Burgundy & Cream" },
          { key: "utility-earth", label: "Utility & Gorpcore Edge" },
          { key: "smart-athleisure", label: "Smart Athleisure" },
          { key: "preppy-layered", label: "Preppy Layered" },
        ];
    const randTrend = trendPool[Math.floor(Math.random() * trendPool.length)];
    const occasions = [
      "Casual Coffee / Weekend",
      "Dinner / Date Night",
      "Gallery Visit / Creative Day",
      "City Walk & Errands",
      "Smart Casual Workday",
      "Weekend Brunch",
    ];
    const randOcc = occasions[Math.floor(Math.random() * occasions.length)];
    const temps = [54, 62, 68, 75];
    const randTempF = temps[Math.floor(Math.random() * temps.length)];
    const conds = ["sunny", "cloudy", "windy"];
    const randCond = conds[Math.floor(Math.random() * conds.length)];

    const shuffledWardrobe = state.wardrobe.map(({ image_data, ...meta }) => meta);
    for (let i = shuffledWardrobe.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffledWardrobe[i], shuffledWardrobe[j]] = [shuffledWardrobe[j], shuffledWardrobe[i]];
    }

    const anchorPool = shuffledWardrobe.filter((it) =>
      ["tops", "outerwear", "dresses", "bottoms"].includes(it.category)
    );
    const randAnchor = anchorPool.length
      ? anchorPool[Math.floor(Math.random() * anchorPool.length)].id
      : null;

    const data = await api("/api/recommend", {
      method: "POST",
      body: JSON.stringify({
        wardrobe: shuffledWardrobe,
        occasion: randOcc,
        temp_f: randTempF,
        condition: randCond,
        trend: randTrend.key,
        anchor_item_id: randAnchor,
        limit: 3,
        ...getAiPayload(),
        ...getAboutMeAiFields({ includePhoto: true }),
      }),
    });

    const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
    const mapped = (data.outfits || []).map((o) => ({
      ...o,
      items: o.items.map((it) => byId.get(it.id) || it),
      swap_options: Object.fromEntries(
        Object.entries(o.swap_options || {}).map(([cat, alts]) => [
          cat,
          alts.map((a) => byId.get(a.id) || a),
        ])
      ),
    }));

    if (mapped.length > 1) {
      const pickIdx = Math.floor(Math.random() * mapped.length);
      const picked = mapped[pickIdx];
      state.recommendations = [picked, ...mapped.filter((_, i) => i !== pickIdx)];
    } else {
      state.recommendations = mapped;
    }

    const banner = $("#stylist-inspiration-banner");
    const bannerText = $("#stylist-inspiration-text");
    if (banner && bannerText) {
      bannerText.innerHTML = `<strong>Surprise Me:</strong> Randomly styled in <em>${esc(randTrend.label)}</em> for <em>${esc(randOcc)}</em> (inputs above ignored).`;
      banner.classList.remove("hidden");
    }

    renderStylistResults();
    if (data.ai_warning) {
      toast(`Gemini Stylist fallback: ${data.ai_warning} Used built-in styling notes.`, true);
    }
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Surprise Me";
  }
}

function renderStylistResults() {
  const root = $("#stylist-results");
  const outfits = state.recommendations;

  if (!outfits.length) {
    root.innerHTML = `
      <div class="empty-state">
        <h3>Add a few pieces to start styling</h3>
        <p>Upload at least a top and bottom (or dress) plus shoes, or load starter pieces in Settings.</p>
      </div>
    `;
    return;
  }

  root.innerHTML = outfits
    .map((outfit, oIdx) => {
      const itemsList = Array.isArray(outfit.items) ? outfit.items : [];
      const firstSwapPiece = itemsList.find((p) => ((outfit.swap_options && outfit.swap_options[p.category]) || []).length > 0);
      const firstSwapCat = firstSwapPiece ? firstSwapPiece.category : "";
      const pieceNames = itemsList.map((p) => String(p.name || "").trim()).filter(Boolean);
      const cardTitle = pieceNames.length ? pieceNames.slice(0, 2).join(" & ") : `Look #${oIdx + 1}`;
      const paletteDots = (outfit.color_palette || [])
        .map((c) => `<span class="palette-dot" title="${esc(c.name)}" style="background:${esc(c.hex)}"></span>`)
        .join("");
      const tilesHtml = itemsList
        .slice(0, 4)
        .map((piece) => {
          const alts = (outfit.swap_options && outfit.swap_options[piece.category]) || [];
          return `
            <div class="outfit-collage-tile">
              <img src="${esc(piece.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(piece.name)}" />
              ${
                alts.length
                  ? `<button type="button" class="outfit-tile-swap-btn" data-swap-outfit="${oIdx}" data-swap-cat="${esc(piece.category)}" title="Swap ${esc(piece.name)}" aria-label="Swap ${esc(piece.subcategory || piece.category)} (${alts.length} options)">↻</button>`
                  : ""
              }
            </div>
          `;
        })
        .join("");
      const showingTryOn = Boolean(outfit.tryOnImageUrl && outfit.showTryOn);
      const viewToggleHtml = outfit.tryOnImageUrl
        ? `<div class="outfit-view-toggle" role="group" aria-label="Outfit preview mode">
            <button type="button" class="outfit-view-toggle-btn${!showingTryOn ? " active" : ""}" data-outfit-view="flat" data-outfit-idx="${oIdx}" aria-pressed="${!showingTryOn}">Flat Lay</button>
            <button type="button" class="outfit-view-toggle-btn${showingTryOn ? " active" : ""}" data-outfit-view="tryon" data-outfit-idx="${oIdx}" aria-pressed="${showingTryOn}">On Me · Paid AI</button>
          </div>`
        : "";
      return `
      <article class="outfit-card" data-outfit-idx="${oIdx}">
        <div class="outfit-collage-plate">
          ${oIdx === 0 ? `<span class="outfit-best-badge">BEST MATCH</span>` : ""}
          ${
            showingTryOn
              ? `<img class="outfit-tryon-preview" src="${esc(outfit.tryOnImageUrl)}" alt="Virtual try-on of ${esc(cardTitle)}" />`
              : tilesHtml
          }
          ${viewToggleHtml}
        </div>
        <div class="outfit-card-body">
          <div class="outfit-meta-line">
            <span class="outfit-meta-text">${esc(outfit.harmony_type)} · ${Math.round(outfit.score)}/100</span>
            ${paletteDots ? `<span class="palette-dots">${paletteDots}</span>` : ""}
          </div>
          <h3 class="outfit-card-title">${esc(cardTitle)}</h3>
          <div class="why-box">
            <p class="outfit-stylist-note">${esc(outfit.stylist_note)}</p>
            ${
              (outfit.tips_applied || []).length
                ? `<details class="tips-details"><summary>Why it works (${outfit.tips_applied.length})</summary><ul class="tips-list">${outfit.tips_applied.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></details>`
                : ""
            }
          </div>
          <hr class="outfit-card-divider" />
          <div class="outfit-inline-actions">
            ${
              firstSwapCat
                ? `<button type="button" class="outfit-inline-btn" data-swap-outfit="${oIdx}" data-swap-cat="${esc(firstSwapCat)}">Swap Piece</button>`
                : ""
            }
            <button type="button" class="outfit-inline-btn is-primary" data-open-save-outfit="${oIdx}">Save Look</button>
            <button type="button" class="outfit-inline-btn" data-log-stylist-outfit="${oIdx}" title="Log this outfit to today's calendar">Log to Calendar</button>
            ${
              !state.access?.is_guest
                ? `<button type="button" class="outfit-inline-btn outfit-tryon-btn" data-tryon-outfit="${oIdx}" title="Paid feature: generate an AI image of you wearing this outfit (~$0.04)"${outfit.tryOnLoading ? " disabled" : ""}>${outfit.tryOnLoading ? "Generating..." : outfit.tryOnImageUrl ? "↻ Regenerate Try-On" : "Try On · Paid AI"}</button>`
                : ""
            }
          </div>
        </div>
      </article>
    `;
    })
    .join("");
}

function openSwapModal(outfitIdx, category) {
  const outfit = state.recommendations[outfitIdx];
  if (!outfit) return;
  const alts = (outfit.swap_options && outfit.swap_options[category]) || [];
  state.pendingSwap = { outfitIdx, category };
  $("#swap-modal-title").textContent = `Swap ${capFirst(category)}`;
  $("#swap-options-list").innerHTML = alts
    .map((a) => {
      const cNames = normalizeItemColors(a).map((c) => c.name).join(" + ");
      return `
      <button type="button" class="swap-option" data-pick-swap-id="${esc(a.id)}">
        <img src="${esc(a.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(a.name)}" />
        <div>
          <strong>${esc(a.name)}</strong>
          <div class="garment-meta">${esc(a.subcategory || category)} · ${esc(cNames)}</div>
        </div>
      </button>
    `;
    })
    .join("");
  $("#swap-modal").classList.remove("hidden");
}

function applySwap(newItemId) {
  const { outfitIdx, category } = state.pendingSwap || {};
  const outfit = state.recommendations[outfitIdx];
  const fullNewItem = state.wardrobe.find((i) => i.id === newItemId);
  if (!outfit || !fullNewItem) return;

  const oldItem = outfit.items.find((i) => i.category === category);
  outfit.items = outfit.items.map((i) => (i.category === category ? fullNewItem : i));
  outfit.item_ids = outfit.items.map((i) => i.id);
  outfit.tryOnImageUrl = "";
  outfit.showTryOn = false;

  if (oldItem && outfit.swap_options && outfit.swap_options[category]) {
    outfit.swap_options[category] = [
      oldItem,
      ...outfit.swap_options[category].filter((x) => x.id !== newItemId),
    ];
  }

  closeModal("swap-modal");
  renderStylistResults();
  toast(`Swapped in ${fullNewItem.name}.`);
}

/* ---------- EXPLORE STYLES ---------- */

const EXPLORE_CURATED_EXAMPLES = [
  {
    id: "exp-quiet-luxury",
    title: "Tonal Cashmere & Wool Tailoring",
    imageUrl: "/explore/quiet-luxury.jpg",
    category: "minimal",
    trendKey: "quiet-luxury",
    trendLabel: "Quiet Luxury & Tailoring",
    occasion: "Work / Office Presentation",
    weatherLabel: "Mild / Cool (58°F)",
    pieces: [
      { slot: "Outer", type: "coat", name: "Camel Wool Overcoat", colorName: "Camel", hex: "#C19A6B" },
      { slot: "Top", type: "top", name: "Ivory Fine-Knit Crewneck", colorName: "Ivory", hex: "#F5F0E6" },
      { slot: "Bottom", type: "bottom", name: "Espresso Pleated Trousers", colorName: "Espresso", hex: "#3D2B1F" },
      { slot: "Shoes", type: "shoes", name: "Dark Brown Leather Loafers", colorName: "Chocolate", hex: "#5C3A21" },
    ],
    palette: [
      { name: "Espresso", hex: "#3D2B1F", pct: 60 },
      { name: "Ivory", hex: "#F5F0E6", pct: 30 },
      { name: "Camel", hex: "#C19A6B", pct: 10 },
    ],
    explanation: {
      aesthetic: "Understated luxury built on rich fabrics, clean lines, and zero loud logos.",
      proportion: "Structured wool overcoat frames a fluid pleated trouser for an elongated vertical silhouette.",
      colorTheory: "Warm analogous neutrals (Espresso, Ivory, Camel) create high-contrast depth without harsh black.",
    },
  },
  {
    id: "exp-espresso-burgundy",
    title: "Espresso, Oxblood & Butter Cream",
    imageUrl: "/explore/espresso-burgundy.jpg",
    category: "editorial",
    trendKey: "espresso-burgundy",
    trendLabel: "Espresso, Burgundy & Cream",
    occasion: "Dinner / Date Night",
    weatherLabel: "Crisp Evening (55°F)",
    pieces: [
      { slot: "Outer", type: "coat", name: "Oxblood Leather Jacket", colorName: "Oxblood", hex: "#4A1525" },
      { slot: "Top", type: "top", name: "Butter Cream Silk Knit", colorName: "Butter Cream", hex: "#F3E5AB" },
      { slot: "Bottom", type: "bottom", name: "Espresso Straight Trousers", colorName: "Espresso", hex: "#3D2B1F" },
      { slot: "Shoes", type: "shoes", name: "Burgundy Chelsea Boots", colorName: "Burgundy", hex: "#6B1D2F" },
    ],
    palette: [
      { name: "Espresso", hex: "#3D2B1F", pct: 60 },
      { name: "Butter Cream", hex: "#F3E5AB", pct: 30 },
      { name: "Burgundy", hex: "#6B1D2F", pct: 10 },
    ],
    explanation: {
      aesthetic: "2026's signature evening palette—replacing stark black with deep wine and roasted coffee tones.",
      proportion: "Cropped jacket hits at the waist to balance high-rise straight trousers.",
      colorTheory: "Sandwich Method: Burgundy/Oxblood repeats at the jacket and boots, framing warm Butter Cream at the center.",
    },
  },
  {
    id: "exp-90s-heritage",
    title: "90s Boxy Tee & Vintage Denim",
    imageUrl: "/explore/90s-heritage.jpg",
    category: "casual",
    trendKey: "90s-relaxed",
    trendLabel: "90s Relaxed Heritage",
    occasion: "Casual Coffee / Weekend",
    weatherLabel: "Sunny & Mild (66°F)",
    pieces: [
      { slot: "Outer", type: "coat", name: "Vintage Charcoal Blazer", colorName: "Charcoal", hex: "#3F3F46" },
      { slot: "Top", type: "top", name: "Crisp White Boxy Tee", colorName: "Crisp White", hex: "#FAFAFA" },
      { slot: "Bottom", type: "bottom", name: "Straight Indigo Denim", colorName: "Denim Blue", hex: "#4A6FA5" },
      { slot: "Shoes", type: "shoes", name: "Low-Top Retro Sneakers", colorName: "White / Gum", hex: "#EAE6DF" },
    ],
    palette: [
      { name: "Denim Blue", hex: "#4A6FA5", pct: 60 },
      { name: "Crisp White", hex: "#FAFAFA", pct: 30 },
      { name: "Charcoal", hex: "#3F3F46", pct: 10 },
    ],
    explanation: {
      aesthetic: "Effortless off-duty 90s minimalism that feels intentional rather than sloppy.",
      proportion: "Relaxed boxy tee and straight-leg jeans grounded by a slightly oversized tailored blazer.",
      colorTheory: "Cool-toned denim blue and charcoal anchored by bright white at the top and shoes.",
    },
  },
  {
    id: "exp-utility-earth",
    title: "Olive Field Jacket & Earth Layers",
    imageUrl: "/explore/utility-earth.jpg",
    category: "utility",
    trendKey: "utility-earth",
    trendLabel: "Utility & Gorpcore Edge",
    occasion: "Travel / Errands",
    weatherLabel: "Windy / Light Rain (54°F)",
    pieces: [
      { slot: "Outer", type: "coat", name: "Olive Technical Shell", colorName: "Olive", hex: "#556B2F" },
      { slot: "Top", type: "top", name: "Oatmeal Waffle Knit", colorName: "Oatmeal", hex: "#C8B8A6" },
      { slot: "Bottom", type: "bottom", name: "Charcoal Utility Cargo", colorName: "Charcoal", hex: "#3F3F46" },
      { slot: "Shoes", type: "shoes", name: "Trail / Lug-Sole Boots", colorName: "Obsidian Black", hex: "#18181B" },
    ],
    palette: [
      { name: "Olive", hex: "#556B2F", pct: 60 },
      { name: "Charcoal", hex: "#3F3F46", pct: 30 },
      { name: "Oatmeal", hex: "#C8B8A6", pct: 10 },
    ],
    explanation: {
      aesthetic: "Functional outdoor-inspired layering refined with matte textures and muted earth tones.",
      proportion: "Roomy utility shell over a textured mid-layer balances tapered cargo trousers.",
      colorTheory: "Earthy Olive and Oatmeal soften dark Charcoal and Black for an organic, weather-ready palette.",
    },
  },
  {
    id: "exp-preppy-layered",
    title: "Modern Ivy Oxford & Knit",
    imageUrl: "/explore/preppy-layered.jpg",
    category: "casual",
    trendKey: "preppy-layered",
    trendLabel: "Preppy Layered",
    occasion: "Brunch / Gallery Visit",
    weatherLabel: "Breezy (62°F)",
    pieces: [
      { slot: "Outer", type: "coat", name: "Navy Tailored Trench", colorName: "Classic Navy", hex: "#1E3A5F" },
      { slot: "Top", type: "top", name: "Powder Blue Oxford Shirt", colorName: "Powder Blue", hex: "#93C5FD" },
      { slot: "Bottom", type: "bottom", name: "Sand Pleated Chinos", colorName: "Sand", hex: "#D6C5B3" },
      { slot: "Shoes", type: "shoes", name: "Cognac Penny Loafers", colorName: "Cognac", hex: "#9A5B32" },
    ],
    palette: [
      { name: "Classic Navy", hex: "#1E3A5F", pct: 60 },
      { name: "Sand", hex: "#D6C5B3", pct: 30 },
      { name: "Cognac", hex: "#9A5B32", pct: 10 },
    ],
    explanation: {
      aesthetic: "Contemporary Ivy League styling—crisp shirting paired with relaxed chinos and heritage leather.",
      proportion: "Longline trench adds movement over structured shirting and clean-hemmed trousers.",
      colorTheory: "Complementary warm/cool balance: cool Navy & Powder Blue against warm Sand & Cognac.",
    },
  },
  {
    id: "exp-smart-athleisure",
    title: "Structured Coat & Sleek Knitwear",
    imageUrl: "/explore/smart-athleisure.jpg",
    category: "utility",
    trendKey: "smart-athleisure",
    trendLabel: "Smart Athleisure",
    occasion: "Travel / Flight & City Walk",
    weatherLabel: "Cool & Clear (60°F)",
    pieces: [
      { slot: "Outer", type: "coat", name: "Slate Wool Topcoat", colorName: "Slate Blue", hex: "#64748B" },
      { slot: "Top", type: "top", name: "Heather Grey Hoodie", colorName: "Heather Grey", hex: "#9CA3AF" },
      { slot: "Bottom", type: "bottom", name: "Obsidian Tailored Joggers", colorName: "Obsidian Black", hex: "#18181B" },
      { slot: "Shoes", type: "shoes", name: "Minimal White Sneakers", colorName: "Crisp White", hex: "#FAFAFA" },
    ],
    palette: [
      { name: "Obsidian Black", hex: "#18181B", pct: 60 },
      { name: "Heather Grey", hex: "#9CA3AF", pct: 30 },
      { name: "Slate Blue", hex: "#64748B", pct: 10 },
    ],
    explanation: {
      aesthetic: "High-low sport chic: elevating cozy knitwear by topping it with sharp tailoring.",
      proportion: "Long tailored coat streamlines relaxed fleece and tapered joggers.",
      colorTheory: "Monochromatic cool grayscale accented by muted Slate Blue and crisp white sneakers.",
    },
  },
  {
    id: "exp-editorial-balanced",
    title: "2026 Editorial Olive & Ivory Mix",
    imageUrl: "/explore/editorial-balanced.jpg",
    category: "editorial",
    trendKey: "balanced",
    trendLabel: "Current Mix (2026 Editorial)",
    occasion: "Creative Studio / Dinner",
    weatherLabel: "Mild (64°F)",
    pieces: [
      { slot: "Outer", type: "coat", name: "Taupe Relaxed Blazer", colorName: "Taupe", hex: "#8B7D70" },
      { slot: "Top", type: "top", name: "Ivory Ribbed Tank", colorName: "Ivory", hex: "#F5F0E6" },
      { slot: "Bottom", type: "bottom", name: "Forest Wide-Leg Trousers", colorName: "Forest Green", hex: "#1B4332" },
      { slot: "Accessory", type: "bag", name: "Cognac Crossbody Bag", colorName: "Cognac", hex: "#9A5B32" },
    ],
    palette: [
      { name: "Forest Green", hex: "#1B4332", pct: 60 },
      { name: "Ivory", hex: "#F5F0E6", pct: 30 },
      { name: "Cognac", hex: "#9A5B32", pct: 10 },
    ],
    explanation: {
      aesthetic: "Modern editorial balance combining a fitted base layer with fluid wide-leg tailoring.",
      proportion: "Fitted ribbed top tucks cleanly into high-waisted wide trousers to define the waist.",
      colorTheory: "Deep Forest Green acts as a rich neutral anchor while Ivory brightens the face and Cognac warms the look.",
    },
  },
  {
    id: "exp-monochrome-minimal",
    title: "Architectural Charcoal Monochrome",
    imageUrl: "/explore/monochrome-minimal.jpg",
    category: "minimal",
    trendKey: "quiet-luxury",
    trendLabel: "Quiet Luxury & Tailoring",
    occasion: "Evening Cocktail / Gallery",
    weatherLabel: "Cool Evening (56°F)",
    pieces: [
      { slot: "Outer", type: "coat", name: "Obsidian Minimal Coat", colorName: "Obsidian Black", hex: "#18181B" },
      { slot: "Top", type: "top", name: "Charcoal Merino Turtleneck", colorName: "Charcoal", hex: "#3F3F46" },
      { slot: "Bottom", type: "bottom", name: "Slate Tailored Trousers", colorName: "Slate", hex: "#52525B" },
      { slot: "Shoes", type: "shoes", name: "Black Leather Derby", colorName: "Obsidian Black", hex: "#18181B" },
    ],
    palette: [
      { name: "Obsidian Black", hex: "#18181B", pct: 60 },
      { name: "Charcoal", hex: "#3F3F46", pct: 30 },
      { name: "Slate", hex: "#52525B", pct: 10 },
    ],
    explanation: {
      aesthetic: "Sleek architectural minimalism where tonal shifts and fabric texture replace color contrast.",
      proportion: "Slim knit turtleneck beneath an enveloping coat creates sharp, clean column lines.",
      colorTheory: "Tonal grayscale gradation prevents flat all-black outfits by separating matte wool, fine knit, and polished leather.",
    },
  },
  {
    id: "exp-coastal-linen",
    title: "Mediterranean Linen & Sand",
    imageUrl: "/explore/coastal-linen.jpg",
    category: "minimal",
    trendKey: "quiet-luxury",
    trendLabel: "Quiet Luxury & Tailoring",
    occasion: "Warm Brunch / Resort Walk",
    weatherLabel: "Sunny & Warm (76°F)",
    pieces: [
      { slot: "Outer", type: "coat", name: "Sand Linen Overshirt", colorName: "Sand", hex: "#D6C5B3" },
      { slot: "Top", type: "top", name: "Ivory Cotton Tee", colorName: "Ivory", hex: "#F5F0E6" },
      { slot: "Bottom", type: "bottom", name: "Ecru Wide-Leg Linen", colorName: "Cream", hex: "#EFECE6" },
      { slot: "Shoes", type: "shoes", name: "Cognac Leather Sandals", colorName: "Cognac", hex: "#9A5B32" },
    ],
    palette: [
      { name: "Ecru / Ivory", hex: "#F5F0E6", pct: 60 },
      { name: "Sand", hex: "#D6C5B3", pct: 30 },
      { name: "Cognac", hex: "#9A5B32", pct: 10 },
    ],
    explanation: {
      aesthetic: "Breezy coastal tailoring using breathable natural linen and relaxed, sunlit silhouettes.",
      proportion: "Open overshirt over a tucked tee elongates wide-leg linen trousers without feeling heavy.",
      colorTheory: "Warm tonal creams and sand keep the look cool and bright, anchored by rich Cognac leather.",
    },
  },
  {
    id: "exp-street-varsity",
    title: "Forest Varsity & Tailored Street",
    imageUrl: "/explore/street-varsity.jpg",
    category: "casual",
    trendKey: "90s-relaxed",
    trendLabel: "90s Relaxed Heritage",
    occasion: "Casual Coffee / Weekend",
    weatherLabel: "Crisp Daylight (59°F)",
    pieces: [
      { slot: "Outer", type: "coat", name: "Forest Varsity Bomber", colorName: "Forest Green", hex: "#1B4332" },
      { slot: "Top", type: "top", name: "Heather Grey Sweatshirt", colorName: "Heather Grey", hex: "#9CA3AF" },
      { slot: "Bottom", type: "bottom", name: "Charcoal Pleated Trousers", colorName: "Charcoal", hex: "#3F3F46" },
      { slot: "Shoes", type: "shoes", name: "Retro White Sneakers", colorName: "Crisp White", hex: "#FAFAFA" },
    ],
    palette: [
      { name: "Charcoal", hex: "#3F3F46", pct: 60 },
      { name: "Forest Green", hex: "#1B4332", pct: 30 },
      { name: "Crisp White", hex: "#FAFAFA", pct: 10 },
    ],
    explanation: {
      aesthetic: "Elevated varsity streetwear—blending sporty heritage outerwear with tailored pleated bottoms.",
      proportion: "Boxy bomber jacket hits at the hip to frame relaxed, full-length pleated trousers.",
      colorTheory: "Deep Forest Green pops against cool Charcoal and Heather Grey, echoed by crisp white sneakers.",
    },
  },
];

function exploreGarmentSvg(type, hex) {
  const fill = esc(hex || "#9CA3AF");
  const stroke = "rgba(24, 24, 27, 0.35)";
  if (type === "coat") {
    return `<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M16 7l8 4 8-4 8 6-3 11-4-1v18H15V23l-4 1-3-11z" fill="${fill}" stroke="${stroke}" stroke-width="1.6" stroke-linejoin="round"/><path d="M24 11v30M19 9l5 6 5-6" fill="none" stroke="${stroke}" stroke-width="1.4"/></svg>`;
  }
  if (type === "bottom") {
    return `<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M14 8h20l3 33h-9l-4-19-4 19h-9z" fill="${fill}" stroke="${stroke}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
  }
  if (type === "shoes") {
    return `<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M8 29c4 0 7-4 9-10l6 2c2 5 6 7 15 8 2 0 3 2 3 4v3H8v-7z" fill="${fill}" stroke="${stroke}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
  }
  if (type === "bag") {
    return `<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M17 17v-3a7 7 0 0 1 14 0v3" fill="none" stroke="${stroke}" stroke-width="1.8"/><rect x="10" y="17" width="28" height="22" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/></svg>`;
  }
  // default: top
  return `<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M16 9c2 3 5 4 8 4s6-1 8-4l8 5-4 9-4-2v19H16V21l-4 2-4-9z" fill="${fill}" stroke="${stroke}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
}

function getCurrentWeekInfo() {
  const now = new Date();
  const d = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  const weekKey = `${d.getUTCFullYear()}-W${String(weekNum).padStart(2, "0")}`;
  return { weekKey, weekNum, label: `Week ${weekNum}, ${d.getUTCFullYear()}` };
}

async function loadSiteWeeklyTrends() {
  try {
    const data = await api("/api/weekly-trends");
    if (data && Array.isArray(data.looks) && data.looks.length) {
      state.siteWeeklyTrends = data;
      if (state.activeView === "explore") {
        renderExploreGrid();
      }
    }
  } catch {
    // fallback to built-in weekly rotation
  }
}

function getWeeklyTrendsPool() {
  const { weekKey, weekNum } = getCurrentWeekInfo();
  const cached = state.settings.weekly_trends;
  if (cached && cached.week_key === weekKey && Array.isArray(cached.looks) && cached.looks.length) {
    return cached.looks;
  }
  if (state.siteWeeklyTrends && Array.isArray(state.siteWeeklyTrends.looks) && state.siteWeeklyTrends.looks.length) {
    return state.siteWeeklyTrends.looks;
  }
  const base = [...EXPLORE_CURATED_EXAMPLES];
  const shift = weekNum % base.length;
  return [...base.slice(shift), ...base.slice(0, shift)];
}

function isTrendSaved(trendId) {
  return Array.isArray(state.settings.saved_trends) && state.settings.saved_trends.some((t) => t.id === trendId);
}

function renderExploreCardHtml(ex, { isSavedSection = false } = {}) {
  const gender = state.settings.explore_model_gender === "male" ? "male" : "female";
  const tryOnImg = !isSavedSection ? state.tryOnImages?.[ex.id] : "";
  const isCustomDataImg = String(tryOnImg || ex.imageUrl || "").startsWith("data:");
  const slug =
    String(ex.imageUrl || "")
      .replace(/^\/explore\/(?:female|male)\//, "")
      .replace(/^\/explore\//, "")
      .replace(/\.jpg$/, "") || "editorial-balanced";
  const imgSrc = tryOnImg || (isCustomDataImg ? ex.imageUrl : `/explore/${gender}/${slug}.jpg`);
  const badgeText = tryOnImg ? "Try-On (My Photo)" : (ex.imageGeneratedByUserKey ? "My AI Look" : "AI Lookbook");
  const saved = isTrendSaved(ex.id);
  const pieces = Array.isArray(ex.pieces) ? ex.pieces : [];
  const palette = Array.isArray(ex.palette) ? ex.palette : [];
  const explanation = ex.explanation || {};

  return `
    <article class="explore-card" data-explore-id="${esc(ex.id)}">
      ${
        isSavedSection
          ? ""
          : `
      <div class="explore-lookbook-wrap">
        <img class="explore-lookbook-img" src="${esc(imgSrc)}" alt="${esc(ex.title)} (${gender} lookbook)" loading="lazy" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='/explore/${gender}/editorial-balanced.jpg';}" />
        <span class="explore-ai-badge">${badgeText}</span>
      </div>`
      }

      <div class="explore-body">
        <div class="explore-title-row">
          <h3>${esc(ex.title)}</h3>
          <div class="explore-meta-pills">
            <span class="explore-style-pill">${esc(ex.trendLabel || "Editorial")}</span>
            <span class="explore-ctx-pill">${esc(ex.occasion || "Everyday")}</span>
            <span class="explore-ctx-pill">${esc(ex.weatherLabel || "Mild")}</span>
          </div>
        </div>

        <div class="explore-piece-tags">
          ${pieces
            .map(
              (p) => `<span class="explore-piece-tag"><i class="explore-swatch-dot" style="background:${esc(p.hex || "#9CA3AF")};"></i>${esc(p.name)}</span>`
            )
            .join("")}
        </div>

        <div class="explore-palette-wrap">
          <div class="explore-palette-bar" aria-label="60-30-10 color palette">
            ${palette
              .map((c) => `<div style="width:${c.pct}%;background:${esc(c.hex)};"></div>`)
              .join("")}
          </div>
          <div class="explore-palette-legend">
            ${palette
              .map(
                (c) => `
              <span><i class="explore-swatch-dot" style="background:${esc(c.hex)};"></i>${c.pct}% ${esc(c.name)}</span>
            `
              )
              .join("")}
          </div>
        </div>

        <div class="explore-explanation">
          <p><strong>Style:</strong> ${esc(explanation.aesthetic || "")}</p>
          <p><strong>Proportion:</strong> ${esc(explanation.proportion || "")}</p>
          <p><strong>Color Theory:</strong> ${esc(explanation.colorTheory || "")}</p>
        </div>

        <div class="explore-footer explore-footer-actions">
          <button type="button" class="btn btn-primary" data-create-from-explore="${esc(ex.id)}">
            Create Outfit in This Style
          </button>
          ${
            isSavedSection
              ? `<button type="button" class="btn btn-danger btn-sm" data-remove-saved-trend="${esc(ex.id)}">Remove</button>`
              : `${state.access?.is_guest ? "" : `<button type="button" class="btn btn-secondary btn-sm" data-tryon-trend="${esc(ex.id)}" ${hasEffectiveImageAi() ? `title="Paid feature: generates try-on using ${esc(getActiveImageProvider().label || "Owner Paid Studio Image Key")}"` : 'disabled title="Paid feature: add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to enable Virtual Try-On"'}>Try On (My Photo · Paid AI)</button>`}
                 <button type="button" class="btn btn-secondary btn-sm" data-toggle-save-trend="${esc(ex.id)}">${saved ? "Saved ✓" : "Save Trend"}</button>`
          }
        </div>
      </div>
    </article>
  `;
}

function renderSavedTrendsGrid() {
  const grid = $("#saved-trends-grid");
  const empty = $("#saved-trends-empty");
  const countBadge = $("#saved-trends-count");
  const saved = Array.isArray(state.settings.saved_trends) ? state.settings.saved_trends : [];
  if (countBadge) countBadge.textContent = saved.length;
  if (!grid || !empty) return;
  if (!saved.length) {
    grid.innerHTML = "";
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");
  grid.innerHTML = saved.map((ex) => renderExploreCardHtml(ex, { isSavedSection: true })).join("");
}

function renderExploreGrid() {
  renderSavedTrendsGrid();
  const grid = $("#explore-grid");
  if (!grid) return;

  state.exploreExamples = getWeeklyTrendsPool();
  const { label } = getCurrentWeekInfo();
  const badge = $("#weekly-trends-badge");
  if (badge) {
    badge.textContent = `${label} · ${state.exploreExamples.length} Looks`;
  }

  const list =
    state.exploreCategory === "all"
      ? state.exploreExamples
      : state.exploreExamples.filter((ex) => ex.category === state.exploreCategory);

  grid.innerHTML = list.map((ex) => renderExploreCardHtml(ex, { isSavedSection: false })).join("");
}

function hideExploreAiNotice({ restoreFocusTo = null } = {}) {
  const notice = $("#explore-ai-notice");
  if (!notice) return;
  const hadFocus = notice.contains(document.activeElement);
  notice.innerHTML = "";
  notice.classList.add("hidden");
  notice.classList.remove("is-warn", "is-fail");
  if (hadFocus && restoreFocusTo && typeof restoreFocusTo.focus === "function") {
    restoreFocusTo.focus();
  }
}

function showExploreAiNotice({ title, detail = "", kind = "warn" } = {}) {
  const notice = $("#explore-ai-notice");
  if (!notice) return;
  notice.classList.remove("hidden", "is-warn", "is-fail");
  notice.classList.add(kind === "fail" ? "is-fail" : "is-warn");
  notice.innerHTML = `
    <div class="explore-ai-notice-body">
      <strong>${esc(title || "")}</strong>
      ${detail ? `<span class="explore-ai-notice-detail">${esc(detail)}</span>` : ""}
    </div>
    <button type="button" class="btn btn-sm btn-secondary explore-ai-notice-dismiss" data-dismiss-explore-notice="true" aria-label="Dismiss AI image notice">Dismiss</button>
  `;
}

function applyExploreStyleToStylist(exampleId) {
  const saved = Array.isArray(state.settings.saved_trends) ? state.settings.saved_trends : [];
  const weekly = state.exploreExamples.length ? state.exploreExamples : getWeeklyTrendsPool();
  const ex = [...saved, ...weekly, ...EXPLORE_CURATED_EXAMPLES].find((item) => item.id === exampleId);
  if (!ex) return;

  state.activeInspiration = ex;
  const trendSel = $("#trend-select");
  if (trendSel && Array.from(trendSel.options).some((opt) => opt.value === ex.trendKey)) {
    trendSel.value = ex.trendKey;
    updateTrendDesc();
  }
  const occInput = $("#occ-input");
  if (occInput) {
    occInput.value = ex.occasion;
  }
  const anchorSel = $("#anchor-select");
  if (anchorSel) {
    anchorSel.value = "";
  }

  const banner = $("#stylist-inspiration-banner");
  const bannerText = $("#stylist-inspiration-text");
  if (banner && bannerText) {
    bannerText.innerHTML = `<strong>Inspired by:</strong> ${esc(ex.title)} (${esc(ex.trendLabel)})`;
    banner.classList.remove("hidden");
  }

  switchView("stylist");
  generateOutfits();
}

/* ---------- SAVED OUTFITS ---------- */

function renderSavedOutfits() {
  const grid = $("#saved-grid");
  const empty = $("#saved-empty");
  $("#nav-saved-count").textContent = state.outfits.length;

  const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
  const list = state.favOnly ? state.outfits.filter((o) => o.is_favorite) : state.outfits;

  if (!list.length) {
    grid.innerHTML = "";
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  grid.innerHTML = list
    .map((o) => {
      const hydratedItems = (o.item_ids || []).map((id) => byId.get(id)).filter(Boolean);
      return `
      <article class="saved-card" data-saved-id="${esc(o.id)}">
        <div class="saved-head">
          <div>
            <h3>${esc(o.name)}</h3>
            <div class="garment-meta">
              ${esc(o.occasion || "Any Occasion")} · ${toDisplayTemp(o.temperature_f)} · Worn ${o.wear_count || 0}×
            </div>
          </div>
          <button type="button" class="fav-star ${o.is_favorite ? "active" : ""}" data-toggle-fav="${esc(o.id)}" title="Toggle Favorite">★</button>
        </div>

        <div class="saved-thumbs">
          ${hydratedItems
            .slice(0, 4)
            .map((it) => `<div class="saved-thumb"><img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" /></div>`)
            .join("")}
        </div>

        <div class="tag-row">
          ${o.color_harmony ? `<span class="mini-tag">${esc(o.color_harmony)}</span>` : ""}
          ${o.weather_summary ? `<span class="mini-tag">${esc(o.weather_summary)}</span>` : ""}
        </div>

        ${o.styling_notes ? `<p class="muted" style="margin:0;font-size:0.86rem;">${esc(o.styling_notes)}</p>` : ""}

        <div class="saved-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-log-saved-outfit="${esc(o.id)}" title="Log this outfit to today's calendar">📅 Log</button>
          <button type="button" class="btn btn-secondary btn-sm" data-wear-outfit="${esc(o.id)}">✓ Wore Today</button>
          ${(o.wear_count || 0) > 0 ? `<button type="button" class="btn btn-secondary btn-sm" data-unwear-outfit="${esc(o.id)}" title="Remove 1 logged wear">−1 Wear</button>` : ""}
          <button type="button" class="btn btn-danger btn-sm" data-delete-outfit="${esc(o.id)}">Delete</button>
        </div>
      </article>
    `;
    })
    .join("");
}

/* ---------- WARDROBE STATS & ANALYTICS ---------- */

function renderStats() {
  const root = $("#stats-content");
  if (!root) return;

  const items = state.wardrobe;
  const total = items.length;
  const activeYearMonth = todayPlainDateStr().slice(0, 7);
  const insights = computeOutfitWearInsights(
    state.calendarLogs,
    state.outfits,
    state.wardrobe,
    activeYearMonth
  );
  if (total === 0) {
    const habitsHtml = renderStatsHabitsHtml(activeYearMonth);
    root.innerHTML = `
      <div class="empty-state">
        <h3>No wardrobe data yet</h3>
        <p>Add clothing pieces or load the 13 starter pieces to unlock full closet analytics.</p>
        <div class="empty-actions">
          <button type="button" class="btn btn-primary" data-view-jump="upload">Scan Clothing Photos</button>
        </div>
      </div>
      ${state.calendarLogs.length ? habitsHtml : ""}
    `;
    return;
  }

  const catLabels = {
    tops: "Tops",
    bottoms: "Bottoms",
    outerwear: "Outerwear",
    dresses: "Dresses",
    shoes: "Shoes",
    accessories: "Accessories",
  };
  const catCounts = { tops: 0, bottoms: 0, outerwear: 0, dresses: 0, shoes: 0, accessories: 0 };
  const subcatCounts = new Map();
  const seasonCounts = { spring: 0, summer: 0, fall: 0, winter: 0 };
  const weatherCounts = { waterproof: 0, "water-resistant": 0, insulated: 0, windproof: 0, breathable: 0 };
  const colorMap = new Map(); // name -> { count, hex, is_neutral }
  const undertoneCounts = { warm: 0, cool: 0, neutral: 0 };
  const formalityCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const fabricCounts = new Map();
  const brandCounts = new Map();
  let unbrandedCount = 0;

  let neutralMainCount = 0;
  let multiColorCount = 0;
  let totalWears = 0;
  let wornAtLeastOnce = 0;
  let minTempF = Infinity;
  let maxTempF = -Infinity;
  let formalitySum = 0;

  for (const item of items) {
    if (catCounts[item.category] !== undefined) catCounts[item.category] += 1;
    if (item.subcategory) {
      subcatCounts.set(item.subcategory, (subcatCounts.get(item.subcategory) || 0) + 1);
    }
    (item.seasons || []).forEach((s) => {
      if (seasonCounts[s] !== undefined) seasonCounts[s] += 1;
    });
    (item.weather_tags || []).forEach((w) => {
      if (weatherCounts[w] !== undefined) weatherCounts[w] += 1;
    });

    const colors = normalizeItemColors(item);
    if (colors.length > 1) multiColorCount += 1;
    const mainMeta = nearestFashionColor(colors[0].hex);
    if (mainMeta.is_neutral) neutralMainCount += 1;
    undertoneCounts[mainMeta.undertone || "neutral"] =
      (undertoneCounts[mainMeta.undertone || "neutral"] || 0) + 1;

    colors.forEach((c) => {
      const m = nearestFashionColor(c.hex);
      const prev = colorMap.get(c.name) || { name: c.name, hex: m.hex, count: 0, is_neutral: m.is_neutral };
      prev.count += 1;
      colorMap.set(c.name, prev);
    });

    const form = Math.max(1, Math.min(5, Number(item.formality) || 2));
    formalityCounts[form] += 1;
    formalitySum += form;

    const fab = (item.fabric || "Cotton").trim();
    if (fab) fabricCounts.set(fab, (fabricCounts.get(fab) || 0) + 1);

    const br = (item.brand || "").trim();
    if (br) brandCounts.set(br, (brandCounts.get(br) || 0) + 1);
    else unbrandedCount += 1;

    const wears = Number(item.wear_count) || 0;
    totalWears += wears;
    if (wears > 0) wornAtLeastOnce += 1;

    if (typeof item.temp_min_f === "number") minTempF = Math.min(minTempF, item.temp_min_f);
    if (typeof item.temp_max_f === "number") maxTempF = Math.max(maxTempF, item.temp_max_f);
  }

  const pct = (n) => Math.round((n / total) * 100);
  const neutralPct = pct(neutralMainCount);
  const accentPct = 100 - neutralPct;
  const utilizationPct = pct(wornAtLeastOnce);
  const avgFormality = (formalitySum / total).toFixed(1);
  const favOutfits = state.outfits.filter((o) => o.is_favorite).length;

  const topSubcats = Array.from(subcatCounts.entries()).sort((a, b) => b[1] - a[1]);
  const topColors = Array.from(colorMap.values()).sort((a, b) => b.count - a.count).slice(0, 8);
  const topFabrics = Array.from(fabricCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const topBrands = Array.from(brandCounts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const mostWorn = [...items].filter((i) => (i.wear_count || 0) > 0).sort((a, b) => b.wear_count - a.wear_count).slice(0, 3);
  const unworn = items.filter((i) => !(i.wear_count > 0)).slice(0, 4);

  // Automated Stylist Closet Audit & Gap Insights
  const auditNotes = [];
  const rainReady = weatherCounts.waterproof + weatherCounts["water-resistant"];
  if (rainReady === 0) {
    auditNotes.push({ good: false, text: "Rain Gap: You have 0 waterproof or water-resistant pieces tagged for wet weather." });
  } else {
    auditNotes.push({ good: true, text: `All-Weather Ready: ${rainReady} water-resistant/waterproof ${rainReady === 1 ? "piece" : "pieces"} and ${weatherCounts.insulated} insulated ${weatherCounts.insulated === 1 ? "layer" : "layers"}.` });
  }

  if (catCounts.shoes === 0) {
    auditNotes.push({ good: false, text: "Footwear Gap: Add at least 1–2 pairs of shoes so the Outfit Stylist can build head-to-toe looks." });
  }
  if (catCounts.tops > 0 && catCounts.bottoms > 0) {
    const possibleCombos = catCounts.tops * catCounts.bottoms * Math.max(1, catCounts.shoes);
    auditNotes.push({ good: true, text: `Outfit Multiplier: Your current separates unlock ${possibleCombos}+ core outfit combinations.` });
  }
  if (seasonCounts.winter === 0) {
    auditNotes.push({ good: false, text: "Winter Gap: 0 winter pieces cataloged — consider scanning coats, knitwear, or boots." });
  } else if (seasonCounts.summer === 0) {
    auditNotes.push({ good: false, text: "Summer Gap: 0 summer pieces cataloged — consider scanning breathable tees, linen, or shorts." });
  }
  if (neutralPct >= 60 && neutralPct <= 85) {
    auditNotes.push({ good: true, text: `Capsule Balance (${neutralPct}% Neutrals / ${accentPct}% Accents): Right in the sweet spot for effortless 60-30-10 color matching.` });
  } else if (neutralPct > 85) {
    auditNotes.push({ good: false, text: `Heavy Neutral Closet (${neutralPct}% Neutrals): Adding 1–2 accent pieces (e.g. burgundy, sage, cobalt) will create focal-point contrast.` });
  } else {
    auditNotes.push({ good: false, text: `Statement-Heavy Closet (${accentPct}% Accents): Adding crisp neutral anchors (ivory, charcoal, navy, denim) will make bold pieces easier to pair.` });
  }

  const formalityLabels = {
    1: "Lounge",
    2: "Casual",
    3: "Smart",
    4: "Business",
    5: "Formal",
  };
  const catColors = {
    tops: "#EA580C",
    bottoms: "#3B82F6",
    outerwear: "#15803D",
    dresses: "#A855F7",
    shoes: "#D97706",
    accessories: "#0D9488",
  };

  function buildDonutSvg(segments, centerValue, centerLabel) {
    const r = 56;
    const c = 2 * Math.PI * r;
    const sum = segments.reduce((acc, s) => acc + s.value, 0) || 1;
    let offset = 0;
    const circles = segments
      .filter((s) => s.value > 0)
      .map((s) => {
        const len = (s.value / sum) * c;
        const dash = `${len.toFixed(2)} ${(c - len).toFixed(2)}`;
        const seg = `<circle cx="90" cy="90" r="${r}" fill="none" stroke="${esc(s.color)}" stroke-width="22" stroke-dasharray="${dash}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 90 90)" />`;
        offset += len;
        return seg;
      })
      .join("");
    return `
      <svg class="stats-donut-svg" viewBox="0 0 180 180" role="img" aria-label="${esc(centerLabel)}">
        <circle cx="90" cy="90" r="${r}" fill="none" stroke="var(--surface-alt)" stroke-width="22" />
        ${circles}
        <text x="90" y="88" text-anchor="middle" class="stats-donut-center-num">${esc(String(centerValue))}</text>
        <text x="90" y="106" text-anchor="middle" class="stats-donut-center-lbl">${esc(centerLabel)}</text>
      </svg>
    `;
  }

  const catSegments = Object.entries(catLabels).map(([key, label]) => ({
    key,
    label,
    value: catCounts[key],
    color: catColors[key] || "#71717A",
  }));
  const maxSeasonCount = Math.max(1, ...Object.values(seasonCounts));
  const maxFormalityCount = Math.max(1, ...Object.values(formalityCounts));
  const utilSegments = [
    { label: "Worn", value: wornAtLeastOnce, color: "var(--sage)" },
    { label: "Unworn", value: Math.max(0, total - wornAtLeastOnce), color: "var(--border)" },
  ];

  const fp = insights.formalityProfile || {
    casual: { count: 0, pct: 0 },
    semi_formal: { count: 0, pct: 0 },
    formal: { count: 0, pct: 0 },
    dominant: "balanced",
    basis: "wardrobe",
  };
  const casualPct = Number(fp.casual?.pct || 0);
  const semiPct = Number(fp.semi_formal?.pct || 0);
  const formalPct = Number(fp.formal?.pct || 0);
  const dominantLabel =
    fp.dominant === "casual"
      ? "CASUAL"
      : fp.dominant === "semi_formal"
      ? "SMART CASUAL"
      : fp.dominant === "formal"
      ? "FORMAL"
      : "BALANCED";
  const basisLabel =
    fp.basis === "calendar_and_outfits"
      ? "Based on logged outfits"
      : "Based on wardrobe baseline";

  let styleTakeaway = "Log a few daily outfits to reveal your true style lean.";
  const totalFormCount = (fp.casual?.count || 0) + (fp.semi_formal?.count || 0) + (fp.formal?.count || 0);
  if (totalFormCount > 0) {
    const domMap = {
      casual: { label: "Casual", pct: casualPct },
      semi_formal: { label: "Semi-Formal", pct: semiPct },
      formal: { label: "Formal", pct: formalPct },
    };
    const dom = domMap[fp.dominant];
    const basisPhrase = fp.basis === "calendar_and_outfits" ? "of logged looks" : "of your wardrobe";
    if (dom) {
      styleTakeaway = `You lean ${dom.label} (${dom.pct}% ${basisPhrase}).`;
    } else {
      styleTakeaway = `Your style is balanced across formality levels (${casualPct}% Casual, ${semiPct}% Semi-Formal, ${formalPct}% Formal).`;
    }
  }

  const casualCount = Number(fp.casual?.count || 0);
  const semiCount = Number(fp.semi_formal?.count || 0);
  const formalCount = Number(fp.formal?.count || 0);
  const leanSegments = [
    { key: "casual", cls: "is-casual", label: "Casual", pct: casualPct, count: casualCount },
    { key: "semi_formal", cls: "is-semi", label: "Semi-Formal", pct: semiPct, count: semiCount },
    { key: "formal", cls: "is-formal", label: "Formal", pct: formalPct, count: formalCount },
  ];
  const activeLeanSegments = leanSegments.filter((seg) => seg.pct > 0);
  const leanBarInnerHtml = activeLeanSegments.length
    ? activeLeanSegments
        .map(
          (seg) =>
            `<div class="stats-lean-seg ${seg.cls}" style="flex:${seg.pct} 0 0" title="${esc(seg.label)}: ${seg.pct}% (${seg.count})"></div>`
        )
        .join("")
    : `<div class="stats-lean-empty">No formality data yet</div>`;

  const wardrobeById = new Map(state.wardrobe.map((i) => [i.id, i]));
  const allFavorites = Array.isArray(insights.favoriteOutfits) ? insights.favoriteOutfits : [];
  const topFavorites = allFavorites.slice(0, 6);
  const rawGoToColors = Array.isArray(insights.goToColors) ? insights.goToColors : [];
  const heroColorBlocks = (
    rawGoToColors.length
      ? rawGoToColors.slice(0, 6).map((c) => ({
          name: c.name || "Color",
          hex: c.hex || "#3F3F46",
          pct: Number(c.pct || 0),
        }))
      : topColors.slice(0, 6).map((c) => ({
          name: c.name || "Color",
          hex: c.hex || "#3F3F46",
          pct: Math.round((c.count / total) * 100),
        }))
  );

  const favGridHtml = topFavorites.length
    ? `<div class="stats-fav-grid">
        ${topFavorites
          .map((fav) => {
            const thumbs = (fav.itemIds || [])
              .map((id) => wardrobeById.get(id))
              .filter(Boolean)
              .slice(0, 3);
            const lastStr = fav.lastDate ? formatReadableDate(fav.lastDate) : "";
            return `
              <article class="stats-fav-card">
                <div class="stats-fav-trio">
                  ${
                    thumbs.length
                      ? thumbs
                          .map(
                            (it) =>
                              `<div class="stats-fav-tile"><img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" /></div>`
                          )
                          .join("")
                      : `<div class="stats-fav-tile is-empty"></div>`
                  }
                </div>
                <strong class="stats-fav-name">${esc(fav.name || "Outfit")}</strong>
                <span class="stats-fav-sub">Logged ${Number(fav.count || 0)}×${fav.formalityLabel ? ` · ${esc(fav.formalityLabel)}` : ""}${lastStr ? ` · Last: ${esc(lastStr)}` : ""}</span>
                <button type="button" class="stats-link-btn" data-stat-log-favorite-key="${esc(fav.key || "")}">Log Again</button>
              </article>
            `;
          })
          .join("")}
      </div>`
    : `<p class="stats-empty-inline">No repeated outfits logged yet. Click <strong>Log</strong> on any outfit or open the Outfit Calendar to track your rotation.</p>`;

  const top3Brands = topBrands.slice(0, 3);
  const otherBrandsCount = topBrands.slice(3).reduce((acc, [, cnt]) => acc + cnt, 0) + unbrandedCount;
  const brandSegPalette = [
    "var(--brand-seg-0, #18181B)",
    "var(--brand-seg-1, #4B5563)",
    "var(--brand-seg-2, #8B939E)",
    "var(--brand-seg-3, #D4D4D8)",
  ];
  const brandStripSegments = [
    ...top3Brands.map(([brand, cnt], idx) => ({
      brand,
      label: brand,
      cnt,
      pct: Math.round((cnt / total) * 100),
      color: brandSegPalette[idx] || "var(--brand-seg-1, #4B5563)",
      clickable: true,
    })),
    ...(otherBrandsCount > 0
      ? [
          {
            brand: "",
            label: "Other / Unbranded",
            cnt: otherBrandsCount,
            pct: Math.round((otherBrandsCount / total) * 100),
            color: brandSegPalette[3],
            clickable: false,
          },
        ]
      : []),
  ].filter((seg) => seg.cnt > 0);

  const activeCapsuleSegs = [
    { cls: "capsule-seg-neutral", label: "Neutrals", pct: neutralPct },
    { cls: "capsule-seg-accent", label: "Accents", pct: accentPct },
  ].filter((seg) => seg.pct > 0);

  const activeMonthLabel = formatMonthLabel(
    Number(activeYearMonth.slice(0, 4)),
    Number(activeYearMonth.slice(5, 7))
  );

  root.innerHTML = `
    <div class="stats-overview-group">
      <div class="stats-kpi-strip">
        <div class="stats-kpi-cell">
          <strong class="stats-kpi-value">${total}</strong>
          <span class="stats-kpi-label">TOTAL PIECES</span>
        </div>
        <div class="stats-kpi-cell">
          <strong class="stats-kpi-value">${totalWears}</strong>
          <span class="stats-kpi-label">TOTAL WEARS</span>
        </div>
        <div class="stats-kpi-cell">
          <strong class="stats-kpi-value">${utilizationPct}%</strong>
          <span class="stats-kpi-label">CLOSET UTILIZED</span>
        </div>
        <div class="stats-kpi-cell">
          <strong class="stats-kpi-value is-label">${esc(dominantLabel)}</strong>
          <span class="stats-kpi-label">STYLE LEAN</span>
        </div>
      </div>

      <div class="stats-activity-strip" aria-label="Calendar activity summary">
        <div class="stats-activity-cell">
          <span class="stats-activity-label">LOGGED OUTFITS</span>
          <strong class="stats-activity-value">${Number(insights.totalLogs || 0)}</strong>
          <span class="stats-activity-sub">${insights.mostRepeatedOutfit ? `Top: ${esc(insights.mostRepeatedOutfit.name)} (${insights.mostRepeatedOutfit.count}×)` : "Start logging daily looks"}</span>
        </div>
        <div class="stats-activity-cell">
          <span class="stats-activity-label">THIS MONTH</span>
          <strong class="stats-activity-value">${Number(insights.activeMonthLogs || 0)}</strong>
          <span class="stats-activity-sub">${Number(insights.calendarCoveragePct || 0)}% of ${esc(activeMonthLabel)} logged</span>
        </div>
        <div class="stats-activity-cell">
          <span class="stats-activity-label">UNIQUE OUTFITS</span>
          <strong class="stats-activity-value">${Number(insights.uniqueOutfitsLogged || 0)}</strong>
          <span class="stats-activity-sub">${insights.unmatchedDetectedCount ? `${insights.unmatchedDetectedCount} unmatched item${insights.unmatchedDetectedCount === 1 ? "" : "s"} spotted` : "All matched pieces tracked"}</span>
        </div>
      </div>
    </div>

    <div class="stats-spotlight-grid">
      <div class="stats-spotlight-col">
        <div class="stats-spotlight-head">
          <h3 class="stats-eyebrow">STYLE LEAN</h3>
          <span class="stats-basis-note">${esc(basisLabel)}</span>
        </div>
        <div class="stats-lean-bar" role="img" aria-label="Casual ${casualPct}%, Semi-Formal ${semiPct}%, Formal ${formalPct}%">
          ${leanBarInnerHtml}
        </div>
        <div class="stats-lean-legend">
          ${leanSegments
            .map(
              (seg) =>
                `<span class="stats-lean-legend-item"><span class="stats-lean-dot ${seg.cls}" aria-hidden="true"></span>${esc(seg.label)} <strong>${seg.pct}%</strong> <span class="stats-lean-count">(${seg.count})</span></span>`
            )
            .join("")}
        </div>
        <p class="stats-lean-takeaway">${esc(styleTakeaway)}</p>
      </div>

      <div class="stats-spotlight-col">
        <h3 class="stats-eyebrow">GO-TO COLORS</h3>
        <div class="stats-color-blocks">
          ${heroColorBlocks
            .map(
              (c) => `
                <div class="stats-color-block">
                  <span class="stats-color-swatch" style="background:${esc(c.hex)}"></span>
                  <div class="stats-color-label">
                    <strong>${esc(c.name)}</strong>
                    <span>${Number(c.pct || 0)}%</span>
                  </div>
                </div>
              `
            )
            .join("")}
        </div>
      </div>
    </div>

    <section class="stats-section stats-fav-section" aria-label="Favorite outfits">
      <div class="stats-section-head">
        <h3 class="stats-eyebrow">FAVORITE OUTFITS</h3>
        <button type="button" class="stats-link-btn" data-view-jump="calendar">Open Outfit Calendar →</button>
      </div>
      ${favGridHtml}
    </section>

    <section class="stats-section" aria-label="Closet breakdown">
      <div class="stats-section-head">
        <h3 class="stats-eyebrow">CLOSET BREAKDOWN</h3>
        <span class="stats-section-meta">${total} ${total === 1 ? "piece" : "pieces"} · ${state.outfits.length} saved (${favOutfits} ★)</span>
      </div>
      <div class="stats-grid-2">
        <!-- Category Donut Chart & Subcategories -->
        <div class="stats-card">
          <div class="stats-card-head">
            <h3>By Category &amp; Subcategory</h3>
            <p class="stats-card-sub">Click any category or subcategory to filter your closet.</p>
          </div>
          <div class="stats-donut-wrap">
            ${buildDonutSvg(catSegments, total, "Pieces")}
            <div class="stats-legend-list">
              ${catSegments
                .map((seg) => {
                  const wPct = pct(seg.value);
                  return `
                    <div class="stats-legend-row clickable" data-stat-jump-cat="${seg.key}">
                      <span><span class="stats-legend-dot" style="background:${seg.color}"></span>${esc(seg.label)}</span>
                      <strong>${seg.value} <span class="muted">(${wPct}%)</span></strong>
                    </div>
                  `;
                })
                .join("")}
            </div>
          </div>
          <div class="stat-pill-grid">
            ${topSubcats
              .slice(0, 10)
              .map(
                ([sc, cnt]) =>
                  `<button type="button" class="stat-pill clickable" data-stat-jump-subcat="${esc(sc)}">${esc(sc)} · <strong>${cnt}</strong></button>`
              )
              .join("")}
          </div>
        </div>

        <!-- Seasonal Column Graph & Weather Readiness -->
        <div class="stats-card">
          <div class="stats-card-head">
            <h3>Seasonal &amp; Weather Coverage</h3>
            <p class="stats-card-sub">
              Temp span: <strong>${minTempF <= maxTempF ? `${toDisplayTemp(minTempF)} to ${toDisplayTemp(maxTempF)}` : "N/A"}</strong>. Click a season bar to filter.
            </p>
          </div>
          <div class="stats-col-chart">
            ${[
              ["spring", "Spring"],
              ["summer", "Summer"],
              ["fall", "Fall"],
              ["winter", "Winter"],
            ]
              .map(([sKey, sLabel]) => {
                const c = seasonCounts[sKey];
                const hPct = Math.round((c / maxSeasonCount) * 100);
                return `
                  <div class="stats-col-item clickable" data-stat-jump-season="${sKey}">
                    <span class="stats-col-val">${c}</span>
                    <div class="stats-col-track">
                      <div class="stats-col-bar sage-fill" style="height:${c > 0 ? Math.max(8, hPct) : 0}%"></div>
                    </div>
                    <span class="stats-col-lbl">${sLabel}</span>
                  </div>
                `;
              })
              .join("")}
          </div>
          <div class="stat-pill-grid">
            <span class="stat-pill">Breathable: <strong>${weatherCounts.breathable}</strong></span>
            <span class="stat-pill">Insulated: <strong>${weatherCounts.insulated}</strong></span>
            <span class="stat-pill">Windproof: <strong>${weatherCounts.windproof}</strong></span>
            <span class="stat-pill">Waterproof / Resistant: <strong>${rainReady}</strong></span>
          </div>
        </div>

        <!-- Color Palette & Capsule Ratio -->
        <div class="stats-card">
          <div class="stats-card-head">
            <h3>Color Palette &amp; Capsule Ratio</h3>
            <p class="stats-card-sub">
              Undertones: ${undertoneCounts.warm} Warm, ${undertoneCounts.cool} Cool, ${undertoneCounts.neutral} Pure Neutral · ${multiColorCount} multi-color
            </p>
          </div>
          <div class="capsule-stacked-bar" role="img" aria-label="Neutrals ${neutralPct}%, Accents ${accentPct}%">
            ${activeCapsuleSegs
              .map(
                (seg) =>
                  `<div class="${seg.cls}" style="flex:${seg.pct} 0 0" title="${esc(seg.label)}: ${seg.pct}%"></div>`
              )
              .join("")}
          </div>
          <div class="stats-capsule-legend">
            <span class="stats-capsule-legend-item"><span class="stats-capsule-dot is-neutral" aria-hidden="true"></span>Neutrals <strong>${neutralPct}%</strong></span>
            <span class="stats-capsule-legend-item"><span class="stats-capsule-dot is-accent" aria-hidden="true"></span>Accents <strong>${accentPct}%</strong></span>
          </div>
          <div class="stat-bar-list">
            ${topColors
              .map((c) => {
                const wPct = Math.min(100, Math.round((c.count / total) * 100));
                return `
                  <div class="stat-bar-row">
                    <div class="stat-bar-top">
                      <span class="stat-bar-label">
                        <span class="swatch-mini" style="background:${esc(c.hex)}"></span>
                        ${esc(c.name)}
                      </span>
                      <span class="stat-bar-count">${c.count} ${c.count === 1 ? "piece" : "pieces"}</span>
                    </div>
                    <div class="stat-bar-track">
                      <div class="stat-bar-fill neutral-fill" style="width:${wPct}%;background:${esc(c.hex === "#FAFAFA" || c.hex === "#F5F0E6" ? "#A8A29E" : c.hex)}"></div>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>

        <!-- Formality Column Graph & Materials -->
        <div class="stats-card">
          <div class="stats-card-head">
            <h3>Formality Spectrum &amp; Materials</h3>
            <p class="stats-card-sub">Average closet formality: <strong>${avgFormality} / 5</strong></p>
          </div>
          <div class="stats-col-chart">
            ${[1, 2, 3, 4, 5]
              .map((lvl) => {
                const c = formalityCounts[lvl];
                const hPct = Math.round((c / maxFormalityCount) * 100);
                const tierCls = lvl <= 2 ? "is-casual" : lvl === 3 ? "is-semi" : "is-formal";
                return `
                  <div class="stats-col-item">
                    <span class="stats-col-val">${c}</span>
                    <div class="stats-col-track">
                      <div class="stats-col-bar ${tierCls}" style="height:${c > 0 ? Math.max(8, hPct) : 0}%"></div>
                    </div>
                    <span class="stats-col-lbl">${lvl}·${formalityLabels[lvl]}</span>
                  </div>
                `;
              })
              .join("")}
          </div>
          <div class="stat-pill-grid">
            ${topFabrics.map(([fab, cnt]) => `<span class="stat-pill">${esc(fab)} · <strong>${cnt}</strong></span>`).join("")}
          </div>
        </div>
      </div>
    </section>

    <section class="stats-section stats-brand-strip-section" aria-label="Brand breakdown">
      <div class="stats-section-head">
        <h3 class="stats-eyebrow">BRAND BREAKDOWN</h3>
        <span class="stats-section-meta">
          ${topBrands.length ? `${topBrands.length} ${topBrands.length === 1 ? "brand" : "brands"} tagged${unbrandedCount ? ` · ${unbrandedCount} unbranded` : ""} · Click any brand to filter` : "No brands tagged yet"}
        </span>
      </div>
      <div class="stats-brand-card">
        <div class="stats-brand-bar" role="img" aria-label="Top brands distribution">
          ${brandStripSegments
            .map(
              (seg) =>
                `<div class="stats-brand-seg" style="flex:${seg.cnt} 0 0;background:${seg.color}" title="${esc(seg.label)}: ${seg.cnt} (${seg.pct}%)"></div>`
            )
            .join("")}
        </div>
        <div class="stats-brand-legend">
          ${brandStripSegments
            .map((seg) =>
              seg.clickable
                ? `<button type="button" class="stats-brand-legend-item clickable" data-stat-jump-brand="${esc(seg.brand)}"><span class="stats-legend-dot" style="background:${seg.color}"></span>${esc(seg.label)} <strong>${seg.cnt}</strong> (${seg.pct}%)</button>`
                : `<span class="stats-brand-legend-item"><span class="stats-legend-dot" style="background:${seg.color}"></span>${esc(seg.label)} <strong>${seg.cnt}</strong> (${seg.pct}%)</span>`
            )
            .join("")}
        </div>
        ${
          topBrands.length
            ? `<div class="stats-brand-list">
                ${topBrands
                  .map(([brand, cnt]) => {
                    const wPct = Math.min(100, Math.round((cnt / total) * 100));
                    return `
                      <div class="stat-bar-row clickable" data-stat-jump-brand="${esc(brand)}" title="View ${esc(brand)} pieces in Wardrobe">
                        <div class="stat-bar-top">
                          <span class="stat-bar-label"><strong>${esc(brand)}</strong></span>
                          <span class="stat-bar-count">${cnt} ${cnt === 1 ? "piece" : "pieces"} (${wPct}%)</span>
                        </div>
                        <div class="stat-bar-track">
                          <div class="stat-bar-fill" style="width:${wPct}%"></div>
                        </div>
                      </div>
                    `;
                  })
                  .join("")}
              </div>`
            : `<p class="stats-empty-inline" style="margin-top:14px;">Add a Brand when scanning or editing pieces to unlock full brand distribution.</p>`
        }
      </div>
    </section>

    <section class="stats-section stats-bottom-section" aria-label="Wear rotation and closet audit">
      <div class="stats-section-head">
        <h3 class="stats-eyebrow">ROTATION &amp; CLOSET AUDIT</h3>
        <span class="stats-section-meta">${wornAtLeastOnce} of ${total} pieces worn</span>
      </div>
      <div class="stats-grid-2">
        <!-- Wear Rotation Donut + Most/Unworn -->
        <div class="stats-card">
          <div class="stats-card-head">
            <h3>Wear Rotation</h3>
            <p class="stats-card-sub">${wornAtLeastOnce} of ${total} pieces logged worn at least once.</p>
          </div>
          <div class="stats-donut-wrap">
            ${buildDonutSvg(utilSegments, `${utilizationPct}%`, "Utilized")}
            <div class="stats-legend-list">
              <div class="stats-legend-row">
                <span><span class="stats-legend-dot" style="background:var(--sage)"></span>Worn (1+ times)</span>
                <strong>${wornAtLeastOnce}</strong>
              </div>
              <div class="stats-legend-row">
                <span><span class="stats-legend-dot" style="background:var(--border)"></span>Unworn yet</span>
                <strong>${Math.max(0, total - wornAtLeastOnce)}</strong>
              </div>
            </div>
          </div>
          ${
            mostWorn.length
              ? `<div class="stats-wear-group">
                  <span class="stats-wear-group-label">MOST WORN</span>
                  <div class="wear-mini-list">
                    ${mostWorn
                      .map(
                        (it) => `
                      <div class="wear-mini-item" data-stat-open-item="${esc(it.id)}">
                        <img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" />
                        <div class="wear-mini-meta">
                          <strong>${esc(it.name)}</strong>
                          <span>${it.wear_count}× worn</span>
                        </div>
                      </div>`
                      )
                      .join("")}
                  </div>
                </div>`
              : ""
          }
          ${
            unworn.length
              ? `<div class="stats-wear-group">
                  <span class="stats-wear-group-label">UNWORN (0×)</span>
                  <div class="wear-mini-list">
                    ${unworn
                      .map(
                        (it) => `
                      <div class="wear-mini-item" data-stat-open-item="${esc(it.id)}">
                        <img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" />
                        <div class="wear-mini-meta">
                          <strong>${esc(it.name)}</strong>
                          <span>Try anchoring an outfit around this piece</span>
                        </div>
                      </div>`
                      )
                      .join("")}
                  </div>
                </div>`
              : `<p class="stats-empty-inline">Every piece in your closet has been worn at least once!</p>`
          }
        </div>

        <!-- Stylist Closet Audit -->
        <div class="stats-card">
          <div class="stats-card-head">
            <h3>Stylist Closet Audit</h3>
            <p class="stats-card-sub">Automated checks on versatility, weather readiness, and color balance.</p>
          </div>
          <ul class="audit-list">
            ${auditNotes
              .map(
                (n) =>
                  `<li class="audit-item ${n.good ? "good" : "is-gap"}"><span class="audit-badge" aria-hidden="true">${n.good ? "✓" : "!"}</span><span>${esc(n.text)}</span></li>`
              )
              .join("")}
          </ul>
        </div>
      </div>
    </section>
  `;
}

async function addStarterBundle() {
  const bundle = await api("/api/starter-wardrobe");
  const now = new Date().toISOString();
  const newItems = (bundle.items || []).map((it) => upgradeWardrobeItem({ ...it, created_at: now, updated_at: now }, true));
  state.wardrobe = [...newItems, ...state.wardrobe];
  if (state.outfits.length === 0 && bundle.outfits?.length) {
    state.outfits = [...bundle.outfits];
  }
  await persistAll();
  renderWardrobe();
  renderSavedOutfits();
  renderStats();
  updateStorageIndicators();
  return newItems.length;
}

async function removeStarterBundle() {
  const starterItems = getStarterWardrobeItems();
  if (starterItems.length === 0) return 0;
  const removedIds = new Set(starterItems.map((it) => it.id));
  state.wardrobe = state.wardrobe.filter((it) => !removedIds.has(it.id));
  state.outfits = (state.outfits || []).filter(
    (o) => !Array.isArray(o.item_ids) || o.item_ids.length === 0 || !o.item_ids.every((id) => removedIds.has(id))
  );
  await persistAll();
  renderWardrobe();
  renderSavedOutfits();
  renderStats();
  updateStorageIndicators();
  return starterItems.length;
}

/* ---------- OUTFIT CALENDAR & PHOTO MATCHER ---------- */

function inferOutfitFormalityFromItems(itemList = []) {
  const vals = itemList
    .map((it) => Number(it?.formality))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!vals.length) return "casual";
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  if (avg >= 4.1) return "formal";
  if (avg >= 2.8) return "semi_formal";
  return "casual";
}

function formalityDisplayLabel(code) {
  if (code === "formal") return "Formal";
  if (code === "semi_formal") return "Semi-Formal";
  return "Casual";
}

function getOutfitItemObjects(itemIds = []) {
  const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
  return (Array.isArray(itemIds) ? itemIds : []).map((id) => byId.get(id)).filter(Boolean);
}

function renderStatsHabitsHtml(activeYearMonth) {
  const insights = computeOutfitWearInsights(
    state.calendarLogs,
    state.outfits,
    state.wardrobe,
    activeYearMonth
  );
  const fp = insights.formalityProfile || {
    casual: { count: 0, pct: 0 },
    semi_formal: { count: 0, pct: 0 },
    formal: { count: 0, pct: 0 },
    dominant: "balanced",
    basis: "wardrobe",
  };
  const casualPct = Number(fp.casual?.pct || 0);
  const semiPct = Number(fp.semi_formal?.pct || 0);
  const formalPct = Number(fp.formal?.pct || 0);
  const basisLabel =
    fp.basis === "calendar_and_outfits"
      ? "Based on logged outfits"
      : "Based on wardrobe baseline";

  let styleTakeaway = "Log a few daily outfits to reveal your true style lean.";
  const totalFormCount = (fp.casual?.count || 0) + (fp.semi_formal?.count || 0) + (fp.formal?.count || 0);
  if (totalFormCount > 0) {
    const domMap = {
      casual: { label: "Casual", pct: casualPct },
      semi_formal: { label: "Semi-Formal", pct: semiPct },
      formal: { label: "Formal", pct: formalPct },
    };
    const dom = domMap[fp.dominant];
    const basisPhrase = fp.basis === "calendar_and_outfits" ? "of logged looks" : "of your wardrobe";
    if (dom) {
      styleTakeaway = `You lean ${dom.label} (${dom.pct}% ${basisPhrase}).`;
    } else {
      styleTakeaway = `Your style is balanced across formality levels (${casualPct}% Casual, ${semiPct}% Semi-Formal, ${formalPct}% Formal).`;
    }
  }

  const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
  const favorites = Array.isArray(insights.favoriteOutfits) ? insights.favoriteOutfits.slice(0, 5) : [];
  const goToColors = Array.isArray(insights.goToColors) ? insights.goToColors.slice(0, 6) : [];
  const maxColorPct = Math.max(1, ...goToColors.map((c) => Number(c.pct || 0)));

  const favRowsHtml = favorites.length
    ? favorites
        .map((fav) => {
          const thumbs = (fav.itemIds || [])
            .map((id) => byId.get(id))
            .filter(Boolean)
            .slice(0, 4);
          const lastStr = fav.lastDate ? formatReadableDate(fav.lastDate) : "";
          return `
            <div class="stats-fav-row">
              <div class="stats-fav-main">
                ${
                  thumbs.length
                    ? `<div class="stats-fav-thumbs">${thumbs
                        .map((it) => `<img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" />`)
                        .join("")}</div>`
                    : ""
                }
                <div class="stats-fav-meta">
                  <strong>${esc(fav.name || "Outfit")}</strong>
                  <span>${Number(fav.count || 0)}× logged${fav.formalityLabel ? ` · ${esc(fav.formalityLabel)}` : ""}${lastStr ? ` · Last: ${esc(lastStr)}` : ""}</span>
                </div>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" data-stat-log-favorite-key="${esc(fav.key || "")}">Log Again</button>
            </div>
          `;
        })
        .join("")
    : `<p class="muted" style="margin:0;font-size:0.86rem;">No repeated outfits logged yet. Click <strong>📅 Log</strong> on any outfit or open the Outfit Calendar to track your rotation.</p>`;

  const colorRowsHtml = goToColors.length
    ? goToColors
        .map((c) => {
          const wPct = Math.min(100, Math.round((Number(c.pct || 0) / maxColorPct) * 100));
          const safeHex = c.hex === "#FAFAFA" || c.hex === "#F5F0E6" ? "#A8A29E" : c.hex || "#3F3F46";
          return `
            <div class="stat-bar-row">
              <div class="stat-bar-top">
                <span class="stat-bar-label">
                  <span class="swatch-mini" style="background:${esc(c.hex || "#3F3F46")}"></span>
                  ${esc(c.name || "Color")}
                </span>
                <span class="stat-bar-count">${Number(c.count || 0)}× · ${Number(c.pct || 0)}%</span>
              </div>
              <div class="stat-bar-track">
                <div class="stat-bar-fill neutral-fill" style="width:${wPct}%;background:${esc(safeHex)}"></div>
              </div>
            </div>
          `;
        })
        .join("")
    : `<p class="muted" style="margin:0;font-size:0.86rem;">Log outfits to see your most-worn outfit color palette.</p>`;

  return `
    <section class="stats-habits-section" aria-label="Outfit and style habits">
      <div class="stats-habits-head">
        <div>
          <h3>Outfit &amp; Style Habits</h3>
          <p>Patterns from your Outfit Calendar and favorite repeats.</p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-view-jump="calendar">Open Outfit Calendar →</button>
      </div>

      <div class="stats-habits-kpi-grid">
        <div class="kpi-card">
          <span class="kpi-label">Logged Outfits</span>
          <strong class="kpi-value">${Number(insights.totalLogs || 0)}</strong>
          <span class="kpi-sub">${insights.mostRepeatedOutfit ? `Top: ${esc(insights.mostRepeatedOutfit.name)} (${insights.mostRepeatedOutfit.count}×)` : "Start logging daily looks"}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">This Month</span>
          <strong class="kpi-value">${Number(insights.activeMonthLogs || 0)}</strong>
          <span class="kpi-sub">${Number(insights.calendarCoveragePct || 0)}% of ${esc(formatMonthLabel(Number(activeYearMonth.slice(0, 4)), Number(activeYearMonth.slice(5, 7))))} logged</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Unique Outfits</span>
          <strong class="kpi-value">${Number(insights.uniqueOutfitsLogged || 0)}</strong>
          <span class="kpi-sub">${insights.unmatchedDetectedCount ? `${insights.unmatchedDetectedCount} unmatched item${insights.unmatchedDetectedCount === 1 ? "" : "s"} spotted` : "All matched pieces tracked"}</span>
        </div>
      </div>

      <div class="stats-grid-2">
        <div class="card stats-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <h3>Style Lean (Formality Preference)</h3>
            <span class="source-pill">${esc(basisLabel)}</span>
          </div>
          <div class="stats-habits-bar" role="img" aria-label="Casual ${casualPct}%, Semi-Formal ${semiPct}%, Formal ${formalPct}%">
            <div class="stats-habits-seg is-casual" style="width:${casualPct}%"></div>
            <div class="stats-habits-seg is-semi" style="width:${semiPct}%"></div>
            <div class="stats-habits-seg is-formal" style="width:${formalPct}%"></div>
          </div>
          <div class="stats-habits-legend">
            <div class="stats-habits-legend-item">
              <span class="stats-habits-legend-label"><span class="stats-habits-legend-dot is-casual"></span>Casual</span>
              <strong>${casualPct}% <span class="muted">(${fp.casual?.count || 0})</span></strong>
            </div>
            <div class="stats-habits-legend-item">
              <span class="stats-habits-legend-label"><span class="stats-habits-legend-dot is-semi"></span>Semi-Formal</span>
              <strong>${semiPct}% <span class="muted">(${fp.semi_formal?.count || 0})</span></strong>
            </div>
            <div class="stats-habits-legend-item">
              <span class="stats-habits-legend-label"><span class="stats-habits-legend-dot is-formal"></span>Formal</span>
              <strong>${formalPct}% <span class="muted">(${fp.formal?.count || 0})</span></strong>
            </div>
          </div>
          <p class="stats-habits-takeaway">${esc(styleTakeaway)}</p>
        </div>

        <div class="card stats-card">
          <h3>Go-To Outfit Colors</h3>
          <p class="stats-card-sub">Top colors appearing across your logged outfits.</p>
          <div class="stats-goto-colors">${colorRowsHtml}</div>
        </div>
      </div>

      <div class="card stats-card">
        <h3>Favorite / Most-Repeated Outfits</h3>
        <p class="stats-card-sub">Your most frequently worn combinations from the calendar.</p>
        <div class="stats-favorites-list">${favRowsHtml}</div>
      </div>
    </section>
  `;
}

function sampleRegionHex(pixels, size, x0f, x1f, y0f, y1f) {
  const x0 = Math.max(0, Math.floor(size * x0f));
  const x1 = Math.min(size, Math.ceil(size * x1f));
  const y0 = Math.max(0, Math.floor(size * y0f));
  const y1 = Math.min(size, Math.ceil(size * y1f));
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * size + x) * 4;
      if (pixels[idx + 3] < 120) continue;
      rSum += pixels[idx];
      gSum += pixels[idx + 1];
      bSum += pixels[idx + 2];
      count += 1;
    }
  }
  return count ? rgbToHex(rSum / count, gSum / count, bSum / count) : "#3F3F46";
}

function extractOutfitColorBands(sourceCanvas) {
  const size = 48;
  const mini = document.createElement("canvas");
  mini.width = size;
  mini.height = size;
  const mctx = mini.getContext("2d");
  mctx.drawImage(sourceCanvas, 0, 0, size, size);
  const pixels = mctx.getImageData(0, 0, size, size).data;

  // Approximate outfit regions on a portrait/mirror photo
  const topHex = sampleRegionHex(pixels, size, 0.28, 0.72, 0.16, 0.44);
  const bottomHex = sampleRegionHex(pixels, size, 0.28, 0.72, 0.46, 0.78);
  const shoesHex = sampleRegionHex(pixels, size, 0.24, 0.76, 0.80, 0.96);

  // Side edges averaged for potential outerwear layer
  let or = 0, og = 0, ob = 0, oc = 0;
  for (let y = Math.floor(size * 0.18); y < Math.ceil(size * 0.56); y++) {
    for (let x = 0; x < size; x++) {
      if (x >= Math.floor(size * 0.24) && x < Math.ceil(size * 0.76)) continue;
      const idx = (y * size + x) * 4;
      if (pixels[idx + 3] < 120) continue;
      or += pixels[idx];
      og += pixels[idx + 1];
      ob += pixels[idx + 2];
      oc += 1;
    }
  }
  const outerwearHex = oc ? rgbToHex(or / oc, og / oc, ob / oc) : topHex;
  return {
    top_hex: topHex,
    bottom_hex: bottomHex,
    shoes_hex: shoesHex,
    outerwear_hex: outerwearHex,
  };
}

function processOutfitScanFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read outfit photo."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Unsupported image format."));
      img.onload = () => {
        const maxDim = 720;
        let w = img.naturalWidth || 600;
        let h = img.naturalHeight || 600;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        resolve({
          imageData: canvas.toDataURL("image/jpeg", 0.80),
          colorBands: extractOutfitColorBands(canvas),
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function logOutfitToDate({
  date = todayPlainDateStr(),
  outfitId = "",
  outfitName = "Logged Outfit",
  itemIds = [],
  formality = "casual",
  photoData = "",
  matchedSource = "",
  unmatchedItems = [],
  notes = "",
} = {}) {
  const cleanDate = parsePlainDate(date) ? date : todayPlainDateStr();
  const cleanName = String(outfitName || "Logged Outfit").trim() || "Logged Outfit";
  const cleanFormality = ["casual", "semi_formal", "formal"].includes(formality) ? formality : "casual";
  const entry = {
    id: uid(),
    date: cleanDate,
    outfit_id: outfitId || "",
    name: cleanName,
    item_ids: Array.isArray(itemIds) ? Array.from(new Set(itemIds.filter(Boolean))) : [],
    formality_estimate: cleanFormality,
    photo_data: photoData || "",
    matched_source: matchedSource || "",
    unmatched_items: Array.isArray(unmatchedItems) ? unmatchedItems : [],
    notes: String(notes || "").trim(),
    created_at: new Date().toISOString(),
  };
  await persistCalendarLog(entry);
  state.calendarSelectedDate = cleanDate;
  const parsed = parsePlainDate(cleanDate);
  if (parsed) {
    state.calendarYear = parsed.year;
    state.calendarMonth = parsed.month;
  }
  renderCalendarView();
  renderStats();
  renderSavedOutfits();
  return entry;
}

function renderCalendarView() {
  const grid = $("#calendar-month-grid");
  if (!grid) return;
  const todayStr = todayPlainDateStr();
  if (!state.calendarSelectedDate || !parsePlainDate(state.calendarSelectedDate)) {
    state.calendarSelectedDate = todayStr;
  }
  if (!state.calendarYear || !state.calendarMonth) {
    const p = parsePlainDate(state.calendarSelectedDate) || parsePlainDate(todayStr);
    state.calendarYear = p.year;
    state.calendarMonth = p.month;
  }
  renderCalendarMonthGrid(todayStr);
  renderCalendarDayPanel();
}

function renderCalendarMonthGrid(todayStr = todayPlainDateStr()) {
  const labelEl = $("#calendar-month-label");
  const gridEl = $("#calendar-month-grid");
  if (!labelEl || !gridEl) return;

  labelEl.textContent = formatMonthLabel(state.calendarYear, state.calendarMonth);

  const logsByDate = new Map();
  for (const log of state.calendarLogs || []) {
    if (!log?.date) continue;
    const list = logsByDate.get(log.date) || [];
    list.push(log);
    logsByDate.set(log.date, list);
  }
  const byItemId = new Map(state.wardrobe.map((i) => [i.id, i]));
  const cells = buildMonthGrid(state.calendarYear, state.calendarMonth, todayStr);

  gridEl.innerHTML = cells
    .map((cell) => {
      const dayLogs = logsByDate.get(cell.dateStr) || [];
      const isSelected = cell.dateStr === state.calendarSelectedDate;
      const cls = [
        "calendar-cell",
        cell.inMonth ? "" : "is-outside",
        cell.isToday ? "is-today" : "",
        isSelected ? "is-selected" : "",
      ]
        .filter(Boolean)
        .join(" ");

      const thumbs = [];
      for (const lg of dayLogs) {
        if (lg.photo_data && thumbs.length < 2) {
          thumbs.push({ src: lg.photo_data, alt: lg.name || lg.outfit_name || "Outfit photo" });
        }
        for (const id of lg.item_ids || []) {
          if (thumbs.length >= 2) break;
          const it = byItemId.get(id);
          if (it?.image_data) thumbs.push({ src: it.image_data, alt: it.name });
        }
        if (thumbs.length >= 2) break;
      }

      const firstLabel = dayLogs[0]?.name || dayLogs[0]?.outfit_name || "";
      return `
        <button type="button" class="${cls}" data-cal-date="${esc(cell.dateStr)}" role="gridcell" aria-selected="${isSelected ? "true" : "false"}" aria-label="${esc(formatReadableDate(cell.dateStr))}${dayLogs.length ? `, ${dayLogs.length} outfit${dayLogs.length === 1 ? "" : "s"} logged` : ""}">
          <div class="calendar-cell-top">
            <span class="calendar-day-num">${cell.day}</span>
            ${dayLogs.length ? `<span class="calendar-count-dot">${dayLogs.length}</span>` : ""}
          </div>
          ${
            thumbs.length
              ? `<div class="calendar-cell-thumbs">${thumbs
                  .map((t) => `<img src="${esc(t.src)}" alt="${esc(t.alt)}" />`)
                  .join("")}</div>`
              : firstLabel
              ? `<span class="calendar-cell-label">${esc(firstLabel)}</span>`
              : ""
          }
        </button>
      `;
    })
    .join("");
}

function renderCalendarDayPanel() {
  const dateLabel = $("#calendar-selected-date-label");
  const dateSub = $("#calendar-selected-date-sub");
  const logsEl = $("#calendar-day-logs");
  if (!dateLabel || !dateSub || !logsEl) return;

  const selDate = state.calendarSelectedDate || todayPlainDateStr();
  const dayLogs = (state.calendarLogs || []).filter((l) => l.date === selDate);
  dateLabel.textContent = formatReadableDate(selDate);
  dateSub.textContent = `${dayLogs.length} outfit${dayLogs.length === 1 ? "" : "s"} logged`;

  const byItemId = new Map(state.wardrobe.map((i) => [i.id, i]));
  if (!dayLogs.length) {
    logsEl.innerHTML = `<div class="calendar-log-empty">Nothing logged for this date yet. Choose a mode below to add one!</div>`;
  } else {
    logsEl.innerHTML = dayLogs
      .map((lg) => {
        const matchedItems = (lg.item_ids || []).map((id) => byItemId.get(id)).filter(Boolean);
        const unmatchedCount = Array.isArray(lg.unmatched_items) ? lg.unmatched_items.length : 0;
        const formLbl = formalityDisplayLabel(lg.formality_estimate || lg.formality);
        const logTitle = lg.name || lg.outfit_name || "Logged Outfit";
        const thumbHtml = [
          lg.photo_data ? `<img src="${esc(lg.photo_data)}" alt="Scanned outfit photo" />` : "",
          ...matchedItems
            .slice(0, lg.photo_data ? 3 : 4)
            .map((it) => `<img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" title="${esc(it.name)}" />`),
        ]
          .filter(Boolean)
          .join("");
        return `
          <article class="calendar-log-card">
            <div class="calendar-log-head">
              <div>
                <strong>${esc(logTitle)}</strong>
                <div class="tag-row" style="margin-top:4px;">
                  <span class="mini-tag">${esc(formLbl)}</span>
                  ${matchedItems.length ? `<span class="mini-tag">${matchedItems.length} matched</span>` : ""}
                  ${unmatchedCount ? `<span class="mini-tag">${unmatchedCount} not in closet</span>` : ""}
                  ${lg.matched_source ? `<span class="mini-tag">${esc(lg.matched_source === "local" ? "Local Match" : lg.matched_source.toUpperCase())}</span>` : ""}
                </div>
              </div>
              <button type="button" class="btn btn-danger btn-sm" data-cal-delete-log="${esc(lg.id)}" aria-label="Delete logged outfit">Delete</button>
            </div>
            ${thumbHtml ? `<div class="calendar-log-thumbs">${thumbHtml}</div>` : ""}
            ${lg.notes ? `<p class="calendar-log-notes">${esc(lg.notes)}</p>` : ""}
          </article>
        `;
      })
      .join("");
  }

  // Sync mode tabs & visible composer panel
  const mode = ["saved", "custom", "scan"].includes(state.calendarMode) ? state.calendarMode : "saved";
  state.calendarMode = mode;
  $$("#calendar-mode-tabs .pill").forEach((pill) => {
    const active = pill.dataset.calMode === mode;
    pill.classList.toggle("active", active);
    pill.setAttribute("aria-selected", active ? "true" : "false");
  });
  $("#calendar-mode-saved")?.classList.toggle("hidden", mode !== "saved");
  $("#calendar-mode-custom")?.classList.toggle("hidden", mode !== "custom");
  $("#calendar-mode-scan")?.classList.toggle("hidden", mode !== "scan");

  renderCalendarSavedComposer();
  renderCalendarCustomComposer();
  renderCalendarScanComposer();
}

function renderCalendarSavedComposer() {
  const emptyEl = $("#calendar-saved-empty");
  const formEl = $("#calendar-saved-form");
  const selEl = $("#calendar-saved-select");
  const previewEl = $("#calendar-saved-preview");
  if (!emptyEl || !formEl || !selEl || !previewEl) return;

  if (!state.outfits.length) {
    emptyEl.classList.remove("hidden");
    formEl.classList.add("hidden");
    return;
  }
  emptyEl.classList.add("hidden");
  formEl.classList.remove("hidden");

  const prevVal = selEl.value;
  selEl.innerHTML = state.outfits
    .map(
      (o) =>
        `<option value="${esc(o.id)}">${esc(o.name)}${o.occasion ? ` · ${esc(o.occasion)}` : ""}</option>`
    )
    .join("");
  if (prevVal && state.outfits.some((o) => o.id === prevVal)) {
    selEl.value = prevVal;
  }
  const chosen = state.outfits.find((o) => o.id === selEl.value) || state.outfits[0];
  const thumbs = getOutfitItemObjects(chosen?.item_ids || []).slice(0, 4);
  previewEl.innerHTML = thumbs
    .map((it) => `<img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" title="${esc(it.name)}" />`)
    .join("");
}

function renderCalendarCustomComposer() {
  const countEl = $("#calendar-custom-count");
  const pickerEl = $("#calendar-piece-picker");
  if (!countEl || !pickerEl) return;

  const selectedSet = new Set(state.calendarCustomSelectedIds || []);
  countEl.textContent = String(selectedSet.size);

  const q = String(state.calendarCustomSearch || "").trim().toLowerCase();
  const filtered = state.wardrobe.filter((it) => {
    if (!q) return true;
    const hay = `${it.name || ""} ${it.category || ""} ${it.subcategory || ""} ${it.primary_color || ""} ${it.brand || ""}`.toLowerCase();
    return hay.includes(q);
  });

  if (!filtered.length) {
    pickerEl.innerHTML = `<p class="muted" style="grid-column:1 / -1;margin:8px;font-size:0.8rem;text-align:center;">No wardrobe pieces match "${esc(q)}".</p>`;
    return;
  }

  pickerEl.innerHTML = filtered
    .map((it) => {
      const picked = selectedSet.has(it.id);
      return `
        <button type="button" class="calendar-piece-opt${picked ? " is-picked" : ""}" data-cal-toggle-piece="${esc(it.id)}" aria-pressed="${picked ? "true" : "false"}" title="${esc(it.name)}">
          <img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" />
          <span>${picked ? "✓ " : ""}${esc(it.name)}</span>
        </button>
      `;
    })
    .join("");
}

function renderCalendarScanComposer() {
  const previewWrap = $("#calendar-scan-preview-wrap");
  const previewImg = $("#calendar-scan-preview-img");
  const sourcePill = $("#calendar-scan-source-pill");
  const statusEl = $("#calendar-scan-status");
  const warningEl = $("#calendar-scan-warning");
  const resultsEl = $("#calendar-scan-results");
  const matchedEl = $("#calendar-scan-matched");
  const matchedCountEl = $("#calendar-matched-count");
  const unmatchedSection = $("#calendar-unmatched-section");
  const unmatchedEl = $("#calendar-scan-unmatched");
  const unmatchedCountEl = $("#calendar-unmatched-count");
  if (!previewWrap || !resultsEl) return;

  const sc = state.calendarScanState;
  if (!sc) {
    previewWrap.classList.add("hidden");
    resultsEl.classList.add("hidden");
    return;
  }

  previewWrap.classList.remove("hidden");
  previewImg.src = sc.imageData || WARDROBE_PLACEHOLDER_IMG;
  const isScanError = sc.source === "error";
  sourcePill.textContent = sc.loading
    ? "Matching..."
    : isScanError
    ? "Scan Failed"
    : sc.source === "local"
    ? "Local Color-Band Match"
    : sc.source
    ? `${sc.source.toUpperCase()} Vision Match`
    : "Ready";
  sourcePill.classList.toggle("is-error", !sc.loading && isScanError);
  statusEl.textContent = sc.loading
    ? "Scanning outfit photo against your wardrobe..."
    : sc.matchedItems.length
    ? `Found ${sc.matchedItems.length} possible match${sc.matchedItems.length === 1 ? "" : "es"} in your closet.`
    : "No direct matches found — check items below or add new pieces.";

  if (sc.aiWarning) {
    warningEl.textContent = sc.aiWarning;
    warningEl.classList.remove("hidden");
  } else {
    warningEl.classList.add("hidden");
  }

  if (sc.loading) {
    resultsEl.classList.add("hidden");
    return;
  }

  resultsEl.classList.remove("hidden");
  const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
  const selectedSet = new Set(sc.selectedItemIds || []);
  matchedCountEl.textContent = String(selectedSet.size);

  if (!sc.matchedItems.length) {
    matchedEl.innerHTML = `<p class="muted" style="margin:0;font-size:0.82rem;">No matching pieces found in your wardrobe.</p>`;
  } else {
    matchedEl.innerHTML = sc.matchedItems
      .map((m) => {
        const it = byId.get(m.item_id);
        if (!it) return "";
        const checked = selectedSet.has(m.item_id);
        const pctConf = Number.isFinite(Number(m.confidence))
          ? ` · ${Math.round(Number(m.confidence) <= 1 ? Number(m.confidence) * 100 : Number(m.confidence))}%`
          : "";
        return `
          <label class="calendar-match-row">
            <input type="checkbox" data-cal-scan-toggle="${esc(m.item_id)}" ${checked ? "checked" : ""} />
            <img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" />
            <div class="calendar-match-meta">
              <strong>${esc(it.name)}</strong>
              <small>${esc(m.role || it.category || "Piece")}${esc(pctConf)}${m.reason ? ` — ${esc(m.reason)}` : ""}</small>
            </div>
          </label>
        `;
      })
      .join("");
  }

  const unmatched = Array.isArray(sc.unmatchedItems) ? sc.unmatchedItems : [];
  unmatchedCountEl.textContent = String(unmatched.length);
  unmatchedSection?.classList.toggle("hidden", unmatched.length === 0);
  unmatchedEl.innerHTML = unmatched
    .map((u) => {
      const swatchColor = /^#[0-9a-fA-F]{3,6}$/.test(String(u.color || ""))
        ? u.color
        : nearestFashionColor(u.color || "#9CA3AF")?.hex || "#9CA3AF";
      return `
        <div class="calendar-match-row">
          <span class="calendar-unmatched-swatch" style="background:${esc(swatchColor)}" title="${esc(u.color || "")}"></span>
          <div class="calendar-match-meta">
            <strong>${esc(u.description || u.role || "Unmatched piece")}</strong>
            <small>${esc([u.role, u.color, u.category].filter(Boolean).join(" · "))}</small>
          </div>
        </div>
      `;
    })
    .join("");
}

async function runOutfitPhotoMatch(file) {
  if (!file) return;
  try {
    const { imageData, colorBands } = await processOutfitScanFile(file);
    state.calendarScanState = {
      imageData,
      colorBands,
      loading: true,
      source: "",
      aiWarning: "",
      outfitName: "Scanned Outfit",
      formality: "casual",
      matchedItems: [],
      unmatchedItems: [],
      selectedItemIds: [],
    };
    renderCalendarScanComposer();

    const compactWardrobe = state.wardrobe.map((it) => ({
      id: it.id,
      name: it.name,
      category: it.category,
      subcategory: it.subcategory || "",
      brand: it.brand || "",
      primary_color: it.primary_color || "",
      primary_hex: it.primary_hex || "#3F3F46",
      colors: normalizeItemColors(it),
      formality: it.formality || 2,
      fabric: it.fabric || "",
      style_tags: Array.isArray(it.style_tags) ? it.style_tags : [],
    }));

    const aiPayload = getAiPayload();
    const res = await api("/api/match-outfit-photo", {
      method: "POST",
      body: JSON.stringify({
        image_data: imageData,
        wardrobe: compactWardrobe,
        color_bands: colorBands,
        ...aiPayload,
      }),
    });
    if (res?.quota) applyQuotaUpdate(res.quota);

    const matchedItems = Array.isArray(res?.matched_items) ? res.matched_items : [];
    const validIds = new Set(state.wardrobe.map((i) => i.id));
    const filteredMatches = matchedItems.filter((m) => m && validIds.has(m.item_id));
    const unmatchedItems = Array.isArray(res?.unmatched_items) ? res.unmatched_items : [];
    const formality = ["casual", "semi_formal", "formal"].includes(res?.formality_estimate)
      ? res.formality_estimate
      : "casual";
    const outfitName = String(res?.outfit_name || "Scanned Outfit").trim() || "Scanned Outfit";

    state.calendarScanState = {
      imageData,
      colorBands,
      loading: false,
      source: res?.source || "local",
      aiWarning: res?.ai_warning || "",
      outfitName,
      formality,
      matchedItems: filteredMatches,
      unmatchedItems,
      selectedItemIds: filteredMatches.map((m) => m.item_id),
    };
    if ($("#calendar-scan-name")) $("#calendar-scan-name").value = outfitName;
    if ($("#calendar-scan-formality")) $("#calendar-scan-formality").value = formality;
    if ($("#calendar-scan-notes")) $("#calendar-scan-notes").value = "";
    renderCalendarScanComposer();

    if (res?.quota_exceeded) {
      toast("Weekly AI scan cap reached — used Local Color-Band Match.", true);
    } else if (res?.free_tier_exhausted) {
      toast("Free Vision AI exhausted — used Local Color-Band Match.", true);
    } else {
      toast(`Matched ${filteredMatches.length} piece${filteredMatches.length === 1 ? "" : "s"} from your wardrobe!`);
    }
  } catch (err) {
    if (state.calendarScanState) {
      state.calendarScanState.loading = false;
      state.calendarScanState.source = "error";
      state.calendarScanState.aiWarning = err?.message || "Outfit photo scan failed.";
      renderCalendarScanComposer();
    }
    toast(err?.message || "Could not match outfit photo.", true);
  }
}

/* ---------- SAVED PIECE IDEAS (SHARED WISHLIST) ---------- */

function renderSavedPieceIdeas() {
  const listEl = $("#saved-ideas-list");
  const emptyEl = $("#saved-ideas-empty");
  const countEl = $("#saved-ideas-count");
  if (!listEl || !emptyEl || !countEl) return;
  const ideas = Array.isArray(state.settings.saved_piece_ideas) ? state.settings.saved_piece_ideas : [];
  countEl.textContent = String(ideas.length);
  emptyEl.classList.toggle("hidden", ideas.length > 0);
  listEl.classList.toggle("hidden", ideas.length === 0);
  if (!ideas.length) {
    listEl.innerHTML = "";
    return;
  }
  listEl.innerHTML = ideas
    .map((it) => {
      const firstLink = Array.isArray(it.shop_links) && it.shop_links.length ? it.shop_links[0] : null;
      const safeLinkUrl = firstLink ? getSafeHttpUrl(firstLink.url) : "";
      return `
        <article class="suggester-wishlist-item">
          <div class="suggester-wishlist-main">
            <div class="suggester-swatch-title">
              <div class="suggester-swatch" style="background:${esc(it.color_hex || "#556B2F")}"></div>
              <div>
                <strong>${esc(it.name)}</strong>
                <p class="muted" style="margin:2px 0 0;font-size:0.78rem;">${esc(it.category || "")} · ${esc(it.color_name || "")}${it.trend_tag ? ` · ${esc(it.trend_tag)}` : ""}${it.est_price ? ` · Est. ${esc(it.est_price)}` : ""}</p>
              </div>
            </div>
            ${it.why_it_fits ? `<p class="muted" style="margin:0;font-size:0.82rem;line-height:1.4;">${esc(it.why_it_fits)}</p>` : ""}
          </div>
          <div class="suggester-card-actions">
            ${safeLinkUrl ? `<a class="shop-link-pill" href="${esc(safeLinkUrl)}" target="_blank" rel="noopener noreferrer">${esc(firstLink.label || "Store Link")} ↗</a>` : ""}
            <button type="button" class="btn btn-sm btn-danger" data-remove-idea="${esc(it.id)}">Remove</button>
          </div>
        </article>
      `;
    })
    .join("");

  listEl.querySelectorAll("[data-remove-idea]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.removeIdea;
      state.settings.saved_piece_ideas = (state.settings.saved_piece_ideas || []).filter((x) => x.id !== id);
      await persistSettingsOnly();
      renderSavedPieceIdeas();
      toast("Removed piece idea.");
    });
  });
}

/* ---------- SHOP FIT CHECK ("WILL THIS MATCH MY CLOSET?") ---------- */

function createInitialShopCheckState(mode = "photo") {
  return {
    mode: mode === "link" ? "link" : "photo",
    photo: null,
    productUrl: "",
    productMeta: null,
    urlWarning: "",
    blockedNotice: "",
    loading: false,
    result: null,
    candidate: null,
    addedToWardrobe: false,
    savedToWishlist: false,
  };
}

function getSafeHttpUrl(raw) {
  const trimmed = String(raw || "").trim();
  if (!/^https?:\/\//i.test(trimmed)) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.href;
  } catch {
    return "";
  }
}

function compressStoreDataUrl(rawDataUrl, filename = "store-product.jpg") {
  if (!rawDataUrl || typeof rawDataUrl !== "string" || !rawDataUrl.startsWith("data:image/")) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(null);
    img.onload = () => {
      try {
        const maxDim = 720;
        let w = img.naturalWidth || 600;
        let h = img.naturalHeight || 600;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve({ dataUrl: rawDataUrl, scanDataUrl: rawDataUrl, dominantHex: "#3F3F46", secondaryHex: "", extractedHexes: ["#3F3F46"], filename });
          return;
        }
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.80);

        const sampleW = 64;
        const sampleH = 64;
        const mini = document.createElement("canvas");
        mini.width = sampleW;
        mini.height = sampleH;
        const mctx = mini.getContext("2d");
        mctx.drawImage(canvas, 0, 0, sampleW, sampleH);
        const pixels = mctx.getImageData(0, 0, sampleW, sampleH).data;
        const buckets = new Map();
        const x0 = Math.floor(sampleW * 0.22);
        const x1 = Math.floor(sampleW * 0.78);
        const y0 = Math.floor(sampleH * 0.18);
        const y1 = Math.floor(sampleH * 0.82);
        let totalSampled = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const idx = (y * sampleW + x) * 4;
            if (pixels[idx + 3] < 120) continue;
            totalSampled += 1;
            const r = pixels[idx];
            const g = pixels[idx + 1];
            const b = pixels[idx + 2];
            const key = `${Math.round(r / 28) * 28},${Math.round(g / 28) * 28},${Math.round(b / 28) * 28}`;
            const cur = buckets.get(key) || { count: 0, rSum: 0, gSum: 0, bSum: 0 };
            cur.count += 1;
            cur.rSum += r;
            cur.gSum += g;
            cur.bSum += b;
            buckets.set(key, cur);
          }
        }
        const sorted = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
        const extractedHexes = [];
        const minCount = Math.max(8, totalSampled * 0.11);
        for (const bucket of sorted) {
          const hx = rgbToHex(bucket.rSum / bucket.count, bucket.gSum / bucket.count, bucket.bSum / bucket.count);
          if (extractedHexes.length === 0) {
            extractedHexes.push(hx);
          } else if (
            bucket.count >= minCount &&
            extractedHexes.length < 4 &&
            extractedHexes.every((prev) => rgbDist(prev, hx) >= 52)
          ) {
            extractedHexes.push(hx);
          }
        }
        if (!extractedHexes.length) extractedHexes.push("#3F3F46");

        const scanMaxDim = 384;
        let sw = w;
        let sh = h;
        let scanDataUrl = dataUrl;
        if (sw > scanMaxDim || sh > scanMaxDim) {
          const scanScale = scanMaxDim / Math.max(sw, sh);
          sw = Math.max(1, Math.round(sw * scanScale));
          sh = Math.max(1, Math.round(sh * scanScale));
          const scanCanvas = document.createElement("canvas");
          scanCanvas.width = sw;
          scanCanvas.height = sh;
          const sctx = scanCanvas.getContext("2d");
          if (sctx) {
            sctx.drawImage(canvas, 0, 0, sw, sh);
            scanDataUrl = scanCanvas.toDataURL("image/jpeg", 0.78);
          }
        }

        resolve({
          dataUrl,
          scanDataUrl,
          dominantHex: extractedHexes[0],
          secondaryHex: extractedHexes[1] || "",
          extractedHexes,
          filename,
        });
      } catch {
        resolve({ dataUrl: rawDataUrl, scanDataUrl: rawDataUrl, dominantHex: "#3F3F46", secondaryHex: "", extractedHexes: ["#3F3F46"], filename });
      }
    };
    img.src = rawDataUrl;
  });
}

function setShopCheckMode(mode, { focusControl = false } = {}) {
  const nextMode = mode === "link" ? "link" : "photo";
  state.shopCheck.mode = nextMode;
  const isLink = nextMode === "link";

  const photoTab = $("#shopcheck-tab-photo");
  const linkTab = $("#shopcheck-tab-link");
  photoTab?.classList.toggle("active", !isLink);
  photoTab?.setAttribute("aria-selected", String(!isLink));
  photoTab?.setAttribute("tabindex", isLink ? "-1" : "0");
  linkTab?.classList.toggle("active", isLink);
  linkTab?.setAttribute("aria-selected", String(isLink));
  linkTab?.setAttribute("tabindex", isLink ? "0" : "-1");

  $("#shopcheck-panel-photo")?.classList.toggle("hidden", isLink);
  $("#shopcheck-panel-link")?.classList.toggle("hidden", !isLink);
  $("#shopcheck-run-btn")?.classList.toggle("hidden", isLink);

  if (!isLink) {
    state.shopCheck.blockedNotice = "";
    renderShopCheckBlockedNotice();
    clearShopCheckUrlError();
  }
  renderShopCheckPreview();

  if (focusControl) {
    if (isLink) {
      $("#shopcheck-url-input")?.focus();
    } else {
      $("#shopcheck-pick-btn")?.focus();
    }
  }
}

function showShopCheckUrlError(message) {
  const errEl = $("#shopcheck-url-error");
  const input = $("#shopcheck-url-input");
  if (errEl) {
    errEl.textContent = message;
    errEl.classList.remove("hidden");
  }
  input?.setAttribute("aria-invalid", "true");
}

function clearShopCheckUrlError() {
  const errEl = $("#shopcheck-url-error");
  const input = $("#shopcheck-url-input");
  if (errEl) {
    errEl.textContent = "";
    errEl.classList.add("hidden");
  }
  input?.removeAttribute("aria-invalid");
}

function renderShopCheckBlockedNotice() {
  const wrap = $("#shopcheck-blocked-notice");
  const msgEl = $("#shopcheck-blocked-msg");
  const msg = String(state.shopCheck.blockedNotice || "").trim();
  if (!wrap || !msgEl) return;
  if (!msg) {
    wrap.classList.add("hidden");
    msgEl.textContent = "";
    return;
  }
  msgEl.textContent = msg;
  wrap.classList.remove("hidden");
}

function syncShopCheckScanStatus() {
  const statusEl = $("#shopcheck-scan-status");
  const modePill = $("#shopcheck-mode-pill");
  const activeTxt = getActiveTextProvider();
  const hasPersonalText = Boolean(activeTxt.key);
  const usingOwnerText = isUsingOwnerKeyForText();
  const unlimitedAi = hasUnlimitedAiAccess();
  const scanLimitCfg = Number(state.serverConfig?.owner_weekly_scan_limit ?? 100);

  let pillText = "Local Smart Scan ($0)";
  let statusHtml = `<span class="shopcheck-status-dot" aria-hidden="true"></span><span><strong>Scan mode:</strong> Local Smart Scan ($0) · instant color &amp; category rules on-device.</span>`;

  if (hasPersonalText) {
    pillText = `AI Vision (${activeTxt.label} BYOK)`;
    statusHtml = `<span class="shopcheck-status-dot is-ai" aria-hidden="true"></span><span><strong>Scan mode:</strong> AI Vision (BYOK · ${esc(activeTxt.label)}, zero site throttling).</span>`;
  } else if (usingOwnerText) {
    pillText = "AI Vision ($0 Free Key)";
    const capNote = unlimitedAi ? "Admin Unlimited" : `${scanLimitCfg} scans/wk cap`;
    statusHtml = `<span class="shopcheck-status-dot is-ai" aria-hidden="true"></span><span><strong>Scan mode:</strong> AI Vision ($0 Free Vision Key · ${esc(capNote)}).</span>`;
  }

  if (modePill) {
    modePill.textContent = pillText;
  }
  if (statusEl) {
    statusEl.innerHTML = statusHtml;
  }
}

function getCandidatePrimaryHex(candidate, fallbackHex = "#3F3F46") {
  const rawList = [
    candidate?.color_hex,
    candidate?.primary_hex,
    Array.isArray(candidate?.colors) && candidate.colors.length
      ? typeof candidate.colors[0] === "string"
        ? candidate.colors[0]
        : candidate.colors[0]?.hex
      : "",
    fallbackHex,
  ];
  for (const val of rawList) {
    const clean = String(val || "").trim().toUpperCase();
    if (/^#[0-9A-F]{6}$/.test(clean)) return clean;
  }
  return "#3F3F46";
}

function formatShopCheckSourceLabel(source) {
  const s = String(source || "").toLowerCase();
  if (s.includes("gemini")) return "Gemini AI Vision";
  if (s.includes("openai")) return "OpenAI AI Vision";
  if (s.includes("claude")) return "Claude AI Vision";
  if (s === "override") return "Manual Edit ($0)";
  if (s.includes("url") || s.includes("link")) return "Store Link Scan ($0)";
  return "Local Smart Scan ($0)";
}

function renderShopCheckPreview() {
  const sc = state.shopCheck;
  const dropzone = $("#shopcheck-dropzone");
  const emptyWrap = $("#shopcheck-dropzone-empty");
  const previewWrap = $("#shopcheck-preview-wrap");
  const previewImg = $("#shopcheck-preview-img");
  const filenameEl = $("#shopcheck-preview-filename");
  const colorsEl = $("#shopcheck-preview-colors");
  const runBtn = $("#shopcheck-run-btn");

  const hasPhoto = Boolean(sc?.photo?.dataUrl);
  dropzone?.classList.toggle("has-photo", hasPhoto);
  emptyWrap?.classList.toggle("hidden", hasPhoto);
  previewWrap?.classList.toggle("hidden", !hasPhoto);

  if (hasPhoto) {
    if (previewImg) previewImg.src = sc.photo.dataUrl;
    if (filenameEl) filenameEl.textContent = sc.photo.filename || "Store Photo Ready";
    if (colorsEl) {
      const hexes = Array.isArray(sc.photo.extractedHexes) && sc.photo.extractedHexes.length
        ? sc.photo.extractedHexes.slice(0, 3)
        : [sc.photo.dominantHex || "#3F3F46"];
      colorsEl.innerHTML = hexes
        .map((hx) => {
          const nearest = nearestFashionColor(hx);
          return `<span class="shopcheck-color-chip"><span class="swatch-mini" style="background:${esc(hx)}"></span>${esc(nearest.name)}</span>`;
        })
        .join("");
    }
  } else {
    if (previewImg) previewImg.removeAttribute("src");
    if (colorsEl) colorsEl.innerHTML = "";
  }

  if (runBtn) {
    runBtn.disabled = !hasPhoto || Boolean(sc.loading);
    runBtn.textContent = sc.loading ? "Checking Closet Match..." : "Check Closet Match";
  }

  const urlBtn = $("#shopcheck-url-btn");
  if (urlBtn) {
    urlBtn.disabled = Boolean(sc.loading);
    urlBtn.textContent = sc.loading ? "Checking Store Link..." : "Check Store Link";
  }
}

async function handleShopCheckFile(file) {
  if (!file) return;
  if (!file.type || !file.type.startsWith("image/")) {
    toast("Please choose an image file (JPG, PNG, WebP, or HEIC).", true);
    return;
  }
  try {
    const processed = await processImageFile(file);
    state.shopCheck = {
      ...createInitialShopCheckState("photo"),
      photo: processed,
    };
    setShopCheckMode("photo");
    renderShopCheckPreview();
    $("#shopcheck-results")?.classList.add("hidden");
    $("#shopcheck-empty-placeholder")?.classList.remove("hidden");
  } catch (err) {
    toast(err?.message || "Could not load store photo.", true);
  }
}

function buildLightWardrobePayload() {
  return state.wardrobe.map(
    ({ image_data, back_image_data, original_image_data, original_back_image_data, ...meta }) => meta
  );
}

function buildCandidateOverrideFromForm() {
  const sc = state.shopCheck;
  const base = sc.candidate || {};
  const name = ($("#shopcheck-edit-name")?.value || "").trim() || base.name || "Store Piece";
  const category = $("#shopcheck-edit-category")?.value || base.category || "tops";
  const hexRaw = ($("#shopcheck-edit-color")?.value || getCandidatePrimaryHex(base, sc.photo?.dominantHex)).toUpperCase();
  const colorHex = /^#[0-9A-F]{6}$/.test(hexRaw) ? hexRaw : "#3F3F46";
  const primaryColor = nearestFashionColor(colorHex).name;
  const categoryChanged = Boolean(base.category && base.category !== category);
  const subcategory = categoryChanged
    ? getSubcategoriesForCategory(category)[0] || "Everyday Piece"
    : base.subcategory || getSubcategoriesForCategory(category)[0] || "Everyday Piece";
  const prevColors = normalizeItemColors({ ...base, primary_hex: colorHex });
  const secondaryColors = prevColors.filter((c) => c.hex.toUpperCase() !== colorHex).slice(0, 2);
  const colors = [{ hex: colorHex, name: primaryColor }, ...secondaryColors];

  return {
    ...base,
    id: "__shop_candidate__",
    name,
    category,
    subcategory,
    primary_color: primaryColor,
    color_hex: colorHex,
    primary_hex: colorHex,
    colors,
    fabric: base.fabric || getDefaultMaterial(category),
    fit: categoryUsesFit(category) ? (base.fit || "Regular") : "",
  };
}

async function runShopFitCheck({ useOverride = false } = {}) {
  const sc = state.shopCheck;
  const isLinkMode = !useOverride && sc.mode === "link";
  const rawUrl = ($("#shopcheck-url-input")?.value || "").trim();

  clearShopCheckUrlError();
  sc.blockedNotice = "";
  renderShopCheckBlockedNotice();

  if (useOverride) {
    if (!sc.photo?.dataUrl && !sc.candidate && !sc.result) {
      toast("Scan a store photo or store link first.", true);
      return;
    }
  } else if (isLinkMode) {
    const safeUrl = getSafeHttpUrl(rawUrl);
    if (!safeUrl) {
      showShopCheckUrlError("Please enter a valid public https:// product URL.");
      $("#shopcheck-url-input")?.focus();
      return;
    }
  } else if (!sc.photo?.dataUrl) {
    toast("Take or choose a store photo first.", true);
    $("#shopcheck-pick-btn")?.focus();
    return;
  }

  sc.loading = true;
  renderShopCheckPreview();
  const recheckBtn = $("#shopcheck-recheck-btn");
  if (recheckBtn) {
    recheckBtn.disabled = true;
    if (useOverride) recheckBtn.textContent = "Re-checking...";
  }

  try {
    const occasion = ($("#shopcheck-occasion")?.value || "").trim();
    const hint = ($("#shopcheck-hint")?.value || "").trim();
    const userCategory = ($("#shopcheck-category")?.value || "").trim();
    const trend = $("#trend-select")?.value || "balanced";

    const payload = {
      wardrobe: buildLightWardrobePayload(),
      user_category: userCategory || undefined,
      hint: hint || undefined,
      occasion: occasion || undefined,
      trend,
    };

    if (useOverride) {
      if (sc.photo?.scanDataUrl || sc.photo?.dataUrl) {
        payload.image_data = sc.photo.scanDataUrl || sc.photo.dataUrl;
      }
      if (sc.productMeta?.url) {
        payload.product_url = sc.productMeta.url;
      }
      payload.candidate_override = buildCandidateOverrideFromForm();
    } else if (isLinkMode) {
      payload.product_url = rawUrl;
      Object.assign(payload, getAiPayload(), getAboutMeAiFields({ includePhoto: false }));
    } else {
      payload.image_data = sc.photo.scanDataUrl || sc.photo.dataUrl;
      payload.filename = sc.photo.filename || undefined;
      payload.dominant_hex = sc.photo.dominantHex || undefined;
      payload.secondary_hex = sc.photo.secondaryHex || undefined;
      payload.extracted_hexes = sc.photo.extractedHexes || undefined;
      Object.assign(payload, getAiPayload(), getAboutMeAiFields({ includePhoto: false }));
    }

    const res = await api("/api/shop-fit-check", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    if (res?.quota) {
      applyQuotaUpdate(res.quota);
    }

    if (res?.blocked_by_store) {
      sc.result = null;
      sc.candidate = null;
      sc.productMeta = null;
      sc.urlWarning = "";
      sc.blockedNotice =
        res.error ||
        "This store blocks automated link previews. Take a quick screenshot or save the product image and upload it in the Photo tab instead.";
      $("#shopcheck-results")?.classList.add("hidden");
      $("#shopcheck-empty-placeholder")?.classList.remove("hidden");
      renderShopCheckBlockedNotice();
      $("#shopcheck-switch-photo-btn")?.focus();
      return;
    }

    if (isLinkMode) {
      sc.productUrl = rawUrl;
      sc.productMeta = res?.product_meta && typeof res.product_meta === "object" ? res.product_meta : { url: rawUrl };
      sc.urlWarning = String(res?.url_warning || "").trim();
      if (res?.product_meta?.image_data) {
        const compressed = await compressStoreDataUrl(
          res.product_meta.image_data,
          res.product_meta.title || "store-product.jpg"
        );
        sc.photo = compressed;
      } else {
        sc.photo = null;
      }
    } else if (!useOverride) {
      sc.productUrl = "";
      sc.productMeta = null;
      sc.urlWarning = "";
    }

    sc.result = res;
    sc.candidate = res?.candidate || (useOverride ? payload.candidate_override : null);
    sc.addedToWardrobe = false;
    sc.savedToWishlist = false;

    renderShopCheckPreview();
    renderShopCheckResults();
    $("#shopcheck-results")?.scrollIntoView({ behavior: "smooth", block: "start" });

    if (res?.quota_exceeded) {
      toast("Weekly AI scan cap reached — used Local Smart Scan.", true);
    } else if (res?.free_tier_exhausted) {
      toast("Free Vision AI exhausted — used Local Smart Scan.", true);
    } else if (useOverride) {
      toast("Updated matching outfits ($0 — no AI tokens used).");
    }
  } catch (err) {
    const errMsg = err?.message || "Could not check closet match.";
    if (isLinkMode) {
      showShopCheckUrlError(errMsg);
      $("#shopcheck-url-input")?.focus();
    }
    toast(errMsg, true);
  } finally {
    sc.loading = false;
    renderShopCheckPreview();
    if (recheckBtn) {
      recheckBtn.disabled = false;
      recheckBtn.textContent = "Re-check Outfits ($0)";
    }
  }
}

function renderShopCheckResults() {
  const sc = state.shopCheck;
  const resultsEl = $("#shopcheck-results");
  const placeholderEl = $("#shopcheck-empty-placeholder");
  if (!resultsEl) return;
  const res = sc.result;
  if (!res) {
    resultsEl.classList.add("hidden");
    placeholderEl?.classList.remove("hidden");
    return;
  }

  resultsEl.classList.remove("hidden");
  placeholderEl?.classList.add("hidden");
  const wardrobeById = new Map(state.wardrobe.map((item) => [item.id, item]));
  const candidate = sc.candidate || res.candidate || {};
  const candHex = getCandidatePrimaryHex(candidate, sc.photo?.dominantHex);
  const candColorName = candidate.primary_color || nearestFashionColor(candHex).name;
  const verdict = res.verdict || {};
  const validLevels = new Set(["strong", "good", "mixed", "low", "empty"]);
  const level = validLevels.has(verdict.level) ? verdict.level : "mixed";
  const levelMeta = {
    strong: { icon: "★", fallbackTitle: "Strong Closet Match" },
    good: { icon: "✓", fallbackTitle: "Good Match" },
    mixed: { icon: "◐", fallbackTitle: "Selective Match" },
    low: { icon: "!", fallbackTitle: "Hard to Pair" },
    empty: { icon: "+", fallbackTitle: "Add Pieces First" },
  }[level];

  const verdictTitle = verdict.title || levelMeta.fallbackTitle;
  const verdictScore = Number.isFinite(Number(verdict.score)) ? Math.round(Number(verdict.score)) : null;
  const outfits = Array.isArray(res.outfits) ? res.outfits : [];
  const outfitCount = Number.isFinite(Number(verdict.outfit_count)) ? Number(verdict.outfit_count) : outfits.length;
  const compatCount = Number.isFinite(Number(verdict.compatible_piece_count))
    ? Number(verdict.compatible_piece_count)
    : 0;
  const similarItems = Array.isArray(res.similar_owned_items) ? res.similar_owned_items : [];
  const aiSource = res.ai_source || candidate.ai_source || "local-smart-scan";
  const productMeta = sc.productMeta || res.product_meta || null;
  const safeProductUrl = getSafeHttpUrl(productMeta?.url);
  const productPrice = String(productMeta?.price || "").trim();
  const productBrand = String(productMeta?.brand || candidate.brand || "").trim();
  const urlWarning = String(sc.urlWarning || res.url_warning || "").trim();

  const overlapHtml =
    similarItems.length > 0 || verdict.overlap_warning
      ? `
        <div class="shopcheck-overlap-box" role="note">
          <div class="shopcheck-overlap-head">
            <span aria-hidden="true">⚠</span>
            <strong>Closet Overlap Alert (${similarItems.length} similar ${similarItems.length === 1 ? "piece" : "pieces"} already owned)</strong>
          </div>
          ${verdict.overlap_warning ? `<p class="shopcheck-overlap-note">${esc(verdict.overlap_warning)}</p>` : ""}
          ${
            similarItems.length
              ? `<div class="shopcheck-overlap-list">
                  ${similarItems
                    .map((sim) => {
                      const owned = wardrobeById.get(sim.id);
                      const imgSrc = owned?.image_data || WARDROBE_PLACEHOLDER_IMG;
                      const swatchHex = sim.color_hex || owned?.primary_hex || "#3F3F46";
                      const colorLabel = sim.primary_color || owned?.primary_color || nearestFashionColor(swatchHex).name;
                      const brandPart = sim.brand || owned?.brand ? ` · ${sim.brand || owned?.brand}` : "";
                      return `
                        <button type="button" class="shopcheck-overlap-item" data-shopcheck-open-item="${esc(sim.id)}">
                          <img src="${esc(imgSrc)}" alt="${esc(sim.name || owned?.name || "Owned piece")}" />
                          <div class="shopcheck-overlap-meta">
                            <strong>${esc(sim.name || owned?.name || "Owned Piece")}</strong>
                            <span class="shopcheck-overlap-color">
                              <span class="swatch-mini" style="background:${esc(swatchHex)}"></span>
                              <span>${esc(colorLabel)}${esc(brandPart)}</span>
                            </span>
                            ${sim.similarity_reason ? `<span class="shopcheck-overlap-reason">${esc(sim.similarity_reason)}</span>` : ""}
                          </div>
                        </button>
                      `;
                    })
                    .join("")}
                </div>`
              : ""
          }
        </div>
      `
      : "";

  const verdictCard = $("#shopcheck-verdict-card");
  if (verdictCard) {
    verdictCard.className = `shopcheck-verdict-strip level-${level}`;
    verdictCard.innerHTML = `
      <div class="shopcheck-verdict-top">
        ${
          verdictScore !== null && level !== "empty"
            ? `<div class="shopcheck-score-pill" aria-label="Closet match score ${verdictScore} out of 100">${verdictScore}<small>/ 100</small></div>`
            : ""
        }
        <div class="shopcheck-verdict-title-wrap">
          <div class="shopcheck-verdict-badges">
            <span class="shopcheck-verdict-badge level-${level}">
              <span class="shopcheck-status-dot" aria-hidden="true"></span>
              <span>${esc(verdictTitle.toUpperCase())}</span>
            </span>
            <span class="source-pill">${esc(formatShopCheckSourceLabel(aiSource))}</span>
            ${productPrice ? `<span class="shopcheck-price-badge">${esc(productPrice)}</span>` : ""}
            ${safeProductUrl ? `<a class="shopcheck-product-link" href="${esc(safeProductUrl)}" target="_blank" rel="noopener noreferrer">View Product ↗</a>` : ""}
          </div>
          <h3 class="shopcheck-verdict-heading">${esc(candidate.name || productMeta?.title || "Store Piece")}${productBrand ? ` <span class="muted" style="font-family:var(--font-sans);font-size:0.86rem;font-weight:500;">· ${esc(productBrand)}</span>` : ""}</h3>
          ${verdict.summary ? `<p class="shopcheck-verdict-summary">${esc(verdict.summary)}</p>` : ""}
          <div class="shopcheck-verdict-stats">
            <span class="stat-pill"><strong>${outfitCount}</strong> ${outfitCount === 1 ? "Outfit" : "Outfits"}</span>
            <span class="stat-pill"><strong>${compatCount}</strong> Compatible ${compatCount === 1 ? "Piece" : "Pieces"}</span>
            <span class="stat-pill">
              <span class="swatch-mini" style="background:${esc(candHex)}"></span>
              <span>${esc(candColorName)}</span>
            </span>
          </div>
        </div>
      </div>
      ${urlWarning ? `<div class="shopcheck-info-note" role="note">${esc(urlWarning)}</div>` : ""}
      ${res.ai_warning ? `<div class="shopcheck-warning-banner" role="alert"><strong>Note:</strong> ${esc(res.ai_warning)}</div>` : ""}
      ${overlapHtml}
    `;
  }

  // Populate Quick-Edit Strip
  const editImg = $("#shopcheck-edit-img");
  if (editImg) editImg.src = sc.photo?.dataUrl || WARDROBE_PLACEHOLDER_IMG;
  const editName = $("#shopcheck-edit-name");
  if (editName) editName.value = candidate.name || "Store Piece";
  const editCat = $("#shopcheck-edit-category");
  if (editCat) editCat.value = candidate.category || "tops";
  const editColor = $("#shopcheck-edit-color");
  if (editColor) editColor.value = candHex;
  const editColorLabel = $("#shopcheck-edit-color-label");
  if (editColorLabel) editColorLabel.textContent = candColorName;

  // Populate Matching Outfits Grid
  const outfitsHeading = $("#shopcheck-outfits-heading");
  const outfitsSub = $("#shopcheck-outfits-sub");
  const outfitsGrid = $("#shopcheck-outfits-grid");

  if (outfitsHeading) {
    outfitsHeading.textContent = `Matching Outfits With Your Closet (${outfits.length})`;
  }
  if (outfitsSub) {
    outfitsSub.textContent = outfits.length
      ? "The store piece is marked IN STORE alongside real pieces from your wardrobe. Tap any owned piece to inspect it."
      : state.wardrobe.length === 0
      ? "Add a few items to your wardrobe first so Tanuki can pair this piece with what you own."
      : "No strong full outfits matched yet. Try adjusting the category or color above and tap Re-check Outfits ($0).";
  }

  if (outfitsGrid) {
    if (!outfits.length) {
      outfitsGrid.innerHTML = `
        <div class="empty-state">
          <h3>${state.wardrobe.length === 0 ? "Your closet is empty" : "No complete outfits matched yet"}</h3>
          <p>${
            state.wardrobe.length === 0
              ? "Add a few tops, bottoms, and shoes in Add & Scan (or load starter pieces) to test store purchases."
              : "Check if the detected category or color above needs a quick correction, then hit Re-check Outfits ($0)."
          }</p>
          ${
            state.wardrobe.length === 0
              ? `<div class="empty-actions"><button type="button" class="btn btn-primary" data-view-jump="upload">+ Add &amp; Scan Pieces</button></div>`
              : ""
          }
        </div>
      `;
    } else {
      outfitsGrid.innerHTML = outfits
        .map((outfit, oIdx) => {
          const items = Array.isArray(outfit.items) ? outfit.items : [];
          const palette = Array.isArray(outfit.color_palette) ? outfit.color_palette : [];
          const tips = Array.isArray(outfit.tips_applied) ? outfit.tips_applied : [];
          const score = Math.round(Number(outfit.score || 0));
          const orderedItems = [...items].sort((a, b) => {
            const aStore = a.id === "__shop_candidate__" || Boolean(a.is_shop_candidate);
            const bStore = b.id === "__shop_candidate__" || Boolean(b.is_shop_candidate);
            return Number(bStore) - Number(aStore);
          });
          const displayItems = orderedItems.slice(0, 3);
          const pieceNames = items.map((p) => String(p.name || "").trim()).filter(Boolean);
          const rowTitle = pieceNames.length ? pieceNames.slice(0, 2).join(" + ") : `Pairing #${oIdx + 1}`;
          const tilesHtml = displayItems
            .map((rawPiece) => {
              const isStore = rawPiece.id === "__shop_candidate__" || Boolean(rawPiece.is_shop_candidate);
              const owned = isStore ? null : wardrobeById.get(rawPiece.id);
              const piece = isStore ? { ...candidate, ...rawPiece } : owned || rawPiece;
              const imgSrc = isStore
                ? sc.photo?.dataUrl || WARDROBE_PLACEHOLDER_IMG
                : owned?.image_data || rawPiece.image_data || WARDROBE_PLACEHOLDER_IMG;

              if (isStore) {
                return `
                  <div class="shopcheck-outfit-tile is-store-piece">
                    <img src="${esc(imgSrc)}" alt="${esc(piece.name || "Store piece")}" />
                    <span class="shopcheck-instore-badge">IN STORE</span>
                  </div>
                `;
              }

              const clickableAttr = owned ? `data-shopcheck-open-item="${esc(owned.id)}"` : "";
              return owned
                ? `<button type="button" class="shopcheck-outfit-tile is-closet-piece" ${clickableAttr} title="Inspect ${esc(piece.name || "wardrobe piece")}" aria-label="Inspect ${esc(piece.name || "wardrobe piece")} in your closet"><img src="${esc(imgSrc)}" alt="${esc(piece.name || "Wardrobe piece")}" /></button>`
                : `<div class="shopcheck-outfit-tile"><img src="${esc(imgSrc)}" alt="${esc(piece.name || "Wardrobe piece")}" /></div>`;
            })
            .join("");

          return `
            <article class="shopcheck-outfit-row">
              <div class="shopcheck-outfit-tiles">${tilesHtml}</div>
              <div class="shopcheck-outfit-meta">
                <div class="shopcheck-outfit-meta-top">
                  <h4 class="shopcheck-outfit-title">${esc(rowTitle)}</h4>
                  <div class="shopcheck-outfit-score-meta">
                    <span>${score}/100</span>
                    ${outfit.harmony_type ? `<span class="harmony-pill">${esc(outfit.harmony_type)}</span>` : ""}
                    <span class="palette-dots">
                      ${palette
                        .map((c) => `<span class="palette-dot" title="${esc(c.name || "")}" style="background:${esc(c.hex || "#3F3F46")}"></span>`)
                        .join("")}
                    </span>
                  </div>
                </div>
                ${outfit.stylist_note ? `<p class="shopcheck-outfit-note">${esc(outfit.stylist_note)}</p>` : ""}
                ${
                  tips.length
                    ? `<details class="tips-details"><summary>Styling details (${tips.length})</summary><ul class="tips-list">${tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></details>`
                    : ""
                }
              </div>
            </article>
          `;
        })
        .join("");
    }
  }

  // Update Decision Action Bar buttons
  const buyBtn = $("#shopcheck-buy-btn");
  if (buyBtn) {
    buyBtn.disabled = sc.addedToWardrobe;
    buyBtn.textContent = sc.addedToWardrobe ? "Added to Wardrobe ✓" : "Bought It → Add to Wardrobe";
  }

  const wishBtn = $("#shopcheck-wishlist-btn");
  if (wishBtn) {
    const existingWish = (state.settings.saved_piece_ideas || []).some(
      (x) => String(x.name || "").trim().toLowerCase() === String(candidate.name || "").trim().toLowerCase()
    );
    const isSaved = sc.savedToWishlist || existingWish;
    wishBtn.disabled = isSaved;
    wishBtn.textContent = isSaved ? "Saved to Wishlist ✓" : "Save to Wishlist";
  }
}

async function addShopCheckCandidateToWardrobe() {
  const sc = state.shopCheck;
  if (!sc.result || sc.addedToWardrobe) return;

  const limit = getWardrobeItemLimit();
  if (limit !== null && state.wardrobe.length >= limit) {
    toast(
      `Wardrobe limit reached (${limit}/${limit} items). Delete an existing piece before adding more.`,
      true
    );
    return;
  }

  const buyBtn = $("#shopcheck-buy-btn");
  if (buyBtn) {
    buyBtn.disabled = true;
    buyBtn.textContent = "Adding...";
  }

  try {
    const edited = buildCandidateOverrideFromForm();
    const productMeta = sc.productMeta || sc.result?.product_meta || null;
    const now = new Date().toISOString();
    const userHint = ($("#shopcheck-hint")?.value || "").trim();
    const noteParts = ["Added from Shop Fit Check"];
    if (userHint) noteParts.push(userHint);
    if (productMeta?.price) noteParts.push(String(productMeta.price).trim());
    const newItem = upgradeWardrobeItem(
      {
        ...edited,
        brand: (edited.brand || productMeta?.brand || "").trim(),
        id: uid(),
        image_data: sc.photo?.dataUrl || WARDROBE_PLACEHOLDER_IMG,
        back_image_data: "",
        original_image_data: sc.photo ? (sc.photo.scanDataUrl || sc.photo.dataUrl) : "",
        original_back_image_data: "",
        studio_generated_front: false,
        studio_generated_back: false,
        photo_mode_front: "original",
        photo_mode_back: "original",
        ai_source: sc.result?.ai_source || edited.ai_source || "local-smart-scan",
        notes: noteParts.join(" · "),
        wear_count: 0,
        manually_edited: true,
        created_at: now,
        updated_at: now,
      },
      true
    );

    await persistItem(newItem);
    sc.addedToWardrobe = true;
    renderWardrobe();
    renderStats();
    updateStorageIndicators();
    renderShopCheckResults();
    toast(`Added "${newItem.name}" to your wardrobe!`);
  } catch (err) {
    toast(err?.message || "Could not add piece to wardrobe.", true);
    if (buyBtn) {
      buyBtn.disabled = false;
      buyBtn.textContent = "Bought It → Add to Wardrobe";
    }
  }
}

async function saveShopCheckCandidateToWishlist() {
  const sc = state.shopCheck;
  if (!sc.result || sc.savedToWishlist) return;

  const edited = buildCandidateOverrideFromForm();
  const productMeta = sc.productMeta || sc.result?.product_meta || null;
  const safeProductUrl = getSafeHttpUrl(productMeta?.url);
  const brandLabel = String(productMeta?.brand || edited.brand || "").trim();
  const estPrice = String(productMeta?.price || "").trim();
  const verdict = sc.result?.verdict || {};
  const outfitsCount = Number.isFinite(Number(verdict.outfit_count))
    ? Number(verdict.outfit_count)
    : Array.isArray(sc.result?.outfits)
    ? sc.result.outfits.length
    : 0;
  const score = Number.isFinite(Number(verdict.score)) ? Math.round(Number(verdict.score)) : null;

  const idea = {
    id: `shop-${uid()}`,
    name: edited.name,
    category: edited.category,
    subcategory: edited.subcategory,
    color_name: edited.primary_color,
    color_hex: edited.color_hex,
    est_price: estPrice,
    trend_tag: "Shop Fit Check",
    why_it_fits:
      verdict.summary ||
      (score !== null
        ? `Scored ${score}/100 with ${outfitsCount} matching closet ${outfitsCount === 1 ? "outfit" : "outfits"}.`
        : "Saved from Shop Fit Check."),
    outfits_unlocked: outfitsCount,
    shop_links: safeProductUrl ? [{ label: brandLabel || "Store Link", url: safeProductUrl }] : [],
    saved_at: new Date().toISOString(),
  };

  const cur = Array.isArray(state.settings.saved_piece_ideas) ? state.settings.saved_piece_ideas : [];
  const exists = cur.some(
    (x) => String(x.name || "").trim().toLowerCase() === String(idea.name || "").trim().toLowerCase()
  );

  try {
    if (!exists) {
      state.settings.saved_piece_ideas = [idea, ...cur];
      await persistSettingsOnly();
      renderSavedPieceIdeas();
    }
    sc.savedToWishlist = true;
    renderShopCheckResults();
    toast(`Saved "${idea.name}" to your Wishlist!`);
  } catch (err) {
    toast(err?.message || "Could not save to wishlist.", true);
  }
}

function resetShopCheckState({ focusPicker = false, preserveMode = true } = {}) {
  const nextMode = preserveMode ? (state.shopCheck?.mode || "photo") : "photo";
  state.shopCheck = createInitialShopCheckState(nextMode);
  const fileInput = $("#shopcheck-photo-input");
  if (fileInput) fileInput.value = "";
  const urlInput = $("#shopcheck-url-input");
  if (urlInput) urlInput.value = "";
  const catSel = $("#shopcheck-category");
  if (catSel) catSel.value = "";
  const occSel = $("#shopcheck-occasion");
  if (occSel) occSel.value = "";
  const hintInput = $("#shopcheck-hint");
  if (hintInput) hintInput.value = "";
  clearShopCheckUrlError();
  renderShopCheckBlockedNotice();
  $("#shopcheck-results")?.classList.add("hidden");
  $("#shopcheck-empty-placeholder")?.classList.remove("hidden");
  setShopCheckMode(nextMode, { focusControl: false });
  if (focusPicker) {
    $("#view-shopcheck")?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (nextMode === "link") {
      $("#shopcheck-url-input")?.focus();
    } else {
      $("#shopcheck-pick-btn")?.focus();
    }
  }
}

/* ---------- EVENT WIRING ---------- */

function bindEvents() {
  $("#site-unlock-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = $("#site-password-error");
    errEl.classList.add("hidden");
    const btn = $("#site-unlock-btn");
    btn.disabled = true;
    try {
      const res = await fetch("/api/access/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: $("#site-password-input").value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.unlocked) {
        errEl.textContent = data.error || "Incorrect password. Please try again.";
        errEl.classList.remove("hidden");
        $("#site-password-input").select();
        return;
      }
      sessionStorage.setItem("tanuki_site_unlocked", "true");
      showAuthScreen();
      toast("Website unlocked! Choose how to sign in.");
    } catch (err) {
      errEl.textContent = err.message || "Could not verify password.";
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
    }
  });

  $("#dev-test-signin-btn").addEventListener("click", async () => {
    const ok = await enterLocalStorage("test@atelier.dev");
    if (ok && state.settings.setup_completed) {
      toast("Signed in to Admin Test Account (test@atelier.dev · Tier 3 Unlimited).");
    }
  });

  $("#guest-signin-btn").addEventListener("click", async () => {
    await enterGuestMode(false);
  });

  attachCityAutocomplete($("#setup-city"), $("#setup-city-suggestions"));

  $("#setup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const chosenStorage = document.querySelector('input[name="setup-storage"]:checked')?.value || "local";
    state.settings.name = $("#setup-name").value.trim() || state.access.email.split("@")[0];
    state.settings.preferred_unit = $("#setup-unit").value;
    state.settings.default_city = $("#setup-city").value.trim();
    const setupTheme = normalizeModePref($("#setup-theme").value);
    state.settings.theme = setupTheme;
    state.settings.theme_mode = setupTheme;
    const keyVal = $("#setup-gemini-key").value.trim();
    if (keyVal) {
      const submitBtn = $("#setup-form button[type='submit']");
      const ok = await verifyGeminiKeyBeforeSave(
        keyVal,
        $("#setup-gemini-error"),
        submitBtn,
        submitBtn?.textContent || "Enter My Wardrobe"
      );
      if (!ok) {
        $("#setup-gemini-key")?.focus();
        return;
      }
      state.settings.gemini_api_key = keyVal;
    }
    state.settings.setup_completed = true;

    if (chosenStorage === "local") {
      if (state.gdrive) {
        state.gdrive.disconnect();
        state.gdrive = null;
      }
      state.storageMode = "local";
      localStorage.setItem("tanuki_last_storage_mode", "local");
    } else {
      state.storageMode = "gdrive";
      localStorage.setItem("tanuki_last_storage_mode", "gdrive");
    }

    applyAppearanceSettings();
    if ($("#setup-starter").checked && state.wardrobe.length === 0) {
      await addStarterBundle();
    } else {
      await persistAll();
    }
    await enterApp();
    toast("Setup complete! Welcome to Tanuki Wardrobe.");
  });

  $("#connect-gdrive-btn").addEventListener("click", async () => {
    const errEl = $("#gdrive-error");
    errEl.classList.add("hidden");
    const btn = $("#connect-gdrive-btn");
    btn.disabled = true;
    btn.textContent = "Connecting to Google...";
    try {
      const cid = state.serverConfig.google_client_id || "";
      await enterGoogleDriveStorage(cid);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Sign In with Google (Gmail)";
    }
  });

  // Navigation (delegated for dynamic jump buttons & explore sub-tabs)
  document.body.addEventListener("click", (e) => {
    const jump = e.target.closest("[data-view-jump]");
    if (jump) {
      switchView(jump.dataset.viewJump);
      return;
    }
    const subtab = e.target.closest("[data-explore-subview]");
    if (subtab) {
      switchView(subtab.dataset.exploreSubview);
    }
  });
  $("#mobile-more-btn")?.addEventListener("click", () => {
    const sheet = $("#mobile-more-sheet");
    if (sheet && !sheet.classList.contains("hidden")) {
      closeMobileMoreSheet();
    } else {
      openMobileMoreSheet();
    }
  });
  $("#mobile-more-backdrop")?.addEventListener("click", closeMobileMoreSheet);
  $("#mobile-more-close-btn")?.addEventListener("click", closeMobileMoreSheet);
  $$(".side-nav .nav-btn").forEach((btn) => {
    const lbl = btn.querySelector("span")?.textContent?.trim();
    if (lbl && !btn.title) btn.title = lbl;
  });

  function applySidebarCollapsed(collapsed) {
    const shell = $("#app-shell");
    const toggleBtn = $("#sidebar-toggle-btn");
    if (!shell) return;
    shell.classList.toggle("sidebar-collapsed", Boolean(collapsed));
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
      toggleBtn.title = collapsed ? "Expand sidebar" : "Minimize sidebar";
      toggleBtn.setAttribute("aria-label", collapsed ? "Expand sidebar" : "Minimize sidebar");
    }
  }

  applySidebarCollapsed(getLegacyPref(localStorage, "tanuki_sidebar_collapsed") === "true");
  $("#sidebar-toggle-btn")?.addEventListener("click", () => {
    const next = !$("#app-shell")?.classList.contains("sidebar-collapsed");
    localStorage.setItem("tanuki_sidebar_collapsed", next ? "true" : "false");
    applySidebarCollapsed(next);
  });

  $$("[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // Wardrobe filters
  let searchTimer = null;
  $("#wardrobe-search").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderWardrobe, 140);
  });
  $("#open-filters-btn").addEventListener("click", () => {
    $("#filter-modal").classList.remove("hidden");
  });

  $("#reset-filters-btn").addEventListener("click", () => {
    state.catFilter = "all";
    state.subcatFilter = "all";
    state.brandFilter = "all";
    state.seasonFilter = "all";
    state.weatherFilter = "all";
    state.colorFilters = [];
    state.sortBy = "date";
    state.sortDir = "desc";
    $("#wardrobe-subcat").value = "all";
    if ($("#wardrobe-brand")) $("#wardrobe-brand").value = "all";
    $("#wardrobe-season").value = "all";
    $("#wardrobe-weather").value = "all";
    syncWardrobeSortUI();
    $$("#category-chips .chip").forEach((c) => c.classList.toggle("active", c.dataset.cat === "all"));
    renderWardrobe();
  });

  $("#wardrobe-subcat").addEventListener("change", (e) => {
    state.subcatFilter = e.target.value;
    renderWardrobe();
  });
  $("#wardrobe-brand")?.addEventListener("change", (e) => {
    state.brandFilter = e.target.value;
    renderWardrobe();
  });
  $("#wardrobe-season").addEventListener("change", (e) => {
    state.seasonFilter = e.target.value;
    renderWardrobe();
  });
  $("#wardrobe-weather").addEventListener("change", (e) => {
    state.weatherFilter = e.target.value;
    renderWardrobe();
  });
  $("#wardrobe-color-filters")?.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-filter-color]");
    if (!chip) return;
    const key = String(chip.dataset.filterColor || "").trim().toLowerCase();
    if (!key) return;
    const current = Array.isArray(state.colorFilters) ? [...state.colorFilters] : [];
    const existingIdx = current.findIndex((c) => String(c).toLowerCase() === key);
    if (existingIdx >= 0) {
      current.splice(existingIdx, 1);
    } else {
      current.push(key);
    }
    state.colorFilters = current;
    renderWardrobe();
  });
  $("#clear-color-filters-btn")?.addEventListener("click", () => {
    state.colorFilters = [];
    renderWardrobe();
  });
  $("#wardrobe-sort-bar")?.addEventListener("change", (e) => {
    state.sortBy = e.target.value;
    state.sortDir = getDefaultSortDir(state.sortBy);
    syncWardrobeSortUI();
    renderWardrobe();
  });
  const toggleSortDirection = () => {
    state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
    syncWardrobeSortUI();
    renderWardrobe();
  };
  $("#wardrobe-sort-dir-btn")?.addEventListener("click", toggleSortDirection);
  $("#wardrobe-view-toggle")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-wardrobe-view]");
    if (!btn) return;
    state.wardrobeViewMode = btn.dataset.wardrobeView === "list" ? "list" : "grid";
    localStorage.setItem("tanuki_wardrobe_view_mode", state.wardrobeViewMode);
    renderWardrobe();
  });
  $("#category-chips").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-cat]");
    if (!chip) return;
    state.catFilter = chip.dataset.cat;
    state.subcatFilter = "all";
    $$("#category-chips .chip").forEach((c) => c.classList.toggle("active", c === chip));
    renderWardrobe();
  });

  // Stats interactive drill-downs
  $("#stats-content").addEventListener("click", (e) => {
    const catRow = e.target.closest("[data-stat-jump-cat]");
    if (catRow) {
      state.catFilter = catRow.dataset.statJumpCat;
      state.subcatFilter = "all";
      $$("#category-chips .chip").forEach((c) => c.classList.toggle("active", c.dataset.cat === state.catFilter));
      renderWardrobe();
      switchView("wardrobe");
      return;
    }
    const subPill = e.target.closest("[data-stat-jump-subcat]");
    if (subPill) {
      state.catFilter = "all";
      state.subcatFilter = subPill.dataset.statJumpSubcat;
      $$("#category-chips .chip").forEach((c) => c.classList.toggle("active", c.dataset.cat === "all"));
      renderWardrobe();
      switchView("wardrobe");
      return;
    }
    const brandRow = e.target.closest("[data-stat-jump-brand]");
    if (brandRow) {
      state.catFilter = "all";
      state.brandFilter = brandRow.dataset.statJumpBrand;
      $$("#category-chips .chip").forEach((c) => c.classList.toggle("active", c.dataset.cat === "all"));
      renderWardrobe();
      switchView("wardrobe");
      return;
    }
    const seasonRow = e.target.closest("[data-stat-jump-season]");
    if (seasonRow) {
      state.seasonFilter = seasonRow.dataset.statJumpSeason;
      $("#wardrobe-season").value = state.seasonFilter;
      renderWardrobe();
      switchView("wardrobe");
      return;
    }
    const openItem = e.target.closest("[data-stat-open-item]");
    if (openItem) {
      openItemModal(openItem.dataset.statOpenItem);
      return;
    }
    const logFavBtn = e.target.closest("[data-stat-log-favorite-key]");
    if (logFavBtn) {
      const key = logFavBtn.dataset.statLogFavoriteKey;
      const activeYm = todayPlainDateStr().slice(0, 7);
      const insights = computeOutfitWearInsights(state.calendarLogs, state.outfits, state.wardrobe, activeYm);
      const fav = (insights.favoriteOutfits || []).find((f) => f.key === key);
      if (!fav) return;
      const validItemIds = (fav.itemIds || []).filter((id) => state.wardrobe.some((it) => it.id === id));
      const matchedOutfit = state.outfits.find((o) => o.id === key || o.name === fav.name);
      const formCode =
        fav.formalityLabel === "Formal"
          ? "formal"
          : fav.formalityLabel === "Semi-Formal"
          ? "semi_formal"
          : inferOutfitFormalityFromItems(getOutfitItemObjects(validItemIds));
      logOutfitToDate({
        date: todayPlainDateStr(),
        outfitId: matchedOutfit?.id || "",
        outfitName: fav.name || "Favorite Outfit",
        itemIds: validItemIds,
        formality: formCode,
      }).then(() => toast(`Logged "${fav.name}" to today on Outfit Calendar!`));
    }
  });

  // Open garment modal, toggle front/back side, or toggle bulk selection
  $("#wardrobe-grid").addEventListener("click", (e) => {
    const sideBtn = e.target.closest("[data-toggle-side]");
    if (sideBtn) {
      e.stopPropagation();
      const id = sideBtn.dataset.toggleSide;
      const item = state.wardrobe.find((i) => i.id === id);
      if (!item || !item.back_image_data) return;
      if (!state.wardrobeBackViewIds) state.wardrobeBackViewIds = new Set();
      const showBack = !state.wardrobeBackViewIds.has(id);
      if (showBack) state.wardrobeBackViewIds.add(id);
      else state.wardrobeBackViewIds.delete(id);

      const card = sideBtn.closest(".garment-card");
      const img = card?.querySelector(".garment-media img");
      if (img) {
        img.src = showBack ? item.back_image_data : item.image_data;
        img.alt = `${item.name}${showBack ? " (Back)" : ""}`;
      }
      sideBtn.classList.toggle("is-back", showBack);
      sideBtn.setAttribute("aria-pressed", String(showBack));
      sideBtn.setAttribute("aria-label", `Show ${showBack ? "front" : "back"} photo of ${item.name}`);
      sideBtn.title = showBack ? "Showing back — click for front" : "Showing front — click for back";
      sideBtn.textContent = "F/B";
      return;
    }
    const card = e.target.closest("[data-item-id]");
    if (!card) return;
    const id = card.dataset.itemId;
    if (state.wardrobeSelectMode) {
      if (!state.selectedWardrobeIds) state.selectedWardrobeIds = new Set();
      if (state.selectedWardrobeIds.has(id)) {
        state.selectedWardrobeIds.delete(id);
      } else {
        state.selectedWardrobeIds.add(id);
      }
      renderWardrobe();
      return;
    }
    openItemModal(id);
  });

  $("#wardrobe-grid").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest("button")) return;
    const card = e.target.closest("[data-item-id]");
    if (!card) return;
    e.preventDefault();
    card.click();
  });

  const closeWardrobeMoreMenu = () => {
    const menu = $("#wardrobe-more-menu");
    if (menu && menu.open) menu.open = false;
  };

  document.addEventListener("click", (e) => {
    const menu = $("#wardrobe-more-menu");
    if (menu && menu.open && !menu.contains(e.target)) {
      menu.open = false;
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeWardrobeMoreMenu();
  });

  $("#wardrobe-select-mode-btn")?.addEventListener("click", () => {
    closeWardrobeMoreMenu();
    state.wardrobeSelectMode = !state.wardrobeSelectMode;
    if (!state.wardrobeSelectMode) {
      state.selectedWardrobeIds = new Set();
    } else if (!state.selectedWardrobeIds) {
      state.selectedWardrobeIds = new Set();
    }
    renderWardrobe();
  });

  $("#wardrobe-select-all-btn")?.addEventListener("click", () => {
    if (!state.selectedWardrobeIds) state.selectedWardrobeIds = new Set();
    getFilteredWardrobe().forEach((it) => state.selectedWardrobeIds.add(it.id));
    renderWardrobe();
  });

  $("#wardrobe-clear-sel-btn")?.addEventListener("click", () => {
    state.selectedWardrobeIds = new Set();
    renderWardrobe();
  });

  async function rescanWardrobeItems(targetItems) {
    if (!state.wardrobe.length) {
      toast("Add at least one piece before rescanning.", true);
      return;
    }
    if (!targetItems.length) {
      toast("No pieces selected to rescan.", true);
      return;
    }
    const hadUserKey = isGeminiAiActive();
    if (!window.confirm(`Rescan ${targetItems.length} ${targetItems.length === 1 ? "piece" : "pieces"} using ${hadUserKey ? "AI" : "Basic Scan"}? This will re-analyze their photos and update detected details.`)) {
      return;
    }
    const prog = $("#wardrobe-rescan-progress");
    const progText = $("#wardrobe-rescan-text");
    const progPct = $("#wardrobe-rescan-pct");
    const progFill = $("#wardrobe-rescan-fill");
    const rescanAllBtn = $("#wardrobe-rescan-all-btn");
    const rescanSelBtn = $("#wardrobe-bulk-rescan-btn");
    const rescanStaleBtn = $("#wardrobe-rescan-stale-btn");
    if (rescanAllBtn) rescanAllBtn.disabled = true;
    if (rescanSelBtn) rescanSelBtn.disabled = true;
    if (rescanStaleBtn) rescanStaleBtn.disabled = true;
    prog?.classList.remove("hidden");

    const total = targetItems.length;
    let done = 0;
    let updatedCount = 0;
    let quotaHit = false;
    const subcatMap = getAllSubcategoriesMap();
    const updateProg = () => {
      const pct = Math.round((done / total) * 100);
      if (progText) progText.textContent = `${hadUserKey ? "AI rescanning" : "Local rescanning"} ${done} of ${total} ${total === 1 ? "piece" : "pieces"}...`;
      if (progPct) progPct.textContent = `${pct}%`;
      if (progFill) progFill.style.width = `${pct}%`;
    };
    updateProg();

    let cursor = 0;
    const concurrency = Math.min(3, total);
    const byId = new Map(state.wardrobe.map((i) => [i.id, i]));

    const worker = async () => {
      while (cursor < total) {
        const item = targetItems[cursor++];
        try {
          const isRasterFront = (item.image_data || "").startsWith("data:image/") && !item.image_data.startsWith("data:image/svg");
          const isRasterBack = (item.back_image_data || "").startsWith("data:image/") && !item.back_image_data.startsWith("data:image/svg");
          const [scanFront, scanBack] = await Promise.all([
            isRasterFront ? shrinkDataUrlForScan(item.image_data) : Promise.resolve(""),
            isRasterBack ? shrinkDataUrlForScan(item.back_image_data) : Promise.resolve(""),
          ]);
          const colors = normalizeItemColors(item);
          const useKey = hadUserKey && !quotaHit;
          const res = await api("/api/analyze", {
            method: "POST",
            body: JSON.stringify({
              image_data: scanFront,
              back_image_data: scanBack,
              filename: item.name,
              hint: item.name,
              dominant_hex: colors[0]?.hex || item.primary_hex,
              extracted_hexes: colors.map((c) => c.hex),
              existing_subcategories: subcatMap,
              ...(useKey ? getAiPayload() : {}),
            }),
          });
          const a = res.analysis || {};
          if (res.quota) applyQuotaUpdate(res.quota);
          if (a.quota_exceeded || a.free_tier_exhausted || (a.ai_warning && /quota|rate limit|429|resource_exhausted/i.test(a.ai_warning))) {
            quotaHit = true;
          }
          if (a.quality_ok !== false) {
            const newColors = normalizeItemColors(a);
            const merged = upgradeWardrobeItem(
              {
                ...item,
                name: a.name || item.name,
                brand: a.brand || item.brand || "",
                category: a.category || item.category,
                subcategory: a.subcategory || item.subcategory,
                colors: newColors,
                primary_hex: newColors[0]?.hex || item.primary_hex,
                primary_color: newColors[0]?.name || item.primary_color,
                pattern: a.pattern || item.pattern,
                fabric: a.fabric || item.fabric,
                fit: a.fit || item.fit,
                formality: Number(a.formality) || item.formality,
                seasons: Array.isArray(a.seasons) && a.seasons.length ? a.seasons : item.seasons,
                temp_min_f: Number.isFinite(Number(a.temp_min_f)) ? Number(a.temp_min_f) : item.temp_min_f,
                temp_max_f: Number.isFinite(Number(a.temp_max_f)) ? Number(a.temp_max_f) : item.temp_max_f,
                weather_tags: Array.isArray(a.weather_tags) ? a.weather_tags : item.weather_tags,
                style_tags: Array.isArray(a.style_tags) ? a.style_tags : item.style_tags,
                notes: a.notes || item.notes,
                ai_source: a.ai_source || item.ai_source,
                manually_edited: false,
                updated_at: new Date().toISOString(),
              },
              true
            );
            byId.set(item.id, merged);
            updatedCount += 1;
          }
        } catch {
          // Keep existing item on failure
        } finally {
          done += 1;
          updateProg();
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, worker));
      state.wardrobe = state.wardrobe.map((i) => byId.get(i.id) || i);
      state.wardrobeSelectMode = false;
      state.selectedWardrobeIds = new Set();
      await persistAll();
      renderWardrobe();
      renderStats();
      toast(
        quotaHit
          ? `Rescanned ${updatedCount} pieces (Gemini quota reached mid-batch; remaining used Local Smart Scan).`
          : `Rescanned ${updatedCount} ${updatedCount === 1 ? "piece" : "pieces"} (${hadUserKey ? "AI" : "Basic Scan"})!`
      );
    } finally {
      prog?.classList.add("hidden");
      if (rescanAllBtn) rescanAllBtn.disabled = state.wardrobe.length === 0;
      if (rescanStaleBtn) {
        const remainingStale = summarizeStaleWardrobe(state.wardrobe, {
          currentMetadataVersion: CURRENT_METADATA_VERSION,
          currentSchemaVersion: CURRENT_SCHEMA_VERSION,
        }).staleCount;
        rescanStaleBtn.disabled = remainingStale === 0;
      }
    }
  }

  $("#wardrobe-rescan-all-btn")?.addEventListener("click", () => {
    closeWardrobeMoreMenu();
    rescanWardrobeItems([...state.wardrobe]);
  });

  $("#wardrobe-rescan-stale-btn")?.addEventListener("click", () => {
    const staleItems = summarizeStaleWardrobe(state.wardrobe, {
      currentMetadataVersion: CURRENT_METADATA_VERSION,
      currentSchemaVersion: CURRENT_SCHEMA_VERSION,
    }).staleItems;
    rescanWardrobeItems(staleItems);
  });

  $("#wardrobe-select-stale-btn")?.addEventListener("click", () => {
    const { staleIds } = summarizeStaleWardrobe(state.wardrobe, {
      currentMetadataVersion: CURRENT_METADATA_VERSION,
      currentSchemaVersion: CURRENT_SCHEMA_VERSION,
    });
    const idSet = new Set(staleIds);
    if (!idSet.size) {
      renderWardrobe();
      return;
    }
    state.wardrobeSelectMode = true;
    state.selectedWardrobeIds = idSet;
    renderWardrobe();
    $("#wardrobe-bulk-bar")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  $("#wardrobe-bulk-rescan-btn")?.addEventListener("click", () => {
    const idSet = state.selectedWardrobeIds || new Set();
    const selected = state.wardrobe.filter((i) => idSet.has(i.id));
    rescanWardrobeItems(selected);
  });

  $("#wardrobe-bulk-cancel-btn")?.addEventListener("click", () => {
    state.wardrobeSelectMode = false;
    state.selectedWardrobeIds = new Set();
    renderWardrobe();
  });

  function syncBulkDeleteConfirmLabel(impact) {
    const btn = $("#bulk-delete-confirm-btn");
    if (!btn || !impact) return;
    const itemWord = impact.deleteCount === 1 ? "Piece" : "Pieces";
    if (impact.affectedOutfitCount === 0) {
      btn.textContent = `Delete ${impact.deleteCount} ${itemWord}`;
      return;
    }
    const mode = document.querySelector('input[name="bulk-delete-outfit-mode"]:checked')?.value || "delete_affected";
    if (mode === "keep_updated") {
      btn.textContent =
        impact.emptiedOutfitCount > 0
          ? `Delete ${impact.deleteCount} ${itemWord} & Remove ${impact.emptiedOutfitCount} Empty`
          : `Delete ${impact.deleteCount} ${itemWord} & Update Outfits`;
    } else {
      const outfitWord = impact.affectedOutfitCount === 1 ? "Outfit" : "Outfits";
      btn.textContent = `Delete ${impact.deleteCount} ${itemWord} & ${impact.affectedOutfitCount} ${outfitWord}`;
    }
  }

  function openBulkDeleteModal() {
    const ids = state.selectedWardrobeIds ? Array.from(state.selectedWardrobeIds) : [];
    const impact = computeBatchDeleteImpact(ids, state.wardrobe, state.outfits, state.calendarLogs);
    if (!impact.deleteCount) return;

    state.pendingBulkDeleteImpact = impact;

    if ($("#bulk-delete-item-count")) {
      $("#bulk-delete-item-count").textContent = String(impact.deleteCount);
    }
    const outfitCountEl = $("#bulk-delete-outfit-count");
    if (outfitCountEl) {
      outfitCountEl.textContent = String(impact.affectedOutfitCount);
      outfitCountEl.classList.toggle("has-impact", impact.affectedOutfitCount > 0);
    }

    const previewEl = $("#bulk-delete-items-preview");
    if (previewEl) {
      const shown = impact.selectedItems.slice(0, 6);
      const extra = impact.deleteCount - shown.length;
      previewEl.innerHTML =
        shown
          .map(
            (it) =>
              `<span class="bulk-delete-item-chip"><img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="" /><span>${esc(it.name || "Untitled Piece")}</span></span>`
          )
          .join("") + (extra > 0 ? `<span class="bulk-delete-item-more">+${extra} more</span>` : "");
    }

    const safeNote = $("#bulk-delete-safe-note");
    const outfitsSection = $("#bulk-delete-outfits-section");
    if (impact.affectedOutfitCount === 0) {
      safeNote?.classList.remove("hidden");
      outfitsSection?.classList.add("hidden");
    } else {
      safeNote?.classList.add("hidden");
      outfitsSection?.classList.remove("hidden");

      const subEl = $("#bulk-delete-outfits-sub");
      if (subEl) {
        const parts = [`${impact.affectedOutfitCount} saved ${impact.affectedOutfitCount === 1 ? "look" : "looks"}`];
        if (impact.emptiedOutfitCount > 0) {
          parts.push(`${impact.emptiedOutfitCount} would have 0 pieces left`);
        }
        subEl.textContent = parts.join(" · ");
      }

      const listEl = $("#bulk-delete-outfits-list");
      if (listEl) {
        listEl.innerHTML = impact.affectedOutfits
          .map(
            (o) =>
              `<li class="bulk-delete-outfit-row">` +
              `<span class="bulk-delete-outfit-name">${esc(o.name)}</span>` +
              `<span class="bulk-delete-outfit-meta${o.willBeEmpty ? " is-empty-warn" : ""}">${
                o.willBeEmpty
                  ? "All pieces removed"
                  : `${o.removedCount} of ${o.totalPieces} ${o.totalPieces === 1 ? "piece" : "pieces"} removed`
              }</span>` +
              `</li>`
          )
          .join("");
      }

      const delRadio = $("#bulk-delete-mode-delete");
      if (delRadio) delRadio.checked = true;

      const delLabel = $("#bulk-delete-mode-delete-label");
      if (delLabel) {
        delLabel.textContent = `Also delete ${impact.affectedOutfitCount === 1 ? "the 1 affected saved outfit" : `all ${impact.affectedOutfitCount} affected saved outfits`}`;
      }
      const updLabel = $("#bulk-delete-mode-update-label");
      if (updLabel) {
        updLabel.textContent =
          impact.updatedOutfitCount > 0
            ? `Keep ${impact.updatedOutfitCount} updated ${impact.updatedOutfitCount === 1 ? "outfit" : "outfits"} & remove only deleted pieces`
            : "Remove only deleted pieces (all affected outfits become empty)";
      }
      const updHint = $("#bulk-delete-mode-update-hint");
      if (updHint) {
        updHint.textContent =
          impact.emptiedOutfitCount > 0
            ? `${impact.emptiedOutfitCount} saved ${impact.emptiedOutfitCount === 1 ? "outfit" : "outfits"} left with 0 pieces will be removed automatically.`
            : "No affected saved outfit will be left empty.";
      }
    }

    const calNote = $("#bulk-delete-calendar-note");
    if (calNote) {
      if (impact.affectedCalendarCount > 0) {
        calNote.classList.remove("hidden");
        calNote.textContent = `${impact.affectedCalendarCount} past Outfit Calendar ${impact.affectedCalendarCount === 1 ? "entry mentions" : "entries mention"} these pieces — your calendar wear history will be kept intact.`;
      } else {
        calNote.classList.add("hidden");
        calNote.textContent = "";
      }
    }

    syncBulkDeleteConfirmLabel(impact);
    const confirmBtn = $("#bulk-delete-confirm-btn");
    if (confirmBtn) confirmBtn.disabled = false;
    $("#bulk-delete-modal")?.classList.remove("hidden");
  }

  $$('input[name="bulk-delete-outfit-mode"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      syncBulkDeleteConfirmLabel(state.pendingBulkDeleteImpact);
    });
  });

  $("#wardrobe-bulk-delete-btn")?.addEventListener("click", () => {
    openBulkDeleteModal();
  });

  $("#bulk-delete-confirm-btn")?.addEventListener("click", async () => {
    const btn = $("#bulk-delete-confirm-btn");
    const ids = state.pendingBulkDeleteImpact?.deleteIds?.length
      ? state.pendingBulkDeleteImpact.deleteIds
      : state.selectedWardrobeIds
      ? Array.from(state.selectedWardrobeIds)
      : [];
    if (!ids.length) {
      closeModal("bulk-delete-modal");
      return;
    }
    const outfitMode =
      document.querySelector('input[name="bulk-delete-outfit-mode"]:checked')?.value === "keep_updated"
        ? "keep_updated"
        : "delete_affected";

    if (btn) {
      btn.disabled = true;
      btn.textContent = "Deleting...";
    }
    const prevWardrobe = [...state.wardrobe];
    const prevOutfits = [...state.outfits];
    const prevRecommendations = Array.isArray(state.recommendations) ? [...state.recommendations] : state.recommendations;
    showBlockingSaveOverlay({
      title: `Deleting ${ids.length} ${ids.length === 1 ? "piece" : "pieces"}…`,
      status: state.storageMode === "gdrive"
        ? "Syncing deletion to Google Drive…"
        : "Updating browser storage…",
      note: "Please wait — don't close this tab or click anything until deletion finishes.",
      progress: 10,
    });
    try {
      const result = applyBatchDelete(ids, state.wardrobe, state.outfits, { outfitMode });
      const deletedSet = new Set(ids.map(String));
      state.wardrobe = result.wardrobe;
      state.outfits = result.outfits;
      if (state.wardrobeBackViewIds) {
        deletedSet.forEach((id) => state.wardrobeBackViewIds.delete(id));
      }
      if (Array.isArray(state.recommendations) && state.recommendations.length) {
        state.recommendations = state.recommendations.filter(
          (r) => !(r.item_ids || []).some((oid) => deletedSet.has(String(oid)))
        );
      }
      await persistAll({
        onUploadProgress: createDriveProgressReporter(10, 86, "Syncing deletion to Google Drive"),
      });
      state.wardrobeSelectMode = false;
      state.selectedWardrobeIds = new Set();
      state.pendingBulkDeleteImpact = null;
      updateBlockingSaveOverlay({ status: "Deletion synced!", progress: 100, confirming: false });
      closeModal("bulk-delete-modal");
      renderWardrobe();
      renderSavedOutfits();
      renderStats();
      renderCalendarView();
      populateAnchorSelect();
      renderStylistResults();
      updateStorageIndicators();

      const piecesPhrase = `${result.deletedItemCount} ${result.deletedItemCount === 1 ? "piece" : "pieces"}`;
      const parts = [];
      if (result.deletedOutfitCount > 0) {
        parts.push(`removed ${result.deletedOutfitCount} affected saved ${result.deletedOutfitCount === 1 ? "outfit" : "outfits"}`);
      }
      if (result.updatedOutfitCount > 0) {
        parts.push(`updated ${result.updatedOutfitCount} saved ${result.updatedOutfitCount === 1 ? "outfit" : "outfits"}`);
      }
      toast(parts.length ? `Deleted ${piecesPhrase} and ${parts.join(", ")}.` : `Deleted ${piecesPhrase}.`);
    } catch (err) {
      state.wardrobe = prevWardrobe;
      state.outfits = prevOutfits;
      state.recommendations = prevRecommendations;
      toast(err?.message || "Could not complete batch delete.", true);
    } finally {
      hideBlockingSaveOverlay();
      if (btn) btn.disabled = false;
    }
  });

  // Close modals
  $$("[data-close-modal]").forEach((el) => {
    el.addEventListener("click", () => closeModal(el.dataset.closeModal));
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (state.blockingSaveActive) return;
    const moreSheet = $("#mobile-more-sheet");
    if (moreSheet && !moreSheet.classList.contains("hidden")) {
      closeMobileMoreSheet();
      return;
    }
    const openModals = $$(".modal:not(.hidden)");
    if (openModals.length) {
      closeModal(openModals[openModals.length - 1].id);
    }
  });

  // Edit modal: Category -> Subcategory sync & Custom Subcategory creation
  $("#edit-category").addEventListener("change", (e) => {
    const newCat = e.target.value;
    $("#edit-new-subcat-wrap").classList.add("hidden");
    populateSubcategorySelect($("#edit-subcategory"), newCat, "");
    syncEditCategoryMetadataFields(newCat);
    if (!categoryUsesFit(newCat) && $("#edit-fabric").value.trim() === "Cotton") {
      $("#edit-fabric").value = getDefaultMaterial(newCat);
    } else if (categoryUsesFit(newCat) && $("#edit-fabric").value.trim() === "Leather") {
      $("#edit-fabric").value = "Cotton";
    }
  });

  $("#edit-subcategory").addEventListener("change", (e) => {
    const isNew = e.target.value === "__new__";
    $("#edit-new-subcat-wrap").classList.toggle("hidden", !isNew);
    if (isNew) {
      $("#edit-new-subcat-input").focus();
    }
  });

  async function commitEditCustomSubcat() {
    const raw = $("#edit-new-subcat-input").value.trim();
    const cat = $("#edit-category").value;
    if (!raw) return;
    const created = await registerCustomSubcategory(cat, raw);
    if (created) {
      populateSubcategorySelect($("#edit-subcategory"), cat, created);
      $("#edit-new-subcat-input").value = "";
      $("#edit-new-subcat-wrap").classList.add("hidden");
      toast(`Added subcategory "${created}".`);
    }
  }

  $("#edit-add-subcat-btn").addEventListener("click", commitEditCustomSubcat);
  $("#edit-new-subcat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitEditCustomSubcat();
    }
  });

  // Edit modal: Multi-color picker live label updates, add (opens picker first), and remove
  async function persistInlineEditColors() {
    const id = $("#edit-id")?.value;
    if (!id) return;
    const existing = state.wardrobe.find((i) => i.id === id);
    if (!existing) return;
    const colors = normalizeItemColors({ colors: state.editColors });
    const updated = {
      ...existing,
      colors,
      primary_hex: colors[0].hex,
      primary_color: colors[0].name,
      updated_at: new Date().toISOString(),
    };
    await persistItem(updated);
    renderPdpSummary(updated);
    renderWardrobe();
  }

  $("#edit-add-color-btn").addEventListener("click", (e) => {
    pickNewColor(e.currentTarget, async (picked) => {
      if (!state.editColors.some((c) => c.hex === picked.hex)) {
        state.editColors.push(picked);
        renderEditColorsList();
        await persistInlineEditColors();
      }
    });
  });

  $("#edit-colors-list").addEventListener("input", (e) => {
    if (e.target.type !== "color") return;
    const chip = e.target.closest("[data-edit-color-idx]");
    if (!chip) return;
    const idx = Number(chip.dataset.editColorIdx);
    const hx = e.target.value.toUpperCase();
    const name = nearestFashionColor(hx).name;
    state.editColors[idx] = { hex: hx, name };
    const labelEl = chip.querySelector(".chip-color-label");
    if (labelEl) labelEl.textContent = name;
  });

  $("#edit-colors-list").addEventListener("change", async (e) => {
    if (e.target.type !== "color") return;
    await persistInlineEditColors();
  });

  $("#edit-colors-list").addEventListener("click", async (e) => {
    const rm = e.target.closest("[data-remove-edit-color]");
    if (!rm) return;
    const idx = Number(rm.dataset.removeEditColor);
    if (idx >= 0 && state.editColors.length > 1) {
      state.editColors.splice(idx, 1);
      renderEditColorsList();
      await persistInlineEditColors();
    }
  });

  // PDP quick CTAs
  $("#pdp-style-with-btn")?.addEventListener("click", () => {
    const id = $("#edit-id")?.value;
    if (!id) return;
    closeModal("item-modal");
    switchView("stylist");
    const anchorSel = $("#anchor-select");
    if (anchorSel) anchorSel.value = id;
    generateOutfits();
  });

  $("#pdp-log-calendar-btn")?.addEventListener("click", () => {
    const id = $("#edit-id")?.value;
    if (!id) return;
    closeModal("item-modal");
    const todayStr = todayPlainDateStr();
    const p = parsePlainDate(todayStr);
    state.calendarSelectedDate = todayStr;
    if (p) {
      state.calendarYear = p.year;
      state.calendarMonth = p.month;
    }
    state.calendarMode = "custom";
    state.calendarCustomSelectedIds = [id];
    state.calendarCustomSearch = "";
    if ($("#calendar-piece-search")) $("#calendar-piece-search").value = "";
    switchView("calendar");
    $("#calendar-day-panel")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  function openImageLightbox(item) {
    if (!item) return;
    const titleEl = $("#image-lightbox-title");
    const imgEl = $("#image-lightbox-img");
    const tabsEl = $("#image-lightbox-tabs");
    if (!imgEl) return;
    if (titleEl) titleEl.textContent = item.name || "Garment Photo";

    const views = [{ key: "front", label: "Front", src: item.image_data || "" }];
    if (item.back_image_data) views.push({ key: "back", label: "Back", src: item.back_image_data });
    const origUrl = state.editPhotoSide === "back" ? item.original_back_image_data : item.original_image_data;
    const curUrl = state.editPhotoSide === "back" ? item.back_image_data : item.image_data;
    if (origUrl && origUrl !== curUrl) {
      views.push({ key: "original", label: "Original", src: origUrl });
    }
    const startKey = state.editPhotoPreviewOriginal && views.some((v) => v.key === "original")
      ? "original"
      : state.editPhotoSide === "back" && views.some((v) => v.key === "back")
      ? "back"
      : "front";
    const startView = views.find((v) => v.key === startKey) || views[0];
    imgEl.src = startView.src || WARDROBE_PLACEHOLDER_IMG;
    imgEl.alt = `${item.name || "Garment"} (${startView.label})`;

    if (tabsEl) {
      tabsEl.classList.toggle("hidden", views.length <= 1);
      tabsEl.innerHTML = views
        .map(
          (v) =>
            `<button type="button" class="pill${v.key === startKey ? " active" : ""}" data-lightbox-src="${esc(v.src)}" data-lightbox-label="${esc(v.label)}">${esc(v.label)}</button>`
        )
        .join("");
    }
    openModal("image-lightbox-modal");
  }

  $("#pdp-photo-zoom-frame")?.addEventListener("click", (e) => {
    if (e.target.closest("#pdp-fb-corner-btn")) return;
    const item = state.wardrobe.find((i) => i.id === $("#edit-id")?.value);
    if (item) openImageLightbox(item);
  });

  $("#pdp-photo-zoom-frame")?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest("#pdp-fb-corner-btn")) return;
    e.preventDefault();
    const item = state.wardrobe.find((i) => i.id === $("#edit-id")?.value);
    if (item) openImageLightbox(item);
  });

  $("#image-lightbox-tabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-lightbox-src]");
    if (!btn) return;
    const imgEl = $("#image-lightbox-img");
    if (imgEl) {
      imgEl.src = btn.dataset.lightboxSrc || WARDROBE_PLACEHOLDER_IMG;
      imgEl.alt = `${$("#image-lightbox-title")?.textContent || "Garment"} (${btn.dataset.lightboxLabel || ""})`;
    }
    $$("#image-lightbox-tabs [data-lightbox-src]").forEach((b) => b.classList.toggle("active", b === btn));
  });

  $("#pdp-fb-corner-btn")?.addEventListener("click", () => {
    const item = state.wardrobe.find((i) => i.id === $("#edit-id")?.value);
    if (!item || !item.back_image_data) return;
    const nextSide = state.editPhotoSide === "back" && !state.editPhotoPreviewOriginal ? "front" : "back";
    state.editPhotoSide = nextSide;
    state.editPhotoPreviewOriginal = false;
    syncEditModalPhotoUI(item);
  });

  // PDP thumbnail rail (Front / Back / + Back / Original preview)
  $("#pdp-thumb-rail")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pdp-thumb]");
    if (!btn) return;
    const action = btn.dataset.pdpThumb;
    if (action === "add-back") {
      $("#edit-back-photo-input")?.click();
      return;
    }
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    if (action === "front") {
      state.editPhotoSide = "front";
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(item);
    } else if (action === "back" && item.back_image_data) {
      state.editPhotoSide = "back";
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(item);
    } else if (action === "original") {
      state.editPhotoPreviewOriginal = true;
      syncEditModalPhotoUI(item);
    }
  });

  // Edit garment save
  $("#edit-item-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("#edit-id").value;
    const existing = state.wardrobe.find((i) => i.id === id);
    if (!existing) return;

    const cat = $("#edit-category").value;
    let subcat = $("#edit-subcategory").value;
    if (subcat === "__new__") {
      const customVal = $("#edit-new-subcat-input").value.trim();
      subcat = (await registerCustomSubcategory(cat, customVal)) || getSubcategoriesForCategory(cat)[0];
    }

    const colors = normalizeItemColors({ colors: state.editColors });
    const updated = {
      ...existing,
      name: $("#edit-name").value.trim(),
      brand: $("#edit-brand").value.trim(),
      category: cat,
      subcategory: subcat,
      colors,
      primary_hex: colors[0].hex,
      primary_color: colors[0].name,
      pattern: $("#edit-pattern").value.trim(),
      fabric: $("#edit-fabric").value.trim() || getDefaultMaterial(cat),
      fit: categoryUsesFit(cat) ? $("#edit-fit").value : "",
      formality: Number($("#edit-formality").value),
      temp_min_f: inputTempToF($("#edit-tmin").value),
      temp_max_f: inputTempToF($("#edit-tmax").value),
      seasons: $$("#edit-seasons input:checked").map((c) => c.value),
      weather_tags: $$("#edit-weather-tags input:checked").map((c) => c.value),
      style_tags: $("#edit-style-tags").value.split(",").map((s) => s.trim()).filter(Boolean),
      notes: $("#edit-notes").value.trim(),
      front_photo_quality: existing.front_photo_quality
        ? syncPhotoQualityFlags(existing.front_photo_quality, {
            category: cat,
            hasBack: Boolean(existing.back_image_data),
          })
        : null,
      manually_edited: true,
      schema_version: CURRENT_SCHEMA_VERSION,
      metadata_version: CURRENT_METADATA_VERSION,
      updated_at: new Date().toISOString(),
    };
    await persistItem(updated);
    renderPdpSummary(updated);
    closeModal("item-modal");
    renderWardrobe();
    renderStats();
    toast("Piece details saved.");
  });

  async function rescanOpenEditItem({ extraHint = "", openEditAccordion = false } = {}) {
    const id = $("#edit-id").value;
    const item = state.wardrobe.find((i) => i.id === id);
    if (!item) return;
    const rescanBtn = $("#rescan-item-btn");
    const bannerBtn = $("#pdp-photo-rescan-btn");
    const bannerEl = $("#pdp-photo-rescan-banner");
    if (rescanBtn?.disabled) return;
    if (rescanBtn) {
      rescanBtn.disabled = true;
      rescanBtn.textContent = "↻ Re-scanning...";
    }
    if (bannerBtn) {
      bannerBtn.disabled = true;
      bannerBtn.textContent = "↻ Re-scanning...";
    }
    try {
      const isRasterFront = (item.image_data || "").startsWith("data:image/") && !item.image_data.startsWith("data:image/svg");
      const isRasterBack = (item.back_image_data || "").startsWith("data:image/") && !item.back_image_data.startsWith("data:image/svg");
      const [scanFront, scanBack, localQuality] = await Promise.all([
        isRasterFront ? shrinkDataUrlForScan(item.image_data) : Promise.resolve(""),
        isRasterBack ? shrinkDataUrlForScan(item.back_image_data) : Promise.resolve(""),
        evaluateDataUrlPhotoQuality(item.original_image_data || item.image_data),
      ]);
      const combinedHint = [$("#edit-name").value.trim(), String(extraHint || "").trim()]
        .filter(Boolean)
        .join(" — ");
      const res = await api("/api/analyze", {
        method: "POST",
        body: JSON.stringify({
          image_data: scanFront,
          back_image_data: scanBack,
          filename: item.name,
          hint: combinedHint,
          dominant_hex: state.editColors[0]?.hex || item.primary_hex,
          extracted_hexes: state.editColors.map((c) => c.hex),
          existing_subcategories: getAllSubcategoriesMap(),
          ...getAiPayload(),
        }),
      });
      const a = res.analysis || {};
      if (res.quota) applyQuotaUpdate(res.quota);
      if (a.quality_ok === false) {
        toast(a.quality_reason || "Photo could not be re-scanned automatically; keeping existing details.", true);
        return;
      }
      if (a.name) $("#edit-name").value = a.name;
      $("#edit-brand").value = a.brand || $("#edit-brand").value;
      const nextCat = a.category || $("#edit-category").value;
      $("#edit-category").value = nextCat;
      populateSubcategorySelect($("#edit-subcategory"), nextCat, a.subcategory || $("#edit-subcategory").value);
      state.editColors = normalizeItemColors(a);
      renderEditColorsList();
      if (a.pattern) $("#edit-pattern").value = a.pattern;
      $("#edit-fabric").value = a.fabric || getDefaultMaterial(nextCat);
      $("#edit-fit").value = a.fit || "Regular";
      syncEditCategoryMetadataFields(nextCat);
      if (Number.isFinite(Number(a.formality))) {
        $("#edit-formality").value = String(Math.min(5, Math.max(1, Number(a.formality))));
      }
      if (Number.isFinite(Number(a.temp_min_f))) $("#edit-tmin").value = fToInputTemp(Number(a.temp_min_f));
      if (Number.isFinite(Number(a.temp_max_f))) $("#edit-tmax").value = fToInputTemp(Number(a.temp_max_f));
      if (Array.isArray(a.seasons) && a.seasons.length) {
        $$("#edit-seasons input[type='checkbox']").forEach((cb) => {
          cb.checked = a.seasons.includes(cb.value);
        });
      }
      if (Array.isArray(a.weather_tags)) {
        $$("#edit-weather-tags input[type='checkbox']").forEach((cb) => {
          cb.checked = a.weather_tags.includes(cb.value);
        });
      }
      $("#edit-style-tags").value = (a.style_tags || []).join(", ");
      $("#edit-notes").value = a.notes || "";
      const nextQuality = buildCombinedPhotoQuality({
        localQuality,
        aiScore: a.front_photo_quality_pct ?? res.front_photo_quality_pct ?? null,
        aiTip: a.photo_quality_tip ?? res.photo_quality_tip ?? "",
        aiRecommendBack: Boolean(a.recommend_back_photo ?? res.recommend_back_photo),
        category: nextCat,
        hasBack: Boolean(item.back_image_data),
      });
      const updatedQualityItem = {
        ...item,
        front_photo_quality: nextQuality,
        schema_version: CURRENT_SCHEMA_VERSION,
        metadata_version: CURRENT_METADATA_VERSION,
        updated_at: new Date().toISOString(),
      };
      await persistItem(updatedQualityItem);
      hidePdpPhotoRescanBanner();
      if (openEditAccordion) {
        const acc = $("#pdp-acc-edit");
        if (acc) acc.open = true;
      }
      if (state.editingItemId === id) {
        renderPdpSummary(getDraftEditItemFromForm(updatedQualityItem));
      }
      if (a.ai_warning) {
        toast(`${a.ai_warning} Used Basic Scan instead. Review and click Save Changes.`, true);
      } else {
        toast(["gemini", "openai", "claude"].includes(a.ai_source) ? "AI re-scanned piece. Review and click Save Changes." : "Basic Scan re-scanned piece. Review and click Save Changes.");
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      if (rescanBtn) {
        rescanBtn.disabled = false;
        rescanBtn.textContent = isGeminiAiActive() ? "↻ Re-scan with AI" : "↻ Re-scan (Basic Scan)";
      }
      if (bannerBtn) {
        const bannerSide = bannerEl?.dataset?.rescanSide || "back";
        bannerBtn.disabled = false;
        bannerBtn.textContent = isGeminiAiActive()
          ? (bannerSide === "back" ? "↻ Rescan Front + Back with AI" : "↻ Rescan with AI")
          : (bannerSide === "back" ? "↻ Rescan Front + Back (Basic Scan)" : "↻ Rescan (Basic Scan)");
      }
    }
  }

  $("#rescan-item-btn")?.addEventListener("click", async () => {
    await rescanOpenEditItem({ openEditAccordion: true });
  });

  $("#pdp-photo-rescan-btn")?.addEventListener("click", async () => {
    await rescanOpenEditItem({
      extraHint: $("#pdp-photo-rescan-hint")?.value || "",
      openEditAccordion: true,
    });
  });

  $("#pdp-photo-rescan-dismiss-btn")?.addEventListener("click", () => {
    hidePdpPhotoRescanBanner();
  });

  async function adjustEditWearCount(delta) {
    const id = $("#edit-id").value;
    const item = state.wardrobe.find((i) => i.id === id);
    if (!item) return;
    const prev = item.wear_count || 0;
    const next = Math.max(0, prev + delta);
    if (next === prev) return;
    const updated = { ...item, wear_count: next, updated_at: new Date().toISOString() };
    await persistItem(updated);
    $("#edit-wear-count").textContent = updated.wear_count;
    if ($("#wear-dec-btn")) $("#wear-dec-btn").disabled = updated.wear_count <= 0;
    renderPdpSummary(updated);
    renderWardrobe();
    renderStats();
    toast(delta > 0 ? "Wear logged!" : "Wear removed.");
  }

  $("#wear-inc-btn")?.addEventListener("click", () => adjustEditWearCount(1));
  $("#wear-dec-btn")?.addEventListener("click", () => adjustEditWearCount(-1));

  $("#delete-item-btn").addEventListener("click", () => {
    const id = $("#edit-id").value;
    const affected = (state.outfits || []).filter(
      (o) => Array.isArray(o.item_ids) && o.item_ids.includes(id)
    );
    const msgEl = $("#delete-confirm-msg");
    if (msgEl) {
      if (affected.length === 0) {
        msgEl.textContent = "Remove this piece from your wardrobe?";
      } else {
        const preview = affected
          .slice(0, 3)
          .map((o) => `"${o.name}"`)
          .join(", ");
        const extra = affected.length > 3 ? ` and ${affected.length - 3} more` : "";
        msgEl.innerHTML =
          `This piece is used in <strong>${affected.length} saved look${affected.length === 1 ? "" : "s"}</strong> (${esc(preview)}${esc(extra)}). ` +
          `Deleting it will also permanently delete ${affected.length === 1 ? "that 1 saved look" : `all ${affected.length} affected saved looks`}. Continue?`;
      }
    }
    $("#delete-item-btn")?.classList.add("hidden");
    $("#delete-confirm-box")?.classList.remove("hidden");
  });

  $("#confirm-delete-cancel-btn")?.addEventListener("click", () => {
    $("#delete-confirm-box")?.classList.add("hidden");
    $("#delete-item-btn")?.classList.remove("hidden");
  });

  $("#confirm-delete-yes-btn")?.addEventListener("click", async () => {
    if (state.blockingSaveActive) return;
    const yesBtn = $("#confirm-delete-yes-btn");
    const id = $("#edit-id").value;
    const affected = (state.outfits || []).filter(
      (o) => Array.isArray(o.item_ids) && o.item_ids.includes(id)
    );
    const affectedIds = new Set(affected.map((o) => o.id));
    const prevWardrobe = [...state.wardrobe];
    const prevOutfits = [...state.outfits];
    if (yesBtn) yesBtn.disabled = true;
    showBlockingSaveOverlay({
      title: "Removing piece…",
      status: state.storageMode === "gdrive"
        ? "Syncing deletion to Google Drive…"
        : "Updating browser storage…",
      note: "Please wait — don't close this tab or click anything until deletion finishes.",
      progress: 10,
    });
    try {
      if (affectedIds.size > 0) {
        state.outfits = state.outfits.filter((o) => !affectedIds.has(o.id));
      }
      await removeItem(id, {
        onUploadProgress: createDriveProgressReporter(10, 86, "Syncing deletion to Google Drive"),
      });
      if (affectedIds.size > 0 && state.storageMode !== "gdrive") {
        await Promise.all(affected.map((o) => LocalBrowserStore.deleteOutfit(o.id)));
      }
      updateBlockingSaveOverlay({ status: "Piece removed!", progress: 100, confirming: false });
      closeModal("item-modal");
      renderWardrobe();
      renderSavedOutfits();
      renderStats();
      updateStorageIndicators();
      toast(
        affected.length > 0
          ? `Piece removed and ${affected.length} affected saved look${affected.length === 1 ? "" : "s"} deleted.`
          : "Piece removed."
      );
    } catch (err) {
      state.wardrobe = prevWardrobe;
      state.outfits = prevOutfits;
      toast(err?.message || "Could not remove piece.", true);
    } finally {
      hideBlockingSaveOverlay();
      if (yesBtn) yesBtn.disabled = false;
    }
  });

  $("#edit-photo-tabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-edit-photo-side]");
    if (!btn) return;
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    state.editPhotoSide = btn.dataset.editPhotoSide;
    state.editPhotoPreviewOriginal = false;
    syncEditModalPhotoUI(item);
  });

  $("#pdp-photo-quality-box")?.addEventListener("click", (e) => {
    const trigger = e.target.closest("[data-pdp-trigger]");
    if (!trigger) return;
    if (trigger.dataset.pdpTrigger === "replace-front") {
      $("#edit-front-photo-input")?.click();
    } else if (trigger.dataset.pdpTrigger === "add-back") {
      $("#edit-back-photo-btn")?.click();
    }
  });

  $("#pdp-stale-meta-box")?.addEventListener("click", (e) => {
    const trigger = e.target.closest("[data-pdp-trigger='rescan-item']");
    if (!trigger) return;
    const acc = $("#pdp-acc-edit");
    if (acc) acc.open = true;
    $("#rescan-item-btn")?.click();
  });

  $("#edit-replace-front-photo-btn")?.addEventListener("click", () => $("#edit-front-photo-input")?.click());
  $("#edit-front-photo-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    try {
      const res = await processImageFile(file);
      const nextQuality = buildCombinedPhotoQuality({
        localQuality: res.photoQuality,
        aiScore: null,
        aiTip: "",
        aiRecommendBack: false,
        category: item.category,
        hasBack: Boolean(item.back_image_data),
      });
      const updated = {
        ...item,
        image_data: res.dataUrl,
        original_image_data: res.dataUrl,
        studio_generated_front: false,
        cutout_applied_front: false,
        photo_mode_front: "original",
        front_photo_quality: nextQuality,
        updated_at: new Date().toISOString(),
      };
      await persistItem(updated);
      state.editPhotoSide = "front";
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(updated);
      renderPdpSummary(updated);
      renderWardrobe();
      showPdpPhotoRescanBanner("front");
      toast(`Front photo updated — quality score: ${nextQuality.score}%.`);
    } catch (err) {
      toast(err.message || "Could not load front photo.", true);
    }
  });

  $("#edit-back-photo-btn")?.addEventListener("click", () => $("#edit-back-photo-input")?.click());
  $("#edit-back-photo-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    try {
      const processed = await processImageFile(file);
      const nextQuality = item.front_photo_quality
        ? syncPhotoQualityFlags(item.front_photo_quality, {
            category: item.category,
            hasBack: true,
          })
        : null;
      const updated = {
        ...item,
        back_image_data: processed.dataUrl,
        original_back_image_data: processed.dataUrl,
        studio_generated_back: false,
        photo_mode_back: "original",
        ...(nextQuality ? { front_photo_quality: nextQuality } : {}),
        updated_at: new Date().toISOString(),
      };
      await persistItem(updated);
      state.editPhotoSide = "back";
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(updated);
      renderPdpSummary(updated);
      renderWardrobe();
      showPdpPhotoRescanBanner("back");
      toast("Back photo added! Click Rescan below if you want AI to refresh details with Front + Back.");
    } catch (err) {
      toast(err.message || "Could not load back photo.", true);
    }
  });

  $("#edit-remove-back-btn")?.addEventListener("click", async () => {
    const rmBtn = $("#edit-remove-back-btn");
    if (rmBtn?.disabled) return;
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item || !item.back_image_data) return;
    const nextQuality = item.front_photo_quality
      ? syncPhotoQualityFlags(item.front_photo_quality, {
          category: item.category,
          hasBack: false,
        })
      : null;
    const updated = {
      ...item,
      back_image_data: "",
      original_back_image_data: "",
      studio_generated_back: false,
      ...(nextQuality ? { front_photo_quality: nextQuality } : {}),
      updated_at: new Date().toISOString(),
    };
    if (rmBtn) rmBtn.disabled = true;
    try {
      await persistItem(updated);
      state.editPhotoSide = "front";
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(updated);
      renderPdpSummary(updated);
      renderWardrobe();
      hidePdpPhotoRescanBanner();
      toast("Removed back photo.");
    } catch (err) {
      toast(err?.message || "Could not remove back photo.", true);
    } finally {
      if (rmBtn) rmBtn.disabled = false;
    }
  });

  $("#edit-cutout-photo-btn")?.addEventListener("click", async () => {
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    const side = state.editPhotoSide === "back" && item.back_image_data ? "back" : "front";
    const origKeep =
      side === "back"
        ? item.original_back_image_data || item.back_image_data
        : item.original_image_data || item.image_data;
    if (!origKeep) return;
    const btn = $("#edit-cutout-photo-btn");
    const idleLabel = side === "back" ? "✂ Free Cutout Back ($0)" : "✂ Free Cutout Front ($0)";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Loading cutout...";
    }
    try {
      const res = await runFreeCutoutOnDataUrl(origKeep, (statusMsg) => {
        if (btn && statusMsg) btn.textContent = statusMsg;
      });
      if (!res?.imageUrl || res.isEmpty) {
        toast("Free cutout looked empty — kept original photo.", true);
        return;
      }
      const updated = {
        ...item,
        ...(side === "back"
          ? {
              back_image_data: res.imageUrl,
              original_back_image_data: origKeep,
              studio_generated_back: false,
              photo_mode_back: "free-cutout",
            }
          : {
              image_data: res.imageUrl,
              original_image_data: origKeep,
              studio_generated_front: false,
              photo_mode_front: "free-cutout",
            }),
        updated_at: new Date().toISOString(),
      };
      await persistItem(updated);
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(updated);
      renderWardrobe();
      toast(`Created free ${side} blank-BG cutout ($0 on-device)!`);
    } catch (err) {
      toast(err?.message || "On-device cutout failed — kept original photo.", true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = idleLabel;
      }
    }
  });

  $("#edit-rebuild-photo-toggle-btn")?.addEventListener("click", () => {
    const box = $("#edit-rebuild-photo-box");
    if (!box) return;
    const opening = box.classList.contains("hidden");
    box.classList.toggle("hidden", !opening);
    if (opening) $("#edit-rebuild-context")?.focus();
  });

  $("#edit-rebuild-cancel-btn")?.addEventListener("click", () => {
    $("#edit-rebuild-photo-box")?.classList.add("hidden");
  });

  $("#edit-rebuild-context")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("#edit-rebuild-run-btn")?.click();
    }
  });

  $("#edit-rebuild-revert-btn")?.addEventListener("click", async () => {
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    const side = state.editPhotoSide === "back" && item.back_image_data ? "back" : "front";
    const orig = side === "back" ? item.original_back_image_data : item.original_image_data;
    if (!orig) return;
    const updated = {
      ...item,
      ...(side === "back"
        ? { back_image_data: orig, studio_generated_back: false, photo_mode_back: "original" }
        : { image_data: orig, studio_generated_front: false, photo_mode_front: "original" }),
      updated_at: new Date().toISOString(),
    };
    await persistItem(updated);
    state.editPhotoPreviewOriginal = false;
    syncEditModalPhotoUI(updated);
    renderWardrobe();
    toast(`Reverted ${side} photo to original.`);
  });

  $("#edit-rebuild-run-btn")?.addEventListener("click", async () => {
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    if (!hasEffectiveImageAi()) {
      toast("Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings (or use Free Cutout) to rebuild studio photos.", true);
      return;
    }
    const side = state.editPhotoSide === "back" && item.back_image_data ? "back" : "front";
    const sourceUrl =
      side === "back"
        ? item.original_back_image_data || item.back_image_data
        : item.original_image_data || item.image_data;
    const btn = $("#edit-rebuild-run-btn");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Generating...";
    }
    try {
      const res = await requestStudioPhoto({
        sourceDataUrl: sourceUrl,
        side,
        itemName: $("#edit-name")?.value.trim() || item.name,
        category: $("#edit-category")?.value || item.category,
        subcategory: $("#edit-subcategory")?.value || item.subcategory,
        primaryColor: state.editColors[0]?.name || item.primary_color || "",
        extraContext: $("#edit-rebuild-context")?.value.trim() || "",
      });
      if (!res?.imageUrl) {
        if (res?.spend_cap_exceeded) loadUserQuota();
        toast(res?.warning || "Could not generate studio photo.", true);
        return;
      }
      const origKeep =
        side === "back"
          ? item.original_back_image_data || item.back_image_data
          : item.original_image_data || item.image_data;
      const updated = {
        ...item,
        ...(side === "back"
          ? { back_image_data: res.imageUrl, original_back_image_data: origKeep, studio_generated_back: true, photo_mode_back: "ai-studio" }
          : { image_data: res.imageUrl, original_image_data: origKeep, studio_generated_front: true, photo_mode_front: "ai-studio" }),
        updated_at: new Date().toISOString(),
      };
      await persistItem(updated);
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(updated);
      renderWardrobe();
      $("#edit-rebuild-photo-box")?.classList.add("hidden");
      if ($("#edit-rebuild-context")) $("#edit-rebuild-context").value = "";
      toast(`Rebuilt ${side} studio photo with ${res.used_owner_key ? "Owner Paid Studio Image Key" : res.provider === "openai" ? "OpenAI" : "Gemini"}!`);
    } catch (err) {
      toast(err.message || "Could not generate studio photo.", true);
      if (/spend cap|\$10/i.test(String(err?.message || ""))) loadUserQuota();
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Generate Studio Photo";
      }
    }
  });

  // Upload & Dropzone -> Stage Photos
  const dropZone = $("#drop-zone");
  const photoInput = $("#photo-input");
  $("#pick-photos-btn").addEventListener("click", () => {
    if (state.stagedItems.length >= MAX_UPLOAD_BATCH_SIZE) {
      toast(
        `Batch limit reached (${MAX_UPLOAD_BATCH_SIZE}/${MAX_UPLOAD_BATCH_SIZE} staged). Scan or clear this batch before adding more photos.`,
        true
      );
      return;
    }
    photoInput.click();
  });
  photoInput.addEventListener("change", (e) => {
    handleSelectedFiles(e.target.files);
    e.target.value = "";
  });
  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("drag-over");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
    const dtItems = Array.from(e.dataTransfer?.items || []);
    const hasFolderDrop = dtItems.some((it) => {
      if (typeof it?.webkitGetAsEntry !== "function") return false;
      const entry = it.webkitGetAsEntry();
      return Boolean(entry && entry.isDirectory);
    });
    const droppedFiles = e.dataTransfer?.files || [];
    if (hasFolderDrop) {
      toast(
        `Whole-folder drops aren't supported — please batch-select up to ${MAX_UPLOAD_BATCH_SIZE} photos instead.`,
        true
      );
      const hasNonDirFile =
        Array.from(droppedFiles).some((f) => String(f?.type || "").startsWith("image/")) ||
        dtItems.some((it) => {
          if (it?.kind !== "file") return false;
          if (typeof it.webkitGetAsEntry === "function") {
            const entry = it.webkitGetAsEntry();
            return Boolean(entry && entry.isFile);
          }
          return false;
        });
      if (!hasNonDirFile) return;
      handleSelectedFiles(droppedFiles, { hadFolderDrop: true });
      return;
    }
    handleSelectedFiles(droppedFiles);
  });

  // Staged Photos Workspace (Type pre-tag & Front+Back pairing)
  $("#staged-grid")?.addEventListener("change", (e) => {
    const catSel = e.target.closest("[data-staged-cat]");
    if (catSel) {
      const item = state.stagedItems.find((s) => s.stagedId === catSel.dataset.stagedCat);
      if (item) {
        item.userCategory = catSel.value;
        if (["shoes", "accessories"].includes(item.userCategory)) {
          state.selectedStagedIds = state.selectedStagedIds.filter((id) => id !== item.stagedId);
          if (item.back) {
            state.stagedItems.push({ stagedId: uid(), front: item.back, back: null, userCategory: "" });
            item.back = null;
          }
        }
        renderStagedItems();
      }
      return;
    }
    const dupKeep = e.target.closest("[data-staged-dup-keep]");
    if (dupKeep) {
      const item = state.stagedItems.find((s) => s.stagedId === dupKeep.dataset.stagedDupKeep);
      if (item) {
        item.duplicateKeepAnyway = Boolean(dupKeep.checked);
        renderStagedItems();
      }
      return;
    }
    const cb = e.target.closest("[data-staged-select]");
    if (cb) {
      const id = cb.dataset.stagedSelect;
      if (cb.checked) {
        if (!state.selectedStagedIds.includes(id)) state.selectedStagedIds.push(id);
      } else {
        state.selectedStagedIds = state.selectedStagedIds.filter((x) => x !== id);
      }
      cb.closest(".staged-card")?.classList.toggle("is-selected", cb.checked);
      updateStagedPairButton();
    }
  });

  $("#staged-grid")?.addEventListener("click", (e) => {
    const rmBtn = e.target.closest("[data-staged-remove]");
    if (rmBtn) {
      const id = rmBtn.dataset.stagedRemove;
      state.stagedItems = state.stagedItems.filter((s) => s.stagedId !== id);
      state.selectedStagedIds = state.selectedStagedIds.filter((x) => x !== id);
      refreshStagedDuplicates().then(renderStagedItems);
      return;
    }
    const swapBtn = e.target.closest("[data-staged-swap]");
    if (swapBtn) {
      const item = state.stagedItems.find((s) => s.stagedId === swapBtn.dataset.stagedSwap);
      if (item && item.back) {
        const tmp = item.front;
        item.front = item.back;
        item.back = tmp;
        renderStagedItems();
      }
      return;
    }
    const unpairBtn = e.target.closest("[data-staged-unpair]");
    if (unpairBtn) {
      const idx = state.stagedItems.findIndex((s) => s.stagedId === unpairBtn.dataset.stagedUnpair);
      if (idx >= 0 && state.stagedItems[idx].back) {
        const backPhoto = state.stagedItems[idx].back;
        state.stagedItems[idx].back = null;
        state.stagedItems.splice(idx + 1, 0, {
          stagedId: uid(),
          front: backPhoto,
          back: null,
          userCategory: state.stagedItems[idx].userCategory || "",
        });
        renderStagedItems();
      }
    }
  });

  $("#pair-staged-btn")?.addEventListener("click", () => {
    if (state.selectedStagedIds.length !== 2) return;
    const [idA, idB] = state.selectedStagedIds;
    const idxA = state.stagedItems.findIndex((s) => s.stagedId === idA);
    const idxB = state.stagedItems.findIndex((s) => s.stagedId === idB);
    if (idxA < 0 || idxB < 0) return;
    const first = state.stagedItems[Math.min(idxA, idxB)];
    const second = state.stagedItems[Math.max(idxA, idxB)];
    first.back = second.front;
    if (!first.userCategory && second.userCategory) first.userCategory = second.userCategory;
    state.stagedItems.splice(Math.max(idxA, idxB), 1);
    state.selectedStagedIds = [];
    renderStagedItems();
    toast("Paired as Front + Back of the same piece!");
  });

  $("#remove-staged-dups-btn")?.addEventListener("click", async () => {
    const before = state.stagedItems.length;
    state.stagedItems = state.stagedItems.filter((s) => !s.preScanDuplicate || s.duplicateKeepAnyway);
    const removed = before - state.stagedItems.length;
    const validIds = new Set(state.stagedItems.map((s) => s.stagedId));
    state.selectedStagedIds = state.selectedStagedIds.filter((id) => validIds.has(id));
    await refreshStagedDuplicates();
    renderStagedItems();
    toast(`Removed ${removed} exact duplicate ${removed === 1 ? "photo" : "photos"}.`);
  });

  $("#clear-staged-btn")?.addEventListener("click", () => {
    state.stagedItems = [];
    state.selectedStagedIds = [];
    renderStagedItems();
  });

  $("#start-staged-scan-btn")?.addEventListener("click", runStagedBatchScan);

  // Scan Queue delegated interactions (category/subcat, custom subcat, multi-color, save/discard)
  $("#scan-queue").addEventListener("change", (e) => {
    const card = e.target.closest(".queue-card");
    if (!card) return;
    const idx = Number(card.dataset.qIdx);
    syncQueueDomFieldsToState(idx);

    if (e.target.dataset.qField === "category") {
      const cat = e.target.value;
      const q = state.scanQueue[idx];
      q.category = cat;
      q.subcategory = getSubcategoriesForCategory(cat)[0];
      if (!categoryUsesFit(cat)) {
        q.fit = "";
        if ((q.fabric || "").trim() === "Cotton") q.fabric = getDefaultMaterial(cat);
      } else {
        if (!q.fit) q.fit = "Regular";
        if ((q.fabric || "").trim() === "Leather") q.fabric = "Cotton";
      }
      if (q.front_photo_quality) {
        q.front_photo_quality = syncPhotoQualityFlags(q.front_photo_quality, {
          category: cat,
          hasBack: Boolean(q.back_image_data),
        });
      }
      renderScanQueue();
    } else if (e.target.dataset.qField === "subcategory") {
      const wrap = card.querySelector(`[data-q-new-subcat-wrap="${idx}"]`);
      if (e.target.value === "__new__") {
        wrap?.classList.remove("hidden");
        card.querySelector(`[data-q-new-subcat-input="${idx}"]`)?.focus();
      } else {
        wrap?.classList.add("hidden");
        state.scanQueue[idx].subcategory = e.target.value;
      }
    }
  });

  $("#scan-queue").addEventListener("input", (e) => {
    const pickerKey = e.target.dataset.qColorPicker;
    if (!pickerKey) return;
    const [qIdxStr, cIdxStr] = pickerKey.split(":");
    const qIdx = Number(qIdxStr);
    const cIdx = Number(cIdxStr);
    const q = state.scanQueue[qIdx];
    if (!q) return;
    q.colors = normalizeItemColors(q);
    const hx = e.target.value.toUpperCase();
    const name = nearestFashionColor(hx).name;
    q.colors[cIdx] = { hex: hx, name };
    const chip = e.target.closest(".color-picker-chip");
    const labelEl = chip?.querySelector(".chip-color-label");
    if (labelEl) labelEl.textContent = name;
  });

  $("#scan-queue").addEventListener("click", async (e) => {
    const rebuildToggleBtn = e.target.closest("[data-q-rebuild-toggle]");
    if (rebuildToggleBtn) {
      const [idxStr, side] = rebuildToggleBtn.dataset.qRebuildToggle.split(":");
      const idx = Number(idxStr);
      const q = state.scanQueue[idx];
      if (q) {
        syncQueueDomFieldsToState(idx);
        q.rebuildSide = q.rebuildSide === side ? "" : side;
        renderScanQueue();
        if (q.rebuildSide) {
          document.querySelector(`[data-q-rebuild-input="${idx}:${q.rebuildSide}"]`)?.focus();
        }
      }
      return;
    }
    const rebuildCancelBtn = e.target.closest("[data-q-rebuild-cancel]");
    if (rebuildCancelBtn) {
      const idx = Number(rebuildCancelBtn.dataset.qRebuildCancel);
      const q = state.scanQueue[idx];
      if (q) {
        syncQueueDomFieldsToState(idx);
        q.rebuildSide = "";
        renderScanQueue();
      }
      return;
    }
    const cutoutBtn = e.target.closest("[data-q-cutout]");
    if (cutoutBtn) {
      const [idxStr, side] = cutoutBtn.dataset.qCutout.split(":");
      const idx = Number(idxStr);
      const q = state.scanQueue[idx];
      if (!q) return;
      syncQueueDomFieldsToState(idx);
      const sourceUrl =
        side === "back"
          ? q.original_back_image_data || q.back_image_data
          : q.original_image_data || q.image_data;
      if (!sourceUrl) return;
      const idleText = side === "back" ? "✂ Cutout Back" : "✂ Cutout Front";
      cutoutBtn.disabled = true;
      cutoutBtn.textContent = "Loading...";
      try {
        const res = await runFreeCutoutOnDataUrl(sourceUrl, (statusMsg) => {
          if (statusMsg) cutoutBtn.textContent = statusMsg;
        });
        if (!res?.imageUrl || res.isEmpty) {
          toast("Free cutout looked empty — kept original photo.", true);
          return;
        }
        if (side === "back") {
          if (!q.original_back_image_data) q.original_back_image_data = q.back_image_data;
          q.back_image_data = res.imageUrl;
          q.studio_generated_back = false;
          q.photo_mode_back = "free-cutout";
        } else {
          if (!q.original_image_data) q.original_image_data = q.image_data;
          q.image_data = res.imageUrl;
          q.studio_generated_front = false;
          q.photo_mode_front = "free-cutout";
        }
        renderScanQueue();
        toast(`Created free ${side} blank-BG cutout ($0 on-device)!`);
      } catch (err) {
        toast(err?.message || "On-device cutout failed — kept original photo.", true);
      } finally {
        cutoutBtn.disabled = false;
        cutoutBtn.textContent = idleText;
      }
      return;
    }
    const revertPhotoBtn = e.target.closest("[data-q-revert-photo]");
    if (revertPhotoBtn) {
      const [idxStr, side] = revertPhotoBtn.dataset.qRevertPhoto.split(":");
      const idx = Number(idxStr);
      const q = state.scanQueue[idx];
      if (q) {
        syncQueueDomFieldsToState(idx);
        if (side === "back" && q.original_back_image_data) {
          q.back_image_data = q.original_back_image_data;
          q.studio_generated_back = false;
          q.photo_mode_back = "original";
        } else if (q.original_image_data) {
          q.image_data = q.original_image_data;
          q.studio_generated_front = false;
          q.photo_mode_front = "original";
        }
        renderScanQueue();
        toast(`Reverted ${side} photo to original.`);
      }
      return;
    }
    const rebuildRunBtn = e.target.closest("[data-q-rebuild-run]");
    if (rebuildRunBtn) {
      const [idxStr, side] = rebuildRunBtn.dataset.qRebuildRun.split(":");
      const idx = Number(idxStr);
      const q = state.scanQueue[idx];
      if (!q) return;
      if (!hasEffectiveImageAi()) {
        toast("Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings (or use Free Cutout) to rebuild studio photos.", true);
        return;
      }
      syncQueueDomFieldsToState(idx);
      const ctxInput = document.querySelector(`[data-q-rebuild-input="${idx}:${side}"]`);
      const extraContext = ctxInput?.value.trim() || "";
      const sourceUrl =
        side === "back"
          ? q.original_back_image_data || q.back_image_data
          : q.original_image_data || q.image_data;
      rebuildRunBtn.disabled = true;
      rebuildRunBtn.textContent = "Generating...";
      try {
        const res = await requestStudioPhoto({
          sourceDataUrl: sourceUrl,
          side,
          itemName: q.name || "",
          category: q.category || "",
          subcategory: q.subcategory || "",
          primaryColor: normalizeItemColors(q)[0]?.name || "",
          extraContext,
        });
        if (!res?.imageUrl) {
          if (res?.spend_cap_exceeded) loadUserQuota();
          toast(res?.warning || "Could not generate studio photo.", true);
          return;
        }
        if (side === "back") {
          if (!q.original_back_image_data) q.original_back_image_data = q.back_image_data;
          q.back_image_data = res.imageUrl;
          q.studio_generated_back = true;
          q.photo_mode_back = "ai-studio";
        } else {
          if (!q.original_image_data) q.original_image_data = q.image_data;
          q.image_data = res.imageUrl;
          q.studio_generated_front = true;
          q.photo_mode_front = "ai-studio";
        }
        q.rebuildSide = "";
        renderScanQueue();
        toast(`Rebuilt ${side} studio photo${res.used_owner_key ? " (Owner Paid Studio Image Key)" : ""}!`);
      } catch (err) {
        toast(err.message || "Could not generate studio photo.", true);
        if (/spend cap|\$10/i.test(String(err?.message || ""))) loadUserQuota();
      } finally {
        rebuildRunBtn.disabled = false;
        rebuildRunBtn.textContent = "Generate";
      }
      return;
    }
    const rmBtn = e.target.closest("[data-q-remove]");
    if (rmBtn) {
      state.scanQueue.splice(Number(rmBtn.dataset.qRemove), 1);
      renderScanQueue();
      return;
    }
    const addColorBtn = e.target.closest("[data-q-add-color]");
    if (addColorBtn) {
      const idx = Number(addColorBtn.dataset.qAddColor);
      syncQueueDomFieldsToState(idx);
      pickNewColor(addColorBtn, (picked) => {
        const q = state.scanQueue[idx];
        if (!q) return;
        q.colors = normalizeItemColors(q);
        if (!q.colors.some((c) => c.hex === picked.hex)) {
          q.colors.push(picked);
          renderScanQueue();
        }
      });
      return;
    }
    const rmColorBtn = e.target.closest("[data-q-remove-color]");
    if (rmColorBtn) {
      const [qIdxStr, cIdxStr] = rmColorBtn.dataset.qRemoveColor.split(":");
      const qIdx = Number(qIdxStr);
      const cIdx = Number(cIdxStr);
      syncQueueDomFieldsToState(qIdx);
      const q = state.scanQueue[qIdx];
      q.colors = normalizeItemColors(q);
      if (cIdx >= 0 && q.colors.length > 1) {
        q.colors.splice(cIdx, 1);
        renderScanQueue();
      }
      return;
    }
    const addSubBtn = e.target.closest("[data-q-add-subcat]");
    if (addSubBtn) {
      const idx = Number(addSubBtn.dataset.qAddSubcat);
      syncQueueDomFieldsToState(idx);
      const q = state.scanQueue[idx];
      const inputEl = document.querySelector(`[data-q-new-subcat-input="${idx}"]`);
      const created = await registerCustomSubcategory(q.category, inputEl?.value || "");
      if (created) {
        q.subcategory = created;
        renderScanQueue();
        toast(`Added subcategory "${created}".`);
      }
      return;
    }
    const rescanBtn = e.target.closest("[data-q-rescan]");
    if (rescanBtn) {
      const idx = Number(rescanBtn.dataset.qRescan);
      const q = state.scanQueue[idx];
      if (!q) return;
      const hintInput = document.querySelector(`[data-q-rescan-hint="${idx}"]`);
      const hint = String(hintInput?.value || "").trim();
      q.rescanHint = hint;
      const prevLabel = rescanBtn.textContent;
      rescanBtn.disabled = true;
      rescanBtn.textContent = "Rescanning…";
      try {
        const useKey = hasEffectiveTextAi();
        const isRasterFront = (q.image_data || "").startsWith("data:image/") && !q.image_data.startsWith("data:image/svg");
        const isRasterBack = (q.back_image_data || "").startsWith("data:image/") && !q.back_image_data.startsWith("data:image/svg");
        const [scanFront, scanBack] = await Promise.all([
          isRasterFront ? shrinkDataUrlForScan(q.original_image_data || q.image_data) : Promise.resolve(""),
          isRasterBack ? shrinkDataUrlForScan(q.original_back_image_data || q.back_image_data) : Promise.resolve(""),
        ]);
        const res = await api("/api/analyze", {
          method: "POST",
          body: JSON.stringify({
            image_data: scanFront,
            back_image_data: scanBack,
            filename: q.name,
            hint,
            user_category: q.qualityRejected ? "" : q.category || "",
            existing_subcategories: getAllSubcategoriesMap(),
            ...(useKey ? getAiPayload() : {}),
          }),
        });
        if (res.quota) applyQuotaUpdate(res.quota);
        const analysis = res.analysis || {};
        if (analysis.quality_ok === false) {
          q.qualityRejected = true;
          q.qualityReason = analysis.quality_reason || "Photo is still not clear enough — add more detail or enter manually.";
          toast(q.qualityReason, true);
        } else {
          state.scanQueue[idx] = {
            ...q,
            ...analysis,
            rescanHint: hint,
            qualityRejected: false,
            qualityReason: "",
            colors: normalizeItemColors(analysis),
            clarificationQuestion: analysis.clarification_question || "",
            clarificationField: analysis.clarification_field || "",
            clarificationOptions: Array.isArray(analysis.clarification_options) ? analysis.clarification_options : [],
            clarificationAnswered: !analysis.clarification_question,
          };
          toast(
            analysis.ai_warning
              ? `${analysis.ai_warning} Updated using Basic Scan.`
              : `Rescanned "${analysis.name || q.name}"${hint ? " with your extra info" : ""}!`
          );
        }
        renderScanQueue();
      } catch (err) {
        toast(`Rescan failed: ${err.message}`, true);
      } finally {
        if (rescanBtn.isConnected) {
          rescanBtn.disabled = false;
          rescanBtn.textContent = prevLabel || "↻ Rescan";
        }
      }
      return;
    }
    const manualBtn = e.target.closest("[data-q-manual]");
    if (manualBtn) {
      const idx = Number(manualBtn.dataset.qManual);
      if (state.scanQueue[idx]) {
        state.scanQueue[idx].qualityRejected = false;
        state.scanQueue[idx].manualBackup = true;
        renderScanQueue();
        document.querySelector(`.queue-card[data-q-idx="${idx}"] input[data-q-field="name"]`)?.focus();
        toast("Enter your item details manually and click Confirm & Add.");
      }
      return;
    }
    const answerBtn = e.target.closest("[data-q-answer]");
    if (answerBtn) {
      const rawVal = answerBtn.dataset.qAnswer;
      const colonIdx = rawVal.indexOf(":");
      const idx = Number(rawVal.slice(0, colonIdx));
      const answer = rawVal.slice(colonIdx + 1);
      const q = state.scanQueue[idx];
      if (q) {
        const field = q.clarificationField || "category";
        if (field === "category") {
          q.category = answer.toLowerCase();
          q.subcategory = getSubcategoriesForCategory(q.category)[0];
          q.name = `${q.colors?.[0]?.name || "Neutral"} ${q.subcategory}`;
          if (!categoryUsesFit(q.category)) {
            q.fit = "";
            if ((q.fabric || "").trim() === "Cotton") q.fabric = getDefaultMaterial(q.category);
          } else if (!q.fit) {
            q.fit = "Regular";
          }
          if (q.front_photo_quality) {
            q.front_photo_quality = syncPhotoQualityFlags(q.front_photo_quality, {
              category: q.category,
              hasBack: Boolean(q.back_image_data),
            });
          }
        } else {
          q[field] = answer;
        }
        q.clarificationAnswered = true;
        renderScanQueue();
        toast(`Updated ${field} to "${answer}".`);
      }
      return;
    }
    const attachBackBtn = e.target.closest("[data-q-attach-back]");
    if (attachBackBtn) {
      const idx = Number(attachBackBtn.dataset.qAttachBack);
      const q = state.scanQueue[idx];
      const existing = q?.duplicateMatch?.item;
      if (q && existing) {
        const nextQuality = existing.front_photo_quality
          ? syncPhotoQualityFlags(existing.front_photo_quality, {
              category: existing.category,
              hasBack: true,
            })
          : null;
        const updated = {
          ...existing,
          back_image_data: q.image_data,
          ...(nextQuality ? { front_photo_quality: nextQuality } : {}),
          updated_at: new Date().toISOString(),
        };
        await persistItem(updated);
        state.scanQueue.splice(idx, 1);
        renderScanQueue();
        renderWardrobe();
        toast(`Attached photo as Back view of "${existing.name}" — open the piece anytime to rescan with Front + Back.`);
      }
      return;
    }
    const keepDupBtn = e.target.closest("[data-q-keep-dup]");
    if (keepDupBtn) {
      const idx = Number(keepDupBtn.dataset.qKeepDup);
      if (state.scanQueue[idx]) {
        state.scanQueue[idx].duplicateConfirmed = true;
        renderScanQueue();
        toast("Marked to keep — you can save this piece to your wardrobe.");
      }
      return;
    }
    const saveBtn = e.target.closest("[data-q-save]");
    if (saveBtn) {
      await saveQueueItem(Number(saveBtn.dataset.qSave));
    }
  });

  $("#clear-queue-btn").addEventListener("click", () => {
    if (!state.scanQueue.length) return;
    if (!confirm(`Discard all ${state.scanQueue.length} scanned pieces without saving?`)) return;
    state.scanQueue = [];
    renderScanQueue();
    toast("Cleared scan queue.");
  });

  $("#save-all-queue-btn").addEventListener("click", async () => {
    await saveAllQueueItems();
  });

  // Stylist controls
  $("#occasion-pills").addEventListener("click", (e) => {
    const pill = e.target.closest("[data-occ]");
    if (!pill) return;
    $("#occ-input").value = pill.dataset.occ;
    $$("#occasion-pills .pill").forEach((p) => p.classList.toggle("active", p === pill));
  });

  $("#time-of-day-pills")?.addEventListener("click", (e) => {
    const pill = e.target.closest("[data-tod]");
    if (!pill) return;
    state.timeOfDay = pill.dataset.tod;
    if ($("#stylist-specific-time")) $("#stylist-specific-time").value = "";
    $$("#time-of-day-pills .pill").forEach((p) => p.classList.toggle("active", p === pill));
  });

  $("#stylist-specific-time")?.addEventListener("change", (e) => {
    const val = e.target.value;
    if (val) {
      $$("#time-of-day-pills .pill").forEach((p) => p.classList.remove("active"));
    } else {
      const target = state.timeOfDay || "all_day";
      $$("#time-of-day-pills .pill").forEach((p) => p.classList.toggle("active", p.dataset.tod === target));
    }
  });

  const WX_ICONS = {
    sunny: "☀️",
    cloudy: "⛅",
    rainy: "🌧️",
    windy: "💨",
    snowy: "❄️",
    hot: "🔥",
  };
  const WX_LABELS = {
    sunny: "Sunny",
    cloudy: "Mild / Cloudy",
    rainy: "Rainy",
    windy: "Windy",
    snowy: "Snowy",
    hot: "Hot / Humid",
  };

  function renderStylistWeatherWidget() {
    const root = $("#stylist-weather-widget");
    if (!root) return;
    const wx = state.stylistWeather;
    const tempF = wx ? wx.temp_f : inputTempToF($("#wx-temp")?.value || 65);
    const cond = wx ? wx.condition : state.weatherCondition || "sunny";
    const icon = WX_ICONS[cond] || "☀️";
    const label = WX_LABELS[cond] || "Sunny";

    if (!wx) {
      root.innerHTML = `
        <div class="weather-widget-top">
          <div class="weather-widget-main">
            <span class="weather-widget-icon" aria-hidden="true">${icon}</span>
            <div>
              <div class="weather-widget-temp">${esc(toDisplayTemp(tempF))}</div>
              <div class="weather-widget-meta">${esc(label)} · Select a city above for live full-day forecast</div>
            </div>
          </div>
        </div>
      `;
      return;
    }

    const highLow =
      wx.temp_max_f != null && wx.temp_min_f != null
        ? ` · H: ${toDisplayTemp(wx.temp_max_f)} / L: ${toDisplayTemp(wx.temp_min_f)}`
        : "";
    const windText = wx.wind_mph != null ? ` · Wind ${wx.wind_mph} mph` : "";
    const slotsHtml = (wx.slots || [])
      .map(
        (s) => `
          <div class="weather-slot-chip" title="${esc(s.label)}: ${esc(WX_LABELS[s.condition] || s.condition)}">
            <span class="muted">${esc(s.label)}</span>
            <span>${WX_ICONS[s.condition] || "⛅"} <strong>${esc(toDisplayTemp(s.temp_f))}</strong></span>
          </div>
        `
      )
      .join("");
    const alertsHtml = (wx.day_alerts || [])
      .map((a) => `<span class="weather-alert-pill">⚠️ ${esc(a)}</span>`)
      .join("");

    root.innerHTML = `
      <div class="weather-widget-top">
        <div class="weather-widget-main">
          <span class="weather-widget-icon" aria-hidden="true">${icon}</span>
          <div>
            <div class="weather-widget-temp">${esc(toDisplayTemp(tempF))}</div>
            <div class="weather-widget-meta"><strong>${esc(wx.city)}</strong> · ${esc(label)}${esc(highLow)}${esc(windText)}</div>
          </div>
        </div>
        ${slotsHtml ? `<div class="weather-widget-slots">${slotsHtml}</div>` : ""}
      </div>
      ${alertsHtml ? `<div class="weather-widget-alerts">${alertsHtml}</div>` : ""}
    `;
  }

  $("#wx-condition")?.addEventListener("change", (e) => {
    state.weatherCondition = e.target.value || "sunny";
    state.stylistWeather = null;
    renderStylistWeatherWidget();
  });

  $("#wx-temp")?.addEventListener("input", () => {
    state.stylistWeather = null;
    renderStylistWeatherWidget();
  });

  renderStylistWeatherWidget();

  function toLocalIsoDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function getStylistDateInfo() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayIso = toLocalIsoDate(today);
    const raw = ($("#stylist-date")?.value || todayIso).trim();
    const parsed = new Date(`${raw}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) {
      return { iso: todayIso, offsetDays: 0, shortLabel: "Today" };
    }
    const diffDays = Math.round((parsed.getTime() - today.getTime()) / 86400000);
    const shortLabel =
      diffDays === 0
        ? "Today"
        : diffDays === 1
        ? "Tomorrow"
        : parsed.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    return { iso: raw, offsetDays: diffDays, shortLabel };
  }

  function setStylistDateByOffset(offsetDays) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + Number(offsetDays || 0));
    const iso = toLocalIsoDate(d);
    if ($("#stylist-date")) $("#stylist-date").value = iso;
    syncStylistDateUI();
    if ($("#wx-city")?.value.trim()) {
      fetchWeatherForCityInput(null, true);
    }
  }

  function syncStylistDateUI() {
    const info = getStylistDateInfo();
    $$("#stylist-date-pills .pill").forEach((p) => {
      p.classList.toggle("active", Number(p.dataset.dayOffset) === info.offsetDays);
    });
    const btnLabel = $("#stylist-date-btn-label");
    if (btnLabel) {
      const parsed = new Date(`${info.iso}T00:00:00`);
      const formatted = Number.isNaN(parsed.getTime())
        ? info.shortLabel
        : parsed.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
      btnLabel.textContent = info.offsetDays === 0 ? `📅 Today · ${formatted}` : `📅 ${formatted}`;
    }
    const hint = $("#stylist-date-hint");
    if (hint) {
      hint.textContent =
        info.offsetDays === 0
          ? "Planning for Today. Pick a future date to style with that day's forecast."
          : info.offsetDays > 0
          ? `Planning for ${info.shortLabel} (+${info.offsetDays} day${info.offsetDays === 1 ? "" : "s"}).`
          : `Planning for ${info.shortLabel}.`;
    }
  }

  let calViewYear = null;
  let calViewMonth = null;

  function closeStylistCalendar() {
    const popup = $("#stylist-calendar-popup");
    const btn = $("#stylist-date-btn");
    popup?.classList.add("hidden");
    btn?.setAttribute("aria-expanded", "false");
  }

  function renderStylistCalendar() {
    const popup = $("#stylist-calendar-popup");
    if (!popup) return;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const maxD = new Date(today);
    maxD.setDate(maxD.getDate() + 14);
    const todayIso = toLocalIsoDate(today);
    const maxIso = toLocalIsoDate(maxD);
    const selectedIso = $("#stylist-date")?.value || todayIso;

    if (calViewYear === null || calViewMonth === null) {
      const selDate = new Date(`${selectedIso}T00:00:00`);
      const base = Number.isNaN(selDate.getTime()) ? today : selDate;
      calViewYear = base.getFullYear();
      calViewMonth = base.getMonth();
    }

    const firstOfMonth = new Date(calViewYear, calViewMonth, 1);
    const monthTitle = firstOfMonth.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    const startWeekday = firstOfMonth.getDay();
    const daysInMonth = new Date(calViewYear, calViewMonth + 1, 0).getDate();

    let cellsHtml = "";
    for (let i = 0; i < startWeekday; i += 1) {
      cellsHtml += `<span></span>`;
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const d = new Date(calViewYear, calViewMonth, day);
      const iso = toLocalIsoDate(d);
      const disabled = iso < todayIso || iso > maxIso;
      const isSelected = iso === selectedIso;
      const isToday = iso === todayIso;
      cellsHtml += `<button type="button" class="cal-day-btn${isSelected ? " is-selected" : ""}${isToday ? " is-today" : ""}" data-cal-iso="${iso}" ${disabled ? "disabled" : ""}>${day}</button>`;
    }

    popup.innerHTML = `
      <div class="cal-head">
        <button type="button" class="cal-nav-btn" data-cal-nav="-1" aria-label="Previous month">‹</button>
        <span>${esc(monthTitle)}</span>
        <button type="button" class="cal-nav-btn" data-cal-nav="1" aria-label="Next month">›</button>
      </div>
      <div class="cal-weekdays">
        <span>Su</span><span>Mo</span><span>Tu</span><span>We</span><span>Th</span><span>Fr</span><span>Sa</span>
      </div>
      <div class="cal-days">${cellsHtml}</div>
    `;

    popup.querySelectorAll("[data-cal-nav]").forEach((navBtn) => {
      navBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const delta = Number(navBtn.dataset.calNav);
        const next = new Date(calViewYear, calViewMonth + delta, 1);
        calViewYear = next.getFullYear();
        calViewMonth = next.getMonth();
        renderStylistCalendar();
      });
    });

    popup.querySelectorAll("[data-cal-iso]").forEach((dayBtn) => {
      dayBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const iso = dayBtn.dataset.calIso;
        if ($("#stylist-date")) $("#stylist-date").value = iso;
        closeStylistCalendar();
        syncStylistDateUI();
        if ($("#wx-city")?.value.trim()) {
          fetchWeatherForCityInput(null, true);
        }
      });
    });
  }

  $("#stylist-date-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const popup = $("#stylist-calendar-popup");
    const btn = $("#stylist-date-btn");
    if (!popup || !btn) return;
    const isHidden = popup.classList.contains("hidden");
    if (isHidden) {
      const sel = new Date(`${($("#stylist-date")?.value || toLocalIsoDate(new Date()))}T00:00:00`);
      if (!Number.isNaN(sel.getTime())) {
        calViewYear = sel.getFullYear();
        calViewMonth = sel.getMonth();
      }
      renderStylistCalendar();
      popup.classList.remove("hidden");
      btn.setAttribute("aria-expanded", "true");
    } else {
      closeStylistCalendar();
    }
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".date-picker-wrap")) {
      closeStylistCalendar();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeStylistCalendar();
  });

  if ($("#stylist-date")) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    $("#stylist-date").value = toLocalIsoDate(today);
    syncStylistDateUI();
  }

  $("#stylist-date-pills")?.addEventListener("click", (e) => {
    const pill = e.target.closest(".pill[data-day-offset]");
    if (!pill) return;
    setStylistDateByOffset(Number(pill.dataset.dayOffset));
  });

  $("#stylist-date")?.addEventListener("change", () => {
    syncStylistDateUI();
    if ($("#wx-city")?.value.trim()) {
      fetchWeatherForCityInput(null, true);
    }
  });

  async function fetchWeatherForCityInput(coords = null, quietOnEmpty = false) {
    const city = $("#wx-city").value.trim();
    if (!city && !coords) {
      if (!quietOnEmpty) toast("Enter a city name first.", true);
      return;
    }
    try {
      const dateInfo = getStylistDateInfo();
      const baseQs = coords
        ? `lat=${encodeURIComponent(coords.latitude)}&lon=${encodeURIComponent(coords.longitude)}&label=${encodeURIComponent(coords.label)}`
        : `city=${encodeURIComponent(city)}`;
      const qs = `${baseQs}&date=${encodeURIComponent(dateInfo.iso)}`;
      const wx = await api(`/api/weather?${qs}`);
      state.stylistWeather = wx;
      $("#wx-city").value = wx.city;
      $("#wx-temp").value = fToInputTemp(wx.temp_f);
      state.weatherCondition = wx.outfit_condition || wx.condition;
      if ($("#wx-condition")) $("#wx-condition").value = state.weatherCondition;
      renderStylistWeatherWidget();
      toast(`Weather updated: ${wx.summary}`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  function attachCityAutocomplete(inputEl, listEl, onSelected) {
    let timer = null;
    let currentItems = [];
    let activeIdx = -1;
    let reqSeq = 0;

    const spinnerEl = document.createElement("span");
    spinnerEl.className = "city-spinner hidden";
    spinnerEl.setAttribute("aria-hidden", "true");
    inputEl.parentElement?.appendChild(spinnerEl);

    const setLoading = (loading) => {
      spinnerEl.classList.toggle("hidden", !loading);
    };

    const closeList = () => {
      listEl.classList.add("hidden");
      listEl.innerHTML = "";
      currentItems = [];
      activeIdx = -1;
    };

    const renderList = (items) => {
      currentItems = items;
      activeIdx = -1;
      if (!items.length) {
        closeList();
        return;
      }
      listEl.innerHTML = items
        .map(
          (c, i) => `
          <button type="button" class="city-option" role="option" data-city-idx="${i}">
            <strong>${esc(c.name)}</strong>
            <span>${esc(c.subtitle || c.label)}</span>
          </button>
        `
        )
        .join("");
      listEl.classList.remove("hidden");
    };

    const pickItem = (idx) => {
      const chosen = currentItems[idx];
      if (!chosen) return;
      inputEl.value = chosen.label;
      reqSeq += 1;
      setLoading(false);
      closeList();
      if (onSelected) onSelected(chosen);
    };

    inputEl.addEventListener("input", () => {
      const q = inputEl.value.trim();
      clearTimeout(timer);
      reqSeq += 1;
      const mySeq = reqSeq;
      if (q.length < 2) {
        setLoading(false);
        closeList();
        return;
      }
      setLoading(true);
      timer = setTimeout(async () => {
        try {
          const data = await api(`/api/cities?q=${encodeURIComponent(q)}`);
          if (mySeq !== reqSeq) return;
          if (document.activeElement === inputEl) {
            renderList(data.cities || []);
          }
        } catch {
          if (mySeq === reqSeq) closeList();
        } finally {
          if (mySeq === reqSeq) setLoading(false);
        }
      }, 200);
    });

    inputEl.addEventListener("keydown", (e) => {
      if (listEl.classList.contains("hidden") || !currentItems.length) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeIdx = (activeIdx + 1) % currentItems.length;
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        activeIdx = activeIdx <= 0 ? currentItems.length - 1 : activeIdx - 1;
      } else if (e.key === "Enter" && activeIdx >= 0) {
        e.preventDefault();
        pickItem(activeIdx);
        return;
      } else if (e.key === "Escape") {
        closeList();
        return;
      } else {
        return;
      }
      Array.from(listEl.querySelectorAll(".city-option")).forEach((el, idx) => {
        el.classList.toggle("active", idx === activeIdx);
      });
    });

    listEl.addEventListener("mousedown", (e) => {
      const opt = e.target.closest("[data-city-idx]");
      if (opt) {
        e.preventDefault();
        pickItem(Number(opt.dataset.cityIdx));
      }
    });

    document.addEventListener("click", (e) => {
      if (!inputEl.contains(e.target) && !listEl.contains(e.target)) {
        closeList();
      }
    });
  }

  attachCityAutocomplete($("#wx-city"), $("#wx-city-suggestions"), (chosen) => {
    fetchWeatherForCityInput(chosen);
  });
  attachCityAutocomplete($("#set-city"), $("#set-city-suggestions"));

  async function fetchTripWeather(coords = null) {
    const city = $("#trip-city").value.trim();
    if (!city && !coords) return toast("Enter a destination city first.", true);
    try {
      const qs = coords
        ? `lat=${encodeURIComponent(coords.latitude)}&lon=${encodeURIComponent(coords.longitude)}&label=${encodeURIComponent(coords.label)}`
        : `city=${encodeURIComponent(city)}`;
      const wx = await api(`/api/weather?${qs}`);
      $("#trip-city").value = wx.city;
      $("#trip-temp").value = fToInputTemp(wx.temp_f);
      if ($("#trip-condition")) $("#trip-condition").value = wx.condition || "mild";
      toast(`Destination weather updated: ${wx.summary}`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  attachCityAutocomplete($("#trip-city"), $("#trip-city-suggestions"), (chosen) => {
    fetchTripWeather(chosen);
  });
  $("#trip-fetch-wx-btn")?.addEventListener("click", () => fetchTripWeather());

  $("#trip-occasion-pills")?.addEventListener("click", (e) => {
    const pill = e.target.closest(".pill[data-trip-occ]");
    if (!pill) return;
    pill.classList.toggle("active");
  });

  function serializeTripPlan(plan) {
    const stripItem = ({ image_data, back_image_data, ...meta }) => meta;
    return {
      id: plan.savedTripId || uid(),
      created_at: plan.created_at || new Date().toISOString(),
      destination: plan.destination || "Upcoming Trip",
      days: plan.days || 4,
      temp_f: plan.temp_f ?? 68,
      condition: plan.condition || "mild",
      strategy: plan.strategy || "minimalist",
      strategy_info: plan.strategy_info || {},
      summary: plan.summary || {},
      packing_tips: Array.isArray(plan.packing_tips) ? plan.packing_tips : [],
      packing_list: (plan.packing_list || []).map(stripItem),
      days_plan: (plan.days_plan || []).map((d) => ({
        ...d,
        items: (d.items || []).map(stripItem),
      })),
    };
  }

  function renderSavedTrips() {
    const listEl = $("#saved-trips-list");
    const emptyEl = $("#saved-trips-empty");
    const countEl = $("#saved-trips-count");
    if (!listEl || !emptyEl || !countEl) return;
    const trips = Array.isArray(state.settings.saved_trips) ? state.settings.saved_trips : [];
    countEl.textContent = String(trips.length);
    emptyEl.classList.toggle("hidden", trips.length > 0);
    if (!trips.length) {
      listEl.innerHTML = "";
      return;
    }
    listEl.innerHTML = trips
      .map((t) => {
        const sum = t.summary || {};
        return `
          <article class="saved-trip-card">
            <div>
              <strong>${esc(t.destination || "Trip")} · ${Number(t.days || sum.total_days || 0)} Days</strong>
              <p class="muted" style="margin:2px 0 0;font-size:0.8rem;">
                ${esc(t.strategy_info?.label || t.strategy || "")} · ${toDisplayTemp(t.temp_f ?? 68)} (${esc(t.condition || "mild")})
              </p>
            </div>
            <div class="trip-summary-pills">
              <span class="stat-pill"><strong>${sum.unique_pieces ?? (t.packing_list || []).length}</strong> Pieces</span>
              <span class="stat-pill"><strong>${sum.pieces_saved ?? 0}</strong> Reuses Saved</span>
            </div>
            <div class="saved-trip-actions">
              <button type="button" class="btn btn-sm btn-primary" data-open-trip="${esc(t.id)}">Open Trip</button>
              <button type="button" class="btn btn-sm btn-danger" data-delete-trip="${esc(t.id)}">Delete</button>
            </div>
          </article>
        `;
      })
      .join("");

    listEl.querySelectorAll("[data-open-trip]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const trip = (state.settings.saved_trips || []).find((x) => x.id === btn.dataset.openTrip);
        if (!trip) return;
        renderTripPlanResults({ ...trip, savedTripId: trip.id });
        $("#trip-results")?.scrollIntoView({ behavior: "smooth", block: "start" });
        toast(`Opened saved trip "${trip.destination}".`);
      });
    });

    listEl.querySelectorAll("[data-delete-trip]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.deleteTrip;
        state.settings.saved_trips = (state.settings.saved_trips || []).filter((x) => x.id !== id);
        await persistSettingsOnly();
        renderSavedTrips();
        toast("Removed saved trip.");
      });
    });
  }

  function renderTripPlanResults(plan) {
    const root = $("#trip-results");
    if (!root) return;
    const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
    const summary = plan.summary || {};
    const daysPlan = plan.days_plan || [];
    const packingList = plan.packing_list || [];

    if (!daysPlan.length) {
      root.innerHTML = `<div class="card empty-state"><h3>Not enough wardrobe pieces</h3><p>Add at least a top and bottom (or dress) plus shoes to generate a trip packing plan.</p></div>`;
      return;
    }

    const catLabels = {
      tops: "Tops",
      bottoms: "Bottoms",
      outerwear: "Outerwear",
      dresses: "Dresses",
      shoes: "Shoes",
      accessories: "Accessories",
    };
    const grouped = new Map();
    for (const item of packingList) {
      const cat = item.category || "tops";
      if (!grouped.has(cat)) grouped.set(cat, []);
      grouped.get(cat).push(item);
    }

    const packingGroupsHtml = Array.from(grouped.entries())
      .map(([cat, list]) => {
        const rows = list
          .map((it) => {
            const full = byId.get(it.id) || it;
            const img = full.image_data || "";
            const daysText = (it.pack_days || []).map((d) => `D${d}`).join(", ");
            return `
              <div class="trip-pack-item">
                ${img ? `<img src="${esc(img)}" alt="${esc(full.name)}" />` : `<div class="trip-pack-swatch" style="background:${esc(full.primary_hex || "#3F3F46")}"></div>`}
                <div class="trip-pack-meta">
                  <strong>${esc(full.name)}</strong>
                  <small>${esc(full.primary_color || "")} · Worn <strong>${it.pack_uses}×</strong> (${esc(daysText)})</small>
                </div>
              </div>
            `;
          })
          .join("");
        return `
          <div class="trip-pack-group">
            <h4>${esc(catLabels[cat] || cat)} (${list.length})</h4>
            <div class="trip-pack-list">${rows}</div>
          </div>
        `;
      })
      .join("");

    const daysHtml = daysPlan
      .map((d) => {
        const piecesHtml = (d.items || [])
          .map((it) => {
            const full = byId.get(it.id) || it;
            const img = full.image_data || "";
            const isReused = (d.reused_pieces || []).includes(full.name);
            return `
              <div class="trip-day-piece">
                ${img ? `<img src="${esc(img)}" alt="${esc(full.name)}" />` : `<div class="trip-pack-swatch" style="background:${esc(full.primary_hex || "#3F3F46")}"></div>`}
                <span>${esc(full.name)}</span>
                ${isReused ? `<span class="trip-reuse-badge">Reused</span>` : ""}
              </div>
            `;
          })
          .join("");
        return `
          <article class="card trip-day-card">
            <div class="trip-day-head">
              <div>
                <span class="source-pill">Day ${d.day} · ${esc(d.occasion)}</span>
                <span class="muted" style="font-size:0.82rem;margin-left:8px;">${esc(d.harmony_type)} · Score ${d.score}</span>
              </div>
              <button type="button" class="btn btn-sm btn-secondary" data-save-trip-day="${d.day}">Save Look</button>
            </div>
            <div class="trip-day-pieces">${piecesHtml}</div>
            <p class="muted" style="margin:6px 0 0;font-size:0.86rem;">${esc(d.stylist_note || "")}</p>
          </article>
        `;
      })
      .join("");

    const isAlreadySaved = Boolean(
      plan.savedTripId && (state.settings.saved_trips || []).some((t) => t.id === plan.savedTripId)
    );
    const tipsHtml = (plan.packing_tips || []).map((t) => `<li>${esc(t)}</li>`).join("");

    root.innerHTML = `
      <div class="card trip-summary-card">
        <div class="trip-summary-top">
          <div>
            <h3>${esc(plan.destination || "Your Trip")} · ${summary.total_days} Days</h3>
            <p class="muted" style="margin:2px 0 0;">${esc(plan.strategy_info?.label || "")} · ${toDisplayTemp(plan.temp_f ?? 68)} (${esc(plan.condition || "mild")})</p>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <div class="trip-summary-pills">
              <span class="stat-pill"><strong>${summary.unique_pieces}</strong> Pieces Packed</span>
              <span class="stat-pill"><strong>${summary.pieces_saved}</strong> Reuses Saved</span>
              <span class="stat-pill"><strong>${summary.reused_pieces}</strong> Versatile Items</span>
            </div>
            <button type="button" id="save-current-trip-btn" class="btn btn-sm btn-primary" ${isAlreadySaved ? "disabled" : ""}>
              ${isAlreadySaved ? "Saved ✓" : "Save Trip"}
            </button>
          </div>
        </div>
        ${tipsHtml ? `<ul class="trip-tips-list">${tipsHtml}</ul>` : ""}
      </div>

      <div class="card stack-form">
        <h3 style="margin:0;">Packing Bag Checklist (${summary.unique_pieces} Pieces)</h3>
        <div class="trip-packing-grid">${packingGroupsHtml}</div>
      </div>

      <div class="stack-form">
        <h3 style="margin:0;">Day-by-Day Outfits</h3>
        ${daysHtml}
      </div>
    `;

    $("#save-current-trip-btn")?.addEventListener("click", async (e) => {
      const saveBtn = e.currentTarget;
      const savedObj = serializeTripPlan(plan);
      plan.savedTripId = savedObj.id;
      const existing = Array.isArray(state.settings.saved_trips) ? state.settings.saved_trips : [];
      state.settings.saved_trips = [savedObj, ...existing.filter((x) => x.id !== savedObj.id)];
      await persistSettingsOnly();
      renderSavedTrips();
      saveBtn.disabled = true;
      saveBtn.textContent = "Saved ✓";
      toast(`Saved "${savedObj.destination}" (${savedObj.days} days) to Saved Trips!`);
    });

    root.querySelectorAll("[data-save-trip-day]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const dayNum = Number(btn.dataset.saveTripDay);
        const dayObj = daysPlan.find((x) => x.day === dayNum);
        if (!dayObj) return;
        const outfit = {
          id: uid(),
          name: `${plan.destination || "Trip"} Day ${dayObj.day} (${dayObj.occasion})`,
          occasion: dayObj.occasion,
          weather_summary: `${toDisplayTemp(plan.temp_f ?? 68)} · ${plan.condition || "mild"}`,
          temperature_f: plan.temp_f ?? 68,
          trend_tag: "balanced",
          item_ids: dayObj.item_ids || [],
          styling_notes: dayObj.stylist_note || "",
          color_harmony: dayObj.harmony_type || "",
          tips_applied: [],
          is_favorite: false,
          wear_count: 0,
          created_at: new Date().toISOString(),
        };
        state.outfits = [outfit, ...state.outfits];
        await persistAll();
        renderSavedOutfits();
        updateStorageIndicators();
        btn.disabled = true;
        btn.textContent = "Saved ✓";
        toast(`Saved "${outfit.name}" to Saved Looks!`);
      });
    });
  }

  $("#dev-tier-pills")?.addEventListener("click", async (e) => {
    const pill = e.target.closest(".pill[data-dev-tier]");
    if (!pill || !isAdminOrDeveloper()) return;
    const chosen = ["0", "1", "2", "3"].includes(pill.dataset.devTier) ? pill.dataset.devTier : "3";
    localStorage.setItem("tanuki_dev_tier_override", chosen);
    syncUserUI();
    await loadUserQuota();
    if (isAdminOrDeveloper()) {
      await loadAdminUsage();
    }
    toast(
      chosen === "0"
        ? "Admin preview switched to Tier 0 (Guest)."
        : chosen === "1"
        ? "Admin preview switched to Tier 1 (Free · Owner AI keys locked)."
        : chosen === "2"
        ? "Admin preview switched to Tier 2 (Paid · 100/wk throttle preview active)."
        : "Admin preview switched to Tier 3 (Admin · Unlimited, zero throttling)."
    );
  });

  $("#admin-refresh-usage-btn")?.addEventListener("click", async () => {
    const btn = $("#admin-refresh-usage-btn");
    if (btn) btn.disabled = true;
    try {
      await Promise.all([loadUserQuota(), loadAdminUsage()]);
      toast("Refreshed weekly AI usage stats.");
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("#admin-reset-my-quota-btn")?.addEventListener("click", async () => {
    const email = state.access?.email;
    if (!email) return;
    const btn = $("#admin-reset-my-quota-btn");
    if (btn) btn.disabled = true;
    try {
      await resetAdminUserQuota(email);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("#admin-usage-table-wrap")?.addEventListener("click", async (e) => {
    const resetSpendBtn = e.target.closest("[data-admin-reset-spend-email]");
    if (resetSpendBtn) {
      const email = resetSpendBtn.dataset.adminResetSpendEmail;
      if (!email) return;
      if (!confirm(`Reset lifetime estimated spend AND weekly AI counter for ${email}?`)) return;
      resetSpendBtn.disabled = true;
      try {
        await resetAdminUserQuota(email, true);
      } finally {
        resetSpendBtn.disabled = false;
      }
      return;
    }
    const btn = e.target.closest("[data-admin-reset-email]");
    if (!btn) return;
    const email = btn.dataset.adminResetEmail;
    if (!email) return;
    btn.disabled = true;
    try {
      await resetAdminUserQuota(email, false);
    } finally {
      btn.disabled = false;
    }
  });

  function renderSuggesterResults(data) {
    const root = $("#suggester-results");
    if (!root) return;
    const snap = data.closet_snapshot || {};
    const suggestions = data.suggestions || [];
    const savedIds = new Set((state.settings.saved_piece_ideas || []).map((x) => x.name));
    const findWardrobeMatch = (label) => {
      const low = String(label || "").trim().toLowerCase();
      if (!low) return null;
      return (
        state.wardrobe.find((i) => String(i.name || "").trim().toLowerCase() === low) ||
        state.wardrobe.find((i) => low.includes(String(i.name || "").trim().toLowerCase())) ||
        null
      );
    };

    const cardsHtml = suggestions
      .map((s) => {
        const isSaved = savedIds.has(s.name);
        const pairsHtml = (s.pairs_with || [])
          .map((p) => {
            const match = findWardrobeMatch(p);
            if (match) {
              return `<button type="button" class="stat-pill clickable" data-open-wardrobe-item="${esc(match.id)}" title="View ${esc(match.name)} details">${esc(p)}</button>`;
            }
            return `<span class="stat-pill">${esc(p)}</span>`;
          })
          .join("");
        const shopLinksHtml = (s.shop_links || [])
          .map(
            (lnk) =>
              `<a class="shop-link-pill" href="${esc(lnk.url)}" target="_blank" rel="noopener noreferrer">${esc(lnk.label)} ↗</a>`
          )
          .join("");
        return `
          <article class="card suggester-card">
            <div class="suggester-card-head">
              <div class="suggester-swatch-title">
                <div class="suggester-swatch" style="background:${esc(s.color_hex || "#556B2F")}"></div>
                <div>
                  <h4 style="margin:0;">${esc(s.name)}</h4>
                  <small class="muted">${esc(s.category || "")} · ${esc(s.subcategory || "")} · ${esc(s.color_name || "")}</small>
                </div>
              </div>
              <div class="suggester-card-badges">
                <span class="mini-tag">${esc(s.trend_tag || data.trend_label || "")}</span>
                ${s.est_price ? `<span class="stat-pill">Est. <strong>${esc(s.est_price)}</strong></span>` : ""}
                <span class="source-pill">+${Number(s.outfits_unlocked || 4)} Outfits</span>
              </div>
            </div>
            <p class="suggester-why">${esc(s.why_it_fits || "")}</p>
            ${s.deal_tip ? `<p class="suggester-deal-tip">💡 ${esc(s.deal_tip)}</p>` : ""}
            <div class="suggester-card-footer">
              <div class="suggester-pairs-wrap">
                ${
                  pairsHtml
                    ? `<small class="muted">Pairs with in your closet:</small><div class="suggester-pairs">${pairsHtml}</div>`
                    : ""
                }
              </div>
              <div class="suggester-card-actions">
                ${shopLinksHtml}
                <button type="button" class="btn btn-sm btn-primary" data-save-idea-id="${esc(s.id)}" ${isSaved ? "disabled" : ""}>
                  ${isSaved ? "Saved ✓" : "Save Idea"}
                </button>
              </div>
            </div>
          </article>
        `;
      })
      .join("");

    const aiSourceLabels = {
      gemini: "Gemini AI",
      openai: "OpenAI AI",
      claude: "Claude AI",
      owner: "Owner AI",
    };
    const isAiSource = Boolean(aiSourceLabels[data.source]);
    const showUpgradeCta = !isAiSource && !state.access?.is_guest && !hasEffectiveTextAi();
    root.innerHTML = `
      <div class="suggester-results-head">
        <div>
          <h3 style="margin:0;">Recommended Additions (${suggestions.length})</h3>
          <p class="muted" style="margin:2px 0 0;font-size:0.84rem;">
            ${isAiSource ? `Personalized with ${aiSourceLabels[data.source]}` : "Smart Wardrobe Gap & Trend Engine (Basic Rules)"} · Analyzed ${snap.total || 0} pieces (${snap.neutral_pct ?? 0}% Neutrals / ${snap.accent_pct ?? 0}% Accents)
          </p>
        </div>
        ${
          showUpgradeCta
            ? `<button type="button" class="btn btn-sm btn-secondary" data-jump-gemini-settings="true">Add AI Key in Settings →</button>`
            : ""
        }
      </div>
      <div class="suggester-grid">${cardsHtml}</div>
    `;

    root.querySelectorAll("[data-open-wardrobe-item]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openItemModal(btn.dataset.openWardrobeItem);
      });
    });

    root.querySelectorAll("[data-save-idea-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idea = suggestions.find((x) => x.id === btn.dataset.saveIdeaId);
        if (!idea) return;
        const cur = Array.isArray(state.settings.saved_piece_ideas) ? state.settings.saved_piece_ideas : [];
        if (!cur.some((x) => x.name === idea.name)) {
          state.settings.saved_piece_ideas = [idea, ...cur];
          await persistSettingsOnly();
          renderSavedPieceIdeas();
        }
        btn.disabled = true;
        btn.textContent = "Saved ✓";
        toast(`Saved "${idea.name}" to your Wishlist Ideas!`);
      });
    });
  }

  $("#suggester-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!hasPieceSuggesterAccess()) {
      toast("Piece Suggester requires a Tier 2 (Paid) or Tier 3 (Admin) account.", true);
      return;
    }
    const btn = $("#suggester-btn");
    btn.disabled = true;
    btn.textContent = "Finding New Pieces...";
    try {
      const lightWardrobe = state.wardrobe.map(({ image_data, back_image_data, ...meta }) => meta);
      const data = await api("/api/suggest-pieces", {
        method: "POST",
        body: JSON.stringify({
          wardrobe: lightWardrobe,
          goal: $("#suggester-goal").value || "expand_style",
          trend: $("#suggester-trend").value || "balanced",
          category: $("#suggester-category")?.value || "all",
          deal_pref: $("#suggester-deals")?.value || "any",
          max_budget: $("#suggester-budget")?.value || "",
          style_note: $("#suggester-note").value.trim(),
          ...getAiPayload(),
          ...getAboutMeAiFields({ includePhoto: false }),
        }),
      });
      renderSuggesterResults(data);
      if (data.ai_warning) {
        toast(`AI Suggester fallback: ${data.ai_warning} Used Smart Gap Engine instead.`, true);
      } else {
        toast(`Found ${data.suggestions?.length || 0} new piece ideas for your wardrobe!`);
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "Suggest Pieces for My Closet";
    }
  });

  $("#trip-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!hasTripPlannerAccess()) {
      toast("Trip Planner requires a Tier 2 (Paid) or Tier 3 (Admin) account.", true);
      return;
    }
    if (!state.wardrobe.length) {
      toast("Add pieces to your wardrobe first (or load starter pieces in Settings).", true);
      return;
    }
    const btn = $("#trip-plan-btn");
    btn.disabled = true;
    btn.textContent = "Building Packing Plan...";
    try {
      const selectedOccs = $$("#trip-occasion-pills .pill.active").map((p) => p.dataset.tripOcc).filter(Boolean);
      const lightWardrobe = state.wardrobe.map(({ image_data, back_image_data, ...meta }) => meta);
      const plan = await api("/api/trip-plan", {
        method: "POST",
        body: JSON.stringify({
          wardrobe: lightWardrobe,
          destination: $("#trip-city").value.trim() || "Upcoming Trip",
          days: Number($("#trip-days").value || 4),
          occasions: selectedOccs.length ? selectedOccs : ["Casual / Sightseeing"],
          temp_f: inputTempToF($("#trip-temp").value),
          condition: $("#trip-condition").value || "mild",
          strategy: $("#trip-strategy").value || "minimalist",
          ...getAiPayload(),
          ...getAboutMeAiFields({ includePhoto: false }),
        }),
      });
      renderTripPlanResults(plan);
      if (plan.ai_warning) {
        toast(`AI Packing Tips fallback: ${plan.ai_warning}`, true);
      } else {
        toast(`Built ${plan.summary?.total_days || 0}-day trip plan with ${plan.summary?.unique_pieces || 0} pieces!`);
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "Build Trip Packing Plan";
    }
  });

  $("#fetch-wx-btn").addEventListener("click", () => fetchWeatherForCityInput());

  $("#trend-select").addEventListener("change", updateTrendDesc);
  $("#wardrobe-sync-btn")?.addEventListener("click", syncOutdatedWardrobeItems);
  $("#generate-outfits-btn").addEventListener("click", generateOutfits);
  $("#surprise-me-btn")?.addEventListener("click", generateSurpriseOutfit);
  $("#stylist-advanced-btn")?.addEventListener("click", () => {
    const panel = $("#stylist-advanced-panel");
    const btn = $("#stylist-advanced-btn");
    if (!panel || !btn) return;
    const isHidden = panel.classList.toggle("hidden");
    const expanded = !isHidden;
    btn.setAttribute("aria-expanded", String(expanded));
    btn.textContent = expanded ? "Advanced ▴" : "Advanced ▾";
  });
  $("#clear-inspiration-btn")?.addEventListener("click", () => {
    state.activeInspiration = null;
    $("#stylist-inspiration-banner")?.classList.add("hidden");
  });

  // Explore Styles controls
  const setExploreGender = async (gender) => {
    state.settings.explore_model_gender = gender === "male" ? "male" : "female";
    applyAppearanceSettings();
    renderExploreGrid();
    await persistSettingsOnly();
    toast(`Explore lookbook set to ${state.settings.explore_model_gender === "male" ? "Male" : "Female"} models.`);
  };

  $("#explore-gender-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-explore-gender]");
    if (btn) setExploreGender(btn.dataset.exploreGender);
  });

  $("#setting-explore-gender-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-explore-gender]");
    if (btn) setExploreGender(btn.dataset.exploreGender);
  });

  const triggerModelPhotoPicker = () => $("#explore-model-photo-input")?.click();
  $("#explore-upload-photo-btn")?.addEventListener("click", triggerModelPhotoPicker);
  $("#setting-upload-model-btn")?.addEventListener("click", triggerModelPhotoPicker);

  $("#explore-model-photo-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      toast("Checking that your photo shows a person...");
      const { dataUrl, stats } = await compressModelPhotoFile(file);
      const check = await api("/api/validate-person-photo", {
        method: "POST",
        body: JSON.stringify({
          image_data: dataUrl,
          stats,
          ...getAiPayload(),
        }),
      });
      if (!check.valid) {
        toast(check.reason || "Please upload a clear photo of a person.", true);
        return;
      }
      state.settings.explore_model_photo = dataUrl;
      state.tryOnImages = {};
      (state.recommendations || []).forEach((o) => {
        if (o) {
          o.tryOnImageUrl = "";
          o.showTryOn = false;
        }
      });
      applyAppearanceSettings();
      renderStylistAboutMeBar();
      if (state.recommendations.length) renderStylistResults();
      await persistSettingsOnly();
      toast("Person photo verified! Enabled for Free Vision AI Stylist context & Paid Virtual Try-On in Explore and Outfit Stylist.");
    } catch (err) {
      toast(err.message || "Could not verify person photo.", true);
    }
  });

  const removeCustomModelPhoto = async () => {
    if (!state.settings.explore_model_photo) return;
    state.settings.explore_model_photo = "";
    state.tryOnImages = {};
    (state.recommendations || []).forEach((o) => {
      if (o) {
        o.tryOnImageUrl = "";
        o.showTryOn = false;
      }
    });
    applyAppearanceSettings();
    renderStylistAboutMeBar();
    renderExploreGrid();
    if (state.recommendations.length) renderStylistResults();
    await persistSettingsOnly();
    toast("Removed custom model photo.");
  };
  $("#explore-remove-photo-btn")?.addEventListener("click", removeCustomModelPhoto);
  $("#setting-remove-model-btn")?.addEventListener("click", removeCustomModelPhoto);

  $("#explore-category-tabs")?.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-explore-cat]");
    if (!tab) return;
    state.exploreCategory = tab.dataset.exploreCat;
    $$("#explore-category-tabs .pill").forEach((t) =>
      t.classList.toggle("active", t === tab)
    );
    renderExploreGrid();
  });

  $("#explore-weekly-ai-btn")?.addEventListener("click", async () => {
    const btn = $("#explore-weekly-ai-btn");
    btn.disabled = true;
    btn.textContent = "Generating 10 Weekly Trends...";
    try {
      const { weekKey } = getCurrentWeekInfo();
      const data = await api("/api/explore-weekly", {
        method: "POST",
        body: JSON.stringify({
          week_key: weekKey,
          gender: state.settings.explore_model_gender || "female",
        }),
      });
      if (Array.isArray(data.looks) && data.looks.length) {
        state.siteWeeklyTrends = { week_key: weekKey, looks: data.looks };
        state.settings.weekly_trends = null;
        await persistSettingsOnly();
        renderExploreGrid();
        toast(`Updated shared website Weekly 10 trends for ${weekKey}!`);
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "Refresh Weekly 10 (Site AI)";
    }
  });

  $("#explore-ai-notice")?.addEventListener("click", (e) => {
    if (e.target.closest("[data-dismiss-explore-notice]")) {
      hideExploreAiNotice({ restoreFocusTo: $("#explore-generate-btn") });
    }
  });

  $("#explore-generate-btn")?.addEventListener("click", async () => {
    const activeTxt = getActiveTextProvider();
    if (!hasEffectiveTextAi()) {
      toast("Add a Gemini, ChatGPT (OpenAI), or Claude API key in Settings to generate AI Fashion Trends looks.", true);
      switchView("account");
      setSettingsTab("advanced");
      openAiKeyModal("gemini");
      return;
    }
    const activeTxtLabel = activeTxt.key ? activeTxt.label : "Owner Free Vision Key ($0)";
    const btn = $("#explore-generate-btn");
    btn.disabled = true;
    btn.textContent = "Generating...";
    hideExploreAiNotice();
    try {
      const data = await api("/api/explore-generate", {
        method: "POST",
        body: JSON.stringify({
          gender: state.settings.explore_model_gender || "female",
          category: state.exploreCategory || "all",
          model_photo_data: state.settings.explore_model_photo || "",
          ...getAiPayload(),
          ...getAboutMeAiFields({ includePhoto: false }),
        }),
      });
      if (data?.quota) applyQuotaUpdate(data.quota);
      if (data.look) {
        const { weekKey } = getCurrentWeekInfo();
        const currentPool = getWeeklyTrendsPool();
        const updated = [data.look, ...currentPool].slice(0, 10);
        state.settings.weekly_trends = { week_key: weekKey, looks: updated };
        await persistSettingsOnly();
        renderExploreGrid();
        if (data.spend_cap_exceeded || data.look.image_spend_cap_exceeded) {
          loadUserQuota();
          const warnText = data.look.image_warning || "Paid Studio Budget cap ($10.00) reached — showing stock preview.";
          showExploreAiNotice({
            title: `Paid Studio Budget Cap Reached`,
            detail: `${warnText} Free Vision concepts & local tools keep working.`,
            kind: "warn",
          });
          toast(warnText, true);
        } else if (data.look.image_warning) {
          showExploreAiNotice({
            title: `Look concept generated with ${activeTxtLabel}`,
            detail: `Showing stock preview image for "${data.look.title}": ${data.look.image_warning}`,
            kind: "warn",
          });
          toast(`Generated "${data.look.title}" concept, but AI image failed: ${data.look.image_warning}`, true);
        } else {
          hideExploreAiNotice();
          toast(
            data.look.imageGeneratedByUserKey
              ? `Generated "${data.look.title}" using your ${data.look.imageProvider === "openai" ? "OpenAI" : "Gemini"} API key!`
              : `Generated "${data.look.title}" concept using ${activeTxtLabel}!`
          );
        }
      }
    } catch (err) {
      toast(err.message, true);
      if (/spend cap|\$10/i.test(String(err?.message || ""))) loadUserQuota();
    } finally {
      btn.disabled = false;
      btn.textContent = "+ Generate AI Look (My Key)";
    }
  });

  const handleTrendsGridClick = async (e) => {
    const createBtn = e.target.closest("[data-create-from-explore]");
    if (createBtn) {
      applyExploreStyleToStylist(createBtn.dataset.createFromExplore);
      return;
    }
    const tryOnBtn = e.target.closest("[data-tryon-trend]");
    if (tryOnBtn) {
      const id = tryOnBtn.dataset.tryonTrend;
      const customPhoto = String(state.settings.explore_model_photo || "").trim();
      if (!customPhoto) {
        toast("Upload a photo of a person first using '+ My Model Photo' above.", true);
        return;
      }
      if (!hasEffectiveImageAi()) {
        toast("Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate Virtual Try-On images.", true);
        switchView("account");
        setSettingsTab("advanced");
        openAiKeyModal("openai");
        return;
      }
      const found = getWeeklyTrendsPool().find((t) => t.id === id);
      if (!found) return;
      tryOnBtn.disabled = true;
      tryOnBtn.textContent = "Generating...";
      hideExploreAiNotice();
      try {
        const res = await api("/api/explore-tryon", {
          method: "POST",
          body: JSON.stringify({
            title: found.title,
            pieces: found.pieces || [],
            model_photo_data: customPhoto,
            ...getAiPayload(),
          }),
        });
        if (res?.quota) applyQuotaUpdate(res.quota);
        if (res.imageUrl) {
          state.tryOnImages[id] = res.imageUrl;
          renderExploreGrid();
          hideExploreAiNotice();
          toast(`Generated "${found.title}" on your photo using ${res.provider === "openai" ? "OpenAI" : "Gemini"}!`);
        } else {
          if (res?.spend_cap_exceeded) loadUserQuota();
          const msg = res.image_warning || res.error || "Could not generate try-on image with your API key.";
          showExploreAiNotice({
            title: res?.spend_cap_exceeded
              ? `Paid Studio Budget Cap Reached`
              : `Try-on image failed for "${found.title}"`,
            detail: msg,
            kind: res?.spend_cap_exceeded ? "warn" : "fail",
          });
          toast(msg, true);
        }
      } catch (err) {
        if (/spend cap|\$10/i.test(String(err?.message || ""))) loadUserQuota();
        const msg = err?.message || "Could not generate try-on image. Check your Owner Paid Image Key or personal Gemini / OpenAI key in Settings.";
        showExploreAiNotice({
          title: `Try-on image failed for "${found.title}"`,
          detail: msg,
          kind: "fail",
        });
        toast(msg, true);
      } finally {
        tryOnBtn.disabled = false;
        tryOnBtn.textContent = "Try On (My Photo · Paid AI)";
      }
      return;
    }
    const saveBtn = e.target.closest("[data-toggle-save-trend]");
    if (saveBtn) {
      const id = saveBtn.dataset.toggleSaveTrend;
      const saved = Array.isArray(state.settings.saved_trends) ? [...state.settings.saved_trends] : [];
      const existingIdx = saved.findIndex((t) => t.id === id);
      if (existingIdx >= 0) {
        saved.splice(existingIdx, 1);
        state.settings.saved_trends = saved;
        await persistSettingsOnly();
        renderExploreGrid();
        toast("Removed from Saved Trends.");
      } else {
        const found = getWeeklyTrendsPool().find((t) => t.id === id);
        if (found) {
          // Do not save photos into Saved Trends — keep only the style formula metadata
          const { imageUrl, image_data, model_photo_data, imageGeneratedByUserKey, ...trendWithoutPhoto } = found;
          saved.unshift({ ...trendWithoutPhoto, saved_at: new Date().toISOString() });
          state.settings.saved_trends = saved;
          await persistSettingsOnly();
          renderExploreGrid();
          toast(`Saved "${found.title}" to Saved Trends (without photo).`);
        }
      }
      return;
    }
    const rmBtn = e.target.closest("[data-remove-saved-trend]");
    if (rmBtn) {
      const id = rmBtn.dataset.removeSavedTrend;
      state.settings.saved_trends = (state.settings.saved_trends || []).filter((t) => t.id !== id);
      await persistSettingsOnly();
      renderExploreGrid();
      toast("Removed from Saved Trends.");
    }
  };

  $("#explore-grid")?.addEventListener("click", handleTrendsGridClick);
  $("#saved-trends-grid")?.addEventListener("click", handleTrendsGridClick);

  $("#stylist-results").addEventListener("click", async (e) => {
    const viewBtn = e.target.closest("[data-outfit-view]");
    if (viewBtn) {
      const outfit = state.recommendations[Number(viewBtn.dataset.outfitIdx)];
      if (!outfit || !outfit.tryOnImageUrl) return;
      outfit.showTryOn = viewBtn.dataset.outfitView === "tryon";
      renderStylistResults();
      return;
    }
    const tryOnBtn = e.target.closest("[data-tryon-outfit]");
    if (tryOnBtn) {
      const idx = Number(tryOnBtn.dataset.tryonOutfit);
      const outfit = state.recommendations[idx];
      if (!outfit || outfit.tryOnLoading) return;
      const customPhoto = String(state.settings.explore_model_photo || "").trim();
      if (!customPhoto) {
        toast("Upload a profile photo first in Settings → About Me (Paid feature for Virtual Try-On).", true);
        switchView("account");
        setSettingsTab("basic");
        $("#about-me-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      if (!hasEffectiveImageAi()) {
        toast("Virtual Try-On is a Paid feature. Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings (or sign in with a Paid/Admin account).", true);
        switchView("account");
        setSettingsTab("advanced");
        openAiKeyModal("openai");
        return;
      }
      const itemsList = Array.isArray(outfit.items) ? outfit.items : [];
      const pieceNames = itemsList.map((p) => String(p.name || "").trim()).filter(Boolean);
      const cardTitle = pieceNames.length ? pieceNames.slice(0, 2).join(" & ") : `Look #${idx + 1}`;
      const aboutMe = getAboutMePayload();
      outfit.tryOnLoading = true;
      renderStylistResults();
      try {
        const res = await api("/api/outfit-tryon", {
          method: "POST",
          body: JSON.stringify({
            title: cardTitle,
            pieces: itemsList.map((p) => ({
              name: p.name || "",
              category: p.category || "",
              subcategory: p.subcategory || "",
              primary_color: p.primary_color || "",
              fabric: p.fabric || "",
              fit: p.fit || "",
            })),
            model_photo_data: customPhoto,
            ...(aboutMe ? { about_me: aboutMe } : {}),
            ...getAiPayload(),
          }),
        });
        if (res?.quota) applyQuotaUpdate(res.quota);
        if (res.imageUrl) {
          outfit.tryOnImageUrl = res.imageUrl;
          outfit.showTryOn = true;
          toast(`Generated virtual try-on for "${cardTitle}" using ${res.provider === "openai" ? "OpenAI" : "Gemini"}!`);
        } else {
          if (res?.spend_cap_exceeded) loadUserQuota();
          toast(res.image_warning || res.error || "Could not generate virtual try-on image.", true);
        }
      } catch (err) {
        if (/spend cap|\$10/i.test(String(err?.message || ""))) loadUserQuota();
        toast(err?.message || "Could not generate virtual try-on image.", true);
      } finally {
        outfit.tryOnLoading = false;
        if (state.recommendations.includes(outfit)) renderStylistResults();
      }
      return;
    }
    const swapBtn = e.target.closest("[data-swap-outfit]");
    if (swapBtn) {
      openSwapModal(Number(swapBtn.dataset.swapOutfit), swapBtn.dataset.swapCat);
      return;
    }
    const logBtn = e.target.closest("[data-log-stylist-outfit]");
    if (logBtn) {
      const idx = Number(logBtn.dataset.logStylistOutfit);
      const outfit = state.recommendations[idx];
      if (!outfit) return;
      const occ = $("#occ-input").value.trim() || "Styled Look";
      const itemsList = Array.isArray(outfit.items) ? outfit.items : getOutfitItemObjects(outfit.item_ids || []);
      await logOutfitToDate({
        date: todayPlainDateStr(),
        outfitName: `${occ} — ${outfit.harmony_type}`,
        itemIds: outfit.item_ids || itemsList.map((i) => i.id),
        formality: inferOutfitFormalityFromItems(itemsList),
        notes: outfit.stylist_note || "",
      });
      toast("Logged to today on Outfit Calendar!");
      return;
    }
    const saveBtn = e.target.closest("[data-open-save-outfit]");
    if (saveBtn) {
      const idx = Number(saveBtn.dataset.openSaveOutfit);
      const outfit = state.recommendations[idx];
      if (!outfit) return;
      state.pendingSaveOutfitIndex = idx;
      const occ = $("#occ-input").value.trim() || "Everyday Look";
      $("#save-outfit-name").value = `${occ} — ${outfit.harmony_type}`;
      $("#save-outfit-occasion").value = occ;
      $("#save-outfit-notes").value = outfit.stylist_note || "";
      $("#save-outfit-modal").classList.remove("hidden");
    }
  });

  $("#swap-options-list").addEventListener("click", (e) => {
    const opt = e.target.closest("[data-pick-swap-id]");
    if (opt) applySwap(opt.dataset.pickSwapId);
  });

  $("#save-outfit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const outfit = state.recommendations[state.pendingSaveOutfitIndex];
    if (!outfit) return;
    const tempF = inputTempToF($("#wx-temp").value);
    const dateInfo = getStylistDateInfo();
    const wxSummary =
      dateInfo.offsetDays > 0
        ? `${dateInfo.shortLabel} · ${toDisplayTemp(tempF)} · ${state.weatherCondition}`
        : `${toDisplayTemp(tempF)} · ${state.weatherCondition}`;
    const saved = {
      id: uid(),
      name: $("#save-outfit-name").value.trim(),
      occasion: $("#save-outfit-occasion").value.trim(),
      planned_date: dateInfo.offsetDays > 0 ? dateInfo.iso : "",
      weather_summary: wxSummary,
      temperature_f: tempF,
      trend_tag: $("#trend-select").value,
      item_ids: outfit.item_ids,
      styling_notes: $("#save-outfit-notes").value.trim(),
      color_harmony: outfit.harmony_type,
      tips_applied: outfit.tips_applied,
      is_favorite: $("#save-outfit-fav").checked,
      wear_count: 0,
      created_at: new Date().toISOString(),
    };
    await persistOutfit(saved);
    closeModal("save-outfit-modal");
    renderSavedOutfits();
    renderStats();
    updateStorageIndicators();
    toast("Outfit saved to Saved Looks!");
  });

  // Saved Looks
  $("#fav-filter-btn").addEventListener("click", (e) => {
    state.favOnly = !state.favOnly;
    e.currentTarget.classList.toggle("btn-primary", state.favOnly);
    e.currentTarget.classList.toggle("btn-secondary", !state.favOnly);
    renderSavedOutfits();
  });

  $("#saved-grid").addEventListener("click", async (e) => {
    const logBtn = e.target.closest("[data-log-saved-outfit]");
    if (logBtn) {
      const o = state.outfits.find((x) => x.id === logBtn.dataset.logSavedOutfit);
      if (!o) return;
      await logOutfitToDate({
        date: todayPlainDateStr(),
        outfitId: o.id,
        outfitName: o.name,
        itemIds: o.item_ids || [],
        formality: inferOutfitFormalityFromItems(getOutfitItemObjects(o.item_ids || [])),
        notes: o.styling_notes || "",
      });
      toast(`Logged "${o.name}" to today on Outfit Calendar!`);
      return;
    }
    const favBtn = e.target.closest("[data-toggle-fav]");
    if (favBtn) {
      const o = state.outfits.find((x) => x.id === favBtn.dataset.toggleFav);
      if (!o) return;
      await persistOutfit({ ...o, is_favorite: !o.is_favorite });
      renderSavedOutfits();
      renderStats();
      return;
    }
    const wearBtn = e.target.closest("[data-wear-outfit], [data-unwear-outfit]");
    if (wearBtn) {
      const isDec = Boolean(wearBtn.dataset.unwearOutfit);
      const outfitId = wearBtn.dataset.unwearOutfit || wearBtn.dataset.wearOutfit;
      const o = state.outfits.find((x) => x.id === outfitId);
      if (!o) return;
      const delta = isDec ? -1 : 1;
      const updatedOutfit = { ...o, wear_count: Math.max(0, (o.wear_count || 0) + delta) };
      for (const iid of o.item_ids || []) {
        const it = state.wardrobe.find((x) => x.id === iid);
        if (it) {
          it.wear_count = Math.max(0, (it.wear_count || 0) + delta);
        }
      }
      const idx = state.outfits.findIndex((x) => x.id === o.id);
      if (idx >= 0) state.outfits[idx] = updatedOutfit;
      await persistAll();
      renderSavedOutfits();
      renderWardrobe();
      renderStats();
      toast(isDec ? "Outfit wear removed." : "Outfit wear logged!");
      return;
    }
    const delBtn = e.target.closest("[data-delete-outfit]");
    if (delBtn) {
      if (!confirm("Delete this saved outfit?")) return;
      await removeOutfit(delBtn.dataset.deleteOutfit);
      renderSavedOutfits();
      renderStats();
      updateStorageIndicators();
      toast("Saved outfit deleted.");
    }
  });

  // Outfit Calendar & Outfit Photo Wardrobe Matcher
  $("#calendar-prev-month")?.addEventListener("click", () => {
    const next = shiftYearMonth(state.calendarYear, state.calendarMonth, -1);
    state.calendarYear = next.year;
    state.calendarMonth = next.month;
    renderCalendarMonthGrid();
  });
  $("#calendar-next-month")?.addEventListener("click", () => {
    const next = shiftYearMonth(state.calendarYear, state.calendarMonth, 1);
    state.calendarYear = next.year;
    state.calendarMonth = next.month;
    renderCalendarMonthGrid();
  });
  const jumpCalendarToToday = () => {
    const todayStr = todayPlainDateStr();
    const p = parsePlainDate(todayStr);
    state.calendarSelectedDate = todayStr;
    if (p) {
      state.calendarYear = p.year;
      state.calendarMonth = p.month;
    }
    renderCalendarView();
  };
  $("#calendar-today-btn")?.addEventListener("click", jumpCalendarToToday);
  $("#calendar-log-today-btn")?.addEventListener("click", () => {
    jumpCalendarToToday();
    $("#calendar-day-panel")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
  $("#calendar-month-grid")?.addEventListener("click", (e) => {
    const cell = e.target.closest("[data-cal-date]");
    if (!cell) return;
    const dateStr = cell.dataset.calDate;
    const p = parsePlainDate(dateStr);
    if (!p) return;
    state.calendarSelectedDate = dateStr;
    state.calendarYear = p.year;
    state.calendarMonth = p.month;
    renderCalendarView();
  });
  $("#calendar-day-logs")?.addEventListener("click", async (e) => {
    const delBtn = e.target.closest("[data-cal-delete-log]");
    if (!delBtn) return;
    if (!confirm("Remove this logged outfit from the calendar?")) return;
    await removeCalendarLog(delBtn.dataset.calDeleteLog);
    renderCalendarView();
    renderStats();
    toast("Removed calendar entry.");
  });
  $("#calendar-mode-tabs")?.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-cal-mode]");
    if (!tab) return;
    state.calendarMode = tab.dataset.calMode;
    renderCalendarDayPanel();
  });
  $("#calendar-saved-select")?.addEventListener("change", () => {
    const chosen = state.outfits.find((o) => o.id === $("#calendar-saved-select").value);
    const previewEl = $("#calendar-saved-preview");
    if (previewEl) {
      previewEl.innerHTML = getOutfitItemObjects(chosen?.item_ids || [])
        .slice(0, 4)
        .map((it) => `<img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" title="${esc(it.name)}" />`)
        .join("");
    }
  });
  $("#calendar-save-saved-btn")?.addEventListener("click", async () => {
    const selId = $("#calendar-saved-select")?.value;
    const o = state.outfits.find((x) => x.id === selId);
    if (!o) {
      toast("Choose a saved look first.", true);
      return;
    }
    const notes = $("#calendar-saved-notes")?.value.trim() || "";
    await logOutfitToDate({
      date: state.calendarSelectedDate || todayPlainDateStr(),
      outfitId: o.id,
      outfitName: o.name,
      itemIds: o.item_ids || [],
      formality: inferOutfitFormalityFromItems(getOutfitItemObjects(o.item_ids || [])),
      notes,
    });
    if ($("#calendar-saved-notes")) $("#calendar-saved-notes").value = "";
    toast(`Logged "${o.name}" for ${formatReadableDate(state.calendarSelectedDate)}.`);
  });
  $("#calendar-piece-search")?.addEventListener("input", (e) => {
    state.calendarCustomSearch = e.target.value;
    renderCalendarCustomComposer();
  });
  $("#calendar-piece-picker")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cal-toggle-piece]");
    if (!btn) return;
    const id = btn.dataset.calTogglePiece;
    const set = new Set(state.calendarCustomSelectedIds || []);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    state.calendarCustomSelectedIds = Array.from(set);
    renderCalendarCustomComposer();
  });
  $("#calendar-custom-clear-btn")?.addEventListener("click", () => {
    state.calendarCustomSelectedIds = [];
    renderCalendarCustomComposer();
  });
  $("#calendar-save-custom-btn")?.addEventListener("click", async () => {
    const ids = state.calendarCustomSelectedIds || [];
    if (!ids.length) {
      toast("Pick at least one wardrobe piece first.", true);
      return;
    }
    const nameInput = $("#calendar-custom-name")?.value.trim() || "";
    const formality = $("#calendar-custom-formality")?.value || "casual";
    const notes = $("#calendar-custom-notes")?.value.trim() || "";
    await logOutfitToDate({
      date: state.calendarSelectedDate || todayPlainDateStr(),
      outfitName: nameInput || `Custom Outfit (${ids.length} piece${ids.length === 1 ? "" : "s"})`,
      itemIds: ids,
      formality,
      notes,
    });
    state.calendarCustomSelectedIds = [];
    if ($("#calendar-custom-name")) $("#calendar-custom-name").value = "";
    if ($("#calendar-custom-notes")) $("#calendar-custom-notes").value = "";
    renderCalendarCustomComposer();
    toast(`Logged custom outfit for ${formatReadableDate(state.calendarSelectedDate)}.`);
  });
  $("#calendar-scan-pick-btn")?.addEventListener("click", () => {
    $("#calendar-scan-input")?.click();
  });
  $("#calendar-scan-input")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) runOutfitPhotoMatch(file);
    e.target.value = "";
  });
  $("#calendar-scan-matched")?.addEventListener("change", (e) => {
    const box = e.target.closest("[data-cal-scan-toggle]");
    if (!box || !state.calendarScanState) return;
    const id = box.dataset.calScanToggle;
    const set = new Set(state.calendarScanState.selectedItemIds || []);
    if (box.checked) set.add(id);
    else set.delete(id);
    state.calendarScanState.selectedItemIds = Array.from(set);
    if ($("#calendar-matched-count")) $("#calendar-matched-count").textContent = String(set.size);
  });
  $("#calendar-scan-clear-btn")?.addEventListener("click", () => {
    state.calendarScanState = null;
    renderCalendarScanComposer();
  });
  $("#calendar-save-scan-btn")?.addEventListener("click", async () => {
    const sc = state.calendarScanState;
    if (!sc) return;
    const outfitName = $("#calendar-scan-name")?.value.trim() || sc.outfitName || "Scanned Outfit";
    const formality = $("#calendar-scan-formality")?.value || sc.formality || "casual";
    const notes = $("#calendar-scan-notes")?.value.trim() || "";
    await logOutfitToDate({
      date: state.calendarSelectedDate || todayPlainDateStr(),
      outfitName,
      itemIds: sc.selectedItemIds || [],
      formality,
      photoData: sc.imageData || "",
      matchedSource: sc.source || "local",
      unmatchedItems: sc.unmatchedItems || [],
      notes,
    });
    state.calendarScanState = null;
    renderCalendarScanComposer();
    toast(`Saved scanned outfit for ${formatReadableDate(state.calendarSelectedDate)}.`);
  });

  // Appearance & General Settings (instant live apply + persist)
  document.addEventListener("click", (e) => {
    const settingsTabBtn = e.target.closest("[data-settings-tab]");
    if (settingsTabBtn) {
      setSettingsTab(settingsTabBtn.dataset.settingsTab);
      return;
    }
    const jumpGeminiBtn = e.target.closest("[data-jump-gemini-settings]");
    if (jumpGeminiBtn) {
      switchView("account");
      setSettingsTab("advanced");
      const wrap = $("#gemini-key-field-wrap");
      wrap?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const checkGeminiBtn = e.target.closest("[data-check-gemini-features]");
    if (checkGeminiBtn) {
      switchView("account");
      setSettingsTab("advanced");
      const wrap = $("#gemini-key-field-wrap");
      wrap?.scrollIntoView({ behavior: "smooth", block: "center" });
      const activeImg = getActiveImageProvider();
      const targetProv = activeImg.provider || getActiveTextProvider().provider || "gemini";
      if (getProviderKey(targetProv) && (lastCheckedKeys[targetProv] !== getProviderKey(targetProv) || !lastFeatureResults[targetProv])) {
        runProviderFeatureCheck(targetProv, { silentToast: false });
      }
    }
  });

  $("#gate-theme-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-theme-choice]");
    if (!btn) return;
    const nextMode = normalizeModePref(btn.dataset.themeChoice);
    state.settings.theme = nextMode;
    state.settings.theme_mode = nextMode;
    applyAppearanceSettings();
  });

  $("#setup-theme-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-theme-choice]");
    if (!btn) return;
    const nextMode = normalizeModePref(btn.dataset.themeChoice);
    state.settings.theme = nextMode;
    state.settings.theme_mode = nextMode;
    applyAppearanceSettings();
  });

  $("#auth-theme-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-theme-choice]");
    if (!btn) return;
    const nextMode = normalizeModePref(btn.dataset.themeChoice);
    state.settings.theme = nextMode;
    state.settings.theme_mode = nextMode;
    applyAppearanceSettings();
  });

  $("#theme-pills")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-theme-choice]");
    if (!btn) return;
    const nextMode = normalizeModePref(btn.dataset.themeChoice);
    state.settings.theme = nextMode;
    state.settings.theme_mode = nextMode;
    applyAppearanceSettings();
    await persistSettingsOnly();
  });

  $("#theme-palette-grid")?.addEventListener("click", async (e) => {
    const card = e.target.closest("[data-palette-choice]");
    if (!card) return;
    const nextPalette = normalizePalettePref(card.dataset.paletteChoice, "classic");
    state.settings.theme_palette = nextPalette;
    state.settings.theme_light_palette = nextPalette;
    state.settings.theme_dark_palette = nextPalette;
    applyAppearanceSettings();
    await persistSettingsOnly();
  });

  $("#theme-light-palette")?.addEventListener("change", async (e) => {
    const nextLight = normalizePalettePref(e.target.value, "classic");
    state.settings.theme_light_palette = nextLight;
    if (state.settings.theme_dark_palette === nextLight) {
      state.settings.theme_palette = nextLight;
    }
    applyAppearanceSettings();
    await persistSettingsOnly();
  });

  $("#theme-dark-palette")?.addEventListener("change", async (e) => {
    const nextDark = normalizePalettePref(e.target.value, "classic");
    state.settings.theme_dark_palette = nextDark;
    if (state.settings.theme_light_palette === nextDark) {
      state.settings.theme_palette = nextDark;
    }
    applyAppearanceSettings();
    await persistSettingsOnly();
  });

  $("#theme-light-wells-toggle")?.addEventListener("change", async (e) => {
    state.settings.theme_light_wells = Boolean(e.target.checked);
    applyAppearanceSettings();
    await persistSettingsOnly();
  });

  $("#set-font-size").addEventListener("change", async (e) => {
    state.settings.font_size = e.target.value;
    applyAppearanceSettings();
    await persistSettingsOnly();
  });

  $("#set-default-view").addEventListener("change", async (e) => {
    state.settings.default_view = e.target.value;
    await persistSettingsOnly();
    toast("Default starting tab updated.");
  });

  $("#set-compact-grid").addEventListener("change", async (e) => {
    state.settings.compact_grid = e.target.checked;
    applyAppearanceSettings();
    await persistSettingsOnly();
  });

  // Preferences & Storage Management
  $("#modal-gemini-key")?.addEventListener("input", () => {
    $("#modal-gemini-error")?.classList.add("hidden");
  });
  $("#setup-gemini-key")?.addEventListener("input", () => {
    $("#setup-gemini-error")?.classList.add("hidden");
  });

  for (const prov of ["gemini", "openai", "claude"]) {
    $(`#${prov}-open-modal-btn`)?.addEventListener("click", () => openAiKeyModal(prov));
    $(`#${prov}-replace-key-btn`)?.addEventListener("click", () => openAiKeyModal(prov));
    $(`#${prov}-test-features-btn`)?.addEventListener("click", () => {
      runProviderFeatureCheck(prov, { silentToast: false });
    });
    $(`#${prov}-remove-key-btn`)?.addEventListener("click", async () => {
      const meta = AI_PROVIDER_META[prov];
      state.settings[meta.keyField] = "";
      resetProviderFeatureCheck(prov);
      await persistAll();
      syncUserUI();
      toast(`${meta.name} API key removed.`);
    });
  }

  $("#set-ai-provider")?.addEventListener("change", async (e) => {
    state.settings.ai_provider = e.target.value;
    await persistSettingsOnly();
    syncUserUI();
    toast("Updated active text & scan AI provider.");
  });
  $("#set-image-provider")?.addEventListener("change", async (e) => {
    state.settings.image_provider = e.target.value;
    await persistSettingsOnly();
    syncUserUI();
    toast("Updated active image generation AI provider.");
  });
  $("#scan-photo-mode")?.addEventListener("change", async (e) => {
    const val = ["free-cutout", "ai-studio", "original"].includes(e.target.value) ? e.target.value : "free-cutout";
    state.settings.scan_photo_mode = val;
    syncStudioPhotoOptionUI();
    await persistSettingsOnly();
  });

  $("#studio-photo-option-bar")?.addEventListener("click", (e) => {
    const card = e.target.closest("[data-photo-mode-card]");
    if (!card) return;
    const mode = card.dataset.photoModeCard;
    if (!["free-cutout", "ai-studio", "original"].includes(mode)) return;
    const selectEl = $("#scan-photo-mode");
    if (selectEl) {
      selectEl.value = mode;
      selectEl.dispatchEvent(new Event("change", { bubbles: true }));
    }
    syncPhotoModeCards();
  });
  syncPhotoModeCards();

  $("#gemini-key-modal-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (state.verifyingGeminiKey) return;
    const prov = activeKeyModalProvider;
    const meta = AI_PROVIDER_META[prov] || AI_PROVIDER_META.gemini;
    const keyVal = $("#modal-gemini-key").value.trim();
    const errEl = $("#modal-gemini-error");
    if (!keyVal) {
      if (errEl) {
        errEl.textContent = `Please paste a valid ${meta.name} API key.`;
        errEl.classList.remove("hidden");
      }
      $("#modal-gemini-key")?.focus();
      return;
    }
    const submitBtn = $("#gemini-modal-submit-btn");
    const cancelBtn = $("#gemini-modal-cancel-btn");
    const closeBtn = $("#gemini-modal-close-btn");
    const inputEl = $("#modal-gemini-key");

    state.verifyingGeminiKey = true;
    if (inputEl) inputEl.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    if (closeBtn) closeBtn.disabled = true;

    let ok = false;
    try {
      ok = await verifyProviderKeyBeforeSave(
        prov,
        keyVal,
        $("#modal-gemini-error"),
        submitBtn,
        "Verify & Save Key"
      );
      if (ok) {
        state.settings[meta.keyField] = keyVal;
        resetProviderFeatureCheck(prov);
        await persistAll();
        syncUserUI();
        state.verifyingGeminiKey = false;
        closeModal("gemini-key-modal");
        toast(`${meta.name} API key verified and saved! Checking supported features...`);
        runProviderFeatureCheck(prov, { silentToast: true });
      }
    } finally {
      state.verifyingGeminiKey = false;
      if (inputEl) inputEl.disabled = false;
      if (cancelBtn) cancelBtn.disabled = false;
      if (closeBtn) closeBtn.disabled = false;
      if (!ok) inputEl?.focus();
    }
  });

  $("#set-skin-depth")?.addEventListener("change", (e) => {
    updateSkinDepthSwatch(e.target.value);
  });

  $("#set-use-photo-for-stylist")?.addEventListener("change", async (e) => {
    state.settings.about_me = normalizeAboutMe({
      ...(state.settings.about_me || {}),
      use_photo_for_stylist: Boolean(e.target.checked),
    });
    renderStylistAboutMeBar();
    await persistSettingsOnly();
  });

  $("#clear-about-me-btn")?.addEventListener("click", async () => {
    state.settings.about_me = {
      ...DEFAULT_ABOUT_ME,
      use_photo_for_stylist: state.settings.about_me?.use_photo_for_stylist !== false,
    };
    syncUserUI();
    await persistSettingsOnly();
    toast("Cleared About Me profile fields.");
  });

  $("#stylist-edit-about-me-btn")?.addEventListener("click", () => {
    switchView("account");
    setSettingsTab("basic");
    $("#about-me-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    setTimeout(() => $("#set-skin-depth")?.focus({ preventScroll: true }), 120);
  });

  $("#settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    state.settings.name = $("#set-name").value.trim() || "My Wardrobe";
    state.settings.preferred_unit = $("#set-unit").value;
    state.settings.default_city = $("#set-city").value.trim();
    if ($("#set-ai-provider")) state.settings.ai_provider = $("#set-ai-provider").value;
    if ($("#set-image-provider")) state.settings.image_provider = $("#set-image-provider").value;
    state.settings.about_me = normalizeAboutMe({
      skin_depth: $("#set-skin-depth")?.value || "",
      skin_undertone: $("#set-skin-undertone")?.value || "",
      face_shape: $("#set-face-shape")?.value || "",
      body_build: $("#set-body-build")?.value || "",
      height: $("#set-height")?.value || "",
      weight: $("#set-weight")?.value || "",
      silhouette_goal: $("#set-silhouette-goal")?.value || "",
      style_notes: $("#set-style-notes")?.value || "",
      use_photo_for_stylist: $("#set-use-photo-for-stylist")
        ? Boolean($("#set-use-photo-for-stylist").checked)
        : state.settings.about_me?.use_photo_for_stylist !== false,
    });

    await persistAll();
    syncUserUI();
    renderStylistAboutMeBar();
    renderWardrobe();
    renderSavedOutfits();
    renderStats();
    toast("Preferences saved to your storage.");
  });

  $("#migrate-to-gdrive-btn").addEventListener("click", async () => {
    const clientId = (state.serverConfig.google_client_id || "").trim();
    if (!clientId) {
      toast("Google Sign-In is not configured on this host yet.", true);
      return;
    }
    const localItems = [...state.wardrobe];
    const localOutfits = [...state.outfits];
    const localLogs = [...state.calendarLogs];
    const localSettings = { ...state.settings };

    try {
      const drive = new GoogleDriveStore(clientId);
      const profile = await drive.connect("consent");
      const remote = await drive.loadAll();

      const itemMap = new Map((remote.items || []).map((i) => [i.id, upgradeWardrobeItem(i)]));
      localItems.forEach((i) => itemMap.set(i.id, upgradeWardrobeItem(i)));
      const outfitMap = new Map((remote.outfits || []).map((o) => [o.id, o]));
      localOutfits.forEach((o) => outfitMap.set(o.id, o));
      const logMap = new Map((Array.isArray(remote.calendar_logs) ? remote.calendar_logs : []).map((c) => [c.id, c]));
      localLogs.forEach((c) => logMap.set(c.id, c));

      state.storageMode = "gdrive";
      state.gdrive = drive;
      localStorage.setItem("tanuki_last_storage_mode", "gdrive");
      state.wardrobe = Array.from(itemMap.values());
      state.outfits = Array.from(outfitMap.values());
      state.calendarLogs = Array.from(logMap.values());
      state.settings = {
        ...localSettings,
        email: profile.email || localSettings.email,
      };
      await persistAll();
      syncUserUI();
      renderWardrobe();
      renderSavedOutfits();
      renderCalendarView();
      renderStats();
      toast(`Synced ${state.wardrobe.length} pieces to Google Drive!`);
      maybePromptDriveRename();
    } catch (err) {
      toast(err.message, true);
    }
  });

  $("#rename-gdrive-to-tanuki-btn")?.addEventListener("click", () => {
    maybePromptDriveRename({ force: true });
  });

  $("#system-health-refresh-btn")?.addEventListener("click", () => {
    runSystemHealthCheck();
  });

  $("#system-errors-filter")?.addEventListener("change", () => {
    renderSystemErrorLog();
  });

  $("#system-errors-clear-btn")?.addEventListener("click", () => {
    sessionErrorLog.length = 0;
    updateSystemErrorBadge();
    renderSystemErrorLog();
    runSystemHealthCheck();
    toast("Cleared session error log.");
  });

  $("#system-errors-test-btn")?.addEventListener("click", () => {
    showGlobalErrorToast(new Error("Test diagnostic error from Admin System tab."), {
      label: "Diagnostic Test",
      kind: "runtime",
    });
    runSystemHealthCheck();
  });

  $("#system-errors-copy-btn")?.addEventListener("click", async () => {
    const report = {
      exported_at: new Date().toISOString(),
      schema_version: CURRENT_SCHEMA_VERSION,
      metadata_version: CURRENT_METADATA_VERSION,
      storage_mode: state.storageMode,
      wardrobe_count: state.wardrobe.length,
      error_count: sessionErrorLog.length,
      errors: sessionErrorLog,
    };
    const jsonText = JSON.stringify(report, null, 2);
    try {
      await navigator.clipboard.writeText(jsonText);
      toast(`Copied diagnostic report (${sessionErrorLog.length} error${sessionErrorLog.length === 1 ? "" : "s"}).`);
    } catch {
      toast("Could not access clipboard — check browser permissions.", true);
    }
  });

  $("#drive-rename-keep-btn")?.addEventListener("click", () => {
    localStorage.setItem(DRIVE_RENAME_DEFERRED_KEY, "1");
    closeModal("drive-rename-modal");
    toast("Kept your current Google Drive folder name. You can rename it anytime in Settings.");
  });

  $("#drive-rename-confirm-btn")?.addEventListener("click", async () => {
    if (state.storageMode !== "gdrive" || !state.gdrive) {
      closeModal("drive-rename-modal");
      return;
    }
    const confirmBtn = $("#drive-rename-confirm-btn");
    const keepBtn = $("#drive-rename-keep-btn");
    const prevLabel = confirmBtn ? confirmBtn.textContent : "";
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.textContent = "Renaming…";
    }
    if (keepBtn) keepBtn.disabled = true;
    try {
      await state.gdrive.renameLegacyToTanuki();
      localStorage.removeItem(DRIVE_RENAME_DEFERRED_KEY);
      updateStorageIndicators();
      closeModal("drive-rename-modal");
      toast(`Renamed Google Drive storage to ${DRIVE_FOLDER_NAME}/${DRIVE_DATA_FILENAME}.`);
    } catch (err) {
      toast(err.message || "Could not rename Google Drive folder.", true);
    } finally {
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = prevLabel || "Approve & Rename to Tanuki";
      }
      if (keepBtn) keepBtn.disabled = false;
    }
  });

  $("#force-gdrive-sync-btn").addEventListener("click", async () => {
    try {
      await persistAll();
      toast("Synced with Google Drive.");
    } catch (err) {
      toast(err.message, true);
    }
  });

  $("#copy-gdrive-to-local-btn").addEventListener("click", async () => {
    await LocalBrowserStore.replaceAll({
      items: state.wardrobe,
      outfits: state.outfits,
      calendar_logs: state.calendarLogs,
      settings: state.settings,
    });
    toast("Saved backup copy to this browser's IndexedDB.");
  });

  async function seedStarter() {
    if (getStarterWardrobeItems().length > 0) {
      const removed = await removeStarterBundle();
      toast(`Removed ${removed} starter pieces from your wardrobe.`);
      return;
    }
    const limit = getWardrobeItemLimit();
    if (limit !== null && state.wardrobe.length >= limit) {
      toast(`Wardrobe limit reached (${limit}/${limit} items).`, true);
      return;
    }
    const count = await addStarterBundle();
    toast(`Added ${count} starter pieces (7 with Front + Back views) to your storage.`);
  }
  $("#empty-seed-btn").addEventListener("click", seedStarter);
  $("#account-seed-btn").addEventListener("click", seedStarter);

  $("#export-btn").addEventListener("click", () => {
    const payload = {
      exported_at: new Date().toISOString(),
      storage_mode: state.storageMode,
      settings: { ...state.settings, gemini_api_key: "", openai_api_key: "", claude_api_key: "" },
      items: state.wardrobe,
      outfits: state.outfits,
      calendar_logs: state.calendarLogs,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "tanuki-wardrobe-backup.json";
    a.click();
    URL.revokeObjectURL(url);
  });

  $("#import-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const incomingItems = Array.isArray(parsed.items) ? parsed.items : [];
      const incomingOutfits = Array.isArray(parsed.outfits) ? parsed.outfits : [];
      const incomingLogs = Array.isArray(parsed.calendar_logs) ? parsed.calendar_logs : [];
      const itemMap = new Map(state.wardrobe.map((i) => [i.id, i]));
      incomingItems.forEach((i) => {
        const id = i.id || uid();
        itemMap.set(id, upgradeWardrobeItem({ ...i, id }));
      });
      const limit = getWardrobeItemLimit();
      if (limit !== null && itemMap.size > limit) {
        toast(
          `Import cancelled: ${itemMap.size} items exceeds your ${limit}-item wardrobe limit.`,
          true
        );
        return;
      }
      const outfitMap = new Map(state.outfits.map((o) => [o.id, o]));
      incomingOutfits.forEach((o) => outfitMap.set(o.id || uid(), { ...o, id: o.id || uid() }));
      const logMap = new Map(state.calendarLogs.map((c) => [c.id, c]));
      incomingLogs.forEach((c) => {
        const id = c.id || uid();
        logMap.set(id, { ...c, id });
      });
      state.wardrobe = Array.from(itemMap.values());
      state.outfits = Array.from(outfitMap.values());
      state.calendarLogs = Array.from(logMap.values());
      await persistAll();
      renderWardrobe();
      renderSavedOutfits();
      renderCalendarView();
      renderStats();
      updateStorageIndicators();
      toast(`Imported ${incomingItems.length} pieces${incomingLogs.length ? ` and ${incomingLogs.length} calendar log${incomingLogs.length === 1 ? "" : "s"}` : ""}.`);
    } catch (err) {
      toast(`Import failed: ${err.message}`, true);
    } finally {
      e.target.value = "";
    }
  });

  // Shop Fit Check ("Will This Match My Closet?")
  const shopModeTabs = $("#shopcheck-mode-tabs");
  shopModeTabs?.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-shopcheck-mode]");
    if (!tab) return;
    setShopCheckMode(tab.dataset.shopcheckMode, { focusControl: false });
  });
  shopModeTabs?.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const nextMode = state.shopCheck.mode === "photo" ? "link" : "photo";
    setShopCheckMode(nextMode, { focusControl: false });
    $(nextMode === "link" ? "#shopcheck-tab-link" : "#shopcheck-tab-photo")?.focus();
  });
  $("#shopcheck-url-input")?.addEventListener("input", () => {
    clearShopCheckUrlError();
    if (state.shopCheck.blockedNotice) {
      state.shopCheck.blockedNotice = "";
      renderShopCheckBlockedNotice();
    }
  });
  $("#shopcheck-switch-photo-btn")?.addEventListener("click", () => {
    setShopCheckMode("photo", { focusControl: true });
  });

  const shopDropzone = $("#shopcheck-dropzone");
  const shopPhotoInput = $("#shopcheck-photo-input");
  const triggerShopPhotoPicker = () => shopPhotoInput?.click();
  $("#shopcheck-pick-btn")?.addEventListener("click", triggerShopPhotoPicker);
  $("#shopcheck-change-photo-btn")?.addEventListener("click", triggerShopPhotoPicker);
  shopPhotoInput?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleShopCheckFile(file);
    e.target.value = "";
  });
  shopDropzone?.addEventListener("dragover", (e) => {
    e.preventDefault();
    shopDropzone.classList.add("drag-over");
  });
  shopDropzone?.addEventListener("dragleave", () => shopDropzone.classList.remove("drag-over"));
  shopDropzone?.addEventListener("drop", (e) => {
    e.preventDefault();
    shopDropzone.classList.remove("drag-over");
    const file = e.dataTransfer?.files?.[0];
    if (file) handleShopCheckFile(file);
  });
  $("#shopcheck-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    runShopFitCheck({ useOverride: false });
  });
  $("#shopcheck-clear-btn")?.addEventListener("click", () => {
    resetShopCheckState({ focusPicker: false, preserveMode: true });
  });
  $("#shopcheck-edit-color")?.addEventListener("input", (e) => {
    const hx = String(e.target.value || "#3F3F46").toUpperCase();
    const labelEl = $("#shopcheck-edit-color-label");
    if (labelEl) labelEl.textContent = nearestFashionColor(hx).name;
  });
  $("#shopcheck-edit-card")?.addEventListener("submit", (e) => {
    e.preventDefault();
    runShopFitCheck({ useOverride: true });
  });
  $("#shopcheck-buy-btn")?.addEventListener("click", () => {
    addShopCheckCandidateToWardrobe();
  });
  $("#shopcheck-wishlist-btn")?.addEventListener("click", () => {
    saveShopCheckCandidateToWishlist();
  });
  $("#shopcheck-reset-btn")?.addEventListener("click", () => {
    resetShopCheckState({ focusPicker: true, preserveMode: true });
  });
  $("#shopcheck-results")?.addEventListener("click", (e) => {
    const openBtn = e.target.closest("[data-shopcheck-open-item]");
    if (openBtn) {
      const id = openBtn.dataset.shopcheckOpenItem;
      if (id && state.wardrobe.some((i) => i.id === id)) {
        openItemModal(id);
      }
    }
  });

  const signOutAndReturnToAuth = () => {
    if (state.gdrive) {
      state.gdrive.disconnect();
      state.gdrive = null;
    }
    removePrefWithLegacy(localStorage, "tanuki_last_storage_mode");
    removePrefWithLegacy(localStorage, "tanuki_last_email");
    state.wardrobe = [];
    state.outfits = [];
    state.calendarLogs = [];
    state.calendarScanState = null;
    state.calendarCustomSelectedIds = [];
    resetShopCheckState({ preserveMode: false });
    state.quota = null;
    state.adminUsage = null;
    renderQuotaMeters();
    showAuthScreen();
  };

  $("#setup-signout-btn")?.addEventListener("click", signOutAndReturnToAuth);
  $("#switch-storage-btn").addEventListener("click", signOutAndReturnToAuth);

  $("#wipe-local-btn").addEventListener("click", async () => {
    if (!confirm("Erase all wardrobe items, photos, calendar logs, and outfits stored in this browser's IndexedDB?")) return;
    await LocalBrowserStore.clearAll();
    if (state.storageMode === "local") {
      state.wardrobe = [];
      state.outfits = [];
      state.calendarLogs = [];
      state.calendarScanState = null;
      state.calendarCustomSelectedIds = [];
      resetShopCheckState({ preserveMode: false });
      renderWardrobe();
      renderSavedOutfits();
      renderCalendarView();
      renderStats();
      updateStorageIndicators();
    }
    toast("Local browser wardrobe data wiped.");
  });
}

bindEvents();
bootstrap();
