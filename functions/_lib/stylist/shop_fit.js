/**
 * Shop Fit Check closet compatibility evaluator, duplicate detection,
 * SSRF-hardened product URL fetcher, and HTML / JSON-LD metadata extractors.
 */

import { FASHION_COLORS, nearestFashionColor, normalizeColorList } from "../color_utils.js";
import {
  BLOCKED_BY_STORE_MSG,
  BOT_GATE_RE,
  CATEGORIES,
  DEFAULT_SUBCATEGORIES,
  IMAGE_FETCH_FALLBACK_WARNING,
  INVALID_PRODUCT_URL_MSG,
  PRODUCT_FETCH_TIMEOUT_MS,
  PRODUCT_FETCH_USER_AGENT,
  PRODUCT_HTML_MAX_BYTES,
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_MAX_REDIRECTS,
  RETAIL_COLOR_SYNONYMS,
  SHOP_CANDIDATE_ID,
  UNREADABLE_PRODUCT_MSG,
} from "./constants.js";
import { analyzeGarment, localSmartScan, normalizeGarmentFields } from "./garment.js";
import { formatAboutMePromptBlock, recommendOutfits } from "./outfits.js";
import { normalizeHexStr, rgbDistance } from "./planning.js";
import {
  callAiWithError,
  normalizeImageMime,
  parseDataUrl,
  resolveTextProvider,
  timeoutSignal,
} from "./providers.js";

/**
 * Round a floating-point value half-up to the nearest integer (matching Python parity).
 * @param {number} val - Numeric value to round.
 * @returns {number} Integer rounded half-up.
 */
function roundHalfUp(val) {
  return Math.floor(val + 0.5);
}

/**
 * Resolve a fashion color name to its canonical `#RRGGBB` hex string via exact or substring match.
 * @param {string} colorName - Raw color name.
 * @returns {string} Uppercase `#RRGGBB` hex string, or `""` if unmatched.
 */
function resolveColorHexFromName(colorName) {
  const low = String(colorName || "").trim().toLowerCase();
  if (!low) return "";
  for (const [name, hx] of FASHION_COLORS) {
    if (name.toLowerCase() === low) return hx.toUpperCase();
  }
  for (const [name, hx] of FASHION_COLORS) {
    const nl = name.toLowerCase();
    if (nl.includes(low) || low.includes(nl)) return hx.toUpperCase();
  }
  return "";
}

/**
 * Extract the primary `#RRGGBB` hex color from a wardrobe item or candidate object.
 * @param {Record<string, any>} item - Wardrobe item or shop candidate.
 * @returns {string} Uppercase `#RRGGBB` hex string (defaults to `"#3F3F46"`).
 */
function getItemPrimaryHex(item) {
  const rawColors = item?.colors;
  if (Array.isArray(rawColors) && rawColors.length) {
    const first = rawColors[0];
    const hx = normalizeHexStr(first && typeof first === "object" ? first.hex : first);
    if (hx) return hx;
  }
  return normalizeHexStr(item?.primary_hex) || normalizeHexStr(item?.color_hex) || "#3F3F46";
}

/**
 * Shape a normalized garment analysis into the canonical Shop Fit Check candidate object.
 * @param {Record<string, any>} normalized - Normalized garment attributes.
 * @returns {Record<string, any>} Shop candidate tagged with `SHOP_CANDIDATE_ID`.
 */
function formatShopCandidate(normalized) {
  const primaryHex = normalizeHexStr(normalized.primary_hex || normalized.color_hex) || "#3F3F46";
  return {
    id: SHOP_CANDIDATE_ID,
    is_shop_candidate: true,
    name: String(normalized.name || "Shop Piece"),
    brand: String(normalized.brand || ""),
    category: String(normalized.category || "tops"),
    subcategory: String(normalized.subcategory || ""),
    primary_color: String(normalized.primary_color || nearestFashionColor(primaryHex).name),
    primary_hex: primaryHex,
    color_hex: primaryHex,
    colors:
      Array.isArray(normalized.colors) && normalized.colors.length
        ? normalized.colors
        : normalizeColorList(null, primaryHex),
    fabric: String(normalized.fabric || "Cotton"),
    pattern: String(normalized.pattern || "Solid"),
    fit: String(normalized.fit || ""),
    formality: Number.isFinite(Number(normalized.formality)) ? Number(normalized.formality) : 2,
    seasons:
      Array.isArray(normalized.seasons) && normalized.seasons.length
        ? [...normalized.seasons]
        : ["spring", "fall"],
    temp_min_f:
      normalized.temp_min_f !== undefined && normalized.temp_min_f !== null ? Number(normalized.temp_min_f) : 50,
    temp_max_f:
      normalized.temp_max_f !== undefined && normalized.temp_max_f !== null ? Number(normalized.temp_max_f) : 78,
    weather_tags: Array.isArray(normalized.weather_tags) ? [...normalized.weather_tags] : [],
    style_tags: Array.isArray(normalized.style_tags) ? [...normalized.style_tags] : [],
    notes: String(normalized.notes || ""),
  };
}

/**
 * Construct a normalized shop candidate directly from a user-supplied `candidate_override` payload.
 * @param {object} params - Override parameters and local fallback hints.
 * @param {Record<string, any>} params.override - User-edited candidate fields.
 * @param {string} [params.fallbackHex="#3F3F46"] - Fallback hex color.
 * @param {string} [params.userCategory=""] - Optional user-selected category.
 * @param {string} [params.hint=""] - Optional descriptive hint.
 * @param {string} [params.filename=""] - Optional filename hint.
 * @param {string} [params.secondaryHex=""] - Optional secondary hex color.
 * @param {string[]|null} [params.extractedHexes=null] - Optional extracted palette hexes.
 * @returns {Record<string, any>} Formatted shop candidate object.
 */
