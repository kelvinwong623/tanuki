/**
 * Trip packing capsule planner, wardrobe gap / addition suggester,
 * and outfit inspiration photo-to-wardrobe matcher.
 */

import { extractItemColors, hexToRgb, nearestFashionColor } from "../color_utils.js";
import { CATEGORIES, PACKING_STRATEGIES, TREND_PROFILES } from "./constants.js";
import { buildScoredOutfitCandidates, formatAboutMePromptBlock } from "./outfits.js";
import { callAiWithError, parseDataUrl, resolveTextProvider } from "./providers.js";

/**
 * Adjust a scored outfit candidate's priority for multi-day trip packing reuse strategy.
 * @param {Record<string, any>} entry - Scored outfit candidate.
 * @param {Map<string, number>} packedCounts - Reuse counts for already packed item IDs.
 * @param {Set<string>} packedCats - Categories already present in the suitcase.
 * @param {string} strategy - Packing strategy (`minimalist`, `balanced`, or `variety`).
 * @param {string} prevSig - Sorted item-ID signature of the immediately preceding day's outfit.
 * @returns {number} Strategy-adjusted packing score.
 */
function scorePackingCandidate(entry, packedCounts, packedCats, strategy, prevSig) {
  let bonus = 0;
  const sig = (entry.item_ids || []).slice().sort().join(",");
  if (prevSig && sig === prevSig) bonus -= 42;

  for (const item of entry.items || []) {
    const cat = item.category || "tops";
    const uses = packedCounts.get(item.id) || 0;
    const alreadyPacked = uses > 0;
    const hasPackedCat = packedCats.has(cat);

    if (strategy === "minimalist") {
      if (cat === "shoes") bonus += alreadyPacked ? 30 : hasPackedCat ? -12 : 0;
      else if (cat === "outerwear") bonus += alreadyPacked ? 26 : hasPackedCat ? -10 : 0;
      else if (cat === "bottoms") bonus += alreadyPacked ? 24 : hasPackedCat ? -10 : 0;
      else if (cat === "accessories") bonus += alreadyPacked ? 14 : hasPackedCat ? -4 : 0;
      else bonus += alreadyPacked ? -14 : 4;
    } else if (strategy === "balanced") {
      if (cat === "shoes") bonus += alreadyPacked ? 20 : hasPackedCat ? -6 : 0;
      else if (cat === "outerwear") bonus += alreadyPacked ? 18 : hasPackedCat ? -5 : 0;
      else if (cat === "bottoms") bonus += alreadyPacked ? (uses < 2 ? 12 : -4) : 0;
      else if (cat === "accessories") bonus += alreadyPacked ? 8 : 0;
      else bonus += alreadyPacked ? -18 : 4;
    } else {
      // variety
      if (cat === "shoes" || cat === "outerwear") bonus += alreadyPacked ? 6 : 2;
      else bonus += alreadyPacked ? -22 : 6;
    }
  }
  return entry.score + bonus;
}

/**
 * Build a day-by-day trip outfit itinerary and deduplicated capsule packing list.
 * @param {object} [params={}] - Trip planning parameters and optional AI keys.
 * @param {Array<Record<string, any>>} [params.wardrobe=[]] - User wardrobe items.
 * @param {string} [params.destination=""] - Destination name.
 * @param {number} [params.days=4] - Number of trip days (clamped 1-14).
 * @param {string[]|string} [params.occasions=[]] - Planned occasions cycled across days.
 * @param {number} [params.tempF=68] - Expected trip temperature in Fahrenheit.
 * @param {string} [params.condition="mild"] - Expected weather condition.
 * @param {string} [params.strategy="minimalist"] - Packing strategy key.
 * @param {string} [params.trend="balanced"] - Trend profile key.
 * @param {string} [params.geminiApiKey=""] - Gemini API key.
 * @param {string} [params.aiProvider=""] - Preferred AI provider.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @param {string} [params.claudeApiKey=""] - Claude API key.
 * @param {Record<string, any>|null} [params.aboutMe=null] - Optional About Me styling profile.
 * @returns {Promise<Record<string, any>>} Trip itinerary, packing list, reuse stats, and tips.
 */
