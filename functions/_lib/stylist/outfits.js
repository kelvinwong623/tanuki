/**
 * Outfit scoring, stylist recommendations, About Me profile formatting,
 * AI Explore lookbook generation, person photo validation, and Virtual Try-On.
 */

import { evaluatePaletteHarmony, extractItemColors } from "../color_utils.js";
import {
  ABOUT_ME_BODY_BUILD_LABELS,
  ABOUT_ME_FACE_SHAPE_LABELS,
  ABOUT_ME_SILHOUETTE_LABELS,
  ABOUT_ME_SKIN_DEPTH_LABELS,
  ABOUT_ME_UNDERTONE_LABELS,
  CATEGORIES,
  CLAUDE_NO_IMAGE_ERROR,
  TREND_PROFILES,
} from "./constants.js";
import {
  callAiImageWithError,
  callAiWithError,
  callGemini,
  callGeminiImage,
  normalizeImageMime,
  parseDataUrl,
  resolveImageProvider,
  resolveTextProvider,
} from "./providers.js";

export const DEFAULT_COMFORT_TEMP_MIN_F = 58;
export const DEFAULT_COMFORT_TEMP_MAX_F = 76;

/**
 * Clamp personalized About Me temperature comfort bounds (°F) with a minimum 6°F span.
 * Returns `{ comfort_temp_min_f: null, comfort_temp_max_f: null }` when both bounds are unset or invalid.
 * @param {any} minRaw - Lower comfort bound ("feels cold below", °F).
 * @param {any} maxRaw - Upper comfort bound ("feels warm above", °F).
 * @returns {{comfort_temp_min_f: number|null, comfort_temp_max_f: number|null}} Clamped comfort bounds.
 */
function normalizeComfortRange(minRaw, maxRaw) {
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
 * Normalize a raw About Me user styling profile into validated enum and length-capped fields.
 * @param {Record<string, any>|null|undefined} raw - Unvalidated About Me profile object.
 * @returns {Record<string, any>} Normalized About Me profile object.
 */
export function normalizeAboutMe(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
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
  }
  const normEnum = (val, allowed) => {
    const s = val == null ? "" : String(val).trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(allowed, s) ? s : "";
  };
  const normStr = (val, maxLen) => (val == null ? "" : String(val).trim().slice(0, maxLen));
  const usePhoto =
    raw.use_photo_for_stylist === undefined || raw.use_photo_for_stylist === null
      ? true
      : Boolean(raw.use_photo_for_stylist);
  const comfort = normalizeComfortRange(raw.comfort_temp_min_f, raw.comfort_temp_max_f);
  return {
    skin_depth: normEnum(raw.skin_depth, ABOUT_ME_SKIN_DEPTH_LABELS),
    skin_undertone: normEnum(raw.skin_undertone, ABOUT_ME_UNDERTONE_LABELS),
    face_shape: normEnum(raw.face_shape, ABOUT_ME_FACE_SHAPE_LABELS),
    height: normStr(raw.height, 24),
    weight: normStr(raw.weight, 24),
    body_build: normEnum(raw.body_build, ABOUT_ME_BODY_BUILD_LABELS),
    silhouette_goal: normEnum(raw.silhouette_goal, ABOUT_ME_SILHOUETTE_LABELS),
    style_notes: normStr(raw.style_notes, 160),
    comfort_temp_min_f: comfort.comfort_temp_min_f,
    comfort_temp_max_f: comfort.comfort_temp_max_f,
    use_photo_for_stylist: usePhoto,
  };
}

/**
 * Derive personalized temperature cutoffs from About Me comfort bounds (defaulting to `58–76°F`).
 * @param {Record<string, any>|null|undefined} aboutMe - Optional raw or normalized About Me profile.
 * @returns {Record<string, number>} Derived threshold map in degrees Fahrenheit.
 */
function resolveComfortThresholds(aboutMe = null) {
  const norm = normalizeAboutMe(aboutMe);
  const cmin = norm.comfort_temp_min_f !== null ? norm.comfort_temp_min_f : DEFAULT_COMFORT_TEMP_MIN_F;
  const cmax = norm.comfort_temp_max_f !== null ? norm.comfort_temp_max_f : DEFAULT_COMFORT_TEMP_MAX_F;
  return {
    comfort_min_f: cmin,
    comfort_max_f: cmax,
    cold_layer_cut: cmin,
    deep_cold_cut: cmin - 8,
    warm_fabric_cut: cmin - 3,
    shorts_cut: cmin + 4,
    disqualify_shorts_cut: cmin + 2,
    allow_two_tops_cut: cmin + 8,
    allow_two_tops_ceil: cmax - 2,
    hot_two_tops_pen: cmax,
    hot_cut: cmax,
  };
}

/**
 * Convert a raw About Me object into human-readable `"Label: Value"` summary fragments.
 * @param {Record<string, any>|null|undefined} raw - Raw About Me profile object.
 * @returns {string[]} Non-empty profile descriptor fragments.
 */
export function aboutMeProfileParts(raw) {
  const norm = normalizeAboutMe(raw);
  const parts = [];
  if (norm.skin_depth) parts.push(`Skin depth: ${ABOUT_ME_SKIN_DEPTH_LABELS[norm.skin_depth]}`);
  if (norm.skin_undertone) parts.push(`Undertone: ${ABOUT_ME_UNDERTONE_LABELS[norm.skin_undertone]}`);
  if (norm.face_shape) parts.push(`Face shape: ${ABOUT_ME_FACE_SHAPE_LABELS[norm.face_shape]}`);
  if (norm.body_build) parts.push(`Build: ${ABOUT_ME_BODY_BUILD_LABELS[norm.body_build]}`);
  if (norm.height) parts.push(`Height: ${norm.height}`);
  if (norm.weight) parts.push(`Weight: ${norm.weight}`);
  if (norm.silhouette_goal) parts.push(`Silhouette goal: ${ABOUT_ME_SILHOUETTE_LABELS[norm.silhouette_goal]}`);
  if (norm.comfort_temp_min_f !== null && norm.comfort_temp_max_f !== null) {
    parts.push(
      `Temperature comfort zone: ${norm.comfort_temp_min_f}–${norm.comfort_temp_max_f}°F (add warm layers below ${norm.comfort_temp_min_f}°F; drop extra layers above ${norm.comfort_temp_max_f}°F)`
    );
  }
  if (norm.style_notes) parts.push(`Style notes: ${norm.style_notes}`);
  return parts;
}

/**
 * Format an About Me profile into a constructive prompt guidance paragraph for AI calls.
 * @param {Record<string, any>|null|undefined} raw - Raw About Me profile object.
 * @returns {string} Prompt block string, or empty string if no profile attributes are set.
 */
export function formatAboutMePromptBlock(raw) {
  const parts = aboutMeProfileParts(raw);
  if (!parts.length) return "";
  return (
    `User Styling Profile (About Me): ${parts.join("; ")}. ` +
    "Tailor recommendations constructively for flattering color harmony near the face, " +
    "necklines/collars, and proportion/drape (never comment negatively on appearance)."
  );
}

/**
 * Parse a numeric input safely into an integer, falling back to `defaultVal` when invalid.
 * @param {unknown} val - Value expected to represent a number.
 * @param {number} defaultVal - Fallback integer returned when parsing fails.
 * @returns {number} Rounded integer value or `defaultVal`.
 */
function safeInt(val, defaultVal) {
  if (val === null || val === undefined || val === "" || typeof val === "boolean") return defaultVal;
  const num = Number(val);
  return Number.isFinite(num) ? Math.round(num) : defaultVal;
}

/**
 * Check whether a wardrobe garment is shorts or a skort in the bottoms category.
 * @param {Record<string, any>} item - Wardrobe item object.
 * @returns {boolean} `true` when the piece represents shorts/bermudas/boardshorts/jorts/skort.
 */
function isShortsBottom(item) {
  if (item?.category !== "bottoms") return false;
  const text = `${item.name || ""} ${item.subcategory || ""}`.toLowerCase();
  return /\b(shorts?|bermuda|boardshorts?|sweatshorts?|jorts|skort)\b/.test(text);
}

/**
 * Check whether a wardrobe garment is an open-toe sandal, slide, flip-flop, or espadrille.
 * @param {Record<string, any>} item - Wardrobe item object.
 * @returns {boolean} `true` when the piece represents open-toe footwear.
 */
function isOpenSandal(item) {
  if (item?.category !== "shoes") return false;
  const text = `${item.name || ""} ${item.subcategory || ""}`.toLowerCase();
  return /\b(sandals?|slides?|flip[\s-]?flops?|espadrilles?)\b/.test(text);
}

/**
 * Check whether a wardrobe garment is a sleeveless top such as a tank or camisole.
 * @param {Record<string, any>} item - Wardrobe item object.
 * @returns {boolean} `true` when the piece represents a sleeveless top.
 */
function isSleevelessTop(item) {
  if (item?.category !== "tops") return false;
  const text = `${item.name || ""} ${item.subcategory || ""}`.toLowerCase();
  return /\b(tank|camisole|sleeveless|halter|tube\s+top)\b/.test(text);
}

/**
 * Check whether a wardrobe garment is a hoodie or hooded piece.
 * @param {Record<string, any>|null|undefined} item - Wardrobe garment object.
 * @returns {boolean} `true` when the item name or subcategory indicates a hoodie or hood.
 */
function isHoodedGarment(item) {
  const text = `${item?.name || ""} ${item?.subcategory || ""}`.toLowerCase();
  return /\b(hoodies?|hooded)\b/.test(text);
}

/**
 * Check whether an outerwear piece has a high/stand collar or fitted full-zip neckline likely to clash with a hood.
 * Roomy coats (overcoats, trench coats, parkas, puffers, and oversized fits) are compatible over hoodies.
 * @param {Record<string, any>|null|undefined} item - Wardrobe garment object.
 * @returns {boolean} `true` when the outerwear piece is likely to clash with a hooded garment.
 */
function isHighNeckOrZipCollarOuter(item) {
  if (item?.category !== "outerwear") return false;
  const tagsStr = Array.isArray(item.style_tags) ? item.style_tags.map(String).join(" ") : "";
  const fitLow = String(item.fit || "").trim().toLowerCase();
  const text = `${item.name || ""} ${item.subcategory || ""} ${tagsStr} ${fitLow}`.toLowerCase();
  const isRoomyCoat =
    /\b(overcoat|trench|parka|puffer)\b/.test(text) || fitLow === "oversized" || text.includes("oversized");
  if (
    /\b(high[\s-]?neck|funnel[\s-]?neck|mock[\s-]?neck|stand[\s-]?collar|turtleneck|track\s+jacket|quarter[\s-]?zip|half[\s-]?zip)\b/.test(
      text
    )
  ) {
    return !/\b(overcoat|trench)\b/.test(text);
  }
  if (/\b(full[\s-]?zip|zip[\s-]?up)\b/.test(text)) {
    return !isRoomyCoat;
  }
  return false;
}

const INSULATED_OUTER_RE =
  /\b(puffer|parka|down|overcoat|peacoat|duffle|shearling|sherpa|quilted|padded|insulated|thermal|fleece[\s-]?lined|wool|cashmere|heavy(?:weight)?|winter\s+coat|lined\s+coat|lined\s+jacket|fleece)\b/;

const LIGHT_SHELL_OUTER_RE =
  /\b(utility|chore|denim|windbreaker|bomber|track|shell|rain|anorak|shacket|overshirt|lightweight|unlined|coach|harrington|field)\b/;

const WARM_MIDLAYER_TOP_RE =
  /\b(sweater|knit|hoodie|sweatshirt|fleece|flannel|thermal|wool|cashmere|merino|cardigan|pullover)\b/;

/**
 * Check whether an outerwear piece provides real thermal insulation for cold weather.
 * @param {Record<string, any>|null|undefined} item - Wardrobe garment object.
 * @returns {boolean} `true` for insulated or heavy coats (or `temp_min_f <= 35`).
 */
function isInsulatedOrHeavyOuter(item) {
  if (item?.category !== "outerwear") return false;
  const wtags = new Set((item.weather_tags || []).map((t) => String(t).toLowerCase()));
  if (wtags.has("insulated")) return true;
  if (safeInt(item.temp_min_f ?? 45, 45) <= 35) return true;
  const tagsStr = Array.isArray(item.style_tags) ? item.style_tags.map(String).join(" ") : "";
  const rawText = `${item.name || ""} ${item.subcategory || ""} ${item.fabric || ""} ${tagsStr}`.toLowerCase();
  const cleaned = rawText.replace(/\b(unlined|non[\s-]?insulated|not\s+insulated)\b/g, " ");
  return INSULATED_OUTER_RE.test(cleaned);
}

/**
 * Check whether an outerwear piece is a thin unlined shell, utility, or windbreaker jacket.
 * @param {Record<string, any>|null|undefined} item - Wardrobe garment object.
 * @returns {boolean} `true` when outerwear matches light shell terms and is not insulated/heavy.
 */
function isLightShellOuter(item) {
  if (item?.category !== "outerwear") return false;
  if (isInsulatedOrHeavyOuter(item)) return false;
  const tagsStr = Array.isArray(item.style_tags) ? item.style_tags.map(String).join(" ") : "";
  const text = `${item.name || ""} ${item.subcategory || ""} ${item.fabric || ""} ${tagsStr}`.toLowerCase();
  return LIGHT_SHELL_OUTER_RE.test(text);
}

/**
 * Check whether any top in `tops` provides genuine midlayer warmth.
 * @param {Array<Record<string, any>>} tops - Top garments in a candidate outfit.
 * @returns {boolean} `true` when at least one top is a sweater, knit, hoodie, fleece, flannel, or thermal.
 */
function hasWarmMidlayerTop(tops) {
  return (Array.isArray(tops) ? tops : []).some((t) => {
    const txt = `${t?.name || ""} ${t?.subcategory || ""} ${t?.fabric || ""}`.toLowerCase();
    return isHoodedGarment(t) || WARM_MIDLAYER_TOP_RE.test(txt);
  });
}

/**
 * Check whether an outfit has a valid two-top pairing containing a hoodie or warm midlayer.
 * @param {Array<Record<string, any>>} items - Candidate outfit garments.
 * @returns {boolean} `true` when two valid layered tops include a hoodie, sweatshirt, fleece, sweater, wool, cashmere, or knit piece.
 */
function hasWarmLayeredTops(items) {
  const tops = (Array.isArray(items) ? items : []).filter((i) => i?.category === "tops");
  if (tops.length < 2 || !isValidTopLayerPair(tops[0], tops[1])) return false;
  const warmKws = ["hoodie", "sweatshirt", "fleece", "sweater", "wool", "cashmere", "knit"];
  return tops.some((t) => {
    if (isHoodedGarment(t)) return true;
    const txt = `${t.name || ""} ${t.subcategory || ""} ${t.fabric || ""}`.toLowerCase();
    return warmKws.some((k) => txt.includes(k));
  });
}

const MIDLAYER_KEYWORDS = [
  "jacket",
  "coat",
  "overcoat",
  "trench",
  "parka",
  "puffer",
  "bomber",
  "blazer",
  "anorak",
  "windbreaker",
  "shell",
  "shacket",
  "overshirt",
  "chore",
  "zip-up",
  "zip up",
  "full-zip",
  "quarter-zip",
  "half-zip",
  "sweater",
  "cardigan",
  "hoodie",
  "sweatshirt",
  "pullover",
  "fleece",
  "jumper",
  "knit top",
  "cashmere knit",
  "merino knit",
  "cable knit",
  "gilet",
  "cape",
  "poncho",
];

const BOTH_LAYER_KEYWORDS = [
  "flannel",
  "button-up",
  "button down",
  "oxford",
  "turtleneck",
  "mock neck",
];

const BASE_LAYER_KEYWORDS = [
  "t-shirt",
  "tshirt",
  "tank",
  "camisole",
  "polo",
  "henley",
  "long-sleeve",
  "long sleeve",
  "thermal",
  "undershirt",
  "base layer",
  "blouse",
  "bodysuit",
  "crop top",
];

/**
 * Infer or return the explicit layering role (`"base"`, `"midlayer"`, `"both"`, or `"solo"`) for a top.
 * Non-`"tops"` items always return `""`. Checks explicit `layer_role` first,
 * then legacy boolean `is_base_layer` (`true` -> `"base"`, `false` -> `"midlayer"`),
 * then keyword inference; unrecognized tops safely fall back to `"solo"`.
 * @param {Record<string, any>|null|undefined} item - Wardrobe garment item.
 * @returns {string} Layer role string (`"base"`, `"midlayer"`, `"both"`, `"solo"`, or `""` for non-tops).
 */
export function inferTopLayerRole(item) {
  if (!item || item.category !== "tops") return "";
  const explicit = String(item?.layer_role || "").trim().toLowerCase();
  if (explicit === "base" || explicit === "midlayer" || explicit === "both" || explicit === "solo") {
    return explicit;
  }
  if (typeof item.is_base_layer === "boolean") {
    return item.is_base_layer ? "base" : "midlayer";
  }
  const text = `${item.subcategory || ""} ${item.name || ""} ${item.fabric || ""}`.toLowerCase();
  if (MIDLAYER_KEYWORDS.some((k) => text.includes(k)) || /\bvests?\b/.test(text)) {
    return "midlayer";
  }
  if (
    BOTH_LAYER_KEYWORDS.some((k) => text.includes(k)) ||
    (/\bshirt\b/.test(text) && !/\b(?:t[\s-]?shirts?|tees?|sweatshirts?|overshirts?)\b/.test(text))
  ) {
    return "both";
  }
  if (BASE_LAYER_KEYWORDS.some((k) => text.includes(k)) || /\btees?\b/.test(text)) {
    return "base";
  }
  return "solo";
}

/**
 * Check whether a wardrobe garment is a top capable of serving as a base/standalone layer.
 * @param {Record<string, any>|null|undefined} item - Wardrobe garment item.
 * @returns {boolean} `true` when `item` is a top with role `"base"`, `"both"`, or `"solo"`.
 */
export function isBaseCapableTop(item) {
  return item?.category === "tops" && ["base", "both", "solo"].includes(inferTopLayerRole(item));
}

/**
 * Pick the highest-scoring compatible base top to layer underneath a midlayer top.
 * @param {Record<string, any>} midTop - Outer midlayer top garment.
 * @param {Record<string, any>|null|undefined} bottomItem - Companion bottom garment, if present.
 * @param {Array<Record<string, any>>} rankedTops - Weather/occasion-ranked tops pool.
 * @returns {Record<string, any>|null} Best compatible base top garment, or `null` if none exists.
 */
