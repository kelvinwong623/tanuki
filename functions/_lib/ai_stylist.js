/** AI garment scanning (Gemini Vision + Local Smart Scan) and fashion outfit engine for Cloudflare Pages. */

import {
  FASHION_COLORS,
  evaluatePaletteHarmony,
  extractItemColors,
  hexToRgb,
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

export const SUPPORTED_AI_PROVIDERS = ["gemini", "openai", "claude"];

export const OPENAI_TEXT_VISION_MODELS = [
  "gpt-5-mini",
  "gpt-4.1-mini",
  "gpt-4o-mini",
];

export const OPENAI_IMAGE_MODELS = [
  "gpt-image-1-mini",
  "gpt-image-1",
];

export const CLAUDE_TEXT_VISION_MODELS = [
  "claude-haiku-5-5",
  "claude-sonnet-5-6",
  "claude-haiku-4-5",
  "claude-sonnet-4-5",
];

const ANTHROPIC_API_VERSION = "2023-06-01";

const TEXT_VISION_FEATURES = [
  "Photo Scan",
  "Stylist",
  "Trip Planner",
  "Piece Suggester",
  "Look Concepts",
];
const IMAGE_GEN_FEATURES = ["Studio Garment Photos", "AI Lookbook Images", "Virtual Try-On"];
const FEATURE_CHECK_SWATCH_PROMPT = "A plain minimalist off-white studio fabric swatch";
const PAID_TIER_BILLING_ERROR =
  "Nano Banana / Gemini image models require Google AI Studio Paid Tier billing. " +
  "Photo Scan, Stylist, Trip Planner, Piece Suggester, and Look Concepts work on the Free Tier.";
const CLAUDE_NO_IMAGE_ERROR =
  "Claude (Anthropic) does not offer native image generation. " +
  "Pair it with a Paid Gemini or ChatGPT (OpenAI) API key for Studio Garment Photos, " +
  "AI Lookbook Photos, and Virtual Try-On.";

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

function resolveTextProvider({
  aiProvider = "",
  geminiApiKey = "",
  openaiApiKey = "",
  claudeApiKey = "",
} = {}) {
  const keys = {
    gemini: String(geminiApiKey || "").trim(),
    openai: String(openaiApiKey || "").trim(),
    claude: String(claudeApiKey || "").trim(),
  };
  const pref = String(aiProvider || "").trim().toLowerCase();
  if (SUPPORTED_AI_PROVIDERS.includes(pref) && keys[pref]) {
    return { provider: pref, apiKey: keys[pref] };
  }
  for (const p of SUPPORTED_AI_PROVIDERS) {
    if (keys[p]) return { provider: p, apiKey: keys[p] };
  }
  return { provider: "", apiKey: "" };
}

function resolveImageProvider({
  imageProvider = "",
  aiProvider = "",
  geminiApiKey = "",
  openaiApiKey = "",
} = {}) {
  const keys = {
    gemini: String(geminiApiKey || "").trim(),
    openai: String(openaiApiKey || "").trim(),
  };
  const prefImg = String(imageProvider || "").trim().toLowerCase();
  if (keys[prefImg]) return { provider: prefImg, apiKey: keys[prefImg] };
  const prefTxt = String(aiProvider || "").trim().toLowerCase();
  if (keys[prefTxt]) return { provider: prefTxt, apiKey: keys[prefTxt] };
  if (keys.openai) return { provider: "openai", apiKey: keys.openai };
  if (keys.gemini) return { provider: "gemini", apiKey: keys.gemini };
  return { provider: "", apiKey: "" };
}

function normalizeImageMime(mimeType = "image/jpeg") {
  const low = String(mimeType || "image/jpeg").trim().toLowerCase();
  if (["image/jpeg", "image/png", "image/gif", "image/webp"].includes(low)) return low;
  if (low === "image/jpg") return "image/jpeg";
  return "image/jpeg";
}

function base64ToUint8Array(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function classifyOpenAiError(status = 0, rawMsg = "") {
  const msg = String(rawMsg || "").trim();
  const low = msg.toLowerCase();
  if (status === 401 || low.includes("invalid_api_key") || low.includes("incorrect api key") || low.includes("invalid api key") || low.includes("unauthorized")) {
    return "Your OpenAI (ChatGPT) API key is invalid or lacks permission. Check or replace it in Settings.";
  }
  if (low.includes("insufficient_quota") || low.includes("billing") || low.includes("not active") || low.includes("credit balance") || low.includes("hard limit")) {
    return "Your OpenAI API account has insufficient billing credits (ChatGPT Plus does not include API credits). Add credits on platform.openai.com.";
  }
  if (status === 429 || low.includes("rate limit") || low.includes("rate_limit")) {
    return "Your OpenAI API rate limit was temporarily reached. Wait a moment and try again.";
  }
  if (status === 404 || low.includes("model_not_found") || low.includes("does not exist") || low.includes("not found") || low.includes("not supported")) {
    return msg ? `The requested OpenAI model isn't available for this API key (${msg}).` : "The requested OpenAI model isn't available for this API key.";
  }
  if (status >= 500) {
    return "OpenAI's service is temporarily busy. Please try again in a moment.";
  }
  return msg || "OpenAI API request failed. Please try again.";
}

async function readOpenAiHttpError(resp) {
  let rawMsg = `OpenAI API returned HTTP ${resp.status}`;
  try {
    const body = await resp.json();
    const errObj = body?.error;
    if (errObj && typeof errObj === "object") {
      rawMsg = String(errObj.message || rawMsg);
      const code = String(errObj.code || "");
      if (code && !rawMsg.toLowerCase().includes(code.toLowerCase())) {
        rawMsg = `${rawMsg} (${code})`;
      }
    }
  } catch {
    // ignore parse failure
  }
  return classifyOpenAiError(resp.status, rawMsg);
}

async function listOpenAiModels(apiKey) {
  const resp = await fetch("https://api.openai.com/v1/models", {
    headers: { Authorization: `Bearer ${String(apiKey || "").trim()}` },
    signal: timeoutSignal(8000),
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  return Array.isArray(data?.data) ? data.data.map((m) => String(m?.id || "")).filter(Boolean) : [];
}

async function discoverOpenAiChatModel(apiKey) {
  try {
    const models = await listOpenAiModels(apiKey);
    const usable = models.filter(
      (m) =>
        /^(gpt-|o1|o3|o4)/i.test(m) &&
        !/image|audio|realtime|transcribe|tts|whisper|embedding|moderation|search|codex/i.test(m)
    );
    const notTried = usable.filter((m) => !OPENAI_TEXT_VISION_MODELS.includes(m));
    const pool = notTried.length ? notTried : usable;
    return (
      pool.find((n) => /gpt-5/i.test(n) && /mini/i.test(n)) ||
      pool.find((n) => /mini/i.test(n)) ||
      pool.find((n) => /^gpt-/i.test(n)) ||
      pool[0] ||
      null
    );
  } catch {
    return null;
  }
}

async function discoverOpenAiImageModel(apiKey) {
  try {
    const models = await listOpenAiModels(apiKey);
    const usable = models.filter((m) => m.toLowerCase().includes("gpt-image"));
    const notTried = usable.filter((m) => !OPENAI_IMAGE_MODELS.includes(m));
    const pool = notTried.length ? notTried : usable;
    return pool.find((n) => n.toLowerCase().includes("mini")) || pool[0] || null;
  } catch {
    return null;
  }
}

function isOpenAiReasoningModel(model) {
  return /^(gpt-5|gpt-6|o1|o3|o4)/i.test(String(model || "").trim());
}

async function callOpenAiWithError(
  apiKey,
  prompt,
  imageB64 = null,
  mimeType = "image/jpeg",
  { timeoutMs = 22000, maxOutputTokens = null, extraImages = null, useJson = true } = {}
) {
  const key = String(apiKey || "").trim();
  if (!key) return { data: null, model: null, error: null };
  const content = [{ type: "text", text: prompt }];
  if (imageB64) {
    content.push({
      type: "image_url",
      image_url: { url: `data:${normalizeImageMime(mimeType)};base64,${imageB64}` },
    });
  }
  if (Array.isArray(extraImages)) {
    for (const [imgData, imgMime] of extraImages) {
      if (imgData) {
        content.push({
          type: "image_url",
          image_url: { url: `data:${normalizeImageMime(imgMime)};base64,${imgData}` },
        });
      }
    }
  }

  let lastError = null;
  let sawUnavailable = false;

  const tryModel = async (model) => {
    const payload = {
      model,
      messages: [{ role: "user", content }],
    };
    if (isOpenAiReasoningModel(model)) {
      payload.max_completion_tokens = useJson
        ? Math.max(Number(maxOutputTokens || 1024), 2048)
        : Math.max(Number(maxOutputTokens || 16), 32);
    } else {
      payload.temperature = useJson ? 0.25 : 0;
      if (maxOutputTokens !== null && maxOutputTokens !== undefined) {
        payload.max_completion_tokens = Number(maxOutputTokens);
      }
    }
    if (useJson) payload.response_format = { type: "json_object" };

    try {
      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify(payload),
        signal: timeoutSignal(timeoutMs),
      });
      if (!resp.ok) {
        const err = await readOpenAiHttpError(resp);
        if (isInvalidKeyClassified(err)) return { data: null, error: err, retry: false, unavailable: false };
        const unavail = resp.status === 400 || resp.status === 404 || resp.status >= 500 || err.toLowerCase().includes("model isn't available");
        return { data: null, error: err, retry: unavail, unavailable: unavail };
      }
      const body = await resp.json();
      const text = String(body?.choices?.[0]?.message?.content || "");
      if (!text.trim() && useJson) return { data: null, error: "OpenAI returned an empty response.", retry: false, unavailable: false };
      if (!useJson) return { data: { text: text.trim() }, error: null, retry: false, unavailable: false };
      const parsed = extractJsonBlock(text);
      if (!parsed) return { data: null, error: "OpenAI returned an unexpected response format.", retry: false, unavailable: false };
      return { data: parsed, error: null, retry: false, unavailable: false };
    } catch (err) {
      return { data: null, error: `Could not reach OpenAI (${err?.message || "network error"}).`, retry: true, unavailable: false };
    }
  };

  for (const model of OPENAI_TEXT_VISION_MODELS) {
    const r = await tryModel(model);
    if (r.data) return { data: r.data, model, error: null };
    if (r.error) lastError = r.error;
    if (r.unavailable) sawUnavailable = true;
    if (!r.retry) return { data: null, model: null, error: lastError };
  }
  if (sawUnavailable) {
    const discovered = await discoverOpenAiChatModel(key);
    if (discovered && !OPENAI_TEXT_VISION_MODELS.includes(discovered)) {
      const r = await tryModel(discovered);
      if (r.data) return { data: r.data, model: discovered, error: null };
      if (r.error) lastError = r.error;
    }
  }
  return { data: null, model: null, error: lastError || "Could not reach OpenAI." };
}

async function callOpenAiImageWithError(apiKey, prompt, refImageDataUrl = "", timeoutMs = 45000) {
  const key = String(apiKey || "").trim();
  if (!key) return { imageUrl: null, model: null, error: "No OpenAI API key provided." };
  const parsedRef = parseDataUrl(refImageDataUrl);
  let refBytes = null;
  let refMime = "image/jpeg";
  if (parsedRef?.data) {
    try {
      refMime = normalizeImageMime(parsedRef.mimeType);
      refBytes = base64ToUint8Array(parsedRef.data);
    } catch {
      refBytes = null;
    }
  }
  const ext = refMime === "image/png" ? "png" : refMime === "image/webp" ? "webp" : "jpg";
  let lastError = null;
  let sawUnavailable = false;

  const tryImageModel = async (model) => {
    try {
      let resp;
      if (refBytes) {
        const form = new FormData();
        form.append("model", model);
        form.append("prompt", prompt);
        form.append("size", "1024x1024");
        form.append("output_format", "jpeg");
        form.append("quality", "low");
        form.append("image", new Blob([refBytes], { type: refMime }), `garment.${ext}`);
        resp = await fetch("https://api.openai.com/v1/images/edits", {
          method: "POST",
          headers: { Authorization: `Bearer ${key}` },
          body: form,
          signal: timeoutSignal(timeoutMs),
        });
      } else {
        resp = await fetch("https://api.openai.com/v1/images/generations", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model,
            prompt,
            size: "1024x1024",
            output_format: "jpeg",
            quality: "low",
          }),
          signal: timeoutSignal(timeoutMs),
        });
      }
      if (!resp.ok) {
        const err = await readOpenAiHttpError(resp);
        if (isInvalidKeyClassified(err)) return { imageUrl: null, error: err, retry: false, unavailable: false };
        const unavail = resp.status === 400 || resp.status === 404 || resp.status >= 500 || err.toLowerCase().includes("model isn't available");
        return { imageUrl: null, error: err, retry: true, unavailable: unavail };
      }
      const body = await resp.json();
      const b64 = body?.data?.[0]?.b64_json;
      if (b64) {
        return { imageUrl: `data:image/jpeg;base64,${b64}`, error: null, retry: false, unavailable: false };
      }
      return { imageUrl: null, error: "OpenAI did not return an image. Try a different prompt or photo.", retry: true, unavailable: false };
    } catch (err) {
      return { imageUrl: null, error: `Could not reach OpenAI (${err?.message || "network error"}).`, retry: true, unavailable: false };
    }
  };

  for (const model of OPENAI_IMAGE_MODELS) {
    const r = await tryImageModel(model);
    if (r.imageUrl) return { imageUrl: r.imageUrl, model, error: null };
    if (r.error) lastError = r.error;
    if (r.unavailable) sawUnavailable = true;
    if (!r.retry) return { imageUrl: null, model: null, error: lastError };
  }
  if (sawUnavailable) {
    const discovered = await discoverOpenAiImageModel(key);
    if (discovered && !OPENAI_IMAGE_MODELS.includes(discovered)) {
      const r = await tryImageModel(discovered);
      if (r.imageUrl) return { imageUrl: r.imageUrl, model: discovered, error: null };
      if (r.error) lastError = r.error;
    }
  }
  return { imageUrl: null, model: null, error: lastError || "Could not generate image with your OpenAI API key." };
}