export async function planTripPacking({
  wardrobe = [],
  destination = "",
  days = 4,
  occasions = [],
  tempF = 68,
  condition = "mild",
  strategy = "minimalist",
  trend = "balanced",
  geminiApiKey = "",
  aiProvider = "",
  openaiApiKey = "",
  claudeApiKey = "",
  aboutMe = null,
}) {
  const numDays = Math.max(1, Math.min(14, Number(days) || 4));
  const cleanStrategy = PACKING_STRATEGIES[strategy] ? strategy : "minimalist";
  const occList = (Array.isArray(occasions) ? occasions : [occasions])
    .map((o) => String(o || "").trim())
    .filter(Boolean);
  const activeOccasions = occList.length ? occList : ["Casual / Sightseeing"];

  if (!wardrobe.length) {
    return {
      destination: destination || "Your Trip",
      days: numDays,
      strategy: cleanStrategy,
      strategy_info: PACKING_STRATEGIES[cleanStrategy],
      days_plan: [],
      packing_list: [],
      summary: { total_days: numDays, unique_pieces: 0, total_outfit_slots: 0, pieces_saved: 0, reused_pieces: 0 },
      packing_tips: ["Add pieces to your wardrobe first so Tanuki can build your trip packing list."],
    };
  }

  const packedCounts = new Map();
  const packedCats = new Set();
  const packedDaysById = new Map();
  const itemById = new Map(wardrobe.map((it) => [it.id, it]));
  const daysPlan = [];
  let prevSig = "";

  // Cache scored candidates per distinct occasion so multi-day trips stay fast
  const candidatesByOcc = new Map();
  for (let d = 0; d < numDays; d++) {
    const dayOcc = activeOccasions[d % activeOccasions.length];
    if (!candidatesByOcc.has(dayOcc)) {
      candidatesByOcc.set(
        dayOcc,
        buildScoredOutfitCandidates({
          wardrobe,
          occasion: dayOcc,
          tempF,
          condition,
          trend,
        }).scored
      );
    }
    const pool = candidatesByOcc.get(dayOcc) || [];
    if (!pool.length) continue;

    let best = pool[0];
    let bestAdjusted = -Infinity;
    for (const candidate of pool.slice(0, 220)) {
      const adj = scorePackingCandidate(candidate, packedCounts, packedCats, cleanStrategy, prevSig);
      if (adj > bestAdjusted) {
        bestAdjusted = adj;
        best = candidate;
      }
    }

    prevSig = (best.item_ids || []).slice().sort().join(",");
    const reusedToday = [];
    for (const item of best.items) {
      const prevUses = packedCounts.get(item.id) || 0;
      if (prevUses > 0) reusedToday.push(item.name);
      packedCounts.set(item.id, prevUses + 1);
      packedCats.add(item.category || "tops");
      if (!packedDaysById.has(item.id)) packedDaysById.set(item.id, []);
      packedDaysById.get(item.id).push(d + 1);
    }

    const piecesStr = best.items.slice(0, 3).map((i) => i.name).join(" + ");
    daysPlan.push({
      day: d + 1,
      occasion: dayOcc,
      items: best.items,
      item_ids: best.item_ids,
      score: best.score,
      harmony_type: best.harmony_type,
      color_palette: best.color_palette,
      reused_pieces: reusedToday,
      stylist_note: `${best.harmony_type}: ${piecesStr} fits ${dayOcc} at ${tempF}°F${reusedToday.length ? ` (reuses ${reusedToday.slice(0, 2).join(", ")})` : ""}.`,
    });
  }

  const packingList = [];
  let totalSlots = 0;
  let reusedCount = 0;
  for (const [id, uses] of packedCounts.entries()) {
    const it = itemById.get(id);
    if (!it) continue;
    totalSlots += uses;
    if (uses > 1) reusedCount += 1;
    packingList.push({
      ...it,
      pack_uses: uses,
      pack_days: packedDaysById.get(id) || [],
    });
  }
  packingList.sort(
    (a, b) => CATEGORIES.indexOf(a.category || "tops") - CATEGORIES.indexOf(b.category || "tops") || b.pack_uses - a.pack_uses
  );

  const uniquePieces = packingList.length;
  const piecesSaved = Math.max(0, totalSlots - uniquePieces);
  const packingTips = [
    `${PACKING_STRATEGIES[cleanStrategy].label}: ${uniquePieces} pieces cover ${daysPlan.length} outfits (${piecesSaved} item slots saved through reuse).`,
    tempF <= 58 || ["rainy", "snowy", "windy"].includes(String(condition).toLowerCase())
      ? `Wear your bulkiest outerwear and shoes on travel day to save luggage space for ${tempF}°F (${condition}) weather.`
      : `Pack lightweight, breathable layers tailored for ${tempF}°F (${condition}) weather.`,
  ];

  let aiWarning = null;
  let aiSourceUsed = null;
  const { provider, apiKey } = resolveTextProvider({
    aiProvider,
    geminiApiKey,
    openaiApiKey,
    claudeApiKey,
  });
  if (apiKey && daysPlan.length) {
    const aboutMeText = formatAboutMePromptBlock(aboutMe);
    const prompt =
      `You are a travel wardrobe stylist. Give 2 concise, practical packing tips for a ${numDays}-day trip to "${destination || "the destination"}" ` +
      `(${tempF}°F, ${condition}, strategy: ${PACKING_STRATEGIES[cleanStrategy].label}). ` +
      `Packed items: ${packingList.slice(0, 14).map((p) => `${p.name} (${p.pack_uses}x)`).join(", ")}.\n` +
      (aboutMeText ? `${aboutMeText}\n` : "") +
      'Return ONLY JSON: {"tips": ["tip 1", "tip 2"]}';
    const aiRes = await callAiWithError(provider, apiKey, prompt);
    if (aiRes.data && Array.isArray(aiRes.data.tips)) {
      aiSourceUsed = provider;
      const cleanAiTips = aiRes.data.tips.map((t) => String(t || "").trim()).filter(Boolean).slice(0, 2);
      if (cleanAiTips.length) packingTips.push(...cleanAiTips);
    } else if (aiRes.error) {
      aiWarning = aiRes.error;
    }
  }

  return {
    destination: destination || "Your Trip",
    days: numDays,
    temp_f: tempF,
    condition,
    strategy: cleanStrategy,
    strategy_info: PACKING_STRATEGIES[cleanStrategy],
    days_plan: daysPlan,
    packing_list: packingList,
    summary: {
      total_days: daysPlan.length,
      unique_pieces: uniquePieces,
      total_outfit_slots: totalSlots,
      pieces_saved: piecesSaved,
      reused_pieces: reusedCount,
    },
    packing_tips: packingTips,
    ...(aiSourceUsed ? { source: aiSourceUsed } : {}),
    ...(aiWarning ? { ai_warning: aiWarning } : {}),
  };
}

