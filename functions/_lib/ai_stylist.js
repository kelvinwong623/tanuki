/** AI garment scanning (Gemini Vision + Local Smart Scan) and fashion outfit engine for Cloudflare Pages. */

import {
  evaluatePaletteHarmony,
  extractItemColors,
  nearestFashionColor,
  normalizeColorList,
} from "./color_utils.js";

export const CATEGORIES = ["tops", "bottoms", "outerwear", "dresses", "shoes", "accessories"];

export const GEMINI_TEXT_VISION_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
  "gemini-3.1-flash-lite",
  "gemini-flash-latest",
  "gemini-2.5-flash-lite",
];

export const GEMINI_IMAGE_MODELS = [
  "gemini-3.1-flash-lite-image",
  "gemini-nano-banana-2.1",
  "gemini-3.1-flash-image",
  "gemini-2.5-flash-image",
];

const TEXT_VISION_FEATURES = [
  "Photo Scan",
  "Stylist",
  "Trip Planner",
  "Piece Suggester",
  "Look Concepts",
];
const IMAGE_GEN_FEATURES = ["AI Lookbook Images", "Virtual Try-On"];
const FEATURE_CHECK_SWATCH_PROMPT = "A plain minimalist off-white studio fabric swatch";
const PAID_TIER_BILLING_ERROR =
  "Nano Banana / Gemini image models require Google AI Studio Paid Tier billing. " +
  "Photo Scan, Stylist, Trip Planner, Piece Suggester, and Look Concepts work on the Free Tier.";

export const DEFAULT_SUBCATEGORIES = {
  tops: ["T-Shirt", "Button-Up Shirt", "Crewneck Sweater", "Turtleneck", "Cardigan", "Hoodie / Sweatshirt", "Knit Top", "Polo", "Tank / Camisole", "Blouse"],
  bottoms: ["Straight Jeans", "Wide-Leg Jeans", "Slim Jeans", "Tailored Trousers", "Chinos", "Shorts", "Midi Skirt", "Mini Skirt", "Joggers / Sweatpants", "Cargo Pants"],
  outerwear: ["Overcoat", "Trench Coat", "Blazer", "Field / Utility Jacket", "Bomber Jacket", "Denim Jacket", "Leather Jacket", "Puffer / Parka", "Rain Shell"],
  dresses: ["Midi Dress", "Maxi Dress", "Mini Dress", "Slip Dress", "Shirt Dress", "Jumpsuit / Romper"],
  shoes: ["Low-Top Sneakers", "Running Sneakers", "Chelsea Boots", "Lace-Up Boots", "Loafers", "Dress Shoes / Oxfords", "Heels / Pumps", "Sandals / Slides", "Flats / Mules"],
  accessories: ["Tote Bag", "Crossbody Bag", "Backpack", "Belt", "Scarf", "Hat / Cap", "Beanie", "Watch / Jewelry", "Sunglasses"],
};

export const TREND_PROFILES = {
  balanced: {
    label: "Current Mix (2026 Editorial)",
    description: "Balanced modern styling blending clean tailoring, relaxed proportions, and tonal layers.",
    preferred_colors: ["ivory", "espresso", "navy", "charcoal", "camel", "burgundy", "olive", "cream", "denim"],
    preferred_fits: ["relaxed", "tailored", "straight", "boxy", "regular"],
    preferred_tags: ["minimal", "tailored", "classic", "casual", "elevated", "layered"],
    tip: "Modern Editorial Balance: Clean anchor pieces paired with one relaxed or tactile element.",
  },
  "quiet-luxury": {
    label: "Quiet Luxury & Tailoring",
    description: "Understated tonal neutrals, crisp tailoring, cashmere/wool textures, and zero loud logos.",
    preferred_colors: ["ivory", "cream", "oatmeal", "camel", "espresso", "charcoal", "navy", "black", "stone", "taupe"],
    preferred_fits: ["tailored", "relaxed", "wide", "straight"],
    preferred_tags: ["minimal", "tailored", "classic", "elevated", "smart", "knit", "linen", "wool"],
    tip: "Quiet Luxury: Stick to rich neutrals and let drape, texture, and tailoring do the talking.",
  },
  "90s-relaxed": {
    label: "90s Relaxed Heritage",
    description: "Straight or wide-leg denim, boxy tees, vintage leather or suede layers, and clean retro sneakers.",
    preferred_colors: ["denim", "white", "black", "grey", "navy", "espresso", "burgundy", "olive"],
    preferred_fits: ["relaxed", "boxy", "wide", "straight", "oversized"],
    preferred_tags: ["vintage", "90s", "denim", "casual", "street", "retro", "relaxed"],
    tip: "90s Heritage Proportion: Ground a boxy or relaxed top with straight-leg denim and clean low-profile shoes.",
  },
  "utility-earth": {
    label: "Utility & Gorpcore Edge",
    description: "Earth-toned layers, weatherproof technical shells, cargo/utility textures, and sturdy footwear.",
    preferred_colors: ["olive", "sage", "khaki", "sand", "charcoal", "black", "rust", "terracotta", "forest"],
    preferred_fits: ["relaxed", "oversized", "regular"],
    preferred_tags: ["utility", "gorpcore", "outdoor", "technical", "cargo", "street", "layered"],
    tip: "Utility Styling: Pair rugged earth tones or technical outerwear with clean neutral base layers.",
  },
  "espresso-burgundy": {
    label: "Espresso, Burgundy & Cream",
    description: "2026 standout palette: deep espresso and wine/burgundy tones softened with butter cream or ivory.",
    preferred_colors: ["espresso", "chocolate", "burgundy", "oxblood", "ivory", "butter", "cream", "camel", "sand"],
    preferred_fits: ["tailored", "relaxed", "regular"],
    preferred_tags: ["editorial", "elevated", "date", "autumn", "smart", "classic"],
    tip: "Espresso & Burgundy Trend: Swap stark black for rich espresso brown or oxblood, brightened with warm ivory.",
  },
  "smart-athleisure": {
    label: "Smart Athleisure",
    description: "Structured coats or crisp overshirts layered cleanly over relaxed knits, joggers, or sleek sneakers.",
    preferred_colors: ["grey", "black", "white", "navy", "sage", "stone", "charcoal"],
    preferred_fits: ["relaxed", "slim", "regular", "boxy"],
    preferred_tags: ["athleisure", "sporty", "minimal", "casual", "travel", "comfort"],
    tip: "High-Low Sport Chic: Elevate comfortable basics by topping them with a structured jacket or trench.",
  },
  "preppy-layered": {
    label: "Preppy Layered",
    description: "Crisp oxfords, fine knits draped or layered, tailored chinos/pleated bottoms, and loafers.",
    preferred_colors: ["navy", "powder", "ivory", "camel", "burgundy", "forest", "khaki", "white"],
    preferred_fits: ["regular", "tailored", "relaxed"],
    preferred_tags: ["preppy", "ivy", "classic", "smart", "layered", "knit"],
    tip: "Modern Prep: Contrast crisp shirting with textured knitwear and heritage loafers or clean sneakers.",
  },
};

function extractJsonBlock(text) {
  let cleaned = String(text || "").trim();
  const fence = cleaned.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/);
  if (fence) cleaned = fence[1];
  else {
    const brace = cleaned.match(/(\{[\s\S]*\})/);
    if (brace) cleaned = brace[1];
  }
  return JSON.parse(cleaned);
}