function buildShopCandidateFromOverride({
  override,
  fallbackHex = "#3F3F46",
  userCategory = "",
  hint = "",
  filename = "",
  secondaryHex = "",
  extractedHexes = null,
}) {
  const rawColors = Array.isArray(override.colors) ? override.colors : [];
  let firstListHex = "";
  if (rawColors.length) {
    const firstEntry = rawColors[0];
    firstListHex = normalizeHexStr(firstEntry && typeof firstEntry === "object" ? firstEntry.hex : firstEntry);
  }

  const cHex = normalizeHexStr(override.color_hex);
  const pHex = normalizeHexStr(override.primary_hex);
  let explicitHex = "";
  if (cHex && pHex && cHex !== pHex) {
    explicitHex = firstListHex && cHex === firstListHex ? pHex : cHex;
  } else {
    explicitHex = cHex || pHex;
  }

  const fbHex = normalizeHexStr(fallbackHex) || "#3F3F46";
  let mergedColors = null;
  let primaryHexIn = fbHex;
  if (explicitHex) {
    mergedColors = [explicitHex];
    for (const entry of rawColors.slice(1)) {
      const hx = normalizeHexStr(entry && typeof entry === "object" ? entry.hex : entry);
      if (hx && hx !== explicitHex) mergedColors.push(hx);
    }
    primaryHexIn = explicitHex;
  } else if (firstListHex) {
    mergedColors = rawColors;
    primaryHexIn = firstListHex;
  } else {
    const namedHex = resolveColorHexFromName(String(override.primary_color || ""));
    primaryHexIn = namedHex || fbHex;
    mergedColors = null;
  }

  const rawName = String(override.name || "").trim();
  const rawSubcat = String(override.subcategory || "").trim();
  const rawCat = String(override.category || userCategory || "").trim().toLowerCase();

  const localDefaults = localSmartScan({
    filename,
    hint: [rawName, rawSubcat, hint].filter(Boolean).join(" "),
    dominantHex: primaryHexIn,
    secondaryHex,
    extractedHexes,
  });

  const targetCat = rawCat
    ? normalizeGarmentFields({ category: rawCat }, primaryHexIn).category
    : localDefaults.category;
  const useLocal = localDefaults.category === targetCat;

  const hasVal = (v) => v !== undefined && v !== null && v !== "";
  const merged = {
    name: rawName,
    brand: String(override.brand || "").trim(),
    category: targetCat,
    subcategory: rawSubcat || (useLocal ? localDefaults.subcategory : ""),
    primary_hex: primaryHexIn,
    colors: mergedColors,
    fabric: String(override.fabric || "").trim() || (useLocal ? localDefaults.fabric : ""),
    pattern: String(override.pattern || "").trim() || (useLocal ? localDefaults.pattern : "Solid"),
    fit: hasVal(override.fit) ? override.fit : (useLocal ? localDefaults.fit : "Regular"),
    formality: hasVal(override.formality) ? override.formality : (useLocal ? localDefaults.formality : 2),
    seasons:
      (Array.isArray(override.seasons) && override.seasons.length) ||
      (typeof override.seasons === "string" && override.seasons.trim())
        ? override.seasons
        : (useLocal ? localDefaults.seasons : ["spring", "summer", "fall"]),
    temp_min_f: hasVal(override.temp_min_f) ? override.temp_min_f : (useLocal ? localDefaults.temp_min_f : 50),
    temp_max_f: hasVal(override.temp_max_f) ? override.temp_max_f : (useLocal ? localDefaults.temp_max_f : 78),
    weather_tags:
      override.weather_tags !== undefined && override.weather_tags !== null
        ? override.weather_tags
        : (useLocal ? localDefaults.weather_tags : []),
    style_tags:
      override.style_tags !== undefined && override.style_tags !== null
        ? override.style_tags
        : (useLocal ? localDefaults.style_tags : []),
    notes: String(override.notes || "").trim(),
  };

  const normalized = normalizeGarmentFields(merged, primaryHexIn);
  return formatShopCandidate(normalized);
}

/**
 * Find up to 3 owned wardrobe pieces in the same category and close color range as the candidate.
 * @param {Record<string, any>} candidate - Shop candidate item.
 * @param {Array<Record<string, any>>} cleanWardrobe - Filtered owned wardrobe items.
 * @returns {{similarOwnedItems: Array<Record<string, any>>, hasExactDup: boolean}} Similar owned pieces and exact-duplicate flag.
 */
function findSimilarOwnedItems(candidate, cleanWardrobe) {
  const candCat = String(candidate.category || "").trim().toLowerCase();
  const candSubcat = String(candidate.subcategory || "").trim().toLowerCase();
  const candColor = String(candidate.primary_color || "").trim().toLowerCase();
  const candHex = getItemPrimaryHex(candidate);

  const matches = [];
  for (const item of cleanWardrobe) {
    const itemCat = String(item.category || "").trim().toLowerCase();
    if (itemCat !== candCat) continue;
    const itemHex = getItemPrimaryHex(item);
    const itemColor = String(item.primary_color || nearestFashionColor(itemHex).name).trim();
    const dist = rgbDistance(candHex, itemHex);
    const sameColorName = Boolean(candColor && itemColor.toLowerCase() === candColor);
    const closeColor = dist <= 75;
    if (!closeColor && !sameColorName) continue;

    const itemSubcat = String(item.subcategory || "").trim();
    const sameSubcat = Boolean(candSubcat && itemSubcat && itemSubcat.toLowerCase() === candSubcat);
    const isExactDup = Boolean(sameSubcat && (sameColorName || dist <= 45));

    let reason;
    if (sameSubcat) {
      reason = sameColorName || dist <= 35 ? "Same subcategory & color" : "Same subcategory & very close color";
    } else {
      reason = sameColorName || dist <= 35 ? "Same category & matching color" : "Same category & very close color";
    }

    const itemName = String(item.name || "Owned Piece");
    matches.push({
      sortSubcat: sameSubcat ? 0 : 1,
      sortColor: sameColorName ? 0 : 1,
      dist,
      sortName: itemName.toLowerCase(),
      isExactDup,
      entry: {
        id: String(item.id),
        name: itemName,
        brand: String(item.brand || ""),
        category: String(item.category || ""),
        subcategory: itemSubcat,
        primary_color: itemColor,
        color_hex: itemHex,
        similarity_reason: reason,
      },
    });
  }

  matches.sort(
    (a, b) =>
      a.sortSubcat - b.sortSubcat ||
      a.sortColor - b.sortColor ||
      a.dist - b.dist ||
      (a.sortName < b.sortName ? -1 : a.sortName > b.sortName ? 1 : 0)
  );
  const top = matches.slice(0, 3);
  const hasExactDup = top.some((m) => m.isExactDup);
  return {
    similarOwnedItems: top.map((m) => m.entry),
    hasExactDup,
  };
}

