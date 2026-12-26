/**
 * Multi-provider AI HTTP clients, error classifiers, model discovery, and key verification
 * for Gemini, OpenAI, and Claude on Cloudflare Pages Functions.
 */

import {
  ANTHROPIC_API_VERSION,
  CLAUDE_NO_IMAGE_ERROR,
  CLAUDE_TEXT_VISION_MODELS,
  FEATURE_CHECK_SWATCH_PROMPT,
  GEMINI_IMAGE_MODELS,
  GEMINI_TEXT_VISION_MODELS,
  IMAGE_GEN_FEATURES,
  OPENAI_IMAGE_MODELS,
  OPENAI_TEXT_VISION_MODELS,
  PAID_TIER_BILLING_ERROR,
  SUPPORTED_AI_PROVIDERS,
  TEXT_VISION_FEATURES,
} from "./constants.js";

/**
 * Extract and parse the first JSON object found in an LLM response string.
 * @param {string} text - Raw model output text, optionally wrapped in markdown fences.
 * @returns {Record<string, any>} Parsed JSON object.
 */
export function extractJsonBlock(text) {
  let cleaned = String(text || "").trim();
  const fence = cleaned.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/);
  if (fence) cleaned = fence[1];
  else {
    const brace = cleaned.match(/(\{[\s\S]*\})/);
    if (brace) cleaned = brace[1];
  }
  return JSON.parse(cleaned);
}

/**
 * Determine whether an upstream error message indicates a Gemini Paid Tier billing requirement.
 * @param {string} [rawMsg=""] - Raw or classified error message text.
 * @returns {boolean} True when the error indicates billing/paid tier is required.
 */
export function isPaidTierMessage(rawMsg = "") {
  const low = String(rawMsg || "").trim().toLowerCase();
  return ["limit: 0", "free tier", "free_tier", "billing", "not enabled", "paid tier"].some((k) =>
    low.includes(k)
  );
}

/**
 * Check whether a classified error message indicates an invalid or unauthorized API key.
 * @param {string} [classifiedMsg=""] - User-facing classified error message.
 * @returns {boolean} True if retrying other models would fail for the same key error.
 */
export function isInvalidKeyClassified(classifiedMsg = "") {
  const low = String(classifiedMsg || "").toLowerCase();
  return low.includes("api key is invalid") || low.includes("lacks permission");
}

/**
 * Build a Gemini `generationConfig` payload tailored to Gemini 4 vs. earlier model families.
 * @param {string} model - Gemini model identifier.
 * @param {number|null} [maxOutputTokens=null] - Desired output token limit.
 * @param {boolean} [useJson=true] - Whether to request `application/json` output.
 * @param {number} [temperature=0.25] - Sampling temperature (omitted for Gemini 4 models).
 * @returns {Record<string, any>} Gemini generationConfig object.
 */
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

/**
 * Select the preferred available text/vision AI provider and API key.
 * @param {object} [params={}] - Provider preference and candidate API keys.
 * @param {string} [params.aiProvider=""] - Preferred provider name (`gemini`, `openai`, `claude`).
 * @param {string} [params.geminiApiKey=""] - Gemini API key.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @param {string} [params.claudeApiKey=""] - Claude API key.
 * @returns {{provider: string, apiKey: string}} Resolved provider and key, or empty strings if none.
 */