function isPaidTierMessage(rawMsg = "") {
  const low = String(rawMsg || "").trim().toLowerCase();
  return ["limit: 0", "free tier", "free_tier", "billing", "not enabled", "paid tier"].some((k) =>
    low.includes(k)
  );
}

function isInvalidKeyClassified(classifiedMsg = "") {
  const low = String(classifiedMsg || "").toLowerCase();
  return low.includes("api key is invalid") || low.includes("lacks permission");
}

export function buildGenerationConfig(
  model,
  maxOutputTokens = null,
  useJson = true,
  temperature = 0.25
) {
  const low = String(model || "").trim().toLowerCase();
  const isGemini4 = low.startsWith("gemini-4") || low.includes("/gemini-4");
  const cfg = {};
  if (!isGemini4) {
    cfg.temperature = temperature;
  }
  if (useJson) {
    cfg.responseMimeType = "application/json";
  }
  if (maxOutputTokens !== null && maxOutputTokens !== undefined) {
    const tok = Number(maxOutputTokens);
    cfg.maxOutputTokens = isGemini4 ? Math.max(tok, 2048) : tok;
  }
  if (isGemini4) {
    cfg.thinkingConfig = { thinkingLevel: "low" };
  }
  return cfg;
}

function timeoutSignal(timeoutMs) {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
}

export function classifyGeminiError(status = 0, rawMsg = "") {
  const msg = String(rawMsg || "").trim();
  const low = msg.toLowerCase();
  if (["api key", "api_key_invalid", "unauthenticated"].some((k) => low.includes(k))) {
    return "Your Gemini API key is invalid or lacks permission. Check or replace it in Settings.";
  }
  if (isPaidTierMessage(msg)) {
    return PAID_TIER_BILLING_ERROR;
  }
  if (status === 401 || status === 403 || low.includes("permission")) {
    return "Your Gemini API key is invalid or lacks permission. Check or replace it in Settings.";
  }
  if (status === 429 || ["quota", "rate limit", "resource_exhausted"].some((k) => low.includes(k))) {
    return "Your Gemini API quota is temporarily exceeded. Wait a minute or check your Google AI Studio quota.";
  }
  if (status === 404 || ["not found", "not supported", "no longer available"].some((k) => low.includes(k))) {
    return msg
      ? `The requested Gemini model isn't available for this API key (${msg}).`
      : "The requested Gemini model isn't available for this API key.";
  }
  if (status >= 500) {
    return "Google's Gemini service is temporarily busy. Please try again in a moment.";
  }
  return msg || "Gemini AI request failed. Please try again.";
}

async function readGeminiHttpError(resp) {
  let rawMsg = `Gemini API returned HTTP ${resp.status}`;
  try {
    const errBody = await resp.json();
    const errObj = errBody?.error;
    if (errObj && typeof errObj === "object") {
      if (errObj.message) rawMsg = String(errObj.message);
      if (Array.isArray(errObj.details)) {
        const reasons = errObj.details
          .filter((d) => d && typeof d === "object" && d.reason)
          .map((d) => String(d.reason));
        if (reasons.length && !reasons.some((r) => rawMsg.toLowerCase().includes(r.toLowerCase()))) {
          rawMsg = `${rawMsg} (${reasons.join(", ")})`;
        }
      }
    }
  } catch {
    // ignore JSON parse failure
  }
  return classifyGeminiError(resp.status, rawMsg);
}

async function callGeminiWithError(
  apiKey,
  prompt,
  imageB64 = null,
  mimeType = "image/jpeg",
  { timeoutMs = 20000, maxOutputTokens = null, extraImages = null } = {}
) {
  const key = String(apiKey || "").trim();
  if (!key) return { data: null, error: null };
  const parts = [{ text: prompt }];
  if (imageB64) {
    parts.push({ inline_data: { mime_type: mimeType || "image/jpeg", data: imageB64 } });
  }
  if (Array.isArray(extraImages)) {
    for (const entry of extraImages) {
      if (Array.isArray(entry) && entry[0]) {
        parts.push({ inline_data: { mime_type: entry[1] || "image/jpeg", data: entry[0] } });
      }
    }
  }

  const models = GEMINI_TEXT_VISION_MODELS;
  let lastError = null;
  let sawUnavailable = false;

  const tryModel = async (model) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: buildGenerationConfig(model, maxOutputTokens, true),
        }),
        signal: timeoutSignal(timeoutMs),
      });
      if (!resp.ok) {
        const err = await readGeminiHttpError(resp);
        if (isInvalidKeyClassified(err)) {
          return { data: null, error: err, retry: false, unavailable: false };
        }
        const unavail =
          resp.status === 400 ||
          resp.status === 404 ||
          resp.status >= 500 ||
          err.toLowerCase().includes("model isn't available");
        if (unavail || isPaidTierMessage(err)) {
          return { data: null, error: err, retry: true, unavailable: unavail };
        }
        return { data: null, error: err, retry: false, unavailable: false };
      }
      const body = await resp.json();
      const candidates = body?.candidates || [];
      if (!candidates.length) {
        return { data: null, error: "Gemini returned an empty response.", retry: false, unavailable: false };
      }
      const textParts = candidates[0]?.content?.parts || [];
      const nonThought = textParts.filter((p) => p && typeof p === "object" && !p.thought);
      const combined = nonThought.map((p) => p.text || "").join("\n");
      if (!combined.trim()) {
        return { data: null, error: "Gemini returned an empty response.", retry: false, unavailable: false };
      }
      const parsed = extractJsonBlock(combined);
      return parsed
        ? { data: parsed, error: null, retry: false, unavailable: false }
        : { data: null, error: "Gemini returned an unexpected response format.", retry: false, unavailable: false };
    } catch (err) {
      if (err instanceof SyntaxError) {
        return { data: null, error: "Gemini returned an unexpected response format.", retry: false, unavailable: false };
      }
      return {
        data: null,
        error: `Could not reach Google Gemini (${err?.message || "network error"}).`,
        retry: true,
        unavailable: false,
      };
    }
  };

  for (const model of models) {
    const r = await tryModel(model);
    if (r.data !== null) return { data: r.data, error: null };
    if (r.error) lastError = r.error;
    if (r.unavailable) sawUnavailable = true;
    if (!r.retry) return { data: null, error: lastError };
  }

  if (sawUnavailable) {
    const discovered = await discoverGeminiFlashModel(key);
    if (discovered && !models.includes(discovered)) {
      const r = await tryModel(discovered);
      if (r.data !== null) return { data: r.data, error: null };
      if (r.error) lastError = r.error;
    }
  }

  return { data: null, error: lastError || "The requested Gemini model isn't available for this API key." };
}

async function callGemini(apiKey, prompt, imageB64 = null, mimeType = "image/jpeg", options = {}) {
  const res = await callGeminiWithError(apiKey, prompt, imageB64, mimeType, options);
  return res.data;
}