/**
 * Evaluate how well a prospective store garment pairs with the user's existing closet,
 * checking for near-duplicates, generating anchored outfits, and computing a buy/skip verdict.
 * @param {object} [params={}] - Shop Fit Check inputs and optional AI keys.
 * @param {string} [params.imageData=""] - Store garment image data URL.
 * @param {Array<Record<string, any>>} [params.wardrobe=[]] - Owned wardrobe items.
 * @param {string} [params.userCategory=""] - Optional category hint.
 * @param {string} [params.hint=""] - Optional product text hint.
 * @param {string} [params.filename=""] - Uploaded file name.
 * @param {string} [params.dominantHex="#3F3F46"] - Primary extracted hex color.
 * @param {string} [params.secondaryHex=""] - Secondary extracted hex color.
 * @param {string[]|null} [params.extractedHexes=null] - Extracted color hexes.
 * @param {string} [params.occasion=""] - Target occasion.
 * @param {number} [params.tempF=68] - Ambient temperature in Fahrenheit.
 * @param {string} [params.condition="mild"] - Weather condition.
 * @param {string} [params.trend="balanced"] - Trend profile key.
 * @param {Record<string, any>|null} [params.candidateOverride=null] - Optional pre-edited candidate garment.
 * @param {string} [params.geminiApiKey=""] - Gemini API key.
 * @param {string} [params.aiProvider=""] - Preferred AI provider.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @param {string} [params.claudeApiKey=""] - Claude API key.
 * @param {Record<string, any>|null} [params.aboutMe=null] - Optional About Me styling profile.
 * @param {Record<string, any>} [params.env={}] - Cloudflare Worker environment bindings.
 * @returns {Promise<Record<string, any>>} Candidate garment, compatibility verdict, similar owned pieces, and paired outfits.
 */
export async function shopFitCheck({
  imageData = "",
  wardrobe = [],
  userCategory = "",
  hint = "",
  filename = "",
  dominantHex = "#3F3F46",
  secondaryHex = "",
  extractedHexes = null,
  occasion = "",
  tempF = 68,
  condition = "mild",
  trend = "balanced",
  candidateOverride = null,
  geminiApiKey = "",
  aiProvider = "",
  openaiApiKey = "",
  claudeApiKey = "",
  aboutMe = null,
  env = {},
} = {}) {
  const cleanWardrobe = (Array.isArray(wardrobe) ? wardrobe : []).filter(
    (it) =>
      it &&
      typeof it === "object" &&
      String(it.id || "").trim() &&
      String(it.id || "").trim() !== SHOP_CANDIDATE_ID
  );

  // Step 1: Candidate garment resolution
  const hasOverride =
    candidateOverride &&
    typeof candidateOverride === "object" &&
    !Array.isArray(candidateOverride) &&
    Boolean(String(candidateOverride.category || "").trim() || String(candidateOverride.name || "").trim());

  let candidate;
  let aiSource;
  let aiWarning = null;

  if (hasOverride) {
    candidate = buildShopCandidateFromOverride({
      override: candidateOverride,
      fallbackHex: dominantHex,
      userCategory,
      hint,
      filename,
      secondaryHex,
      extractedHexes,
    });
    aiSource = "override";
    aiWarning = null;
  } else {
    const parsedImg = parseDataUrl(imageData);
    const analysis = await analyzeGarment({
      imageB64: parsedImg?.data || null,
      mimeType: normalizeImageMime(parsedImg?.mimeType || "image/jpeg"),
      userCategory,
      filename,
      hint,
      dominantHex,
      secondaryHex,
      extractedHexes,
      geminiApiKey,
      aiProvider,
      openaiApiKey,
      claudeApiKey,
      env,
    });
    aiSource = String(analysis.ai_source || "local-smart-scan");
    aiWarning = analysis.ai_warning || null;
    if (analysis.quality_ok === false) {
      aiWarning = String(
        analysis.quality_reason || "Photo is not clear enough for AI scan. Using Local Smart Scan fallback."
      );
      const fallbackScan = localSmartScan({
        filename,
        hint: userCategory ? `${hint} ${userCategory}`.trim() : hint,
        dominantHex,
        secondaryHex,
        extractedHexes,
      });
      const trimmedUc = String(userCategory || "").trim().toLowerCase();
      const cleanUc = CATEGORIES.includes(trimmedUc) ? trimmedUc : "";
      if (cleanUc && fallbackScan.category !== cleanUc) {
        fallbackScan.category = cleanUc;
        fallbackScan.subcategory = DEFAULT_SUBCATEGORIES[cleanUc]?.[0] || "Item";
        fallbackScan.name = `${fallbackScan.primary_color} ${fallbackScan.subcategory}`;
      }
      candidate = formatShopCandidate(fallbackScan);
    } else {
      candidate = formatShopCandidate(analysis);
    }
  }

  // Step 2: Duplicate / similar owned piece check
  const { similarOwnedItems, hasExactDup } = findSimilarOwnedItems(candidate, cleanWardrobe);

  // Step 3: Wardrobe outfit pairing (zero extra AI tokens)
  const outfits = [];
  if (cleanWardrobe.length) {
    const rec = await recommendOutfits({
      wardrobe: [candidate, ...cleanWardrobe],
      occasion,
      tempF,
      condition,
      trend,
      anchorItemId: SHOP_CANDIDATE_ID,
      limit: 4,
      geminiApiKey: "",
      openaiApiKey: "",
      claudeApiKey: "",
      env,
    });
    for (const o of rec.outfits || []) {
      if (!o || typeof o !== "object") continue;
      const oIds =
        Array.isArray(o.item_ids) && o.item_ids.length
          ? o.item_ids.map((x) => String(x || "").trim()).filter(Boolean)
          : (Array.isArray(o.items) ? o.items : [])
              .map((it) => String(it?.id || "").trim())
              .filter(Boolean);
      if (oIds.includes(SHOP_CANDIDATE_ID) && oIds.some((iid) => iid !== SHOP_CANDIDATE_ID)) {
        o.rank = outfits.length + 1;
        outfits.push(o);
      }
    }
  }

  const outfitCount = outfits.length;
  const compatiblePieceIds = [];
  const seenCompat = new Set();
  for (const o of outfits) {
    const rawIds =
      Array.isArray(o.item_ids) && o.item_ids.length
        ? o.item_ids
        : (Array.isArray(o.items) ? o.items : []).map((it) => it?.id);
    for (const iid of rawIds) {
      const sid = String(iid || "").trim();
      if (sid && sid !== SHOP_CANDIDATE_ID && !seenCompat.has(sid)) {
        seenCompat.add(sid);
        compatiblePieceIds.push(sid);
      }
    }
  }
  const compatiblePieceCount = compatiblePieceIds.length;

  let overlapWarning = null;
  if (similarOwnedItems.length) {
    const nSim = similarOwnedItems.length;
    const simNames = similarOwnedItems.map((it) => it.name).join(", ");
    const simPieceWord = nSim === 1 ? "piece" : "pieces";
    overlapWarning = `Possible duplicate: you already own ${nSim} similar ${candidate.category} ${simPieceWord} (${simNames}).`;
  }

  let level;
  let compatScore;
  let title;
  let summary;

  if (!cleanWardrobe.length) {
    level = "empty";
    compatScore = 0;
    title = "Add Pieces First";
    summary = "Your closet is empty — add a few pieces or load the starter set to check store pairings.";
  } else {
    const avgScore =
      outfitCount > 0
        ? outfits.reduce((acc, o) => acc + Number(o.score || 0), 0) / outfitCount
        : 0;
    if (outfitCount === 0) {
      compatScore = 0;
    } else {
      const rawScore =
        avgScore * 0.85 +
        Math.min(4, outfitCount) * 2.5 +
        Math.min(8, compatiblePieceCount) * 0.75 -
        (hasExactDup ? 6 : 0);
      compatScore = Math.max(0, Math.min(100, roundHalfUp(rawScore)));
    }

    const outfitWord = outfitCount === 1 ? "outfit" : "outfits";
    const pieceWord = compatiblePieceCount === 1 ? "piece" : "pieces";
    const candName = candidate.name;

    if (compatScore >= 78 && outfitCount >= 2) {
      level = "strong";
      title = "Strong Closet Match";
      summary = `${candName} builds ${outfitCount} strong ${outfitWord} using ${compatiblePieceCount} ${pieceWord} you already own.`;
    } else if (compatScore >= 60 && outfitCount >= 1) {
      level = "good";
      title = "Good Match";
      summary = `${candName} pairs into ${outfitCount} wearable ${outfitWord} across ${compatiblePieceCount} existing closet ${pieceWord}.`;
    } else if (compatScore >= 42 && outfitCount >= 1) {
      level = "mixed";
      title = "Selective Match";
      summary = `${candName} works selectively in ${outfitCount} ${outfitWord} with ${compatiblePieceCount} closet ${pieceWord}, though styling versatility is limited.`;
    } else {
      level = "low";
      title = "Hard to Pair";
      if (outfitCount === 0) {
        summary = `${candName} produced 0 complete outfits with 0 compatible pieces from your current closet for these settings.`;
      } else {
        summary = `${candName} only forms ${outfitCount} low-scoring ${outfitWord} with ${compatiblePieceCount} closet ${pieceWord} and may be hard to style regularly.`;
      }
    }
  }

  const aboutMeText = formatAboutMePromptBlock(aboutMe);
  let aboutMeNote = "";
  const { provider: txtProvider, apiKey: txtKey } = resolveTextProvider({
    aiProvider,
    geminiApiKey,
    openaiApiKey,
    claudeApiKey,
  });
  if (txtKey && aboutMeText) {
    const fitPrompt =
      "You are a personal fashion stylist giving a concise, constructive buy/skip fit check for a store garment.\n" +
      `Store piece: ${candidate.name} (category: ${candidate.category}, color: ${candidate.primary_color}, ` +
      `pattern: ${candidate.pattern || "Solid"}, fabric: ${candidate.fabric || "unknown"}, ` +
      `fit: ${candidate.fit || "standard"}).\n` +
      `Context: Occasion='${occasion || "Everyday"}', Temp=${tempF}F, Weather=${condition}, ` +
      `Closet verdict='${title}' (${compatScore}/100, ${outfitCount} outfits).\n` +
      `${aboutMeText}\n` +
      "In 2 crisp, encouraging sentences, explain whether this store piece flatters the user's undertone, " +
      "face shape/neckline, build, and silhouette goal, plus one quick styling tip (never comment negatively on appearance).\n" +
      'Return ONLY JSON: {"about_me_note": "2-sentence flattering fit note"}';
    const fitRes = await callAiWithError(txtProvider, txtKey, fitPrompt, null, "image/jpeg", { timeoutMs: 14000 });
    if (fitRes.data && typeof fitRes.data.about_me_note === "string" && fitRes.data.about_me_note.trim()) {
      aboutMeNote = fitRes.data.about_me_note.trim();
    } else if (fitRes.error && !aiWarning) {
      aiWarning = fitRes.error;
    }
  }

  return {
    candidate,
    ai_source: aiSource,
    ai_warning: aiWarning,
    about_me_applied: Boolean(aboutMeText),
    about_me_note: aboutMeNote,
    verdict: {
      level,
      score: compatScore,
      title,
      summary,
      outfit_count: outfitCount,
      compatible_piece_count: compatiblePieceCount,
      overlap_warning: overlapWarning,
    },
    similar_owned_items: similarOwnedItems,
    outfits,
  };
}

