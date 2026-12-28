/* Tanuki — Shared application state, constants, DOM helpers, error logging, and unit converters. */

import { todayPlainDateStr } from "../calendar_utils.js";
import { VALID_MODES, VALID_PALETTES, loadSavedAppearance } from "../theme_system.js";

/**
 * Reads a preference from Web Storage, falling back to the legacy `atelier_` key prefix.
 * @param {Storage} store - Storage backend (`localStorage` or `sessionStorage`).
 * @param {string} key - Modern `tanuki_`-prefixed storage key.
 * @returns {string|null} Stored preference value, or `null` if unset.
 */
export function getLegacyPref(store, key) {
  const cur = store.getItem(key);
  if (cur !== null) return cur;
  return key.startsWith("tanuki_") ? store.getItem("atelier_" + key.slice(7)) : null;
}

/**
 * Removes a preference key and its legacy `atelier_`-prefixed counterpart from Web Storage.
 * @param {Storage} store - Storage backend (`localStorage` or `sessionStorage`).
 * @param {string} key - Modern `tanuki_`-prefixed storage key to remove.
 * @returns {void}
 */
export function removePrefWithLegacy(store, key) {
  store.removeItem(key);
  if (key.startsWith("tanuki_")) store.removeItem("atelier_" + key.slice(7));
}

/**
 * Normalizes a raw theme mode preference string into a supported mode value.
 * @param {string} rawMode - Raw mode setting (`light`, `dark`, `auto`, or legacy `system`).
 * @returns {string} Validated theme mode string.
 */
export function normalizeModePref(rawMode) {
  const clean = String(rawMode || "").trim().toLowerCase();
  const mapped = clean === "system" ? "auto" : clean;
  return VALID_MODES.includes(mapped) ? mapped : "light";
}

/**
 * Normalizes a raw theme palette identifier against the allowed palette catalog.
 * @param {string} rawPalette - Raw palette name.
 * @param {string} [fallback="classic"] - Palette identifier to return when `rawPalette` is invalid.
 * @returns {string} Validated palette identifier.
 */
export function normalizePalettePref(rawPalette, fallback = "classic") {
  const clean = String(rawPalette || "").trim().toLowerCase();
  return VALID_PALETTES.includes(clean) ? clean : fallback;
}

/**
 * Reads initial appearance settings from local storage, migrating legacy v0 theme keys when needed.
 * @returns {{theme: string, theme_mode: string, theme_palette: string, theme_light_palette: string, theme_dark_palette: string, theme_light_wells: boolean}} Normalized initial appearance preferences.
 */