function normalizeSubcategory(cat, rawSubcat) {
  const cleaned = String(rawSubcat || "").trim().slice(0, 50);
  const defaults = DEFAULT_SUBCATEGORIES[cat] || [];
  if (!cleaned) return defaults[0] || "Everyday Piece";
  const low = cleaned.toLowerCase();
  const synonyms = {
    "boxy t-shirt": "T-Shirt",
    "t-shirt / top": "T-Shirt",
    "casual top": "T-Shirt",
    tee: "T-Shirt",
    "crewneck knit": "Crewneck Sweater",
    "knitwear / sweater": "Crewneck Sweater",
    sweater: "Crewneck Sweater",
    jeans: "Straight Jeans",
    trousers: "Tailored Trousers",
    "active / lounge pants": "Joggers / Sweatpants",
    skirt: "Midi Skirt",
    coat: "Overcoat",
    "field / shell jacket": "Field / Utility Jacket",
    jacket: "Field / Utility Jacket",
    dress: "Midi Dress",
    sneakers: "Low-Top Sneakers",
    boots: "Chelsea Boots",
    "dress shoes / loafers": "Loafers",
    sandals: "Sandals / Slides",
    accessory: "Tote Bag",
  };
  if (synonyms[low]) return synonyms[low];
  const found = defaults.find((o) => o.toLowerCase() === low);
  if (found) return found;
  return cleaned
    .split(/\s+/)
    .map((w) => (w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ");
}

function normalizeGarmentFields(raw, fallbackHex = "#3F3F46") {
  let cat = String(raw.category || "tops").toLowerCase().trim();
  if (!CATEGORIES.includes(cat)) {
    const alias = {
      top: "tops", shirt: "tops", shirts: "tops",
      bottom: "bottoms", pants: "bottoms", jeans: "bottoms",
      coat: "outerwear", jacket: "outerwear", dress: "dresses",
      shoe: "shoes", footwear: "shoes", accessory: "accessories",
    };
    cat = alias[cat] || "tops";
  }

  let rawPrimary = String(raw.primary_hex || fallbackHex).trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(rawPrimary)) rawPrimary = fallbackHex;
  const rawSecondary = String(raw.secondary_hex || "").trim();

  const colors = normalizeColorList(raw.colors, rawPrimary, rawSecondary);
  const primaryHex = colors[0].hex;
  const primaryColor = colors[0].name;
  const subcat = normalizeSubcategory(cat, raw.subcategory);

  let formality = parseInt(raw.formality ?? 2, 10);
  if (Number.isNaN(formality)) formality = 2;
  formality = Math.max(1, Math.min(5, formality));

  let seasons = raw.seasons || ["spring", "summer", "fall"];
  if (typeof seasons === "string") {
    seasons = seasons.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  }
  let validSeasons = seasons.filter((s) => ["spring", "summer", "fall", "winter"].includes(s));
  if (!validSeasons.length) validSeasons = ["spring", "fall"];

  let tempMin = parseInt(raw.temp_min_f ?? 50, 10);
  let tempMax = parseInt(raw.temp_max_f ?? 78, 10);
  if (Number.isNaN(tempMin)) tempMin = 50;
  if (Number.isNaN(tempMax)) tempMax = 78;
  if (tempMin > tempMax) [tempMin, tempMax] = [tempMax, tempMin];

  let weatherTags = raw.weather_tags || [];
  if (typeof weatherTags === "string") {
    weatherTags = weatherTags.split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
  }
  let styleTags = raw.style_tags || [];
  if (typeof styleTags === "string") {
    styleTags = styleTags.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  }

  return {
    name: String(raw.name || `${primaryColor} ${subcat}`).trim().slice(0, 80),
    brand: String(raw.brand || "").trim().slice(0, 50),
    category: cat,
    subcategory: subcat,
    colors,
    primary_color: primaryColor.slice(0, 40),
    primary_hex: primaryHex.toUpperCase(),
    pattern: String(raw.pattern || "Solid").trim().slice(0, 40),
    fabric: String(raw.fabric || (["shoes", "accessories"].includes(cat) ? "Leather" : "Cotton")).trim().slice(0, 40),
    fit: ["shoes", "accessories"].includes(cat) ? "" : String(raw.fit || "Regular").trim().slice(0, 30),
    formality,
    seasons: validSeasons,
    temp_min_f: Math.max(-10, Math.min(110, tempMin)),
    temp_max_f: Math.max(-10, Math.min(115, tempMax)),
    weather_tags: weatherTags.slice(0, 6),
    style_tags: styleTags.slice(0, 8),
    notes: String(raw.notes || "").trim().slice(0, 300),
  };
}

function localSmartScan({
  filename = "",
  hint = "",
  dominantHex = "#3F3F46",
  secondaryHex = "",
  extractedHexes = null,
}) {
  const text = `${filename} ${hint}`.toLowerCase();
  const rawHexList = extractedHexes?.length
    ? extractedHexes
    : [dominantHex, ...(secondaryHex ? [secondaryHex] : [])];
  const colors = normalizeColorList(rawHexList, dominantHex, secondaryHex);
  const colorName = colors[0].name;

  const rules = [
    [["trench"], "outerwear", "Trench Coat", "Cotton Gabardine", 3, ["spring", "fall"], 42, 66, ["water-resistant", "windproof"], ["classic", "layered", "tailored"]],
    [["puffer", "parka"], "outerwear", "Puffer / Parka", "Technical Nylon", 2, ["winter", "fall"], 5, 45, ["insulated", "windproof", "water-resistant"], ["utility", "winter", "layered"]],
    [["overcoat", "coat"], "outerwear", "Overcoat", "Wool Blend", 4, ["fall", "winter"], 18, 58, ["windproof", "insulated"], ["classic", "layered", "tailored"]],
    [["blazer", "suit jacket", "sport coat"], "outerwear", "Blazer", "Wool", 4, ["spring", "fall", "winter"], 45, 72, [], ["tailored", "smart", "minimal"]],
    [["bomber"], "outerwear", "Bomber Jacket", "Nylon / Twill", 2, ["spring", "fall"], 45, 68, ["windproof"], ["casual", "street", "layered"]],
    [["denim jacket"], "outerwear", "Denim Jacket", "Denim", 2, ["spring", "fall"], 48, 72, [], ["90s", "casual", "denim"]],
    [["leather jacket", "moto jacket", "biker jacket"], "outerwear", "Leather Jacket", "Leather", 3, ["spring", "fall", "winter"], 40, 66, ["windproof"], ["classic", "street", "elevated"]],
    [["rain", "shell", "windbreaker", "anorak"], "outerwear", "Rain Shell", "Technical Shell", 2, ["spring", "fall"], 42, 70, ["waterproof", "windproof"], ["utility", "gorpcore"]],
    [["jacket"], "outerwear", "Field / Utility Jacket", "Cotton Twill", 2, ["spring", "fall"], 42, 68, ["windproof"], ["casual", "layered", "utility"]],
    [["oxford shoe", "dress shoe"], "shoes", "Dress Shoes / Oxfords", "Leather", 4, ["spring", "summer", "fall"], 42, 85, [], ["tailored", "smart", "quiet-luxury"]],
    [["hoodie", "sweatshirt"], "tops", "Hoodie / Sweatshirt", "Cotton Fleece", 1, ["fall", "winter", "spring"], 38, 68, ["insulated"], ["casual", "athleisure", "relaxed"]],
    [["cardigan"], "tops", "Cardigan", "Knit Wool / Cotton", 3, ["fall", "winter", "spring"], 42, 70, ["insulated"], ["layered", "preppy", "cozy"]],
    [["turtleneck"], "tops", "Turtleneck", "Merino Knit", 3, ["fall", "winter"], 25, 60, ["insulated"], ["quiet-luxury", "minimal", "tailored"]],
    [["pullover", "sweater", "knit", "crewneck"], "tops", "Crewneck Sweater", "Knit Cotton", 2, ["fall", "winter", "spring"], 38, 66, ["insulated"], ["cozy", "layered", "casual"]],
    [["polo"], "tops", "Polo", "Pique Cotton", 3, ["spring", "summer", "fall"], 58, 88, ["breathable"], ["preppy", "smart", "classic"]],
    [["blouse"], "tops", "Blouse", "Silk / Viscose", 3, ["spring", "summer", "fall"], 55, 85, ["breathable"], ["elevated", "smart"]],
    [["oxford", "button", "dress shirt"], "tops", "Button-Up Shirt", "Cotton", 3, ["spring", "summer", "fall"], 52, 82, ["breathable"], ["smart", "classic", "tailored"]],
    [["tank", "camisole"], "tops", "Tank / Camisole", "Ribbed Cotton", 1, ["summer", "spring"], 68, 100, ["breathable"], ["summer", "minimal", "layered"]],
    [["tee", "t-shirt", "tshirt", "top", "shirt"], "tops", "T-Shirt", "Cotton", 1, ["spring", "summer", "fall"], 60, 95, ["breathable"], ["casual", "minimal", "everyday"]],
    [["wide"], "bottoms", "Wide-Leg Jeans", "Denim", 2, ["spring", "fall", "winter"], 32, 78, [], ["90s", "relaxed", "denim"]],
    [["jean", "denim"], "bottoms", "Straight Jeans", "Denim", 2, ["spring", "fall", "winter"], 30, 78, [], ["casual", "denim", "90s", "everyday"]],
    [["cargo"], "bottoms", "Cargo Pants", "Cotton Ripstop", 2, ["spring", "fall"], 45, 78, [], ["utility", "gorpcore", "street"]],
    [["chino"], "bottoms", "Chinos", "Cotton Twill", 3, ["spring", "summer", "fall"], 48, 84, [], ["preppy", "smart", "classic"]],
    [["trouser", "slack", "pleated", "pant"], "bottoms", "Tailored Trousers", "Wool / Twill", 4, ["spring", "summer", "fall", "winter"], 40, 82, [], ["tailored", "smart", "minimal"]],
    [["short", "bermuda"], "bottoms", "Shorts", "Cotton / Linen", 1, ["summer", "spring"], 70, 105, ["breathable"], ["casual", "summer"]],
    [["skirt", "midi", "maxi"], "bottoms", "Midi Skirt", "Viscose / Cotton", 3, ["spring", "summer", "fall"], 55, 88, ["breathable"], ["elevated", "chic"]],
    [["jogger", "sweatpant", "legging", "track"], "bottoms", "Joggers / Sweatpants", "Fleece / Tech", 1, ["fall", "winter", "spring"], 35, 72, [], ["athleisure", "comfort", "sporty"]],
    [["jumpsuit", "romper"], "dresses", "Jumpsuit / Romper", "Cotton / Linen", 3, ["spring", "summer", "fall"], 58, 88, ["breathable"], ["elevated", "chic"]],
    [["slip"], "dresses", "Slip Dress", "Silk Blend", 4, ["spring", "summer", "fall"], 58, 90, ["breathable"], ["elevated", "date", "quiet-luxury"]],
    [["dress", "gown"], "dresses", "Midi Dress", "Cotton / Silk Blend", 3, ["spring", "summer", "fall"], 58, 90, ["breathable"], ["elevated", "chic"]],
    [["runner", "running"], "shoes", "Running Sneakers", "Mesh", 1, ["spring", "summer", "fall"], 40, 95, ["breathable"], ["athleisure", "sporty"]],
    [["sneaker", "trainer"], "shoes", "Low-Top Sneakers", "Leather / Mesh", 2, ["spring", "summer", "fall", "winter"], 30, 95, [], ["casual", "minimal", "everyday"]],
    [["chelsea", "boot", "combat"], "shoes", "Chelsea Boots", "Leather", 3, ["fall", "winter", "spring"], 15, 65, ["water-resistant"], ["classic", "utility", "layered"]],
    [["loafer", "oxford shoe", "derby"], "shoes", "Loafers", "Leather", 4, ["spring", "summer", "fall"], 42, 85, [], ["tailored", "smart", "quiet-luxury"]],
    [["heel", "pump"], "shoes", "Heels / Pumps", "Leather", 4, ["spring", "summer", "fall"], 50, 88, [], ["elevated", "date", "formal"]],
    [["flat", "mule"], "shoes", "Flats / Mules", "Leather", 3, ["spring", "summer", "fall"], 52, 88, [], ["minimal", "chic"]],
    [["sandal", "slide", "flip"], "shoes", "Sandals / Slides", "Leather / Rubber", 1, ["summer"], 72, 105, ["breathable"], ["summer", "casual"]],
    [["shoe"], "shoes", "Low-Top Sneakers", "Leather", 2, ["spring", "summer", "fall", "winter"], 30, 95, [], ["casual", "minimal", "everyday"]],
    [["scarf"], "accessories", "Scarf", "Wool / Silk", 3, ["fall", "winter", "spring"], 15, 65, ["insulated"], ["layered", "classic"]],
    [["beanie"], "accessories", "Beanie", "Knit Wool", 1, ["winter", "fall"], 10, 50, ["insulated"], ["casual", "winter"]],
    [["hat", "cap"], "accessories", "Hat / Cap", "Cotton Twill", 1, ["spring", "summer", "fall"], 45, 98, [], ["casual", "sporty"]],
    [["belt"], "accessories", "Belt", "Leather", 3, ["spring", "summer", "fall", "winter"], 10, 100, [], ["classic", "tailored"]],
    [["watch", "ring", "necklace", "jewelry"], "accessories", "Watch / Jewelry", "Metal / Leather", 3, ["spring", "summer", "fall", "winter"], 10, 100, [], ["minimal", "elevated"]],
    [["sunglass"], "accessories", "Sunglasses", "Acetate", 2, ["spring", "summer", "fall"], 40, 105, [], ["summer", "classic"]],
    [["bag", "tote", "crossbody", "backpack"], "accessories", "Tote Bag", "Leather / Canvas", 2, ["spring", "summer", "fall", "winter"], 15, 100, [], ["everyday", "minimal"]],
    // Material-only fallback kept after specific garment/shoe/accessory nouns
    [["leather"], "outerwear", "Leather Jacket", "Leather", 3, ["spring", "fall", "winter"], 40, 66, ["windproof"], ["classic", "street", "elevated"]],
  ];

  const matched = rules.find(([kws]) => kws.some((kw) => text.includes(kw)));
  let cat = "tops", subcat = "T-Shirt", fabric = "Cotton", formality = 2;
  let seasons = ["spring", "summer", "fall"], tmin = 52, tmax = 82;
  let wtags = ["breathable"], stags = ["everyday", "minimal"], fit = "Regular";

  if (matched) {
    [, cat, subcat, fabric, formality, seasons, tmin, tmax, wtags, stags] = matched;
    wtags = [...wtags];
    if (text.includes("linen")) {
      fabric = "Linen";
      if (!wtags.includes("breathable")) wtags.push("breathable");
    } else if (text.includes("wool") || text.includes("cashmere")) {
      fabric = "Wool / Cashmere";
      if (!wtags.includes("insulated")) wtags.push("insulated");
    } else if (text.includes("rain") || text.includes("gore") || text.includes("shell")) {
      wtags = Array.from(new Set([...wtags, "waterproof", "windproof"]));
    }
    if (text.includes("oversized") || text.includes("boxy")) fit = "Oversized";
    else if (text.includes("relaxed") || text.includes("wide")) fit = "Relaxed";
    else if (text.includes("slim") || text.includes("fitted")) fit = "Slim";
    else if (text.includes("tailored")) fit = "Tailored";
  }

  let pattern = colors.length >= 3 ? "Multi-Tone" : "Solid";
  for (const [kw, pName] of [
    ["stripe", "Striped"], ["plaid", "Plaid"], ["check", "Checked"],
    ["floral", "Floral"], ["polka", "Polka Dot"], ["knit", "Textured Knit"],
    ["rib", "Ribbed"], ["camo", "Camo"], ["colorblock", "Colorblock"],
  ]) {
    if (text.includes(kw)) {
      pattern = pName;
      break;
    }
  }

  const normalized = normalizeGarmentFields(
    {
      name: `${colorName} ${subcat}`,
      category: cat,
      subcategory: subcat,
      colors,
      pattern,
      fabric,
      fit,
      formality,
      seasons,
      temp_min_f: tmin,
      temp_max_f: tmax,
      weather_tags: wtags,
      style_tags: stags,
      notes: "Auto-categorized via Local Color & Smart Scan. Adjust any field manually if needed.",
    },
    dominantHex
  );
  normalized.ai_source = "local-smart-scan";
  normalized.ai_confidence = matched ? 0.75 : 0.58;
  return normalized;
}

function buildGarmentScanPrompt({
  hasBack = false,
  cleanUserCat = "",
  hint = "",
  existingSubcategories = null,
} = {}) {
  const targetCats = cleanUserCat ? [cleanUserCat] : CATEGORIES;
  const subcatsParts = [];
  for (const c of targetCats) {
    const base = [...(DEFAULT_SUBCATEGORIES[c] || [])];
    const extra = existingSubcategories && Array.isArray(existingSubcategories[c]) ? existingSubcategories[c] : [];
    for (const sc of extra) {
      if (typeof sc === "string" && sc.trim() && !base.includes(sc.trim())) base.push(sc.trim());
    }
    subcatsParts.push(`${c}:${base.join(",")}`);
  }
  const subcatsLine = subcatsParts.join("|");
  const catSpec = cleanUserCat ? `"${cleanUserCat}"` : '"tops|bottoms|outerwear|dresses|shoes|accessories"';

  return (
    (hasBack ? "2 photos of SAME item (1=Front,2=Back); inspect both. " : "Analyze item photo. ") +
    "Reject unclear/non-wearable photos (quality_ok=false). Return ONLY JSON:\n" +
    "{" +
    '"quality_ok":bool,' +
    '"quality_reason":"reason if false else \\"\\"",' +
    '"name":"2-6 word title; include brand/model if logo/signature silhouette clear",' +
    '"brand":"brand if logo/label/signature model clear else \\"\\"",' +
    `"category":${catSpec},` +
    '"subcategory":"prefer exact Subcategories match else 1-3 word Title-Case",' +
    '"colors":["#RRGGBB main","#RRGGBB optional 2nd/3rd"],' +
    '"pattern":"Solid|Striped|Plaid|Floral|Textured Knit|Colorblock|Graphic|etc",' +
    '"fabric":"e.g. Cotton,Denim,Wool,Linen,Leather,Nylon",' +
    '"fit":"Slim|Regular|Relaxed|Oversized|Tailored|Boxy|Straight|Wide; \\"\\" for shoes/accessories",' +
    '"formality":1-5 (1=lounge,3=smart-casual,5=formal),' +
    '"seasons":["subset:spring,summer,fall,winter"],' +
    '"temp_min_f":min F int,' +
    '"temp_max_f":max F int,' +
    '"weather_tags":["subset:waterproof,water-resistant,windproof,insulated,breathable"],' +
    '"style_tags":["3-5 tags e.g. minimal,tailored,casual,90s,utility,preppy"],' +
    '"notes":"1 short styling tip",' +
    '"clarification_question":"optional short question if uncertain else \\"\\"",' +
    '"clarification_field":"category|fabric|fit|pattern|\\"\\"",' +
    '"clarification_options":["2-4 options if question else []"]' +
    "}\n" +
    `Subcategories:${subcatsLine}\n` +
    (cleanUserCat ? `User category:${cleanUserCat}\n` : "") +
    (hint ? `Hint:${hint}\n` : "")
  );
}

export async function analyzeGarment({
  imageB64 = null,
  mimeType = "image/jpeg",
  backImageB64 = null,
  backMimeType = "image/jpeg",
  userCategory = "",
  imageStats = null,
  filename = "",
  hint = "",
  dominantHex = "#3F3F46",
  secondaryHex = "",
  extractedHexes = null,
  existingSubcategories = null,
  geminiApiKey = "",
  env = {},
}) {
  if (imageStats && typeof imageStats === "object") {
    const w = Number(imageStats.width || 0);
    const h = Number(imageStats.height || 0);
    const buckets = Number(imageStats.uniqueBuckets || 0);
    const bright = Number(imageStats.meanBrightness ?? 128);
    if (w > 0 && h > 0 && (w < 120 || h < 120)) {
      return {
        quality_ok: false,
        quality_reason: "Photo resolution is too low (under 120×120). Upload a clearer photo or enter details manually.",
        ai_source: "quality-check",
      };
    }
    if (buckets > 0 && buckets < 2) {
      return {
        quality_ok: false,
        quality_reason: "Photo looks blank or flat-colored with no visible clothing details. Retake or enter details manually.",
        ai_source: "quality-check",
      };
    }
    if (bright < 16 || bright > 248) {
      return {
        quality_ok: false,
        quality_reason: "Photo is too dark or overexposed for AI scanning. Retake in even lighting or enter details manually.",
        ai_source: "quality-check",
      };
    }
  }

  const trimmedUserCat = String(userCategory || "").trim().toLowerCase();
  const cleanUserCat = CATEGORIES.includes(trimmedUserCat) ? trimmedUserCat : "";

  const apiKey = String(geminiApiKey || "").trim();
  let aiWarning = null;
  if (apiKey && imageB64) {
    const prompt = buildGarmentScanPrompt({
      hasBack: Boolean(backImageB64),
      cleanUserCat,
      hint,
      existingSubcategories,
    });
    const extraImages = backImageB64 ? [[backImageB64, backMimeType || "image/jpeg"]] : null;
    const aiRes = await callGeminiWithError(apiKey, prompt, imageB64, mimeType, {
      timeoutMs: 20000,
      maxOutputTokens: 450,
      extraImages,
    });
    const aiRaw = aiRes.data;
    if (aiRaw) {
      if (aiRaw.quality_ok === false) {
        return {
          quality_ok: false,
          quality_reason: String(aiRaw.quality_reason || "Photo is not clear enough for AI scan. Please retake or enter details manually."),
          ai_source: "gemini",
        };
      }
      if (cleanUserCat && !aiRaw.category) aiRaw.category = cleanUserCat;
      const normalized = normalizeGarmentFields(aiRaw, dominantHex);
      if (cleanUserCat) normalized.category = cleanUserCat;
      normalized.quality_ok = true;
      normalized.ai_source = "gemini";
      normalized.ai_confidence = 0.94;
      normalized.clarification_question = String(aiRaw.clarification_question || "").trim();
      normalized.clarification_field = String(aiRaw.clarification_field || "").trim();
      normalized.clarification_options = Array.isArray(aiRaw.clarification_options)
        ? aiRaw.clarification_options.map(String).slice(0, 4)
        : [];
      return normalized;
    }
    if (aiRes.error) {
      aiWarning = aiRes.error;
    }
  }

  const localRes = localSmartScan({
    filename,
    hint: cleanUserCat ? `${hint} ${cleanUserCat}`.trim() : hint,
    dominantHex,
    secondaryHex,
    extractedHexes,
  });
  if (aiWarning) localRes.ai_warning = aiWarning;
  if (cleanUserCat) {
    if (localRes.category !== cleanUserCat) {
      localRes.category = cleanUserCat;
      localRes.subcategory = DEFAULT_SUBCATEGORIES[cleanUserCat]?.[0] || localRes.subcategory;
      localRes.name = `${localRes.primary_color} ${localRes.subcategory}`;
    }
    if (["shoes", "accessories"].includes(cleanUserCat)) {
      localRes.fit = "";
      if (localRes.fabric === "Cotton") localRes.fabric = "Leather";
    }
  } else {
    const combinedText = `${filename} ${hint}`.toLowerCase();
    const hasKeyword = ["shirt", "tee", "sweater", "hoodie", "jean", "pant", "trouser", "short", "skirt", "coat", "jacket", "blazer", "dress", "shoe", "sneaker", "boot", "loafer", "bag", "hat", "scarf"].some((k) => combinedText.includes(k));
    if (!hasKeyword) {
      localRes.clarification_question = "Which category fits this piece best?";
      localRes.clarification_field = "category";
      localRes.clarification_options = ["tops", "bottoms", "outerwear", "dresses", "shoes", "accessories"];
    }
  }
  localRes.quality_ok = true;
  return localRes;
}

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

  return [Math.round(Math.max(0, Math.min(20, score)) * 10) / 10, [`Occasion Fit (${occLabel}): Piece formalities align at ${avgForm.toFixed(1)}/5.`]];
}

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