/**
 * Escape RegExp metacharacters in a literal string.
 * @param {string} s - Raw string to escape.
 * @returns {string} Escaped string safe for `new RegExp(...)`.
 */
function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Infer a `#RRGGBB` hex color from scraped retail product color and title strings.
 * @param {string} [colorStr=""] - Explicit color field from product metadata.
 * @param {string} [titleStr=""] - Product listing title.
 * @returns {string} Uppercase `#RRGGBB` hex string, or `""` if no color matches.
 */
export function inferColorHexFromProductText(colorStr = "", titleStr = "") {
  const cClean = String(colorStr || "").trim();
  if (cClean) {
    const exact = resolveColorHexFromName(cClean);
    if (exact) return exact;
    const cLow = cClean.toLowerCase();
    for (const [kw, hx] of RETAIL_COLOR_SYNONYMS) {
      if (new RegExp(`\\b${escapeRegExp(kw)}\\b`, "i").test(cLow)) return hx;
    }
  }
  const tLow = String(titleStr || "").trim().toLowerCase();
  if (!tLow) return "";
  const sortedColors = [...FASHION_COLORS].sort((a, b) => b[0].length - a[0].length);
  for (const [name, hx] of sortedColors) {
    if (new RegExp(`\\b${escapeRegExp(name.toLowerCase())}\\b`, "i").test(tLow)) {
      return hx.toUpperCase();
    }
  }
  for (const [kw, hx] of RETAIL_COLOR_SYNONYMS) {
    if (new RegExp(`\\b${escapeRegExp(kw)}\\b`, "i").test(tLow)) return hx;
  }
  return "";
}

/**
 * Strictly parse a dotted-quad IPv4 literal without leading zeroes.
 * @param {string} host - Candidate IPv4 hostname string.
 * @returns {number[]|null} Four octet integers `[a, b, c, d]` or null if not a strict IPv4 literal.
 */
function parseStrictIpv4(host) {
  const parts = String(host || "").split(".");
  if (parts.length !== 4) return null;
  const octets = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    if (p.length > 1 && p.startsWith("0")) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    octets.push(n);
  }
  return octets;
}