/**
 * Build Google Shopping search links for a suggested wardrobe piece.
 * @param {string} queryText - Search query text.
 * @param {boolean} [wantsDeals=false] - Whether to apply Google Shopping sales filter.
 * @returns {Array<{label: string, url: string}>} Shopping link descriptors.
 */
function buildShopLinks(queryText, wantsDeals = false) {
  const q = encodeURIComponent(String(queryText || "").trim());
  return [
    {
      label: wantsDeals ? "Google Shopping (Deals)" : "Google Shopping",
      url: wantsDeals
        ? `https://www.google.com/search?tbm=shop&tbs=mr:1,sales:1&q=${q}`
        : `https://www.google.com/search?tbm=shop&q=${q}`,
    },
  ];
}

/**
 * Suggest high-impact new pieces to expand or fill gaps in the user's wardrobe.
 * Uses AI when a key is supplied, with a deterministic closet-aware fallback engine.
 * @param {object} [params={}] - Suggestion options and optional AI keys.
 * @param {Array<Record<string, any>>} [params.wardrobe=[]] - Current wardrobe items.
 * @param {string} [params.goal="expand_style"] - Styling goal (`expand_style`, `fill_gaps`, `unlock_outfits`).
 * @param {string} [params.trend="balanced"] - Trend profile key.
 * @param {string} [params.category="all"] - Category focus or `"all"`.
 * @param {string} [params.dealPref="any"] - Deal preference (`any` or `deals`).
 * @param {string} [params.maxBudget=""] - Optional max budget text.
 * @param {string} [params.styleNote=""] - Optional user request or context note.
 * @param {string} [params.geminiApiKey=""] - Gemini API key.
 * @param {string} [params.aiProvider=""] - Preferred AI provider.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @param {string} [params.claudeApiKey=""] - Claude API key.
 * @param {Record<string, any>|null} [params.aboutMe=null] - Optional About Me styling profile.
 * @returns {Promise<Record<string, any>>} Closet snapshot and curated piece suggestions.
 */