function classifyClaudeError(status = 0, rawMsg = "") {
  const msg = String(rawMsg || "").trim();
  const low = msg.toLowerCase();
  if (status === 401 || status === 403 || low.includes("authentication_error") || low.includes("invalid x-api-key") || low.includes("invalid api key") || low.includes("permission")) {
    return "Your Claude (Anthropic) API key is invalid or lacks permission. Check or replace it in Settings.";
  }
  if (low.includes("credit balance") || low.includes("billing") || low.includes("insufficient")) {
    return "Your Anthropic API account has insufficient credits (Claude Pro does not include API credits). Add credits on console.anthropic.com.";
  }
  if (status === 429 || low.includes("rate_limit") || low.includes("rate limit")) {
    return "Your Anthropic API rate limit was temporarily reached. Wait a moment and try again.";
  }
  if (status === 404 || low.includes("not_found_error") || low.includes("not found")) {
    return msg ? `The requested Claude model isn't available for this API key (${msg}).` : "The requested Claude model isn't available for this API key.";
  }
  if (status === 529 || status >= 500 || low.includes("overloaded")) {
    return "Anthropic's Claude service is temporarily busy. Please try again in a moment.";
  }
  return msg || "Claude API request failed. Please try again.";
}

async function readClaudeHttpError(resp) {
  let rawMsg = `Claude API returned HTTP ${resp.status}`;
  try {
    const body = await resp.json();
    const errObj = body?.error;
    if (errObj && typeof errObj === "object") {
      rawMsg = String(errObj.message || rawMsg);
      const errType = String(errObj.type || "");
      if (errType && !rawMsg.toLowerCase().includes(errType.toLowerCase())) {
        rawMsg = `${rawMsg} (${errType})`;
      }
    }
  } catch {
    // ignore parse failure
  }
  return classifyClaudeError(resp.status, rawMsg);
}