/**
 * Determine whether four IPv4 octets represent a globally routable public IPv4 address.
 * @param {number[]} octets - Four IPv4 octet values.
 * @returns {boolean} True when the address is public and not reserved/private/loopback/metadata.
 */
function isPublicIpv4Octets(octets) {
  const [a, b, c] = octets;
  if (a === 0) return false; // 0.0.0.0/8 unspecified
  if (a === 10) return false; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 CGNAT
  if (a === 127) return false; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12 private
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return false; // TEST-NET-1
  if (a === 192 && b === 168) return false; // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmark
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast (224-239) + reserved/broadcast (240-255)
  return true;
}

/**
 * Parse an IPv6 literal (with optional brackets and IPv4 tail) into 8 16-bit hextets.
 * @param {string} rawHost - Candidate IPv6 literal string.
 * @returns {number[]|null} Array of 8 hextets or null if invalid.
 */
function parseIpv6Hextets(rawHost) {
  let host = String(rawHost || "").trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (!host.includes(":")) return null;
  if (host.includes("%")) return [0xfe80, 0, 0, 0, 0, 0, 0, 1];

  let ipv4Tail = null;
  const lastColon = host.lastIndexOf(":");
  const tail = host.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = parseStrictIpv4(tail);
    if (!octets) return null;
    ipv4Tail = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
    host = host.slice(0, lastColon);
    if (host.endsWith(":")) host += ":";
  }

  const doubleParts = host.split("::");
  if (doubleParts.length > 2) return null;
  const left = doubleParts[0] ? doubleParts[0].split(":") : [];
  const right = doubleParts.length === 2 && doubleParts[1] ? doubleParts[1].split(":") : [];

  const parsePart = (p) => (/^[0-9a-f]{1,4}$/.test(p) ? parseInt(p, 16) : null);
  const leftNums = left.map(parsePart);
  const rightNums = right.map(parsePart);
  if (leftNums.some((n) => n === null) || rightNums.some((n) => n === null)) return null;

  const tailNums = ipv4Tail || [];
  const totalProvided = leftNums.length + rightNums.length + tailNums.length;
  if (doubleParts.length === 1) {
    if (totalProvided !== 8) return null;
    return [...leftNums, ...tailNums];
  }
  if (totalProvided >= 8) return null;
  const zeros = new Array(8 - totalProvided).fill(0);
  return [...leftNums, ...zeros, ...rightNums, ...tailNums];
}

/**
 * Determine whether 8 IPv6 hextets represent a globally routable public IPv6 address.
 * @param {number[]} g - Eight 16-bit IPv6 hextet values.
 * @returns {boolean} True when the address is public and not loopback/local/reserved.
 */
