/**
 * Cloudflare Pages Functions POST route handlers for `/api/*`.
 */

import { evaluateAccess, verifySitePassword } from "./access.js";
import {
  analyzeGarment,
  checkAiFeatures,
  fetchProductFromUrl,
  formatAboutMePromptBlock,
  generateExploreLook,
  generateOutfitTryOn,
  generateStudioGarmentPhoto,
  generateTrendTryOn,
  generateWeeklyExploreLooks,
  inferColorHexFromProductText,
  matchOutfitPhoto,
  pingGeminiApiKeyZeroCost,
  planTripPacking,
  recommendOutfits,
  shopFitCheck,
  shortlistOutfitItems,
  suggestWardrobeAdditions,
  validatePersonPhoto,
  verifyAiApiKey,
} from "./ai_stylist.js";
import {
  applyVisionUsageTracking,
  FREE_TIER_EXHAUSTED_MSG,
  FREE_TIER_EXHAUSTED_RE,
  getServerKeyList,
  jsonResponse,
  redactSecrets,
  resolveEffectiveAiKeys,
  TEXT_VISION_FEATURES,
  tryonQuotaWarning,
} from "./api_helpers.js";
import {
  estimatePaidImageCostCents,
  getUserUsage,
  listAllWeeklyUsage,
  recordUserUsage,
  resetUserUsage,
} from "./quota.js";

const PROTECTED_AI_POST_PATHS = new Set([
  "/api/ai/verify-key",
  "/api/ai/check-features",
  "/api/analyze",
  "/api/match-outfit-photo",
  "/api/shop-fit-check",
  "/api/studio-photo",
  "/api/recommend-shortlist",
  "/api/recommend",
  "/api/trip-plan",
  "/api/suggest-pieces",
  "/api/explore-generate",
  "/api/explore-weekly",
  "/api/validate-person-photo",
  "/api/explore-tryon",
  "/api/outfit-tryon",
]);

/**
 * Parse a front or back image field from `/api/analyze` into raw base64 and MIME type.
 * @param {any} raw - Raw `data:` URL or base64 payload from the request body.
 * @returns {{b64: string, mime: string}} Extracted base64 data and MIME type.
 */
function parseAnalyzeImageInput(raw) {
  const s = String(raw || "");
  if (!s) return { b64: "", mime: "image/jpeg" };
  if (s.startsWith("data:")) {
    const commaIdx = s.indexOf(",");
    const header = commaIdx >= 0 ? s.slice(0, commaIdx) : "";
    const m = header.match(/data:([^;]+)/);
    return { b64: commaIdx >= 0 ? s.slice(commaIdx + 1) : "", mime: m ? m[1] : "image/jpeg" };
  }
  return { b64: s, mime: "image/jpeg" };
}

/**
 * Evaluate access and feature-tier gates for protected AI `POST` endpoints.
 * @param {string} path - Request pathname.
 * @param {Record<string, any>} body - Parsed JSON request body.
 * @param {Request} request - Incoming HTTP request.
 * @param {Record<string, any>} env - Cloudflare Pages environment bindings.
 * @returns {{access: Record<string, any>|null, deniedResponse: Response|null}} Evaluated access or a 403 Response.
 */
function evaluateProtectedPostAccess(path, body, request, env) {
  if (!PROTECTED_AI_POST_PATHS.has(path)) {
    return { access: null, deniedResponse: null };
  }
  const userEmail = String(
    request.headers.get("X-Tanuki-User-Email") ||
      request.headers.get("X-Atelier-User-Email") ||
      body.user_email ||
      ""
  );
  const devTier = request.headers.get("X-Tanuki-Dev-Tier") || request.headers.get("X-Atelier-Dev-Tier");
  const access = evaluateAccess(userEmail, env, devTier);
  if (!access.allowed) {
    return { access, deniedResponse: jsonResponse(403, access) };
  }
  if (path === "/api/trip-plan" && !access.features?.trip_planner) {
    return {
      access,
      deniedResponse: jsonResponse(403, {
        error: "Trip Planner is a Tier 2 (Paid) or Tier 3 (Admin) feature. Sign in with a Paid or Admin account to unlock it.",
        required_tier: 2,
        current_tier: access.tier ?? 0,
      }),
    };
  }
  if (path === "/api/suggest-pieces" && !access.features?.piece_suggester) {
    return {
      access,
      deniedResponse: jsonResponse(403, {
        error: "Piece Suggester is a Tier 2 (Paid) or Tier 3 (Admin) feature. Sign in with a Paid or Admin account to unlock it.",
        required_tier: 2,
        current_tier: access.tier ?? 0,
      }),
    };
  }
  if (
    (path === "/api/explore-generate" || path === "/api/explore-weekly" || path === "/api/explore-tryon") &&
    !access.features?.fashion_trends
  ) {
    return {
      access,
      deniedResponse: jsonResponse(403, {
        error: "Fashion Trends is available on Tier 1 (Free), Tier 2 (Paid), and Tier 3 (Admin) accounts. Sign in with an allowlisted Google account to unlock it.",
        required_tier: 1,
        current_tier: access.tier ?? 0,
      }),
    };
  }
  if (path === "/api/outfit-tryon" && access.is_guest) {
    return {
      access,
      deniedResponse: jsonResponse(403, {
        error: "Virtual Try-On is available on Tier 1+ signed-in accounts with Paid Gemini or OpenAI image credits (or Paid/Admin Owner Paid Image Key).",
        required_tier: 1,
        current_tier: access.tier ?? 0,
      }),
    };
  }
  return { access, deniedResponse: null };
}