async function listClaudeModels(apiKey) {
  const resp = await fetch("https://api.anthropic.com/v1/models", {
    headers: {
      "x-api-key": String(apiKey || "").trim(),
      "anthropic-version": ANTHROPIC_API_VERSION,
    },
    signal: timeoutSignal(8000),
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  return Array.isArray(data?.data) ? data.data.map((m) => String(m?.id || "")).filter(Boolean) : [];
}

async function discoverClaudeModel(apiKey) {
  try {
    const models = await listClaudeModels(apiKey);
    const notTried = models.filter((m) => !CLAUDE_TEXT_VISION_MODELS.includes(m));
    const pool = notTried.length ? notTried : models;
    return (
      pool.find((n) => n.toLowerCase().includes("haiku")) ||
      pool.find((n) => n.toLowerCase().includes("sonnet")) ||
      pool[0] ||
      null
    );
  } catch {
    return null;
  }
}

async function callClaudeWithError(
  apiKey,
  prompt,
  imageB64 = null,
  mimeType = "image/jpeg",
  { timeoutMs = 22000, maxOutputTokens = null, extraImages = null, useJson = true } = {}
) {
  const key = String(apiKey || "").trim();
  if (!key) return { data: null, model: null, error: null };
  // Anthropic performs best with image blocks BEFORE text blocks.
  const content = [];
  if (imageB64) {
    content.push({
      type: "image",
      source: {
        type: "base64",
        media_type: normalizeImageMime(mimeType),
        data: imageB64,
      },
    });
  }
  if (Array.isArray(extraImages)) {
    for (const [imgData, imgMime] of extraImages) {
      if (imgData) {
        content.push({
          type: "image",
          source: {
            type: "base64",
            media_type: normalizeImageMime(imgMime),
            data: imgData,
          },
        });
      }
    }
  }
  content.push({ type: "text", text: prompt });

  let lastError = null;
  let sawUnavailable = false;

  const tryModel = async (model) => {
    const payload = {
      model,
      max_tokens: useJson
        ? Math.max(Number(maxOutputTokens || 1024), 1024)
        : Math.max(Number(maxOutputTokens || 16), 16),
      messages: [{ role: "user", content }],
    };
    try {
      const resp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": key,
          "anthropic-version": ANTHROPIC_API_VERSION,
        },
        body: JSON.stringify(payload),
        signal: timeoutSignal(timeoutMs),
      });
      if (!resp.ok) {
        const err = await readClaudeHttpError(resp);
        if (isInvalidKeyClassified(err)) return { data: null, error: err, retry: false, unavailable: false };
        const unavail = resp.status === 400 || resp.status === 404 || resp.status === 529 || resp.status >= 500 || err.toLowerCase().includes("model isn't available");
        return { data: null, error: err, retry: unavail, unavailable: unavail };
      }
      const body = await resp.json();
      const blocks = Array.isArray(body?.content) ? body.content : [];
      const text = blocks.filter((b) => b && b.type === "text").map((b) => String(b.text || "")).join("\n");
      if (!text.trim() && useJson) return { data: null, error: "Claude returned an empty response.", retry: false, unavailable: false };
      if (!useJson) return { data: { text: text.trim() }, error: null, retry: false, unavailable: false };
      const parsed = extractJsonBlock(text);
      if (!parsed) return { data: null, error: "Claude returned an unexpected response format.", retry: false, unavailable: false };
      return { data: parsed, error: null, retry: false, unavailable: false };
    } catch (err) {
      return { data: null, error: `Could not reach Anthropic Claude (${err?.message || "network error"}).`, retry: true, unavailable: false };
    }
  };

  for (const model of CLAUDE_TEXT_VISION_MODELS) {
    const r = await tryModel(model);
    if (r.data) return { data: r.data, model, error: null };
    if (r.error) lastError = r.error;
    if (r.unavailable) sawUnavailable = true;
    if (!r.retry) return { data: null, model: null, error: lastError };
  }
  if (sawUnavailable) {
    const discovered = await discoverClaudeModel(key);
    if (discovered && !CLAUDE_TEXT_VISION_MODELS.includes(discovered)) {
      const r = await tryModel(discovered);
      if (r.data) return { data: r.data, model: discovered, error: null };
      if (r.error) lastError = r.error;
    }
  }
  return { data: null, model: null, error: lastError || "Could not reach Anthropic Claude." };
}