export function resolveTextProvider({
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

/**
 * Select the preferred available image-generation provider (`gemini` or `openai`) and API key.
 * @param {object} [params={}] - Image/text provider preferences and candidate API keys.
 * @param {string} [params.imageProvider=""] - Explicit image provider preference.
 * @param {string} [params.aiProvider=""] - Fallback text provider preference.
 * @param {string} [params.geminiApiKey=""] - Gemini API key.
 * @param {string} [params.openaiApiKey=""] - OpenAI API key.
 * @returns {{provider: string, apiKey: string}} Resolved image provider and key, or empty strings.
 */
export function resolveImageProvider({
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

/**
 * Normalize an image MIME type to one accepted by multimodal vision APIs.
 * @param {string} [mimeType="image/jpeg"] - Raw MIME type string.
 * @returns {string} Canonical MIME type (`image/jpeg`, `image/png`, `image/gif`, or `image/webp`).
 */
export function normalizeImageMime(mimeType = "image/jpeg") {
  const low = String(mimeType || "image/jpeg").trim().toLowerCase();
  if (["image/jpeg", "image/png", "image/gif", "image/webp"].includes(low)) return low;
  if (low === "image/jpg") return "image/jpeg";
  return "image/jpeg";
}

/**
 * Decode a base64 string into a Uint8Array using Web Standard `atob`.
 * @param {string} b64 - Base64-encoded payload.
 * @returns {Uint8Array} Decoded raw bytes.
 */
export function base64ToUint8Array(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Parse a `data:` URL or raw base64 string into its MIME type and base64 payload.
 * @param {string} dataUrl - Input data URL or raw base64 string.
 * @returns {{mimeType: string, data: string}|null} Parsed parts or null if empty/malformed.
 */
export function parseDataUrl(dataUrl) {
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

/**
 * Create an `AbortSignal` that aborts after `timeoutMs` milliseconds when supported.
 * @param {number} timeoutMs - Timeout duration in milliseconds.
 * @returns {AbortSignal|undefined} AbortSignal instance or undefined if unsupported.
 */
export function timeoutSignal(timeoutMs) {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
}

/**
 * Map an OpenAI HTTP status code and error message to a user-friendly explanation.
 * @param {number} [status=0] - HTTP response status code.
 * @param {string} [rawMsg=""] - Upstream error message.
 * @returns {string} Classified user-facing error message.
 */
function classifyOpenAiError(status = 0, rawMsg = "") {
  const msg = String(rawMsg || "").trim();
  const low = msg.toLowerCase();
  if (
    status === 401 ||
    low.includes("invalid_api_key") ||
    low.includes("incorrect api key") ||
    low.includes("invalid api key") ||
    low.includes("unauthorized")
  ) {
    return "Your OpenAI (ChatGPT) API key is invalid or lacks permission. Check or replace it in Settings.";
  }
  if (
    low.includes("insufficient_quota") ||
    low.includes("billing") ||
    low.includes("not active") ||
    low.includes("credit balance") ||
    low.includes("hard limit")
  ) {
    return "Your OpenAI API account has insufficient billing credits (ChatGPT Plus does not include API credits). Add credits on platform.openai.com.";
  }
  if (status === 429 || low.includes("rate limit") || low.includes("rate_limit")) {
    return "Your OpenAI API rate limit was temporarily reached. Wait a moment and try again.";
  }
  if (
    status === 404 ||
    low.includes("model_not_found") ||
    low.includes("does not exist") ||
    low.includes("not found") ||
    low.includes("not supported")
  ) {
    return msg
      ? `The requested OpenAI model isn't available for this API key (${msg}).`
      : "The requested OpenAI model isn't available for this API key.";
  }
  if (status >= 500) {
    return "OpenAI's service is temporarily busy. Please try again in a moment.";
  }
  return msg || "OpenAI API request failed. Please try again.";
}

/**
 * Read and classify an error body from an OpenAI HTTP `Response`.
 * @param {Response} resp - Failed fetch response from OpenAI.
 * @returns {Promise<string>} Classified user-facing error message.
 */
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

/**
 * List available OpenAI model IDs for the supplied API key.
 * @param {string} apiKey - OpenAI API key.
 * @returns {Promise<string[]>} Array of available model identifiers.
 */
async function listOpenAiModels(apiKey) {
  const resp = await fetch("https://api.openai.com/v1/models", {
    headers: { Authorization: `Bearer ${String(apiKey || "").trim()}` },
    signal: timeoutSignal(8000),
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  return Array.isArray(data?.data) ? data.data.map((m) => String(m?.id || "")).filter(Boolean) : [];
}

/**
 * Discover a fallback OpenAI chat/vision model not already in the static list.
 * @param {string} apiKey - OpenAI API key.
 * @returns {Promise<string|null>} Discovered model ID or null.
 */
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

/**
 * Discover a fallback OpenAI image model not already in the static list.
 * @param {string} apiKey - OpenAI API key.
 * @returns {Promise<string|null>} Discovered image model ID or null.
 */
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

/**
 * Check whether an OpenAI model uses reasoning-style completion parameters (no temperature).
 * @param {string} model - OpenAI model identifier.
 * @returns {boolean} True for GPT-5+, o1, o3, and o4 series models.
 */
function isOpenAiReasoningModel(model) {
  return /^(gpt-5|gpt-6|o1|o3|o4)/i.test(String(model || "").trim());
}

/**
 * Call the OpenAI Chat Completions API with automatic model fallback and error classification.
 * @param {string} apiKey - OpenAI API key.
 * @param {string} prompt - Prompt text to send.
 * @param {string|null} [imageB64=null] - Optional primary base64 image.
 * @param {string} [mimeType="image/jpeg"] - MIME type of the primary image.
 * @param {object} [options={}] - Request options (`timeoutMs`, `maxOutputTokens`, `extraImages`, `useJson`).
 * @returns {Promise<{data: Record<string, any>|null, model: string|null, error: string|null}>} Response payload or error.
 */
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
        const unavail =
          resp.status === 400 ||
          resp.status === 404 ||
          resp.status >= 500 ||
          err.toLowerCase().includes("model isn't available");
        return { data: null, error: err, retry: unavail, unavailable: unavail };
      }
      const body = await resp.json();
      const text = String(body?.choices?.[0]?.message?.content || "");
      if (!text.trim() && useJson) {
        return { data: null, error: "OpenAI returned an empty response.", retry: false, unavailable: false };
      }
      if (!useJson) return { data: { text: text.trim() }, error: null, retry: false, unavailable: false };
      const parsed = extractJsonBlock(text);
      if (!parsed) {
        return { data: null, error: "OpenAI returned an unexpected response format.", retry: false, unavailable: false };
      }
      return { data: parsed, error: null, retry: false, unavailable: false };
    } catch (err) {
      return {
        data: null,
        error: `Could not reach OpenAI (${err?.message || "network error"}).`,
        retry: true,
        unavailable: false,
      };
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

/**
 * Call the OpenAI Images API (edits when a reference image is provided, otherwise generations).
 * @param {string} apiKey - OpenAI API key.
 * @param {string} prompt - Image generation/edit prompt.
 * @param {string} [refImageDataUrl=""] - Optional reference image data URL.
 * @param {number} [timeoutMs=45000] - Request timeout in milliseconds.
 * @returns {Promise<{imageUrl: string|null, model: string|null, error: string|null}>} Generated image data URL or error.
 */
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
        const unavail =
          resp.status === 400 ||
          resp.status === 404 ||
          resp.status >= 500 ||
          err.toLowerCase().includes("model isn't available");
        return { imageUrl: null, error: err, retry: true, unavailable: unavail };
      }
      const body = await resp.json();
      const b64 = body?.data?.[0]?.b64_json;
      if (b64) {
        return { imageUrl: `data:image/jpeg;base64,${b64}`, error: null, retry: false, unavailable: false };
      }
      return {
        imageUrl: null,
        error: "OpenAI did not return an image. Try a different prompt or photo.",
        retry: true,
        unavailable: false,
      };
    } catch (err) {
      return {
        imageUrl: null,
        error: `Could not reach OpenAI (${err?.message || "network error"}).`,
        retry: true,
        unavailable: false,
      };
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

/**
 * Map an Anthropic Claude HTTP status code and error message to a user-friendly explanation.
 * @param {number} [status=0] - HTTP response status code.
 * @param {string} [rawMsg=""] - Upstream error message.
 * @returns {string} Classified user-facing error message.
 */
function classifyClaudeError(status = 0, rawMsg = "") {
  const msg = String(rawMsg || "").trim();
  const low = msg.toLowerCase();
  if (
    status === 401 ||
    status === 403 ||
    low.includes("authentication_error") ||
    low.includes("invalid x-api-key") ||
    low.includes("invalid api key") ||
    low.includes("permission")
  ) {
    return "Your Claude (Anthropic) API key is invalid or lacks permission. Check or replace it in Settings.";
  }
  if (low.includes("credit balance") || low.includes("billing") || low.includes("insufficient")) {
    return "Your Anthropic API account has insufficient credits (Claude Pro does not include API credits). Add credits on console.anthropic.com.";
  }
  if (status === 429 || low.includes("rate_limit") || low.includes("rate limit")) {
    return "Your Anthropic API rate limit was temporarily reached. Wait a moment and try again.";
  }
  if (status === 404 || low.includes("not_found_error") || low.includes("not found")) {
    return msg
      ? `The requested Claude model isn't available for this API key (${msg}).`
      : "The requested Claude model isn't available for this API key.";
  }
  if (status === 529 || status >= 500 || low.includes("overloaded")) {
    return "Anthropic's Claude service is temporarily busy. Please try again in a moment.";
  }
  return msg || "Claude API request failed. Please try again.";
}

/**
 * Read and classify an error body from an Anthropic Claude HTTP `Response`.
 * @param {Response} resp - Failed fetch response from Anthropic.
 * @returns {Promise<string>} Classified user-facing error message.
 */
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

/**
 * List available Anthropic Claude model IDs for the supplied API key.
 * @param {string} apiKey - Anthropic API key.
 * @returns {Promise<string[]>} Array of available Claude model IDs.
 */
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

/**
 * Discover a fallback Anthropic Claude model not already in the static list.
 * @param {string} apiKey - Anthropic API key.
 * @returns {Promise<string|null>} Discovered Claude model ID or null.
 */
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

/**
 * Call the Anthropic Messages API with automatic model fallback and error classification.
 * @param {string} apiKey - Anthropic API key.
 * @param {string} prompt - Prompt text to send.
 * @param {string|null} [imageB64=null] - Optional primary base64 image.
 * @param {string} [mimeType="image/jpeg"] - MIME type of the primary image.
 * @param {object} [options={}] - Request options (`timeoutMs`, `maxOutputTokens`, `extraImages`, `useJson`).
 * @returns {Promise<{data: Record<string, any>|null, model: string|null, error: string|null}>} Response payload or error.
 */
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
        const unavail =
          resp.status === 400 ||
          resp.status === 404 ||
          resp.status === 529 ||
          resp.status >= 500 ||
          err.toLowerCase().includes("model isn't available");
        return { data: null, error: err, retry: unavail, unavailable: unavail };
      }
      const body = await resp.json();
      const blocks = Array.isArray(body?.content) ? body.content : [];
      const text = blocks.filter((b) => b && b.type === "text").map((b) => String(b.text || "")).join("\n");
      if (!text.trim() && useJson) {
        return { data: null, error: "Claude returned an empty response.", retry: false, unavailable: false };
      }
      if (!useJson) return { data: { text: text.trim() }, error: null, retry: false, unavailable: false };
      const parsed = extractJsonBlock(text);
      if (!parsed) {
        return { data: null, error: "Claude returned an unexpected response format.", retry: false, unavailable: false };
      }
      return { data: parsed, error: null, retry: false, unavailable: false };
    } catch (err) {
      return {
        data: null,
        error: `Could not reach Anthropic Claude (${err?.message || "network error"}).`,
        retry: true,
        unavailable: false,
      };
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

/**
 * Map a Google Gemini HTTP status code and error message to a user-friendly explanation.
 * @param {number} [status=0] - HTTP response status code.
 * @param {string} [rawMsg=""] - Upstream error message.
 * @returns {string} Classified user-facing error message.
 */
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

/**
 * Read and classify an error body from a Google Gemini HTTP `Response`.
 * @param {Response} resp - Failed fetch response from Gemini.
 * @returns {Promise<string>} Classified user-facing error message.
 */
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

/**
 * Call the Gemini `generateContent` endpoint for structured JSON output with model fallback.
 * @param {string} apiKey - Gemini API key.
 * @param {string} prompt - Prompt text to send.
 * @param {string|null} [imageB64=null] - Optional primary base64 image.
 * @param {string} [mimeType="image/jpeg"] - MIME type of the primary image.
 * @param {object} [options={}] - Request options (`timeoutMs`, `maxOutputTokens`, `extraImages`).
 * @returns {Promise<{data: Record<string, any>|null, error: string|null}>} Parsed JSON data or classified error.
 */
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

/**
 * Convenience wrapper around `callGeminiWithError` that returns only the parsed payload.
 * @param {string} apiKey - Gemini API key.
 * @param {string} prompt - Prompt text to send.
 * @param {string|null} [imageB64=null] - Optional primary base64 image.
 * @param {string} [mimeType="image/jpeg"] - MIME type of the primary image.
 * @param {object} [options={}] - Optional request overrides.
 * @returns {Promise<Record<string, any>|null>} Parsed JSON payload or null on failure.
 */
export async function callGemini(apiKey, prompt, imageB64 = null, mimeType = "image/jpeg", options = {}) {
  const res = await callGeminiWithError(apiKey, prompt, imageB64, mimeType, options);
  return res.data;
}

/**
 * Call Gemini multimodal image generation (`responseModalities: ["TEXT", "IMAGE"]`) with fallback.
 * @param {string} apiKey - Gemini API key.
 * @param {string} prompt - Image generation prompt.
 * @param {string} [refImageDataUrl=""] - Optional reference image data URL.
 * @param {number} [timeoutMs=30000] - Request timeout in milliseconds.
 * @returns {Promise<{imageUrl: string|null, model: string|null, error: string|null}>} Generated image data URL or error.
 */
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

/**
 * Convenience wrapper around `callGeminiImageWithError` returning only the image data URL.
 * @param {string} apiKey - Gemini API key.
 * @param {string} prompt - Image generation prompt.
 * @param {string} [refImageDataUrl=""] - Optional reference image data URL.
 * @returns {Promise<string|null>} Generated image data URL or null on failure.
 */
export async function callGeminiImage(apiKey, prompt, refImageDataUrl = "") {
  const res = await callGeminiImageWithError(apiKey, prompt, refImageDataUrl);
  return res.imageUrl;
}

/**
 * Dispatch a text/vision JSON request to the configured provider (`gemini`, `openai`, or `claude`).
 * @param {string} provider - Provider name.
 * @param {string} apiKey - Provider API key.
 * @param {string} prompt - Prompt text.
 * @param {string|null} [imageB64=null] - Optional base64 image payload.
 * @param {string} [mimeType="image/jpeg"] - MIME type of the image.
 * @param {object} [options={}] - Optional request settings.
 * @returns {Promise<{data: Record<string, any>|null, error: string|null}>} Parsed JSON data or error.
 */
export async function callAiWithError(
  provider,
  apiKey,
  prompt,
  imageB64 = null,
  mimeType = "image/jpeg",
  options = {}
) {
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

/**
 * Dispatch an image generation/edit request to the configured provider (`gemini` or `openai`).
 * @param {string} provider - Provider name.
 * @param {string} apiKey - Provider API key.
 * @param {string} prompt - Image prompt text.
 * @param {string} [refImageDataUrl=""] - Optional reference image data URL.
 * @param {number} [timeoutMs=45000] - Request timeout in milliseconds.
 * @returns {Promise<{imageUrl: string|null, model: string|null, error: string|null}>} Generated image data URL or error.
 */
export async function callAiImageWithError(provider, apiKey, prompt, refImageDataUrl = "", timeoutMs = 45000) {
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

/**
 * Fetch the list of available Gemini models from the `v1beta/models` endpoint.
 * @param {string} apiKey - Gemini API key.
 * @returns {Promise<Array<Record<string, any>>>} Raw model metadata entries.
 */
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

/**
 * Select the best text/vision Gemini Flash model from a `v1beta/models` list.
 * @param {Array<Record<string, any>>} [list=[]] - Raw Gemini model entries.
 * @param {boolean} [excludeKnown=false] - Whether to prioritize models outside `GEMINI_TEXT_VISION_MODELS`.
 * @returns {string|null} Selected model name without the `models/` prefix, or null.
 */
function selectGeminiFlashModel(list = [], excludeKnown = false) {
  const usable = list
    .filter(
      (m) =>
        m &&
        typeof m === "object" &&
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes("generateContent")
    )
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

/**
 * Select the best Gemini image-generation model from a `v1beta/models` list.
 * @param {Array<Record<string, any>>} [list=[]] - Raw Gemini model entries.
 * @param {boolean} [excludeKnown=false] - Whether to prioritize models outside `GEMINI_IMAGE_MODELS`.
 * @returns {string|null} Selected image model name without the `models/` prefix, or null.
 */
function selectGeminiImageModel(list = [], excludeKnown = false) {
  const usable = list
    .filter(
      (m) =>
        m &&
        typeof m === "object" &&
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes("generateContent")
    )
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

/**
 * Discover a fallback Gemini text/vision Flash model via the models listing API.
 * @param {string} apiKey - Gemini API key.
 * @returns {Promise<string|null>} Discovered model name or null.
 */
export async function discoverGeminiFlashModel(apiKey) {
  try {
    return selectGeminiFlashModel(await listGeminiModels(apiKey), true);
  } catch {
    return null;
  }
}

/**
 * Discover a fallback Gemini image-generation model via the models listing API.
 * @param {string} apiKey - Gemini API key.
 * @returns {Promise<string|null>} Discovered image model name or null.
 */
export async function discoverGeminiImageModel(apiKey) {
  try {
    return selectGeminiImageModel(await listGeminiModels(apiKey), true);
  } catch {
    return null;
  }
}

/**
 * Verify a Gemini API key strictly via `GET /v1beta/models` (0 tokens, $0.00).
 * @param {string} [apiKey=""] - Gemini API key to test.
 * @returns {Promise<Record<string, any>>} Zero-cost verification result with model availability.
 */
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

/**
 * Verify that a Gemini API key can run a minimal `generateContent` call.
 * @param {string} [geminiApiKey=""] - Gemini API key to verify.
 * @returns {Promise<{valid: boolean, model?: string, error?: string}>} Verification status and matched model.
 */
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

/**
 * Probe both Gemini text/vision and image-generation capabilities for an API key.
 * @param {string} [geminiApiKey=""] - Gemini API key to test.
 * @returns {Promise<Record<string, any>>} Feature capability breakdown for text/vision and image generation.
 */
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

/**
 * Verify an API key for any supported AI provider (`gemini`, `openai`, or `claude`).
 * @param {string} [provider="gemini"] - Provider identifier.
 * @param {string} [apiKey=""] - API key to verify.
 * @returns {Promise<{valid: boolean, provider: string, model?: string, error?: string}>} Verification result.
 */
export async function verifyAiApiKey(provider = "gemini", apiKey = "") {
  const prov = String(provider || "gemini").trim().toLowerCase();
  const key = String(apiKey || "").trim();
  if (!SUPPORTED_AI_PROVIDERS.includes(prov)) {
    return { valid: false, provider: prov, error: `Unsupported AI provider: ${prov}` };
  }
  if (prov === "openai") {
    if (!key) return { valid: false, provider: "openai", error: "Please enter an OpenAI (ChatGPT) API key." };
    const r = await callOpenAiWithError(key, "Reply OK", null, "image/jpeg", {
      timeoutMs: 10000,
      maxOutputTokens: 16,
      useJson: false,
    });
    if (r.data) return { valid: true, provider: "openai", model: r.model };
    return { valid: false, provider: "openai", error: r.error || "Could not verify OpenAI API key." };
  }
  if (prov === "claude") {
    if (!key) return { valid: false, provider: "claude", error: "Please enter a Claude (Anthropic) API key." };
    const r = await callClaudeWithError(key, "Reply OK", null, "image/jpeg", {
      timeoutMs: 10000,
      maxOutputTokens: 16,
      useJson: false,
    });
    if (r.data) return { valid: true, provider: "claude", model: r.model };
    return { valid: false, provider: "claude", error: r.error || "Could not verify Claude API key." };
  }
  const res = await verifyGeminiApiKey(key);
  return { ...res, provider: "gemini" };
}

/**
 * Probe text/vision and image-generation feature availability for any supported AI provider.
 * @param {string} [provider="gemini"] - Provider identifier (`gemini`, `openai`, `claude`).
 * @param {string} [apiKey=""] - Provider API key.
 * @returns {Promise<Record<string, any>>} Feature capability matrix for the provider.
 */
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
      image_gen: {
        ok: false,
        model: null,
        paid_tier_required: false,
        unsupported_by_provider: false,
        features: [...IMAGE_GEN_FEATURES],
        error: err,
      },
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
        image_gen: {
          ok: false,
          model: null,
          paid_tier_required: false,
          unsupported_by_provider: true,
          features: [...IMAGE_GEN_FEATURES],
          error: CLAUDE_NO_IMAGE_ERROR,
        },
      };
    }
    const tvRes = await verifyAiApiKey("claude", key);
    const tvOk = Boolean(tvRes?.valid);
    const tvErr = tvOk ? null : (tvRes?.error || "Could not verify Claude text/vision access.");
    return {
      valid: tvOk,
      provider: "claude",
      error: tvOk ? null : tvErr,
      text_vision: {
        ok: tvOk,
        model: tvOk ? (tvRes.model || null) : null,
        features: [...TEXT_VISION_FEATURES],
        error: tvErr,
      },
      image_gen: {
        ok: false,
        model: null,
        paid_tier_required: false,
        unsupported_by_provider: true,
        features: [...IMAGE_GEN_FEATURES],
        error: CLAUDE_NO_IMAGE_ERROR,
      },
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
      image_gen: {
        ok: false,
        model: null,
        paid_tier_required: false,
        unsupported_by_provider: false,
        features: [...IMAGE_GEN_FEATURES],
        error: err,
      },
    };
  }
  const tvRes = await verifyAiApiKey("openai", key);
  const tvOk = Boolean(tvRes?.valid);
  const tvErr = tvOk ? null : (tvRes?.error || "Could not verify OpenAI text/vision access.");
  const imgRes =
    !tvOk && tvErr && isInvalidKeyClassified(tvErr)
      ? { imageUrl: null, model: null, error: tvErr }
      : await callOpenAiImageWithError(key, FEATURE_CHECK_SWATCH_PROMPT, "", 25000);
  const imgOk = Boolean(imgRes?.imageUrl);
  const valid = tvOk || imgOk;
  return {
    valid,
    provider: "openai",
    error: valid ? null : (tvErr || imgRes?.error || "Could not verify OpenAI access."),
    text_vision: {
      ok: tvOk,
      model: tvOk ? (tvRes.model || null) : null,
      features: [...TEXT_VISION_FEATURES],
      error: tvErr,
    },
    image_gen: {
      ok: imgOk,
      model: imgOk ? (imgRes.model || null) : null,
      paid_tier_required: false,
      unsupported_by_provider: false,
      features: [...IMAGE_GEN_FEATURES],
      error: imgOk ? null : (imgRes?.error || null),
    },
  };
}