export async function suggestWardrobeAdditions({
  wardrobe = [],
  goal = "expand_style",
  trend = "balanced",
  category = "all",
  dealPref = "any",
  maxBudget = "",
  styleNote = "",
  geminiApiKey = "",
  aiProvider = "",
  openaiApiKey = "",
  claudeApiKey = "",
  aboutMe = null,
}) {
  const byCat = Object.fromEntries(CATEGORIES.map((c) => [c, []]));
  const subcatSet = new Set();
  const colorCounts = new Map();
  let neutralCount = 0;
  let rainReady = 0;

  for (const it of wardrobe) {
    const c = it.category || "tops";
    if (byCat[c]) byCat[c].push(it);
    if (it.subcategory) subcatSet.add(String(it.subcategory).toLowerCase());
    const col = String(it.primary_color || "Charcoal");
    colorCounts.set(col, (colorCounts.get(col) || 0) + 1);
    const meta = nearestFashionColor(String(it.primary_hex || "#3F3F46"));
    if (meta.is_neutral) neutralCount += 1;
    const wtags = it.weather_tags || [];
    if (wtags.includes("waterproof") || wtags.includes("water-resistant")) rainReady += 1;
  }

  const total = wardrobe.length;
  const neutralPct = total ? Math.round((neutralCount / total) * 100) : 0;
  const accentPct = total ? 100 - neutralPct : 0;
  const pickPairings = (cats) => {
    const names = [];
    for (const cat of cats) {
      for (const it of byCat[cat] || []) {
        if (it.name && !names.includes(it.name)) names.push(it.name);
        if (names.length >= 3) return names;
      }
    }
    return names;
  };

  const trendObj = TREND_PROFILES[trend] || TREND_PROFILES.balanced;
  const lowNote = String(styleNote || "").toLowerCase();
  const wantsDeals =
    dealPref === "deals" ||
    /\b(deal|deals|sale|discount|cheap|budget|affordable|clearance|outlet)\b/.test(lowNote);
  const cleanCat = CATEGORIES.includes(category) ? category : "all";
  const { provider, apiKey } = resolveTextProvider({
    aiProvider,
    geminiApiKey,
    openaiApiKey,
    claudeApiKey,
  });
  let aiWarning = null;

  if (apiKey) {
    const aboutMeText = formatAboutMePromptBlock(aboutMe);
    const closetSummary = {
      total_pieces: total,
      by_category: Object.fromEntries(CATEGORIES.map((c) => [c, byCat[c].length])),
      neutral_pct: neutralPct,
      rain_ready_count: rainReady,
      sample_items: wardrobe.slice(0, 18).map((i) => `${i.primary_color || ""} ${i.name} (${i.category})`.trim()),
    };
    const prompt =
      `You are a personal fashion stylist helping a user discover new pieces to add to their wardrobe.\n` +
      `Goal: ${goal} (expand_style = fresh silhouettes/colors/trends; fill_gaps = missing essentials/weather; unlock_outfits = maximize pairings).\n` +
      `Target trend: ${trendObj.label} — ${trendObj.description}\n` +
      (cleanCat !== "all" ? `Requested category: ${cleanCat}\n` : "") +
      `Deal preference: ${dealPref}${maxBudget ? `, Max budget: ${maxBudget}` : ""}\n` +
      (styleNote ? `User request/context: "${styleNote}"\n` : "") +
      (aboutMeText ? `${aboutMeText}\n` : "") +
      `Current closet: ${JSON.stringify(closetSummary)}\n` +
      "Return ONLY valid JSON with 4 specific piece suggestions:\n" +
      '{"suggestions":[{"name":"piece name","category":"tops|bottoms|outerwear|dresses|shoes|accessories","subcategory":"specific type","color_name":"Color","color_hex":"#HEX","est_price":"e.g. $65-$110","deal_tip":"short tip on finding deals or quality value","search_query":"concise shopping search query","why_it_fits":"2 sentences explaining why it looks great and fits their request","pairs_with":["exact item name from sample_items"],"outfits_unlocked":5,"trend_tag":"trend label"}]}';

    const aiRes = await callAiWithError(provider, apiKey, prompt);
    if (aiRes.data && Array.isArray(aiRes.data.suggestions) && aiRes.data.suggestions.length) {
      const cleaned = aiRes.data.suggestions.slice(0, 5).map((s, idx) => {
        const name = String(s.name || "Curated Piece");
        const query = String(s.search_query || name).trim();
        return {
          id: `sug-ai-${Date.now()}-${idx}`,
          name,
          category: CATEGORIES.includes(s.category) ? s.category : "tops",
          subcategory: String(s.subcategory || "Editorial Piece"),
          color_name: String(s.color_name || "Olive"),
          color_hex: /^#[0-9a-f]{6}$/i.test(String(s.color_hex || "")) ? s.color_hex : "#556B2F",
          est_price: String(s.est_price || (maxBudget ? `Within ${maxBudget}` : "$60–$120")),
          deal_tip: String(
            s.deal_tip ||
              (wantsDeals
                ? "Check end-of-season sales, outlet stores, or price-drop alerts."
                : "Prioritize natural fibers and versatile tailoring.")
          ),
          shop_links: buildShopLinks(query, wantsDeals),
          why_it_fits: String(s.why_it_fits || "Expands your wardrobe silhouette and pairs smoothly with your existing neutrals."),
          pairs_with: Array.isArray(s.pairs_with) ? s.pairs_with.map(String).slice(0, 3) : pickPairings(["bottoms", "tops", "shoes"]),
          outfits_unlocked: Math.max(2, Math.min(20, Number(s.outfits_unlocked) || 5)),
          trend_tag: String(s.trend_tag || trendObj.label),
        };
      });
      return {
        source: provider,
        goal,
        trend_label: trendObj.label,
        closet_snapshot: { total, neutral_pct: neutralPct, accent_pct: accentPct, rain_ready: rainReady },
        suggestions: cleaned,
      };
    }
    if (aiRes.error) aiWarning = aiRes.error;
  }

  // Deterministic smart wardrobe-expansion & gap suggestions
  const pool = [
    {
      id: "sug-sage-overshirt",
      name: "Washed Sage Relaxed Linen Overshirt",
      category: "outerwear",
      subcategory: "Field / Utility Jacket",
      color_name: "Sage",
      color_hex: "#6B7F6E",
      why_it_fits: "Introduces a soft muted earth tone that flatters both warm and cool undertones without feeling loud—an easy way to step beyond basic black/grey.",
      pairs_with: pickPairings(["tops", "bottoms", "shoes"]),
      outfits_unlocked: Math.max(3, Math.min(12, byCat.bottoms.length * 2 || 5)),
      trend_tag: "Coastal / Relaxed Layering",
      priority: neutralPct >= 70 ? 95 : 80,
    },
    {
      id: "sug-espresso-loafers",
      name: "Espresso Leather Penny Loafers",
      category: "shoes",
      subcategory: "Loafers",
      color_name: "Espresso",
      color_hex: "#3B2314",
      why_it_fits: "Elevates casual tees and denim into smart-casual outfits in one step, giving you a polished alternative to sneakers.",
      pairs_with: pickPairings(["bottoms", "outerwear", "tops"]),
      outfits_unlocked: Math.max(4, Math.min(14, (byCat.tops.length + byCat.bottoms.length) || 6)),
      trend_tag: "Quiet Luxury",
      priority: !subcatSet.has("loafers") ? 92 : 60,
    },
    {
      id: "sug-cobalt-knit",
      name: "Cobalt Fine-Gauge Merino Crewneck",
      category: "tops",
      subcategory: "Crewneck Sweater",
      color_name: "Cobalt",
      color_hex: "#1D4ED8",
      why_it_fits: "Adds an unexpected editorial pop of cool color that pairs effortlessly with charcoal, ivory, sand, and indigo denim.",
      pairs_with: pickPairings(["bottoms", "outerwear", "shoes"]),
      outfits_unlocked: Math.max(3, Math.min(10, byCat.bottoms.length * 2 || 4)),
      trend_tag: "Editorial Color Pop",
      priority: goal === "expand_style" ? 94 : 76,
    },
    {
      id: "sug-stone-trench",
      name: "Stone Water-Resistant Mac Trench",
      category: "outerwear",
      subcategory: "Trench Coat",
      color_name: "Stone",
      color_hex: "#D6D3D1",
      why_it_fits: "Covers rainy commutes while brightening dark winter and fall looks with clean architectural drape.",
      pairs_with: pickPairings(["tops", "bottoms", "shoes"]),
      outfits_unlocked: Math.max(4, Math.min(12, byCat.tops.length + 2 || 5)),
      trend_tag: "All-Weather Tailoring",
      priority: rainReady === 0 || goal === "fill_gaps" ? 96 : 75,
    },
    {
      id: "sug-pleated-wide",
      name: "Oatmeal Pleated Wide-Leg Trousers",
      category: "bottoms",
      subcategory: "Tailored Trousers",
      color_name: "Oatmeal",
      color_hex: "#E7DFD3",
      why_it_fits: "Shifts your silhouette toward relaxed modern tailoring—lighter and softer than dark trousers while pairing with every top you own.",
      pairs_with: pickPairings(["tops", "outerwear", "shoes"]),
      outfits_unlocked: Math.max(4, Math.min(14, byCat.tops.length * 2 || 6)),
      trend_tag: trendObj.label,
      priority: goal === "unlock_outfits" || goal === "expand_style" ? 91 : 78,
    },
    {
      id: "sug-burgundy-scarf-bag",
      name: "Oxblood Structured Crossbody Bag",
      category: "accessories",
      subcategory: "Bag",
      color_name: "Burgundy",
      color_hex: "#6B1D2F",
      why_it_fits: "A rich jewel-toned accessory lets you experiment with bold color in a low-risk 10% accent dose across neutral outfits.",
      pairs_with: pickPairings(["outerwear", "tops", "shoes"]),
      outfits_unlocked: Math.max(5, Math.min(15, total || 6)),
      trend_tag: "60-30-10 Accent",
      priority: byCat.accessories.length <= 1 ? 89 : 70,
    },
  ];

  const budgetText = maxBudget ? `Target ${maxBudget}` : wantsDeals ? "$35–$85 (on sale)" : "$65–$140";
  const tagged = pool.map((item) => {
    let score = item.priority;
    if (cleanCat !== "all") score += item.category === cleanCat ? 60 : -40;
    const text = `${item.name} ${item.subcategory} ${item.color_name} ${item.why_it_fits} ${item.trend_tag}`.toLowerCase();
    if (lowNote) {
      for (const w of lowNote.split(/[^a-z0-9]+/).filter((x) => x.length >= 3)) {
        if (text.includes(w) || item.category.includes(w)) score += 20;
      }
    }
    return {
      ...item,
      est_price: item.est_price || budgetText,
      deal_tip:
        item.deal_tip ||
        (wantsDeals
          ? "Check seasonal sales, Nordstrom Rack, or Uniqlo promos for 25–40% off."
          : "Focus on breathable natural fibers and versatile cut."),
      shop_links: buildShopLinks(item.name, wantsDeals),
      _score: score,
    };
  });
  tagged.sort((a, b) => b._score - a._score);
  return {
    source: "smart-engine",
    goal,
    trend_label: trendObj.label,
    closet_snapshot: { total, neutral_pct: neutralPct, accent_pct: accentPct, rain_ready: rainReady },
    suggestions: tagged.slice(0, 4),
    ...(aiWarning ? { ai_warning: aiWarning } : {}),
  };
}