async function callAiWithError(provider, apiKey, prompt, imageB64 = null, mimeType = "image/jpeg", options = {}) {
  if (!provider || !String(apiKey || "").trim()) return { data: null, error: null };
  if (provider === "openai") {
    const res = await callOpenAiWithError(apiKey, prompt, imageB64, mimeType, options);
    return { data: res.data, error: res.error };
  }
  if (provider === "claude") {
    const res = await callClaudeWithError(apiKey, prompt, imageB64, mimeType, options);
    return { data: res.data, error: res.error };
  }
  return callGeminiWithError(apiKey, prompt, imageB64, mimeType, options);
}

async function callAiImageWithError(provider, apiKey, prompt, refImageDataUrl = "", timeoutMs = 45000) {
  if (provider === "claude") {
    return { imageUrl: null, model: null, error: CLAUDE_NO_IMAGE_ERROR };
  }
  if (provider === "openai") {
    return callOpenAiImageWithError(apiKey, prompt, refImageDataUrl, timeoutMs);
  }
  if (provider === "gemini") {
    return callGeminiImageWithError(apiKey, prompt, refImageDataUrl, timeoutMs);
  }
  return {
    imageUrl: null,
    model: null,
    error: "Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate AI images.",
  };
}

function buildStudioGarmentPrompt({
  side = "front",
  itemName = "",
  category = "",
  subcategory = "",
  primaryColor = "",
  extraContext = "",
} = {}) {
  const cleanSide = String(side || "").trim().toLowerCase() === "back" ? "back view" : "front view";
  const details = [primaryColor, subcategory || category, itemName].map((s) => String(s || "").trim()).filter(Boolean).join(", ");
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
          quality_reason: String(aiRaw.quality_reason || "Photo is not clear enough for AI scan. Please retake or enter details manually."),
          ai_source: provider,
        };
      }
      if (cleanUserCat && !aiRaw.category) aiRaw.category = cleanUserCat;
      const normalized = normalizeGarmentFields(aiRaw, dominantHex);
      if (cleanUserCat) normalized.category = cleanUserCat;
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
  localRes.front_photo_quality_pct = null;
  localRes.photo_quality_tip = "";
  localRes.recommend_back_photo = false;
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