function buildScoredOutfitCandidates({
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
      breakdown: { color: colorRes.score, weather: wxScore, occasion: occScore, proportion: propScore, trend: trendScore },
      harmony_type: colorRes.harmony_type,
      color_palette: colorRes.colors,
      tips_applied: allTips.slice(0, 6),
      item_ids: combo.map((i) => i.id),
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return { scored, byCat };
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
  timeOfDay = "all_day",
  env = {},
}) {
  if (!wardrobe.length) {
    return {
      outfits: [],
      missing_categories: [...CATEGORIES],
      trend_info: TREND_PROFILES[trend] || TREND_PROFILES.balanced,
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

  const apiKey = String(geminiApiKey || "").trim();
  let aiWarning = null;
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
      `Outfits: ${JSON.stringify(summaryPayload)}\n` +
      'Return ONLY JSON: {"notes": ["note 0", "note 1", "note 2"]}';
    const aiNotesRes = await callGeminiWithError(apiKey, prompt);
    if (aiNotesRes.data && Array.isArray(aiNotesRes.data.notes)) {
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
    ...(aiWarning ? { ai_warning: aiWarning } : {}),
  };
}

function parseDataUrl(dataUrl) {
  const raw = String(dataUrl || "").trim();
  if (!raw) return null;
  if (raw.startsWith("data:")) {
    const commaIdx = raw.indexOf(",");
    if (commaIdx < 0) return null;
    const header = raw.slice(0, commaIdx);
    const data = raw.slice(commaIdx + 1);
    const m = header.match(/data:([^;]+)/);
    return { mimeType: m ? m[1] : "image/jpeg", data };
  }
  return { mimeType: "image/jpeg", data: raw };
}

async function callGeminiImageWithError(apiKey, prompt, refImageDataUrl = "", timeoutMs = 30000) {
  const key = String(apiKey || "").trim();
  if (!key) return { imageUrl: null, model: null, error: "No Gemini API key provided." };
  const parts = [{ text: prompt }];
  const parsedRef = parseDataUrl(refImageDataUrl);
  if (parsedRef?.data) {
    parts.push({ inline_data: { mime_type: parsedRef.mimeType, data: parsedRef.data } });
  }
  const reqBody = JSON.stringify({
    contents: [{ parts }],
    generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
  });

  const models = GEMINI_IMAGE_MODELS;
  let lastError = null;
  let paidTierError = null;
  let sawUnavailable = false;

  const tryImageModel = async (model) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: reqBody,
        signal: timeoutSignal(timeoutMs),
      });
      if (!resp.ok) {
        const err = await readGeminiHttpError(resp);
        if (isInvalidKeyClassified(err)) {
          return { imageUrl: null, error: err, retry: false, unavailable: false };
        }
        const unavail =
          resp.status === 400 ||
          resp.status === 404 ||
          resp.status >= 500 ||
          err.toLowerCase().includes("model isn't available");
        return { imageUrl: null, error: err, retry: true, unavailable: unavail };
      }
      const body = await resp.json();
      const outParts = body?.candidates?.[0]?.content?.parts || [];
      for (const p of outParts) {
        if (!p || typeof p !== "object") continue;
        const inline = p.inlineData || p.inline_data;
        if (inline?.data) {
          const outMime = inline.mimeType || inline.mime_type || "image/png";
          return { imageUrl: `data:${outMime};base64,${inline.data}`, error: null, retry: false, unavailable: false };
        }
      }
      return {
        imageUrl: null,
        error: "Gemini did not return an image. Try a different prompt or photo.",
        retry: true,
        unavailable: false,
      };
    } catch (err) {
      return {
        imageUrl: null,
        error: `Could not reach Google Gemini (${err?.message || "network error"}).`,
        retry: true,
        unavailable: false,
      };
    }
  };

  for (const model of models) {
    const r = await tryImageModel(model);
    if (r.imageUrl) {
      return { imageUrl: r.imageUrl, model, error: null };
    }
    if (r.error) {
      lastError = r.error;
      if (isPaidTierMessage(r.error)) {
        paidTierError = r.error;
      }
    }
    if (r.unavailable) sawUnavailable = true;
    if (!r.retry) {
      return { imageUrl: null, model: null, error: paidTierError || lastError };
    }
  }

  if (sawUnavailable && !paidTierError) {
    const discovered = await discoverGeminiImageModel(key);
    if (discovered && !models.includes(discovered)) {
      const r = await tryImageModel(discovered);
      if (r.imageUrl) {
        return { imageUrl: r.imageUrl, model: discovered, error: null };
      }
      if (r.error) {
        lastError = r.error;
        if (isPaidTierMessage(r.error)) {
          paidTierError = r.error;
        }
      }
    }
  }

  return {
    imageUrl: null,
    model: null,
    error: paidTierError || lastError || "Could not generate image with your Gemini API key.",
  };
}

