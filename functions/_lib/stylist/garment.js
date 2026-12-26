/**
 * Garment photo scanning (AI Vision + Local Smart Scan), field normalization,
 * and e-commerce studio photo generation.
 */

import { normalizeColorList } from "../color_utils.js";
import { CATEGORIES, CLAUDE_NO_IMAGE_ERROR, DEFAULT_SUBCATEGORIES } from "./constants.js";
import { inferTopLayerRole } from "./outfits.js";
import {
  callAiImageWithError,
  callAiWithError,
  isPaidTierMessage,
  resolveImageProvider,
  resolveTextProvider,
} from "./providers.js";

/**
 * Normalize a raw subcategory string against defaults and common synonyms.
 * @param {string} cat - Canonical garment category (`tops`, `bottoms`, etc.).
 * @param {string} rawSubcat - Raw subcategory string from AI or user input.
 * @returns {string} Canonical Title-Case subcategory name.
 */
export function normalizeSubcategory(cat, rawSubcat) {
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

/**
 * Infer whether a top garment is worn directly against the skin as a base layer.
 * Returns `null` for non-`"tops"` categories. Honors strict boolean `explicit`
 * values when provided; otherwise returns `true` only for base-keyword tops and
 * `false` for midlayers, versatile button-ups, jackets/coats, or unknown tops.
 * @param {string} category - Normalized garment category string.
 * @param {string} [subcategory=""] - Normalized subcategory label.
 * @param {string} [name=""] - Garment display title.
 * @param {string} [fabric=""] - Garment fabric description.
 * @param {unknown} [explicit=undefined] - Optional raw `is_base_layer` value from AI or user input.
 * @returns {boolean|null} `true` for base-layer tops, `false` for all other tops, or `null` for non-tops.
 */
export function inferIsBaseLayer(category, subcategory = "", name = "", fabric = "", explicit = undefined) {
  if (category !== "tops") return null;
  if (typeof explicit === "boolean") return explicit;
  return (
    inferTopLayerRole({
      category,
      subcategory,
      name,
      fabric,
    }) === "base"
  );
}

/**
 * Sanitize and normalize raw garment attributes into the canonical wardrobe item schema.
 * @param {Record<string, any>} raw - Raw garment attributes from AI or heuristic scan.
 * @param {string} [fallbackHex="#3F3F46"] - Fallback hex color when none is valid.
 * @returns {Record<string, any>} Normalized garment object.
 */
export function normalizeGarmentFields(raw, fallbackHex = "#3F3F46") {
  let cat = String(raw.category || "tops").toLowerCase().trim();
  if (!CATEGORIES.includes(cat)) {
    const alias = {
      top: "tops",
      shirt: "tops",
      shirts: "tops",
      bottom: "bottoms",
      pants: "bottoms",
      jeans: "bottoms",
      coat: "outerwear",
      jacket: "outerwear",
      dress: "dresses",
      shoe: "shoes",
      footwear: "shoes",
      accessory: "accessories",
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

  const name = String(raw.name || `${primaryColor} ${subcat}`).trim().slice(0, 80);
  const fabric = String(raw.fabric || (["shoes", "accessories"].includes(cat) ? "Leather" : "Cotton")).trim().slice(0, 40);
  const rawLayerRole = String(raw.layer_role || "").trim().toLowerCase();
  const rawIsBase = raw.is_base_layer;
  let layerRole = "";
  let isBaseLayer = null;
  if (cat === "tops") {
    layerRole = inferTopLayerRole({
      category: cat,
      subcategory: subcat,
      name,
      fabric,
      layer_role: rawLayerRole,
      is_base_layer: rawIsBase,
    });
    isBaseLayer = typeof rawIsBase === "boolean" ? rawIsBase : layerRole === "base";
  }

  return {
    name,
    brand: String(raw.brand || "").trim().slice(0, 50),
    category: cat,
    subcategory: subcat,
    layer_role: layerRole,
    is_base_layer: isBaseLayer,
    colors,
    primary_color: primaryColor.slice(0, 40),
    primary_hex: primaryHex.toUpperCase(),
    pattern: String(raw.pattern || "Solid").trim().slice(0, 40),
    fabric,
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

/**
 * Categorize a garment locally using filename/hint keywords and extracted hex colors (zero API calls).
 * @param {object} [params={}] - Local scan parameters.
 * @param {string} [params.filename=""] - Uploaded file name.
 * @param {string} [params.hint=""] - Optional descriptive hint text.
 * @param {string} [params.dominantHex="#3F3F46"] - Primary extracted hex color.
 * @param {string} [params.secondaryHex=""] - Optional secondary hex color.
 * @param {string[]|null} [params.extractedHexes=null] - Optional list of extracted hex colors.
 * @returns {Record<string, any>} Normalized garment analysis tagged with `ai_source: "local-smart-scan"`.
 */
export function localSmartScan({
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
  let cat = "tops",
    subcat = "T-Shirt",
    fabric = "Cotton",
    formality = 2;
  let seasons = ["spring", "summer", "fall"],
    tmin = 52,
    tmax = 82;
  let wtags = ["breathable"],
    stags = ["everyday", "minimal"],
    fit = "Regular";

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
    ["stripe", "Striped"],
    ["plaid", "Plaid"],
    ["check", "Checked"],
    ["floral", "Floral"],
    ["polka", "Polka Dot"],
    ["knit", "Textured Knit"],
    ["rib", "Ribbed"],
    ["camo", "Camo"],
    ["colorblock", "Colorblock"],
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

/**
 * Build the structured vision prompt used to scan a garment photo into JSON metadata.
 * @param {object} [params={}] - Prompt construction options.
 * @param {boolean} [params.hasBack=false] - True when both front and back photos are supplied.
 * @param {string} [params.cleanUserCat=""] - Optional validated user-selected category.
 * @param {string} [params.hint=""] - Optional extra user/listing hint.
 * @param {Record<string, string[]>|null} [params.existingSubcategories=null] - User's custom subcategories by category.
 * @returns {string} Vision prompt text.
 */
export function buildGarmentScanPrompt({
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
    '"layer_role":"base|midlayer|both|solo (for tops only: base=worn against skin like T-shirt/tank/polo/blouse/thermal, midlayer=sweater/hoodie/cardigan/overshirt/jacket/coat, both=button-up/flannel/turtleneck, solo=standalone; \\"\\" for non-tops)",' +
    '"seasons":["subset:spring,summer,fall,winter"],' +
    '"temp_min_f":min F int,' +
    '"temp_max_f":max F int,' +
    '"weather_tags":["subset:waterproof,water-resistant,windproof,insulated,breathable"],' +
    '"style_tags":["3-5 tags e.g. minimal,tailored,casual,90s,utility,preppy"],' +
    '"notes":"1 short styling tip",' +
    '"clarification_question":"optional short question if uncertain else \\"\\"",' +
    '"clarification_field":"category|fabric|fit|pattern|\\"\\"",' +
    '"clarification_options":["2-4 options if question else []"],' +
    '"front_photo_quality_pct":0-100 int (clarity, lighting, unbunched flat/hung silhouette & detail visibility),' +
    '"photo_quality_tip":"short 1-line tip if front_photo_quality_pct<85 else \\"\\"",' +
    '"recommend_back_photo":bool (true if front clarity<70 or back view helps capture fit/back details; always false for shoes/accessories)' +
    "}\n" +
    `Subcategories:${subcatsLine}\n` +
    (cleanUserCat ? `User category:${cleanUserCat}\n` : "") +
    (hint ? `Hint:${hint}\n` : "")
  );
}

/**
 * Analyze a garment photo using AI Vision (when a key is available) with Local Smart Scan fallback.
 * @param {object} params - Garment scan input payload.
 * @param {string|null} [params.imageB64=null] - Front garment photo base64 payload.
 * @param {string} [params.mimeType="image/jpeg"] - Front photo MIME type.
 * @param {string|null} [params.backImageB64=null] - Optional back garment photo base64 payload.
 * @param {string} [params.backMimeType="image/jpeg"] - Back photo MIME type.
 * @param {string} [params.userCategory=""] - Optional user-selected category constraint.
 * @param {Record<string, any>|null} [params.imageStats=null] - Optional client-side image quality stats.
 * @param {string} [params.filename=""] - Uploaded file name.
 * @param {string} [params.hint=""] - Optional user/product hint text.
 * @param {string} [params.dominantHex="#3F3F46"] - Primary extracted hex color.
 * @param {string} [params.secondaryHex=""] - Secondary extracted hex color.
 * @param {string[]|null} [params.extractedHexes=null] - Extracted color palette hexes.
 * @param {Record<string, string[]>|null} [params.existingSubcategories=null] - Existing custom subcategories.
 * @param {string} [params.geminiApiKey=""] - Gemini API key.
 * @param {string} [params.aiProvider=""] - Preferred AI provider.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @param {string} [params.claudeApiKey=""] - Claude API key.
 * @param {Record<string, any>} [params.env={}] - Cloudflare Worker environment bindings.
 * @returns {Promise<Record<string, any>>} Normalized garment scan result.
 */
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
  aiProvider = "",
  openaiApiKey = "",
  claudeApiKey = "",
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

  const { provider, apiKey } = resolveTextProvider({
    aiProvider,
    geminiApiKey,
    openaiApiKey,
    claudeApiKey,
  });
  let aiWarning = null;
  if (apiKey && imageB64) {
    const prompt = buildGarmentScanPrompt({
      hasBack: Boolean(backImageB64),
      cleanUserCat,
      hint,
      existingSubcategories,
    });
    const extraImages = backImageB64 ? [[backImageB64, backMimeType || "image/jpeg"]] : null;
    const aiRes = await callAiWithError(provider, apiKey, prompt, imageB64, mimeType, {
      timeoutMs: 22000,
      maxOutputTokens: 450,
      extraImages,
    });
    const aiRaw = aiRes.data;
    if (aiRaw) {
      if (aiRaw.quality_ok === false) {
        return {
          quality_ok: false,
          quality_reason: String(
            aiRaw.quality_reason || "Photo is not clear enough for AI scan. Please retake or enter details manually."
          ),
          ai_source: provider,
        };
      }
      if (cleanUserCat && !aiRaw.category) aiRaw.category = cleanUserCat;
      const normalized = normalizeGarmentFields(aiRaw, dominantHex);
      if (cleanUserCat && normalized.category !== cleanUserCat) {
        normalized.category = cleanUserCat;
        normalized.layer_role =
          cleanUserCat === "tops"
            ? inferTopLayerRole({
                category: cleanUserCat,
                subcategory: normalized.subcategory,
                name: normalized.name,
                fabric: normalized.fabric,
                layer_role: aiRaw.layer_role,
                is_base_layer: aiRaw.is_base_layer,
              })
            : "";
        normalized.is_base_layer =
          cleanUserCat === "tops"
            ? inferIsBaseLayer(
                cleanUserCat,
                normalized.subcategory,
                normalized.name,
                normalized.fabric,
                aiRaw.is_base_layer
              )
            : null;
      }
      normalized.quality_ok = true;
      normalized.ai_source = provider;
      normalized.ai_confidence = 0.94;
      normalized.clarification_question = String(aiRaw.clarification_question || "").trim();
      normalized.clarification_field = String(aiRaw.clarification_field || "").trim();
      normalized.clarification_options = Array.isArray(aiRaw.clarification_options)
        ? aiRaw.clarification_options.map(String).slice(0, 4)
        : [];
      const rawPct = aiRaw.front_photo_quality_pct;
      const frontQualityPct =
        typeof rawPct === "number" && Number.isFinite(rawPct)
          ? Math.max(0, Math.min(100, Math.round(rawPct)))
          : null;
      const rawTip = aiRaw.photo_quality_tip;
      const photoQualityTip = rawTip == null ? "" : String(rawTip).trim().slice(0, 140);
      const recommendBack =
        Boolean(aiRaw.recommend_back_photo) &&
        !Boolean(backImageB64) &&
        !["shoes", "accessories"].includes(normalized.category);
      normalized.front_photo_quality_pct = frontQualityPct;
      normalized.photo_quality_tip = photoQualityTip;
      normalized.recommend_back_photo = recommendBack;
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
      localRes.layer_role =
        cleanUserCat === "tops"
          ? inferTopLayerRole({
              category: cleanUserCat,
              subcategory: localRes.subcategory,
              name: localRes.name,
              fabric: localRes.fabric,
            })
          : "";
      localRes.is_base_layer = inferIsBaseLayer(
        cleanUserCat,
        localRes.subcategory,
        localRes.name,
        localRes.fabric
      );
    }
    if (["shoes", "accessories"].includes(cleanUserCat)) {
      localRes.fit = "";
      if (localRes.fabric === "Cotton") localRes.fabric = "Leather";
    }
  } else {
    const combinedText = `${filename} ${hint}`.toLowerCase();
    const hasKeyword = [
      "shirt",
      "tee",
      "sweater",
      "hoodie",
      "jean",
      "pant",
      "trouser",
      "short",
      "skirt",
      "coat",
      "jacket",
      "blazer",
      "dress",
      "shoe",
      "sneaker",
      "boot",
      "loafer",
      "bag",
      "hat",
      "scarf",
    ].some((k) => combinedText.includes(k));
    if (!hasKeyword) {
      localRes.clarification_question = "Which category fits this piece best?";
      localRes.clarification_field = "category";
      localRes.clarification_options = ["tops", "bottoms", "outerwear", "dresses", "shoes", "accessories"];
    }
  }
  localRes.quality_ok = true;
  localRes.front_photo_quality_pct = null;
  localRes.photo_quality_tip = "";
  localRes.recommend_back_photo = false;
  return localRes;
}

/**
 * Build the image-generation prompt to transform a garment snapshot into a clean studio product photo.
 * @param {object} [params={}] - Garment context details.
 * @param {string} [params.side="front"] - Garment side (`front` or `back`).
 * @param {string} [params.itemName=""] - Item title.
 * @param {string} [params.category=""] - Garment category.
 * @param {string} [params.subcategory=""] - Garment subcategory.
 * @param {string} [params.primaryColor=""] - Primary color label.
 * @param {string} [params.extraContext=""] - Optional user correction instructions.
 * @returns {string} Studio product photography prompt.
 */
export function buildStudioGarmentPrompt({
  side = "front",
  itemName = "",
  category = "",
  subcategory = "",
  primaryColor = "",
  extraContext = "",
} = {}) {
  const cleanSide = String(side || "").trim().toLowerCase() === "back" ? "back view" : "front view";
  const details = [primaryColor, subcategory || category, itemName]
    .map((s) => String(s || "").trim())
    .filter(Boolean)
    .join(", ");
  let prompt =
    `Create a clean e-commerce studio product photograph showing ONLY the exact clothing/footwear/accessory item ` +
    `from the reference photo (${cleanSide}${details ? `; item: ${details}` : ""}). ` +
    "Preserve its exact color, fabric texture, stitching, logos, graphics, buttons, zippers, shape, and proportions faithfully. " +
    "Completely remove any person, skin, hands, hanger, mannequin, bed, floor, shadows from clutter, and original background. " +
    "Present the item neatly centered as a flat-lay or invisible ghost-mannequin product shot on a completely plain seamless solid off-white studio background (#F7F7F5) with soft, even studio lighting. " +
    "No props, no text, no watermarks.";
  const ctx = String(extraContext || "").trim();
  if (ctx) {
    prompt += ` User correction / extra context (follow closely): ${ctx}.`;
  }
  return prompt;
}

/**
 * Generate a clean seamless studio product photo from a reference garment image.
 * @param {object} [params={}] - Studio photo generation options and API keys.
 * @param {string} [params.imageData=""] - Reference garment image data URL.
 * @param {string} [params.side="front"] - View side (`front` or `back`).
 * @param {string} [params.itemName=""] - Item name.
 * @param {string} [params.category=""] - Garment category.
 * @param {string} [params.subcategory=""] - Garment subcategory.
 * @param {string} [params.primaryColor=""] - Primary color label.
 * @param {string} [params.extraContext=""] - Optional extra user instructions.
 * @param {string} [params.aiProvider=""] - Preferred AI provider.
 * @param {string} [params.imageProvider=""] - Preferred image provider.
 * @param {string} [params.geminiApiKey=""] - Gemini API key.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @param {string} [params.claudeApiKey=""] - Claude API key (used to explain unsupported image gen).
 * @returns {Promise<Record<string, any>>} Studio photo result with `imageUrl`, `provider`, and warnings.
 */
export async function generateStudioGarmentPhoto({
  imageData = "",
  side = "front",
  itemName = "",
  category = "",
  subcategory = "",
  primaryColor = "",
  extraContext = "",
  aiProvider = "",
  imageProvider = "",
  geminiApiKey = "",
  openaiApiKey = "",
  claudeApiKey = "",
} = {}) {
  if (!String(imageData || "").trim()) {
    return {
      imageUrl: null,
      provider: null,
      model: null,
      paid_tier_required: false,
      unsupported_by_provider: false,
      warning: "No reference photo was provided to rebuild.",
    };
  }
  const { provider: imgProvider, apiKey: imgKey } = resolveImageProvider({
    imageProvider,
    aiProvider,
    geminiApiKey,
    openaiApiKey,
  });
  if (!imgKey) {
    const hasClaude = Boolean(String(claudeApiKey || "").trim());
    return {
      imageUrl: null,
      provider: null,
      model: null,
      paid_tier_required: false,
      unsupported_by_provider: hasClaude,
      warning: hasClaude
        ? CLAUDE_NO_IMAGE_ERROR
        : "Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate clean blank-background studio photos.",
    };
  }
  const prompt = buildStudioGarmentPrompt({
    side,
    itemName,
    category,
    subcategory,
    primaryColor,
    extraContext,
  });
  const res = await callAiImageWithError(imgProvider, imgKey, prompt, imageData, 45000);
  const paidReq = Boolean(!res.imageUrl && imgProvider === "gemini" && res.error && isPaidTierMessage(res.error));
  return {
    imageUrl: res.imageUrl || null,
    provider: imgProvider,
    model: res.imageUrl ? (res.model || null) : null,
    paid_tier_required: paidReq,
    unsupported_by_provider: false,
    warning: res.imageUrl ? null : (res.error || "Could not generate studio photo."),
  };
}
