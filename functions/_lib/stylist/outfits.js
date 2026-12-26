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
  return {
    skin_depth: normEnum(raw.skin_depth, ABOUT_ME_SKIN_DEPTH_LABELS),
    skin_undertone: normEnum(raw.skin_undertone, ABOUT_ME_UNDERTONE_LABELS),
    face_shape: normEnum(raw.face_shape, ABOUT_ME_FACE_SHAPE_LABELS),
    height: normStr(raw.height, 24),
    weight: normStr(raw.weight, 24),
    body_build: normEnum(raw.body_build, ABOUT_ME_BODY_BUILD_LABELS),
    silhouette_goal: normEnum(raw.silhouette_goal, ABOUT_ME_SILHOUETTE_LABELS),
    style_notes: normStr(raw.style_notes, 160),
    use_photo_for_stylist: usePhoto,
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
 * Infer target formality score, label, and preferred style tags for a free-text occasion.
 * @param {string} occasion - Occasion name or prompt.
 * @returns {[number, string, string[]]} Tuple of `[targetFormality, displayLabel, styleTags]`.
 */
function inferOccasionTarget(occasion) {
  const low = String(occasion || "").toLowerCase().trim();
  if (!low) return [2.3, "Everyday Versatile", ["casual", "everyday", "minimal"]];
  const mapping = [
    [["wedding", "gala", "cocktail", "black tie", "formal", "ceremony"], 4.6, "Formal / Special Event", ["formal", "elevated", "tailored"]],
    [["interview", "presentation", "client", "boardroom", "conference", "work", "office", "business"], 3.6, "Work / Smart Tailored", ["tailored", "smart", "classic", "minimal"]],
    [["date", "dinner", "gallery", "museum", "theater", "bar", "night out", "anniversary"], 3.2, "Date / Evening Out", ["elevated", "chic", "date", "tailored"]],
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
 * Score how well an outfit combination matches temperature and weather conditions (0-24 pts).
 * @param {Array<Record<string, any>>} items - Garments in the candidate outfit.
 * @param {number} tempF - Ambient temperature in degrees Fahrenheit.
 * @param {string} condition - Weather condition keyword (`mild`, `rainy`, `snowy`, `windy`, `hot`, `humid`).
 * @returns {[number, string[]]} Tuple of `[weatherScore, stylingTips]`.
 */
function scoreWeatherFit(items, tempF, condition) {
  let score = 16;
  const tips = [];
  const cond = String(condition || "mild").toLowerCase();
  const hasOuter = items.some((i) => i.category === "outerwear");
  const allWeatherTags = new Set(items.flatMap((i) => i.weather_tags || []));
  const allText = items.map((i) => `${i.name || ""} ${i.subcategory || ""} ${i.fabric || ""}`.toLowerCase()).join(" ");

  let inRange = 0;
  for (const it of items) {
    const tmin = Number(it.temp_min_f ?? 45);
    const tmax = Number(it.temp_max_f ?? 82);
    if (tmin - 5 <= tempF && tempF <= tmax + 5) inRange += 1;
    else if (tempF < tmin - 12 || tempF > tmax + 12) score -= 3.5;
  }
  if (items.length) score += (inRange / items.length) * 4;

  if (tempF <= 58) {
    if (hasOuter) {
      score += 3.5;
      tips.push(`Thermal Layering: Outerwear included for ${tempF}°F temperatures.`);
    } else score -= 5;
  } else if (tempF >= 78) {
    if (hasOuter) score -= 5.5;
    if (allWeatherTags.has("breathable") || ["linen", "cotton", "short"].some((f) => allText.includes(f))) {
      score += 3;
      tips.push(`Warm-Weather Breathability: Lightweight fabrics keep ${tempF}°F comfortable.`);
    }
  }

  if (cond === "rainy" || cond === "snowy") {
    if (allWeatherTags.has("waterproof") || allWeatherTags.has("water-resistant")) {
      score += 3.5;
      tips.push(`Weather Protection: Water-resistant piece selected for ${cond} conditions.`);
    } else if (hasOuter) score += 1;
    else score -= 4;
    if (allText.includes("sandal") || allText.includes("suede")) score -= 5;
  } else if (cond === "windy") {
    if (allWeatherTags.has("windproof") || hasOuter) {
      score += 2.5;
      tips.push("Wind-Ready Layer: Outer layer blocks wind chill.");
    }
  } else if (cond === "hot" || cond === "humid") {
    if (allText.includes("wool") || allText.includes("fleece")) score -= 6;
    else if (allWeatherTags.has("breathable")) score += 2.5;
  }

  return [Math.round(Math.max(0, Math.min(24, score)) * 10) / 10, tips];
}

/**
 * Score how closely an outfit's formality and style tags fit a target occasion (0-20 pts).
 * @param {Array<Record<string, any>>} items - Garments in the candidate outfit.
 * @param {string} occasion - Target occasion string.
 * @returns {[number, string[]]} Tuple of `[occasionScore, stylingTips]`.
 */
function scoreOccasionFit(items, occasion) {
  const [targetForm, occLabel, occTags] = inferOccasionTarget(occasion);
  const formalities = items.map((i) => Number(i.formality ?? 2));
  const avgForm = formalities.reduce((a, b) => a + b, 0) / formalities.length;
  let score = Math.max(4, 15 - Math.abs(avgForm - targetForm) * 4);
  const spread = Math.max(...formalities) - Math.min(...formalities);
  if (spread >= 3) score -= 3.5;
  else if (spread <= 1) score += 2.5;

  const itemTags = new Set(items.flatMap((i) => (i.style_tags || []).map((t) => t.toLowerCase())));
  const overlap = occTags.filter((t) => itemTags.has(t)).length;
  score += Math.min(3, overlap * 1.2);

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
  const byCat = Object.fromEntries(items.map((i) => [i.category, i]));
  const top = byCat.tops;
  const bottom = byCat.bottoms;
  const outer = byCat.outerwear;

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
  return [Math.round(Math.min(10, score) * 10) / 10, tips];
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
 * Build per-category alternative swap candidates for an outfit combination.
 * @param {Array<Record<string, any>>} combo - Selected outfit pieces.
 * @param {Record<string, Array<Record<string, any>>>} byCat - Wardrobe grouped by category.
 * @returns {Record<string, Array<Record<string, any>>>} Swap candidate lists keyed by category.
 */
function buildSwapOptions(combo, byCat) {
  const selectedIds = new Set(combo.map((i) => i.id));
  const swaps = {};
  for (const it of combo) {
    const cat = it.category;
    const alts = (byCat[cat] || []).filter((cand) => !selectedIds.has(cand.id));
    swaps[cat] = alts.slice(0, 8).map((a) => ({
      id: a.id,
      name: a.name,
      colors: extractItemColors(a),
      primary_color: a.primary_color || "",
      primary_hex: a.primary_hex || "#3F3F46",
      image_data: a.image_data || a.image_path || "",
    }));
  }
  return swaps;
}

/**
 * Enumerate and score outfit combinations from a wardrobe against weather, occasion, and trend rules.
 * @param {object} [params={}] - Scoring inputs.
 * @param {Array<Record<string, any>>} [params.wardrobe=[]] - User wardrobe items.
 * @param {string} [params.occasion=""] - Target occasion string.
 * @param {number} [params.tempF=68] - Ambient temperature in Fahrenheit.
 * @param {string} [params.condition="mild"] - Weather condition keyword.
 * @param {string} [params.trend="balanced"] - Trend profile key.
 * @param {string|null} [params.anchorItemId=null] - Optional piece ID that must appear in every outfit.
 * @returns {{scored: Array<Record<string, any>>, byCat: Record<string, Array<Record<string, any>>>}} Ranked candidates and category index.
 */
export function buildScoredOutfitCandidates({
  wardrobe = [],
  occasion = "",
  tempF = 68,
  condition = "mild",
  trend = "balanced",
  anchorItemId = null,
}) {
  const byCat = Object.fromEntries(CATEGORIES.map((c) => [c, []]));
  for (const item of wardrobe) {
    const cat = item.category || "tops";
    if (byCat[cat]) byCat[cat].push(item);
  }

  const anchorItem = wardrobe.find((i) => i.id === anchorItemId) || null;
  const needOuter = tempF <= 62 || ["rainy", "snowy", "windy"].includes(String(condition).toLowerCase());
  let outerChoices =
    needOuter && byCat.outerwear.length ? byCat.outerwear : [null, ...byCat.outerwear.slice(0, 4)];
  if (tempF >= 78 && !["rainy", "windy"].includes(String(condition).toLowerCase())) {
    outerChoices = [null];
  }
  const shoeChoices = byCat.shoes.length ? byCat.shoes : [null];
  const accChoices = [null, ...byCat.accessories.slice(0, 3)];

  let candidates = [];
  if (byCat.tops.length && byCat.bottoms.length) {
    for (const top of byCat.tops.slice(0, 10)) {
      for (const bottom of byCat.bottoms.slice(0, 10)) {
        for (const outer of outerChoices.slice(0, 5)) {
          for (const shoe of shoeChoices.slice(0, 5)) {
            for (const acc of accChoices.slice(0, 3)) {
              const combo = [top, bottom];
              if (outer) combo.push(outer);
              if (shoe) combo.push(shoe);
              if (acc) combo.push(acc);
              candidates.push(combo);
            }
          }
        }
      }
    }
  }
  if (byCat.dresses.length) {
    for (const dress of byCat.dresses.slice(0, 8)) {
      for (const outer of outerChoices.slice(0, 5)) {
        for (const shoe of shoeChoices.slice(0, 5)) {
          for (const acc of accChoices.slice(0, 3)) {
            const combo = [dress];
            if (outer) combo.push(outer);
            if (shoe) combo.push(shoe);
            if (acc) combo.push(acc);
            candidates.push(combo);
          }
        }
      }
    }
  }
  if (!candidates.length) {
    const avail = CATEGORIES.filter((c) => byCat[c].length);
    if (avail.length) {
      candidates = [avail.map((c) => byCat[c][0])];
    }
  }

  if (anchorItem) {
    const anchored = candidates.filter((c) => c.some((it) => it.id === anchorItem.id));
    if (anchored.length) candidates = anchored;
  }

  const scored = candidates.slice(0, 1200).map((combo) => {
    const colorRes = evaluatePaletteHarmony(combo);
    const [wxScore, wxTips] = scoreWeatherFit(combo, tempF, condition);
    const [occScore, occTips] = scoreOccasionFit(combo, occasion);
    const [propScore, propTips] = scoreProportionTexture(combo);
    const [trendScore, trendTips] = scoreTrendFit(combo, trend);
    const total = Math.round((colorRes.score + wxScore + occScore + propScore + trendScore) * 10) / 10;
    const allTips = Array.from(new Set([...colorRes.tips, ...wxTips, ...propTips, ...occTips, ...trendTips]));

    return {
      items: combo,
      score: Math.min(100, total),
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
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return { scored, byCat };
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
 * @param {Record<string, any>} [params.env={}] - Cloudflare Worker environment bindings.
 * @returns {Promise<Record<string, any>>} Ranked outfits, missing categories, trend info, and AI metadata.
 */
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
  env = {},
}) {
  if (!wardrobe.length) {
    return {
      outfits: [],
      missing_categories: [...CATEGORIES],
      trend_info: TREND_PROFILES[trend] || TREND_PROFILES.balanced,
      about_me_applied: false,
      used_profile_photo_vision: false,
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
    !occasion && (todKey === "night" || todKey === "evening")
      ? "Evening / Night Out"
      : occasion;

  const { scored, byCat } = buildScoredOutfitCandidates({
    wardrobe,
    occasion: effectiveOccasion,
    tempF,
    condition,
    trend,
    anchorItemId,
  });

  const picked = [];
  const seenCores = new Set();
  for (const entry of scored) {
    const coreKey = entry.items
      .filter((i) => ["tops", "bottoms", "dresses"].includes(i.category))
      .map((i) => i.id)
      .sort()
      .join(",");
    if (seenCores.has(coreKey) && scored.length > limit * 2) continue;
    seenCores.add(coreKey);
    entry.swap_options = buildSwapOptions(entry.items, byCat);
    picked.push(entry);
    if (picked.length >= limit) break;
  }

  if (picked.length < limit) {
    const sigs = new Set(picked.map((p) => p.item_ids.join(",")));
    for (const entry of scored) {
      const sig = entry.item_ids.join(",");
      if (!sigs.has(sig)) {
        entry.swap_options = buildSwapOptions(entry.items, byCat);
        picked.push(entry);
        sigs.add(sig);
      }
      if (picked.length >= limit) break;
    }
  }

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
      picked.length &&
      parsedUserPhoto?.data &&
      normalizedAbout.use_photo_for_stylist !== false
  );
  let aiWarning = null;
  let aiSourceUsed = null;
  if (apiKey && picked.length) {
    const summaryPayload = picked.map((o, idx) => ({
      index: idx,
      pieces: o.items.map((i) => `${i.name} (${[i.primary_color, i.fabric, i.fit].filter(Boolean).join(", ")})`),
      harmony: o.harmony_type,
    }));
    const prompt =
      "You are a modern personal fashion stylist. Write one crisp, practical 2-sentence styling insight " +
      `for each outfit below tailored to: Occasion='${effectiveOccasion || "Everyday"}', TimeOfDay='${todLabel}', Temp=${tempF}F, ` +
      `Weather=${condition}, Trend='${(TREND_PROFILES[trend] || TREND_PROFILES.balanced).label}'.\n` +
      (aboutMeText ? `${aboutMeText}\n` : "") +
      (hasPhotoVision
        ? "An optional reference photo of the user is attached — use it strictly as constructive visual context " +
          "for flattering skin-tone harmony, collar/neckline balance, and silhouette/drape advice in each note " +
          "(never comment negatively on appearance).\n"
        : "") +
      `Outfits: ${JSON.stringify(summaryPayload)}\n` +
      'Return ONLY JSON: {"notes": ["note 0", "note 1", "note 2"]}';
    const aiNotesRes = hasPhotoVision
      ? await callAiWithError(
          provider,
          apiKey,
          prompt,
          parsedUserPhoto.data,
          normalizeImageMime(parsedUserPhoto.mimeType),
          { timeoutMs: 18000 }
        )
      : await callAiWithError(provider, apiKey, prompt);
    if (aiNotesRes.data && Array.isArray(aiNotesRes.data.notes)) {
      aiSourceUsed = provider;
      aiNotesRes.data.notes.slice(0, picked.length).forEach((note, idx) => {
        if (typeof note === "string" && note.trim()) picked[idx].stylist_note = note.trim();
      });
    } else if (aiNotesRes.error) {
      aiWarning = aiNotesRes.error;
    }
  }

  picked.forEach((o, idx) => {
    if (!o.stylist_note) {
      const piecesStr = o.items.slice(0, 3).map((i) => i.name).join(" + ");
      o.stylist_note = `${o.harmony_type}: ${piecesStr} balances color, ${todLabel.toLowerCase()} ${tempF}°F comfort, and ${(TREND_PROFILES[trend] || TREND_PROFILES.balanced).label} proportions.`;
    }
    o.rank = idx + 1;
  });

  const missing = ["tops", "bottoms", "shoes"].filter((c) => !byCat[c].length && !byCat.dresses.length);
  return {
    outfits: picked,
    missing_categories: missing,
    trend_info: TREND_PROFILES[trend] || TREND_PROFILES["balanced"],
    about_me_applied: Boolean(aboutMeText || hasPhotoVision),
    used_profile_photo_vision: Boolean(hasPhotoVision && aiSourceUsed),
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
