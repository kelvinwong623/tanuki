/* Tanuki — Outfit Stylist engine, piece swap modal, Explore lookbook & weekly trends, saved outfits, and piece ideas. */

import {
  $,
  WARDROBE_PLACEHOLDER_IMG,
  buildLightWardrobe,
  esc,
  inputTempToF,
  state,
  toDisplayTemp,
  toast,
} from "./state.js";
import { api, getActiveImageProvider, getAiPayload, hasEffectiveImageAi, hasEffectiveTextAi } from "./api_and_quota.js";
import { getSafeHttpUrl } from "./calendar_and_shopcheck.js";
import { getAboutMeAiFields, normalizeItemColors } from "./color_and_items.js";
import { buildGarmentContactSheets } from "./image_processing.js";
import { inferTopLayerRole, isTopBaseLayer } from "../wardrobe_utils.js";
import { capFirst, closeModal } from "./item_modal.js";
import { persistSettingsOnly } from "./storage_sync.js";
import { switchView } from "./wardrobe_view.js";

/**
 * Loads available fashion trend presets from `/api/trends` and populates the Stylist trend dropdown.
 * @returns {Promise<void>}
 */
export async function loadTrends() {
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

/**
 * Updates the descriptive helper text below the Stylist trend selector to match the selected trend.
 * @returns {void}
 */
export function updateTrendDesc() {
  const key = $("#trend-select").value;
  const found = state.trends.find((t) => t.key === key);
  $("#trend-desc").textContent = found ? found.description : "";
}

/**
 * Populates the Stylist "Build Around Piece" anchor dropdown with all pieces currently in the user's wardrobe.
 * @returns {void}
 */
export function populateAnchorSelect() {
  const sel = $("#anchor-select");
  const current = sel.value;
  sel.innerHTML =
    `<option value="">Any piece in wardrobe</option>` +
    state.wardrobe
      .map((i) => `<option value="${esc(i.id)}">${esc(i.name)} (${esc(i.primary_color)})</option>`)
      .join("");
  if (current) sel.value = current;
}

/**
 * Resolves the active time-of-day label (`morning`, `afternoon`, `evening`, `night`) from Stylist controls.
 * @returns {string} Active time-of-day identifier.
 */
export function getEffectiveTimeOfDay() {
  const specific = ($("#stylist-specific-time")?.value || "").trim();
  return specific || state.timeOfDay || "all_day";
}

/**
 * Parses an optional manual wind speed string or number into a clamped integer (`0..100`).
 * @param {unknown} val - Raw wind speed input value.
 * @returns {number|null} Clamped wind speed in mph, or `null` when empty or invalid.
 */
function parseOptionalWindMph(val) {
  if (val === null || val === undefined || typeof val === "boolean") return null;
  const s = String(val).trim();
  if (!s) return null;
  const num = Number(s);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

/**
 * Collects the active temperature (°F), condition, wind speed (mph), and time-of-day context from the Stylist weather controls.
 * @returns {{tempF: number, condition: string, windMph: number|null, timeOfDay: string}} Effective Stylist weather payload.
 */
export function getEffectiveStylistWeather() {
  const tod = getEffectiveTimeOfDay();
  const wx = state.stylistWeather;
  let tempF = inputTempToF($("#wx-temp").value);
  let condition = state.weatherCondition || "sunny";
  let windMph = parseOptionalWindMph($("#wx-wind")?.value);

  if (wx && Array.isArray(wx.slots) && wx.slots.length) {
    const byLabel = Object.fromEntries(wx.slots.map((s) => [String(s.label || "").toLowerCase(), s]));
    if (tod === "morning" && byLabel.morning) {
      tempF = byLabel.morning.temp_f;
      condition = byLabel.morning.condition;
      windMph = parseOptionalWindMph(byLabel.morning.wind_mph ?? wx.wind_mph);
    } else if (tod === "afternoon" && byLabel.afternoon) {
      tempF = byLabel.afternoon.temp_f;
      condition = byLabel.afternoon.condition;
      windMph = parseOptionalWindMph(byLabel.afternoon.wind_mph ?? wx.wind_mph);
    } else if ((tod === "night" || tod === "evening") && byLabel.evening) {
      tempF = byLabel.evening.temp_f;
      condition = byLabel.evening.condition;
      windMph = parseOptionalWindMph(byLabel.evening.wind_mph ?? wx.wind_mph);
    } else if (tod === "day") {
      const daySlots = [byLabel.morning, byLabel.afternoon].filter(Boolean);
      if (daySlots.length) {
        tempF = Math.round(daySlots.reduce((sum, s) => sum + Number(s.temp_f || 65), 0) / daySlots.length);
        const rainSlot = daySlots.find((s) => s.condition === "rainy" || s.condition === "snowy");
        condition = rainSlot ? rainSlot.condition : (byLabel.afternoon?.condition || condition);
        const maxDayWind = Math.max(
          ...daySlots.map((s) => parseOptionalWindMph(s.wind_mph) ?? 0),
          parseOptionalWindMph(wx.wind_mph) ?? 0
        );
        windMph = maxDayWind;
      }
    } else {
      const slotWinds = wx.slots.map((s) => parseOptionalWindMph(s.wind_mph) ?? 0);
      const maxAllWind = Math.max(
        parseOptionalWindMph(wx.max_wind_mph) ?? 0,
        parseOptionalWindMph(wx.wind_mph) ?? 0,
        ...slotWinds
      );
      windMph = maxAllWind;
    }
  } else if (wx && wx.wind_mph != null) {
    windMph = parseOptionalWindMph(wx.wind_mph);
  }
  return { tempF, condition, windMph, timeOfDay: tod };
}

const EXPERIENCE_BUCKET_LABELS = {
  formal: "Formal / Special Event",
  work: "Work / Office",
  evening_party: "Date / Evening / Party",
  active_travel: "Active / Travel",
  outdoor: "Outdoor / Commute",
  casual_day: "Casual Daytime",
};

const MAX_STACKED_STYLIST_OUTFITS = 18;

/**
 * Classifies an occasion label (with optional formality fallback) into an experience bucket.
 * Mirrors backend `_experience_bucket` / `experienceBucket` 1:1.
 * @param {string} occasion - Free-text occasion label.
 * @param {number|null} [targetFormality=null] - Optional formality score (1.0-5.0).
 * @returns {string} Canonical experience bucket key.
 */
export function inferClientExperienceBucket(occasion, targetFormality = null) {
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
  if (targetFormality !== null && targetFormality !== undefined && Number.isFinite(Number(targetFormality)) && Number(targetFormality) >= 1) {
    const tf = Number(targetFormality);
    if (tf >= 4.1) return "formal";
    if (tf >= 3.3) return "work";
    if (tf <= 1.5) return "active_travel";
  }
  return "casual_day";
}

/**
 * Checks whether a pinned reference outfit is appropriate for the target occasion and formality.
 * Mirrors backend `_is_reference_outfit_compatible` / `isReferenceOutfitCompatible` 1:1.
 * @param {Record<string, any>|null} refOutfit - Pinned reference outfit payload.
 * @param {string} targetOccasion - Target occasion text.
 * @param {number|null} [targetFormality=null] - Optional explicit target formality (1.0-5.0).
 * @returns {{compatible: boolean, reason: string}} Compatibility flag and skip explanation.
 */
export function isClientReferenceOutfitCompatible(refOutfit, targetOccasion, targetFormality = null) {
  if (!refOutfit) return { compatible: false, reason: "" };
  const refBucket = String(refOutfit.experience_bucket || inferClientExperienceBucket(refOutfit.occasion, refOutfit.avg_formality));
  const effForm =
    targetFormality !== null && targetFormality !== undefined && Number.isFinite(Number(targetFormality)) && Number(targetFormality) >= 1
      ? Number(targetFormality)
      : inferClientOccasionFormality(targetOccasion);
  const targetBucket = inferClientExperienceBucket(targetOccasion, effForm);
  const refForm = Number(refOutfit.avg_formality ?? 2.3);
  const formGap = Math.abs(effForm - refForm);
  if (formGap > 1.25) {
    return {
      compatible: false,
      reason: `Cleared vibe reference "${refOutfit.title || "Liked Look"}" — formality differs too much for this occasion.`,
    };
  }
  let compatible = false;
  if (refBucket === targetBucket) compatible = true;
  else if (refBucket === "formal" || targetBucket === "formal") compatible = false;
  else if (refBucket === "active_travel") compatible = targetBucket === "outdoor";
  else if (refBucket === "work") compatible = targetBucket === "evening_party" && formGap <= 1.0;
  else if (refBucket === "evening_party") compatible = (targetBucket === "work" || targetBucket === "casual_day") && formGap <= 1.0;
  else if (refBucket === "casual_day") compatible = targetBucket === "outdoor" || (targetBucket === "evening_party" && formGap <= 1.0);
  else if (refBucket === "outdoor") compatible = targetBucket === "casual_day" || targetBucket === "active_travel";

  if (!compatible) {
    const refLbl = EXPERIENCE_BUCKET_LABELS[refBucket] || refBucket;
    const tgtLbl = EXPERIENCE_BUCKET_LABELS[targetBucket] || targetBucket;
    return {
      compatible: false,
      reason: `Cleared vibe reference "${refOutfit.title || "Liked Look"}" (${refLbl}) — not a match for ${tgtLbl}.`,
    };
  }
  return { compatible: true, reason: "" };
}

/**
 * Estimates baseline formality (1-5) for a free-text occasion when the slider is set to Auto.
 * @param {string} occasion - Occasion text.
 * @returns {number} Estimated formality score.
 */
function inferClientOccasionFormality(occasion) {
  const low = String(occasion || "").toLowerCase().trim();
  if (!low) return 2.3;
  const hasAny = (kws) =>
    kws.some((k) => new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(low));
  if (hasAny(["wedding", "gala", "cocktail", "black tie", "formal", "ceremony"])) return 4.6;
  if (hasAny(["interview", "presentation", "client", "boardroom", "conference"])) return 3.6;
  if (hasAny(["work", "office", "business"])) return 3.2;
  if (hasAny(["christmas", "xmas", "holiday", "thanksgiving", "new year", "hanukkah", "festive", "party", "celebration", "reception", "gathering", "family", "birthday", "banquet"])) return 3.2;
  if (hasAny(["date", "dinner", "gallery", "museum", "theater", "bar", "night out", "anniversary"])) return 2.9;
  if (hasAny(["brunch", "coffee", "lunch", "shopping", "casual", "hangout", "weekend", "walk"])) return 2.0;
  if (hasAny(["gym", "workout", "run", "hike", "errand", "flight", "travel", "airport"])) return 1.3;
  if (hasAny(["rain", "commute", "outdoor", "festival", "concert"])) return 2.1;
  return 2.5;
}

/**
 * Computes the display title for a generated outfit card.
 * @param {Record<string, any>} outfit - Outfit recommendation object.
 * @param {number} [fallbackIdx=0] - Zero-based card index for fallback label.
 * @returns {string} Concise human-readable outfit title.
 */
function getOutfitCardTitle(outfit, fallbackIdx = 0) {
  const itemsList = Array.isArray(outfit?.items) ? outfit.items : [];
  const pieceNames = itemsList.map((p) => String(p?.name || "").trim()).filter(Boolean);
  const layerRoles = outfit?.layer_roles || {};
  const layeredTops = itemsList
    .filter((p) => (layerRoles[p.id] === "base" || layerRoles[p.id] === "midlayer") && String(p.name || "").trim())
    .sort((a, b) => (layerRoles[a.id] === "base" ? 0 : 1) - (layerRoles[b.id] === "base" ? 0 : 1));
  if (layeredTops.length >= 2) {
    const topPairItems = layeredTops.slice(0, 2);
    const topIds = new Set(topPairItems.map((p) => p.id));
    const topPair = topPairItems.map((p) => String(p.name || "").trim()).join(" + ");
    const nextPiece =
      itemsList.find((p) => p.category === "bottoms" && !topIds.has(p.id) && String(p.name || "").trim()) ||
      itemsList.find((p) => !topIds.has(p.id) && String(p.name || "").trim());
    return nextPiece ? `${topPair} & ${String(nextPiece.name).trim()}` : topPair;
  }
  return pieceNames.length ? pieceNames.slice(0, 2).join(" & ") : `Look #${fallbackIdx + 1}`;
}

/**
 * Extracts a compact, zero-image DNA snapshot from a generated outfit for occasion-scoped "More Like This" requests.
 * @param {Record<string, any>} outfit - Generated outfit recommendation object.
 * @param {Record<string, any>|null} [sessionContext=null] - Active Stylist session context.
 * @param {number} [outfitIdx=0] - Zero-based index for fallback title.
 * @returns {Record<string, any>} Compact reference outfit payload ready for `/api/recommend-shortlist` and `/api/recommend`.
 */
export function buildReferenceOutfitPayload(outfit, sessionContext = null, outfitIdx = 0) {
  const itemsList = Array.isArray(outfit?.items) ? outfit.items : [];
  const occasion = String(sessionContext?.occasion || $("#occ-input")?.value || "").trim();
  const formalities = itemsList
    .map((p) => Number(p?.formality))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 5);
  const avgFormality = formalities.length
    ? Math.round((formalities.reduce((a, b) => a + b, 0) / formalities.length) * 100) / 100
    : Number(sessionContext?.targetFormality || inferClientOccasionFormality(occasion));
  const uniq = (vals, max) => {
    const out = [];
    const seen = new Set();
    for (const v of vals) {
      const s = String(v || "").trim();
      const low = s.toLowerCase();
      if (!s || seen.has(low)) continue;
      seen.add(low);
      out.push(s);
      if (out.length >= max) break;
    }
    return out;
  };
  const colors = uniq(
    [
      ...(Array.isArray(outfit?.color_palette) ? outfit.color_palette.map((c) => c?.name) : []),
      ...itemsList.flatMap((p) => normalizeItemColors(p).map((c) => c?.name)),
    ],
    6
  );
  const fabrics = uniq(itemsList.map((p) => p?.fabric), 6);
  const fits = uniq(itemsList.map((p) => p?.fit), 4);
  const styleTags = uniq(itemsList.flatMap((p) => (Array.isArray(p?.style_tags) ? p.style_tags : [])), 8);
  const itemSummaries = itemsList
    .slice(0, 6)
    .map((p) => `${p.category || "piece"}: ${p.name || p.subcategory || "item"}${p.primary_color ? ` (${p.primary_color})` : ""}`);
  return {
    title: getOutfitCardTitle(outfit, outfitIdx).slice(0, 80),
    occasion: occasion.slice(0, 80),
    experience_bucket: inferClientExperienceBucket(occasion, avgFormality),
    avg_formality: avgFormality,
    harmony_type: String(outfit?.harmony_type || "").slice(0, 60),
    colors,
    fabrics,
    fits,
    style_tags: styleTags,
    item_summaries: itemSummaries,
    item_ids: itemsList.map((p) => String(p.id || "")).filter(Boolean).slice(0, 8),
    core_signature: getOutfitCoreSig(outfit),
    is_layered_tops: itemsList.filter((p) => p.category === "tops").length >= 2,
    has_outerwear: itemsList.some((p) => p.category === "outerwear"),
    stylist_note: String(outfit?.stylist_note || "").slice(0, 220),
  };
}

/**
 * Updates `#stylist-ref-banner` to reflect `state.activeReferenceOutfit`.
 * @returns {void}
 */
export function renderStylistReferenceBanner() {
  const banner = $("#stylist-ref-banner");
  const textEl = $("#stylist-ref-text");
  if (!banner || !textEl) return;
  const ref = state.activeReferenceOutfit;
  if (!ref) {
    banner.classList.add("hidden");
    textEl.innerHTML = "";
    return;
  }
  const bucketLbl = EXPERIENCE_BUCKET_LABELS[ref.experience_bucket] || "Similar Occasions";
  textEl.innerHTML = `<strong>Vibe reference:</strong> ${esc(ref.title)} · Scoped to <em>${esc(bucketLbl)}</em>`;
  banner.classList.remove("hidden");
}

/**
 * Clears the pinned vibe reference locally with zero API calls and refreshes card highlights.
 * @param {object} [options={}] - Clear options.
 * @param {boolean} [options.silent=false] - Suppress toast notification when true.
 * @param {string} [options.reason=""] - Optional custom toast explanation.
 * @returns {void}
 */
export function clearActiveReferenceOutfit({ silent = false, reason = "" } = {}) {
  const hadRef = Boolean(state.activeReferenceOutfit);
  state.activeReferenceOutfit = null;
  renderStylistReferenceBanner();
  if (hadRef && state.recommendations?.length) {
    renderStylistResults();
  }
  if (hadRef && !silent) {
    toast(reason || "Cleared vibe reference.");
  }
}

/**
 * Maps raw API outfit entries onto full wardrobe item objects and attaches curation metadata.
 * @param {Record<string, any>} data - Response payload from `/api/recommend`.
 * @param {Map<string, Record<string, any>>} byId - Lookup map of wardrobe items by ID.
 * @param {Record<string, any>} [extraMeta={}] - Optional extra metadata merged into each outfit card.
 * @returns {Array<Record<string, any>>} Hydrated outfit recommendation objects.
 */
function hydrateRecommendedOutfits(data, byId, extraMeta = {}) {
  return (data.outfits || []).map((o) => ({
    ...o,
    ...extraMeta,
    selection_source: o.selection_source || (data.selection_mode === "ai" ? "ai" : "rules"),
    ai_catalog_count: data.ai_catalog_count || 0,
    ai_catalog_mode: data.ai_catalog_mode || "",
    used_garment_vision: Boolean(data.used_garment_vision),
    visual_item_count: data.visual_item_count || 0,
    visual_sheet_count: data.visual_sheet_count || 0,
    ai_visual_mode: data.ai_visual_mode || "",
    visual_rounds_used: data.visual_rounds_used || 1,
    visual_retry_reason: data.visual_retry_reason || "",
    full_catalog_count: data.full_catalog_count || data.ai_catalog_count || 0,
    items: (o.items || []).map((it) => byId.get(it.id) || it),
    swap_options: Object.fromEntries(
      Object.entries(o.swap_options || {}).map(([cat, alts]) => [
        cat,
        (alts || []).map((a) => byId.get(a.id) || a),
      ])
    ),
  }));
}

/**
 * Computes a deterministic core garment signature for an outfit recommendation to track repeat rotations.
 * @param {Object} outfit - Outfit recommendation object containing `core_signature` or `items`.
 * @returns {string} Comma-separated sorted core garment IDs.
 */
function getOutfitCoreSig(outfit) {
  if (outfit?.core_signature) return String(outfit.core_signature);
  const items = Array.isArray(outfit?.items) ? outfit.items : [];
  let core = items
    .filter((i) => i.category === "tops" || i.category === "bottoms" || i.category === "dresses")
    .map((i) => String(i.id || ""))
    .sort();
  if (!core.length) core = items.map((i) => String(i.id || "")).sort();
  return core.join(",");
}

const STYLIST_ROTATION_KEY = "tanuki_stylist_rotation_v1";
const STYLIST_TIMING_KEY = "tanuki_stylist_timing_v1";
const STYLIST_TIMING_MIN_MS = 300;
const STYLIST_TIMING_MAX_MS = 25000;
const STYLIST_TIMING_KEYS = ["shortlist", "sheets", "curate", "single"];

export { inferTopLayerRole, isTopBaseLayer };

/**
 * Clamps a numeric duration in milliseconds to the valid stylist timing window.
 * @param {number} value - Raw duration in milliseconds.
 * @param {number} fallback - Fallback duration when `value` is not finite or non-positive.
 * @returns {number} Clamped integer duration in milliseconds.
 */
function clampStylistDurationMs(value, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return Math.round(fallback);
  return Math.round(Math.max(STYLIST_TIMING_MIN_MS, Math.min(STYLIST_TIMING_MAX_MS, num)));
}

/**
 * Estimates per-stage durations (ms) for single-turn or two-turn visual outfit styling.
 * Prefers persisted EMA timing history when present, otherwise derives realistic defaults
 * from closet size, contact-sheet count, and whether AI is enabled.
 * @param {Object} [params={}] - Estimation parameters.
 * @param {boolean} [params.isMultiTurn=false] - Whether two-turn visual sheet styling is planned.
 * @param {number} [params.wardrobeCount=0] - Number of garments in the active wardrobe.
 * @param {number} [params.sheetCount=0] - Expected or built contact-sheet count.
 * @param {boolean} [params.hasAi=false] - Whether a text/vision AI provider is active.
 * @param {Record<string, number>|null} [params.savedTimings=null] - Persisted per-stage EMA durations.
 * @returns {{shortlist: number, sheets: number, curate: number, single: number, total: number}} Estimated stage and total durations in milliseconds.
 */
export function estimateStylistStageDurations({
  isMultiTurn = false,
  wardrobeCount = 0,
  sheetCount = 0,
  hasAi = false,
  savedTimings = null,
} = {}) {
  const count = Math.max(0, Math.min(220, Number(wardrobeCount) || 0));
  const effSheets =
    Number.isFinite(Number(sheetCount)) && Number(sheetCount) > 0
      ? Math.min(4, Math.round(Number(sheetCount)))
      : Math.min(4, Math.max(1, Math.ceil(Math.min(count || 18, 18) / 9)));
  const saved = savedTimings && typeof savedTimings === "object" ? savedTimings : {};

  const defaultShortlist = hasAi ? Math.min(6500, 3200 + count * 12) : 400;
  const defaultSheets = 600 + effSheets * 350;
  const defaultCurate = hasAi ? Math.min(12500, 5200 + effSheets * 1100) : 500;
  const defaultSingle = hasAi ? Math.min(9500, 4500 + count * 18) : 700;

  const shortlist = hasAi && saved.shortlist > 0
    ? clampStylistDurationMs(saved.shortlist, defaultShortlist)
    : clampStylistDurationMs(defaultShortlist, defaultShortlist);
  const sheets = saved.sheets > 0
    ? clampStylistDurationMs(saved.sheets, defaultSheets)
    : clampStylistDurationMs(defaultSheets, defaultSheets);
  const curate = hasAi && saved.curate > 0
    ? clampStylistDurationMs(saved.curate, defaultCurate)
    : clampStylistDurationMs(defaultCurate, defaultCurate);
  const single = hasAi && saved.single > 0
    ? clampStylistDurationMs(saved.single, defaultSingle)
    : clampStylistDurationMs(defaultSingle, defaultSingle);

  const total = isMultiTurn ? shortlist + sheets + curate : single;
  return { shortlist, sheets, curate, single, total };
}

/**
 * Updates persisted stylist stage timing history immutably using an exponential moving average (0.65 / 0.35).
 * @param {Record<string, number>|null|undefined} prevTimings - Previous persisted timings map.
 * @param {Record<string, number>|null|undefined} measured - Newly measured stage durations in milliseconds.
 * @returns {Record<string, number>} New timings map with updated clamped EMA durations.
 */
export function updateStylistTimingHistory(prevTimings, measured) {
  const next = {};
  const prev = prevTimings && typeof prevTimings === "object" ? prevTimings : {};
  const incoming = measured && typeof measured === "object" ? measured : {};

  for (const key of STYLIST_TIMING_KEYS) {
    if (Number.isFinite(Number(prev[key])) && Number(prev[key]) > 0) {
      next[key] = clampStylistDurationMs(prev[key], STYLIST_TIMING_MIN_MS);
    }
    const val = Number(incoming[key]);
    if (Number.isFinite(val) && val > 0) {
      const clampedVal = clampStylistDurationMs(val, val);
      next[key] = next[key]
        ? clampStylistDurationMs(next[key] * 0.65 + clampedVal * 0.35, clampedVal)
        : clampedVal;
    }
  }
  return next;
}

/**
 * Computes a pure UI snapshot (percentage, ETA text, elapsed text, and per-stage states)
 * for the live stylist progress tracker without touching the DOM.
 * @param {Object} params - Snapshot calculation inputs.
 * @param {Array<{key: string, label: string, subtitle?: string}>} params.stages - Ordered stage descriptors.
 * @param {string} params.activeStageKey - Key of the currently active stage.
 * @param {number} params.stageStartedAt - Timestamp (ms) when the active stage began.
 * @param {number} params.totalStartedAt - Timestamp (ms) when the styling request began.
 * @param {number} params.now - Current timestamp (ms).
 * @param {Record<string, number>} params.stageDurationsMs - Estimated duration (ms) per stage key.
 * @returns {{progressPct: number, etaText: string, elapsedText: string, activeIndex: number, overtime: boolean, remainingMs: number, stageStates: Array<{key: string, label: string, status: "done"|"active"|"pending", estSec: number}>}} Computed progress snapshot.
 */
export function computeStylistProgressSnapshot({
  stages = [],
  activeStageKey = "",
  stageStartedAt = 0,
  totalStartedAt = 0,
  now = 0,
  stageDurationsMs = {},
} = {}) {
  const list = Array.isArray(stages) && stages.length ? stages : [{ key: "single", label: "Styling" }];
  const foundIdx = list.findIndex((s) => s.key === activeStageKey);
  const activeIdx = foundIdx >= 0 ? foundIdx : 0;
  const elapsedMs = Math.max(0, Number(now) - Number(totalStartedAt));
  const stageElapsedMs = Math.max(0, Number(now) - Number(stageStartedAt));

  let totalEstMs = 0;
  let completedEstMs = 0;
  let futureEstMs = 0;
  let activeEstMs = 3000;

  const stageStates = list.map((stage, idx) => {
    const estMs = clampStylistDurationMs(stageDurationsMs?.[stage.key], 3000);
    totalEstMs += estMs;
    let status = "pending";
    if (idx < activeIdx) {
      status = "done";
      completedEstMs += estMs;
    } else if (idx === activeIdx) {
      status = "active";
      activeEstMs = estMs;
    } else {
      futureEstMs += estMs;
    }
    return {
      key: stage.key,
      label: stage.label,
      status,
      estSec: Math.max(1, Math.round(estMs / 1000)),
    };
  });

  const activeFraction = Math.min(0.92, stageElapsedMs / Math.max(1, activeEstMs));
  const effectiveDoneMs = completedEstMs + activeEstMs * activeFraction;
  const rawPct = totalEstMs > 0 ? (effectiveDoneMs / totalEstMs) * 100 : 8;
  const progressPct = Math.max(4, Math.min(95, Math.round(rawPct)));

  const activeRemMs = Math.max(0, activeEstMs - stageElapsedMs);
  const remainingMs = activeRemMs + futureEstMs;
  const isOvertime = futureEstMs === 0 && stageElapsedMs > activeEstMs * 1.15;

  let etaText = "";
  if (isOvertime) {
    etaText = "Taking a few extra seconds…";
  } else if (remainingMs <= 1200) {
    etaText = "Almost done…";
  } else {
    etaText = `Est. ~${Math.max(1, Math.ceil(remainingMs / 1000))}s left`;
  }

  return {
    progressPct,
    etaText,
    elapsedText: `${Math.floor(elapsedMs / 1000)}s elapsed`,
    activeIndex: activeIdx + 1,
    overtime: isOvertime,
    remainingMs,
    stageStates,
  };
}

/**
 * Loads persisted stylist per-stage timing history from `localStorage`.
 * @returns {Record<string, number>} Stored timing history or an empty object when unavailable.
 */
function loadStylistTimingHistory() {
  try {
    const raw = localStorage.getItem(STYLIST_TIMING_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    return updateStylistTimingHistory({}, parsed);
  } catch {
    return {};
  }
}

/**
 * Persists stylist per-stage timing history to `localStorage`.
 * @param {Record<string, number>} timings - Timing map to store.
 * @returns {void}
 */
function saveStylistTimingHistory(timings) {
  try {
    localStorage.setItem(STYLIST_TIMING_KEY, JSON.stringify(timings));
  } catch {
    // localStorage may be unavailable in private or restricted browsing contexts
  }
}

/**
 * Builds the flat editorial progress card markup with inline spinner, ETA pill, progress bar, and step list.
 * @param {Array<{key: string, label: string, subtitle: string}>} stages - Ordered stage descriptors.
 * @param {string} note - Optional subtle fallback note shown below the steps.
 * @returns {string} HTML markup for `#stylist-progress-card`.
 */
function buildStylistProgressCardHtml(stages, note = "") {
  const stepsHtml = stages
    .map(
      (stage, idx) => `
      <li class="stylist-step-item is-pending" data-step-key="${esc(stage.key)}">
        <span class="stylist-step-index" aria-hidden="true">${idx + 1}</span>
        <span class="stylist-step-label">${esc(stage.label)}</span>
        <span class="stylist-step-meta"></span>
      </li>`
    )
    .join("");
  return `
    <div id="stylist-progress-card" class="stylist-progress-card" role="status" aria-live="polite">
      <div class="stylist-progress-head">
        <div class="stylist-progress-heading">
          <div class="tanuki-save-spinner" aria-hidden="true"></div>
          <div class="stylist-progress-copy">
            <h3 id="stylist-progress-title">${esc(stages[0]?.label || "Styling outfits…")}</h3>
            <p id="stylist-progress-subtitle">${esc(stages[0]?.subtitle || "")}</p>
          </div>
        </div>
        <div class="stylist-progress-timing">
          <span id="stylist-eta-pill" class="stylist-eta-pill"><span id="stylist-eta-text">Est. ~1s left</span></span>
          <span id="stylist-elapsed-text" class="stylist-elapsed-text">0s elapsed</span>
        </div>
      </div>
      <div class="stylist-progress-bar-row">
        <div
          id="stylist-progress-track"
          class="stylist-progress-track"
          role="progressbar"
          aria-label="Outfit styling progress"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow="4"
        >
          <div id="stylist-progress-fill" class="stylist-progress-fill" style="width:4%"></div>
        </div>
        <span id="stylist-progress-pct" class="stylist-progress-pct">4%</span>
      </div>
      <ol class="stylist-step-list">${stepsHtml}</ol>
      <p id="stylist-progress-note" class="stylist-progress-note${note ? "" : " hidden"}">${esc(note)}</p>
    </div>
  `;
}

/**
 * Creates a live step-tracker and adaptive ETA controller inside `#stylist-results`.
 * Updates the card in-place every 250ms, adapts timing estimates from measured turns,
 * supports falling back from two-turn to single-turn seamlessly, and clears its timer on `stop()`.
 * @param {Object} params - Controller configuration.
 * @param {boolean} [params.isMultiTurn=false] - Whether two-turn visual styling is expected.
 * @param {number} [params.wardrobeCount=0] - Number of wardrobe items being evaluated.
 * @param {boolean} [params.hasAi=false] - Whether AI curation is active.
 * @param {boolean} [params.isRestyle=false] - Whether this is a restyle nudge request.
 * @param {boolean} [params.isSurprise=false] - Whether this is a Surprise Me request.
 * @param {HTMLButtonElement|null} [params.buttonEl=null] - Action button whose label reflects the active stage.
 * @returns {{start: function(): void, enterStage: function(string, Object=): void, finishStage: function(string): void, switchToSingleTurn: function(string=): void, stop: function(Object=): void}} Progress controller instance.
 */
function createStylistProgressController({
  isMultiTurn = false,
  wardrobeCount = 0,
  hasAi = false,
  isRestyle = false,
  isSurprise = false,
  isLoadMore = false,
  hasReference = false,
  appendMode = false,
  buttonEl = null,
} = {}) {
  const savedTimings = loadStylistTimingHistory();
  let multiTurnActive = Boolean(isMultiTurn);
  const firstTurnLabel = hasReference
    ? "Turn 1 · Matching reference vibe"
    : isLoadMore
    ? "Turn 1 · Finding 3 more looks"
    : "Turn 1 · Shortlisting closet";
  let stages = multiTurnActive
    ? [
        {
          key: "shortlist",
          label: firstTurnLabel,
          subtitle: hasReference
            ? "Scanning wardrobe for fresh pieces matching your pinned vibe reference."
            : isLoadMore
            ? "Scanning wardrobe for fresh alternatives outside the looks already shown."
            : "Scanning full wardrobe metadata for weather, occasion, and style vibe.",
          btnLabel: "Turn 1/2…",
        },
        {
          key: "sheets",
          label: "Packing photos",
          subtitle: "Building compact labeled JPEG contact sheets of shortlisted garments.",
          btnLabel: "Packing…",
        },
        {
          key: "curate",
          label: "Turn 2 · Visual curation",
          subtitle: "Inspecting collars, hoods, layering bulk, and color tones before building outfits.",
          btnLabel: "Turn 2/2…",
        },
      ]
    : [
        {
          key: "single",
          label: hasReference
            ? "Finding 3 looks like your reference"
            : isLoadMore
            ? "Finding 3 more outfits"
            : isSurprise
            ? "Picking a surprise outfit"
            : isRestyle
            ? "Restyling outfits with your nudge"
            : hasAi
            ? "Styling outfits with AI"
            : "Matching outfits from closet",
          subtitle: hasAi
            ? "Checking your entire wardrobe for weather fit, formality, and color harmony."
            : "Running instant weather, layering, and color-harmony rules across your closet.",
          btnLabel: isLoadMore ? "Loading..." : isSurprise ? "Surprising..." : "Styling...",
        },
      ];

  let stageDurationsMs = estimateStylistStageDurations({
    isMultiTurn: multiTurnActive,
    wardrobeCount,
    hasAi,
    savedTimings,
  });
  let activeStageKey = stages[0].key;
  let totalStartedAt = Date.now();
  let stageStartedAt = totalStartedAt;
  let timerId = null;
  let stopped = false;
  let fallbackNote = "";
  const measured = {};

  /** Updates the existing progress card DOM nodes in-place without rebuilding the card. */
  const paint = () => {
    if (stopped) return;
    const root = $("#stylist-results");
    if (!root) return;
    const card = root.querySelector("#stylist-progress-card");
    if (!card) return;
    const activeStage = stages.find((s) => s.key === activeStageKey) || stages[0];
    const snap = computeStylistProgressSnapshot({
      stages,
      activeStageKey,
      stageStartedAt,
      totalStartedAt,
      now: Date.now(),
      stageDurationsMs,
    });

    const titleEl = card.querySelector("#stylist-progress-title");
    const subEl = card.querySelector("#stylist-progress-subtitle");
    const etaPillEl = card.querySelector("#stylist-eta-pill");
    const etaTextEl = card.querySelector("#stylist-eta-text");
    const elapsedEl = card.querySelector("#stylist-elapsed-text");
    const trackEl = card.querySelector("#stylist-progress-track");
    const fillEl = card.querySelector("#stylist-progress-fill");
    const pctEl = card.querySelector("#stylist-progress-pct");
    const noteEl = card.querySelector("#stylist-progress-note");

    if (titleEl) titleEl.textContent = activeStage.label;
    if (subEl) subEl.textContent = activeStage.subtitle;
    if (etaTextEl) etaTextEl.textContent = snap.etaText;
    if (etaPillEl) etaPillEl.classList.toggle("is-overtime", snap.overtime);
    if (elapsedEl) elapsedEl.textContent = snap.elapsedText;
    if (trackEl) trackEl.setAttribute("aria-valuenow", String(snap.progressPct));
    if (fillEl) {
      fillEl.style.width = `${snap.progressPct}%`;
      fillEl.classList.toggle("is-overtime", snap.overtime);
    }
    if (pctEl) pctEl.textContent = `${snap.progressPct}%`;
    if (noteEl) {
      noteEl.textContent = fallbackNote;
      noteEl.classList.toggle("hidden", !fallbackNote);
    }

    card.querySelectorAll(".stylist-step-item").forEach((li, idx) => {
      const st = snap.stageStates[idx];
      if (!st) return;
      li.classList.toggle("is-done", st.status === "done");
      li.classList.toggle("is-active", st.status === "active");
      li.classList.toggle("is-pending", st.status === "pending");
      const idxEl = li.querySelector(".stylist-step-index");
      if (idxEl) idxEl.textContent = st.status === "done" ? "✓" : String(idx + 1);
      const labelEl = li.querySelector(".stylist-step-label");
      if (labelEl) labelEl.textContent = st.label;
      const metaEl = li.querySelector(".stylist-step-meta");
      if (metaEl) {
        metaEl.textContent =
          st.status === "done"
            ? measured[st.key]
              ? `${Math.max(1, Math.round(measured[st.key] / 1000))}s`
              : "Done"
            : st.status === "active"
            ? "Running"
            : `~${st.estSec}s`;
      }
    });

    if (buttonEl && activeStage.btnLabel) {
      buttonEl.textContent = activeStage.btnLabel;
    }
  };

  /** Renders the initial progress card markup into `#stylist-results`, preserving existing cards in `appendMode`. */
  const renderCard = () => {
    const root = $("#stylist-results");
    if (!root) return;
    const html = buildStylistProgressCardHtml(stages, fallbackNote);
    if (appendMode) {
      root.querySelector?.("#stylist-load-more-bar")?.remove?.();
      root.querySelector?.("#stylist-progress-card")?.remove?.();
      if (typeof root.insertAdjacentHTML === "function") {
        root.insertAdjacentHTML("beforeend", html);
      } else {
        root.innerHTML = `${root.innerHTML || ""}${html}`;
      }
    } else {
      root.innerHTML = html;
    }
    paint();
  };

  return {
    /** Starts the progress card UI and 250ms tick interval. */
    start() {
      stopped = false;
      totalStartedAt = Date.now();
      stageStartedAt = totalStartedAt;
      renderCard();
      const card = $("#stylist-progress-card");
      if (card && (appendMode || window.innerWidth <= 768) && typeof card.scrollIntoView === "function") {
        card.scrollIntoView({ behavior: "smooth", block: appendMode ? "nearest" : "center" });
      }
      timerId = window.setInterval(paint, 250);
    },
    /** Records elapsed duration for the specified stage key when completed. */
    finishStage(stageKey) {
      if (stopped || stageKey !== activeStageKey) return;
      measured[stageKey] = Math.max(1, Date.now() - stageStartedAt);
    },
    /** Advances to a new stage, optionally overriding copy or updating sheet-count timing estimates. */
    enterStage(stageKey, { title, subtitle, sheetCount, btnLabel } = {}) {
      if (stopped) return;
      if (activeStageKey && activeStageKey !== stageKey && !measured[activeStageKey]) {
        measured[activeStageKey] = Math.max(1, Date.now() - stageStartedAt);
      }
      if (Number.isFinite(Number(sheetCount)) && Number(sheetCount) > 0) {
        stageDurationsMs = estimateStylistStageDurations({
          isMultiTurn: multiTurnActive,
          wardrobeCount,
          sheetCount: Number(sheetCount),
          hasAi,
          savedTimings,
        });
      }
      const target = stages.find((s) => s.key === stageKey);
      if (target) {
        if (title) target.label = title;
        if (subtitle) target.subtitle = subtitle;
        if (btnLabel) target.btnLabel = btnLabel;
      }
      activeStageKey = stageKey;
      stageStartedAt = Date.now();
      paint();
    },
    /** Switches the progress tracker cleanly to single-turn mode when Turn 1 shortlist falls back. */
    switchToSingleTurn(note = "") {
      if (stopped) return;
      multiTurnActive = false;
      fallbackNote = note || "";
      stages = [
        {
          key: "single",
          label: isSurprise ? "Finishing surprise outfit" : hasAi ? "Styling outfits with AI" : "Matching outfits from closet",
          subtitle: hasAi
            ? "Selecting outfits directly from your full wardrobe metadata."
            : "Applying built-in weather, layering, and color-harmony rules.",
          btnLabel: isSurprise ? "Surprising..." : "Styling...",
        },
      ];
      stageDurationsMs = estimateStylistStageDurations({
        isMultiTurn: false,
        wardrobeCount,
        hasAi,
        savedTimings,
      });
      activeStageKey = "single";
      stageStartedAt = Date.now();
      delete measured.shortlist;
      delete measured.sheets;
      delete measured.curate;
      renderCard();
    },
    /** Extends the live progress card with a Round 2 replacement pass when Turn 2 requests fresh pieces. */
    insertFollowupStages({ reason = "", rejectedCount = 0 } = {}) {
      if (stopped) return;
      if (activeStageKey && !measured[activeStageKey]) {
        measured[activeStageKey] = Math.max(1, Date.now() - stageStartedAt);
      }
      fallbackNote = reason
        ? `AI asked for different pieces: ${reason}`
        : rejectedCount > 0
        ? `AI swapped out ${rejectedCount} clashing piece${rejectedCount === 1 ? "" : "s"} and asked for fresh options.`
        : "AI requested additional closet options for a better visual match.";
      stages = [
        {
          key: "shortlist",
          label: "Turn 1 · Shortlisting closet",
          subtitle: "Initial metadata shortlist completed.",
          btnLabel: "Turn 1/2…",
        },
        {
          key: "sheets",
          label: "Packing Round 1 photos",
          subtitle: "First contact sheets sent for visual review.",
          btnLabel: "Packing…",
        },
        {
          key: "curate",
          label: "Visual check · Round 1",
          subtitle: "AI reviewed Round 1 and asked for better options.",
          btnLabel: "Checking…",
        },
        {
          key: "followup_sheets",
          label: "Packing replacement photos",
          subtitle: "Preparing fresh contact sheets for requested pieces.",
          btnLabel: "Repacking…",
        },
        {
          key: "followup_curate",
          label: "Final visual curation",
          subtitle: "Reviewing replacement photos to finalize outfits.",
          btnLabel: "Finalizing…",
        },
      ];
      stageDurationsMs = {
        ...stageDurationsMs,
        followup_sheets: 1100,
        followup_curate: stageDurationsMs.curate || 6500,
      };
      activeStageKey = "followup_sheets";
      stageStartedAt = Date.now();
      renderCard();
    },
    /** Clears the timer interval and optionally saves measured stage timings via EMA. */
    stop({ save = true } = {}) {
      if (stopped) return;
      stopped = true;
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
      if (save && hasAi && Object.keys(measured).length > 0) {
        const nextHistory = updateStylistTimingHistory(savedTimings, measured);
        saveStylistTimingHistory(nextHistory);
      }
    },
  };
}

/**
 * Builds the Round 2 replacement shortlist after Turn 2 returns `need_more_items: true`.
 * Drops all AI-rejected IDs, prioritizes AI-requested IDs and any backup Turn 1 IDs,
 * retains non-rejected Round 1 pieces so the AI can finish complete outfits, and caps
 * output strictly at `maxItems` (default 36 = 4 contact sheets × 9 tiles).
 * @param {Object} params - Shortlist merge inputs.
 * @param {Array<Record<string, any>>} params.wardrobe - Full active wardrobe list.
 * @param {string[]} [params.firstIds=[]] - Item IDs shown in Round 1.
 * @param {string[]} [params.rejectIds=[]] - Item IDs visually rejected by the AI.
 * @param {string[]} [params.requestedIds=[]] - Replacement item IDs explicitly requested by the AI.
 * @param {string[]} [params.extraIds=[]] - Optional backup IDs from a fresh `/api/recommend-shortlist` call.
 * @param {number} [params.maxItems=36] - Maximum items to pass into Round 2 visual sheets.
 * @returns {string[]} Deduplicated valid garment IDs for Round 2 visual inspection.
 */
export function selectRound2ShortlistItems({
  wardrobe = [],
  firstIds = [],
  rejectIds = [],
  requestedIds = [],
  extraIds = [],
  maxItems = 36,
} = {}) {
  const validIds = new Set(
    (Array.isArray(wardrobe) ? wardrobe : [])
      .map((it) => String(it?.id || "").trim())
      .filter(Boolean)
  );
  const rejectedSet = new Set(
    (Array.isArray(rejectIds) ? rejectIds : []).map((id) => String(id || "").trim()).filter(Boolean)
  );
  const cap = Math.max(6, Math.min(36, Math.round(Number(maxItems) || 36)));
  const out = [];
  const seen = new Set();
  const pushValid = (rawId) => {
    const id = String(rawId || "").trim();
    if (!id || !validIds.has(id) || rejectedSet.has(id) || seen.has(id) || out.length >= cap) return;
    seen.add(id);
    out.push(id);
  };
  for (const id of requestedIds || []) pushValid(id);
  for (const id of extraIds || []) pushValid(id);
  for (const id of firstIds || []) pushValid(id);
  return out;
}

/**
 * Reads persisted Stylist outfit rotation state (`queryKey` and `seen` signatures) from `sessionStorage`.
 * @returns {{queryKey: string, seen: string[]}} Stored rotation state, or empty defaults when unavailable.
 */
function loadStylistRotation() {
  try {
    const raw = sessionStorage.getItem(STYLIST_ROTATION_KEY);
    if (!raw) return { queryKey: "", seen: [] };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { queryKey: "", seen: [] };
    return {
      queryKey: typeof parsed.queryKey === "string" ? parsed.queryKey : "",
      seen: Array.isArray(parsed.seen) ? parsed.seen.filter((s) => typeof s === "string").slice(-30) : [],
    };
  } catch {
    return { queryKey: "", seen: [] };
  }
}

/**
 * Persists the current Stylist query key and seen outfit signatures to `sessionStorage`.
 * @returns {void}
 */
function saveStylistRotation() {
  try {
    sessionStorage.setItem(
      STYLIST_ROTATION_KEY,
      JSON.stringify({
        queryKey: state.lastStylistQueryKey || "",
        seen: Array.isArray(state.seenStylistSignatures) ? state.seenStylistSignatures.slice(-30) : [],
      })
    );
  } catch {
    // sessionStorage may be unavailable in private or restricted browsing contexts
  }
}

/**
 * Executes Two-Turn Visual Outfit Selection when text/vision AI is active and wardrobe photos exist:
 * Turn 1 (`POST /api/recommend-shortlist`) selects candidate garment IDs from compact JSON metadata;
 * the browser packs compressed labeled JPEG contact sheets for those shortlisted items; Turn 2
 * (`POST /api/recommend`) sends the sheets alongside the full light wardrobe for visual collar/hood
 * inspection and final curation. Gracefully falls back to single-turn `POST /api/recommend` when
 * offline, without photos, or if Turn 1 returns no valid shortlist.
 * @param {object} params - Recommendation request inputs.
 * @param {Record<string, any>} params.payloadBase - Base JSON payload matching `/api/recommend`.
 * @param {{enterStage: function, finishStage: function, switchToSingleTurn: function}|null} [params.progress=null] - Live step-tracker controller.
 * @param {function(string, string=): void} [params.onProgress] - Optional legacy progress status callback.
 * @returns {Promise<Record<string, any>>} API response payload with optional `full_catalog_count`.
 */
async function requestStylistRecommendations({ payloadBase, progress = null, onProgress }) {
  const hasAnyPhoto = state.wardrobe.some((i) => i && typeof i.image_data === "string" && i.image_data.trim());
  if (hasEffectiveTextAi() && hasAnyPhoto) {
    if (progress) {
      progress.enterStage("shortlist", {
        title: "Turn 1 · Shortlisting closet",
        subtitle: "Scanning full wardrobe metadata for weather, occasion, and style vibe.",
      });
    } else if (typeof onProgress === "function") {
      onProgress(
        "Step 1/2 · Selecting candidate pieces from closet…",
        "Scanning your full wardrobe metadata for weather, occasion, and style vibe."
      );
    }
    let shortlistRes = null;
    try {
      shortlistRes = await api("/api/recommend-shortlist", {
        method: "POST",
        body: JSON.stringify({ ...payloadBase, max_items: 36 }),
      });
    } catch {
      shortlistRes = null;
    }

    const ids = Array.isArray(shortlistRes?.shortlist_item_ids) ? shortlistRes.shortlist_item_ids : [];
    if (ids.length > 0 && !shortlistRes?.quota_exceeded) {
      if (progress) progress.finishStage("shortlist");
      const byId = new Map(state.wardrobe.map((i) => [String(i.id), i]));
      const shortlistItems = ids.map((id) => byId.get(String(id))).filter(Boolean);
      const estSheets = Math.min(4, Math.max(1, Math.ceil(shortlistItems.length / 9)));
      if (progress) {
        progress.enterStage("sheets", {
          title: `Packing photos (${shortlistItems.length} pieces)`,
          subtitle: `Compressing into ~${estSheets} labeled contact sheet${estSheets === 1 ? "" : "s"} for visual checks.`,
          sheetCount: estSheets,
        });
      } else if (typeof onProgress === "function") {
        onProgress(
          `Step 2/2 · Inspecting photos of ${shortlistItems.length} shortlisted pieces…`,
          "Checking collars, hoods, layering bulk, and color tones before building outfits."
        );
      }
      const { sheets, itemMap } = await buildGarmentContactSheets(shortlistItems);
      if (progress) {
        progress.finishStage("sheets");
        const sheetLabel = sheets.length
          ? `${sheets.length} sheet${sheets.length === 1 ? "" : "s"} · ${itemMap.length} photos`
          : "metadata only";
        progress.enterStage("curate", {
          title: `Turn 2 · Visual curation (${sheetLabel})`,
          subtitle: "Inspecting collars, hoods, layering bulk, and color tones before building outfits.",
          sheetCount: Math.max(1, sheets.length),
        });
      }
      const data = await api("/api/recommend", {
        method: "POST",
        body: JSON.stringify({
          ...payloadBase,
          shortlist_item_ids: ids,
          visual_sheets: sheets,
          visual_item_map: itemMap,
          visual_round: 1,
          allow_more_items: true,
        }),
      });
      if (progress) progress.finishStage("curate");

      if (data?.need_more_items && !data?.quota_exceeded) {
        const rejectIds = Array.isArray(data.reject_item_ids) ? data.reject_item_ids : [];
        const requestedIds = Array.isArray(data.requested_item_ids) ? data.requested_item_ids : [];
        let extraIds = [];
        if (requestedIds.length < 4) {
          try {
            const excludeIds = [...new Set([...rejectIds, ...ids].map((x) => String(x || "").trim()).filter(Boolean))];
            const backupRes = await api("/api/recommend-shortlist", {
              method: "POST",
              body: JSON.stringify({
                ...payloadBase,
                exclude_item_ids: excludeIds,
                max_items: 36,
              }),
            });
            extraIds = Array.isArray(backupRes?.shortlist_item_ids) ? backupRes.shortlist_item_ids : [];
          } catch {
            extraIds = [];
          }
        }
        const round2Ids = selectRound2ShortlistItems({
          wardrobe: state.wardrobe,
          firstIds: ids,
          rejectIds,
          requestedIds,
          extraIds,
          maxItems: 36,
        });
        if (round2Ids.length > 0) {
          if (progress && typeof progress.insertFollowupStages === "function") {
            progress.insertFollowupStages({
              reason: data.request_reason || "",
              rejectedCount: rejectIds.length,
            });
          }
          const round2Items = round2Ids.map((id) => byId.get(String(id))).filter(Boolean);
          const round2SheetsRes = await buildGarmentContactSheets(round2Items);
          if (progress) {
            progress.finishStage("followup_sheets");
            const r2Label = round2SheetsRes.sheets.length
              ? `${round2SheetsRes.sheets.length} sheet${round2SheetsRes.sheets.length === 1 ? "" : "s"} · ${round2SheetsRes.itemMap.length} photos`
              : "metadata only";
            progress.enterStage("followup_curate", {
              title: `Final visual curation (${r2Label})`,
              subtitle: "Inspecting replacement garment photos to lock in your best outfits.",
              sheetCount: Math.max(1, round2SheetsRes.sheets.length),
              btnLabel: "Finalizing…",
            });
          }
          const finalData = await api("/api/recommend", {
            method: "POST",
            body: JSON.stringify({
              ...payloadBase,
              shortlist_item_ids: round2Ids,
              visual_sheets: round2SheetsRes.sheets,
              visual_item_map: round2SheetsRes.itemMap,
              visual_round: 2,
              allow_more_items: false,
            }),
          });
          if (progress) progress.finishStage("followup_curate");
          return {
            ...finalData,
            full_catalog_count: shortlistRes.ai_catalog_count || finalData.ai_catalog_count || 0,
            visual_rounds_used: 2,
            visual_retry_reason: data.request_reason || "",
          };
        }
      }

      return {
        ...data,
        full_catalog_count: shortlistRes.ai_catalog_count || data.ai_catalog_count || 0,
        visual_rounds_used: 1,
      };
    }

    if (progress) {
      progress.switchToSingleTurn(
        shortlistRes?.quota_exceeded
          ? "AI shortlist limit reached — finishing with built-in rules."
          : "Turn 1 shortlist unavailable — finishing in a single step."
      );
    }
  }

  const singleData = await api("/api/recommend", {
    method: "POST",
    body: JSON.stringify(payloadBase),
  });
  if (progress) progress.finishStage("single");
  return singleData;
}

/**
 * Clears transient Stylist session rotation history, restyle nudges, and inspiration banner
 * while preserving the user's current Occasion, Weather, Formality, Style Vibe, and Anchor inputs.
 * Called when starting a brand-new session via `Style My Outfits` or `Surprise Me`.
 * @returns {void}
 */
function clearTransientStylistSession() {
  state.activeInspiration = null;
  state.activeReferenceOutfit = null;
  state.activeStylistSessionContext = null;
  state.stylistLoadMoreExhausted = false;
  state.seenStylistSignatures = [];
  state.lastStylistQueryKey = "";
  state.activeRefinementFeedback = "";
  state.effectiveStylistFormality = null;
  try {
    sessionStorage.removeItem(STYLIST_ROTATION_KEY);
  } catch {
    // sessionStorage may be unavailable in private or restricted browsing contexts
  }
  const refineInput = $("#stylist-refine-input");
  if (refineInput) refineInput.value = "";
  const activePill = $("#stylist-refine-active-pill");
  if (activePill) {
    activePill.textContent = "";
    activePill.classList.add("hidden");
  }
  $("#stylist-refine-clear-btn")?.classList.add("hidden");
  $("#stylist-inspiration-banner")?.classList.add("hidden");
  $("#stylist-ref-banner")?.classList.add("hidden");
}

/**
 * Requests AI or algorithmic outfit recommendations from `/api/recommend` using the current Stylist controls and wardrobe.
 * Always starts a fresh session when `isRestyle` is `false`; only `Restyle` preserves the active session and rotates past shown outfits.
 * @param {Object} [options] - Generation options.
 * @param {boolean} [options.isRestyle=false] - When true, preserves the active session and nudges from the currently displayed outfits.
 * @returns {Promise<void>}
 */
export async function generateOutfits({ isRestyle = false } = {}) {
  const btn = $("#generate-outfits-btn");
  btn.disabled = true;
  btn.textContent = "Styling...";
  const prevDisplayedSigs = isRestyle
    ? (Array.isArray(state.recommendations) ? state.recommendations : [])
        .map(getOutfitCoreSig)
        .filter(Boolean)
    : [];
  const hasAi = hasEffectiveTextAi();
  const hasAnyPhoto = state.wardrobe.some((i) => i && typeof i.image_data === "string" && i.image_data.trim());
  const progress = createStylistProgressController({
    isMultiTurn: hasAi && hasAnyPhoto,
    wardrobeCount: state.wardrobe.length,
    hasAi,
    isRestyle,
    buttonEl: btn,
  });
  progress.start();
  let succeeded = false;
  try {
    const { tempF, condition, windMph, timeOfDay } = getEffectiveStylistWeather();
    const occasion = $("#occ-input").value.trim();
    const trend = $("#trend-select").value || "balanced";
    const trendObj = state.trends.find((t) => t.key === trend);
    const anchorItemId = $("#anchor-select").value || null;
    const rawFormality = Number($("#stylist-formality-slider")?.value || 0);
    const targetFormality = rawFormality >= 1 && rawFormality <= 5 ? rawFormality : null;
    let refinementFeedback = "";
    let refForRequest = null;

    if (!isRestyle) {
      clearTransientStylistSession();
    } else {
      if (!state.activeInspiration) {
        $("#stylist-inspiration-banner")?.classList.add("hidden");
      }
      refinementFeedback = ($("#stylist-refine-input")?.value || "").trim();
      if (state.activeReferenceOutfit) {
        const compat = isClientReferenceOutfitCompatible(state.activeReferenceOutfit, occasion, targetFormality);
        if (compat.compatible) {
          refForRequest = state.activeReferenceOutfit;
        } else {
          clearActiveReferenceOutfit({ reason: compat.reason });
        }
      }
      if (
        !state.lastStylistQueryKey &&
        (!Array.isArray(state.seenStylistSignatures) || !state.seenStylistSignatures.length)
      ) {
        const savedRotation = loadStylistRotation();
        if (savedRotation.queryKey) {
          state.lastStylistQueryKey = savedRotation.queryKey;
          state.seenStylistSignatures = savedRotation.seen;
        }
      }
    }

    const queryKey = JSON.stringify([
      occasion.toLowerCase(),
      tempF,
      condition,
      windMph,
      timeOfDay,
      trend,
      anchorItemId || "",
      targetFormality,
      refinementFeedback.toLowerCase(),
    ]);

    if (isRestyle) {
      const mergedExclude = Array.isArray(state.seenStylistSignatures)
        ? [...state.seenStylistSignatures]
        : [];
      for (const sig of prevDisplayedSigs) {
        if (!mergedExclude.includes(sig)) mergedExclude.push(sig);
      }
      state.seenStylistSignatures = mergedExclude.slice(-45);
    } else {
      state.seenStylistSignatures = [];
    }
    state.lastStylistQueryKey = queryKey;
    saveStylistRotation();
    const lightWardrobe = buildLightWardrobe(state.wardrobe);
    const data = await requestStylistRecommendations({
      payloadBase: {
        wardrobe: lightWardrobe,
        occasion,
        temp_f: tempF,
        condition,
        ...(windMph !== null ? { wind_mph: windMph } : {}),
        time_of_day: timeOfDay,
        trend,
        anchor_item_id: anchorItemId,
        target_formality: targetFormality,
        refinement_feedback: refinementFeedback,
        ...(refForRequest ? { reference_outfit: refForRequest } : {}),
        limit: 3,
        exclude_signatures: state.seenStylistSignatures,
        ...getAiPayload(),
        ...getAboutMeAiFields({ includePhoto: true }),
      },
      progress,
    });
    succeeded = true;

    state.activeRefinementFeedback = data.applied_feedback || refinementFeedback;
    state.effectiveStylistFormality = data.effective_formality ?? targetFormality;
    state.activeStylistSessionContext = {
      mode: "standard",
      occasion,
      trend,
      trendLabel: trendObj?.label || trend,
      anchorItemId,
      targetFormality,
      tempF,
      condition,
      windMph,
      timeOfDay,
    };
    state.stylistLoadMoreExhausted = false;
    if (data.reference_outfit_skipped_reason && state.activeReferenceOutfit) {
      clearActiveReferenceOutfit({ reason: data.reference_outfit_skipped_reason });
    }

    const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
    state.recommendations = hydrateRecommendedOutfits(data, byId);
    const newSigs = state.recommendations.map(getOutfitCoreSig).filter(Boolean);
    if (data.cycled_all) {
      state.seenStylistSignatures = newSigs.slice(-45);
      toast("Showing fresh cycle of top matches.");
    } else {
      const merged = [...state.seenStylistSignatures];
      for (const sig of newSigs) {
        if (!merged.includes(sig)) merged.push(sig);
      }
      state.seenStylistSignatures = merged.slice(-45);
    }
    saveStylistRotation();
    renderStylistResults();
    if (data.ai_warning) {
      toast(`AI Stylist fallback: ${data.ai_warning} Used built-in styling notes.`, true);
    }
  } catch (err) {
    renderStylistResults();
    toast(err.message, true);
  } finally {
    progress.stop({ save: succeeded });
    btn.disabled = false;
    btn.textContent = "Style My Outfits";
  }
}

/**
 * Clears the active Outfit Stylist session completely: resets displayed outfits, rotation history
 * (in-memory and `sessionStorage`), nudge/restyle state, inspiration banner, occasion/time/formality/
 * trend/anchor overrides, and re-renders the clean empty Stylist state. Does not modify weather.
 * @returns {void}
 */
export function resetStylistSession() {
  state.recommendations = [];
  state.seenStylistSignatures = [];
  state.lastStylistQueryKey = "";
  state.activeStylistSessionContext = null;
  state.activeReferenceOutfit = null;
  state.stylistLoadMoreExhausted = false;
  state.activeRefinementFeedback = "";
  state.effectiveStylistFormality = null;
  state.activeInspiration = null;
  state.timeOfDay = "all_day";
  try {
    sessionStorage.removeItem(STYLIST_ROTATION_KEY);
  } catch {
    // sessionStorage may be unavailable in private or restricted browsing contexts
  }

  const occInput = $("#occ-input");
  if (occInput) occInput.value = "";
  document.querySelectorAll("#occasion-pills .pill").forEach((p) => p.classList.remove("active"));
  document.querySelectorAll("#time-of-day-pills .pill").forEach((p) => {
    p.classList.toggle("active", p.dataset.tod === "all_day");
  });

  const formalitySlider = $("#stylist-formality-slider");
  if (formalitySlider) {
    formalitySlider.value = "0";
    if (typeof Event === "function" && typeof formalitySlider.dispatchEvent === "function") {
      formalitySlider.dispatchEvent(new Event("input"));
    }
  }
  const specTime = $("#stylist-specific-time");
  if (specTime) specTime.value = "";
  const trendSel = $("#trend-select");
  if (trendSel && [...(trendSel.options || [])].some((o) => o.value === "balanced")) {
    trendSel.value = "balanced";
    updateTrendDesc();
  }
  const anchorSel = $("#anchor-select");
  if (anchorSel) anchorSel.value = "";
  const refineInput = $("#stylist-refine-input");
  if (refineInput) refineInput.value = "";
  const activePill = $("#stylist-refine-active-pill");
  if (activePill) {
    activePill.textContent = "";
    activePill.classList.add("hidden");
  }
  $("#stylist-refine-clear-btn")?.classList.add("hidden");
  $("#stylist-inspiration-banner")?.classList.add("hidden");
  $("#stylist-ref-banner")?.classList.add("hidden");

  renderStylistResults();
  toast("Stylist session cleared — ready for a fresh start.");
}

/**
 * Picks a randomized occasion, trend, and optional anchor piece to generate a "Surprise Me" outfit
 * recommendation while respecting the active Stylist weather (temperature, condition, and time of day).
 * @returns {Promise<void>}
 */
export async function generateSurpriseOutfit() {
  if (!state.wardrobe.length) {
    toast("Add a few pieces to your wardrobe first!", true);
    return;
  }
  const btn = $("#surprise-me-btn");
  clearTransientStylistSession();
  btn.disabled = true;
  btn.textContent = "Surprising...";
  const hasAi = hasEffectiveTextAi();
  const hasAnyPhoto = state.wardrobe.some((i) => i && typeof i.image_data === "string" && i.image_data.trim());
  const progress = createStylistProgressController({
    isMultiTurn: hasAi && hasAnyPhoto,
    wardrobeCount: state.wardrobe.length,
    hasAi,
    isSurprise: true,
    buttonEl: btn,
  });
  progress.start();
  let succeeded = false;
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
    const { tempF, condition, windMph, timeOfDay } = getEffectiveStylistWeather();

    const shuffledWardrobe = buildLightWardrobe(state.wardrobe);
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

    const data = await requestStylistRecommendations({
      payloadBase: {
        wardrobe: shuffledWardrobe,
        occasion: randOcc,
        temp_f: tempF,
        condition,
        ...(windMph !== null ? { wind_mph: windMph } : {}),
        time_of_day: timeOfDay,
        trend: randTrend.key,
        anchor_item_id: randAnchor,
        limit: 3,
        exclude_signatures: [],
        refinement_feedback: "",
        ...getAiPayload(),
        ...getAboutMeAiFields({ includePhoto: true }),
      },
      progress,
    });
    succeeded = true;

    state.activeStylistSessionContext = {
      mode: "surprise",
      occasion: randOcc,
      trend: randTrend.key,
      trendLabel: randTrend.label,
      anchorItemId: null,
      targetFormality: null,
      tempF,
      condition,
      windMph,
      timeOfDay,
    };
    state.stylistLoadMoreExhausted = false;

    const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
    const mapped = hydrateRecommendedOutfits(data, byId);

    if (mapped.length > 1) {
      const pickIdx = Math.floor(Math.random() * mapped.length);
      const picked = mapped[pickIdx];
      state.recommendations = [picked, ...mapped.filter((_, i) => i !== pickIdx)];
    } else {
      state.recommendations = mapped;
    }

    state.seenStylistSignatures = state.recommendations.map(getOutfitCoreSig).filter(Boolean).slice(-45);
    state.lastStylistQueryKey = JSON.stringify([
      "surprise",
      randOcc.toLowerCase(),
      tempF,
      condition,
      windMph,
      timeOfDay,
      randTrend.key,
    ]);
    saveStylistRotation();

    const banner = $("#stylist-inspiration-banner");
    const bannerText = $("#stylist-inspiration-text");
    if (banner && bannerText) {
      const weatherTempLabel = toDisplayTemp(tempF);
      const weatherCondLabel = capFirst(condition || "mild");
      const windSuffix = windMph !== null && windMph >= 12 ? ` · Wind ${windMph} mph` : "";
      bannerText.innerHTML = `<strong>Surprise Me:</strong> Randomly styled in <em>${esc(randTrend.label)}</em> for <em>${esc(randOcc)}</em> — matched to <strong>${esc(weatherTempLabel)} · ${esc(weatherCondLabel)}${esc(windSuffix)}</strong>.`;
      banner.classList.remove("hidden");
    }

    renderStylistResults();
    if (data.ai_warning) {
      toast(`Gemini Stylist fallback: ${data.ai_warning} Used built-in styling notes.`, true);
    }
  } catch (err) {
    renderStylistResults();
    toast(err.message, true);
  } finally {
    progress.stop({ save: succeeded });
    btn.disabled = false;
    btn.textContent = "Surprise Me";
  }
}

/**
 * Appends 3 fresh outfit variations below the currently displayed looks within the active Stylist session.
 * Works after both `Style My Outfits` and `Surprise Me`, optionally steering around an occasion-scoped `referenceOutfit`.
 * @param {object} [options={}] - Load more options.
 * @param {Record<string, any>|null} [options.referenceOutfit=null] - Optional compact vibe reference outfit DNA.
 * @returns {Promise<void>}
 */
export async function loadMoreStylistOutfits({ referenceOutfit = null } = {}) {
  if (state.stylistLoadingMore) return;
  if (!Array.isArray(state.recommendations) || !state.recommendations.length) {
    await generateOutfits();
    return;
  }
  if (state.recommendations.length >= MAX_STACKED_STYLIST_OUTFITS) {
    toast(`Showing the maximum of ${MAX_STACKED_STYLIST_OUTFITS} looks in this session — hit Style My Outfits for a fresh set.`);
    return;
  }

  const ctx = state.activeStylistSessionContext || {};
  const liveWx = getEffectiveStylistWeather();
  const occasion = ctx.occasion !== undefined ? ctx.occasion : ($("#occ-input")?.value || "").trim();
  const trend = ctx.trend || $("#trend-select")?.value || "balanced";
  const anchorItemId = ctx.mode === "surprise" ? null : (ctx.anchorItemId ?? ($("#anchor-select")?.value || null));
  const rawFormality = Number($("#stylist-formality-slider")?.value || 0);
  const targetFormality =
    ctx.targetFormality !== undefined
      ? ctx.targetFormality
      : rawFormality >= 1 && rawFormality <= 5
      ? rawFormality
      : null;
  const tempF = ctx.tempF !== undefined ? ctx.tempF : liveWx.tempF;
  const condition = ctx.condition || liveWx.condition;
  const windMph = ctx.windMph !== undefined ? ctx.windMph : liveWx.windMph;
  const timeOfDay = ctx.timeOfDay || liveWx.timeOfDay;
  const refinementFeedback = String(state.activeRefinementFeedback || ($("#stylist-refine-input")?.value || "")).trim();

  let activeRef = referenceOutfit || state.activeReferenceOutfit || null;
  if (activeRef) {
    const compat = isClientReferenceOutfitCompatible(activeRef, occasion, targetFormality);
    if (!compat.compatible) {
      clearActiveReferenceOutfit({ reason: compat.reason });
      activeRef = null;
    } else if (referenceOutfit) {
      state.activeReferenceOutfit = activeRef;
      renderStylistReferenceBanner();
    }
  }

  state.stylistLoadingMore = true;
  const loadBtn = $("#stylist-load-more-btn");
  const genBtn = $("#generate-outfits-btn");
  const surpBtn = $("#surprise-me-btn");
  const restyleBtn = $("#stylist-restyle-btn");
  if (loadBtn) {
    loadBtn.disabled = true;
    loadBtn.textContent = activeRef ? "Finding Similar..." : "Loading 3 More...";
  }
  if (genBtn) genBtn.disabled = true;
  if (surpBtn) surpBtn.disabled = true;
  if (restyleBtn) restyleBtn.disabled = true;

  const prevCount = state.recommendations.length;
  const prevDisplayedCoreSigs = state.recommendations.map(getOutfitCoreSig).filter(Boolean);
  const prevDisplayedFullSigs = new Set(
    state.recommendations.map((o) => (Array.isArray(o.items) ? o.items.map((p) => p.id).join(",") : "")).filter(Boolean)
  );
  const excludeSigs = Array.isArray(state.seenStylistSignatures) ? [...state.seenStylistSignatures] : [];
  for (const sig of prevDisplayedCoreSigs) {
    if (!excludeSigs.includes(sig)) excludeSigs.push(sig);
  }
  if (activeRef?.core_signature && !excludeSigs.includes(activeRef.core_signature)) {
    excludeSigs.push(activeRef.core_signature);
  }
  state.seenStylistSignatures = excludeSigs.slice(-45);
  saveStylistRotation();

  const hasAi = hasEffectiveTextAi();
  const hasAnyPhoto = state.wardrobe.some((i) => i && typeof i.image_data === "string" && i.image_data.trim());
  const progress = createStylistProgressController({
    isMultiTurn: hasAi && hasAnyPhoto,
    wardrobeCount: state.wardrobe.length,
    hasAi,
    isLoadMore: true,
    hasReference: Boolean(activeRef),
    appendMode: true,
    buttonEl: loadBtn,
  });
  progress.start();
  let succeeded = false;
  try {
    const data = await requestStylistRecommendations({
      payloadBase: {
        wardrobe: buildLightWardrobe(state.wardrobe),
        occasion,
        temp_f: tempF,
        condition,
        ...(windMph !== null ? { wind_mph: windMph } : {}),
        time_of_day: timeOfDay,
        trend,
        anchor_item_id: anchorItemId,
        target_formality: targetFormality,
        refinement_feedback: refinementFeedback,
        ...(activeRef ? { reference_outfit: activeRef } : {}),
        limit: 3,
        exclude_signatures: state.seenStylistSignatures,
        ...getAiPayload(),
        ...getAboutMeAiFields({ includePhoto: true }),
      },
      progress,
    });
    succeeded = true;

    if (data.reference_outfit_skipped_reason && state.activeReferenceOutfit) {
      clearActiveReferenceOutfit({ reason: data.reference_outfit_skipped_reason });
      activeRef = null;
    }

    const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
    const extraMeta = activeRef ? { from_reference_title: activeRef.title } : {};
    const incoming = hydrateRecommendedOutfits(data, byId, extraMeta);
    const existingCoreSet = new Set(prevDisplayedCoreSigs);
    const fresh = [];
    for (const o of incoming) {
      const cSig = getOutfitCoreSig(o);
      if (cSig && !existingCoreSet.has(cSig)) {
        existingCoreSet.add(cSig);
        fresh.push(o);
      }
    }
    if (!fresh.length) {
      for (const o of incoming) {
        const fSig = Array.isArray(o.items) ? o.items.map((p) => p.id).join(",") : "";
        if (fSig && !prevDisplayedFullSigs.has(fSig)) {
          prevDisplayedFullSigs.add(fSig);
          fresh.push(o);
        }
      }
    }

    const allowedAdd = Math.max(0, MAX_STACKED_STYLIST_OUTFITS - state.recommendations.length);
    const toAppend = fresh.slice(0, allowedAdd);
    if (toAppend.length) {
      state.recommendations = [...state.recommendations, ...toAppend].map((o, idx) => ({
        ...o,
        rank: idx + 1,
      }));
      const mergedSeen = [...state.seenStylistSignatures];
      for (const o of toAppend) {
        const sig = getOutfitCoreSig(o);
        if (sig && !mergedSeen.includes(sig)) mergedSeen.push(sig);
      }
      state.seenStylistSignatures = mergedSeen.slice(-45);
      saveStylistRotation();
      state.stylistLoadMoreExhausted = Boolean(data.cycled_all && toAppend.length < 3);
      toast(
        activeRef
          ? `Added ${toAppend.length} fresh look${toAppend.length === 1 ? "" : "s"} inspired by ${activeRef.title}.`
          : `Added ${toAppend.length} more outfit option${toAppend.length === 1 ? "" : "s"}.`
      );
    } else {
      state.stylistLoadMoreExhausted = true;
      toast("You've seen all distinct combinations for this setup — try adjusting occasion or vibe.");
    }
    renderStylistResults();
    if (toAppend.length) {
      const firstNew = document.querySelector?.(`.outfit-card[data-outfit-idx="${prevCount}"]`);
      if (firstNew && typeof firstNew.scrollIntoView === "function") {
        firstNew.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
    if (data.ai_warning) {
      toast(`AI Stylist fallback: ${data.ai_warning} Used built-in styling notes.`, true);
    }
  } catch (err) {
    renderStylistResults();
    toast(err.message, true);
  } finally {
    progress.stop({ save: succeeded });
    state.stylistLoadingMore = false;
    if (genBtn) genBtn.disabled = false;
    if (surpBtn) surpBtn.disabled = false;
    if (restyleBtn) restyleBtn.disabled = false;
    const postBtn = $("#stylist-load-more-btn");
    if (postBtn) {
      postBtn.disabled = state.recommendations.length >= MAX_STACKED_STYLIST_OUTFITS;
      postBtn.textContent = "Load 3 More Outfits";
    }
  }
}

/**
 * Pins the specified outfit card as an occasion-scoped vibe reference and appends 3 fresh matching looks below.
 * @param {number} outfitIdx - Zero-based index of the clicked outfit in `state.recommendations`.
 * @returns {Promise<void>}
 */
export async function generateMoreLikeOutfit(outfitIdx) {
  const outfit = state.recommendations[outfitIdx];
  if (!outfit) return;
  const refPayload = buildReferenceOutfitPayload(outfit, state.activeStylistSessionContext, outfitIdx);
  await loadMoreStylistOutfits({ referenceOutfit: refPayload });
}

/**
 * Renders generated outfit recommendation cards with piece thumbnails, swap controls, save buttons, and AI try-on triggers.
 * @returns {void}
 */
export function renderStylistResults() {
  const root = $("#stylist-results");
  const outfits = state.recommendations;
  const refineBar = $("#stylist-refine-bar");
  const activePill = $("#stylist-refine-active-pill");
  const clearRefineBtn = $("#stylist-refine-clear-btn");
  const feedbackText = String(state.activeRefinementFeedback || "").trim();
  const inputVal = ($("#stylist-refine-input")?.value || "").trim();

  if (refineBar) {
    refineBar.classList.toggle("hidden", !outfits.length);
  }
  if (activePill) {
    activePill.classList.toggle("hidden", !feedbackText);
    activePill.textContent = feedbackText ? `Applied: ${feedbackText}` : "";
  }
  if (clearRefineBtn) {
    clearRefineBtn.classList.toggle("hidden", !feedbackText && !inputVal);
  }
  renderStylistReferenceBanner();

  if (!outfits.length) {
    root.innerHTML = `
      <div class="empty-state">
        <h3>Add a few pieces to start styling</h3>
        <p>Upload at least a top and bottom (or dress) plus shoes, or load starter pieces in Settings.</p>
      </div>
    `;
    return;
  }

  const activeRefSig = state.activeReferenceOutfit?.core_signature || "";
  const cardsHtml = outfits
    .map((outfit, oIdx) => {
      const itemsList = Array.isArray(outfit.items) ? outfit.items : [];
      const selectedIds = new Set(itemsList.map((p) => p.id));
      const countSwapOptions = (cat) => {
        const seen = new Set(selectedIds);
        let total = 0;
        for (const a of (outfit.swap_options && outfit.swap_options[cat]) || []) {
          if (!seen.has(a.id)) {
            seen.add(a.id);
            total += 1;
          }
        }
        for (const w of state.wardrobe) {
          if (w.category === cat && !seen.has(w.id)) {
            seen.add(w.id);
            total += 1;
          }
        }
        return total;
      };
      const firstSwapPiece = itemsList.find((p) => countSwapOptions(p.category) > 0);
      const firstSwapCat = firstSwapPiece ? firstSwapPiece.category : "";
      const firstSwapItemId = firstSwapPiece ? firstSwapPiece.id : "";
      const firstSwapRole = firstSwapPiece ? (outfit.layer_roles?.[firstSwapPiece.id] || "") : "";
      const cardTitle = getOutfitCardTitle(outfit, oIdx);
      const isActiveRef = Boolean(activeRefSig && activeRefSig === getOutfitCoreSig(outfit));
      const refMatchTagHtml = outfit.from_reference_title
        ? `<span class="outfit-ref-match-tag" title="Generated with ${esc(outfit.from_reference_title)} as your vibe reference">Similar to ${esc(outfit.from_reference_title)}</span>`
        : "";
      const paletteDots = (outfit.color_palette || [])
        .map((c) => `<span class="palette-dot" title="${esc(c.name)}" style="background:${esc(c.hex)}"></span>`)
        .join("");
      const tilesHtml = itemsList
        .slice(0, 6)
        .map((piece) => {
          const altCount = countSwapOptions(piece.category);
          const layerRole = outfit.layer_roles?.[piece.id] || "";
          const layerTagHtml =
            layerRole === "base" || layerRole === "midlayer"
              ? `<span class="outfit-tile-layer-tag">${layerRole === "base" ? "Base" : "Layer"}</span>`
              : "";
          const swapRoleLabel = layerRole === "base" ? "Base" : layerRole === "midlayer" ? "Layer" : "";
          const swapAriaLabel = swapRoleLabel
            ? `Swap ${swapRoleLabel}: ${piece.name || piece.subcategory || piece.category} (${altCount} options)`
            : `Swap ${piece.subcategory || piece.category} (${altCount} options)`;
          const inspectTitle = `View details: ${piece.name || piece.subcategory || piece.category}${piece.subcategory ? ` (${piece.subcategory})` : ""}`;
          return `
            <div class="outfit-collage-tile">
              <button type="button" class="outfit-tile-inspect-btn" data-stylist-inspect-item="${esc(piece.id)}" data-stylist-inspect-outfit="${oIdx}" title="${esc(inspectTitle)}" aria-label="${esc(`View details for ${piece.name || piece.subcategory || piece.category}`)}">
                <img src="${esc(piece.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(piece.name)}" />
                <span class="outfit-tile-caption">${esc(piece.name || piece.subcategory || piece.category)}</span>
              </button>
              ${layerTagHtml}
              ${
                altCount > 0
                  ? `<button type="button" class="outfit-tile-swap-btn" data-swap-outfit="${oIdx}" data-swap-cat="${esc(piece.category)}" data-swap-item-id="${esc(piece.id)}" data-swap-role="${esc(layerRole)}" title="Swap ${esc(swapRoleLabel ? `${swapRoleLabel}: ${piece.name}` : piece.name)}" aria-label="${esc(swapAriaLabel)}">↻</button>`
                  : ""
              }
            </div>
          `;
        })
        .join("");
      const showingTryOn = Boolean(outfit.tryOnImageUrl && outfit.showTryOn);
      const hasManyPieces = !showingTryOn && itemsList.length > 4;
      const viewToggleHtml = outfit.tryOnImageUrl
        ? `<div class="outfit-view-toggle" role="group" aria-label="Outfit preview mode">
            <button type="button" class="outfit-view-toggle-btn${!showingTryOn ? " active" : ""}" data-outfit-view="flat" data-outfit-idx="${oIdx}" aria-pressed="${!showingTryOn}">Flat Lay</button>
            <button type="button" class="outfit-view-toggle-btn${showingTryOn ? " active" : ""}" data-outfit-view="tryon" data-outfit-idx="${oIdx}" aria-pressed="${showingTryOn}">On Me · Paid AI</button>
          </div>`
        : "";
      const isAiCurated = outfit.selection_source === "ai";
      const isVisualAi = Boolean(isAiCurated && outfit.used_garment_vision);
      const scannedTotal = outfit.full_catalog_count || outfit.ai_catalog_count || 0;
      const sheetCount = outfit.visual_sheet_count || 1;
      const retrySuffix =
        outfit.visual_rounds_used >= 2
          ? ` (AI requested fresh replacements${outfit.visual_retry_reason ? `: ${outfit.visual_retry_reason}` : ""})`
          : "";
      const curationTitle = isVisualAi
        ? `Scanned ${scannedTotal} closet pieces and visually inspected ${outfit.visual_item_count || 0} photos across ${sheetCount} contact sheet${sheetCount === 1 ? "" : "s"}${retrySuffix}`
        : isAiCurated
        ? `Picked directly by AI${outfit.ai_catalog_count ? ` from ${outfit.ai_catalog_count} closet pieces${outfit.ai_catalog_mode === "filtered_subset" ? " (filtered subset)" : ""}` : ""}`
        : "Matched by built-in rules (offline / fallback)";
      const curationBadgeHtml = `<span class="outfit-source-badge ${isAiCurated ? "is-ai" : "is-rules"}${isVisualAi ? " is-visual" : ""}" title="${esc(curationTitle)}">${isVisualAi ? "AI Curated · Visual" : isAiCurated ? "AI Curated" : "Rule Matched"}</span>`;
      return `
      <article class="outfit-card${isActiveRef ? " is-ref-source" : ""}" data-outfit-idx="${oIdx}">
        <div class="outfit-collage-plate${hasManyPieces ? " has-many-pieces" : ""}">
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
            ${curationBadgeHtml}
            ${paletteDots ? `<span class="palette-dots">${paletteDots}</span>` : ""}
          </div>
          ${refMatchTagHtml}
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
                ? `<button type="button" class="outfit-inline-btn" data-swap-outfit="${oIdx}" data-swap-cat="${esc(firstSwapCat)}" data-swap-item-id="${esc(firstSwapItemId)}" data-swap-role="${esc(firstSwapRole)}">Swap Piece</button>`
                : ""
            }
            <button type="button" class="outfit-inline-btn${isActiveRef ? " is-ref-active" : ""}" data-more-like-outfit="${oIdx}" title="Append 3 fresh outfits with a similar vibe for this occasion">${isActiveRef ? "★ Vibe Reference" : "More Like This"}</button>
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

  const atCap = outfits.length >= MAX_STACKED_STYLIST_OUTFITS;
  const ctx = state.activeStylistSessionContext;
  const ref = state.activeReferenceOutfit;
  const loadMoreDesc = ref
    ? `Keeping these looks on screen · Next batch follows vibe reference "${ref.title}"`
    : ctx?.mode === "surprise"
    ? `Keeping these looks on screen · More options in ${ctx.trendLabel || "this vibe"} (${ctx.occasion || "Surprise Me"})`
    : "Keeping these looks on screen · Appends 3 fresh combos from the same session";
  const loadMoreBarHtml = `
    <div id="stylist-load-more-bar" class="stylist-load-more-bar" role="region" aria-label="Load more outfit recommendations">
      <div class="stylist-load-more-copy">
        <strong>Showing ${outfits.length} look${outfits.length === 1 ? "" : "s"}${atCap ? " (session limit)" : ""}</strong>
        <span>${esc(atCap ? "Start a fresh Style My Outfits session to generate more looks." : loadMoreDesc)}</span>
      </div>
      <div class="stylist-load-more-actions">
        <button type="button" id="stylist-load-more-btn" class="btn btn-secondary stylist-load-more-btn"${atCap || state.stylistLoadingMore ? " disabled" : ""}>
          ${state.stylistLoadingMore ? "Loading..." : "Load 3 More Outfits"}
        </button>
      </div>
    </div>
  `;
  root.innerHTML = `${cardsHtml}${loadMoreBarHtml}`;
}

/**
 * Opens the Piece Swap modal listing weather-ranked alternatives first, followed by every remaining
 * wardrobe item in the requested category so nothing is hidden behind backend truncation.
 * When swapping a layered top slot, matching layer-role tops are stably prioritized first.
 * @param {number} outfitIdx - Index of the recommendation in `state.recommendations`.
 * @param {string} category - Garment category slot to swap.
 * @param {string|null} [targetItemId=null] - Specific garment item ID to replace within the slot.
 * @param {string} [targetLayerRole=""] - Layer role (`"base"` or `"midlayer"`) for layered top swaps.
 * @returns {void}
 */
export function openSwapModal(outfitIdx, category, targetItemId = null, targetLayerRole = "") {
  const outfit = state.recommendations[outfitIdx];
  if (!outfit) return;
  const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
  const selectedIds = new Set((outfit.items || []).map((i) => i.id));
  const seen = new Set(selectedIds);
  const alts = [];
  for (const a of (outfit.swap_options && outfit.swap_options[category]) || []) {
    if (!seen.has(a.id)) {
      seen.add(a.id);
      alts.push(byId.get(a.id) || a);
    }
  }
  for (const item of state.wardrobe) {
    if (item.category === category && !seen.has(item.id)) {
      seen.add(item.id);
      alts.push(item);
    }
  }
  let orderedAlts = alts;
  if (category === "tops" && (targetLayerRole === "base" || targetLayerRole === "midlayer")) {
    const matching = [];
    const others = [];
    for (const a of alts) {
      const r = inferTopLayerRole(a);
      if (r === targetLayerRole || r === "both") {
        matching.push(a);
      } else {
        others.push(a);
      }
    }
    orderedAlts = [...matching, ...others];
  }
  state.pendingSwap = { outfitIdx, category, targetItemId, targetLayerRole };
  const modalTitle =
    targetLayerRole === "base"
      ? "Swap Base"
      : targetLayerRole === "midlayer"
      ? "Swap Layer"
      : `Swap ${capFirst(category)}`;
  $("#swap-modal-title").textContent = modalTitle;
  $("#swap-options-list").innerHTML = orderedAlts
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

/**
 * Replaces a single garment slot in the pending recommended outfit with the chosen wardrobe item ID,
 * preserving any sibling layered top and migrating `layer_roles` metadata before re-rendering.
 * @param {string} newItemId - Replacement wardrobe item ID.
 * @returns {void}
 */
export function applySwap(newItemId) {
  const { outfitIdx, category, targetItemId, targetLayerRole } = state.pendingSwap || {};
  const outfit = state.recommendations[outfitIdx];
  const fullNewItem = state.wardrobe.find((i) => i.id === newItemId);
  if (!outfit || !fullNewItem) return;

  let oldIdx = targetItemId ? outfit.items.findIndex((i) => i.id === targetItemId) : -1;
  if (oldIdx === -1) {
    oldIdx = outfit.items.findIndex((i) => i.category === category);
  }
  if (oldIdx === -1) return;
  const oldItem = outfit.items[oldIdx];
  outfit.items = outfit.items.map((item, idx) => (idx === oldIdx ? fullNewItem : item));
  outfit.item_ids = outfit.items.map((i) => i.id);
  outfit.tryOnImageUrl = "";
  outfit.showTryOn = false;

  if (outfit.layer_roles && oldItem && outfit.layer_roles[oldItem.id]) {
    const nextRoles = { ...outfit.layer_roles };
    const role = nextRoles[oldItem.id];
    if (fullNewItem.id !== oldItem.id) {
      delete nextRoles[oldItem.id];
    }
    nextRoles[fullNewItem.id] = role;
    outfit.layer_roles = nextRoles;
  }

  if (oldItem && outfit.swap_options && outfit.swap_options[category]) {
    outfit.swap_options[category] = [
      oldItem,
      ...outfit.swap_options[category].filter((x) => x.id !== newItemId && x.id !== oldItem.id),
    ];
  }

  closeModal("swap-modal");
  renderStylistResults();
  const swapLabel =
    targetLayerRole === "base"
      ? "base"
      : targetLayerRole === "midlayer"
      ? "layer"
      : "";
  toast(swapLabel ? `Swapped ${swapLabel} to ${fullNewItem.name}.` : `Swapped in ${fullNewItem.name}.`);
}

export const EXPLORE_CURATED_EXAMPLES = [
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

/**
 * Generates an inline SVG garment illustration for an Explore lookbook piece when no AI photo is generated.
 * @param {string} type - Garment silhouette type (`top`, `bottom`, `outerwear`, `shoes`, `accessory`).
 * @param {string} hex - Fill color hex string.
 * @returns {string} Inline SVG markup string.
 */
export function exploreGarmentSvg(type, hex) {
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

/**
 * Computes the current ISO week key and human-readable week date range for weekly Explore trend refreshes.
 * @returns {{weekKey: string, label: string, startIso: string}} Current week metadata.
 */
export function getCurrentWeekInfo() {
  const now = new Date();
  const d = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  const weekKey = `${d.getUTCFullYear()}-W${String(weekNum).padStart(2, "0")}`;
  return { weekKey, weekNum, label: `Week ${weekNum}, ${d.getUTCFullYear()}` };
}

/**
 * Fetches curated weekly site trends from `/weekly-trends.json` into `state.siteWeeklyTrends`.
 * @returns {Promise<void>}
 */
export async function loadSiteWeeklyTrends() {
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

/**
 * Returns the active pool of Explore lookbook items combining user-generated, weekly site, and curated examples.
 * @returns {Object[]} Array of Explore style example objects.
 */
export function getWeeklyTrendsPool() {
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

/**
 * Checks whether an Explore trend look ID is bookmarked in the user's saved trends list.
 * @param {string} trendId - Explore style example ID.
 * @returns {boolean} `true` if the trend is saved.
 */
export function isTrendSaved(trendId) {
  return Array.isArray(state.settings.saved_trends) && state.settings.saved_trends.some((t) => t.id === trendId);
}

/**
 * Renders the HTML card markup for a single Explore style lookbook example, including AI try-on and save buttons.
 * @param {Object} ex - Explore style example object.
 * @param {Object} [options={}] - Rendering options (`isSavedSection`).
 * @returns {string} HTML markup for the Explore card.
 */
export function renderExploreCardHtml(ex, { isSavedSection = false } = {}) {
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

/**
 * Renders the user's bookmarked Explore trend looks inside the Saved Looks / Trends section.
 * @returns {void}
 */
export function renderSavedTrendsGrid() {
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

/**
 * Renders the filtered Explore Styles grid and updates active category tabs and weekly metadata.
 * @returns {void}
 */
export function renderExploreGrid() {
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

/**
 * Hides the inline Explore AI status/error notice banner and optionally restores keyboard focus.
 * @param {Object} [options={}] - Focus options (`restoreFocusTo`).
 * @returns {void}
 */
export function hideExploreAiNotice({ restoreFocusTo = null } = {}) {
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

/**
 * Displays an inline status or error notice banner inside the Explore Styles view.
 * @param {Object} [options={}] - Notice content (`title`, `detail`, `kind`).
 * @returns {void}
 */
export function showExploreAiNotice({ title, detail = "", kind = "warn" } = {}) {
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

/**
 * Loads an Explore lookbook style as the active inspiration in the Outfit Stylist view and switches to Stylist.
 * @param {string} exampleId - Explore style example ID.
 * @returns {void}
 */
export function applyExploreStyleToStylist(exampleId) {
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

/**
 * Renders the Saved Outfits grid, applying the favorites filter and displaying piece collages and wear actions.
 * @returns {void}
 */
export function renderSavedOutfits() {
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

/**
 * Renders bookmarked shopping wishlist / piece ideas saved from the Piece Suggester or Shop Fit Check.
 * @returns {void}
 */
export function renderSavedPieceIdeas() {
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