function pickBestBaseTopForMidlayer(midTop, bottomItem, rankedTops) {
  if (!midTop || !Array.isArray(rankedTops)) return null;
  let best = null;
  let bestScore = -Infinity;
  for (let idx = 0; idx < rankedTops.length; idx += 1) {
    const cand = rankedTops[idx];
    if (!isValidTopLayerPair(cand, midTop)) continue;
    const score =
      evaluatePaletteHarmony(bottomItem ? [cand, midTop, bottomItem] : [cand, midTop]).score -
      idx * 0.25;
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

/**
 * Check whether two top garments form a valid base + midlayer layering pair.
 * @param {Record<string, any>|null|undefined} baseTop - Candidate inner base top garment.
 * @param {Record<string, any>|null|undefined} midTop - Candidate outer midlayer top garment.
 * @returns {boolean} `true` when the pair has distinct IDs, neither is `"solo"`, and roles layer cleanly.
 */
function isValidTopLayerPair(baseTop, midTop) {
  if (!baseTop || !midTop || baseTop.id === midTop.id) return false;
  const baseRole = inferTopLayerRole(baseTop);
  const midRole = inferTopLayerRole(midTop);
  if (!baseRole || !midRole || baseRole === "solo" || midRole === "solo") return false;
  return (
    (baseRole === "base" && (midRole === "midlayer" || midRole === "both")) ||
    (baseRole === "both" && midRole === "midlayer")
  );
}

/**
 * Parse an optional wind speed in mph into a clamped integer `0..100`.
 * @param {unknown} val - Raw wind speed value from weather API or manual override.
 * @returns {number|null} Rounded wind speed integer in `[0, 100]`, or `null` when unset or invalid.
 */
function normalizeWindMph(val) {
  if (val === null || val === undefined || val === "" || typeof val === "boolean") return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

/**
 * Determine whether weather conditions indicate meaningful wind (breezy or stronger).
 * @param {string} condition - Lowercase weather condition label.
 * @param {number|null} [windMph=null] - Optional normalized wind speed in mph.
 * @returns {boolean} `true` when condition text mentions `"wind"` or `windMph >= 12`.
 */
function isWindyWeather(condition, windMph = null) {
  const cond = String(condition || "mild").toLowerCase();
  return cond.includes("wind") || (windMph !== null && windMph >= 12);
}

/**
 * Estimate feels-like temperature factoring in live wind chill and evening/night cooling.
 * @param {number} tempF - Ambient temperature in degrees Fahrenheit.
 * @param {string} condition - Weather condition keyword.
 * @param {string} [timeOfDay="all_day"] - Time-of-day selector.
 * @param {number|null} [windMph=null] - Optional live or manual wind speed in mph.
 * @returns {number} Adjusted effective temperature in degrees Fahrenheit.
 */
export function effectiveTempF(tempF, condition, timeOfDay = "all_day", windMph = null) {
  let eff = safeInt(tempF, 68);
  const cond = String(condition || "mild").toLowerCase();
  const tod = String(timeOfDay || "all_day").toLowerCase();
  const normWind = normalizeWindMph(windMph);
  if (normWind !== null && eff <= 68) {
    if (normWind >= 28) eff -= 10;
    else if (normWind >= 20) eff -= 7;
    else if (normWind >= 12) eff -= 4;
    else if (cond.includes("wind") && eff <= 65) eff -= 5;
  } else if (cond.includes("wind") && eff <= 65) {
    eff -= 5;
  }
  if ((tod === "night" || tod === "evening") && eff <= 65) eff -= 3;
  return eff;
}

const EXPERIENCE_BUCKET_LABELS = {
  formal: "Formal / Special Event",
  work: "Work / Office",
  evening_party: "Date / Evening / Party",
  active_travel: "Active / Travel",
  outdoor: "Outdoor / Commute",
  casual_day: "Casual Daytime",
};

/**
 * Classify an occasion string (with optional formality fallback) into an experience bucket.
 * Mirrors Python `_experience_bucket` 1:1.
 * @param {string} occasion - Free-text occasion label.
 * @param {number|null} [targetFormality=null] - Optional formality score (1.0-5.0).
 * @returns {string} Canonical experience bucket key.
 */
function experienceBucket(occasion, targetFormality = null) {
  const low = String(occasion || "").toLowerCase().trim();
  const rules = [
    [["wedding", "gala", "cocktail", "black tie", "formal", "ceremony", "tuxedo", "prom"], "formal"],
    [["interview", "presentation", "client", "boardroom", "conference", "work", "office", "business"], "work"],
    [
      [
        "date",
        "dinner",
        "gallery",
        "museum",
        "theater",
        "bar",
        "night out",
        "anniversary",
        "christmas",
        "xmas",
        "holiday",
        "thanksgiving",
        "new year",
        "hanukkah",
        "festive",
        "party",
        "celebration",
        "reception",
        "gathering",
        "family",
        "birthday",
        "banquet",
      ],
      "evening_party",
    ],
    [["gym", "workout", "run", "hike", "errand", "flight", "travel", "airport", "sport", "athleisure"], "active_travel"],
    [["rain", "commute", "outdoor", "festival", "concert", "camping"], "outdoor"],
    [["brunch", "coffee", "lunch", "shopping", "casual", "hangout", "weekend", "walk"], "casual_day"],
  ];
  if (low) {
    for (const [kws, bucket] of rules) {
      if (kws.some((k) => new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(low))) return bucket;
    }
  }
  if (targetFormality !== null && targetFormality !== undefined && Number.isFinite(Number(targetFormality))) {
    const tf = Number(targetFormality);
    if (tf >= 4.1) return "formal";
    if (tf >= 3.3) return "work";
    if (tf <= 1.5) return "active_travel";
  }
  return "casual_day";
}

/**
 * Validate and normalize a compact reference outfit DNA payload (zero images).
 * Mirrors Python `_normalize_reference_outfit` 1:1.
 * @param {any} raw - Arbitrary client reference outfit object.
 * @returns {Record<string, any>|null} Normalized reference outfit object, or `null` when empty.
 */
export function normalizeReferenceOutfit(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const cleanStrList = (val, maxItems, maxLen = 40) => {
    if (!Array.isArray(val)) return [];
    const out = [];
    const seen = new Set();
    for (const entry of val) {
      const s = String(entry ?? "").trim().slice(0, maxLen);
      const low = s.toLowerCase();
      if (!s || seen.has(low)) continue;
      seen.add(low);
      out.push(s);
      if (out.length >= maxItems) break;
    }
    return out;
  };
  const title = String(raw.title || "").trim().slice(0, 80);
  const occasion = String(raw.occasion || "").trim().slice(0, 80);
  const harmonyType = String(raw.harmony_type || "").trim().slice(0, 60);
  const stylistNote = String(raw.stylist_note || "").trim().slice(0, 220);
  const colors = cleanStrList(raw.colors, 6, 32);
  const fabrics = cleanStrList(raw.fabrics, 6, 32);
  const fits = cleanStrList(raw.fits, 4, 24);
  const styleTags = cleanStrList(raw.style_tags, 8, 28);
  const itemSummaries = cleanStrList(raw.item_summaries, 6, 64);
  const itemIds = cleanStrList(raw.item_ids, 8, 64);
  const coreSignature = String(raw.core_signature || "").trim().slice(0, 180);

  if (!(title || itemSummaries.length || colors.length || styleTags.length)) return null;

  const [inferredForm] = inferOccasionTarget(occasion);
  const rawForm = raw.avg_formality;
  let avgForm = Number(inferredForm);
  if (rawForm !== null && rawForm !== undefined && rawForm !== "" && typeof rawForm !== "boolean") {
    const fnum = Number(rawForm);
    if (Number.isFinite(fnum)) avgForm = Math.max(1, Math.min(5, fnum));
  }
  const rawBucket = String(raw.experience_bucket || "").trim().toLowerCase();
  const bucket = Object.prototype.hasOwnProperty.call(EXPERIENCE_BUCKET_LABELS, rawBucket)
    ? rawBucket
    : experienceBucket(occasion, avgForm);

  return {
    title: title || "Liked Look",
    occasion,
    experience_bucket: bucket,
    avg_formality: Math.round(avgForm * 100) / 100,
    harmony_type: harmonyType,
    colors,
    fabrics,
    fits,
    style_tags: styleTags,
    item_summaries: itemSummaries,
    item_ids: itemIds,
    core_signature: coreSignature,
    is_layered_tops: Boolean(raw.is_layered_tops),
    has_outerwear: Boolean(raw.has_outerwear),
    stylist_note: stylistNote,
  };
}

/**
 * Check whether a normalized reference outfit is compatible with the target occasion and formality.
 * Mirrors Python `_is_reference_outfit_compatible` 1:1.
 * @param {Record<string, any>|null} refOutfit - Normalized reference outfit object.
 * @param {string} targetOccasion - Target occasion text.
 * @param {number} targetFormality - Effective target formality score (1.0-5.0).
 * @returns {{compatible: boolean, reason: string}} Compatibility result and skip reason when incompatible.
 */
export function isReferenceOutfitCompatible(refOutfit, targetOccasion, targetFormality) {
  if (!refOutfit) return { compatible: false, reason: "" };
  const refBucket = String(refOutfit.experience_bucket || "casual_day");
  const targetBucket = experienceBucket(targetOccasion, targetFormality);
  const refForm = Number(refOutfit.avg_formality ?? 2.3);
  const formGap = Math.abs(Number(targetFormality) - refForm);
  if (formGap > 1.25) {
    return {
      compatible: false,
      reason: `Skipped reference look '${refOutfit.title || "Liked Look"}': formality differs too much for this request.`,
    };
  }
  let compatible = false;
  if (refBucket === targetBucket) {
    compatible = true;
  } else if (refBucket === "formal" || targetBucket === "formal") {
    compatible = false;
  } else if (refBucket === "active_travel") {
    compatible = targetBucket === "outdoor";
  } else if (refBucket === "work") {
    compatible = targetBucket === "evening_party" && formGap <= 1.0;
  } else if (refBucket === "evening_party") {
    compatible = (targetBucket === "work" || targetBucket === "casual_day") && formGap <= 1.0;
  } else if (refBucket === "casual_day") {
    compatible = targetBucket === "outdoor" || (targetBucket === "evening_party" && formGap <= 1.0);
  } else if (refBucket === "outdoor") {
    compatible = targetBucket === "casual_day" || targetBucket === "active_travel";
  }
  if (!compatible) {
    const refLbl = EXPERIENCE_BUCKET_LABELS[refBucket] || refBucket;
    const tgtLbl = EXPERIENCE_BUCKET_LABELS[targetBucket] || targetBucket;
    return {
      compatible: false,
      reason: `Skipped reference look '${refOutfit.title || "Liked Look"}' (${refLbl}) — not a match for ${tgtLbl}.`,
    };
  }
  return { compatible: true, reason: "" };
}

/**
 * Format a compact ReferenceOutfitVibe prompt block for Turn 1 or Turn 2 AI styling.
 * @param {Record<string, any>|null} refOutfit - Compatible normalized reference outfit object.
 * @param {boolean} [forShortlist=false] - Whether wording targets Turn 1 shortlisting.
 * @returns {string} Prompt block ending with newline, or empty string when unset.
 */
function formatReferenceOutfitPromptBlock(refOutfit, forShortlist = false) {
  if (!refOutfit) return "";
  const bits = [`Title='${refOutfit.title}'`];
  if (refOutfit.harmony_type) bits.push(`Harmony='${refOutfit.harmony_type}'`);
  if (refOutfit.colors?.length) bits.push(`Colors=[${refOutfit.colors.join(", ")}]`);
  if (refOutfit.fabrics?.length) bits.push(`Fabrics=[${refOutfit.fabrics.join(", ")}]`);
  if (refOutfit.fits?.length) bits.push(`Fits=[${refOutfit.fits.join(", ")}]`);
  if (refOutfit.style_tags?.length) bits.push(`Tags=[${refOutfit.style_tags.join(", ")}]`);
  if (refOutfit.is_layered_tops) bits.push("Structure=layered base+midlayer");
  if (refOutfit.item_summaries?.length) bits.push(`Pieces=[${refOutfit.item_summaries.join("; ")}]`);
  if (refOutfit.stylist_note) bits.push(`OriginalNote='${refOutfit.stylist_note}'`);
  const actionCue = forShortlist
    ? "Prioritize pieces that recreate this mood, color temperature, fabric mix, and silhouette with fresh variations."
    : "Build FRESH, DIFFERENT outfits that echo this palette, texture mix, silhouette, and vibe — do NOT copy the exact reference combination, and always prioritize weather, wind chill, ComfortRange, and layering safety rules.";
  return `ReferenceOutfitVibe: ${bits.join("; ")}. ${actionCue}\n`;
}

/**
 * Compute a soft capped per-item affinity bonus (`<= 2.0`) toward a compatible reference outfit.
 * @param {Record<string, any>} item - Wardrobe garment object.
 * @param {Record<string, any>|null} refOutfit - Compatible normalized reference outfit object.
 * @returns {number} Affinity score bonus capped at `2.0`.
 */
function scoreReferenceOutfitItemAffinity(item, refOutfit) {
  if (!refOutfit) return 0;
  let bonus = 0;
  const refColors = (refOutfit.colors || []).map((c) => c.toLowerCase());
  const refFabrics = (refOutfit.fabrics || []).map((f) => f.toLowerCase());
  const refFits = new Set((refOutfit.fits || []).map((f) => f.toLowerCase()));
  const refTags = new Set((refOutfit.style_tags || []).map((t) => t.toLowerCase()));

  const cnames = extractItemColors(item).map((c) => c.name.toLowerCase()).join(" ");
  if (
    refColors.length &&
    refColors.some((rc) => cnames.includes(rc) || (cnames && cnames.split(/\s+/).some((tok) => tok.length >= 4 && rc.includes(tok))))
  ) {
    bonus += 0.7;
  }
  const fabric = String(item.fabric || "").toLowerCase();
  if (fabric && refFabrics.some((rf) => rf.includes(fabric) || fabric.includes(rf))) bonus += 0.5;
  const fit = String(item.fit || "").toLowerCase();
  if (fit && refFits.has(fit)) bonus += 0.4;
  const tags = (item.style_tags || []).map((t) => String(t).toLowerCase());
  if (refTags.size && tags.some((t) => refTags.has(t))) bonus += 0.4;
  return Math.min(2.0, Math.round(bonus * 100) / 100);
}

/**
 * Score soft aesthetic similarity (capped at `4.5` pts) toward a compatible reference outfit.
 * Mirrors Python `_score_reference_outfit_affinity` 1:1.
 * @param {Array<Record<string, any>>} items - Garments forming a candidate outfit.
 * @param {Record<string, any>|null} refOutfit - Compatible normalized reference outfit object.
 * @returns {[number, string[]]} Tuple of `[affinityBonus, tips]`.
 */
export function scoreReferenceOutfitAffinity(items, refOutfit) {
  if (!refOutfit || !items?.length) return [0, []];
  const refColors = (refOutfit.colors || []).map((c) => c.toLowerCase());
  const refFabrics = (refOutfit.fabrics || []).map((f) => f.toLowerCase());
  const refFits = new Set((refOutfit.fits || []).map((f) => f.toLowerCase()));
  const refTags = new Set((refOutfit.style_tags || []).map((t) => t.toLowerCase()));

  let colorPts = 0;
  if (refColors.length) {
    for (const it of items) {
      const cnames = extractItemColors(it).map((c) => c.name.toLowerCase()).join(" ");
      if (refColors.some((rc) => cnames.includes(rc))) colorPts += 0.8;
    }
    colorPts = Math.min(1.8, colorPts);
  }

  let fabricHits = 0;
  if (refFabrics.length) {
    const seenF = new Set();
    for (const it of items) {
      const fab = String(it.fabric || "").toLowerCase();
      if (fab && !seenF.has(fab) && refFabrics.some((rf) => rf.includes(fab) || fab.includes(rf))) {
        seenF.add(fab);
        fabricHits += 1;
      }
    }
  }
  const fabricPts = Math.min(1.2, fabricHits * 0.6);

  const fitHits = refFits.size ? items.filter((it) => refFits.has(String(it.fit || "").toLowerCase())).length : 0;
  const fitPts = Math.min(1.0, fitHits * 0.5);

  const itemTags = new Set(items.flatMap((it) => (it.style_tags || []).map((t) => String(t).toLowerCase())));
  let overlap = 0;
  if (refTags.size) {
    for (const t of itemTags) {
      if (refTags.has(t)) overlap += 1;
    }
  }
  const tagPts = Math.min(1.0, overlap * 0.4);

  const topsCount = items.filter((it) => it.category === "tops").length;
  const layerPts = refOutfit.is_layered_tops && topsCount >= 2 ? 0.5 : 0;

  const totalBonus = Math.round(Math.min(4.5, colorPts + fabricPts + fitPts + tagPts + layerPts) * 10) / 10;
  const tips = totalBonus >= 1.5 ? [`Vibe Match: Echoes '${refOutfit.title || "Liked Look"}' palette and silhouette.`] : [];
  return [totalBonus, tips];
}

/**
 * Check whether free-text occasion refers to a winter or cold-season holiday gathering.
 * @param {string} occasion - Free-text occasion description.
 * @returns {boolean} `true` when winter holiday keywords appear.
 */
function isWinterHolidayOccasion(occasion) {
  const low = String(occasion || "").toLowerCase();
  return ["christmas", "xmas", "holiday", "thanksgiving", "new year", "hanukkah", "festive"].some((k) =>
    low.includes(k)
  );
}

/**
 * Build a deterministic signature identifying an outfit's core garment IDs.
 * @param {Array<Record<string, any>>} items - Garments forming an outfit candidate.
 * @returns {string} Comma-separated sorted IDs of tops/bottoms/dresses (or all items as fallback).
 */
function outfitCoreSignature(items) {
  let core = items
    .filter((i) => i.category === "tops" || i.category === "bottoms" || i.category === "dresses")
    .map((i) => String(i.id || ""))
    .sort();
  if (!core.length) {
    core = items.map((i) => String(i.id || "")).sort();
  }
  return core.join(",");
}

const FORMAL_COLLARED_RE = /\b(?:dress\s+shirts?|button[\s-]?downs?|oxfords?|blazers?|suits?|ties?)\b/;

const REFINEMENT_DOWN_PHRASES = [
  "too formal",
  "less formal",
  "more casual",
  "casual",
  "relaxed",
  "chill",
  "dressed down",
  "not formal",
  "no collar",
  "no dress shirt",
];

const REFINEMENT_UP_PHRASES = [
  "more formal",
  "dressier",
  "sharper",
  "elevated",
  "dressed up",
  "business",
  "smarter",
];

const AVOID_COLLARED_PHRASES = [
  "no collar",
  "without collar",
  "no collared",
  "no button",
  "no dress shirt",
  "too formal",
  "less formal",
];

const REFINEMENT_COOL_PHRASES = [
  "lighter",
  "cooler",
  "breathable",
  "less heavy",
  "no layers",
];

const REFINEMENT_WARM_RE = /\b(?:warmer|cozy|layered|layering|layers?|cold|chilly)\b/;

const REFINEMENT_COLOR_WORDS = [
  "black",
  "dark",
  "monochrome",
  "white",
  "navy",
  "blue",
  "grey",
  "gray",
  "beige",
  "brown",
  "earth",
  "green",
  "olive",
  "red",
  "burgundy",
  "bright",
  "colorful",
];

const REFINEMENT_FIT_WORDS = [
  "oversized",
  "relaxed",
  "baggy",
  "slim",
  "tailored",
  "fitted",
  "boxy",
];

const AVOID_STOP_WORDS = new Set([
  "more",
  "less",
  "very",
  "really",
  "super",
  "too",
  "that",
  "this",
  "what",
  "when",
  "with",
  "into",
  "wear",
  "wearing",
  "like",
  "want",
  "need",
  "good",
  "bad",
  "formal",
  "casual",
  "heavy",
  "layers",
  "layer",
  "anything",
  "something",
]);

const AVOID_COLLARED_SKIP_TERMS = new Set([
  "collar",
  "collared",
  "button",
  "button-up",
  "button-down",
  "dress",
  "shirt",
  "shirts",
  "oxford",
  "oxfords",
  "blazer",
  "blazers",
]);

/**
 * Parse an optional formality slider value into `[1.0, 5.0]` when `>= 1`.
 * @param {unknown} val - Raw target formality input.
 * @returns {number|null} Clamped float in `[1.0, 5.0]`, or `null` when unset, invalid, boolean, or `< 1`.
 */
function normalizeTargetFormality(val) {
  if (val === null || val === undefined || val === "" || typeof val === "boolean") return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 1) return null;
  return Math.max(1, Math.min(5, num));
}

/**
 * Check whether a garment is a formal collared dress shirt, blazer, suit, or tie.
 * Excludes footwear so Oxford dress shoes are not mistaken for Oxford collared shirts.
 * @param {Record<string, any>} item - Wardrobe garment object.
 * @returns {boolean} `true` when the piece matches formal collared attire keywords.
 */
function isFormalCollaredPiece(item) {
  if (!item || item.category === "shoes") return false;
  const text = `${item.name || ""} ${item.subcategory || ""}`.toLowerCase();
  return FORMAL_COLLARED_RE.test(text);
}

/**
 * Parse free-text restyle feedback into deterministic scoring nudges and a human-readable summary.
 * @param {string} feedback - Optional user restyle feedback string (capped at 280 chars).
 * @returns {{raw: string, formality_delta: number, avoid_collared: boolean, avoid_terms: string[], warmth_bias: number, preferred_colors: string[], preferred_fits: string[], summary: string}} Parsed feedback directives.
 */
export function parseRefinementFeedback(feedback) {
  const raw = String(feedback || "").trim().slice(0, 280);
  if (!raw) {
    return {
      raw: "",
      formality_delta: 0,
      avoid_collared: false,
      avoid_terms: [],
      warmth_bias: 0,
      preferred_colors: [],
      preferred_fits: [],
      summary: "",
    };
  }
  const low = raw.toLowerCase();
  let formalityDelta = 0;
  if (REFINEMENT_DOWN_PHRASES.some((p) => low.includes(p))) formalityDelta = -1.0;
  else if (REFINEMENT_UP_PHRASES.some((p) => low.includes(p))) formalityDelta = 1.0;

  const avoidCollared = AVOID_COLLARED_PHRASES.some((p) => low.includes(p));

  const avoidTerms = [];
  const seenAvoid = new Set();
  const avoidRe = /\b(?:no|without|avoid|not)\s+(?:a\s+|an\s+|the\s+|any\s+|too\s+)?([a-z][a-z-]{2,20})\b/g;
  let match;
  while ((match = avoidRe.exec(low)) !== null) {
    const term = match[1];
    if (AVOID_STOP_WORDS.has(term)) continue;
    if (avoidCollared && AVOID_COLLARED_SKIP_TERMS.has(term)) continue;
    if (!seenAvoid.has(term)) {
      seenAvoid.add(term);
      avoidTerms.push(term);
      if (avoidTerms.length >= 8) break;
    }
  }

  let warmthBias = 0;
  if (REFINEMENT_COOL_PHRASES.some((p) => low.includes(p))) warmthBias = -1;
  else if (REFINEMENT_WARM_RE.test(low)) warmthBias = 1;

  const preferredColors = REFINEMENT_COLOR_WORDS.filter((c) => new RegExp(`\\b${c}\\b`).test(low));
  const preferredFits = REFINEMENT_FIT_WORDS.filter((f) => new RegExp(`\\b${f}\\b`).test(low));

  const parts = [];
  if (formalityDelta < 0) parts.push("more casual");
  else if (formalityDelta > 0) parts.push("more formal");
  if (avoidCollared) parts.push("no collared dress shirts");
  if (avoidTerms.length) parts.push(`avoid ${avoidTerms.join(", ")}`);
  if (warmthBias > 0) parts.push("warmer / layered");
  else if (warmthBias < 0) parts.push("lighter / cooler");
  if (preferredColors.length) parts.push(`colors: ${preferredColors.join(", ")}`);
  if (preferredFits.length) parts.push(`fit: ${preferredFits.join(", ")}`);

  return {
    raw,
    formality_delta: formalityDelta,
    avoid_collared: avoidCollared,
    avoid_terms: avoidTerms,
    warmth_bias: warmthBias,
    preferred_colors: preferredColors,
    preferred_fits: preferredFits,
    summary: parts.length ? parts.join("; ") : raw,
  };
}

/**
 * Check whether a garment matches any requested color family preference.
 * @param {Record<string, any>} item - Wardrobe garment object.
 * @param {string[]} prefColors - Preferred color words from parsed refinement feedback.
 * @returns {boolean} `true` when at least one preferred color matches.
 */
function itemMatchesColorPref(item, prefColors) {
  if (!prefColors?.length) return false;
  const cnames = extractItemColors(item).map((c) => c.name.toLowerCase()).join(" ");
  const hay = `${cnames} ${item.primary_color || ""}`.toLowerCase();
  const groups = {
    dark: ["black", "charcoal", "navy", "espresso", "chocolate", "burgundy", "oxblood", "forest", "slate", "midnight", "dark"],
    monochrome: ["black", "white", "grey", "gray", "charcoal", "ivory", "silver"],
    earth: ["olive", "khaki", "sand", "camel", "brown", "espresso", "rust", "terracotta", "tan", "beige", "taupe", "sage", "forest"],
    bright: ["red", "blue", "green", "yellow", "orange", "purple", "pink", "coral", "teal", "cobalt", "emerald", "burgundy", "wine", "rust"],
    colorful: ["red", "blue", "green", "yellow", "orange", "purple", "pink", "coral", "teal", "cobalt", "emerald", "burgundy", "wine", "rust"],
    grey: ["grey", "gray", "charcoal", "slate"],
    gray: ["grey", "gray", "charcoal", "slate"],
  };
  return prefColors.some((pref) => (groups[pref] || [pref]).some((t) => hay.includes(t)));
}

/**
 * Check whether a garment matches any requested fit preference.
 * @param {Record<string, any>} item - Wardrobe garment object.
 * @param {string[]} prefFits - Preferred fit words from parsed refinement feedback.
 * @returns {boolean} `true` when the garment's fit or descriptor text matches.
 */
function itemMatchesFitPref(item, prefFits) {
  if (!prefFits?.length) return false;
  const hay = `${item.fit || ""} ${item.name || ""} ${item.subcategory || ""}`.toLowerCase();
  const groups = {
    baggy: ["baggy", "oversized", "relaxed", "wide"],
    fitted: ["fitted", "slim", "tailored"],
  };
  return prefFits.some((pref) => (groups[pref] || [pref]).some((t) => hay.includes(t)));
}

/**
 * Check whether a garment aligns with a warmer (`+1`) or lighter (`-1`) bias.
 * @param {Record<string, any>} item - Wardrobe garment object.
 * @param {number} warmthBias - `1` for warmer/layered, `-1` for lighter/cooler, `0` for neutral.
 * @returns {boolean} `true` when the garment aligns with `warmthBias`.
 */
function itemMatchesWarmthBias(item, warmthBias) {
  if (!warmthBias) return false;
  const wtags = new Set((item.weather_tags || []).map((t) => String(t).toLowerCase()));
  const text = `${item.name || ""} ${item.subcategory || ""} ${item.fabric || ""}`.toLowerCase();
  if (warmthBias > 0) {
    return (
      item.category === "outerwear" ||
      inferTopLayerRole(item) === "midlayer" ||
      wtags.has("insulated") ||
      wtags.has("windproof") ||
      ["wool", "cashmere", "fleece", "knit", "sweater", "flannel", "corduroy", "hoodie", "jacket", "coat", "heavy", "thermal", "insulated"].some((k) =>
        text.includes(k)
      )
    );
  }
  return (
    wtags.has("breathable") ||
    ["linen", "cotton", "t-shirt", "tee", "tank", "shorts", "light", "sheer", "mesh", "short sleeve", "short-sleeve"].some((k) =>
      text.includes(k)
    )
  );
}

/**
 * Check whether a garment matches any avoided keyword from refinement feedback.
 * @param {Record<string, any>} item - Wardrobe garment object.
 * @param {string[]} avoidTerms - Avoided words extracted from user feedback.
 * @returns {boolean} `true` when any avoided term matches.
 */
function itemMatchesAvoidTerms(item, avoidTerms) {
  if (!avoidTerms?.length) return false;
  const cnames = extractItemColors(item).map((c) => c.name.toLowerCase()).join(" ");
  const tags = (item.style_tags || []).map((t) => String(t).toLowerCase()).join(" ");
  const hay = `${item.name || ""} ${item.subcategory || ""} ${item.fabric || ""} ${item.pattern || ""} ${cnames} ${tags}`.toLowerCase();
  return avoidTerms.some((term) => new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?\\b`).test(hay));
}

/**
 * Compute deterministic per-item score adjustment from parsed refinement feedback.
 * @param {Record<string, any>} item - Wardrobe garment object.
 * @param {Record<string, any>|null} refinement - Parsed feedback directives.
 * @returns {number} Score adjustment delta for category ranking.
 */
function scoreRefinementBias(item, refinement) {
  if (!refinement) return 0;
  let delta = 0;
  if (refinement.avoid_collared && isFormalCollaredPiece(item)) delta -= 5.5;
  if (itemMatchesAvoidTerms(item, refinement.avoid_terms)) delta -= 7.0;
  if (itemMatchesColorPref(item, refinement.preferred_colors)) delta += 3.5;
  if (itemMatchesFitPref(item, refinement.preferred_fits)) delta += 2.5;
  if (itemMatchesWarmthBias(item, Number(refinement.warmth_bias || 0))) delta += 3.5;
  return delta;
}

/**
 * Compute deterministic outfit-level score adjustment from parsed refinement feedback.
 * @param {Array<Record<string, any>>} items - Garments forming a candidate outfit.
 * @param {Record<string, any>|null} refinement - Parsed feedback directives.
 * @returns {number} Score adjustment delta for Stage 1/Stage 2 scoring.
 */
function scoreComboRefinementBias(items, refinement) {
  if (!refinement || !items?.length) return 0;
  let delta = 0;
  const avoidCollared = Boolean(refinement.avoid_collared);
  const avoidTerms = refinement.avoid_terms || [];
  const prefColors = refinement.preferred_colors || [];
  const prefFits = refinement.preferred_fits || [];
  const warmthBias = Number(refinement.warmth_bias || 0);

  for (const it of items) {
    if (avoidCollared && isFormalCollaredPiece(it)) delta -= 5.5;
    if (itemMatchesAvoidTerms(it, avoidTerms)) delta -= 7.0;
    if (itemMatchesColorPref(it, prefColors)) delta += 3.5;
    if (itemMatchesFitPref(it, prefFits)) delta += 2.5;
  }

  if (warmthBias > 0) {
    const hasOuter = items.some((i) => i.category === "outerwear");
    const topsCount = items.filter((i) => i.category === "tops").length;
    if (hasOuter || topsCount >= 2 || items.some((i) => itemMatchesWarmthBias(i, 1))) delta += 3.5;
  } else if (warmthBias < 0) {
    const hasOuter = items.some((i) => i.category === "outerwear");
    const topsCount = items.filter((i) => i.category === "tops").length;
    if (!hasOuter && topsCount <= 1 && items.some((i) => itemMatchesWarmthBias(i, -1))) delta += 3.5;
  }
  return delta;
}

/**
 * Infer target formality score, label, and preferred style tags for a free-text occasion.
 * @param {string} occasion - Occasion name or prompt.
 * @returns {[number, string, string[]]} Tuple of `[targetFormality, displayLabel, styleTags]`.
 */
function inferOccasionTarget(occasion) {
  const low = String(occasion || "").toLowerCase().trim();
  if (!low) return [2.3, "Everyday Versatile", ["casual", "everyday", "minimal"]];
  const mapping = [
    [["wedding", "gala", "cocktail", "black tie", "formal", "ceremony"], 4.6, "Formal / Special Event", ["formal", "elevated", "tailored"]],
    [["interview", "presentation", "client", "boardroom", "conference"], 3.6, "Work / Smart Tailored", ["tailored", "smart", "classic", "minimal"]],
    [["work", "office", "business"], 3.2, "Work / Office", ["tailored", "smart", "classic", "minimal"]],
    [["christmas", "xmas", "holiday", "thanksgiving", "new year", "hanukkah", "festive", "party", "celebration", "reception", "gathering", "family", "birthday", "banquet"], 3.2, "Holiday / Party Gathering", ["elevated", "classic", "smart", "cozy", "layered", "tailored"]],
    [["date", "dinner", "gallery", "museum", "theater", "bar", "night out", "anniversary"], 2.9, "Date / Evening Out", ["elevated", "chic", "date", "tailored"]],
    [["brunch", "coffee", "lunch", "shopping", "casual", "hangout", "weekend", "walk"], 2.0, "Casual Daytime", ["casual", "everyday", "90s", "relaxed"]],
    [["gym", "workout", "run", "hike", "errand", "flight", "travel", "airport"], 1.3, "Active / Travel Comfort", ["athleisure", "sporty", "comfort", "utility", "travel"]],
    [["rain", "commute", "outdoor", "festival", "concert"], 2.1, "Outdoor / All-Weather", ["utility", "layered", "street"]],
  ];
  for (const [kws, targetForm, label, tags] of mapping) {
    if (kws.some((k) => low.includes(k))) return [targetForm, label, tags];
  }
  return [2.5, occasion, ["elevated", "casual"]];
}

/**
 * Score how well an outfit combination matches temperature, wind/rain, and time of day (0-24 pts).
 * @param {Array<Record<string, any>>} items - Garments in the candidate outfit.
 * @param {number} tempF - Ambient temperature in degrees Fahrenheit.
 * @param {string} condition - Weather condition keyword (`mild`, `rainy`, `snowy`, `windy`, `hot`, `humid`).
 * @param {string} [timeOfDay="all_day"] - Time-of-day selector for evening/night cooling.
 * @param {Record<string, number>|null} [comfortThresholds=null] - Derived personalized temperature thresholds.
 * @returns {[number, string[]]} Tuple of `[weatherScore, stylingTips]`.
 */
function scoreWeatherFit(items, tempF, condition, timeOfDay = "all_day", comfortThresholds = null, windMph = null) {
  let score = 16;
  const tips = [];
  const cond = String(condition || "mild").toLowerCase();
  const normWind = normalizeWindMph(windMph);
  const effTemp = effectiveTempF(tempF, cond, timeOfDay, normWind);
  const isWindy = isWindyWeather(cond, normWind);
  const strongWind = (normWind !== null && normWind >= 18) || cond.includes("wind");
  const ct = comfortThresholds || resolveComfortThresholds(null);
  const coldCut = ct.cold_layer_cut;
  const deepColdCut = ct.deep_cold_cut;
  const warmFabricCut = ct.warm_fabric_cut;
  const shortsCut = ct.shorts_cut;
  const hotCut = ct.hot_cut;
  const hotTwoTopsPen = ct.hot_two_tops_pen;

  const outers = items.filter((i) => i.category === "outerwear");
  const tops = items.filter((i) => i.category === "tops");
  const hasOuter = outers.length > 0;
  const allWeatherTags = new Set(items.flatMap((i) => (i.weather_tags || []).map((t) => String(t).toLowerCase())));
  const allText = items.map((i) => `${i.name || ""} ${i.subcategory || ""} ${i.fabric || ""}`.toLowerCase()).join(" ");

  let inRange = 0;
  for (const it of items) {
    const tmin = safeInt(it.temp_min_f ?? 45, 45);
    const tmax = safeInt(it.temp_max_f ?? 82, 82);
    if (tmin - 5 <= effTemp && effTemp <= tmax + 5) inRange += 1;
    else if (effTemp < tmin - 14) score -= 8;
    else if (effTemp < tmin - 6) score -= 5;
    else if (effTemp > tmax + 12) score -= 4;

    const seasons = (it.seasons || []).map((s) => String(s).toLowerCase());
    if (effTemp <= warmFabricCut && seasons.length === 1 && seasons[0] === "summer") score -= 5;
  }
  if (items.length) score += (inRange / items.length) * 4;

  if (effTemp <= shortsCut) {
    if (items.some(isShortsBottom)) score -= effTemp <= warmFabricCut ? 18 : 14;
    if (items.some(isOpenSandal)) score -= 10;
    if (items.some(isSleevelessTop)) score -= hasOuter ? 3 : 8;
  }

  const isWetOrWindy = ["rain", "snow"].some((k) => cond.includes(k)) || isWindy;
  const standaloneHoodieFloor = Math.max(42, deepColdCut - 4);
  if (effTemp <= coldCut) {
    if (hasOuter) {
      score += 3.5;
      tips.push(`Thermal Layering: Outerwear included for ${tempF}°F temperatures.`);
    } else if (hasWarmLayeredTops(items) && effTemp >= standaloneHoodieFloor && !isWetOrWindy) {
      score += 1.5;
      tips.push(
        "Hoodie / Midlayer Warmth: Layered base and warm top handle cool dry weather without forcing an extra jacket."
      );
    } else score -= 5;
    if (
      effTemp <= warmFabricCut &&
      ["wool", "cashmere", "fleece", "knit", "sweater", "flannel", "corduroy", "insulated"].some(
        (k) => allText.includes(k) || allWeatherTags.has(k)
      )
    ) {
      score += 2.5;
    }
    if (effTemp <= deepColdCut) {
      const hasInsulated = outers.some(isInsulatedOrHeavyOuter);
      const hasWarmMid = hasWarmMidlayerTop(tops);
      const hasOnlyLightShell = hasOuter && !hasInsulated && outers.every(isLightShellOuter);
      if (hasInsulated || (hasOuter && (tops.length >= 2 || hasWarmMid))) {
        score += 2.5;
        tips.push(`Cold-Weather Insulation: Heavy coat or layered warmth selected for ${tempF}°F.`);
      } else if (hasOnlyLightShell && tops.length < 2 && !hasWarmMid) {
        score -= 4.5;
      }
    }
  } else if (effTemp >= hotCut) {
    if (hasOuter) score -= 5.5;
    if (allWeatherTags.has("breathable") || ["linen", "cotton", "short"].some((f) => allText.includes(f))) {
      score += 3;
      tips.push(`Warm-Weather Breathability: Lightweight fabrics keep ${tempF}°F comfortable.`);
    }
  }

  if (tops.length >= 2 && isValidTopLayerPair(tops[0], tops[1])) {
    if (effTemp <= shortsCut) {
      score += 3;
      tips.push("Smart Top Layering: Base layer paired under midlayer for comfortable warmth.");
    } else if (effTemp >= hotTwoTopsPen) {
      score -= 5;
    }
  }

  if (cond.includes("rain") || cond.includes("snow")) {
    if (allWeatherTags.has("waterproof") || allWeatherTags.has("water-resistant")) {
      score += 3.5;
      tips.push(`Weather Protection: Water-resistant piece selected for ${cond} conditions.`);
    } else if (hasOuter) score += 1;
    else score -= 4;
    if (items.some(isOpenSandal) || allText.includes("suede")) score -= 5;
  } else if (cond.includes("hot") || cond.includes("humid")) {
    if (allText.includes("wool") || allText.includes("fleece")) score -= 6;
    else if (allWeatherTags.has("breathable")) score += 2.5;
  }

  if (isWindy) {
    if (allWeatherTags.has("windproof")) {
      score += strongWind ? 3.0 : 2.5;
      tips.push(
        normWind !== null
          ? `Wind-Ready Layer: Windproof outer blocks ${normWind} mph wind chill.`
          : "Wind-Ready Layer: Outer layer blocks wind chill."
      );
    } else if (hasOuter) {
      score += strongWind ? 2.5 : 2.0;
      tips.push(
        normWind !== null
          ? `Wind-Ready Layer: Outer layer helps block ${normWind} mph wind.`
          : "Wind-Ready Layer: Outer layer blocks wind chill."
      );
    } else if (strongWind && effTemp <= shortsCut) {
      score -= 2.5;
    }
  }

  return [Math.round(Math.max(0, Math.min(24, score)) * 10) / 10, tips];
}

/**
 * Score how closely an outfit's formality and style tags fit a target occasion (0-20 pts).
 * @param {Array<Record<string, any>>} items - Garments in the candidate outfit.
 * @param {string} occasion - Target occasion string.
 * @param {number|null} [targetFormality=null] - Optional explicit formality target override (1.0-5.0).
 * @param {Record<string, any>|null} [refinement=null] - Optional parsed refinement feedback object.
 * @returns {[number, string[]]} Tuple of `[occasionScore, stylingTips]`.
 */
function scoreOccasionFit(items, occasion, targetFormality = null, refinement = null) {
  const [inferredForm, occLabel, occTags] = inferOccasionTarget(occasion);
  const normTf = normalizeTargetFormality(targetFormality);
  const fbDelta = Number(refinement?.formality_delta || 0);
  const targetForm = Math.max(1, Math.min(5, (normTf !== null ? normTf : inferredForm) + fbDelta));
  const formalities = items.map((i) => safeInt(i.formality ?? 2, 2));
  const avgForm = formalities.reduce((a, b) => a + b, 0) / formalities.length;
  let score = Math.max(4, 15 - Math.abs(avgForm - targetForm) * 4);
  const spread = Math.max(...formalities) - Math.min(...formalities);
  if (spread >= 3) score -= 3.5;
  else if (spread <= 1) score += 2.5;

  const itemTags = new Set(items.flatMap((i) => (i.style_tags || []).map((t) => String(t).toLowerCase())));
  const overlap = occTags.filter((t) => itemTags.has(t)).length;
  score += Math.min(3, overlap * 1.2);

  const winterHoliday = isWinterHolidayOccasion(occasion);
  if (targetForm >= 3.0) {
    if (items.some(isShortsBottom)) score -= winterHoliday ? 10 : 8;
    if (items.some(isOpenSandal)) score -= winterHoliday ? 10 : 8;
  }
  if (targetForm <= 2.5) {
    for (const it of items) {
      if (isFormalCollaredPiece(it)) score -= 3.5;
    }
  }
  if (
    winterHoliday &&
    items.some((i) => {
      const seasons = (i.seasons || []).map((s) => String(s).toLowerCase());
      return seasons.length === 1 && seasons[0] === "summer";
    })
  ) {
    score -= 4;
  }

  return [
    Math.round(Math.max(0, Math.min(20, score)) * 10) / 10,
    [`Occasion Fit (${occLabel}): Piece formalities align at ${avgForm.toFixed(1)}/5.`],
  ];
}

/**
 * Score silhouette volume balance and fabric texture contrast across outfit pieces (0-10 pts).
 * @param {Array<Record<string, any>>} items - Garments in the candidate outfit.
 * @returns {[number, string[]]} Tuple of `[proportionScore, stylingTips]`.
 */
function scoreProportionTexture(items) {
  let score = 6;
  const tips = [];
  const tops = items.filter((i) => i.category === "tops");
  const top = tops.length ? tops[tops.length - 1] : null;
  const bottom = items.find((i) => i.category === "bottoms") || null;
  const outer = items.find((i) => i.category === "outerwear") || null;

  if (top && bottom) {
    const tf = String(top.fit || "Regular").toLowerCase();
    const bf = String(bottom.fit || "Regular").toLowerCase();
    if (
      (["relaxed", "oversized", "boxy"].includes(tf) && ["slim", "tailored", "regular", "straight"].includes(bf)) ||
      (["relaxed", "wide", "straight"].includes(bf) && ["slim", "tailored", "regular"].includes(tf))
    ) {
      score += 2;
      tips.push("Proportion Balance: Contrasting volumes between top and bottom create an intentional silhouette.");
    } else if (outer && ["tailored", "relaxed"].includes(String(outer.fit || "").toLowerCase())) {
      score += 1.5;
    }
  }

  const fabrics = new Set(items.map((i) => String(i.fabric || "").toLowerCase()).filter(Boolean));
  if (fabrics.size >= 2) {
    score += 2;
    tips.push("Texture Contrast: Mixing materials (e.g., denim, knit, leather, cotton) adds visual richness.");
  }
  if (outer && tops.some(isHoodedGarment) && isHighNeckOrZipCollarOuter(outer)) {
    score -= 6.5;
  }
  return [Math.round(Math.max(0, Math.min(10, score)) * 10) / 10, tips];
}

/**
 * Score how well an outfit aligns with a selected trend profile (0-10 pts).
 * @param {Array<Record<string, any>>} items - Garments in the candidate outfit.
 * @param {string} trendKey - Trend profile key from `TREND_PROFILES`.
 * @returns {[number, string[]]} Tuple of `[trendScore, stylingTips]`.
 */
function scoreTrendFit(items, trendKey) {
  const profile = TREND_PROFILES[trendKey] || TREND_PROFILES.balanced;
  let score = 4.5;
  for (const it of items) {
    const cnames = extractItemColors(it).map((c) => c.name.toLowerCase()).join(" ");
    const fit = String(it.fit || "").toLowerCase();
    const tags = (it.style_tags || []).map((t) => String(t).toLowerCase());
    if (profile.preferred_colors.some((pc) => cnames.includes(pc))) score += 1;
    if (profile.preferred_fits.includes(fit)) score += 0.6;
    if (tags.some((pt) => profile.preferred_tags.includes(pt))) score += 0.8;
  }
  return [Math.round(Math.min(10, score) * 10) / 10, [profile.tip]];
}

/**
 * Filter and rank every wardrobe item in a single category by weather, occasion, and trend fit.
 * @param {object} params - Ranking options.
 * @param {Array<Record<string, any>>} params.items - Full category item list.
 * @param {string} params.category - Canonical category name.
 * @param {number} params.effTemp - Effective feels-like temperature in Fahrenheit.
 * @param {string} params.condition - Lowercase weather condition string.
 * @param {number} params.targetForm - Target formality score (1-5).
 * @param {string[]} params.occTags - Preferred occasion style tags.
 * @param {string} params.trendKey - Trend profile key.
 * @param {string|null} [params.anchorId=null] - Optional anchored piece ID pinned first.
 * @param {Set<string>|null} [params.excludeItemIds=null] - Optional IDs gently deprioritized for rotation.
 * @param {boolean} [params.isWinterHoliday=false] - Whether winter/holiday keywords were detected.
 * @param {Record<string, any>|null} [params.refinement=null] - Optional parsed refinement feedback object.
 * @returns {Array<Record<string, any>>} Weather/occasion-ranked category pool.
 */
function rankCategoryPool({
  items,
  category,
  effTemp,
  condition,
  targetForm,
  occTags,
  trendKey,
  anchorId = null,
  excludeItemIds = null,
  isWinterHoliday = false,
  refinement = null,
  comfortThresholds = null,
  windMph = null,
  referenceOutfit = null,
}) {
  if (!items.length) return [];
  const ct = comfortThresholds || resolveComfortThresholds(null);
  const coldCut = ct.cold_layer_cut;
  const deepColdCut = ct.deep_cold_cut;
  const warmFabricCut = ct.warm_fabric_cut;
  const shortsCut = ct.shorts_cut;
  const disqualifyShortsCut = ct.disqualify_shorts_cut;
  const hotCut = ct.hot_cut;

  const excludedIds = excludeItemIds || new Set();
  const profile = TREND_PROFILES[trendKey] || TREND_PROFILES.balanced;
  const disqualifyShorts = effTemp <= disqualifyShortsCut || targetForm >= 3.0 || isWinterHoliday;
  const disqualifySandals =
    effTemp <= disqualifyShortsCut ||
    targetForm >= 3.0 ||
    isWinterHoliday ||
    condition.includes("rain") ||
    condition.includes("snow");
  const disqualifySleeveless = effTemp <= coldCut;

  const isDisqualified = (it) => {
    if (anchorId && it.id === anchorId) return false;
    if (category === "bottoms" && disqualifyShorts && isShortsBottom(it)) return true;
    if (category === "shoes" && disqualifySandals && isOpenSandal(it)) return true;
    if (category === "tops" && disqualifySleeveless && isSleevelessTop(it)) return true;
    return false;
  };

  const eligible = items.filter((it) => !isDisqualified(it));
  const pool = eligible.length ? eligible : [...items];

  const itemScore = (it) => {
    if (anchorId && it.id === anchorId) return 1000;
    let s = 0;
    const tmin = safeInt(it.temp_min_f ?? 45, 45);
    const tmax = safeInt(it.temp_max_f ?? 82, 82);
    if (tmin - 5 <= effTemp && effTemp <= tmax + 5) s += 8;
    else if (effTemp < tmin - 14) s -= 12;
    else if (effTemp < tmin - 6) s -= 7;
    else if (effTemp > tmax + 12) s -= 6;

    const seasons = (it.seasons || []).map((x) => String(x).toLowerCase());
    if ((effTemp <= warmFabricCut || isWinterHoliday) && seasons.length === 1 && seasons[0] === "summer") s -= 8;
    else if (effTemp <= warmFabricCut && (seasons.includes("winter") || seasons.includes("fall"))) s += 3;
    else if (effTemp >= hotCut && seasons.includes("summer")) s += 3;

    if (effTemp <= shortsCut || isWinterHoliday) {
      if (isShortsBottom(it)) s -= 20;
      if (isOpenSandal(it)) s -= 14;
      if (isSleevelessTop(it)) s -= 6;
    }

    const form = safeInt(it.formality ?? 2, 2);
    s += Math.max(-4, 5 - Math.abs(form - targetForm) * 2.2);
    if (targetForm <= 2.5 && isFormalCollaredPiece(it)) s -= 3.5;

    const tags = new Set((it.style_tags || []).map((t) => String(t).toLowerCase()));
    const wtags = new Set((it.weather_tags || []).map((t) => String(t).toLowerCase()));
    const text = `${it.name || ""} ${it.subcategory || ""} ${it.fabric || ""}`.toLowerCase();
    s += Math.min(3, occTags.filter((t) => tags.has(t)).length * 1.1);
    const cnames = extractItemColors(it).map((c) => c.name.toLowerCase()).join(" ");
    if (profile.preferred_colors.some((pc) => cnames.includes(pc))) s += 1.5;
    if (profile.preferred_tags.some((pt) => tags.has(pt))) s += 1;
    if (profile.preferred_fits.includes(String(it.fit || "").toLowerCase())) s += 0.6;

    if ((condition.includes("rain") || condition.includes("snow")) && (wtags.has("waterproof") || wtags.has("water-resistant"))) s += 4;
    const normWind = normalizeWindMph(windMph);
    const isWindy = isWindyWeather(condition, normWind);
    const strongWind = (normWind !== null && normWind >= 18) || condition.includes("wind");
    if (isWindy) {
      if (wtags.has("windproof")) s += strongWind ? 3.5 : 3.0;
      else if (category === "outerwear" && effTemp <= shortsCut) s += 1.5;
    }
    if (
      effTemp <= warmFabricCut &&
      ["wool", "cashmere", "fleece", "knit", "sweater", "flannel", "corduroy", "insulated"].some((k) => text.includes(k))
    ) {
      s += 2.5;
    }
    if (category === "outerwear" && effTemp <= deepColdCut) {
      if (isInsulatedOrHeavyOuter(it)) s += 3.5;
      else if (isLightShellOuter(it)) s -= 2.0;
    }
    s += scoreRefinementBias(it, refinement);
    if (referenceOutfit) s += scoreReferenceOutfitItemAffinity(it, referenceOutfit);
    if (excludedIds.has(it.id)) s -= 1.5;
    return s;
  };

  return pool.sort((a, b) => itemScore(b) - itemScore(a));
}

/**
 * Build per-category alternative swap candidates ranked by weather and occasion suitability.
 * @param {Array<Record<string, any>>} combo - Selected outfit pieces.
 * @param {Record<string, Array<Record<string, any>>>} byCat - Full wardrobe grouped by category.
 * @param {Record<string, Array<Record<string, any>>>|null} [rankedByCat=null] - Ranked pools placed ahead of remaining items.
 * @returns {Record<string, Array<Record<string, any>>>} Up to 24 swap candidates keyed by category.
 */
function buildSwapOptions(combo, byCat, rankedByCat = null) {
  const selectedIds = new Set(combo.map((i) => i.id));
  const swaps = {};
  for (const it of combo) {
    const cat = it.category;
    const ordered = [];
    const seen = new Set(selectedIds);
    for (const cand of rankedByCat?.[cat] || []) {
      if (!seen.has(cand.id)) {
        ordered.push(cand);
        seen.add(cand.id);
      }
    }
    for (const cand of byCat[cat] || []) {
      if (!seen.has(cand.id)) {
        ordered.push(cand);
        seen.add(cand.id);
      }
    }
    swaps[cat] = ordered.slice(0, 24).map((a) => ({
      id: a.id,
      name: a.name,
      subcategory: a.subcategory || "",
      colors: extractItemColors(a),
      primary_color: a.primary_color || "",
      primary_hex: a.primary_hex || "#3F3F46",
      image_data: a.image_data || a.image_path || "",
    }));
  }
  return swaps;
}

/**
 * Enumerate and score outfit combinations using full-closet filtering and two-stage scoring.
 * @param {object} [params={}] - Scoring inputs.
 * @param {Array<Record<string, any>>} [params.wardrobe=[]] - User wardrobe items.
 * @param {string} [params.occasion=""] - Target occasion string.
 * @param {number} [params.tempF=68] - Ambient temperature in Fahrenheit.
 * @param {string} [params.condition="mild"] - Weather condition keyword.
 * @param {string} [params.trend="balanced"] - Trend profile key.
 * @param {string|null} [params.anchorItemId=null] - Optional piece ID that must appear in every outfit.
 * @param {string} [params.timeOfDay="all_day"] - Time-of-day selector.
 * @param {Set<string>|null} [params.excludeItemIds=null] - Optional item IDs to deprioritize during repeat rotation.
 * @param {number|null} [params.targetFormality=null] - Optional explicit formality slider target (1.0-5.0).
 * @param {string} [params.refinementFeedback=""] - Optional free-text restyle feedback string.
 * @returns {{scored: Array<Record<string, any>>, byCat: Record<string, Array<Record<string, any>>>, rankedByCat: Record<string, Array<Record<string, any>>>}} Ranked candidates, full category pools, and ranked pools.
 */
export function buildScoredOutfitCandidates({
  wardrobe = [],
  occasion = "",
  tempF = 68,
  condition = "mild",
  trend = "balanced",
  anchorItemId = null,
  timeOfDay = "all_day",
  excludeItemIds = null,
  targetFormality = null,
  refinementFeedback = "",
  comfortThresholds = null,
  windMph = null,
  referenceOutfit = null,
}) {
  const ct = comfortThresholds || resolveComfortThresholds(null);
  const shortsCut = ct.shorts_cut;
  const hotCut = ct.hot_cut;
  const allowTwoTopsCut = ct.allow_two_tops_cut;
  const allowTwoTopsCeil = ct.allow_two_tops_ceil;
  const standaloneHoodieFloor = Math.max(42, ct.deep_cold_cut - 4);

  const byCat = Object.fromEntries(CATEGORIES.map((c) => [c, []]));
  for (const item of wardrobe) {
    if (!item || typeof item !== "object") continue;
    const cat = item.category || "tops";
    if (byCat[cat]) byCat[cat].push(item);
  }

  const anchorItem = wardrobe.find((i) => i && i.id === anchorItemId) || null;
  const anchorId = anchorItem ? anchorItem.id : null;
  const condLow = String(condition || "mild").toLowerCase();
  const safeTemp = safeInt(tempF, 68);
  const normWind = normalizeWindMph(windMph);
  const effTemp = effectiveTempF(safeTemp, condLow, timeOfDay, normWind);
  const isWindyWx = isWindyWeather(condLow, normWind);
  const [inferredForm, _occLabel, occTags] = inferOccasionTarget(occasion);
  const normTf = normalizeTargetFormality(targetFormality);
  const parsedFb = parseRefinementFeedback(refinementFeedback);
  const effectiveTargetForm = Math.max(
    1,
    Math.min(5, (normTf !== null ? normTf : inferredForm) + parsedFb.formality_delta)
  );
  const winterHoliday = isWinterHolidayOccasion(occasion);

  const rankedByCat = Object.fromEntries(
    CATEGORIES.map((c) => [
      c,
      rankCategoryPool({
        items: byCat[c],
        category: c,
        effTemp,
        condition: condLow,
        targetForm: effectiveTargetForm,
        occTags,
        trendKey: trend,
        anchorId,
        excludeItemIds,
        isWinterHoliday: winterHoliday,
        refinement: parsedFb,
        comfortThresholds: ct,
        windMph: normWind,
        referenceOutfit,
      }),
    ])
  );

  const needOuter =
    effTemp <= ct.cold_layer_cut ||
    condLow.includes("rain") ||
    condLow.includes("snow") ||
    (isWindyWx && effTemp <= shortsCut + 6);
  let outerChoices;
  if (anchorItem && anchorItem.category === "outerwear") {
    outerChoices = [anchorItem];
  } else if (effTemp >= hotCut && !condLow.includes("rain") && !isWindyWx) {
    outerChoices = [null];
  } else if (needOuter && rankedByCat.outerwear.length) {
    outerChoices = rankedByCat.outerwear.slice(0, 5);
  } else {
    outerChoices = [null, ...rankedByCat.outerwear.slice(0, 4)];
  }
  const shoeChoices =
    anchorItem && anchorItem.category === "shoes"
      ? [anchorItem]
      : rankedByCat.shoes.length
      ? rankedByCat.shoes.slice(0, 5)
      : [null];
  const accChoices =
    anchorItem && anchorItem.category === "accessories"
      ? [anchorItem]
      : [null, ...rankedByCat.accessories.slice(0, 3)];

  const hasBaseCapableTop = rankedByCat.tops.some((t) => isBaseCapableTop(t));
  const hasLayerableBase = rankedByCat.tops.some((t) => {
    const r = inferTopLayerRole(t);
    return r === "base" || r === "both";
  });
  const anchorIsMidlayer = Boolean(
    anchorItem && anchorItem.category === "tops" && inferTopLayerRole(anchorItem) === "midlayer"
  );

  let coreScored = [];
  if (rankedByCat.tops.length && rankedByCat.bottoms.length && !(anchorIsMidlayer && hasLayerableBase)) {
    const tops =
      anchorItem && anchorItem.category === "tops"
        ? [anchorItem]
        : hasBaseCapableTop
        ? rankedByCat.tops.filter((t) => isBaseCapableTop(t)).slice(0, 14)
        : rankedByCat.tops.slice(0, 14);
    const bottoms =
      anchorItem && anchorItem.category === "bottoms" ? [anchorItem] : rankedByCat.bottoms.slice(0, 12);
    for (const top of tops) {
      for (const bottom of bottoms) {
        const core = [top, bottom];
        const cScore = evaluatePaletteHarmony(core).score;
        const [wxS] = scoreWeatherFit(core, safeTemp, condition, timeOfDay, ct, normWind);
        const [occS] = scoreOccasionFit(core, occasion, normTf, parsedFb);
        const [propS] = scoreProportionTexture(core);
        const fbS = scoreComboRefinementBias(core, parsedFb);
        const [refS] = scoreReferenceOutfitAffinity(core, referenceOutfit);
        coreScored.push([cScore + wxS + occS + propS + fbS + refS, core]);
      }
    }
  }
  const allowTwoTops =
    (anchorIsMidlayer && hasLayerableBase) ||
    (effTemp < allowTwoTopsCeil &&
      (effTemp <= allowTwoTopsCut ||
        ["preppy-layered", "90s-relaxed", "utility-earth"].includes(trend) ||
        winterHoliday));
  if (allowTwoTops && rankedByCat.tops.length >= 2 && rankedByCat.bottoms.length) {
    const topPool = rankedByCat.tops.slice(0, 12);
    if (anchorItem && anchorItem.category === "tops" && !topPool.some((t) => t.id === anchorItem.id)) {
      topPool.unshift(anchorItem);
    }
    const baseTops = [];
    const midTops = [];
    for (const t of topPool) {
      const role = inferTopLayerRole(t);
      if ((role === "base" || role === "both") && baseTops.length < 6) baseTops.push(t);
      if ((role === "midlayer" || role === "both") && midTops.length < 6) midTops.push(t);
    }
    const layerBottoms =
      anchorItem && anchorItem.category === "bottoms" ? [anchorItem] : rankedByCat.bottoms.slice(0, 10);
    for (const baseTop of baseTops) {
      for (const midTop of midTops) {
        if (!isValidTopLayerPair(baseTop, midTop)) continue;
        if (
          anchorItem &&
          anchorItem.category === "tops" &&
          baseTop.id !== anchorItem.id &&
          midTop.id !== anchorItem.id
        ) {
          continue;
        }
        for (const bottom of layerBottoms) {
          const core = [baseTop, midTop, bottom];
          const cScore = evaluatePaletteHarmony(core).score;
          const [wxS] = scoreWeatherFit(core, safeTemp, condition, timeOfDay, ct, normWind);
          const [occS] = scoreOccasionFit(core, occasion, normTf, parsedFb);
          const [propS] = scoreProportionTexture(core);
          const fbS = scoreComboRefinementBias(core, parsedFb);
          const [refS] = scoreReferenceOutfitAffinity(core, referenceOutfit);
          coreScored.push([cScore + wxS + occS + propS + fbS + refS, core]);
        }
      }
    }
  }
  if (rankedByCat.dresses.length) {
    const dresses =
      anchorItem && anchorItem.category === "dresses" ? [anchorItem] : rankedByCat.dresses.slice(0, 10);
    for (const dress of dresses) {
      const core = [dress];
      const cScore = evaluatePaletteHarmony(core).score;
      const [wxS] = scoreWeatherFit(core, safeTemp, condition, timeOfDay, ct, normWind);
      const [occS] = scoreOccasionFit(core, occasion, normTf, parsedFb);
      const fbS = scoreComboRefinementBias(core, parsedFb);
      const [refS] = scoreReferenceOutfitAffinity(core, referenceOutfit);
      coreScored.push([cScore + wxS + occS + 5 + fbS + refS, core]);
    }
  }
  if (anchorItem && ["tops", "bottoms", "dresses"].includes(anchorItem.category)) {
    const anchoredCores = coreScored.filter(([, core]) => core.some((it) => it.id === anchorItem.id));
    if (anchoredCores.length) coreScored = anchoredCores;
  }

  coreScored.sort((a, b) => b[0] - a[0]);
  const selectedCores = [];
  if (coreScored.length) {
    const isLayeredCore = (core) => core.filter((i) => i.category === "tops").length >= 2;
    const coreTopKey = (core) =>
      core
        .filter((i) => i.category === "tops")
        .map((i) => i.id)
        .sort()
        .join("+");
    const topCounts = new Map();
    const bottomCounts = new Map();
    const usedCoreSigs = new Set();

    const addDiverse = (pool, maxTotal) => {
      for (const [, core] of pool) {
        if (selectedCores.length >= maxTotal) break;
        const sig = outfitCoreSignature(core);
        if (usedCoreSigs.has(sig)) continue;
        const topKey = coreTopKey(core);
        const bId = core.find((i) => i.category === "bottoms")?.id || "";
        if (
          (topKey && (topCounts.get(topKey) || 0) >= 4 && anchorId !== topKey) ||
          (bId && (bottomCounts.get(bId) || 0) >= 4 && anchorId !== bId)
        ) {
          continue;
        }
        selectedCores.push(core);
        usedCoreSigs.add(sig);
        if (topKey) topCounts.set(topKey, (topCounts.get(topKey) || 0) + 1);
        if (bId) bottomCounts.set(bId, (bottomCounts.get(bId) || 0) + 1);
      }
    };

    const layeredCores = coreScored.filter(([, core]) => isLayeredCore(core));
    const singleCores = coreScored.filter(([, core]) => !isLayeredCore(core));
    addDiverse(layeredCores, 18);
    const singleCap = Math.min(45, selectedCores.length + 27);
    addDiverse(singleCores, singleCap);
    if (selectedCores.length < 45) addDiverse(coreScored, 45);
    if (selectedCores.length < 45) {
      for (const [, core] of coreScored) {
        const sig = outfitCoreSignature(core);
        if (usedCoreSigs.has(sig)) continue;
        selectedCores.push(core);
        usedCoreSigs.add(sig);
        if (selectedCores.length >= 45) break;
      }
    }
  }

  let candidates = [];
  if (selectedCores.length) {
    const isRainOrSnow = condLow.includes("rain") || condLow.includes("snow");
    const isWindy = isWindyWx;
    for (const core of selectedCores) {
      let coreOuterChoices = outerChoices.slice(0, 4);
      if (
        (!anchorItem || anchorItem.category !== "outerwear") &&
        !coreOuterChoices.includes(null) &&
        core.some(isHoodedGarment) &&
        effTemp >= standaloneHoodieFloor
      ) {
        const nonNullOuters = coreOuterChoices.filter((o) => o !== null);
        const allClashing = nonNullOuters.length > 0 && nonNullOuters.every(isHighNeckOrZipCollarOuter);
        if ((!isRainOrSnow && !isWindy) || (!isRainOrSnow && allClashing)) {
          coreOuterChoices = [null, ...outerChoices.slice(0, 3)];
        }
      }
      for (const outer of coreOuterChoices) {
        for (const shoe of shoeChoices.slice(0, 3)) {
          for (const acc of accChoices.slice(0, 2)) {
            const combo = [...core];
            if (outer) combo.push(outer);
            if (shoe) combo.push(shoe);
            if (acc) combo.push(acc);
            candidates.push(combo);
          }
        }
      }
    }
  } else {
    const avail = CATEGORIES.filter((c) => rankedByCat[c].length);
    if (avail.length) {
      candidates = [avail.map((c) => rankedByCat[c][0])];
    }
  }

  if (anchorItem) {
    const anchored = candidates.filter((c) => c.some((it) => it.id === anchorItem.id));
    if (anchored.length) candidates = anchored;
  }

  const scored = candidates.map((combo) => {
    const colorRes = evaluatePaletteHarmony(combo);
    const [wxScore, wxTips] = scoreWeatherFit(combo, safeTemp, condition, timeOfDay, ct, normWind);
    const [occScore, occTips] = scoreOccasionFit(combo, occasion, normTf, parsedFb);
    const [propScore, propTips] = scoreProportionTexture(combo);
    const [trendScore, trendTips] = scoreTrendFit(combo, trend);
    const fbScore = scoreComboRefinementBias(combo, parsedFb);
    const [refScore, refTips] = scoreReferenceOutfitAffinity(combo, referenceOutfit);
    const total = Math.round((colorRes.score + wxScore + occScore + propScore + trendScore + fbScore + refScore) * 10) / 10;
    const fbTips = parsedFb.summary ? [`Restyle Adjustment: ${parsedFb.summary}.`] : [];
    const allTips = Array.from(new Set([...colorRes.tips, ...wxTips, ...propTips, ...occTips, ...trendTips, ...fbTips, ...refTips]));
    const topsInCombo = combo.filter((i) => i.category === "tops");
    const layerRoles =
      topsInCombo.length === 2
        ? { [topsInCombo[0].id]: "base", [topsInCombo[1].id]: "midlayer" }
        : {};

    return {
      items: combo,
      layer_roles: layerRoles,
      score: Math.round(Math.max(0, Math.min(100, total)) * 10) / 10,
      breakdown: {
        color: colorRes.score,
        weather: wxScore,
        occasion: occScore,
        proportion: propScore,
        trend: trendScore,
      },
      harmony_type: colorRes.harmony_type,
      color_palette: colorRes.colors,
      tips_applied: allTips.slice(0, 6),
      item_ids: combo.map((i) => i.id),
      core_signature: outfitCoreSignature(combo),
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return { scored, byCat, rankedByCat };
}

/**
 * Recommend ranked outfits from the user's wardrobe with optional AI stylist notes and About Me guidance.
 * @param {object} [params={}] - Recommendation parameters and optional AI keys.
 * @param {Array<Record<string, any>>} [params.wardrobe=[]] - Wardrobe items.
 * @param {string} [params.occasion=""] - Target occasion.
 * @param {number} [params.tempF=68] - Ambient temperature in Fahrenheit.
 * @param {string} [params.condition="mild"] - Weather condition.
 * @param {string} [params.trend="balanced"] - Trend profile key.
 * @param {string|null} [params.anchorItemId=null] - Optional anchor item ID.
 * @param {number} [params.limit=3] - Maximum outfits to return.
 * @param {string} [params.geminiApiKey=""] - Gemini API key.
 * @param {string} [params.aiProvider=""] - Preferred text/vision AI provider.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @param {string} [params.claudeApiKey=""] - Claude API key.
 * @param {string} [params.timeOfDay="all_day"] - Time-of-day context (`all_day`, `day`, `night`, etc.).
 * @param {Record<string, any>|null} [params.aboutMe=null] - Optional About Me styling profile.
 * @param {string} [params.userPhotoData=""] - Optional user reference photo data URL for vision context.
 * @param {string[]} [params.excludeSignatures=[]] - Optional previously shown core signatures to rotate past.
 * @param {number|null} [params.targetFormality=null] - Optional explicit formality slider target (1.0-5.0).
 * @param {string} [params.refinementFeedback=""] - Optional free-text restyle feedback string.
 * @param {Record<string, any>} [params.env={}] - Cloudflare Worker environment bindings.
 * @returns {Promise<Record<string, any>>} Ranked outfits, missing categories, trend info, rotation flag, formality/feedback metadata, and AI metadata.
 */
export const AI_CATALOG_FULL_LIMIT = 220;
export const AI_SHORTLIST_DEFAULT_MAX = 36;
export const MAX_VISUAL_SHEETS = 4;
export const MAX_VISUAL_SHEET_B64_CHARS = 1_400_000;

/**
 * Validate and normalize compressed garment contact-sheet data URLs for multimodal AI calls.
 * Rejects empty strings, SVGs, malformed data URLs, and oversized base64 blobs exceeding
 * `MAX_VISUAL_SHEET_B64_CHARS`, capping output at `MAX_VISUAL_SHEETS`.
 * @param {any} rawSheets - Array of data URL strings or `{ image_data }` objects.
 * @returns {Array<[string, string]>} Normalized `[base64Data, mimeType]` tuples for `extraImages`.
 */
function sanitizeVisualSheets(rawSheets) {
  if (!Array.isArray(rawSheets)) return [];
  const cleaned = [];
  for (const entry of rawSheets) {
    if (cleaned.length >= MAX_VISUAL_SHEETS) break;
    const rawUrl = entry && typeof entry === "object" ? entry.image_data : entry;
    if (typeof rawUrl !== "string" || !rawUrl.trim()) continue;
    const parsed = parseDataUrl(rawUrl);
    if (!parsed?.data) continue;
    const mime = String(parsed.mimeType || "image/jpeg");
    if (mime.toLowerCase().includes("svg")) continue;
    if (parsed.data.length > MAX_VISUAL_SHEET_B64_CHARS) continue;
    cleaned.push([parsed.data, mime]);
  }
  return cleaned;
}

/**
 * Validate contact-sheet tile tag mappings (`#01`..`#999`) against real wardrobe item IDs.
 * @param {any} rawMap - Array of `{ tag, id }` entries or `{ [itemId]: tag }` object.
 * @param {Set<string>} validIds - Set of real wardrobe item ID strings.
 * @returns {Record<string, string>} Validated map of `{ [itemId]: "#NN" }`.
 */
function sanitizeVisualItemMap(rawMap, validIds) {
  const out = {};
  const normTag = (val) => {
    const s = String(val || "").trim();
    const m = s.match(/^#?(\d{1,3})$/);
    if (!m) return null;
    return `#${m[1].padStart(2, "0")}`;
  };
  if (Array.isArray(rawMap)) {
    for (const entry of rawMap) {
      if (!entry || typeof entry !== "object") continue;
      const iid = String(entry.id || "").trim();
      const tag = normTag(entry.tag);
      if (iid && tag && validIds.has(iid)) out[iid] = tag;
    }
  } else if (rawMap && typeof rawMap === "object") {
    for (const [rawId, rawTag] of Object.entries(rawMap)) {
      const iid = String(rawId || "").trim();
      const tag = normTag(rawTag);
      if (iid && tag && validIds.has(iid)) out[iid] = tag;
    }
  }
  return out;
}

/**
 * Build a compact text-only closet catalog for Direct AI Outfit Selection.
 * Sends 100% of the wardrobe (zero images) when size <= `maxItems`; for larger closets,
 * selects an anchored weather/occasion-ranked subset across every category. When `restrictIds`
 * is provided (Turn 2 visual shortlist), filters to those IDs and labels mode `"shortlist"`.
 * When `itemTagMap` is supplied, prepends `img=#XX | ` to tagged rows.
 * @param {Array<Record<string, any>>} wardrobe - Full wardrobe list.
 * @param {Record<string, Array<Record<string, any>>>} rankedByCat - Ranked garment lists per category.
 * @param {string|null} [anchorId=null] - Optional pinned garment ID.
 * @param {number} [maxItems=AI_CATALOG_FULL_LIMIT] - Maximum catalog rows before subsetting.
 * @param {Set<string>|null} [restrictIds=null] - Optional Turn 1 shortlisted item IDs.
 * @param {Record<string, string>|null} [itemTagMap=null] - Optional map of `{ [itemId]: "#NN" }`.
 * @returns {{ lines: string[], mode: "full"|"filtered_subset"|"shortlist" }} Catalog text lines and mode.
 */
export function buildAiWardrobeCatalog(
  wardrobe,
  rankedByCat,
  anchorId = null,
  maxItems = AI_CATALOG_FULL_LIMIT,
  restrictIds = null,
  itemTagMap = null
) {
  const validItems = (Array.isArray(wardrobe) ? wardrobe : []).filter(
    (it) => it && typeof it === "object" && String(it.id || "").trim()
  );
  if (!validItems.length) return { lines: [], mode: "full" };

  const tagMap = itemTagMap && typeof itemTagMap === "object" ? itemTagMap : {};
  let selected = [];
  let mode = "full";
  if (restrictIds && restrictIds.size > 0) {
    const rSet = new Set([...restrictIds].map((x) => String(x || "").trim()).filter(Boolean));
    if (anchorId) rSet.add(String(anchorId).trim());
    const filtered = validItems.filter((it) => rSet.has(String(it.id || "").trim()));
    if (filtered.length) {
      const tagged = filtered.filter((it) => Object.prototype.hasOwnProperty.call(tagMap, String(it.id || "").trim()));
      const untagged = filtered.filter((it) => !Object.prototype.hasOwnProperty.call(tagMap, String(it.id || "").trim()));
      selected = [...tagged, ...untagged];
      mode = "shortlist";
    } else if (validItems.length <= maxItems) {
      selected = validItems;
      mode = "full";
    } else {
      mode = "filtered_subset";
    }
  } else if (validItems.length <= maxItems) {
    selected = validItems;
  } else {
    mode = "filtered_subset";
  }

  if (mode === "filtered_subset") {
    const selectedIds = new Set();
    if (anchorId) {
      const anchorIt = validItems.find((it) => String(it.id) === String(anchorId));
      if (anchorIt) {
        selected.push(anchorIt);
        selectedIds.add(String(anchorIt.id));
      }
    }
    const activeCats = CATEGORIES.filter((c) => Array.isArray(rankedByCat?.[c]) && rankedByCat[c].length);
    const remaining = Math.max(0, maxItems - selected.length);
    if (activeCats.length) {
      const totalRanked = activeCats.reduce((acc, c) => acc + rankedByCat[c].length, 0) || 1;
      for (const c of activeCats) {
        const quota = Math.max(8, Math.round((rankedByCat[c].length / totalRanked) * remaining));
        for (const it of rankedByCat[c].slice(0, quota)) {
          const iid = String(it.id || "").trim();
          if (iid && !selectedIds.has(iid) && selected.length < maxItems) {
            selected.push(it);
            selectedIds.add(iid);
          }
        }
      }
      if (selected.length < maxItems) {
        for (const c of activeCats) {
          for (const it of rankedByCat[c]) {
            const iid = String(it.id || "").trim();
            if (iid && !selectedIds.has(iid) && selected.length < maxItems) {
              selected.push(it);
              selectedIds.add(iid);
            }
          }
        }
      }
    }
  }

  const lines = selected.map((it) => {
    const iid = String(it.id || "").trim();
    const cat = String(it.category || "tops").trim();
    const subcat = String(it.subcategory || "").trim() || "-";
    const name = String(it.name || subcat).trim().slice(0, 60);
    const roleStr = cat === "tops" ? inferTopLayerRole(it) || "-" : "-";
    const colorsList = extractItemColors(it);
    const colorsStr = colorsList.length
      ? colorsList.slice(0, 3).map((c) => c.name).join(",")
      : String(it.primary_color || "").trim() || "-";
    const fabric = String(it.fabric || "").trim() || "-";
    const fit = String(it.fit || "").trim() || "-";
    const form = safeInt(it.formality, 2);
    const tmin = safeInt(it.temp_min_f, 45);
    const tmax = safeInt(it.temp_max_f, 82);
    const seasons = (Array.isArray(it.seasons) ? it.seasons : []).map(String).join(",") || "-";
    const wtags = (Array.isArray(it.weather_tags) ? it.weather_tags : []).map(String).join(",") || "-";
    const stags = (Array.isArray(it.style_tags) ? it.style_tags : []).slice(0, 5).map(String).join(",") || "-";
    const tagPrefix = Object.prototype.hasOwnProperty.call(tagMap, iid) ? `img=${tagMap[iid]} | ` : "";
    return (
      `${tagPrefix}id=${iid} | ${cat} | ${subcat} | ${name} | role=${roleStr} | colors=${colorsStr} ` +
      `| fabric=${fabric} | fit=${fit} | form=${form} | temp=${tmin}-${tmax}F ` +
      `| seasons=${seasons} | wx=${wtags} | tags=${stags}`
    );
  });
  return { lines, mode };
}

/**
 * Compute transparent 0-100 display breakdown scores and swap options for an outfit combo.
 * @param {Array<Record<string, any>>} combo - Ordered list of garments forming the outfit.
 * @param {object} ctx - Scoring context and wardrobe pools.
 * @returns {Record<string, any>} Scored outfit entry ready for API output.
 */
function scoreAndBuildOutfitEntry(
  combo,
  {
    tempF,
    condition,
    timeOfDay,
    occasion,
    trend,
    normTf,
    parsedFb,
    byCat,
    rankedByCat,
    selectionSource = "rules",
    stylistNote = "",
    explicitLayerRoles = null,
    comfortThresholds = null,
    windMph = null,
    referenceOutfit = null,
  }
) {
  const colorRes = evaluatePaletteHarmony(combo);
  const [wxScore, wxTips] = scoreWeatherFit(combo, tempF, condition, timeOfDay, comfortThresholds, windMph);
  const [occScore, occTips] = scoreOccasionFit(combo, occasion, normTf, parsedFb);
  const [propScore, propTips] = scoreProportionTexture(combo);
  const [trendScore, trendTips] = scoreTrendFit(combo, trend);
  const fbScore = scoreComboRefinementBias(combo, parsedFb);
  const [refScore, refTips] = scoreReferenceOutfitAffinity(combo, referenceOutfit);

  const total = Math.round((colorRes.score + wxScore + occScore + propScore + trendScore + fbScore + refScore) * 10) / 10;
  const fbTips = parsedFb?.summary ? [`Restyle Adjustment: ${parsedFb.summary}.`] : [];
  const allTips = [...new Set([...colorRes.tips, ...wxTips, ...propTips, ...occTips, ...trendTips, ...fbTips, ...refTips])];

  const topsInCombo = combo.filter((i) => i.category === "tops");
  const layerRoles =
    explicitLayerRoles !== null
      ? explicitLayerRoles
      : topsInCombo.length === 2
        ? { [topsInCombo[0].id]: "base", [topsInCombo[1].id]: "midlayer" }
        : {};

  const entry = {
    items: combo,
    layer_roles: layerRoles,
    score: Math.round(Math.max(0, Math.min(100, total)) * 10) / 10,
    breakdown: {
      color: colorRes.score,
      weather: wxScore,
      occasion: occScore,
      proportion: propScore,
      trend: trendScore,
    },
    harmony_type: colorRes.harmony_type,
    color_palette: colorRes.colors,
    tips_applied: allTips.slice(0, 6),
    item_ids: combo.map((i) => i.id),
    core_signature: outfitCoreSignature(combo),
    selection_source: selectionSource,
    swap_options: buildSwapOptions(combo, byCat, rankedByCat),
  };
  if (stylistNote && stylistNote.trim()) entry.stylist_note = stylistNote.trim();
  return entry;
}

/**
 * Validate AI-selected garment IDs against the user's real closet and compute display scores.
 * Rejects hallucinated IDs, duplicate cores, invalid two-top pairings, and cold/holiday
 * shorts or sandals when suitable alternatives exist in the wardrobe.
 * @param {any} rawOutfits - Raw `outfits` array returned by the AI model.
 * @param {object} ctx - Validation and scoring context.
 * @returns {Array<Record<string, any>>} Validated outfit entries tagged `selection_source: "ai"`.
 */
function validateAndScoreAiOutfits(
  rawOutfits,
  {
    wardrobe,
    tempF,
    effTemp,
    condition,
    timeOfDay,
    occasion,
    trend,
    normTf,
    effectiveTargetForm,
    parsedFb,
    anchorId,
    isWinterHoliday,
    byCat,
    rankedByCat,
    limit,
    comfortThresholds = null,
    windMph = null,
    referenceOutfit = null,
  }
) {
  if (!Array.isArray(rawOutfits)) return [];
  const ct = comfortThresholds || resolveComfortThresholds(null);
  const disqualifyShortsCut = ct.disqualify_shorts_cut;
  const byId = new Map();
  for (const it of wardrobe) {
    if (it && typeof it === "object" && String(it.id || "").trim()) {
      byId.set(String(it.id), it);
    }
  }
  const condLow = String(condition || "mild").toLowerCase();
  const disqualifyShorts = effTemp <= disqualifyShortsCut || effectiveTargetForm >= 3 || isWinterHoliday;
  const disqualifySandals =
    effTemp <= disqualifyShortsCut ||
    effectiveTargetForm >= 3 ||
    isWinterHoliday ||
    condLow.includes("rain") ||
    condLow.includes("snow");
  const hasNonShortBottom = (rankedByCat.bottoms || []).some((b) => !isShortsBottom(b));
  const hasNonSandalShoe = (rankedByCat.shoes || []).some((s) => !isOpenSandal(s));
  const hasBaseCapableTop = (rankedByCat.tops || []).some((t) => isBaseCapableTop(t));

  const validated = [];
  const seenCores = new Set();

  for (const rawO of rawOutfits) {
    if (!rawO || typeof rawO !== "object" || !Array.isArray(rawO.item_ids)) continue;
    const seenIds = new Set();
    const resolved = [];
    for (const rid of rawO.item_ids) {
      const key = String(rid || "").trim();
      if (!key || seenIds.has(key) || !byId.has(key)) continue;
      seenIds.add(key);
      resolved.push(byId.get(key));
    }
    if (!resolved.length) continue;

    const topsRaw = resolved.filter((it) => it.category === "tops");
    const bottomsRaw = resolved.filter((it) => it.category === "bottoms");
    const dressesRaw = resolved.filter((it) => it.category === "dresses");
    const outerRaw = resolved.filter((it) => it.category === "outerwear");
    const shoesRaw = resolved.filter((it) => it.category === "shoes");
    const accRaw = resolved.filter((it) => it.category === "accessories");

    let layerRoles = {};
    let topsClean = [];
    if (topsRaw.length >= 2) {
      const reqBase = String(rawO.base_top_id || "").trim();
      const reqMid = String(rawO.midlayer_top_id || "").trim();
      let pairFound = null;
      if (reqBase && reqMid && reqBase !== reqMid) {
        const bIt = topsRaw.find((t) => String(t.id) === reqBase);
        const mIt = topsRaw.find((t) => String(t.id) === reqMid);
        if (bIt && mIt && isValidTopLayerPair(bIt, mIt)) pairFound = [bIt, mIt];
      }
      if (!pairFound) {
        outerLoop: for (let i = 0; i < topsRaw.length; i += 1) {
          for (let j = 0; j < topsRaw.length; j += 1) {
            if (i === j) continue;
            if (isValidTopLayerPair(topsRaw[i], topsRaw[j])) {
              pairFound = [topsRaw[i], topsRaw[j]];
              break outerLoop;
            }
          }
        }
      }
      if (pairFound) {
        topsClean = [pairFound[0], pairFound[1]];
        layerRoles = { [String(pairFound[0].id)]: "base", [String(pairFound[1].id)]: "midlayer" };
      } else {
        const kept =
          topsRaw.find((t) => anchorId && String(t.id) === String(anchorId)) ||
          topsRaw.find((t) => isBaseCapableTop(t)) ||
          topsRaw[0];
        topsClean = [kept];
      }
    } else if (topsRaw.length === 1) {
      topsClean = [topsRaw[0]];
    }

    let combo;
    if (dressesRaw.length && !(topsClean.length && bottomsRaw.length)) {
      combo = [dressesRaw[0]];
      layerRoles = {};
    } else if (topsClean.length && bottomsRaw.length) {
      if (topsClean.length === 1 && inferTopLayerRole(topsClean[0]) === "midlayer") {
        const midTop = topsClean[0];
        const bestBase = pickBestBaseTopForMidlayer(midTop, bottomsRaw[0], rankedByCat.tops || []);
        if (bestBase) {
          topsClean = [bestBase, midTop];
          layerRoles = { [String(bestBase.id)]: "base", [String(midTop.id)]: "midlayer" };
        } else if (hasBaseCapableTop) {
          continue;
        }
      }
      combo = [...topsClean, bottomsRaw[0]];
    } else {
      continue;
    }

    if (outerRaw.length) combo.push(outerRaw[0]);
    if (shoesRaw.length) combo.push(shoesRaw[0]);
    if (accRaw.length) combo.push(accRaw[0]);

    if (anchorId && !combo.some((it) => String(it.id) === String(anchorId))) continue;
    if (disqualifyShorts && hasNonShortBottom && combo.some((it) => isShortsBottom(it))) continue;
    if (disqualifySandals && hasNonSandalShoe && combo.some((it) => isOpenSandal(it))) continue;

    const coreSig = outfitCoreSignature(combo);
    if (seenCores.has(coreSig)) continue;
    seenCores.add(coreSig);

    validated.push(
      scoreAndBuildOutfitEntry(combo, {
        tempF,
        condition,
        timeOfDay,
        occasion,
        trend,
        normTf,
        parsedFb,
        byCat,
        rankedByCat,
        selectionSource: "ai",
        stylistNote: String(rawO.stylist_note || ""),
        explicitLayerRoles: layerRoles,
        comfortThresholds: ct,
        windMph,
        referenceOutfit,
      })
    );
    if (validated.length >= limit) break;
  }
  return validated;
}

/**
 * Turn 1 of Multi-Turn Visual Selection: ask AI to shortlist candidate garment IDs from JSON metadata.
 * Validates every returned ID against the real wardrobe, pins `anchorItemId` first, and auto-pads
 * minimal wearable coverage from `rankedByCat` without exceeding `maxItems`.
 * @param {object} [params={}] - Shortlist parameters and AI keys.
 * @returns {Promise<Record<string, any>>} Shortlist payload containing `shortlist_item_ids`, note, and metadata.
 */
export async function shortlistOutfitItems({
  wardrobe = [],
  occasion = "",
  tempF = 68,
  condition = "mild",
  trend = "balanced",
  anchorItemId = null,
  limit = 3,
  geminiApiKey = "",
  aiProvider = "",
  openaiApiKey = "",
  claudeApiKey = "",
  timeOfDay = "all_day",
  aboutMe = null,
  excludeSignatures = [],
  excludeItemIdsOverride = [],
  targetFormality = null,
  refinementFeedback = "",
  maxItems = AI_SHORTLIST_DEFAULT_MAX,
  windMph = null,
  referenceOutfit = null,
} = {}) {
  const { provider, apiKey } = resolveTextProvider({
    aiProvider,
    geminiApiKey,
    openaiApiKey,
    claudeApiKey,
  });
  const validItems = (Array.isArray(wardrobe) ? wardrobe : []).filter(
    (it) => it && typeof it === "object" && String(it.id || "").trim()
  );
  if (!apiKey || !validItems.length) {
    return {
      shortlist_item_ids: [],
      shortlist_note: "",
      ai_source: null,
      ai_catalog_count: 0,
      ai_catalog_mode: "",
      ai_warning: null,
    };
  }

  const todLabels = {
    all_day: "All Day",
    day: "Daytime",
    night: "Nighttime",
    morning: "Morning",
    afternoon: "Afternoon",
    evening: "Evening",
  };
  const todKey = String(timeOfDay || "all_day").trim().toLowerCase();
  const todLabel = todLabels[todKey] || "All Day";
  const effectiveOccasion =
    !occasion && (todKey === "night" || todKey === "evening") ? "Evening / Night Out" : occasion;
  const safeTemp = safeInt(tempF, 68);
  const safeLimit = Math.max(1, Math.min(10, safeInt(limit, 3)));
  const safeMax = Math.max(6, Math.min(36, safeInt(maxItems, AI_SHORTLIST_DEFAULT_MAX)));
  const condLow = String(condition || "mild").toLowerCase();
  const normWind = normalizeWindMph(windMph);
  const effTemp = effectiveTempF(safeTemp, condLow, todKey, normWind);
  const isWindyWx = isWindyWeather(condLow, normWind);
  const ctShortlist = resolveComfortThresholds(aboutMe);
  const winterHoliday = isWinterHolidayOccasion(effectiveOccasion);
  const [inferredForm, , occTags] = inferOccasionTarget(effectiveOccasion);
  const normTf = normalizeTargetFormality(targetFormality);
  const parsedFb = parseRefinementFeedback(refinementFeedback);
  const effectiveTargetForm = Math.max(
    1,
    Math.min(5, (normTf !== null ? normTf : inferredForm) + parsedFb.formality_delta)
  );
  const effFormRounded = Math.round(effectiveTargetForm * 10) / 10;
  const normRef = normalizeReferenceOutfit(referenceOutfit);
  const refCheck = isReferenceOutfitCompatible(normRef, effectiveOccasion, effectiveTargetForm);
  const activeRef = normRef && refCheck.compatible ? normRef : null;
  const refSkippedReason = normRef && !refCheck.compatible ? refCheck.reason : "";
  const excludedSigs = new Set(
    (Array.isArray(excludeSignatures) ? excludeSignatures : [])
      .map((s) => String(s || "").trim())
      .filter(Boolean)
  );
  if (activeRef?.core_signature) excludedSigs.add(activeRef.core_signature);
  const explicitExcludedIds = new Set(
    (Array.isArray(excludeItemIdsOverride) ? excludeItemIdsOverride : [])
      .map((s) => String(s || "").trim())
      .filter(Boolean)
  );
  const excludedItemIds = new Set([
    ...[...excludedSigs].flatMap((sig) =>
      sig
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean)
    ),
    ...explicitExcludedIds,
  ]);

  const byCat = Object.fromEntries(CATEGORIES.map((c) => [c, []]));
  const byId = new Map();
  for (const it of validItems) {
    const iid = String(it.id).trim();
    byId.set(iid, it);
    const cat = String(it.category || "tops");
    if (byCat[cat]) byCat[cat].push(it);
  }
  const anchorClean = anchorItemId && byId.has(String(anchorItemId).trim()) ? String(anchorItemId).trim() : null;
  if (anchorClean) explicitExcludedIds.delete(anchorClean);

  let poolItems = explicitExcludedIds.size
    ? validItems.filter((it) => !explicitExcludedIds.has(String(it.id).trim()))
    : validItems;
  if (poolItems.length < 4) {
    poolItems = validItems;
    explicitExcludedIds.clear();
  }

  const rankedByCat = Object.fromEntries(
    CATEGORIES.map((c) => [
      c,
      rankCategoryPool({
        items: byCat[c].filter((it) => !explicitExcludedIds.has(String(it.id).trim())),
        category: c,
        effTemp,
        condition: condLow,
        targetForm: effectiveTargetForm,
        occTags,
        trendKey: trend,
        anchorId: anchorClean,
        excludeItemIds: excludedItemIds,
        isWinterHoliday: winterHoliday,
        refinement: parsedFb,
        comfortThresholds: ctShortlist,
        windMph: normWind,
        referenceOutfit: activeRef,
      }),
    ])
  );

  const catalog = buildAiWardrobeCatalog(poolItems, rankedByCat, anchorClean, AI_CATALOG_FULL_LIMIT);
  const aiCatalogCount = catalog.lines.length;
  const targetCount = Math.min(aiCatalogCount, safeMax);
  const trendObj = TREND_PROFILES[trend] || TREND_PROFILES.balanced;
  const windPromptBit = normWind !== null ? `, Wind=${normWind} mph` : "";
  const tempPromptStr =
    effTemp < safeTemp ? `${safeTemp}F (feels ~${effTemp}F with wind/nighttime chill)` : `${safeTemp}F`;
  const formalityClause =
    normTf !== null
      ? `FormalityTarget=${effFormRounded.toFixed(1)}/5 (user slider: ${normTf.toFixed(1)}/5)`
      : `FormalityTarget=${effFormRounded.toFixed(1)}/5`;
  const anchorClause = anchorClean ? `AnchorItemID='${anchorClean}' (MUST be included first).\n` : "";
  const refBlock = formatReferenceOutfitPromptBlock(activeRef, true);
  const excludeClause = excludedSigs.size
    ? `PreviouslyShownCoreSignatures=${JSON.stringify([...excludedSigs].sort().slice(0, 15))} (favor fresh alternatives).\n`
    : "";
  const aboutMeText = formatAboutMePromptBlock(aboutMe);
  const slCold = ctShortlist.cold_layer_cut;
  const slDeepCold = ctShortlist.deep_cold_cut;
  const slHot = ctShortlist.hot_cut;
  const slShortsCut = ctShortlist.shorts_cut;
  const slDisqShorts = ctShortlist.disqualify_shorts_cut;

  const prompt =
    `You are a world-class, editorial personal fashion stylist beginning Turn 1 of a multi-turn outfit-building session. ` +
    `Apply expert judgment in real-world thermal comfort, intentional silhouette and proportion balance, fabric weight, color harmony, and clean neckline pairing. ` +
    `The shortlist you choose now will be used directly in the next turn — where we attach actual photos of these shortlisted pieces — ` +
    `to build ${safeLimit} distinct, complete, wearable outfits.\n` +
    `Context: Occasion='${effectiveOccasion || "Everyday"}', ${formalityClause}, TimeOfDay='${todLabel}', ` +
    `Temp=${tempPromptStr}, Weather=${condition}${windPromptBit}, StyleVibe='${trendObj.label} — {trendObj.description}'.\n`.replace("{trendObj.description}", trendObj.description) +
    `ComfortRange: Feels cold below ${slCold}F (add warm midlayers/insulated outerwear; deep cold <=${slDeepCold}F requires real insulation or base+midlayer+shell — never a bare tee under a thin unlined utility/windbreaker jacket alone); feels warm above ${slHot}F (drop extra layers).\n` +
    `StyleVibeDirective: TargetColors=[${trendObj.preferred_colors.join(", ")}]; ` +
    `TargetFits=[${trendObj.preferred_fits.join(", ")}]; TargetTags=[${trendObj.preferred_tags.join(", ")}].\n` +
    (parsedFb.raw ? `UserRestyleRequest='${parsedFb.raw}'.\n` : "") +
    refBlock +
    anchorClause +
    excludeClause +
    (explicitExcludedIds.size
      ? `ExcludedRejectedItemIDs=${JSON.stringify([...explicitExcludedIds].sort().slice(0, 30))} (already rejected in a prior visual check — do NOT include them).\n`
      : "") +
    (aboutMeText ? `${aboutMeText}\n` : "") +
    "Shortlist rules:\n" +
    "1. ONLY return exact `id` strings present in WardrobeCatalog.\n" +
    "2. Choose as many versatile outfit-building pieces as you genuinely need for the weather, occasion, and StyleVibe — there is no fixed minimum count (just stay within the visual payload cap of " +
    `${safeMax} pieces across up to ${MAX_VISUAL_SHEETS} contact sheets). Include strong base-capable tops (role=base/both/solo), warm midlayers (hoodies/sweaters/fleece/flannels — essential when <=${slDeepCold}F), bottoms, outerwear (include insulated coats when <=${slDeepCold}F, and wind-blocking/general outerwear when <=${slShortsCut}F, rainy, or windy >=12 mph), shoes, and optional accessories or dresses. If the first batch of photos falls short during visual review, you may request additional or different pieces in the next turn.\n` +
    `3. Respect weather, formality, ComfortRange, StyleVibeDirective, and restyle feedback. Avoid shorts, sandals, or sleeveless tops in cold (<=${slDisqShorts}F), rainy/snowy, or formal/holiday contexts when better options exist.\n` +
    `WardrobeCatalog (${aiCatalogCount} items, mode=${catalog.mode}):\n` +
    catalog.lines.join("\n") +
    '\nReturn ONLY valid JSON: {"item_ids":["exact-id-1","exact-id-2"],"shortlist_note":"1 short sentence describing the shortlisted capsule."}';

  const aiRes = await callAiWithError(provider, apiKey, prompt, undefined, undefined, { timeoutMs: 18000 });
  const rawIds = aiRes.data && Array.isArray(aiRes.data.item_ids) ? aiRes.data.item_ids : null;
  const shortlistIds = [];
  const seen = new Set();
  if (anchorClean) {
    shortlistIds.push(anchorClean);
    seen.add(anchorClean);
  }
  let aiValidCount = 0;
  if (rawIds) {
    for (const rid of rawIds) {
      const key = String(rid || "").trim();
      if (!key || !byId.has(key) || explicitExcludedIds.has(key)) continue;
      aiValidCount += 1;
      if (!seen.has(key) && shortlistIds.length < safeMax) {
        shortlistIds.push(key);
        seen.add(key);
      }
    }
  }
  if (aiValidCount === 0) {
    return {
      shortlist_item_ids: [],
      shortlist_note: "",
      ai_source: null,
      ai_catalog_count: aiCatalogCount,
      ai_catalog_mode: catalog.mode,
      ai_warning: aiRes.error || "AI did not return valid shortlisted garment IDs.",
    };
  }

  const ensureMinFrom = (pool, currentCount, targetMin) => {
    const needed = Math.max(0, targetMin - currentCount);
    if (needed <= 0 || shortlistIds.length >= safeMax) return;
    let added = 0;
    for (const cand of pool) {
      const cid = String(cand?.id || "").trim();
      if (!cid || seen.has(cid)) continue;
      shortlistIds.push(cid);
      seen.add(cid);
      added += 1;
      if (added >= needed || shortlistIds.length >= safeMax) break;
    }
  };

  const baseTopsRanked = (rankedByCat.tops || []).filter(isBaseCapableTop);
  const curBase = shortlistIds.filter((id) => isBaseCapableTop(byId.get(id))).length;
  if (baseTopsRanked.length) ensureMinFrom(baseTopsRanked, curBase, 2);

  const curBottoms = shortlistIds.filter((id) => byId.get(id)?.category === "bottoms").length;
  if (rankedByCat.bottoms?.length) ensureMinFrom(rankedByCat.bottoms, curBottoms, 2);

  const curShoes = shortlistIds.filter((id) => byId.get(id)?.category === "shoes").length;
  if (rankedByCat.shoes?.length) ensureMinFrom(rankedByCat.shoes, curShoes, 1);

  const needOuter =
    effTemp <= ctShortlist.cold_layer_cut ||
    ["rain", "snow"].some((k) => condLow.includes(k)) ||
    (isWindyWx && effTemp <= ctShortlist.shorts_cut + 6);
  const curOuter = shortlistIds.filter((id) => byId.get(id)?.category === "outerwear").length;
  if (needOuter && rankedByCat.outerwear?.length) ensureMinFrom(rankedByCat.outerwear, curOuter, 2);

  return {
    shortlist_item_ids: shortlistIds.slice(0, safeMax),
    shortlist_note: String(aiRes.data?.shortlist_note || "").trim().slice(0, 240),
    ai_source: provider,
    ai_catalog_count: aiCatalogCount,
    ai_catalog_mode: catalog.mode,
    ai_warning: null,
    reference_outfit_applied: Boolean(activeRef),
    ...(refSkippedReason ? { reference_outfit_skipped_reason: refSkippedReason } : {}),
  };
}

export async function recommendOutfits({
  wardrobe = [],
  occasion = "",
  tempF = 68,
  condition = "mild",
  trend = "balanced",
  anchorItemId = null,
  limit = 3,
  geminiApiKey = "",
  aiProvider = "",
  openaiApiKey = "",
  claudeApiKey = "",
  timeOfDay = "all_day",
  aboutMe = null,
  userPhotoData = "",
  excludeSignatures = [],
  targetFormality = null,
  refinementFeedback = "",
  shortlistItemIds = null,
  visualSheets = null,
  visualItemMap = null,
  visualRound = 1,
  allowMoreItems = true,
  windMph = null,
  referenceOutfit = null,
  env = {},
}) {
  const todLabels = {
    all_day: "All Day",
    day: "Daytime",
    night: "Nighttime",
    morning: "Morning",
    afternoon: "Afternoon",
    evening: "Evening",
  };
  const todKey = String(timeOfDay || "all_day").trim().toLowerCase();
  const todLabel = todLabels[todKey] || "All Day";
  const effectiveOccasion =
    !occasion && (todKey === "night" || todKey === "evening")
      ? "Evening / Night Out"
      : occasion;

  const [inferredForm] = inferOccasionTarget(effectiveOccasion);
  const normTf = normalizeTargetFormality(targetFormality);
  const parsedFb = parseRefinementFeedback(refinementFeedback);
  const effectiveTargetForm = Math.max(
    1,
    Math.min(5, (normTf !== null ? normTf : inferredForm) + parsedFb.formality_delta)
  );
  const effFormRounded = Math.round(effectiveTargetForm * 10) / 10;

  if (!wardrobe.length) {
    return {
      outfits: [],
      missing_categories: [...CATEGORIES],
      trend_info: TREND_PROFILES[trend] || TREND_PROFILES.balanced,
      about_me_applied: false,
      used_profile_photo_vision: false,
      used_garment_vision: false,
      visual_item_count: 0,
      visual_sheet_count: 0,
      ai_visual_mode: "",
      cycled_all: false,
      effective_formality: effFormRounded,
      applied_feedback: parsedFb.summary,
      selection_mode: "rules",
      ai_catalog_count: 0,
      ai_catalog_mode: "",
    };
  }

  const safeTemp = safeInt(tempF, 68);
  const safeLimit = Math.max(1, Math.min(10, safeInt(limit, 3)));
  const normWind = normalizeWindMph(windMph);
  const effTemp = effectiveTempF(safeTemp, condition, todKey, normWind);
  const normRef = normalizeReferenceOutfit(referenceOutfit);
  const refCheck = isReferenceOutfitCompatible(normRef, effectiveOccasion, effectiveTargetForm);
  const activeRef = normRef && refCheck.compatible ? normRef : null;
  const refSkippedReason = normRef && !refCheck.compatible ? refCheck.reason : "";
  const excludedSigs = new Set(
    (Array.isArray(excludeSignatures) ? excludeSignatures : [])
      .map((s) => String(s || "").trim())
      .filter(Boolean)
  );
  if (activeRef?.core_signature) excludedSigs.add(activeRef.core_signature);
  const excludedItemIds = new Set(
    [...excludedSigs].flatMap((sig) =>
      sig
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean)
    )
  );
  const ct = resolveComfortThresholds(aboutMe);
  const isWinterHoliday = isWinterHolidayOccasion(effectiveOccasion);

  const { scored, byCat, rankedByCat } = buildScoredOutfitCandidates({
    wardrobe,
    occasion: effectiveOccasion,
    tempF: safeTemp,
    condition,
    trend,
    anchorItemId,
    timeOfDay: todKey,
    excludeItemIds: excludedItemIds,
    targetFormality: normTf,
    refinementFeedback: parsedFb.raw,
    comfortThresholds: ct,
    windMph: normWind,
    referenceOutfit: activeRef,
  });

  const windPromptBit = normWind !== null ? `, Wind=${normWind} mph` : "";
  const tempPromptStr =
    effTemp < safeTemp ? `${safeTemp}F (feels ~${effTemp}F with wind/nighttime chill)` : `${safeTemp}F`;
  const normalizedAbout = normalizeAboutMe(aboutMe);
  const aboutMeText = formatAboutMePromptBlock(normalizedAbout);
  const parsedUserPhoto =
    normalizedAbout.use_photo_for_stylist !== false ? parseDataUrl(userPhotoData) : null;
  const { provider, apiKey } = resolveTextProvider({
    aiProvider,
    geminiApiKey,
    openaiApiKey,
    claudeApiKey,
  });
  const hasPhotoVision = Boolean(
    apiKey &&
      wardrobe.length &&
      parsedUserPhoto?.data &&
      normalizedAbout.use_photo_for_stylist !== false
  );

  const picked = [];
  const seenCores = new Set();
  const usedBottoms = new Set();
  const usedTopKeys = new Set();
  const pickedSigs = new Set();
  let aiWarning = null;
  let aiSourceUsed = null;
  let aiCatalogCount = 0;
  let aiCatalogMode = "";

  const safeRound = Math.max(1, Math.min(2, safeInt(visualRound, 1)));
  const validIds = new Set(
    wardrobe.filter((it) => it && typeof it === "object" && String(it.id || "").trim()).map((it) => String(it.id).trim())
  );
  const parsedSheets = sanitizeVisualSheets(visualSheets);
  const tagMap = sanitizeVisualItemMap(visualItemMap, validIds);
  const hasGarmentVision = Boolean(apiKey && wardrobe.length && parsedSheets.length > 0);

  if (apiKey) {
    const restrictCandidates = new Set();
    if (Array.isArray(shortlistItemIds)) {
      for (const sid of shortlistItemIds) {
        const s = String(sid || "").trim();
        if (validIds.has(s)) restrictCandidates.add(s);
      }
    }
    for (const tid of Object.keys(tagMap)) {
      if (validIds.has(tid)) restrictCandidates.add(tid);
    }
    if (anchorItemId && validIds.has(String(anchorItemId).trim())) {
      restrictCandidates.add(String(anchorItemId).trim());
    }
    let restrictIdsToUse = null;
    if (restrictCandidates.size > 0) {
      const byIdCheck = new Map(wardrobe.filter((it) => it && it.id).map((it) => [String(it.id).trim(), it]));
      const rItems = [...restrictCandidates].map((rid) => byIdCheck.get(rid)).filter(Boolean);
      const canComplete =
        rItems.some((it) => it.category === "dresses") ||
        (rItems.some(isBaseCapableTop) && rItems.some((it) => it.category === "bottoms"));
      if (canComplete) restrictIdsToUse = restrictCandidates;
    }

    const catalog = buildAiWardrobeCatalog(
      wardrobe,
      rankedByCat,
      anchorItemId,
      AI_CATALOG_FULL_LIMIT,
      restrictIdsToUse,
      hasGarmentVision ? tagMap : null
    );
    aiCatalogCount = catalog.lines.length;
    aiCatalogMode = catalog.mode;
    const shownIds = restrictIdsToUse ? new Set(restrictIdsToUse) : new Set(Object.keys(tagMap));
    const unseenLines = [];
    if (hasGarmentVision && allowMoreItems && safeRound < 2 && shownIds.size > 0) {
      for (const c of CATEGORIES) {
        for (const it of rankedByCat[c] || []) {
          const iid = String(it?.id || "").trim();
          if (!iid || shownIds.has(iid)) continue;
          const role = c === "tops" ? inferTopLayerRole(it) : "-";
          unseenLines.push(`${iid}|${c}|${it.subcategory || ""}|${it.primary_color || ""}|role=${role}`);
          if (unseenLines.length >= 40) break;
        }
        if (unseenLines.length >= 40) break;
      }
    }
    const canRequestMore = Boolean(hasGarmentVision && allowMoreItems && safeRound < 2 && unseenLines.length > 0);
    const trendObj = TREND_PROFILES[trend] || TREND_PROFILES.balanced;
    const formalityClause =
      normTf !== null
        ? `FormalityTarget=${effFormRounded.toFixed(1)}/5 (user slider: ${normTf.toFixed(1)}/5)`
        : `FormalityTarget=${effFormRounded.toFixed(1)}/5`;
    const anchorClause = anchorItemId
      ? `AnchorItemID='${anchorItemId}' (MUST appear in every outfit).\n`
      : "";
    const refBlock = formatReferenceOutfitPromptBlock(activeRef, false);
    const excludeClause = excludedSigs.size
      ? `PreviouslyShownCoreSignatures=${JSON.stringify([...excludedSigs].sort().slice(0, 15))} (avoid repeating these exact core combinations unless no other wearable options exist).\n`
      : "";
    let imageMappingBlock = "";
    if (hasGarmentVision && hasPhotoVision) {
      imageMappingBlock =
        `Attached images: Image 1 is the user's optional reference photo (use strictly for constructive ` +
        `skin-tone harmony, neckline balance, and drape — never comment negatively on appearance). ` +
        `Images 2-${1 + parsedSheets.length} are labeled garment contact sheets showing actual photos ` +
        `for WardrobeCatalog items tagged img=#01..#NN.\n`;
    } else if (hasGarmentVision) {
      imageMappingBlock =
        `Attached images: Images 1-${parsedSheets.length} are labeled garment contact sheets showing ` +
        `actual photos for WardrobeCatalog items tagged img=#01..#NN.\n`;
    } else if (hasPhotoVision) {
      imageMappingBlock =
        "An optional reference photo of the user is attached — use it strictly as constructive visual context " +
        "for flattering skin-tone harmony, collar/neckline balance, and silhouette/drape choices " +
        "(never comment negatively on appearance).\n";
    }
    const rule6Visual = hasGarmentVision
      ? "Inspect the attached labeled garment contact sheet photos (#01..#NN matching each catalog row's img=#XX tag) for actual collar/neck height, full-zip stand collars, hoods, bulk, drape, prints, and true colors before pairing pieces. "
      : "";
    const openingLine = hasGarmentVision
      ? `You are a world-class, editorial personal fashion stylist completing visual curation (Turn ${safeRound + 1}) of a multi-turn outfit-building session. Apply expert judgment in real-world thermal comfort, intentional silhouette and proportion balance, fabric weight, color harmony, and neckline pairing. The WardrobeCatalog below is the shortlist prepared specifically for building ${safeLimit} distinct, complete, wearable outfits from the user's real wardrobe.\n`
      : `You are a world-class, editorial personal fashion stylist curating ${safeLimit} distinct, complete, wearable outfits DIRECTLY from the user's real wardrobe catalog below.\n`;
    const recCold = ct.cold_layer_cut;
    const recDeepCold = ct.deep_cold_cut;
    const recHot = ct.hot_cut;
    const recShortsCut = ct.shorts_cut;
    const recDisqShorts = ct.disqualify_shorts_cut;
    const standaloneHoodieFloor = Math.max(42, recDeepCold - 4);
    const moreItemsRule = canRequestMore
      ? "7. REQUEST MORE / DIFFERENT PIECES IF SHORTLIST FALLS SHORT: If after visually inspecting the attached photos some or ALL of the shortlisted pieces do NOT work well together (clashing collars/hoods, bulky silhouettes, wrong drape/vibe, or not enough strong matches), do NOT force weak outfits. Set need_more_items=true, list the weak or clashing IDs in reject_item_ids, optionally pick exact replacement IDs from OtherAvailableClosetIDs in requested_item_ids, and write 1 short sentence in request_reason explaining what didn't work and what you want instead.\n"
      : "";
    const moreItemsBlock = canRequestMore
      ? `OtherAvailableClosetIDs (${unseenLines.length} unseen items not pictured yet — request replacements from here if needed):\n${unseenLines.join("\n")}\n`
      : "";
    const jsonSchema = canRequestMore
      ? '{"need_more_items":false,"reject_item_ids":[],"requested_item_ids":[],"request_reason":"","outfits":[{"item_ids":["exact-id-1","exact-id-2"],"base_top_id":"","midlayer_top_id":"","stylist_note":"2 crisp practical sentences explaining why these exact pieces work together for the weather, occasion, and vibe."}]}'
      : '{"outfits":[{"item_ids":["exact-id-1","exact-id-2"],"base_top_id":"","midlayer_top_id":"","stylist_note":"2 crisp practical sentences explaining why these exact pieces work together for the weather, occasion, and vibe."}]}';
    const prompt =
      openingLine +
      `Context: Occasion='${effectiveOccasion || "Everyday"}', ${formalityClause}, TimeOfDay='${todLabel}', ` +
      `Temp=${tempPromptStr}, Weather=${condition}${windPromptBit}, StyleVibe='${trendObj.label} — ${trendObj.description}'.\n` +
      `ComfortRange: Feels cold below ${recCold}F (add warm midlayers/insulated outerwear; deep cold <=${recDeepCold}F requires real insulation or base+midlayer+shell — never a bare tee under a thin unlined utility/windbreaker jacket alone); feels warm above ${recHot}F (drop extra layers).\n` +
      `StyleVibeDirective: '${trendObj.label}' — ${trendObj.description} TargetColors=[${trendObj.preferred_colors.join(", ")}]; TargetFits=[${trendObj.preferred_fits.join(", ")}]; TargetTags=[${trendObj.preferred_tags.join(", ")}]; StylingCue='{trendObj.tip}'.\n`.replace("{trendObj.tip}", trendObj.tip) +
      (parsedFb.raw
        ? `UserRestyleRequest='${parsedFb.raw}' (HIGH PRIORITY: follow these exact preferences and acknowledge them clearly in each stylist_note).\n`
        : "") +
      refBlock +
      anchorClause +
      excludeClause +
      (aboutMeText ? `${aboutMeText}\n` : "") +
      imageMappingBlock +
      "Strict selection rules:\n" +
      "1. ONLY use exact `id` values present in WardrobeCatalog below. Never invent or modify IDs.\n" +
      `2. Each outfit needs either a dress OR (1-2 tops + 1 bottom), plus shoes if available, optional outerwear (recommended <=${recCold}F or rainy/windy unless a warm Base + Hoodie/Fleece already covers dry ${standaloneHoodieFloor}-${recShortsCut}F weather; avoid >=${recHot}F), and optional 1 accessory. At <=${recDeepCold}F, pair either insulated outerwear (puffer, parka, wool/lined coat) OR a warm midlayer (sweater, hoodie, fleece, flannel) under a thin unlined shell/utility jacket — never a bare tee under a thin windbreaker/utility jacket alone.\n` +
      `3. BASE LAYER REQUIRED, LAYER OPTIONAL: Every non-dress outfit MUST include a base-capable top (role=base, role=both, or role=solo). A role=midlayer top (sweater, hoodie, fleece, cardigan, overshirt, jacket, vest) is OPTIONAL and may ONLY be added as midlayer_top_id layered over a role=base or role=both base_top_id — NEVER as the sole top. Two-top layering is encouraged when Temp<=${recShortsCut}F or for layered vibes (Outdoor & Earth-Tone Layers, Classic Smart & Layered). Never double solo tops, never pair tee+tee or sweater+sweater, and never assign a midlayer/jacket/coat as base_top_id.\n` +
      `4. Respect weather, ComfortRange & formality: avoid shorts, open sandals, or sleeveless tops in cold (<=${recDisqShorts}F), rainy/snowy, or formal/holiday (formality>=3) settings when better pieces exist. Avoid stiff collared dress shirts when formality<=2.5 or requested.\n` +
      `5. HONOR StyleVibeDirective & DIVERSIFY PALETTES: Actively prioritize WardrobeCatalog pieces matching StyleVibeDirective's TargetColors, TargetFits, TargetTags, and layering cues whenever available. Do NOT default to plain black/white/grey basics across all outfits unless Minimalist & Polished is selected or the closet lacks matching pieces. Vary color palettes and distinct pieces across the ${safeLimit} outfits, and explain in each stylist_note how the outfit delivers the weather, occasion, and chosen StyleVibe.\n` +
      `6. COLLAR, HOOD & SILHOUETTE COMPATIBILITY: ${rule6Visual}` +
      `A Base + Hoodie (or warm sweater/fleece) may stand alone WITHOUT an extra jacket in dry ${standaloneHoodieFloor}-${recShortsCut}F weather. ` +
      "Roomy/open coats or relaxed jackets (overcoats, chore/field jackets, denim jackets, parkas) MAY layer over hoodies when the neckline sits cleanly, " +
      "but NEVER stack a fitted high-neck, stand-collar, funnel-neck, or tight full-zip jacket over a hoodie when the collar and hood clash. " +
      "Also aim for clean neckline/collar harmony — avoid awkwardly stacking two competing structured collars (such as a collared button-up under a high-neck, zip-collar, or bulky shawl-collar layer) unless the neckline visibly frames cleanly.\n" +
      moreItemsRule +
      `WardrobeCatalog (${aiCatalogCount} items, mode=${aiCatalogMode}):\n` +
      catalog.lines.join("\n") +
      "\n" +
      moreItemsBlock +
      "Return ONLY valid JSON:\n" +
      jsonSchema;

    let aiRes;
    if (hasPhotoVision && hasGarmentVision) {
      aiRes = await callAiWithError(
        provider,
        apiKey,
        prompt,
        parsedUserPhoto.data,
        normalizeImageMime(parsedUserPhoto.mimeType),
        { timeoutMs: 28000, extraImages: parsedSheets }
      );
    } else if (hasGarmentVision) {
      aiRes = await callAiWithError(
        provider,
        apiKey,
        prompt,
        parsedSheets[0][0],
        normalizeImageMime(parsedSheets[0][1]),
        { timeoutMs: 28000, extraImages: parsedSheets.length > 1 ? parsedSheets.slice(1) : null }
      );
    } else if (hasPhotoVision) {
      aiRes = await callAiWithError(
        provider,
        apiKey,
        prompt,
        parsedUserPhoto.data,
        normalizeImageMime(parsedUserPhoto.mimeType),
        { timeoutMs: 24000 }
      );
    } else {
      aiRes = await callAiWithError(provider, apiKey, prompt, undefined, undefined, { timeoutMs: 20000 });
    }

    if (canRequestMore && aiRes.data && Boolean(aiRes.data.need_more_items)) {
      const rawRej = Array.isArray(aiRes.data.reject_item_ids) ? aiRes.data.reject_item_ids : [];
      const rejectIds = [];
      for (const rid of rawRej) {
        const s = String(rid || "").trim();
        if (validIds.has(s) && !rejectIds.includes(s)) rejectIds.push(s);
      }
      const rejSet = new Set(rejectIds);
      const rawReq = Array.isArray(aiRes.data.requested_item_ids) ? aiRes.data.requested_item_ids : [];
      const requestedIds = [];
      for (const rid of rawReq) {
        const s = String(rid || "").trim();
        if (validIds.has(s) && !shownIds.has(s) && !rejSet.has(s) && !requestedIds.includes(s)) {
          requestedIds.push(s);
          if (requestedIds.length >= AI_SHORTLIST_DEFAULT_MAX) break;
        }
      }
      const reqReason = String(aiRes.data.request_reason || "").trim().slice(0, 240);
      const missing = ["tops", "bottoms", "shoes"].filter((c) => !byCat[c].length && !byCat.dresses.length);
      return {
        outfits: [],
        need_more_items: true,
        request_reason: reqReason || "Requesting fresh closet options after visual inspection.",
        reject_item_ids: rejectIds,
        requested_item_ids: requestedIds,
        visual_round: safeRound,
        missing_categories: missing,
        trend_info: TREND_PROFILES[trend] || TREND_PROFILES.balanced,
        about_me_applied: Boolean(aboutMeText || hasPhotoVision),
        used_profile_photo_vision: false,
        used_garment_vision: true,
        visual_item_count: Object.keys(tagMap).length,
        visual_sheet_count: parsedSheets.length,
        ai_visual_mode: "multi_turn_sheets",
        cycled_all: false,
        effective_formality: effFormRounded,
        applied_feedback: parsedFb.summary,
        selection_mode: "ai",
        ai_catalog_count: aiCatalogCount,
        ai_catalog_mode: aiCatalogMode,
        ai_source: provider,
      };
    }

    if (aiRes.data && Array.isArray(aiRes.data.outfits)) {
      const aiPicked = validateAndScoreAiOutfits(aiRes.data.outfits, {
        wardrobe,
        tempF: safeTemp,
        effTemp,
        condition,
        timeOfDay: todKey,
        occasion: effectiveOccasion,
        trend,
        normTf,
        effectiveTargetForm,
        parsedFb,
        anchorId: anchorItemId,
        isWinterHoliday,
        byCat,
        rankedByCat,
        limit: safeLimit,
        comfortThresholds: ct,
        windMph: normWind,
        referenceOutfit: activeRef,
      });
      if (aiPicked.length) {
        aiSourceUsed = provider;
        for (const entry of aiPicked) {
          const csig = entry.core_signature || outfitCoreSignature(entry.items);
          const fsig = entry.item_ids.join(",");
          seenCores.add(csig);
          pickedSigs.add(fsig);
          const bId = entry.items.find((i) => i.category === "bottoms")?.id || "";
          const tKey = entry.items
            .filter((i) => i.category === "tops")
            .map((i) => i.id)
            .sort()
            .join("+");
          if (bId) usedBottoms.add(bId);
          if (tKey) usedTopKeys.add(tKey);
          picked.push(entry);
        }
      } else {
        aiWarning = aiRes.error || "AI did not return valid owned outfit combinations.";
      }
    } else if (aiRes.error) {
      aiWarning = aiRes.error;
    }
  }

  let cycledAll = false;
  if (picked.length < safeLimit) {
    for (const entry of scored) {
      const coreSig = entry.core_signature || outfitCoreSignature(entry.items);
      const fullSig = entry.item_ids.join(",");
      if (excludedSigs.has(coreSig) || seenCores.has(coreSig)) continue;
      const bottomId = entry.items.find((i) => i.category === "bottoms")?.id || "";
      const topKey = entry.items
        .filter((i) => i.category === "tops")
        .map((i) => i.id)
        .sort()
        .join("+");
      if (bottomId && usedBottoms.has(bottomId)) continue;
      if (topKey && usedTopKeys.has(topKey)) continue;
      seenCores.add(coreSig);
      pickedSigs.add(fullSig);
      if (bottomId) usedBottoms.add(bottomId);
      if (topKey) usedTopKeys.add(topKey);
      entry.selection_source = "rules";
      entry.swap_options = buildSwapOptions(entry.items, byCat, rankedByCat);
      picked.push(entry);
      if (picked.length >= safeLimit) break;
    }

    if (picked.length < safeLimit) {
      for (const entry of scored) {
        const coreSig = entry.core_signature || outfitCoreSignature(entry.items);
        const fullSig = entry.item_ids.join(",");
        if (excludedSigs.has(coreSig) || seenCores.has(coreSig) || pickedSigs.has(fullSig)) continue;
        seenCores.add(coreSig);
        pickedSigs.add(fullSig);
        entry.selection_source = "rules";
        entry.swap_options = buildSwapOptions(entry.items, byCat, rankedByCat);
        picked.push(entry);
        if (picked.length >= safeLimit) break;
      }
    }

    const isLayeredEntry = (entry) => entry.items.filter((i) => i.category === "tops").length >= 2;
    if (!aiSourceUsed && effTemp <= ct.shorts_cut && picked.length > 0 && !picked.some(isLayeredEntry)) {
      const topScore = picked[0].score;
      const layeredPool = scored.filter((entry) => {
        if (!isLayeredEntry(entry)) return false;
        const coreSig = entry.core_signature || outfitCoreSignature(entry.items);
        if (excludedSigs.has(coreSig) || seenCores.has(coreSig)) return false;
        return topScore - entry.score <= 5;
      });
      if (layeredPool.length) {
        const priorBottoms = new Set(
          picked
            .slice(0, -1)
            .map((p) => p.items.find((i) => i.category === "bottoms")?.id || "")
            .filter(Boolean)
        );
        const chosenLayered =
          layeredPool.find((entry) => {
            const bId = entry.items.find((i) => i.category === "bottoms")?.id || "";
            return bId && !priorBottoms.has(bId);
          }) || layeredPool[0];
        const chosenSig = chosenLayered.core_signature || outfitCoreSignature(chosenLayered.items);
        const chosenFullSig = chosenLayered.item_ids.join(",");
        const replaced = picked[picked.length - 1];
        const replacedSig = replaced.core_signature || outfitCoreSignature(replaced.items);
        const replacedFullSig = replaced.item_ids.join(",");
        seenCores.delete(replacedSig);
        pickedSigs.delete(replacedFullSig);
        seenCores.add(chosenSig);
        pickedSigs.add(chosenFullSig);
        chosenLayered.selection_source = "rules";
        chosenLayered.swap_options = buildSwapOptions(chosenLayered.items, byCat, rankedByCat);
        picked[picked.length - 1] = chosenLayered;
      }
    }

    if (picked.length < safeLimit && excludedSigs.size > 0) cycledAll = true;
    if (picked.length < safeLimit) {
      for (const entry of scored) {
        const coreSig = entry.core_signature || outfitCoreSignature(entry.items);
        if (seenCores.has(coreSig) && scored.length > safeLimit * 2) continue;
        const fullSig = entry.item_ids.join(",");
        if (pickedSigs.has(fullSig)) continue;
        seenCores.add(coreSig);
        pickedSigs.add(fullSig);
        entry.selection_source = "rules";
        entry.swap_options = buildSwapOptions(entry.items, byCat, rankedByCat);
        picked.push(entry);
        if (picked.length >= safeLimit) break;
      }
    }
    if (picked.length < safeLimit) {
      for (const entry of scored) {
        const fullSig = entry.item_ids.join(",");
        if (!pickedSigs.has(fullSig)) {
          entry.selection_source = "rules";
          entry.swap_options = buildSwapOptions(entry.items, byCat, rankedByCat);
          picked.push(entry);
          pickedSigs.add(fullSig);
        }
        if (picked.length >= safeLimit) break;
      }
    }
  }

  picked.forEach((o, idx) => {
    if (!o.selection_source) o.selection_source = "rules";
    if (!o.stylist_note) {
      const piecesStr = o.items.slice(0, 3).map((i) => i.name).join(" + ");
      o.stylist_note = `${o.harmony_type}: ${piecesStr} balances color, ${todLabel.toLowerCase()} ${safeTemp}°F comfort, and ${(TREND_PROFILES[trend] || TREND_PROFILES.balanced).label} proportions.`;
    }
    o.rank = idx + 1;
  });

  const aiCount = picked.filter((o) => o.selection_source === "ai").length;
  const selectionMode =
    aiCount === picked.length && aiCount > 0 ? "ai" : aiCount > 0 ? "hybrid" : "rules";

  const missing = ["tops", "bottoms", "shoes"].filter((c) => !byCat[c].length && !byCat.dresses.length);
  return {
    outfits: picked,
    missing_categories: missing,
    trend_info: TREND_PROFILES[trend] || TREND_PROFILES["balanced"],
    about_me_applied: Boolean(aboutMeText || hasPhotoVision),
    used_profile_photo_vision: Boolean(hasPhotoVision && aiSourceUsed),
    used_garment_vision: Boolean(hasGarmentVision && aiSourceUsed),
    visual_item_count: hasGarmentVision ? Object.keys(tagMap).length : 0,
    visual_sheet_count: hasGarmentVision ? parsedSheets.length : 0,
    ai_visual_mode: hasGarmentVision && aiSourceUsed ? "multi_turn_sheets" : "",
    cycled_all: cycledAll,
    effective_formality: effFormRounded,
    applied_feedback: parsedFb.summary,
    selection_mode: selectionMode,
    ai_catalog_count: aiCatalogCount,
    ai_catalog_mode: aiCatalogMode,
    effective_temp_f: effTemp,
    wind_mph: normWind,
    reference_outfit_applied: Boolean(activeRef),
    ...(refSkippedReason ? { reference_outfit_skipped_reason: refSkippedReason } : {}),
    ...(aiSourceUsed ? { ai_source: aiSourceUsed } : {}),
    ...(aiWarning ? { ai_warning: aiWarning } : {}),
  };
}

/**
 * Generate a single AI editorial lookbook concept and optional generated lookbook image.
 * @param {object} [params={}] - Lookbook generation parameters and API keys.
 * @param {string} [params.gender="female"] - Model gender (`female` or `male`).
 * @param {string} [params.category="all"] - Aesthetic category filter.
 * @param {string} [params.stylePrompt=""] - Optional free-text style inspiration.
 * @param {string} [params.modelPhotoData=""] - Optional user reference model photo data URL.
 * @param {string} [params.geminiApiKey=""] - Gemini key for concept generation (and images if `geminiImageApiKey` omitted).
 * @param {string} [params.aiProvider=""] - Preferred text/vision provider.
 * @param {string} [params.imageProvider=""] - Preferred image provider.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @param {string} [params.claudeApiKey=""] - Claude API key.
 * @param {string|undefined} [params.geminiImageApiKey=undefined] - Separate Gemini paid key for image generation.
 * @param {Record<string, any>|null} [params.aboutMe=null] - Optional About Me styling profile.
 * @returns {Promise<Record<string, any>>} Generated lookbook entry with image URL and metadata.
 */
export async function generateExploreLook({
  gender = "female",
  category = "all",
  stylePrompt = "",
  modelPhotoData = "",
  geminiApiKey = "",
  aiProvider = "",
  imageProvider = "",
  openaiApiKey = "",
  claudeApiKey = "",
  geminiImageApiKey = undefined,
  aboutMe = null,
}) {
  const { provider: txtProvider, apiKey: txtKey } = resolveTextProvider({
    aiProvider,
    geminiApiKey,
    openaiApiKey,
    claudeApiKey,
  });
  if (!txtKey) {
    throw new Error("Add a Gemini, ChatGPT (OpenAI), or Claude API key in Settings to generate new AI Explore looks.");
  }

  const cleanGender = gender === "male" ? "male" : "female";
  const trendKeys = Object.keys(TREND_PROFILES);
  const aboutParts = aboutMeProfileParts(aboutMe);
  const aboutMeText = formatAboutMePromptBlock(aboutMe);
  const prompt =
    "You are an editorial fashion director. Invent ONE fresh, cohesive outfit lookbook concept for a " +
    `${cleanGender} model${stylePrompt ? ` inspired by "${stylePrompt}"` : ""}${category && category !== "all" ? ` in the "${category}" aesthetic` : ""}.\n` +
    `Use one of these trendKey values: ${trendKeys.join(", ")}.\n` +
    (aboutMeText ? `${aboutMeText}\n` : "") +
    "Return ONLY valid JSON with these exact keys:\n" +
    "{\n" +
    '  "title": "concise editorial look title",\n' +
    '  "category": "minimal | casual | editorial | utility",\n' +
    '  "trendKey": "one of the trendKey values",\n' +
    '  "occasion": "short occasion label",\n' +
    '  "weatherLabel": "e.g. Crisp Autumn (58°F)",\n' +
    '  "pieces": [\n' +
    '    {"slot": "Outer", "type": "coat", "name": "item name", "colorName": "Color", "hex": "#HEX"},\n' +
    '    {"slot": "Top", "type": "top", "name": "item name", "colorName": "Color", "hex": "#HEX"},\n' +
    '    {"slot": "Bottom", "type": "bottom", "name": "item name", "colorName": "Color", "hex": "#HEX"},\n' +
    '    {"slot": "Shoes", "type": "shoes", "name": "item name", "colorName": "Color", "hex": "#HEX"}\n' +
    "  ],\n" +
    '  "palette": [\n' +
    '    {"name": "Color 1", "hex": "#HEX", "pct": 60},\n' +
    '    {"name": "Color 2", "hex": "#HEX", "pct": 30},\n' +
    '    {"name": "Color 3", "hex": "#HEX", "pct": 10}\n' +
    "  ],\n" +
    '  "explanation": {\n' +
    '    "aesthetic": "1 sentence on the style",\n' +
    '    "proportion": "1 sentence on silhouette & proportion",\n' +
    '    "colorTheory": "1 sentence on 60-30-10 color harmony"\n' +
    "  }\n" +
    "}";

  const conceptRes = await callAiWithError(txtProvider, txtKey, prompt);
  const concept = conceptRes.data;
  if (!concept || !concept.title) {
    throw new Error(conceptRes.error || "Could not generate lookbook concept. Please check your AI API key in Settings.");
  }

  const trendKey = TREND_PROFILES[concept.trendKey] ? concept.trendKey : "balanced";
  const piecesDesc = (Array.isArray(concept.pieces) ? concept.pieces : [])
    .map((p) => `${p.colorName || ""} ${p.name || ""}`.trim())
    .filter(Boolean)
    .join(", ");

  const hasRefPhoto = Boolean(String(modelPhotoData || "").trim());
  const aboutImgCue = aboutParts.length
    ? ` Keep flattering fit, drape, and color harmony without overriding likeness (${aboutParts.join("; ")}).`
    : "";
  const imgPrompt = hasRefPhoto
    ? `Using the person in the provided reference photo as the model (preserving their face, likeness, hair, and build), generate a full-body editorial fashion lookbook photograph of this exact person wearing: ${piecesDesc}.${aboutImgCue} Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks.`
    : `Full-body editorial fashion lookbook photograph of a stylish ${cleanGender} model wearing: ${piecesDesc}.${aboutImgCue} Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks.`;
  const effImgGeminiKey = geminiImageApiKey === undefined ? geminiApiKey : geminiImageApiKey;
  const { provider: imgProvider, apiKey: imgKey } = resolveImageProvider({
    imageProvider,
    aiProvider,
    geminiApiKey: effImgGeminiKey,
    openaiApiKey,
  });
  const imgRes = imgKey
    ? await callAiImageWithError(imgProvider, imgKey, imgPrompt, modelPhotoData, 45000)
    : {
        imageUrl: null,
        model: null,
        error:
          txtProvider === "claude"
            ? CLAUDE_NO_IMAGE_ERROR
            : "Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate custom lookbook photos.",
      };
  const generatedImage = imgRes.imageUrl;

  const fallbackSlug =
    trendKey === "balanced" ? "editorial-balanced" : trendKey === "90s-relaxed" ? "90s-heritage" : trendKey;

  return {
    id: `exp-ai-${Date.now()}`,
    title: String(concept.title),
    category: ["minimal", "casual", "editorial", "utility"].includes(concept.category)
      ? concept.category
      : "editorial",
    trendKey,
    trendLabel: TREND_PROFILES[trendKey].label,
    occasion: String(concept.occasion || "Everyday Editorial"),
    weatherLabel: String(concept.weatherLabel || "Mild (64°F)"),
    pieces: Array.isArray(concept.pieces) ? concept.pieces.slice(0, 4) : [],
    palette: Array.isArray(concept.palette) ? concept.palette.slice(0, 3) : [],
    explanation: concept.explanation || {
      aesthetic: TREND_PROFILES[trendKey].description,
      proportion: TREND_PROFILES[trendKey].tip,
      colorTheory: "Balanced 60-30-10 neutral and accent harmony.",
    },
    imageUrl: generatedImage || `/explore/${cleanGender}/${fallbackSlug}.jpg`,
    imageGeneratedByUserKey: Boolean(generatedImage),
    conceptProvider: txtProvider,
    imageProvider: generatedImage ? imgProvider : null,
    ...(generatedImage
      ? {}
      : { image_warning: imgRes.error || "Could not generate AI image; showing reference lookbook photo." }),
  };
}

/**
 * Generate a 10-look weekly trend showcase using Gemini (rendering images for the top 4 looks).
 * @param {object} [params={}] - Weekly lookbook options.
 * @param {string} [params.gender="female"] - Model gender (`female` or `male`).
 * @param {string} [params.modelPhotoData=""] - Optional user reference model photo data URL.
 * @param {string} [params.geminiApiKey=""] - User Gemini API key.
 * @param {Record<string, any>} [params.env={}] - Cloudflare Worker environment bindings.
 * @returns {Promise<Array<Record<string, any>>>} Array of up to 10 curated weekly trend looks.
 */
export async function generateWeeklyExploreLooks({
  gender = "female",
  modelPhotoData = "",
  geminiApiKey = "",
  env = {},
}) {
  const hasUserPhoto = Boolean(String(modelPhotoData || "").trim());
  // Weekly trends without a user photo use the website/owner's Gemini AI;
  // when a user provides their own photo, strictly use the user's own Gemini quota.
  const apiKey = hasUserPhoto
    ? String(geminiApiKey || "").trim()
    : String(env.GEMINI_API_KEY || geminiApiKey || "").trim();
  if (!apiKey) {
    throw new Error(
      hasUserPhoto
        ? "Add your own free Gemini API key in Settings to generate AI lookbook images with your own photo."
        : "Website owner GEMINI_API_KEY is not configured yet for live weekly AI generation."
    );
  }

  const cleanGender = gender === "male" ? "male" : "female";
  const trendKeys = Object.keys(TREND_PROFILES);
  const prompt =
    `You are an editorial fashion director curating 10 fresh, distinct weekly fashion trend looks for a ${cleanGender} model.\n` +
    `Distribute across categories (minimal, casual, editorial, utility) and use trendKey values from: ${trendKeys.join(", ")}.\n` +
    'Return ONLY valid JSON: {"looks": [ ...10 objects, each with title, category, trendKey, occasion, weatherLabel, pieces (4 items with slot, type, name, colorName, hex), palette (3 items with name, hex, pct summing to 100), explanation ({aesthetic, proportion, colorTheory}) ]}';

  const res = await callGemini(apiKey, prompt);
  const rawLooks = Array.isArray(res?.looks) ? res.looks.slice(0, 10) : [];
  if (!rawLooks.length) {
    throw new Error("Could not generate weekly trends. Please verify your Gemini API key in Settings.");
  }

  const looks = [];
  for (let i = 0; i < rawLooks.length; i++) {
    const c = rawLooks[i] || {};
    const trendKey = TREND_PROFILES[c.trendKey] ? c.trendKey : "balanced";
    const fallbackSlug =
      trendKey === "balanced" ? "editorial-balanced" : trendKey === "90s-relaxed" ? "90s-heritage" : trendKey;
    const pieces = Array.isArray(c.pieces) ? c.pieces.slice(0, 4) : [];
    const piecesDesc = pieces.map((p) => `${p.colorName || ""} ${p.name || ""}`.trim()).filter(Boolean).join(", ");
    let generatedImage = null;
    if (i < 4) {
      const hasRef = Boolean(String(modelPhotoData || "").trim());
      const imgPrompt = hasRef
        ? `Using the person in the provided reference photo as the model (preserving their face, likeness, hair, and build), generate a full-body editorial fashion lookbook photograph of this exact person wearing: ${piecesDesc}. Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks.`
        : `Full-body editorial fashion lookbook photograph of a stylish ${cleanGender} model wearing: ${piecesDesc}. Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks.`;
      generatedImage = await callGeminiImage(apiKey, imgPrompt, modelPhotoData);
    }
    looks.push({
      id: `exp-wk-${Date.now()}-${i}`,
      title: String(c.title || `Weekly Trend #${i + 1}`),
      category: ["minimal", "casual", "editorial", "utility"].includes(c.category) ? c.category : "editorial",
      trendKey,
      trendLabel: TREND_PROFILES[trendKey].label,
      occasion: String(c.occasion || "Everyday Editorial"),
      weatherLabel: String(c.weatherLabel || "Mild (64°F)"),
      pieces,
      palette: Array.isArray(c.palette) ? c.palette.slice(0, 3) : [],
      explanation: c.explanation || {
        aesthetic: TREND_PROFILES[trendKey].description,
        proportion: TREND_PROFILES[trendKey].tip,
        colorTheory: "Balanced 60-30-10 neutral and accent harmony.",
      },
      imageUrl: generatedImage || `/explore/${cleanGender}/${fallbackSlug}.jpg`,
      imageGeneratedByUserKey: Boolean(generatedImage),
    });
  }
  return looks;
}

/**
 * Validate whether an uploaded photo clearly shows a person suitable for Virtual Try-On.
 * Uses AI Vision when a key is provided, falling back to local pixel statistics otherwise.
 * @param {object} [params={}] - Validation input and optional AI keys.
 * @param {string} [params.imageData=""] - Uploaded photo data URL.
 * @param {string} [params.geminiApiKey=""] - Gemini API key.
 * @param {string} [params.aiProvider=""] - Preferred AI provider.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @param {string} [params.claudeApiKey=""] - Claude API key.
 * @param {Record<string, any>|null} [params.stats=null] - Client-computed photo heuristics (`width`, `height`, `uniqueBuckets`, `skinRatio`).
 * @returns {Promise<{valid: boolean, source?: string, reason: string}>} Validation result.
 */
export async function validatePersonPhoto({
  imageData = "",
  geminiApiKey = "",
  aiProvider = "",
  openaiApiKey = "",
  claudeApiKey = "",
  stats = null,
}) {
  const parsed = parseDataUrl(imageData);
  if (!parsed?.data) {
    return { valid: false, reason: "Invalid or empty image file." };
  }
  const { provider, apiKey } = resolveTextProvider({
    aiProvider,
    geminiApiKey,
    openaiApiKey,
    claudeApiKey,
  });
  if (apiKey) {
    const prompt =
      "Inspect this image. Determine if it clearly shows a real or illustrated PERSON (human) whose face/body can be used as a fashion model reference to generate an outfit lookbook photo.\n" +
      'Return ONLY JSON: {"is_person": true/false, "usable": true/false, "reason": "short 1-sentence explanation"}';
    const res = await callAiWithError(provider, apiKey, prompt, parsed.data, parsed.mimeType, { timeoutMs: 15000 });
    if (res.data) {
      const ok = Boolean(res.data.is_person && res.data.usable);
      return {
        valid: ok,
        source: provider,
        reason: ok
          ? "Person verified for trend try-on."
          : String(res.data.reason || "No clear person detected in this photo. Please upload a photo of a person."),
      };
    }
  }

  // Local heuristic check when no Gemini key is present
  if (stats && typeof stats === "object") {
    const w = Number(stats.width || 0);
    const h = Number(stats.height || 0);
    const uniqueBuckets = Number(stats.uniqueBuckets || 0);
    const skinRatio = Number(stats.skinRatio || 0);
    if (w < 150 || h < 150) {
      return {
        valid: false,
        source: "local",
        reason: "Photo is too small. Please upload a clearer photo of a person (at least 150×150).",
      };
    }
    if (uniqueBuckets < 12) {
      return {
        valid: false,
        source: "local",
        reason: "This looks like a flat or blank graphic rather than a photo of a person.",
      };
    }
    if (skinRatio < 0.015) {
      return {
        valid: false,
        source: "local",
        reason: "Could not detect a person in this photo. Please upload a clear photo of a person.",
      };
    }
  }
  return { valid: true, source: "local", reason: "Photo looks valid for trend try-on." };
}

/**
 * Generate a Virtual Try-On image of the user wearing a curated Explore trend look.
 * @param {object} [params={}] - Try-on inputs and image-provider API keys.
 * @param {string} [params.title=""] - Look title.
 * @param {Array<Record<string, any>>} [params.pieces=[]] - Pieces composing the trend look.
 * @param {string} [params.modelPhotoData=""] - Reference person photo data URL.
 * @param {string} [params.geminiApiKey=""] - Gemini API key.
 * @param {string} [params.aiProvider=""] - Preferred AI provider.
 * @param {string} [params.imageProvider=""] - Preferred image provider.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @param {string} [params.claudeApiKey=""] - Claude API key.
 * @returns {Promise<{imageUrl: string, provider: string}>} Generated try-on image URL and provider.
 */
export async function generateTrendTryOn({
  title = "",
  pieces = [],
  modelPhotoData = "",
  geminiApiKey = "",
  aiProvider = "",
  imageProvider = "",
  openaiApiKey = "",
  claudeApiKey = "",
}) {
  const { provider: imgProvider, apiKey: imgKey } = resolveImageProvider({
    imageProvider,
    aiProvider,
    geminiApiKey,
    openaiApiKey,
  });
  if (!imgKey) {
    if (String(claudeApiKey || "").trim()) throw new Error(CLAUDE_NO_IMAGE_ERROR);
    throw new Error("Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate a try-on image with your photo.");
  }
  if (!String(modelPhotoData || "").trim()) {
    throw new Error("Upload a photo of a person first using '+ My Model Photo'.");
  }
  const piecesDesc = (Array.isArray(pieces) ? pieces : [])
    .map((p) => `${p.colorName || ""} ${p.name || ""}`.trim())
    .filter(Boolean)
    .join(", ");
  const prompt =
    `Using the person in the provided reference photo as the model (preserving their face, likeness, hair, and build), ` +
    `generate a full-body editorial fashion lookbook photograph of this exact person wearing the "${title}" outfit: ${piecesDesc}. ` +
    "Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks.";
  const imgRes = await callAiImageWithError(imgProvider, imgKey, prompt, modelPhotoData, 45000);
  if (!imgRes.imageUrl) {
    throw new Error(imgRes.error || "Could not generate try-on image with your API key. Make sure your key has image generation enabled.");
  }
  return { imageUrl: imgRes.imageUrl, provider: imgProvider };
}

/**
 * Format a wardrobe garment object into a descriptive phrase for Virtual Try-On image prompts.
 * @param {Record<string, any>} piece - Wardrobe item or piece descriptor.
 * @returns {string} Concise natural-language garment description.
 */
function formatTryOnPiece(piece) {
  const name = String(piece?.name || "").trim();
  const color = String(piece?.primary_color || piece?.colorName || "").trim();
  const fit = String(piece?.fit || "").trim();
  const fabric = String(piece?.fabric || "").trim();
  const cat = String(piece?.subcategory || piece?.category || piece?.slot || "").trim();
  const nameLow = name.toLowerCase();
  const headParts = [];
  for (const part of [color, fit, fabric]) {
    if (part && !nameLow.includes(part.toLowerCase())) headParts.push(part);
  }
  if (name) headParts.push(name);
  const desc = headParts.join(" ").trim();
  if (cat) return desc ? `${desc} (${cat})` : cat;
  return desc;
}

/**
 * Generate a Virtual Try-On image of the user wearing a specific wardrobe outfit with About Me cues.
 * @param {object} [params={}] - Outfit try-on parameters and image-provider API keys.
 * @param {string} [params.title=""] - Optional outfit title.
 * @param {Array<Record<string, any>>} [params.pieces=[]] - Outfit pieces.
 * @param {string} [params.modelPhotoData=""] - Reference user photo data URL.
 * @param {Record<string, any>|null} [params.aboutMe=null] - Optional About Me profile.
 * @param {string} [params.geminiApiKey=""] - Gemini API key.
 * @param {string} [params.aiProvider=""] - Preferred AI provider.
 * @param {string} [params.imageProvider=""] - Preferred image provider.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @param {string} [params.claudeApiKey=""] - Claude API key.
 * @returns {Promise<{imageUrl: string, provider: string}>} Generated try-on image URL and provider.
 */
export async function generateOutfitTryOn({
  title = "",
  pieces = [],
  modelPhotoData = "",
  aboutMe = null,
  geminiApiKey = "",
  aiProvider = "",
  imageProvider = "",
  openaiApiKey = "",
  claudeApiKey = "",
} = {}) {
  const { provider: imgProvider, apiKey: imgKey } = resolveImageProvider({
    imageProvider,
    aiProvider,
    geminiApiKey,
    openaiApiKey,
  });
  if (!imgKey) {
    if (String(claudeApiKey || "").trim()) throw new Error(CLAUDE_NO_IMAGE_ERROR);
    throw new Error("Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate a try-on image with your photo.");
  }
  if (!String(modelPhotoData || "").trim()) {
    throw new Error("Upload a photo of yourself first in Settings → About Me (or '+ My Model Photo' in Explore).");
  }
  const piecesDesc = (Array.isArray(pieces) ? pieces : [])
    .filter((p) => p && typeof p === "object")
    .map((p) => formatTryOnPiece(p))
    .filter(Boolean)
    .join(", ");
  const aboutParts = aboutMeProfileParts(aboutMe);
  const aboutCue = aboutParts.length
    ? ` Flattering fit & proportion guidance (never alter likeness or skin tone): ${aboutParts.join("; ")}.`
    : "";
  const cleanTitle = String(title || "").trim();
  const titleClause = cleanTitle ? ` ("${cleanTitle}")` : "";
  const prompt =
    "Using the person in the provided reference photo as the model " +
    "(preserving their exact face, likeness, skin tone, hair, and natural build), " +
    `generate a full-body editorial fashion photograph of this exact person wearing the following outfit${titleClause}: ` +
    `${piecesDesc}.${aboutCue} ` +
    "Minimalist clean studio/architectural background, natural soft lighting, crisp garment drape and fabric accuracy, sharp focus, no text or watermarks.";
  const imgRes = await callAiImageWithError(imgProvider, imgKey, prompt, modelPhotoData, 45000);
  if (!imgRes.imageUrl) {
    throw new Error(imgRes.error || "Could not generate try-on image with your API key. Make sure your key has image generation enabled.");
  }
  return { imageUrl: imgRes.imageUrl, provider: imgProvider };
}