/**
 * Handle `POST /api/ai/check-features`, supporting zero-cost Gemini model pings,
 * personal API keys, and split Free/Paid owner keys with secret redaction.
 * @param {object} params - Route inputs.
 * @param {Record<string, any>} params.body - Parsed request body.
 * @param {Record<string, any>} params.access - Evaluated user access profile.
 * @param {Request} params.request - Incoming HTTP request.
 * @param {Record<string, any>} params.env - Cloudflare Pages environment bindings.
 * @param {string[]} params.serverKeyList - Server secret list for redaction.
 * @returns {Promise<Response>} JSON HTTP `Response` with feature availability details.
 */
async function handleCheckFeaturesRoute({ body, access, request, env, serverKeyList }) {
  const provider = String(body.provider || "gemini").trim().toLowerCase();
  const isZeroCost = Boolean(body.zero_cost);
  const isKnownProvider = provider === "gemini" || provider === "openai" || provider === "claude";
  let personalKey = String(
    body.api_key ||
      (isKnownProvider ? body[`${provider}_api_key`] : "") ||
      (provider === "gemini" ? body.gemini_api_key : "") ||
      ""
  ).trim();
  let effectiveProvider = provider;
  if (!personalKey && provider === "auto") {
    for (const cand of ["gemini", "openai", "claude"]) {
      const candKey = String(body[`${cand}_api_key`] || "").trim();
      if (candKey) {
        personalKey = candKey;
        effectiveProvider = cand;
        break;
      }
    }
  }

  if (isZeroCost && (effectiveProvider === "gemini" || effectiveProvider === "auto")) {
    const zeroCostNote =
      "Verified via GET /v1beta/models (0 tokens, $0.00). Model listing confirms " +
      "key authentication and model visibility; billing status itself is only " +
      "checked by Google on a real image call.";
    if (personalKey) {
      const pingRes = await pingGeminiApiKeyZeroCost(personalKey);
      const result = redactSecrets(
        { ...pingRes, provider: "gemini", using_owner_key: false },
        [personalKey, ...serverKeyList]
      );
      return jsonResponse(result.valid ? 200 : 400, result);
    }

    const wantsOwnerKey = Boolean(body.use_owner_key) || Boolean(access?.features?.owner_ai_key);
    if (wantsOwnerKey) {
      const effKeys = await resolveEffectiveAiKeys({}, access, request, env, "check");
      if (effKeys.using_owner_key) {
        const freeKey = effKeys.gemini_free_api_key || "";
        const paidKey = effKeys.gemini_paid_api_key || "";
        const [freeRes, paidRes] = await Promise.all([
          pingGeminiApiKeyZeroCost(freeKey),
          pingGeminiApiKeyZeroCost(paidKey),
        ]);
        const valid = Boolean(freeRes.valid || paidRes.valid);
        let result = {
          valid,
          provider: "gemini",
          zero_cost: true,
          using_owner_key: true,
          split_keys: true,
          free_vision_key: { ...freeRes },
          paid_image_key: { ...paidRes },
          note: zeroCostNote,
        };
        if (!valid) {
          result.error = freeRes.error || paidRes.error || "No Gemini API key available.";
        }
        result = redactSecrets(result, serverKeyList);
        return jsonResponse(valid ? 200 : 400, result);
      }
    }

    const unconfigured = {
      configured: false,
      valid: false,
      zero_cost: true,
      model_count: 0,
      flash_model: null,
      image_model: null,
      error: "Key not configured.",
    };
    return jsonResponse(400, {
      valid: false,
      provider: "gemini",
      zero_cost: true,
      using_owner_key: false,
      split_keys: false,
      free_vision_key: { ...unconfigured },
      paid_image_key: { ...unconfigured },
      error: "No Gemini API key available. Enter a personal API key or sign in with a Paid/Admin account.",
    });
  }

  if (personalKey) {
    if (effectiveProvider === "auto") effectiveProvider = "gemini";
    const result = await checkAiFeatures(effectiveProvider, personalKey);
    result.using_owner_key = false;
    return jsonResponse(result.valid ? 200 : 400, result);
  }

  const wantsOwnerKey = Boolean(body.use_owner_key) || Boolean(access?.features?.owner_ai_key);
  if (wantsOwnerKey) {
    const effKeys = await resolveEffectiveAiKeys({}, access, request, env, "check");
    if (effKeys.using_owner_key) {
      const freeKey = effKeys.gemini_free_api_key || "";
      const paidKey = effKeys.gemini_paid_api_key || "";

      if ((provider === "gemini" || provider === "auto") && (freeKey || paidKey)) {
        let result;
        if (freeKey && paidKey) {
          const [freeRes, paidRes] = await Promise.all([
            checkAiFeatures("gemini", freeKey),
            checkAiFeatures("gemini", paidKey),
          ]);
          const tv = freeRes?.text_vision || {};
          const ig = paidRes?.image_gen || {};
          const valid = Boolean(tv.ok || ig.ok);
          result = {
            valid,
            provider: "gemini",
            error: valid ? null : (tv.error || ig.error || null),
            text_vision: tv,
            image_gen: ig,
            using_owner_key: true,
            split_keys: true,
          };
        } else if (freeKey) {
          result = await checkAiFeatures("gemini", freeKey);
          result.using_owner_key = true;
          result.split_keys = false;
        } else {
          const paidRes = await checkAiFeatures("gemini", paidKey);
          const ig = paidRes?.image_gen || {};
          const tvErr = "GEMINI_FREE_API_KEY not set — Paid key is reserved strictly for Studio Images.";
          const tv = {
            ok: false,
            model: null,
            features: [...TEXT_VISION_FEATURES],
            error: tvErr,
          };
          const valid = Boolean(ig.ok);
          result = {
            valid,
            provider: "gemini",
            error: valid ? null : tvErr,
            text_vision: tv,
            image_gen: ig,
            using_owner_key: true,
            split_keys: true,
          };
        }
        result = redactSecrets(result, serverKeyList);
        return jsonResponse(result.valid ? 200 : 400, result);
      }

      let resolvedKey = "";
      let resolvedProvider = provider;
      if (provider === "auto") {
        for (const cand of ["openai", "claude"]) {
          const candKey = effKeys[`${cand}_api_key`] || "";
          if (candKey) {
            resolvedKey = candKey;
            resolvedProvider = cand;
            break;
          }
        }
      } else if (provider === "openai" || provider === "claude") {
        resolvedKey = effKeys[`${provider}_api_key`] || "";
      }
      if (resolvedKey) {
        let result = await checkAiFeatures(resolvedProvider, resolvedKey);
        result.using_owner_key = true;
        result = redactSecrets(result, [resolvedKey, ...serverKeyList]);
        return jsonResponse(result.valid ? 200 : 400, result);
      }
    }
  }

  return jsonResponse(400, {
    valid: false,
    provider,
    using_owner_key: false,
    text_vision: { ok: false, model: null, error: "No API key available." },
    image_gen: {
      ok: false,
      model: null,
      paid_tier_required: false,
      unsupported_by_provider: provider === "claude",
      error: "No API key available.",
    },
    error: "No API key available. Enter a personal API key or sign in with a Paid/Admin account.",
  });
}