/**
 * Normalize a 3- or 6-digit hex color string to uppercase `#RRGGBB`, or return empty string if invalid.
 * @param {string} raw - Raw hex color string with or without leading `#`.
 * @returns {string} Canonical uppercase `#RRGGBB` string or `""`.
 */
export function normalizeHexStr(raw) {
  let cleaned = String(raw || "").trim().toUpperCase();
  if (!cleaned) return "";
  if (!cleaned.startsWith("#")) cleaned = `#${cleaned}`;
  if (/^#[0-9A-F]{3}$/.test(cleaned)) {
    cleaned = `#${cleaned[1]}${cleaned[1]}${cleaned[2]}${cleaned[2]}${cleaned[3]}${cleaned[3]}`;
  }
  return /^#[0-9A-F]{6}$/.test(cleaned) ? cleaned : "";
}

/**
 * Compute Euclidean distance between two `#RRGGBB` colors in RGB space.
 * @param {string} hexA - First hex color.
 * @param {string} hexB - Second hex color.
 * @returns {number} Euclidean RGB distance (0 to ~441.67).
 */
export function rgbDistance(hexA, hexB) {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  return Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2);
}

/**
 * Normalize a free-form formality label into `"casual"`, `"semi_formal"`, or `"formal"`.
 * @param {string} raw - Raw formality string from AI or user input.
 * @returns {"casual"|"semi_formal"|"formal"} Canonical formality tier.
 */