function isPublicIpv6Hextets(g) {
  const allZero = g.every((x) => x === 0);
  if (allZero) return false; // ::
  const first7Zero = g.slice(0, 7).every((x) => x === 0);
  if (first7Zero && g[7] === 1) return false; // ::1 loopback
  const first5Zero = g.slice(0, 5).every((x) => x === 0);
  if (first5Zero && g[5] === 0xffff) {
    // ::ffff:a.b.c.d IPv4-mapped
    const octets = [(g[6] >> 8) & 0xff, g[6] & 0xff, (g[7] >> 8) & 0xff, g[7] & 0xff];
    return isPublicIpv4Octets(octets);
  }
  if (first5Zero && g[5] === 0) return false; // ::a.b.c.d IPv4-compatible / reserved
  if ((g[0] & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return false; // fec0::/10 site-local
  if ((g[0] & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // 2001:db8::/32 documentation
  if (g[0] === 0x0064 && g[1] === 0xff9b) return false; // 64:ff9b:: NAT64
  return true;
}

/**
 * Validate that a URL is a public `http:` or `https:` URL with no credentials or private/SSRF targets.
 * @param {string} rawUrl - Candidate URL string.
 * @returns {{ok: boolean, url?: string, error?: string}} Validation outcome with normalized href when valid.
 */
function validatePublicUrl(rawUrl) {
  const urlStr = String(rawUrl || "").trim();
  if (!urlStr || urlStr.length > 2048 || /[\s\x00-\x1f]/.test(urlStr)) {
    return { ok: false, error: INVALID_PRODUCT_URL_MSG };
  }
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { ok: false, error: INVALID_PRODUCT_URL_MSG };
  }

  const scheme = String(parsed.protocol || "").toLowerCase();
  if (scheme !== "http:" && scheme !== "https:") {
    return { ok: false, error: INVALID_PRODUCT_URL_MSG };
  }

  // Reject embedded credentials (user:pass@ or user@)
  const afterScheme = urlStr.slice(urlStr.indexOf("://") + 3);
  const authority = afterScheme.split(/[/?#]/)[0] || "";
  if (parsed.username || parsed.password || authority.includes("@")) {
    return { ok: false, error: INVALID_PRODUCT_URL_MSG };
  }

  let host = String(parsed.hostname || "").trim().toLowerCase();
  if (!host) return { ok: false, error: INVALID_PRODUCT_URL_MSG };

  if (host.startsWith("[") && host.endsWith("]")) {
    const hextets = parseIpv6Hextets(host);
    if (!hextets || !isPublicIpv6Hextets(hextets)) {
      return { ok: false, error: INVALID_PRODUCT_URL_MSG };
    }
    return { ok: true, url: parsed.href };
  }

  const hostNoDot = host.replace(/\.+$/, "");
  if (!hostNoDot) return { ok: false, error: INVALID_PRODUCT_URL_MSG };

  if (
    hostNoDot === "localhost" ||
    hostNoDot.endsWith(".localhost") ||
    hostNoDot.endsWith(".local") ||
    hostNoDot.endsWith(".internal")
  ) {
    return { ok: false, error: INVALID_PRODUCT_URL_MSG };
  }

  const ipv4Octets = parseStrictIpv4(hostNoDot);
  if (ipv4Octets) {
    if (!isPublicIpv4Octets(ipv4Octets)) {
      return { ok: false, error: INVALID_PRODUCT_URL_MSG };
    }
    return { ok: true, url: parsed.href };
  }

  if (hostNoDot.includes(":")) {
    const hextets = parseIpv6Hextets(hostNoDot);
    if (!hextets || !isPublicIpv6Hextets(hextets)) {
      return { ok: false, error: INVALID_PRODUCT_URL_MSG };
    }
    return { ok: true, url: parsed.href };
  }

  if (!hostNoDot.includes(".")) {
    return { ok: false, error: INVALID_PRODUCT_URL_MSG };
  }
  const labels = hostNoDot.split(".");
  if (labels.some((lbl) => !lbl)) {
    return { ok: false, error: INVALID_PRODUCT_URL_MSG };
  }
  if (labels.every((lbl) => /^(?:0x[0-9a-f]+|\d+)$/i.test(lbl))) {
    return { ok: false, error: INVALID_PRODUCT_URL_MSG };
  }

  return { ok: true, url: parsed.href };
}

/**
 * Encode a `Uint8Array` into a base64 string using chunked `String.fromCharCode` and Web Standard `btoa`.
 * @param {Uint8Array} bytes - Binary payload.
 * @returns {string} Base64-encoded string.
 */
function uint8ArrayToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x2000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

/**
 * Stream a `Response` body up to `maxBytes`, truncating or rejecting oversized payloads.
 * @param {Response} resp - Fetch response object.
 * @param {number} maxBytes - Maximum bytes to read.
 * @param {boolean} [rejectOversized=false] - Return null instead of truncating when `maxBytes` is exceeded.
 * @returns {Promise<Uint8Array|null>} Buffered response bytes or null if oversized/aborted.
 */
async function readResponseBytesLimited(resp, maxBytes, rejectOversized = false) {
  if (resp.body && typeof resp.body.getReader === "function") {
    const reader = resp.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.byteLength) continue;
        const arr = value instanceof Uint8Array ? value : new Uint8Array(value);
        if (total + arr.byteLength > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel error
          }
          if (rejectOversized) return null;
          const remaining = maxBytes - total;
          if (remaining > 0) {
            chunks.push(arr.subarray(0, remaining));
            total += remaining;
          }
          break;
        }
        chunks.push(arr);
        total += arr.byteLength;
      }
    } catch {
      return null;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return merged;
  }

  const buf = new Uint8Array(await resp.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    return rejectOversized ? null : buf.subarray(0, maxBytes);
  }
  return buf;
}

/**
 * Fetch a public URL with SSRF re-validation on every redirect hop and strict byte/timeout caps.
 * @param {string} url - Public URL to fetch.
 * @param {object} options - Fetch configuration.
 * @param {string} options.accept - `Accept` header value.
 * @param {number} options.maxBytes - Maximum response bytes to read.
 * @param {boolean} [options.rejectOversized=false] - Whether oversized bodies fail instead of truncating.
 * @param {number} [options.timeoutMs=PRODUCT_FETCH_TIMEOUT_MS] - Per-hop request timeout in milliseconds.
 * @returns {Promise<Record<string, any>>} Fetch result containing bytes, status, content type, or error flags.
 */
async function fetchPublicUrlBytes(
  url,
  { accept, maxBytes, rejectOversized = false, timeoutMs = PRODUCT_FETCH_TIMEOUT_MS }
) {
  const initial = validatePublicUrl(url);
  if (!initial.ok) {
    return { ok: false, invalid_url: true, error: INVALID_PRODUCT_URL_MSG };
  }

  let currentUrl = initial.url;
  for (let hop = 0; hop <= PRODUCT_MAX_REDIRECTS; hop++) {
    let resp;
    try {
      resp = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        headers: {
          Accept: accept,
          "User-Agent": PRODUCT_FETCH_USER_AGENT,
        },
        signal: timeoutSignal(timeoutMs),
      });
    } catch {
      return { ok: false, status: 0, blocked: false, final_url: currentUrl };
    }

    const status = Number(resp.status || 0);
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = String(resp.headers?.get?.("location") || "").trim();
      if (!location || hop >= PRODUCT_MAX_REDIRECTS) {
        return { ok: false, status, blocked: true, final_url: currentUrl };
      }
      let nextHref = "";
      try {
        nextHref = new URL(location, currentUrl).href;
      } catch {
        return { ok: false, invalid_url: true, error: INVALID_PRODUCT_URL_MSG };
      }
      const nextCheck = validatePublicUrl(nextHref);
      if (!nextCheck.ok) {
        return { ok: false, invalid_url: true, error: INVALID_PRODUCT_URL_MSG };
      }
      currentUrl = nextCheck.url;
      continue;
    }

    if ([401, 403, 429, 503].includes(status)) {
      return { ok: false, status, blocked: true, final_url: currentUrl };
    }
    if (status < 200 || status >= 300) {
      return { ok: false, status, blocked: false, final_url: currentUrl };
    }

    const contentType = String(resp.headers?.get?.("content-type") || "").trim().toLowerCase();
    const clRaw = String(resp.headers?.get?.("content-length") || "").trim();
    if (rejectOversized && /^\d+$/.test(clRaw) && Number(clRaw) > maxBytes) {
      return { ok: false, status, oversized: true, final_url: currentUrl };
    }

    const data = await readResponseBytesLimited(resp, maxBytes, rejectOversized);
    if (data === null) {
      return { ok: false, status, oversized: rejectOversized, final_url: currentUrl };
    }
    return {
      ok: true,
      status,
      content_type: contentType,
      data,
      final_url: currentUrl,
    };
  }

  return { ok: false, status: 0, blocked: true, final_url: currentUrl };
}

/**
 * Decode common named and numeric HTML character references.
 * @param {string} str - HTML-encoded text.
 * @returns {string} Decoded text.
 */
function decodeHtmlEntities(str) {
  const named = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    ndash: "\u2013",
    mdash: "\u2014",
    rsquo: "\u2019",
    lsquo: "\u2018",
    rdquo: "\u201d",
    ldquo: "\u201c",
  };
  return String(str || "").replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g, (m, hex, dec, name) => {
    try {
      if (hex) return String.fromCodePoint(parseInt(hex, 16));
      if (dec) return String.fromCodePoint(parseInt(dec, 10));
      const low = String(name || "").toLowerCase();
      if (low in named) return named[low];
    } catch {
      // ignore invalid code point
    }
    return m;
  });
}

/**
 * Strip HTML tags, decode entities, collapse whitespace, and cap length.
 * @param {string} raw - Raw HTML fragment or text.
 * @param {number} [maxLen=240] - Maximum output character length.
 * @returns {string} Cleaned plain text.
 */