/**
 * Handle `POST /api/shop-fit-check`, supporting candidate overrides, SSRF-hardened product URLs,
 * uploaded garment photos, and About Me fit notes.
 * @param {object} params - Route inputs.
 * @param {Record<string, any>} params.body - Parsed request body.
 * @param {Record<string, any>} params.access - Evaluated user access profile.
 * @param {Request} params.request - Incoming HTTP request.
 * @param {Record<string, any>} params.env - Cloudflare Pages environment bindings.
 * @param {string[]} params.serverKeyList - Server secret list for redaction.
 * @returns {Promise<Response>} JSON HTTP `Response` with shop compatibility verdict and outfits.
 */
async function handleShopFitCheckRoute({ body, access, request, env, serverKeyList }) {
  const imageData = String(body.image_data || "").trim();
  const productUrl = String(body.product_url || "").trim();
  const rawOverride = body.candidate_override;
  const hasValidOverride =
    rawOverride &&
    typeof rawOverride === "object" &&
    !Array.isArray(rawOverride) &&
    Boolean(String(rawOverride.category || "").trim() || String(rawOverride.name || "").trim());
  if (!imageData && !hasValidOverride && !productUrl) {
    return jsonResponse(400, {
      error: "Garment photo (image_data), product_url, or candidate_override (with category or name) is required.",
    });
  }
  const rawWardrobe = body.wardrobe;
  let wardrobe = [];
  if (rawWardrobe !== undefined && rawWardrobe !== null) {
    if (!Array.isArray(rawWardrobe)) {
      return jsonResponse(400, { error: "Wardrobe must be a list of items." });
    }
    wardrobe = rawWardrobe;
  }
  const extractedHexes = Array.isArray(body.extracted_hexes) ? body.extracted_hexes.map(String) : null;
  const rawTemp = body.temp_f;
  const parsedTemp = rawTemp === undefined || rawTemp === null || rawTemp === "" ? 68 : Number(rawTemp);
  const tempF = Number.isFinite(parsedTemp) ? Math.round(parsedTemp) : 68;

  const rawAboutMe =
    body.about_me && typeof body.about_me === "object" && !Array.isArray(body.about_me)
      ? body.about_me
      : null;
  if (hasValidOverride) {
    const hasAboutMeText = Boolean(formatAboutMePromptBlock(rawAboutMe));
    const effKeys = hasAboutMeText
      ? await resolveEffectiveAiKeys(body, access, request, env, "vision")
      : {
          gemini_api_key: "",
          openai_api_key: "",
          claude_api_key: "",
          using_owner_key: false,
          used_owner_free_vision: false,
          quota_exceeded: false,
        };
    let result = await shopFitCheck({
      imageData,
      wardrobe,
      userCategory: String(body.user_category || ""),
      hint: String(body.hint || ""),
      filename: String(body.filename || ""),
      dominantHex: String(body.dominant_hex || "#3F3F46"),
      secondaryHex: String(body.secondary_hex || ""),
      extractedHexes,
      occasion: String(body.occasion || ""),
      tempF,
      condition: String(body.condition || "mild"),
      trend: String(body.trend || "balanced"),
      candidateOverride: rawOverride,
      geminiApiKey: effKeys.gemini_api_key,
      aiProvider: String(body.ai_provider || ""),
      openaiApiKey: effKeys.openai_api_key,
      claudeApiKey: effKeys.claude_api_key,
      aboutMe: rawAboutMe,
      env,
    });
    if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
    const quota = hasAboutMeText
      ? await applyVisionUsageTracking(result, effKeys, access, env, {
          sourceKey: "ai_source",
          chargeWhenNoWarning: false,
        })
      : await getUserUsage(access.email, access, env);
    return jsonResponse(200, { ...result, quota });
  }

  let productMeta = null;
  let urlWarning = null;
  let effectiveImageData = imageData;
  let effectiveHint = String(body.hint || "").trim();
  const rawDomHex = String(body.dominant_hex || "").trim();
  let effectiveDomHex = rawDomHex || "#3F3F46";

  if (productUrl) {
    const fetched = await fetchProductFromUrl(productUrl);
    if (fetched.invalid_url) {
      return jsonResponse(400, {
        error: fetched.error || "Please enter a valid public https:// product URL.",
      });
    }
    if (fetched.blocked_by_store) {
      return jsonResponse(200, {
        blocked_by_store: true,
        source_url: productUrl,
        error: fetched.error,
      });
    }

    const fetchedImg = String(fetched.image_data || "");
    if (!effectiveImageData && fetchedImg) {
      effectiveImageData = fetchedImg;
    }
    const metaHint = [
      String(fetched.brand || "").trim(),
      String(fetched.title || "").trim(),
      String(fetched.color || "").trim(),
      String(fetched.description || "").trim().slice(0, 180),
    ]
      .filter(Boolean)
      .join(" ")
      .trim();
    effectiveHint = [metaHint, effectiveHint].filter(Boolean).join(" ").trim();
    if (!rawDomHex) {
      const inferredHex = inferColorHexFromProductText(
        String(fetched.color || ""),
        String(fetched.title || "")
      );
      if (inferredHex) effectiveDomHex = inferredHex;
    }
    productMeta = {
      url: productUrl,
      title: String(fetched.title || ""),
      brand: String(fetched.brand || ""),
      price: String(fetched.price || ""),
      image_url: String(fetched.image_url || ""),
      image_data: fetchedImg,
    };
    urlWarning = fetched.url_warning || null;
  }

  const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "vision");
  let result = await shopFitCheck({
    imageData: effectiveImageData,
    wardrobe,
    userCategory: String(body.user_category || ""),
    hint: effectiveHint,
    filename: String(body.filename || ""),
    dominantHex: effectiveDomHex,
    secondaryHex: String(body.secondary_hex || ""),
    extractedHexes,
    occasion: String(body.occasion || ""),
    tempF,
    condition: String(body.condition || "mild"),
    trend: String(body.trend || "balanced"),
    candidateOverride: null,
    geminiApiKey: effKeys.gemini_api_key,
    aiProvider: String(body.ai_provider || ""),
    openaiApiKey: effKeys.openai_api_key,
    claudeApiKey: effKeys.claude_api_key,
    aboutMe: rawAboutMe,
    env,
  });
  if (productMeta?.brand && result?.candidate && !result.candidate.brand) {
    result.candidate.brand = String(productMeta.brand).slice(0, 50);
  }
  if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
  const quota = await applyVisionUsageTracking(result, effKeys, access, env, {
    sourceKey: "ai_source",
    chargeWhenNoWarning: false,
  });
  const payload = { ...result, quota };
  if (productMeta !== null) payload.product_meta = productMeta;
  if (urlWarning) payload.url_warning = urlWarning;
  return jsonResponse(200, payload);
}