const ABOUT_ME_SKIN_DEPTH_LABELS = {
  fair: "Fair",
  light: "Light",
  medium: "Medium",
  tan: "Tan",
  deep: "Deep",
};
const ABOUT_ME_UNDERTONE_LABELS = {
  warm: "Warm",
  cool: "Cool",
  neutral: "Neutral",
  olive: "Olive",
};
const ABOUT_ME_FACE_SHAPE_LABELS = {
  oval: "Oval",
  round: "Round",
  square: "Square",
  heart: "Heart",
  long: "Long",
};
const ABOUT_ME_BODY_BUILD_LABELS = {
  slim: "Slim",
  athletic: "Athletic",
  average: "Average",
  broad: "Broad",
  fuller: "Fuller / Plus",
};
const ABOUT_ME_SILHOUETTE_LABELS = {
  streamline: "Streamline / Slimming",
  elongate: "Elongate / Look Taller",
  structure: "Add Structure",
  balanced: "Balanced",
  relaxed: "Relaxed / Oversized",
};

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

function aboutMeProfileParts(raw) {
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

export function formatAboutMePromptBlock(raw) {
  const parts = aboutMeProfileParts(raw);
  if (!parts.length) return "";
  return (
    `User Styling Profile (About Me): ${parts.join("; ")}. ` +
    "Tailor recommendations constructively for flattering color harmony near the face, " +
    "necklines/collars, and proportion/drape (never comment negatively on appearance)."
  );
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

function selectGeminiFlashModel(list = [], excludeKnown = false) {
  const usable = list
    .filter((m) => m && typeof m === "object" && Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
    .map((m) => String(m.name || "").replace(/^models\//, ""))
    .filter((name) => name && !/embedding|imagen|veo|tts|audio|robotics|nano-banana|image/i.test(name));
  const pool = excludeKnown
    ? (() => {
        const notTried = usable.filter((n) => !GEMINI_TEXT_VISION_MODELS.includes(n));
        return notTried.length ? notTried : usable;
      })()
    : usable;
  return (
    pool.find((n) => /flash/i.test(n) && !/image|lite|8b/i.test(n)) ||
    pool.find((n) => /flash/i.test(n)) ||
    pool[0] ||
    null
  );
}

function selectGeminiImageModel(list = [], excludeKnown = false) {
  const usable = list
    .filter((m) => m && typeof m === "object" && Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
    .map((m) => String(m.name || "").replace(/^models\//, ""))
    .filter((name) => {
      const low = name.toLowerCase();
      return name && (low.includes("image") || low.includes("nano-banana")) && !low.includes("imagen");
    });
  const pool = excludeKnown
    ? (() => {
        const notTried = usable.filter((n) => !GEMINI_IMAGE_MODELS.includes(n));
        return notTried.length ? notTried : usable;
      })()
    : usable;
  return (
    pool.find((n) => n.toLowerCase().includes("nano-banana")) ||
    pool.find((n) => n.toLowerCase().includes("flash-lite-image") || n.toLowerCase().includes("flash-image")) ||
    pool[0] ||
    null
  );
}

/** Verify that a user-supplied Gemini API key works with Gemini before saving it. */
export async function discoverGeminiFlashModel(apiKey) {
  try {
    return selectGeminiFlashModel(await listGeminiModels(apiKey), true);
  } catch {
    return null;
  }
}

export async function discoverGeminiImageModel(apiKey) {
  try {
    return selectGeminiImageModel(await listGeminiModels(apiKey), true);
  } catch {
    return null;
  }
}

/** Verify a Gemini API key strictly via GET /v1beta/models (0 tokens, $0.00). */
export async function pingGeminiApiKeyZeroCost(apiKey = "") {
  const key = String(apiKey || "").trim();
  if (!key) {
    return {
      configured: false,
      valid: false,
      zero_cost: true,
      model_count: 0,
      flash_model: null,
      image_model: null,
      error: "Key not configured.",
    };
  }

  const redactKey = (msg) =>
    key.length >= 6 && msg.includes(key) ? msg.split(key).join("[REDACTED]") : msg;

  try {
    const resp = await fetch("https://generativelanguage.googleapis.com/v1beta/models", {
      method: "GET",
      headers: { "x-goog-api-key": key },
      signal: timeoutSignal(8000),
    });
    if (resp.status !== 200) {
      const err = redactKey(await readGeminiHttpError(resp));
      return {
        configured: true,
        valid: false,
        zero_cost: true,
        model_count: 0,
        flash_model: null,
        image_model: null,
        error: err,
      };
    }
    const data = await resp.json();
    const models = Array.isArray(data?.models) ? data.models : [];
    return {
      configured: true,
      valid: true,
      zero_cost: true,
      model_count: models.length,
      flash_model: selectGeminiFlashModel(models, false),
      image_model: selectGeminiImageModel(models, false),
      error: null,
    };
  } catch (err) {
    return {
      configured: true,
      valid: false,
      zero_cost: true,
      model_count: 0,
      flash_model: null,
      image_model: null,
      error: redactKey(`Could not reach Google Gemini (${err?.message || "network error"}).`),
    };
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

export async function verifyAiApiKey(provider = "gemini", apiKey = "") {
  const prov = String(provider || "gemini").trim().toLowerCase();
  const key = String(apiKey || "").trim();
  if (!SUPPORTED_AI_PROVIDERS.includes(prov)) {
    return { valid: false, provider: prov, error: `Unsupported AI provider: ${prov}` };
  }
  if (prov === "openai") {
    if (!key) return { valid: false, provider: "openai", error: "Please enter an OpenAI (ChatGPT) API key." };
    const r = await callOpenAiWithError(key, "Reply OK", null, "image/jpeg", { timeoutMs: 10000, maxOutputTokens: 16, useJson: false });
    if (r.data) return { valid: true, provider: "openai", model: r.model };
    return { valid: false, provider: "openai", error: r.error || "Could not verify OpenAI API key." };
  }
  if (prov === "claude") {
    if (!key) return { valid: false, provider: "claude", error: "Please enter a Claude (Anthropic) API key." };
    const r = await callClaudeWithError(key, "Reply OK", null, "image/jpeg", { timeoutMs: 10000, maxOutputTokens: 16, useJson: false });
    if (r.data) return { valid: true, provider: "claude", model: r.model };
    return { valid: false, provider: "claude", error: r.error || "Could not verify Claude API key." };
  }
  const res = await verifyGeminiApiKey(key);
  return { ...res, provider: "gemini" };
}

export async function checkAiFeatures(provider = "gemini", apiKey = "") {
  const prov = String(provider || "gemini").trim().toLowerCase();
  const key = String(apiKey || "").trim();
  if (!SUPPORTED_AI_PROVIDERS.includes(prov)) {
    const err = `Unsupported AI provider: ${prov}`;
    return {
      valid: false,
      provider: prov,
      error: err,
      text_vision: { ok: false, model: null, features: [...TEXT_VISION_FEATURES], error: err },
      image_gen: { ok: false, model: null, paid_tier_required: false, unsupported_by_provider: false, features: [...IMAGE_GEN_FEATURES], error: err },
    };
  }
  if (prov === "gemini") {
    const res = await checkGeminiFeatures(key);
    res.provider = "gemini";
    res.image_gen.unsupported_by_provider = false;
    return res;
  }
  if (prov === "claude") {
    if (!key) {
      const err = "Please enter a Claude (Anthropic) API key.";
      return {
        valid: false,
        provider: "claude",
        error: err,
        text_vision: { ok: false, model: null, features: [...TEXT_VISION_FEATURES], error: err },
        image_gen: { ok: false, model: null, paid_tier_required: false, unsupported_by_provider: true, features: [...IMAGE_GEN_FEATURES], error: CLAUDE_NO_IMAGE_ERROR },
      };
    }
    const tvRes = await verifyAiApiKey("claude", key);
    const tvOk = Boolean(tvRes?.valid);
    const tvErr = tvOk ? null : (tvRes?.error || "Could not verify Claude text/vision access.");
    return {
      valid: tvOk,
      provider: "claude",
      error: tvOk ? null : tvErr,
      text_vision: { ok: tvOk, model: tvOk ? (tvRes.model || null) : null, features: [...TEXT_VISION_FEATURES], error: tvErr },
      image_gen: { ok: false, model: null, paid_tier_required: false, unsupported_by_provider: true, features: [...IMAGE_GEN_FEATURES], error: CLAUDE_NO_IMAGE_ERROR },
    };
  }
  // OpenAI (ChatGPT)
  if (!key) {
    const err = "Please enter an OpenAI (ChatGPT) API key.";
    return {
      valid: false,
      provider: "openai",
      error: err,
      text_vision: { ok: false, model: null, features: [...TEXT_VISION_FEATURES], error: err },
      image_gen: { ok: false, model: null, paid_tier_required: false, unsupported_by_provider: false, features: [...IMAGE_GEN_FEATURES], error: err },
    };
  }
  const tvRes = await verifyAiApiKey("openai", key);
  const tvOk = Boolean(tvRes?.valid);
  const tvErr = tvOk ? null : (tvRes?.error || "Could not verify OpenAI text/vision access.");
  const imgRes = !tvOk && tvErr && isInvalidKeyClassified(tvErr)
    ? { imageUrl: null, model: null, error: tvErr }
    : await callOpenAiImageWithError(key, FEATURE_CHECK_SWATCH_PROMPT, "", 25000);
  const imgOk = Boolean(imgRes?.imageUrl);
  const valid = tvOk || imgOk;
  return {
    valid,
    provider: "openai",
    error: valid ? null : (tvErr || imgRes?.error || "Could not verify OpenAI access."),
    text_vision: { ok: tvOk, model: tvOk ? (tvRes.model || null) : null, features: [...TEXT_VISION_FEATURES], error: tvErr },
    image_gen: { ok: imgOk, model: imgOk ? (imgRes.model || null) : null, paid_tier_required: false, unsupported_by_provider: false, features: [...IMAGE_GEN_FEATURES], error: imgOk ? null : (imgRes?.error || null) },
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
  const wantsDeals = dealPref === "deals" || /\b(deal|deals|sale|discount|cheap|budget|affordable|clearance|outlet)\b/.test(lowNote);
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
          deal_tip: String(s.deal_tip || (wantsDeals ? "Check end-of-season sales, outlet stores, or price-drop alerts." : "Prioritize natural fibers and versatile tailoring.")),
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

function normalizeHexStr(raw) {
  let cleaned = String(raw || "").trim().toUpperCase();
  if (!cleaned) return "";
  if (!cleaned.startsWith("#")) cleaned = `#${cleaned}`;
  if (/^#[0-9A-F]{3}$/.test(cleaned)) {
    cleaned = `#${cleaned[1]}${cleaned[1]}${cleaned[2]}${cleaned[2]}${cleaned[3]}${cleaned[3]}`;
  }
  return /^#[0-9A-F]{6}$/.test(cleaned) ? cleaned : "";
}

function rgbDistance(hexA, hexB) {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  return Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2);
}

function clampFormalityLabel(raw) {
  const val = String(raw || "").trim().toLowerCase().replace(/[-\s]+/g, "_");
  if (val === "casual" || val === "semi_formal" || val === "formal") return val;
  if (val === "smart_casual" || val === "business_casual" || val === "elevated" || val === "semiformal") {
    return "semi_formal";
  }
  if (val === "dressy" || val === "black_tie" || val === "business_formal") return "formal";
  return "casual";
}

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

const SHOP_CANDIDATE_ID = "__shop_candidate__";

function roundHalfUp(val) {
  return Math.floor(val + 0.5);
}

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

function getItemPrimaryHex(item) {
  const rawColors = item?.colors;
  if (Array.isArray(rawColors) && rawColors.length) {
    const first = rawColors[0];
    const hx = normalizeHexStr(first && typeof first === "object" ? first.hex : first);
    if (hx) return hx;
  }
  return normalizeHexStr(item?.primary_hex) || normalizeHexStr(item?.color_hex) || "#3F3F46";
}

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
    colors: Array.isArray(normalized.colors) && normalized.colors.length
      ? normalized.colors
      : normalizeColorList(null, primaryHex),
    fabric: String(normalized.fabric || "Cotton"),
    pattern: String(normalized.pattern || "Solid"),
    fit: String(normalized.fit || ""),
    formality: Number.isFinite(Number(normalized.formality)) ? Number(normalized.formality) : 2,
    seasons: Array.isArray(normalized.seasons) && normalized.seasons.length
      ? [...normalized.seasons]
      : ["spring", "fall"],
    temp_min_f: normalized.temp_min_f !== undefined && normalized.temp_min_f !== null ? Number(normalized.temp_min_f) : 50,
    temp_max_f: normalized.temp_max_f !== undefined && normalized.temp_max_f !== null ? Number(normalized.temp_max_f) : 78,
    weather_tags: Array.isArray(normalized.weather_tags) ? [...normalized.weather_tags] : [],
    style_tags: Array.isArray(normalized.style_tags) ? [...normalized.style_tags] : [],
    notes: String(normalized.notes || ""),
  };
}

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
      (Array.isArray(override.seasons) && override.seasons.length) || (typeof override.seasons === "string" && override.seasons.trim())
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

const INVALID_PRODUCT_URL_MSG = "Please enter a valid public https:// product URL.";
const BLOCKED_BY_STORE_MSG =
  "This store blocks automated link previews. Take a quick screenshot or save the product image " +
  "and upload it in the Photo tab instead.";
const UNREADABLE_PRODUCT_MSG =
  "Could not read product details from that link. Try pasting a direct product page URL " +
  "or upload a quick screenshot instead.";
const IMAGE_FETCH_FALLBACK_WARNING =
  "Couldn't download the store's photo directly, so Tanuki matched using the listing title " +
  "and details — upload a screenshot for visual color matching.";

const PRODUCT_FETCH_TIMEOUT_MS = 8000;
const PRODUCT_HTML_MAX_BYTES = 1_572_864; // 1.5 MB
const PRODUCT_IMAGE_MAX_BYTES = 4_194_304; // 4 MB
const PRODUCT_MAX_REDIRECTS = 3;
const PRODUCT_FETCH_USER_AGENT = "TanukiWardrobe/1.0 (+link-preview)";

const BOT_GATE_RE =
  /cf-challenge|challenge-platform|captcha|px-captcha|access denied|verify you are human/i;

const RETAIL_COLOR_SYNONYMS = [
  ["off-white", "#F5F0E6"],
  ["ecru", "#F5F0E6"],
  ["cream", "#F5F0E6"],
  ["black", "#18181B"],
  ["white", "#FAFAFA"],
  ["navy", "#1E3A5F"],
  ["grey", "#9CA3AF"],
  ["gray", "#9CA3AF"],
  ["brown", "#5C3A21"],
  ["beige", "#D6C5B3"],
  ["tan", "#D6C5B3"],
  ["green", "#1B4332"],
  ["blue", "#4A6FA5"],
  ["indigo", "#4A6FA5"],
  ["maroon", "#6B1D2F"],
  ["wine", "#6B1D2F"],
  ["red", "#B91C1C"],
  ["pink", "#F4C2C2"],
  ["purple", "#581C87"],
  ["yellow", "#D97706"],
  ["gold", "#D97706"],
  ["orange", "#B45309"],
  ["silver", "#D1D5DB"],
];

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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

function uint8ArrayToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x2000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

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

function cleanHtmlText(raw, maxLen = 240) {
  const s = String(raw || "");
  if (!s) return "";
  return decodeHtmlEntities(s.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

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