function clampFormalityLabel(raw) {
  const val = String(raw || "").trim().toLowerCase().replace(/[-\s]+/g, "_");
  if (val === "casual" || val === "semi_formal" || val === "formal") return val;
  if (val === "smart_casual" || val === "business_casual" || val === "elevated" || val === "semiformal") {
    return "semi_formal";
  }
  if (val === "dressy" || val === "black_tie" || val === "business_formal") return "formal";
  return "casual";
}

/**
 * Match garments visible in an outfit inspiration photo against the user's wardrobe catalog.
 * Uses AI Vision when available and falls back to local RGB color-band matching otherwise.
 * @param {object} [params={}] - Photo matching parameters and optional AI keys.
 * @param {string} [params.imageData=""] - Outfit inspiration photo data URL.
 * @param {Array<Record<string, any>>} [params.wardrobe=[]] - User wardrobe items.
 * @param {Record<string, string>|null} [params.colorBands=null] - Optional client-sampled color bands (`top_hex`, `outerwear_hex`, `bottom_hex`, `shoes_hex`).
 * @param {string} [params.geminiApiKey=""] - Gemini API key.
 * @param {string} [params.aiProvider=""] - Preferred AI provider.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @param {string} [params.claudeApiKey=""] - Claude API key.
 * @returns {Promise<Record<string, any>>} Matched items, unmatched pieces, detected colors, and formality estimate.
 */