/**
 * Handle all `POST /api/*` requests for Cloudflare Pages Functions.
 * @param {object} params - Request dispatch context.
 * @param {string} params.path - Request URL pathname (e.g. `"/api/analyze"`).
 * @param {Request} params.request - Incoming HTTP request.
 * @param {Record<string, any>} params.env - Cloudflare Pages environment bindings.
 * @returns {Promise<Response>} JSON HTTP `Response` for the matched route or 404.
 */
export async function handlePostRequest({ path, request, env }) {
  const serverKeyList = getServerKeyList(env);

  let body = {};
  try {
    const text = await request.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return jsonResponse(400, { error: "Invalid JSON body." });
  }

  if (path === "/api/access/unlock") {
    const ok = verifySitePassword(String(body.password || ""), env);
    if (!ok) {
      return jsonResponse(403, { unlocked: false, error: "Incorrect password. Please try again." });
    }
    return jsonResponse(200, { unlocked: true });
  }

  if (path === "/api/access/verify") {
    const access = evaluateAccess(String(body.email || ""), env);
    return jsonResponse(access.allowed ? 200 : 403, access);
  }

  if (path === "/api/admin/usage/reset") {
    const userEmail = String(
      request.headers.get("X-Tanuki-User-Email") ||
        request.headers.get("X-Atelier-User-Email") ||
        body.user_email ||
        ""
    );
    const devTier = request.headers.get("X-Tanuki-Dev-Tier") || request.headers.get("X-Atelier-Dev-Tier");
    const access = evaluateAccess(userEmail, env, devTier);
    if (!access.allowed || !access.is_admin) {
      return jsonResponse(403, { error: "Admin access required." });
    }
    const targetEmail = String(body.email || access.email || "");
    const resetRes = await resetUserUsage(targetEmail, env, {
      resetSpend: Boolean(body.reset_spend),
    });
    return jsonResponse(200, { ...resetRes, usage: await listAllWeeklyUsage(env) });
  }

  const { access, deniedResponse } = evaluateProtectedPostAccess(path, body, request, env);
  if (deniedResponse) return deniedResponse;

  if (path === "/api/ai/verify-key") {
    const provider = String(body.provider || "gemini").trim().toLowerCase();
    const apiKey = String(body.api_key || body[`${provider}_api_key`] || body.gemini_api_key || "");
    const result = await verifyAiApiKey(provider, apiKey);
    return jsonResponse(result.valid ? 200 : 400, result);
  }

  if (path === "/api/ai/check-features") {
    return await handleCheckFeaturesRoute({ body, access, request, env, serverKeyList });
  }

  if (path === "/api/studio-photo") {
    const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "image");
    if (effKeys.quota_exceeded) {
      return jsonResponse(200, {
        imageUrl: null,
        provider: null,
        quota_exceeded: true,
        spend_cap_exceeded: Boolean(effKeys.spend_cap_exceeded),
        warning: effKeys.quota_warning,
        quota: effKeys.quota,
      });
    }
    let result = await generateStudioGarmentPhoto({
      imageData: String(body.image_data || ""),
      side: String(body.side || "front"),
      itemName: String(body.item_name || ""),
      category: String(body.category || ""),
      subcategory: String(body.subcategory || ""),
      primaryColor: String(body.primary_color || ""),
      extraContext: String(body.extra_context || ""),
      aiProvider: String(body.ai_provider || ""),
      imageProvider: String(body.image_provider || ""),
      geminiApiKey: effKeys.gemini_api_key,
      openaiApiKey: effKeys.openai_api_key,
      claudeApiKey: effKeys.claude_api_key,
    });
    if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
    let studioQuota;
    if (effKeys.used_owner_paid_image && Boolean(result.imageUrl)) {
      const providerUsed = String(result.provider || result.imageProvider || "gemini").trim().toLowerCase();
      const spendCentsDelta = estimatePaidImageCostCents(providerUsed);
      studioQuota = await recordUserUsage(
        access.email,
        access,
        { imagesDelta: 1, spendCentsDelta },
        env
      );
    } else {
      studioQuota = await getUserUsage(access.email, access, env);
    }
    result.quota = studioQuota;
    return jsonResponse(200, result);
  }

  if (path === "/api/analyze") {
    const frontImg = parseAnalyzeImageInput(body.image_data);
    const backImg = parseAnalyzeImageInput(body.back_image_data);
    const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "vision");
    let result = await analyzeGarment({
      imageB64: frontImg.b64 || null,
      mimeType: frontImg.mime,
      backImageB64: backImg.b64 || null,
      backMimeType: backImg.mime,
      userCategory: String(body.user_category || ""),
      imageStats: body.image_stats && typeof body.image_stats === "object" ? body.image_stats : null,
      filename: String(body.filename || ""),
      hint: String(body.hint || ""),
      dominantHex: String(body.dominant_hex || "#3F3F46"),
      secondaryHex: String(body.secondary_hex || ""),
      extractedHexes: Array.isArray(body.extracted_hexes) ? body.extracted_hexes.map(String) : null,
      existingSubcategories:
        body.existing_subcategories && typeof body.existing_subcategories === "object"
          ? body.existing_subcategories
          : null,
      geminiApiKey: effKeys.gemini_api_key,
      aiProvider: String(body.ai_provider || ""),
      openaiApiKey: effKeys.openai_api_key,
      claudeApiKey: effKeys.claude_api_key,
      env,
    });
    if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
    const quota = await applyVisionUsageTracking(result, effKeys, access, env, {
      sourceKey: "ai_source",
      chargeWhenNoWarning: true,
    });
    return jsonResponse(200, { analysis: result, quota });
  }

  if (path === "/api/match-outfit-photo") {
    const imageData = String(body.image_data || "").trim();
    if (!imageData) {
      return jsonResponse(400, { error: "Outfit photo (image_data) is required." });
    }
    const wardrobe = body.wardrobe || [];
    if (!Array.isArray(wardrobe)) {
      return jsonResponse(400, { error: "Wardrobe must be a list of items." });
    }
    const colorBands =
      body.color_bands && typeof body.color_bands === "object" && !Array.isArray(body.color_bands)
        ? body.color_bands
        : null;
    const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "vision");
    let result = await matchOutfitPhoto({
      imageData,
      wardrobe,
      colorBands,
      geminiApiKey: effKeys.gemini_api_key,
      aiProvider: String(body.ai_provider || ""),
      openaiApiKey: effKeys.openai_api_key,
      claudeApiKey: effKeys.claude_api_key,
    });
    if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
    const quota = await applyVisionUsageTracking(result, effKeys, access, env, {
      sourceKey: "source",
      chargeWhenNoWarning: false,
    });
    return jsonResponse(200, { ...result, quota });
  }

  if (path === "/api/shop-fit-check") {
    return await handleShopFitCheckRoute({ body, access, request, env, serverKeyList });
  }

  if (path === "/api/recommend-shortlist") {
    const wardrobe = body.wardrobe || [];
    if (!Array.isArray(wardrobe)) {
      return jsonResponse(400, { error: "Wardrobe must be a list of items." });
    }
    const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "vision");
    if (effKeys.quota_exceeded) {
      return jsonResponse(200, {
        shortlist_item_ids: [],
        shortlist_note: "",
        ai_source: null,
        ai_catalog_count: 0,
        ai_catalog_mode: "",
        quota_exceeded: true,
        ai_warning: effKeys.quota_warning,
        quota: await getUserUsage(access.email, access, env),
      });
    }
    const rawTemp = Number(body.temp_f ?? 68);
    const safeTempF = Number.isFinite(rawTemp) && body.temp_f !== "" && body.temp_f !== null ? Math.round(rawTemp) : 68;
    const rawLimit = Number(body.limit ?? 3);
    const safeLimit =
      Number.isFinite(rawLimit) && body.limit !== "" && body.limit !== null
        ? Math.max(1, Math.min(10, Math.round(rawLimit)))
        : 3;
    const rawMax = Number(body.max_items ?? 36);
    const safeMaxItems =
      Number.isFinite(rawMax) && body.max_items !== "" && body.max_items !== null
        ? Math.max(6, Math.min(36, Math.round(rawMax)))
        : 36;
    const excludeSignatures = Array.isArray(body.exclude_signatures)
      ? body.exclude_signatures.map((s) => String(s || ""))
      : [];
    const excludeItemIdsOverride = Array.isArray(body.exclude_item_ids)
      ? body.exclude_item_ids.map((s) => String(s || ""))
      : [];
    const rawTf = body.target_formality;
    const parsedTf =
      rawTf !== null && rawTf !== undefined && rawTf !== "" && typeof rawTf !== "boolean"
        ? Number(rawTf)
        : NaN;
    const targetFormality =
      Number.isFinite(parsedTf) && parsedTf >= 1 ? Math.max(1, Math.min(5, parsedTf)) : null;
    const refinementFeedback = String(body.refinement_feedback || "").trim().slice(0, 280);
    const rawWind = body.wind_mph;
    const parsedWind =
      rawWind !== null && rawWind !== undefined && rawWind !== "" && typeof rawWind !== "boolean"
        ? Number(rawWind)
        : NaN;
    const windMph = Number.isFinite(parsedWind) && parsedWind >= 0 ? Math.max(0, Math.min(100, Math.round(parsedWind))) : null;
    const referenceOutfit =
      body.reference_outfit && typeof body.reference_outfit === "object" && !Array.isArray(body.reference_outfit)
        ? body.reference_outfit
        : null;
    let result = await shortlistOutfitItems({
      wardrobe,
      occasion: String(body.occasion || ""),
      tempF: safeTempF,
      condition: String(body.condition || "mild"),
      trend: String(body.trend || "balanced"),
      anchorItemId: body.anchor_item_id || null,
      limit: safeLimit,
      geminiApiKey: effKeys.gemini_api_key,
      aiProvider: String(body.ai_provider || ""),
      openaiApiKey: effKeys.openai_api_key,
      claudeApiKey: effKeys.claude_api_key,
      timeOfDay: String(body.time_of_day || "all_day"),
      aboutMe:
        body.about_me && typeof body.about_me === "object" && !Array.isArray(body.about_me)
          ? body.about_me
          : null,
      excludeSignatures,
      excludeItemIdsOverride,
      targetFormality,
      refinementFeedback,
      maxItems: safeMaxItems,
      windMph,
      referenceOutfit,
    });
    if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
    const warn = String(result.ai_warning || "");
    if (effKeys.used_owner_free_vision && warn && FREE_TIER_EXHAUSTED_RE.test(warn)) {
      result.free_tier_exhausted = true;
      result.ai_warning = FREE_TIER_EXHAUSTED_MSG;
      result.quota = await recordUserUsage(access.email, access, { freeTierHitsDelta: 1 }, env);
    } else {
      // Turn 2 (/api/recommend) charges the single weekly scan counter to avoid double charging.
      result.quota = await getUserUsage(access.email, access, env);
    }
    return jsonResponse(200, result);
  }

  if (path === "/api/recommend") {
    const wardrobe = body.wardrobe || [];
    if (!Array.isArray(wardrobe)) {
      return jsonResponse(400, { error: "Wardrobe must be a list of items." });
    }
    const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "vision");
    const rawTemp = Number(body.temp_f ?? 68);
    const safeTempF = Number.isFinite(rawTemp) && body.temp_f !== "" && body.temp_f !== null ? Math.round(rawTemp) : 68;
    const rawLimit = Number(body.limit ?? 3);
    const safeLimit =
      Number.isFinite(rawLimit) && body.limit !== "" && body.limit !== null
        ? Math.max(1, Math.min(10, Math.round(rawLimit)))
        : 3;
    const excludeSignatures = Array.isArray(body.exclude_signatures)
      ? body.exclude_signatures.map((s) => String(s || ""))
      : [];
    const rawTf = body.target_formality;
    const parsedTf =
      rawTf !== null && rawTf !== undefined && rawTf !== "" && typeof rawTf !== "boolean"
        ? Number(rawTf)
        : NaN;
    const targetFormality =
      Number.isFinite(parsedTf) && parsedTf >= 1 ? Math.max(1, Math.min(5, parsedTf)) : null;
    const refinementFeedback = String(body.refinement_feedback || "").trim().slice(0, 280);
    const shortlistItemIds = Array.isArray(body.shortlist_item_ids)
      ? body.shortlist_item_ids.map((s) => String(s || ""))
      : null;
    const visualSheets = Array.isArray(body.visual_sheets) ? body.visual_sheets : null;
    const visualItemMap =
      body.visual_item_map && (Array.isArray(body.visual_item_map) || typeof body.visual_item_map === "object")
        ? body.visual_item_map
        : null;
    const rawRound = Number(body.visual_round ?? 1);
    const safeVisualRound =
      Number.isFinite(rawRound) && body.visual_round !== "" && body.visual_round !== null
        ? Math.max(1, Math.min(2, Math.round(rawRound)))
        : 1;
    const allowMoreItems = body.allow_more_items !== undefined ? Boolean(body.allow_more_items) : true;
    const rawWind = body.wind_mph;
    const parsedWind =
      rawWind !== null && rawWind !== undefined && rawWind !== "" && typeof rawWind !== "boolean"
        ? Number(rawWind)
        : NaN;
    const windMph = Number.isFinite(parsedWind) && parsedWind >= 0 ? Math.max(0, Math.min(100, Math.round(parsedWind))) : null;
    const referenceOutfit =
      body.reference_outfit && typeof body.reference_outfit === "object" && !Array.isArray(body.reference_outfit)
        ? body.reference_outfit
        : null;
    let result = await recommendOutfits({
      wardrobe,
      occasion: String(body.occasion || ""),
      tempF: safeTempF,
      condition: String(body.condition || "mild"),
      trend: String(body.trend || "balanced"),
      anchorItemId: body.anchor_item_id || null,
      limit: safeLimit,
      geminiApiKey: effKeys.gemini_api_key,
      aiProvider: String(body.ai_provider || ""),
      openaiApiKey: effKeys.openai_api_key,
      claudeApiKey: effKeys.claude_api_key,
      timeOfDay: String(body.time_of_day || "all_day"),
      aboutMe:
        body.about_me && typeof body.about_me === "object" && !Array.isArray(body.about_me)
          ? body.about_me
          : null,
      userPhotoData: String(body.user_photo_data || ""),
      excludeSignatures,
      targetFormality,
      refinementFeedback,
      shortlistItemIds,
      visualSheets,
      visualItemMap,
      visualRound: safeVisualRound,
      allowMoreItems,
      windMph,
      referenceOutfit,
      env,
    });
    if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
    if (result.need_more_items) {
      // Follow-up request for fresh replacement photos does not charge a second scan.
      result.quota = await getUserUsage(access.email, access, env);
    } else {
      result.quota = await applyVisionUsageTracking(result, effKeys, access, env, {
        sourceKey: "ai_source",
        chargeWhenNoWarning: wardrobe.length > 0,
      });
    }
    return jsonResponse(200, result);
  }

  if (path === "/api/trip-plan") {
    const wardrobe = body.wardrobe || [];
    if (!Array.isArray(wardrobe)) {
      return jsonResponse(400, { error: "Wardrobe must be a list of items." });
    }
    const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "vision");
    let result = await planTripPacking({
      wardrobe,
      destination: String(body.destination || ""),
      days: Number(body.days ?? 4),
      occasions: Array.isArray(body.occasions) ? body.occasions : [String(body.occasions || "")],
      tempF: Number(body.temp_f ?? 68),
      condition: String(body.condition || "mild"),
      strategy: String(body.strategy || "minimalist"),
      trend: String(body.trend || "balanced"),
      geminiApiKey: effKeys.gemini_api_key,
      aiProvider: String(body.ai_provider || ""),
      openaiApiKey: effKeys.openai_api_key,
      claudeApiKey: effKeys.claude_api_key,
      aboutMe:
        body.about_me && typeof body.about_me === "object" && !Array.isArray(body.about_me)
          ? body.about_me
          : null,
    });
    if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
    result.quota = await applyVisionUsageTracking(result, effKeys, access, env, {
      sourceKey: "source",
      chargeWhenNoWarning: wardrobe.length > 0,
    });
    return jsonResponse(200, result);
  }

  if (path === "/api/suggest-pieces") {
    const wardrobe = body.wardrobe || [];
    if (!Array.isArray(wardrobe)) {
      return jsonResponse(400, { error: "Wardrobe must be a list of items." });
    }
    const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "vision");
    let result = await suggestWardrobeAdditions({
      wardrobe,
      goal: String(body.goal || "expand_style"),
      trend: String(body.trend || "balanced"),
      category: String(body.category || "all"),
      dealPref: String(body.deal_pref || "any"),
      maxBudget: String(body.max_budget || ""),
      styleNote: String(body.style_note || ""),
      geminiApiKey: effKeys.gemini_api_key,
      aiProvider: String(body.ai_provider || ""),
      openaiApiKey: effKeys.openai_api_key,
      claudeApiKey: effKeys.claude_api_key,
      aboutMe:
        body.about_me && typeof body.about_me === "object" && !Array.isArray(body.about_me)
          ? body.about_me
          : null,
    });
    if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
    result.quota = await applyVisionUsageTracking(result, effKeys, access, env, {
      sourceKey: "source",
      chargeWhenNoWarning: false,
    });
    return jsonResponse(200, result);
  }

  if (path === "/api/explore-generate") {
    const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "explore");
    if (effKeys.quota_exceeded) {
      return jsonResponse(429, {
        error: effKeys.quota_warning,
        quota_exceeded: true,
        quota: effKeys.quota,
      });
    }
    try {
      let look = await generateExploreLook({
        gender: String(body.gender || "female"),
        category: String(body.category || "all"),
        stylePrompt: String(body.style_prompt || ""),
        modelPhotoData: String(body.model_photo_data || ""),
        geminiApiKey: effKeys.gemini_api_key,
        geminiImageApiKey: effKeys.gemini_image_api_key,
        aiProvider: String(body.ai_provider || ""),
        imageProvider: String(body.image_provider || ""),
        openaiApiKey: effKeys.openai_api_key,
        claudeApiKey: effKeys.claude_api_key,
        aboutMe:
          body.about_me && typeof body.about_me === "object" && !Array.isArray(body.about_me)
            ? body.about_me
            : null,
      });
      if (effKeys.using_owner_key) look = redactSecrets(look, serverKeyList);
      if (effKeys.image_quota_exceeded) {
        look.image_quota_exceeded = true;
        look.image_spend_cap_exceeded = Boolean(effKeys.image_spend_cap_exceeded);
        look.image_warning = effKeys.image_quota_warning;
      }
      const scansDelta = effKeys.used_owner_free_vision ? 1 : 0;
      const imagesDelta =
        effKeys.used_owner_paid_image && Boolean(look.imageGeneratedByUserKey) ? 1 : 0;
      let spendCentsDelta = 0;
      if (imagesDelta) {
        const providerUsed = String(look.provider || look.imageProvider || "gemini").trim().toLowerCase();
        spendCentsDelta = estimatePaidImageCostCents(providerUsed);
      }
      const quota =
        scansDelta || imagesDelta || spendCentsDelta
          ? await recordUserUsage(
              access.email,
              access,
              { scansDelta, imagesDelta, spendCentsDelta },
              env
            )
          : await getUserUsage(access.email, access, env);
      return jsonResponse(200, { look, quota });
    } catch (err) {
      const msg = redactSecrets(err.message || "Explore generation failed.", serverKeyList);
      if (effKeys.used_owner_free_vision && FREE_TIER_EXHAUSTED_RE.test(msg)) {
        const quota = await recordUserUsage(access.email, access, { freeTierHitsDelta: 1 }, env);
        return jsonResponse(429, {
          error: FREE_TIER_EXHAUSTED_MSG,
          free_tier_exhausted: true,
          quota,
        });
      }
      return jsonResponse(400, { error: msg });
    }
  }

  if (path === "/api/explore-weekly") {
    try {
      const modelPhoto = String(body.model_photo_data || "");
      const looks = await generateWeeklyExploreLooks({
        gender: String(body.gender || "female"),
        modelPhotoData: modelPhoto,
        geminiApiKey: String(body.gemini_api_key || ""),
        env,
      });
      if (!modelPhoto.trim() && env.WEEKLY_TRENDS_KV) {
        await env.WEEKLY_TRENDS_KV.put(
          "current",
          JSON.stringify({ week_key: String(body.week_key || ""), updated_at: new Date().toISOString(), looks })
        );
      }
      return jsonResponse(200, { looks, shared_on_site: !modelPhoto.trim() });
    } catch (err) {
      return jsonResponse(400, { error: err.message || "Weekly trends generation failed." });
    }
  }

  if (path === "/api/validate-person-photo") {
    const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "vision");
    let result = await validatePersonPhoto({
      imageData: String(body.image_data || ""),
      geminiApiKey: effKeys.gemini_api_key,
      aiProvider: String(body.ai_provider || ""),
      openaiApiKey: effKeys.openai_api_key,
      claudeApiKey: effKeys.claude_api_key,
      stats: body.stats || null,
    });
    if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
    result.quota = await applyVisionUsageTracking(result, effKeys, access, env, {
      sourceKey: "source",
      chargeWhenNoWarning: false,
    });
    if (!result.valid) result.error = result.reason;
    return jsonResponse(result.valid ? 200 : 400, result);
  }

  if (path === "/api/explore-tryon") {
    const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "image");
    if (effKeys.quota_exceeded) {
      const usage = effKeys.quota || (await getUserUsage(access.email, access, env));
      const spendCap = Boolean(effKeys.spend_cap_exceeded);
      return jsonResponse(429, {
        error: spendCap ? effKeys.quota_warning : tryonQuotaWarning(usage),
        quota_exceeded: true,
        spend_cap_exceeded: spendCap,
        quota: usage,
      });
    }
    try {
      let result = await generateTrendTryOn({
        title: String(body.title || ""),
        pieces: Array.isArray(body.pieces) ? body.pieces : [],
        modelPhotoData: String(body.model_photo_data || ""),
        geminiApiKey: effKeys.gemini_api_key,
        aiProvider: String(body.ai_provider || ""),
        imageProvider: String(body.image_provider || ""),
        openaiApiKey: effKeys.openai_api_key,
        claudeApiKey: effKeys.claude_api_key,
      });
      if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
      let tryonQuota;
      if (effKeys.used_owner_paid_image && Boolean(result.imageUrl)) {
        const providerUsed = String(result.provider || result.imageProvider || "gemini").trim().toLowerCase();
        const spendCentsDelta = estimatePaidImageCostCents(providerUsed);
        tryonQuota = await recordUserUsage(
          access.email,
          access,
          { imagesDelta: 1, spendCentsDelta },
          env
        );
      } else {
        tryonQuota = await getUserUsage(access.email, access, env);
      }
      result.quota = tryonQuota;
      return jsonResponse(200, result);
    } catch (err) {
      return jsonResponse(400, { error: redactSecrets(err.message || "Try-on generation failed.", serverKeyList) });
    }
  }

  if (path === "/api/outfit-tryon") {
    const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "image");
    if (effKeys.quota_exceeded) {
      const usage = effKeys.quota || (await getUserUsage(access.email, access, env));
      const spendCap = Boolean(effKeys.spend_cap_exceeded);
      return jsonResponse(429, {
        error: spendCap ? effKeys.quota_warning : tryonQuotaWarning(usage),
        quota_exceeded: true,
        spend_cap_exceeded: spendCap,
        quota: usage,
      });
    }
    try {
      let result = await generateOutfitTryOn({
        title: String(body.title || ""),
        pieces: Array.isArray(body.pieces) ? body.pieces : [],
        modelPhotoData: String(body.model_photo_data || ""),
        aboutMe:
          body.about_me && typeof body.about_me === "object" && !Array.isArray(body.about_me)
            ? body.about_me
            : null,
        geminiApiKey: effKeys.gemini_api_key,
        aiProvider: String(body.ai_provider || ""),
        imageProvider: String(body.image_provider || ""),
        openaiApiKey: effKeys.openai_api_key,
        claudeApiKey: effKeys.claude_api_key,
      });
      if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
      let tryonQuota;
      if (effKeys.used_owner_paid_image && Boolean(result.imageUrl)) {
        const providerUsed = String(result.provider || result.imageProvider || "gemini").trim().toLowerCase();
        const spendCentsDelta = estimatePaidImageCostCents(providerUsed);
        tryonQuota = await recordUserUsage(
          access.email,
          access,
          { imagesDelta: 1, spendCentsDelta },
          env
        );
      } else {
        tryonQuota = await getUserUsage(access.email, access, env);
      }
      result.quota = tryonQuota;
      return jsonResponse(200, result);
    } catch (err) {
      return jsonResponse(400, { error: redactSecrets(err.message || "Try-on generation failed.", serverKeyList) });
    }
  }

  return jsonResponse(404, { error: "Endpoint not found." });
}