async function callGeminiImage(apiKey, prompt, refImageDataUrl = "") {
  const res = await callGeminiImageWithError(apiKey, prompt, refImageDataUrl);
  return res.imageUrl;
}

export async function generateExploreLook({
  gender = "female",
  category = "all",
  stylePrompt = "",
  modelPhotoData = "",
  geminiApiKey = "",
}) {
  const apiKey = String(geminiApiKey || "").trim();
  if (!apiKey) {
    throw new Error("Add your own free Gemini API key in Settings to generate new AI Explore looks and images.");
  }

  const cleanGender = gender === "male" ? "male" : "female";
  const trendKeys = Object.keys(TREND_PROFILES);
  const prompt =
    "You are an editorial fashion director. Invent ONE fresh, cohesive outfit lookbook concept for a " +
    `${cleanGender} model${stylePrompt ? ` inspired by "${stylePrompt}"` : ""}${category && category !== "all" ? ` in the "${category}" aesthetic` : ""}.\n` +
    `Use one of these trendKey values: ${trendKeys.join(", ")}.\n` +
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

  const conceptRes = await callGeminiWithError(apiKey, prompt);
  const concept = conceptRes.data;
  if (!concept || !concept.title) {
    throw new Error(conceptRes.error || "Could not generate lookbook concept. Please check your Gemini API key in Settings.");
  }

  const trendKey = TREND_PROFILES[concept.trendKey] ? concept.trendKey : "balanced";
  const piecesDesc = (Array.isArray(concept.pieces) ? concept.pieces : [])
    .map((p) => `${p.colorName || ""} ${p.name || ""}`.trim())
    .filter(Boolean)
    .join(", ");

  const hasRefPhoto = Boolean(String(modelPhotoData || "").trim());
  const imgPrompt = hasRefPhoto
    ? `Using the person in the provided reference photo as the model (preserving their face, likeness, hair, and build), generate a full-body editorial fashion lookbook photograph of this exact person wearing: ${piecesDesc}. Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks.`
    : `Full-body editorial fashion lookbook photograph of a stylish ${cleanGender} model wearing: ${piecesDesc}. Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks.`;
  const imgRes = await callGeminiImageWithError(apiKey, imgPrompt, modelPhotoData);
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
    ...(generatedImage ? {} : { image_warning: imgRes.error || "Could not generate AI image; showing reference lookbook photo." }),
  };
}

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