export async function matchOutfitPhoto({
  imageData = "",
  wardrobe = [],
  colorBands = null,
  geminiApiKey = "",
  aiProvider = "",
  openaiApiKey = "",
  claudeApiKey = "",
} = {}) {
  const items = (Array.isArray(wardrobe) ? wardrobe : []).filter(
    (it) => it && typeof it === "object" && String(it.id || "").trim()
  );
  const validIds = new Map(items.map((it) => [String(it.id), it]));

  const catalog = items.slice(0, 80).map((it) => {
    const parsedForm = Number.parseInt(String(it.formality ?? 2), 10);
    return {
      id: String(it.id),
      name: String(it.name || "").slice(0, 60),
      category: String(it.category || ""),
      subcategory: String(it.subcategory || ""),
      brand: String(it.brand || "").slice(0, 40),
      primary_color: String(it.primary_color || ""),
      colors: extractItemColors(it).slice(0, 3).map((c) => c.name),
      formality: Number.isFinite(parsedForm) ? parsedForm : 2,
      fabric: String(it.fabric || "").slice(0, 30),
    };
  });

  const parsedImg = parseDataUrl(imageData);
  const { provider, apiKey } = resolveTextProvider({
    aiProvider,
    geminiApiKey,
    openaiApiKey,
    claudeApiKey,
  });
  let aiWarning = null;

  if (apiKey && parsedImg?.data) {
    const prompt =
      "Analyze the outfit worn in this photo and match visible garments to the user's wardrobe catalog JSON below.\n" +
      `Catalog: ${JSON.stringify(catalog)}\n` +
      "Return ONLY valid JSON:\n" +
      '{"outfit_name":"short editorial look name","formality_estimate":"casual|semi_formal|formal",' +
      '"detected_colors":[{"name":"Color","hex":"#RRGGBB"}],' +
      '"matched_items":[{"item_id":"EXACT id from catalog","role":"top|outerwear|bottom|dress|shoes|accessory","confidence":0.85,"reason":"concise reason"}],' +
      '"unmatched_items":[{"role":"top|outerwear|bottom|dress|shoes|accessory","description":"visible piece not in closet","color":"Color","category":"tops|bottoms|outerwear|dresses|shoes|accessories"}]}\n' +
      "Only include item_id values that appear verbatim in Catalog. Do not repeat an item_id.";

    const aiRes = await callAiWithError(provider, apiKey, prompt, parsedImg.data, parsedImg.mimeType, {
      timeoutMs: 22000,
      maxOutputTokens: 900,
    });
    if (aiRes.data && typeof aiRes.data === "object") {
      const data = aiRes.data;
      const detectedColors = [];
      const seenHexes = new Set();
      for (const entry of (Array.isArray(data.detected_colors) ? data.detected_colors : []).slice(0, 8)) {
        if (!entry || typeof entry !== "object") continue;
        const hx = normalizeHexStr(entry.hex);
        if (!hx || seenHexes.has(hx)) continue;
        seenHexes.add(hx);
        const name = String(entry.name || nearestFashionColor(hx).name).trim().slice(0, 40);
        detectedColors.push({ name, hex: hx });
      }

      const matchedItems = [];
      const seenItemIds = new Set();
      for (const entry of Array.isArray(data.matched_items) ? data.matched_items : []) {
        if (!entry || typeof entry !== "object") continue;
        const itemId = String(entry.item_id || "").trim();
        if (!itemId || !validIds.has(itemId) || seenItemIds.has(itemId)) continue;
        seenItemIds.add(itemId);
        const rawConf =
          entry.confidence === "" ||
          entry.confidence == null ||
          (typeof entry.confidence === "string" && !entry.confidence.trim())
            ? 0.7
            : Number(entry.confidence);
        const conf = Number.isFinite(rawConf)
          ? Math.round(Math.max(0, Math.min(1, rawConf)) * 100) / 100
          : 0.7;
        matchedItems.push({
          item_id: itemId,
          role: String(entry.role || validIds.get(itemId)?.category || "piece").trim().slice(0, 30),
          confidence: conf,
          reason: String(entry.reason || "Visual match from photo.").trim().slice(0, 160),
        });
      }

      const unmatchedItems = [];
      for (const entry of (Array.isArray(data.unmatched_items) ? data.unmatched_items : []).slice(0, 8)) {
        if (!entry || typeof entry !== "object") continue;
        const rawCat = String(entry.category || "").trim().toLowerCase();
        const cat = CATEGORIES.includes(rawCat) ? rawCat : "tops";
        unmatchedItems.push({
          role: String(entry.role || cat).trim().slice(0, 30),
          description: String(entry.description || "Unmatched piece").trim().slice(0, 120),
          color: String(entry.color || "").trim().slice(0, 40),
          category: cat,
        });
      }

      return {
        source: provider,
        outfit_name: String(data.outfit_name || "Matched Outfit Look").trim().slice(0, 80),
        formality_estimate: clampFormalityLabel(data.formality_estimate),
        detected_colors: detectedColors,
        matched_items: matchedItems,
        unmatched_items: unmatchedItems,
      };
    }
    if (aiRes.error) aiWarning = aiRes.error;
  }

  // Fallback: local RGB Euclidean color match against provided colorBands
  const bands = colorBands && typeof colorBands === "object" && !Array.isArray(colorBands) ? colorBands : {};
  const slots = [
    ["top_hex", "top", ["tops", "dresses"], "tops"],
    ["outerwear_hex", "outerwear", ["outerwear"], "outerwear"],
    ["bottom_hex", "bottom", ["bottoms"], "bottoms"],
    ["shoes_hex", "shoes", ["shoes"], "shoes"],
  ];

  const detectedColorsFb = [];
  const seenFbHex = new Set();
  const matchedFb = [];
  const unmatchedFb = [];
  const usedIds = new Set();

  for (const [bandKey, role, slotCats, defaultCat] of slots) {
    const bandHex = normalizeHexStr(bands[bandKey]);
    if (!bandHex) continue;
    const colorMeta = nearestFashionColor(bandHex);
    const colorName = String(colorMeta.name);
    if (!seenFbHex.has(bandHex)) {
      seenFbHex.add(bandHex);
      detectedColorsFb.push({ name: colorName, hex: bandHex });
    }

    let bestItem = null;
    let bestDist = Infinity;
    for (const it of items) {
      const itemId = String(it.id);
      if (usedIds.has(itemId) || !slotCats.includes(String(it.category || ""))) continue;
      const itemColors = extractItemColors(it);
      let minDist = Infinity;
      for (const c of itemColors) {
        const d = rgbDistance(bandHex, c.hex);
        if (d < minDist) minDist = d;
      }
      if (minDist < bestDist) {
        bestDist = minDist;
        bestItem = it;
      }
    }

    if (bestItem && bestDist <= 110) {
      const bestId = String(bestItem.id);
      usedIds.add(bestId);
      const confidence = Math.round(Math.max(0.1, Math.min(1, 1 - bestDist / 160)) * 100) / 100;
      matchedFb.push({
        item_id: bestId,
        role,
        confidence,
        reason: `Color match to ${colorName} (${bandHex}) — RGB distance ${Math.round(bestDist)}.`,
      });
    } else {
      unmatchedFb.push({
        role,
        description: `${colorName} ${role}`,
        color: colorName,
        category: defaultCat,
      });
    }
  }

  let formalityEst = "casual";
  if (matchedFb.length) {
    const sum = matchedFb.reduce((acc, m) => {
      const parsedForm = Number.parseInt(String(validIds.get(m.item_id)?.formality ?? 2), 10);
      return acc + (Number.isFinite(parsedForm) ? parsedForm : 2);
    }, 0);
    const avg = sum / matchedFb.length;
    formalityEst = avg >= 3.5 ? "formal" : avg >= 2.5 ? "semi_formal" : "casual";
  }

  const outfitName = detectedColorsFb.length
    ? `${detectedColorsFb[0].name} Inspo Look`
    : "Photo Color-Match Look";

  return {
    source: "local-color-match",
    outfit_name: outfitName,
    formality_estimate: formalityEst,
    detected_colors: detectedColorsFb,
    matched_items: matchedFb,
    unmatched_items: unmatchedFb,
    ...(aiWarning ? { ai_warning: aiWarning } : {}),
  };
}