function cleanHtmlText(raw, maxLen = 240) {
  const s = String(raw || "");
  if (!s) return "";
  return decodeHtmlEntities(s.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * Format a raw numeric or string product price with an optional ISO currency code symbol.
 * @param {string|number|null|undefined} rawPrice - Price amount.
 * @param {string} [rawCurrency=""] - Optional ISO currency code (e.g. `USD`, `EUR`).
 * @returns {string} Display price string (e.g. `"$128.00"`).
 */
function formatProductPrice(rawPrice, rawCurrency = "") {
  if (rawPrice === undefined || rawPrice === null) return "";
  const priceStr = String(rawPrice).trim();
  if (!priceStr) return "";
  const curr = String(rawCurrency || "").trim().toUpperCase();
  const symbols = { USD: "$", EUR: "€", GBP: "£", JPY: "¥", CAD: "CA$", AUD: "A$" };
  if (curr && !/[$€£¥]/.test(priceStr)) {
    const sym = symbols[curr];
    return sym ? `${sym}${priceStr}` : `${curr} ${priceStr}`;
  }
  return priceStr;
}

/**
 * Extract the first usable image URL from a JSON-LD `image` field (string, array, or object).
 * @param {any} val - JSON-LD `image` value.
 * @returns {string} Image URL or `""`.
 */
function extractJsonLdImage(val) {
  if (typeof val === "string") return val.trim();
  if (Array.isArray(val)) {
    for (const entry of val) {
      const found = extractJsonLdImage(entry);
      if (found) return found;
    }
    return "";
  }
  if (val && typeof val === "object") {
    for (const key of ["url", "contentUrl", "@id"]) {
      if (typeof val[key] === "string" && val[key].trim()) return val[key].trim();
    }
  }
  return "";
}

/**
 * Extract a cleaned brand name from a JSON-LD `brand` field.
 * @param {any} val - JSON-LD `brand` value.
 * @returns {string} Cleaned brand name or `""`.
 */
function extractJsonLdBrand(val) {
  if (typeof val === "string") return cleanHtmlText(val, 80);
  if (Array.isArray(val)) {
    for (const entry of val) {
      const b = extractJsonLdBrand(entry);
      if (b) return b;
    }
    return "";
  }
  if (val && typeof val === "object") return cleanHtmlText(val.name || "", 80);
  return "";
}

/**
 * Extract a formatted price string from a JSON-LD `offers` object or array.
 * @param {any} offers - JSON-LD `offers` or `priceSpecification` node.
 * @returns {string} Formatted price string or `""`.
 */
function extractJsonLdPrice(offers) {
  if (Array.isArray(offers)) {
    for (const entry of offers) {
      const p = extractJsonLdPrice(entry);
      if (p) return p;
    }
    return "";
  }
  if (offers && typeof offers === "object") {
    const curr = offers.priceCurrency || "";
    for (const key of ["price", "lowPrice"]) {
      const val = offers[key];
      if (val !== undefined && val !== null && val !== "") {
        return formatProductPrice(val, curr);
      }
    }
    if (offers.priceSpecification && typeof offers.priceSpecification === "object") {
      return extractJsonLdPrice(offers.priceSpecification);
    }
  }
  return "";
}

/**
 * Rank whether a JSON-LD node represents a schema.org `Product` (2 = exact, 1 = subtype, 0 = none).
 * @param {Record<string, any>} node - Parsed JSON-LD object.
 * @returns {number} Product type rank (`0`, `1`, or `2`).
 */
function nodeIsProductType(node) {
  const rawType = node?.["@type"];
  const types = Array.isArray(rawType) ? rawType : rawType !== undefined && rawType !== null ? [rawType] : [];
  let best = 0;
  for (const t of types) {
    const s = String(t || "").trim().toLowerCase();
    if (!s) continue;
    const short = s.split("/").pop().split(":").pop();
    if (short === "product") return 2;
    if (short.includes("product")) best = Math.max(best, 1);
  }
  return best;
}

/**
 * Recursively locate the highest-priority schema.org `Product` node inside parsed JSON-LD data.
 * @param {any} data - Parsed JSON-LD document, array, or `@graph` structure.
 * @returns {Record<string, any>|null} Best matching Product node or null.
 */
function findProductJsonLd(data) {
  let bestNode = null;
  let bestRank = 0;

  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== "object") return;
    const rank = nodeIsProductType(node);
    if (rank > bestRank) {
      bestRank = rank;
      bestNode = node;
      if (bestRank === 2) return;
    }
    if ("@graph" in node) walk(node["@graph"]);
    for (const key of ["mainEntity", "item", "about"]) {
      if (key in node && bestRank < 2) walk(node[key]);
    }
  };

  walk(data);
  return bestNode;
}

/**
 * Parse product metadata (title, brand, image, color, description, price) from HTML JSON-LD and meta tags.
 * @param {string} htmlText - Raw HTML page source.
 * @returns {Record<string, any>} Extracted product metadata fields and detection flags.
 */