export async function validatePersonPhoto({ imageData = "", geminiApiKey = "", stats = null }) {
  const parsed = parseDataUrl(imageData);
  if (!parsed?.data) {
    return { valid: false, reason: "Invalid or empty image file." };
  }
  const apiKey = String(geminiApiKey || "").trim();
  if (apiKey) {
    const prompt =
      "Inspect this image. Determine if it clearly shows a real or illustrated PERSON (human) whose face/body can be used as a fashion model reference to generate an outfit lookbook photo.\n" +
      'Return ONLY JSON: {"is_person": true/false, "usable": true/false, "reason": "short 1-sentence explanation"}';
    const res = await callGemini(apiKey, prompt, parsed.data, parsed.mimeType, { timeoutMs: 15000 });
    if (res) {
      const ok = Boolean(res.is_person && res.usable);
      return {
        valid: ok,
        source: "gemini",
        reason: ok
          ? "Person verified for trend try-on."
          : String(res.reason || "No clear person detected in this photo. Please upload a photo of a person."),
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
      return { valid: false, source: "local", reason: "Photo is too small. Please upload a clearer photo of a person (at least 150×150)." };
    }
    if (uniqueBuckets < 12) {
      return { valid: false, source: "local", reason: "This looks like a flat or blank graphic rather than a photo of a person." };
    }
    if (skinRatio < 0.015) {
      return { valid: false, source: "local", reason: "Could not detect a person in this photo. Please upload a clear photo of a person." };
    }
  }
  return { valid: true, source: "local", reason: "Photo looks valid for trend try-on." };
}

export async function generateTrendTryOn({
  title = "",
  pieces = [],
  modelPhotoData = "",
  geminiApiKey = "",
}) {
  const apiKey = String(geminiApiKey || "").trim();
  if (!apiKey) {
    throw new Error("Add your own free Gemini API key in Settings to generate a try-on image with your photo.");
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
  const imgRes = await callGeminiImageWithError(apiKey, prompt, modelPhotoData);
  if (!imgRes.imageUrl) {
    throw new Error(imgRes.error || "Could not generate try-on image with your Gemini API key. Make sure your key has Gemini image generation enabled.");
  }
  return { imageUrl: imgRes.imageUrl };
}

async function listGeminiModels(apiKey) {
  const url = "https://generativelanguage.googleapis.com/v1beta/models";
  const resp = await fetch(url, {
    headers: { "x-goog-api-key": String(apiKey || "").trim() },
    signal: timeoutSignal(8000),
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  return Array.isArray(data?.models) ? data.models : [];
}

/** Verify that a user-supplied Gemini API key works with Gemini before saving it. */
export async function discoverGeminiFlashModel(apiKey) {
  try {
    const list = await listGeminiModels(apiKey);
    const usable = list
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
      .map((m) => String(m.name || "").replace(/^models\//, ""))
      .filter((name) => name && !/embedding|imagen|veo|tts|audio|robotics|nano-banana|image/i.test(name));
    const notTried = usable.filter((n) => !GEMINI_TEXT_VISION_MODELS.includes(n));
    const pool = notTried.length ? notTried : usable;
    const preferred =
      pool.find((n) => /flash/i.test(n) && !/image|lite|8b/i.test(n)) ||
      pool.find((n) => /flash/i.test(n)) ||
      pool[0];
    return preferred || null;
  } catch {
    return null;
  }
}

export async function discoverGeminiImageModel(apiKey) {
  try {
    const list = await listGeminiModels(apiKey);
    const usable = list
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
      .map((m) => String(m.name || "").replace(/^models\//, ""))
      .filter((name) => {
        const low = name.toLowerCase();
        return name && (low.includes("image") || low.includes("nano-banana")) && !low.includes("imagen");
      });
    const notTried = usable.filter((n) => !GEMINI_IMAGE_MODELS.includes(n));
    const pool = notTried.length ? notTried : usable;
    const preferred =
      pool.find((n) => n.toLowerCase().includes("nano-banana")) ||
      pool.find((n) => n.toLowerCase().includes("flash-lite-image") || n.toLowerCase().includes("flash-image")) ||
      pool[0];
    return preferred || null;
  } catch {
    return null;
  }
}

export async function verifyGeminiApiKey(geminiApiKey = "") {
  const apiKey = String(geminiApiKey || "").trim();
  if (!apiKey) {
    return { valid: false, error: "Please enter a Gemini API key." };
  }
  const models = GEMINI_TEXT_VISION_MODELS;
  let lastError = null;
  let sawUnavailable = false;
  const tryModel = async (model) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: "Reply OK" }] }],
        generationConfig: buildGenerationConfig(model, 4, false, 0),
      }),
      signal: timeoutSignal(7000),
    });
    if (res.ok) return { ok: true, model };
    return { ok: false, status: res.status, error: await readGeminiHttpError(res) };
  };

  try {
    for (const model of models) {
      let r;
      try {
        r = await tryModel(model);
      } catch (err) {
        lastError = `Could not reach Gemini to verify key: ${err?.message || "timeout"}`;
        continue;
      }
      if (r.ok) return { valid: true, model: r.model };
      lastError = r.error;
      if (isInvalidKeyClassified(lastError)) {
        return { valid: false, error: lastError };
      }
      if (
        r.status === 400 ||
        r.status === 404 ||
        r.status >= 500 ||
        lastError.toLowerCase().includes("model isn't available")
      ) {
        sawUnavailable = true;
        continue;
      }
      return { valid: false, error: lastError };
    }
    if (sawUnavailable) {
      const discovered = await discoverGeminiFlashModel(apiKey);
      if (discovered && !models.includes(discovered)) {
        const r = await tryModel(discovered);
        if (r.ok) return { valid: true, model: r.model };
        lastError = r.error;
      }
    }
  } catch (err) {
    return {
      valid: false,
      error: `Could not reach Gemini to verify key: ${err?.message || "network error"}`,
    };
  }
  return {
    valid: false,
    error: lastError || "The requested Gemini model isn't available for this API key.",
  };
}

