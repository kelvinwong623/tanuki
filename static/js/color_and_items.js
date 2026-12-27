/* Tanuki — Color math/matching, garment schema upgrades, About Me profile, and subcategory helpers. */

import { CURRENT_SCHEMA_VERSION } from "../storage.js";
import { CURRENT_METADATA_VERSION, assessItemMetadataFreshness } from "../wardrobe_utils.js";
import {
  $,
  ABOUT_ME_LABELS,
  DEFAULT_ABOUT_ME,
  DEFAULT_COMFORT_TEMP_MAX_F,
  DEFAULT_COMFORT_TEMP_MIN_F,
  FALLBACK_FASHION_COLORS,
  FALLBACK_SUBCATEGORIES,
  SKIN_DEPTH_HEX,
  esc,
  getLegacyPref,
  resolveSettingsAppearance,
  state,
  toDisplayTemp,
  toast,
} from "./state.js";
import { hasEffectiveTextAi } from "./api_and_quota.js";
import { renderStats } from "./stats_view.js";
import { persistAll, persistSettingsOnly } from "./storage_sync.js";
import { renderWardrobe } from "./wardrobe_view.js";

/**
 * Converts a 6-character hex color string into an `[r, g, b]` numeric tuple.
 * @param {string} hex - Hex color code (with or without leading `#`).
 * @returns {[number, number, number]} RGB channel values in the range 0–255.
 */