export function readInitialAppearancePrefs() {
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

/**
 * Resolves a complete appearance configuration object from partial settings with optional saved fallbacks.
 * @param {Object} [source={}] - Partial settings object containing theme preferences.
 * @param {boolean} [fallbackToSaved=false] - Whether to fall back to locally saved appearance defaults.
 * @returns {{mode: string, palette: string, lightPalette: string, darkPalette: string, lightWells: boolean}} Resolved appearance settings.
 */
export function resolveSettingsAppearance(source = {}, fallbackToSaved = false) {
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

export const FALLBACK_SUBCATEGORIES = {
  tops: ["T-Shirt", "Button-Up Shirt", "Crewneck Sweater", "Turtleneck", "Cardigan", "Hoodie / Sweatshirt", "Knit Top", "Polo", "Tank / Camisole", "Blouse"],
  bottoms: ["Straight Jeans", "Wide-Leg Jeans", "Slim Jeans", "Tailored Trousers", "Chinos", "Shorts", "Midi Skirt", "Mini Skirt", "Joggers / Sweatpants", "Cargo Pants"],
  outerwear: ["Overcoat", "Trench Coat", "Blazer", "Field / Utility Jacket", "Bomber Jacket", "Denim Jacket", "Leather Jacket", "Puffer / Parka", "Rain Shell"],
  dresses: ["Midi Dress", "Maxi Dress", "Mini Dress", "Slip Dress", "Shirt Dress", "Jumpsuit / Romper"],
  shoes: ["Low-Top Sneakers", "Running Sneakers", "Chelsea Boots", "Lace-Up Boots", "Loafers", "Dress Shoes / Oxfords", "Heels / Pumps", "Sandals / Slides", "Flats / Mules"],
  accessories: ["Tote Bag", "Crossbody Bag", "Backpack", "Belt", "Scarf", "Hat / Cap", "Beanie", "Watch / Jewelry", "Sunglasses"],
};

export const FALLBACK_FASHION_COLORS = [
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

export const DEFAULT_COMFORT_TEMP_MIN_F = 58;
export const DEFAULT_COMFORT_TEMP_MAX_F = 76;

export const DEFAULT_ABOUT_ME = {
  skin_depth: "",
  skin_undertone: "",
  face_shape: "",
  height: "",
  weight: "",
  body_build: "",
  silhouette_goal: "",
  style_notes: "",
  comfort_temp_min_f: null,
  comfort_temp_max_f: null,
  use_photo_for_stylist: true,
};

export const SKIN_DEPTH_HEX = {
  fair: "#F5DEC8",
  light: "#EBC8A6",
  medium: "#D2A379",
  tan: "#B07C52",
  deep: "#6D442B",
};

export const ABOUT_ME_LABELS = {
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

export const WARDROBE_PLACEHOLDER_IMG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 375"><rect width="300" height="375" fill="#f3f1ed"/><path d="M112 132l24-16c6 8 22 8 28 0l24 16 18 18-14 26-14-7v72h-56v-72l-14 7-14-26 18-18z" fill="#e5e0d8" stroke="#9ca3af" stroke-width="4" stroke-linejoin="round"/><text x="150" y="274" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#78716c">No photo</text></svg>'
  );

export const FONT_SIZE_MAP = {
  sm: "14px",
  md: "15px",
  lg: "17px",
  xl: "19px",
};

export const DRIVE_RENAME_DEFERRED_KEY = "tanuki_drive_rename_deferred";

export const AI_PROVIDER_META = {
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

export const state = {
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
  lastStylistQueryKey: "",
  seenStylistSignatures: [],
  activeStylistSessionContext: null,
  activeReferenceOutfit: null,
  stylistLoadMoreExhausted: false,
  stylistLoadingMore: false,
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
  itemModalNavIds: [],
  itemModalNavLabel: "Wardrobe",
  itemModalDirty: false,
  itemModalDirtyReason: "",
  itemModalEditRev: 0,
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

/**
 * Queries the DOM for the first element matching a CSS selector.
 * @param {string} sel - CSS selector string.
 * @returns {Element|null} First matching DOM element, or `null` if none found.
 */
export const $ = (sel) => document.querySelector(sel);

/**
 * Queries the DOM for all elements matching a CSS selector and returns them as an array.
 * @param {string} sel - CSS selector string.
 * @returns {Element[]} Array of matching DOM elements.
 */
export const $$ = (sel) => Array.from(document.querySelectorAll(sel));

/**
 * Escapes HTML special characters in a string to prevent XSS when building HTML templates.
 * @param {*} str - Value to escape.
 * @returns {string} HTML-escaped string.
 */
export function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Generates a unique identifier string using `crypto.randomUUID()` with a fallback generator.
 * @returns {string} Unique ID string.
 */
export function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/**
 * Displays a transient toast notification banner at the bottom of the viewport.
 * @param {string} msg - Message text to display.
 * @param {boolean} [isError=false] - Whether to style and announce the toast as an error alert.
 * @returns {void}
 */
export function toast(msg, isError = false) {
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

export const MAX_SESSION_ERRORS = 50;

export const sessionErrorLog = [];

/**
 * Checks whether the currently authenticated user has admin or developer privileges.
 * @returns {boolean} `true` if the user is an admin or developer.
 */
export function isAdminOrDeveloper() {
  return Boolean(state.access?.is_developer || state.access?.is_admin);
}

/**
 * Records a runtime or API error entry into the bounded in-memory session error log and updates the error badge.
 * @param {Object} [entry={}] - Error metadata (`kind`, `label`, `message`, `status`, `route`, `detail`).
 * @returns {void}
 */
export function recordSessionError(entry = {}) {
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

/**
 * Updates the System Diagnostics error count badge visibility and count for admin/developer users.
 * @returns {void}
 */
export function updateSystemErrorBadge() {
  const badge = $("#settings-system-err-badge");
  if (!badge) return;
  const count = sessionErrorLog.length;
  badge.textContent = String(count);
  badge.classList.toggle("hidden", count === 0 || !isAdminOrDeveloper());
}

/**
 * Renders the filtered session error log list inside the System Diagnostics settings tab.
 * @returns {void}
 */
export function renderSystemErrorLog() {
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

/**
 * Logs an uncaught runtime or promise rejection error and displays a deduplicated error toast.
 * @param {*} rawErr - Error object or message string.
 * @param {Object} [options={}] - Display metadata (`label`, `kind`).
 * @returns {void}
 */
export function showGlobalErrorToast(rawErr, { label = "Runtime Error", kind = "runtime" } = {}) {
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

/**
 * Registers global `window` `error` and `unhandledrejection` listeners to capture and surface runtime failures.
 * @returns {void}
 */
export function bindGlobalErrorHandlers() {
  window.addEventListener("error", (event) => {
    // Ignore missing image/resource load errors (handled via inline fallbacks).
    if (event.target && event.target !== window) return;
    showGlobalErrorToast(event.error || event.message, { label: "Runtime Error", kind: "runtime" });
  });
  window.addEventListener("unhandledrejection", (event) => {
    showGlobalErrorToast(event.reason, { label: "Unhandled Promise", kind: "runtime" });
  });
}

/**
 * Formats a temperature in Fahrenheit into the user's preferred display unit (°F or °C).
 * @param {number|string} tempF - Temperature value in degrees Fahrenheit.
 * @returns {string} Formatted temperature string with unit suffix (e.g., `68°F` or `20°C`).
 */
export function toDisplayTemp(tempF) {
  if (state.settings?.preferred_unit === "C") {
    return `${Math.round(((tempF - 32) * 5) / 9)}°C`;
  }
  return `${Math.round(tempF)}°F`;
}

/**
 * Converts a numeric temperature input from the user's preferred unit into degrees Fahrenheit.
 * @param {number|string} val - Input temperature value.
 * @returns {number} Temperature in degrees Fahrenheit.
 */
export function inputTempToF(val) {
  const num = Number(val);
  if (Number.isNaN(num)) return 68;
  if (state.settings?.preferred_unit === "C") {
    return Math.round((num * 9) / 5 + 32);
  }
  return Math.round(num);
}

/**
 * Converts a Fahrenheit temperature into a rounded numeric value in the user's preferred input unit.
 * @param {number|string} tempF - Temperature in degrees Fahrenheit.
 * @returns {number} Rounded temperature in °F or °C for form inputs.
 */
export function fToInputTemp(tempF) {
  if (state.settings?.preferred_unit === "C") {
    return Math.round(((tempF - 32) * 5) / 9);
  }
  return Math.round(tempF);
}

let activeKeyModalProvider = "gemini";

/**
 * Returns the AI provider identifier currently active in the API key modal.
 * @returns {string} Active provider key (`"gemini"`, `"openai"`, or `"claude"`).
 */
export function getActiveKeyModalProvider() {
  return activeKeyModalProvider;
}

/**
 * Sets the AI provider identifier currently active in the API key modal.
 * @param {string} provider - Provider key (`"gemini"`, `"openai"`, or `"claude"`).
 * @returns {void}
 */
export function setActiveKeyModalProvider(provider) {
  activeKeyModalProvider = provider;
}

/** Cross-module action registry for late-bound UI callbacks (prevents circular module coupling). */
export const actions = {};

/**
 * Strips bulky base64/data-URL image fields from a single wardrobe item so API requests stay tiny.
 * @param {Object} item - Wardrobe garment object.
 * @returns {Object} Lightweight metadata copy safe for JSON POST payloads and compact storage.
 */
export function stripGarmentImages(item) {
  if (!item || typeof item !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(item)) {
    if (
      k === "image_data" ||
      k === "back_image_data" ||
      k === "original_image_data" ||
      k === "original_back_image_data" ||
      k === "studio_image_data" ||
      k === "cutout_image_data"
    ) {
      continue;
    }
    if (typeof v === "string" && v.startsWith("data:") && v.length > 256) {
      continue;
    }
    out[k] = v;
  }
  return out;
}

/**
 * Converts a full wardrobe array into compact metadata-only objects for stylist, trip, and suggester API calls.
 * @param {Array<Object>} [wardrobe=[]] - Full wardrobe items stored in browser state.
 * @returns {Array<Object>} Array of image-free garment metadata objects.
 */
export function buildLightWardrobe(wardrobe = []) {
  return (Array.isArray(wardrobe) ? wardrobe : []).map(stripGarmentImages);
}