function extractProductMetadataFromHtml(htmlText) {
  let title = "";
  let brand = "";
  let imageUrl = "";
  let color = "";
  let description = "";
  let price = "";
  let hasProductJsonLd = false;

  const scriptRe =
    /<script\b[^>]*type\s*=\s*(?:["']application\/ld\+json["']|application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptRe.exec(htmlText)) !== null) {
    const rawBlock = String(match[1] || "")
      .trim()
      .replace(/^\s*<!--|-->\s*$/g, "")
      .trim();
    if (!rawBlock) continue;
    let parsed;
    try {
      parsed = JSON.parse(rawBlock);
    } catch {
      continue;
    }
    const prod = findProductJsonLd(parsed);
    if (prod) {
      hasProductJsonLd = true;
      if (!title) title = cleanHtmlText(prod.name, 160);
      if (!brand) brand = extractJsonLdBrand(prod.brand);
      if (!imageUrl) imageUrl = extractJsonLdImage(prod.image);
      if (!color) {
        const rawColor = Array.isArray(prod.color) ? prod.color[0] : prod.color;
        color = cleanHtmlText(rawColor, 60);
      }
      if (!description) description = cleanHtmlText(prod.description, 300);
      if (!price) price = extractJsonLdPrice(prod.offers);
    }
  }

  const metaMap = new Map();
  const metaTagRe = /<meta\b[^>]*>/gi;
  const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let metaMatch;
  while ((metaMatch = metaTagRe.exec(htmlText)) !== null) {
    const attrs = {};
    let am;
    attrRe.lastIndex = 0;
    while ((am = attrRe.exec(metaMatch[0])) !== null) {
      const k = am[1].toLowerCase();
      const v = am[2] !== undefined ? am[2] : am[3] !== undefined ? am[3] : am[4] || "";
      attrs[k] = v;
    }
    const key = String(attrs.property || attrs.name || "").trim().toLowerCase();
    const content = attrs.content;
    if (key && content !== undefined && !metaMap.has(key)) {
      const cleaned = cleanHtmlText(content, 400);
      if (cleaned) metaMap.set(key, cleaned);
    }
  }

  const hasOgImage = Boolean(metaMap.get("og:image") || metaMap.get("og:image:secure_url"));

  if (!title) {
    title = metaMap.get("og:title") || metaMap.get("twitter:title") || "";
    if (!title) {
      const titleM = htmlText.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
      if (titleM) title = cleanHtmlText(titleM[1], 160);
    }
  }
  if (!imageUrl) {
    imageUrl =
      metaMap.get("og:image") ||
      metaMap.get("og:image:secure_url") ||
      metaMap.get("twitter:image") ||
      metaMap.get("twitter:image:src") ||
      "";
  }
  if (!brand) {
    brand = metaMap.get("product:brand") || metaMap.get("og:site_name") || "";
  }
  if (!description) {
    description = (
      metaMap.get("og:description") ||
      metaMap.get("twitter:description") ||
      metaMap.get("description") ||
      ""
    ).slice(0, 300);
  }
  if (!color) {
    color = metaMap.get("product:color") || "";
  }
  if (!price) {
    const metaPrice = metaMap.get("product:price:amount") || metaMap.get("og:price:amount") || "";
    const metaCurr = metaMap.get("product:price:currency") || metaMap.get("og:price:currency") || "";
    if (metaPrice) price = formatProductPrice(metaPrice, metaCurr);
  }

  return {
    title,
    brand,
    image_url: imageUrl,
    color,
    description,
    price,
    has_product_jsonld: hasProductJsonLd,
    has_og_image: hasOgImage,
  };
}

/**
 * Fetch and parse a public retail product URL (or direct image URL) with SSRF protection
 * and bot-gate detection, returning metadata plus an inline base64 product image when available.
 * @param {string} productUrl - Public `http(s)://` product page or direct image URL.
 * @returns {Promise<Record<string, any>>} Product metadata, image data URL, and status/warning flags.
 */
export async function fetchProductFromUrl(productUrl) {
  const sourceUrl = String(productUrl || "").trim();
  const initialCheck = validatePublicUrl(sourceUrl);
  if (!initialCheck.ok) {
    return {
      ok: false,
      invalid_url: true,
      blocked_by_store: false,
      source_url: sourceUrl,
      error: INVALID_PRODUCT_URL_MSG,
    };
  }

  const page = await fetchPublicUrlBytes(sourceUrl, {
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    maxBytes: PRODUCT_HTML_MAX_BYTES,
    rejectOversized: false,
    timeoutMs: PRODUCT_FETCH_TIMEOUT_MS,
  });
  if (page.invalid_url) {
    return {
      ok: false,
      invalid_url: true,
      blocked_by_store: false,
      source_url: sourceUrl,
      error: INVALID_PRODUCT_URL_MSG,
    };
  }
  if (!page.ok) {
    return {
      ok: false,
      invalid_url: false,
      blocked_by_store: true,
      source_url: sourceUrl,
      error: page.blocked ? BLOCKED_BY_STORE_MSG : UNREADABLE_PRODUCT_MSG,
    };
  }

  const finalUrl = String(page.final_url || sourceUrl);
  const contentType = String(page.content_type || "");
  const rawBytes = page.data || new Uint8Array(0);

  if (contentType.startsWith("image/")) {
    const imgMime = contentType.split(";")[0].trim() || "image/jpeg";
    if (rawBytes.byteLength > 0) {
      return {
        ok: true,
        invalid_url: false,
        blocked_by_store: false,
        source_url: sourceUrl,
        final_url: finalUrl,
        title: "",
        brand: "",
        price: "",
        color: "",
        description: "",
        image_url: finalUrl,
        image_data: `data:${imgMime};base64,${uint8ArrayToBase64(rawBytes)}`,
        url_warning: null,
      };
    }
    return {
      ok: false,
      invalid_url: false,
      blocked_by_store: true,
      source_url: sourceUrl,
      error: UNREADABLE_PRODUCT_MSG,
    };
  }

  const htmlText = new TextDecoder("utf-8", { fatal: false }).decode(rawBytes);
  const meta = extractProductMetadataFromHtml(htmlText);

  if (BOT_GATE_RE.test(htmlText) && !meta.has_product_jsonld && !meta.has_og_image) {
    return {
      ok: false,
      invalid_url: false,
      blocked_by_store: true,
      source_url: sourceUrl,
      error: BLOCKED_BY_STORE_MSG,
    };
  }

  let resolvedImageUrl = "";
  let fetchedImageData = "";
  let urlWarning = null;
  const rawImgUrl = String(meta.image_url || "").trim();

  if (rawImgUrl) {
    let candidateImgUrl = "";
    try {
      candidateImgUrl = new URL(rawImgUrl, finalUrl).href;
    } catch {
      candidateImgUrl = "";
    }
    const imgCheck = candidateImgUrl ? validatePublicUrl(candidateImgUrl) : { ok: false };
    if (imgCheck.ok) {
      resolvedImageUrl = imgCheck.url;
      const imgRes = await fetchPublicUrlBytes(imgCheck.url, {
        accept: "image/*,*/*;q=0.8",
        maxBytes: PRODUCT_IMAGE_MAX_BYTES,
        rejectOversized: true,
        timeoutMs: PRODUCT_FETCH_TIMEOUT_MS,
      });
      const imgCt = String(imgRes.content_type || "");
      const imgBytes = imgRes.data || new Uint8Array(0);
      if (imgRes.ok && imgCt.startsWith("image/") && imgBytes.byteLength > 0) {
        const imgMime = imgCt.split(";")[0].trim() || "image/jpeg";
        fetchedImageData = `data:${imgMime};base64,${uint8ArrayToBase64(imgBytes)}`;
      } else if (meta.title) {
        urlWarning = IMAGE_FETCH_FALLBACK_WARNING;
      }
    } else if (meta.title) {
      urlWarning = IMAGE_FETCH_FALLBACK_WARNING;
    }
  }

  if (!meta.title && !fetchedImageData) {
    return {
      ok: false,
      invalid_url: false,
      blocked_by_store: true,
      source_url: sourceUrl,
      error: UNREADABLE_PRODUCT_MSG,
    };
  }

  return {
    ok: true,
    invalid_url: false,
    blocked_by_store: false,
    source_url: sourceUrl,
    final_url: finalUrl,
    title: meta.title,
    brand: meta.brand,
    price: meta.price,
    color: meta.color,
    description: meta.description,
    image_url: resolvedImageUrl,
    image_data: fetchedImageData,
    url_warning: urlWarning,
  };
}