export async function checkGeminiFeatures(geminiApiKey = "") {
  const apiKey = String(geminiApiKey || "").trim();
  if (!apiKey) {
    const err = "Please enter a Gemini API key.";
    return {
      valid: false,
      error: err,
      text_vision: {
        ok: false,
        model: null,
        features: [...TEXT_VISION_FEATURES],
        error: err,
      },
      image_gen: {
        ok: false,
        model: null,
        paid_tier_required: false,
        features: [...IMAGE_GEN_FEATURES],
        error: err,
      },
    };
  }

  const tvRes = await verifyGeminiApiKey(apiKey);
  const tvOk = Boolean(tvRes?.valid);
  const tvErr = tvOk ? null : (tvRes?.error || "Could not verify Gemini text/vision access.");

  let imgRes;
  if (!tvOk && tvErr && isInvalidKeyClassified(tvErr)) {
    imgRes = { imageUrl: null, model: null, error: tvErr };
  } else {
    imgRes = await callGeminiImageWithError(apiKey, FEATURE_CHECK_SWATCH_PROMPT, "", 20000);
  }

  const imgOk = Boolean(imgRes?.imageUrl);
  const imgErr = imgOk ? null : (imgRes?.error || "Could not generate image with your Gemini API key.");
  const paidReq = Boolean(!imgOk && imgErr && isPaidTierMessage(imgErr));
  const valid = tvOk || imgOk;

  return {
    valid,
    error: valid ? null : (tvErr || imgErr),
    text_vision: {
      ok: tvOk,
      model: tvOk ? (tvRes.model || null) : null,
      features: [...TEXT_VISION_FEATURES],
      error: tvErr,
    },
    image_gen: {
      ok: imgOk,
      model: imgOk ? (imgRes.model || null) : null,
      paid_tier_required: paidReq,
      features: [...IMAGE_GEN_FEATURES],
      error: imgErr,
    },
  };
}