export function hexToRgb(hex) {
  const clean = String(hex || "#3F3F46").trim().replace(/^#/, "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return [63, 63, 70];
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

/**
 * Finds the closest named fashion color from the palette to a given hex color using Euclidean RGB distance.
 * @param {string} hex - Hex color string to match.
 * @returns {{name: string, hex: string}} Closest fashion color object.
 */
export function nearestFashionColor(hex) {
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

/**
 * Normalizes a garment item's color fields into a canonical array of `{ name, hex }` swatches.
 * @param {Object} item - Wardrobe item object (supporting modern `colors[]` and legacy `color`/`color_hex`).
 * @returns {Array<{name: string, hex: string}>} Normalized array of item color swatches.
 */
export function normalizeItemColors(item) {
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

/**
 * Determines whether a garment category displays and tracks a clothing fit field (e.g., Slim, Relaxed).
 * @param {string} category - Garment category identifier.
 * @returns {boolean} `true` for apparel categories (`tops`, `bottoms`, `outerwear`).
 */
export function categoryUsesFit(category) {
  return !["shoes", "accessories"].includes(String(category || "").toLowerCase());
}

/**
 * Returns the UI field label for material/fabric metadata tailored to a garment category.
 * @param {string} category - Garment category identifier.
 * @returns {string} Field label (`"Material"` or `"Fabric"`).
 */
export function getMaterialLabel(category) {
  return categoryUsesFit(category) ? "Fabric" : "Material";
}

/**
 * Returns the fallback material/fabric name for a garment category when none is provided.
 * @param {string} category - Garment category identifier.
 * @returns {string} Default material string (e.g., `"Leather"`, `"Cotton"`).
 */
export function getDefaultMaterial(category) {
  const cat = String(category || "").toLowerCase();
  if (cat === "shoes" || cat === "accessories") return "Leather";
  return "Cotton";
}

/**
 * Checks whether a wardrobe item predates the current schema version and needs migration.
 * @param {Object} item - Wardrobe item object.
 * @returns {boolean} `true` if the item's `schema_version` is below `CURRENT_SCHEMA_VERSION`.
 */
export function isItemOutdated(item) {
  return assessItemMetadataFreshness(item, {
    currentMetadataVersion: CURRENT_METADATA_VERSION,
    currentSchemaVersion: CURRENT_SCHEMA_VERSION,
  }).isStale;
}

/**
 * Upgrades a wardrobe item in place to the current schema, backfilling colors, weather tags, and defaults.
 * @param {Object} item - Raw or legacy wardrobe item object.
 * @param {boolean} [stampCurrent=false] - Whether to stamp `CURRENT_SCHEMA_VERSION` onto the upgraded item.
 * @returns {Object} Upgraded wardrobe item object.
 */
export function upgradeWardrobeItem(item, stampCurrent = false) {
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

/**
 * Upgrades all outdated wardrobe items in state to the latest schema and persists changes to storage.
 * @returns {Promise<void>}
 */
export async function syncOutdatedWardrobeItems() {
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

/**
 * Normalizes a saved outfit record to ensure required metadata fields like `created_at` and `occasion` exist.
 * @param {Object} outfit - Raw saved outfit object.
 * @returns {Object} Upgraded outfit object.
 */
export function upgradeOutfit(outfit) {
  return {
    ...outfit,
    item_ids: Array.isArray(outfit?.item_ids) ? outfit.item_ids : [],
    tips_applied: Array.isArray(outfit?.tips_applied) ? outfit.tips_applied : [],
    is_favorite: Boolean(outfit?.is_favorite),
    wear_count: Number.isFinite(Number(outfit?.wear_count)) ? Number(outfit.wear_count) : 0,
  };
}

/**
 * Sanitizes and clamps a personalized temperature comfort range (`°F`).
 * Returns `null` for both bounds when both inputs are unset or non-finite.
 * @param {number|string|null|undefined} minRaw - Lower comfort bound ("feels cold below", °F).
 * @param {number|string|null|undefined} maxRaw - Upper comfort bound ("feels warm above", °F).
 * @returns {{comfort_temp_min_f: number|null, comfort_temp_max_f: number|null}} Clamped comfort bounds with at least a 6°F gap.
 */
export function normalizeComfortRange(minRaw, maxRaw) {
  const isEmpty = (v) => v === null || v === undefined || v === "" || typeof v === "boolean";
  if (isEmpty(minRaw) && isEmpty(maxRaw)) {
    return { comfort_temp_min_f: null, comfort_temp_max_f: null };
  }
  const minNum = isEmpty(minRaw) ? NaN : Number(minRaw);
  const maxNum = isEmpty(maxRaw) ? NaN : Number(maxRaw);
  if (!Number.isFinite(minNum) && !Number.isFinite(maxNum)) {
    return { comfort_temp_min_f: null, comfort_temp_max_f: null };
  }
  let minF = Number.isFinite(minNum) ? Math.round(minNum) : DEFAULT_COMFORT_TEMP_MIN_F;
  let maxF = Number.isFinite(maxNum) ? Math.round(maxNum) : DEFAULT_COMFORT_TEMP_MAX_F;
  minF = Math.max(35, Math.min(80, minF));
  maxF = Math.max(50, Math.min(95, maxF));
  if (maxF < minF + 6) {
    maxF = Math.min(95, minF + 6);
    if (maxF < minF + 6) minF = Math.max(35, maxF - 6);
  }
  return { comfort_temp_min_f: minF, comfort_temp_max_f: maxF };
}

/**
 * Formats a Fahrenheit temperature using an explicit unit (`"F"` or `"C"`).
 * @param {number} tempF - Temperature in degrees Fahrenheit.
 * @param {string} unit - Target display unit (`"C"` or `"F"`).
 * @returns {string} Formatted temperature string (e.g., `58°F` or `14°C`).
 */
function formatComfortTemp(tempF, unit) {
  if (unit === "C") {
    return `${Math.round(((tempF - 32) * 5) / 9)}°C`;
  }
  return `${Math.round(tempF)}°F`;
}

/**
 * Synchronizes the dual-thumb Temperature Comfort Range bar, colored track zones,
 * live `°F`/`°C` readouts, thumb stacking order, and active quick preset pill.
 * @param {"min"|"max"|null} [activeHandle=null] - Handle currently being dragged, used to preserve minimum gap and z-order.
 * @returns {{min: number, max: number}|null} Normalized comfort bounds, or `null` if slider elements are absent.
 */
export function syncComfortRangeUI(activeHandle = null) {
  const minEl = $("#set-comfort-temp-min");
  const maxEl = $("#set-comfort-temp-max");
  if (!minEl || !maxEl) return null;

  let minF = Math.round(Number(minEl.value));
  let maxF = Math.round(Number(maxEl.value));
  if (!Number.isFinite(minF)) minF = DEFAULT_COMFORT_TEMP_MIN_F;
  if (!Number.isFinite(maxF)) maxF = DEFAULT_COMFORT_TEMP_MAX_F;

  if (activeHandle === "min") {
    minF = Math.max(35, Math.min(80, minF));
    if (minF > maxF - 6) minF = Math.max(35, maxF - 6);
  } else if (activeHandle === "max") {
    maxF = Math.max(50, Math.min(95, maxF));
    if (maxF < minF + 6) maxF = Math.min(95, minF + 6);
  } else {
    const norm = normalizeComfortRange(minF, maxF);
    minF = norm.comfort_temp_min_f ?? DEFAULT_COMFORT_TEMP_MIN_F;
    maxF = norm.comfort_temp_max_f ?? DEFAULT_COMFORT_TEMP_MAX_F;
  }

  minEl.value = String(minF);
  maxEl.value = String(maxF);
  minEl.style.zIndex = activeHandle === "min" || minF >= 72 ? "4" : "2";
  maxEl.style.zIndex = activeHandle === "max" ? "4" : "3";

  const span = 70; // 30°F..100°F track scale
  const minPct = Math.max(0, Math.min(100, ((minF - 30) / span) * 100));
  const maxPct = Math.max(0, Math.min(100, ((maxF - 30) / span) * 100));

  const coldZone = $("#comfort-zone-cold");
  const midZone = $("#comfort-zone-mid");
  const hotZone = $("#comfort-zone-hot");
  if (coldZone) coldZone.style.width = `${minPct}%`;
  if (midZone) {
    midZone.style.left = `${minPct}%`;
    midZone.style.width = `${Math.max(0, maxPct - minPct)}%`;
  }
  if (hotZone) {
    hotZone.style.left = `${maxPct}%`;
    hotZone.style.width = `${Math.max(0, 100 - maxPct)}%`;
  }

  const unit = $("#set-unit")?.value || state.settings?.preferred_unit || "F";
  const minStr = formatComfortTemp(minF, unit);
  const maxStr = formatComfortTemp(maxF, unit);
  minEl.setAttribute("aria-valuetext", `Feels cold below ${minStr}`);
  maxEl.setAttribute("aria-valuetext", `Feels warm above ${maxStr}`);

  const coldReadout = $("#comfort-readout-cold");
  const midReadout = $("#comfort-readout-mid");
  const hotReadout = $("#comfort-readout-hot");
  if (coldReadout) coldReadout.textContent = `Below ${minStr}`;
  if (midReadout) midReadout.textContent = `${minStr} – ${maxStr}`;
  if (hotReadout) hotReadout.textContent = `Above ${maxStr}`;

  document.querySelectorAll("#comfort-temp-presets .pill").forEach((pill) => {
    const pMin = Number(pill.dataset.min);
    const pMax = Number(pill.dataset.max);
    const matches = pMin === minF && pMax === maxF;
    pill.classList.toggle("active", matches);
    pill.setAttribute("aria-pressed", String(matches));
  });

  return { min: minF, max: maxF };
}

/**
 * Sanitizes and normalizes the user's "About Me" styling profile fields with safe defaults.
 * @param {Object|null} [raw=null] - Raw `about_me` settings object.
 * @returns {Object} Normalized `about_me` profile object.
 */
export function normalizeAboutMe(raw = null) {
  const r = raw && typeof raw === "object" ? raw : {};
  const pickEnum = (val, map) => {
    const clean = String(val || "").trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(map, clean) ? clean : "";
  };
  const comfort = normalizeComfortRange(r.comfort_temp_min_f, r.comfort_temp_max_f);
  return {
    skin_depth: pickEnum(r.skin_depth, ABOUT_ME_LABELS.skin_depth),
    skin_undertone: pickEnum(r.skin_undertone, ABOUT_ME_LABELS.skin_undertone),
    face_shape: pickEnum(r.face_shape, ABOUT_ME_LABELS.face_shape),
    height: String(r.height || "").trim().slice(0, 24),
    weight: String(r.weight || "").trim().slice(0, 24),
    body_build: pickEnum(r.body_build, ABOUT_ME_LABELS.body_build),
    silhouette_goal: pickEnum(r.silhouette_goal, ABOUT_ME_LABELS.silhouette_goal),
    style_notes: String(r.style_notes || "").trim().slice(0, 160),
    comfort_temp_min_f: comfort.comfort_temp_min_f,
    comfort_temp_max_f: comfort.comfort_temp_max_f,
    use_photo_for_stylist: r.use_photo_for_stylist !== false,
  };
}

/**
 * Checks whether the user has filled in at least one styling preference in their "About Me" profile.
 * @param {Object} am - Normalized or raw `about_me` profile object.
 * @returns {boolean} `true` if any styling attribute is populated.
 */
export function hasAboutMeDetails(am) {
  const a = am && typeof am === "object" ? am : DEFAULT_ABOUT_ME;
  return Boolean(
    a.skin_depth ||
      a.skin_undertone ||
      a.face_shape ||
      a.height ||
      a.weight ||
      a.body_build ||
      a.silhouette_goal ||
      a.style_notes ||
      (a.comfort_temp_min_f !== null && a.comfort_temp_min_f !== undefined) ||
      (a.comfort_temp_max_f !== null && a.comfort_temp_max_f !== undefined)
  );
}

/**
 * Returns the normalized "About Me" styling profile from current settings, or `null` if empty.
 * @returns {Object|null} Normalized `about_me` payload or `null`.
 */
export function getAboutMePayload() {
  const am = normalizeAboutMe(state.settings.about_me);
  return hasAboutMeDetails(am) ? am : null;
}

/**
 * Builds the optional `about_me` and `user_photo_data` request fields for AI styling endpoints.
 * @param {Object} [options={}] - Options (`includePhoto` to attach the user's reference photo when enabled).
 * @returns {Object} Spreadable AI request fields object.
 */
export function getAboutMeAiFields({ includePhoto = false } = {}) {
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

/**
 * Updates the visual skin-depth color swatch preview in the Settings "About Me" section.
 * @param {string} val - Selected skin depth key.
 * @returns {void}
 */
export function updateSkinDepthSwatch(val) {
  const swatch = $("#skin-depth-swatch");
  if (!swatch) return;
  const hex = SKIN_DEPTH_HEX[String(val || "").trim().toLowerCase()] || "";
  swatch.style.background = hex || "transparent";
  swatch.classList.toggle("is-empty", !hex);
}

/**
 * Populates the collapsible "About Me" profile drawer inside the Outfit Stylist toolbar
 * and keeps it collapsed by default until the user clicks `#stylist-about-me-toggle-btn`.
 * @returns {void}
 */
export function renderStylistAboutMeBar() {
  const toggleBtn = $("#stylist-about-me-toggle-btn");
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
      if (toggleBtn) {
        toggleBtn.classList.add("hidden");
        toggleBtn.setAttribute("aria-expanded", "false");
        toggleBtn.textContent = "About Me ▾";
      }
      bar.classList.add("hidden");
      tagsEl.innerHTML = "";
      return;
    }
    if (toggleBtn) {
      toggleBtn.classList.remove("hidden");
      toggleBtn.title = "Optional About Me profile (not set yet)";
      const expanded = !bar.classList.contains("hidden");
      toggleBtn.setAttribute("aria-expanded", String(expanded));
      toggleBtn.textContent = expanded ? "About Me ▴" : "About Me ▾";
    }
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
  if (am.comfort_temp_min_f !== null && am.comfort_temp_max_f !== null) {
    tags.push(
      `<span class="stat-pill">${esc(`Comfort: ${toDisplayTemp(am.comfort_temp_min_f)}–${toDisplayTemp(am.comfort_temp_max_f)}`)}</span>`
    );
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
  if (toggleBtn) {
    toggleBtn.classList.remove("hidden");
    toggleBtn.title = `Personalizing with ${tags.length} About Me detail${tags.length === 1 ? "" : "s"}`;
    const expanded = !bar.classList.contains("hidden");
    toggleBtn.setAttribute("aria-expanded", String(expanded));
    toggleBtn.textContent = expanded ? "About Me ▴" : "About Me ▾";
  }
}

/**
 * Migrates raw persisted settings to the current schema, merging defaults, appearance prefs, and sub-profiles.
 * @param {Object} [raw={}] - Persisted raw settings object.
 * @param {Object} [fallbacks={}] - Fallback values such as account email or name.
 * @returns {Object} Fully migrated settings object.
 */
export function migrateSettings(raw = {}, fallbacks = {}) {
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

/**
 * Returns the combined default and user-defined subcategories for a given garment category.
 * @param {string} cat - Garment category identifier (`tops`, `bottoms`, `outerwear`, `shoes`, `accessories`).
 * @returns {string[]} Deduplicated array of subcategory labels.
 */
export function getSubcategoriesForCategory(cat) {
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

/**
 * Builds a complete category-to-subcategories map combining server defaults and user custom subcategories.
 * @returns {Object<string, string[]>} Map of category keys to subcategory lists.
 */
export function getAllSubcategoriesMap() {
  const cats = ["tops", "bottoms", "outerwear", "dresses", "shoes", "accessories"];
  return Object.fromEntries(cats.map((c) => [c, getSubcategoriesForCategory(c)]));
}

/**
 * Adds a custom subcategory to the user's settings for a garment category and optionally persists it.
 * @param {string} cat - Target garment category identifier.
 * @param {string} rawName - User-entered subcategory name.
 * @param {Object} [options={}] - Persistence options (`skipPersist`).
 * @returns {Promise<string>} Canonical registered subcategory name, or empty string if invalid.
 */
export async function registerCustomSubcategory(cat, rawName, options = {}) {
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

/**
 * Populates a `<select>` element with subcategory options for a garment category and selects the active value.
 * @param {HTMLSelectElement|null} selectEl - Target `<select>` DOM element.
 * @param {string} cat - Garment category identifier.
 * @param {string} [selectedSubcat=""] - Subcategory value to pre-select.
 * @returns {void}
 */
export function populateSubcategorySelect(selectEl, cat, selectedSubcat = "") {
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

/**
 * Opens a positioned native color picker popover anchored near a button and invokes a callback on selection.
 * @param {HTMLElement|null} anchorEl - Anchor element used to position the hidden color input.
 * @param {function({name: string, hex: string}): void} onPicked - Callback invoked with the chosen fashion color.
 * @returns {void}
 */
export function pickNewColor(anchorEl, onPicked) {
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