export const PACKING_STRATEGIES = {
  minimalist: {
    label: "Minimalist Capsule (Max Reuse)",
    description: "Packs as light as possible by reusing bottoms, outerwear, and shoes across multiple days.",
  },
  balanced: {
    label: "Balanced Mix",
    description: "Reuses shoes and outerwear with 1–2 versatile bottoms and fresh tops each day.",
  },
  variety: {
    label: "Fresh Variety (Minimal Repeat)",
    description: "Prioritizes distinct outfits each day with minimal piece repetition.",
  },
};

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
  packingList.sort((a, b) => CATEGORIES.indexOf(a.category || "tops") - CATEGORIES.indexOf(b.category || "tops") || b.pack_uses - a.pack_uses);

  const uniquePieces = packingList.length;
  const piecesSaved = Math.max(0, totalSlots - uniquePieces);
  const packingTips = [
    `${PACKING_STRATEGIES[cleanStrategy].label}: ${uniquePieces} pieces cover ${daysPlan.length} outfits (${piecesSaved} item slots saved through reuse).`,
    tempF <= 58 || ["rainy", "snowy", "windy"].includes(String(condition).toLowerCase())
      ? `Wear your bulkiest outerwear and shoes on travel day to save luggage space for ${tempF}°F (${condition}) weather.`
      : `Pack lightweight, breathable layers tailored for ${tempF}°F (${condition}) weather.`,
  ];

  let aiWarning = null;
  const apiKey = String(geminiApiKey || "").trim();
  if (apiKey && daysPlan.length) {
    const prompt =
      `You are a travel wardrobe stylist. Give 2 concise, practical packing tips for a ${numDays}-day trip to "${destination || "the destination"}" ` +
      `(${tempF}°F, ${condition}, strategy: ${PACKING_STRATEGIES[cleanStrategy].label}). ` +
      `Packed items: ${packingList.slice(0, 14).map((p) => `${p.name} (${p.pack_uses}x)`).join(", ")}.\n` +
      'Return ONLY JSON: {"tips": ["tip 1", "tip 2"]}';
    const aiRes = await callGeminiWithError(apiKey, prompt);
    if (aiRes.data && Array.isArray(aiRes.data.tips)) {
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
    ...(aiWarning ? { ai_warning: aiWarning } : {}),
  };
}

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

export async function suggestWardrobeAdditions({
  wardrobe = [],
  goal = "expand_style",
  trend = "balanced",
  category = "all",
  dealPref = "any",
  maxBudget = "",
  styleNote = "",
  geminiApiKey = "",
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
  const wantsDeals = dealPref === "deals" || /\b(deal|deals|sale|discount|cheap|budget|affordable|clearance|outlet)\b/.test(lowNote);
  const cleanCat = CATEGORIES.includes(category) ? category : "all";
  const apiKey = String(geminiApiKey || "").trim();
  let aiWarning = null;

  if (apiKey) {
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
      `Current closet: ${JSON.stringify(closetSummary)}\n` +
      "Return ONLY valid JSON with 4 specific piece suggestions:\n" +
      '{"suggestions":[{"name":"piece name","category":"tops|bottoms|outerwear|dresses|shoes|accessories","subcategory":"specific type","color_name":"Color","color_hex":"#HEX","est_price":"e.g. $65-$110","deal_tip":"short tip on finding deals or quality value","search_query":"concise shopping search query","why_it_fits":"2 sentences explaining why it looks great and fits their request","pairs_with":["exact item name from sample_items"],"outfits_unlocked":5,"trend_tag":"trend label"}]}';

    const aiRes = await callGeminiWithError(apiKey, prompt);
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
          deal_tip: String(s.deal_tip || (wantsDeals ? "Check end-of-season sales, outlet stores, or price-drop alerts." : "Prioritize natural fibers and versatile tailoring.")),
          shop_links: buildShopLinks(query, wantsDeals),
          why_it_fits: String(s.why_it_fits || "Expands your wardrobe silhouette and pairs smoothly with your existing neutrals."),
          pairs_with: Array.isArray(s.pairs_with) ? s.pairs_with.map(String).slice(0, 3) : pickPairings(["bottoms", "tops", "shoes"]),
          outfits_unlocked: Math.max(2, Math.min(20, Number(s.outfits_unlocked) || 5)),
          trend_tag: String(s.trend_tag || trendObj.label),
        };
      });
      return {
        source: "gemini",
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
