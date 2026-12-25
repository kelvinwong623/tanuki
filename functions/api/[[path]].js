/** Cloudflare Pages Functions catch-all API router for /api/* (Zero-Server-Storage). */

import { evaluateAccess, verifySitePassword } from "../_lib/access.js";
import {
  analyzeGarment,
  checkAiFeatures,
  DEFAULT_SUBCATEGORIES,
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
  suggestWardrobeAdditions,
  TREND_PROFILES,
  validatePersonPhoto,
  verifyAiApiKey,
} from "../_lib/ai_stylist.js";
import { FASHION_COLORS } from "../_lib/color_utils.js";
import {
  estimatePaidImageCostCents,
  getQuotaLimits,
  getUserUsage,
  listAllWeeklyUsage,
  recordUserUsage,
  resetUserUsage,
} from "../_lib/quota.js";
import { buildStarterBundle } from "../_lib/starter_wardrobe.js";
import { fetchWeatherForCity, fetchWeatherForCoords, searchCities } from "../_lib/weather.js";

const FREE_TIER_EXHAUSTED_RE = /quota|rate limit|429|resource_exhausted/i;
const FREE_TIER_EXHAUSTED_MSG =
  "Shared Free Tier Vision AI quota is temporarily exhausted (no paid credits were used). Using Local Smart Scan until Google's Free Tier resets — or add your own API key in Settings.";
const TEXT_VISION_FEATURES = [
  "Photo Scan",
  "Stylist",
  "Trip Planner",
  "Piece Suggester",
  "Look Concepts",
];

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function getServerAiKeys(env = {}) {
  const src = env || {};
  return {
    gemini_free: String(src.GEMINI_FREE_API_KEY || "").trim(),
    gemini_paid: String(src.GEMINI_PAID_API_KEY || src.GEMINI_API_KEY || "").trim(),
    openai: String(src.OPENAI_API_KEY || "").trim(),
    claude: String(src.CLAUDE_API_KEY || "").trim(),
  };
}

function scanQuotaWarning(usage) {
  return `Weekly Paid Tier AI scan limit reached (${usage.scans_used}/${usage.scan_limit} this week). Resets Monday 00:00 UTC — fell back to Local Smart Scan, or add your own API key in Settings.`;
}

function studioQuotaWarning(usage) {
  return `Weekly Paid Tier Studio Photo limit reached (${usage.images_used}/${usage.image_limit} this week). Resets Monday 00:00 UTC — use $0 Free Cutout or add your own API key in Settings.`;
}

function tryonQuotaWarning(usage) {
  return `Weekly Paid Tier Virtual Try-On limit reached (${usage.images_used}/${usage.image_limit} this week). Resets Monday 00:00 UTC — or add your own API key in Settings.`;
}

function spendCapWarning(usage) {
  const limitUsd = String(usage?.paid_spend_limit_usd || "10.00");
  const spentUsd = String(usage?.paid_spend_usd || "0.00");
  return `Paid Tier $${limitUsd} studio image budget reached ($${spentUsd} / $${limitUsd} lifetime owner key spend). Browsing, local cutouts, and $0 vision scans continue — or add your own API key in Settings.`;
}

function extractBearerToken(headers) {
  const authHeader = String(headers?.get?.("Authorization") || "").trim();
  if (!authHeader) return { hasBearer: false, token: "" };
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    return { hasBearer: true, token: authHeader.slice(7).trim() };
  }
  return { hasBearer: false, token: "" };
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function verifyGoogleBearerEmail(token, expectedEmail) {
  const expected = String(expectedEmail || "").trim().toLowerCase();
  if (!token || !expected) return false;

  const aboutData = await fetchJsonWithTimeout(
    "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)",
    { headers: { Authorization: `Bearer ${token}` } },
    5000
  );
  const driveEmail = String(aboutData?.user?.emailAddress || "").trim().toLowerCase();
  if (driveEmail) {
    return driveEmail === expected;
  }

  const infoData = await fetchJsonWithTimeout(
    `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`,
    {},
    5000
  );
  const infoEmail = String(infoData?.email || "").trim().toLowerCase();
  if (infoEmail) {
    return infoEmail === expected;
  }

  return false;
}

function redactSecrets(value, secrets) {
  const active = (secrets || []).filter((s) => s && s.length >= 6);
  if (!active.length) return value;
  if (typeof value === "string") {
    let out = value;
    for (const s of active) {
      if (out.includes(s)) out = out.split(s).join("[REDACTED]");
    }
    return out;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, active));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactSecrets(v, active);
    }
    return out;
  }
  return value;
}

async function resolveEffectiveAiKeys(body, access, request, env = {}, purpose = "vision") {
  const userGemini = String(body?.gemini_api_key || "").trim();
  const userOpenai = String(body?.openai_api_key || "").trim();
  const userClaude = String(body?.claude_api_key || "").trim();

  const hasAnyPersonal = Boolean(userGemini || userOpenai || userClaude);
  const hasPersonalImage = Boolean(userGemini || userOpenai);

  const serverKeys = getServerAiKeys(env);
  const features = access?.features || {};
  let ownerKeyAllowed = Boolean(features.owner_ai_key);
  const unlimitedAi = Boolean(features.unlimited_ai);
  const email = String(access?.email || "");

  let needsFallback = false;
  if (purpose === "vision") {
    needsFallback = !hasAnyPersonal && Boolean(serverKeys.gemini_free);
  } else if (purpose === "image") {
    needsFallback = !hasPersonalImage && Boolean(serverKeys.gemini_paid || serverKeys.openai);
  } else if (purpose === "explore") {
    needsFallback =
      (!hasAnyPersonal && Boolean(serverKeys.gemini_free)) ||
      (!hasPersonalImage && Boolean(serverKeys.gemini_paid || serverKeys.openai));
  } else if (purpose === "check") {
    needsFallback = Boolean(
      serverKeys.gemini_free || serverKeys.gemini_paid || serverKeys.openai || serverKeys.claude
    );
  }

  if (ownerKeyAllowed && needsFallback) {
    const { hasBearer, token } = extractBearerToken(request?.headers);
    if (hasBearer) {
      ownerKeyAllowed = await verifyGoogleBearerEmail(token, email);
    } else if (String(env?.REQUIRE_OAUTH_FOR_OWNER_KEY || "").trim().toLowerCase() === "true") {
      ownerKeyAllowed = false;
    }
  }

  if (purpose === "check") {
    if (ownerKeyAllowed && needsFallback) {
      return {
        gemini_free_api_key: serverKeys.gemini_free,
        gemini_paid_api_key: serverKeys.gemini_paid,
        openai_api_key: serverKeys.openai,
        claude_api_key: serverKeys.claude,
        using_owner_key: true,
      };
    }
    return {
      gemini_free_api_key: "",
      gemini_paid_api_key: "",
      openai_api_key: "",
      claude_api_key: "",
      using_owner_key: false,
    };
  }

  let geminiKey = userGemini;
  let geminiImageKey = undefined;
  let openaiKey = userOpenai;
  let claudeKey = userClaude;
  let usingOwnerKey = false;
  let usedOwnerFreeVision = false;
  let usedOwnerPaidImage = false;
  let quotaExceeded = false;
  let spendCapExceeded = false;
  let quotaWarning = null;
  let imageQuotaExceeded = false;
  let imageSpendCapExceeded = false;
  let imageQuotaWarning = null;
  let usage = null;

  if (ownerKeyAllowed && needsFallback) {
    usage = await getUserUsage(email, access, env);
  }

  if (purpose === "vision") {
    if (!hasAnyPersonal && ownerKeyAllowed && serverKeys.gemini_free) {
      if (!unlimitedAi && usage.scans_used >= usage.scan_limit) {
        quotaExceeded = true;
        quotaWarning = scanQuotaWarning(usage);
      } else {
        geminiKey = serverKeys.gemini_free;
        usingOwnerKey = true;
        usedOwnerFreeVision = true;
      }
    }
  } else if (purpose === "image") {
    if (!hasPersonalImage && ownerKeyAllowed && (serverKeys.gemini_paid || serverKeys.openai)) {
      if (!unlimitedAi && usage.paid_spend_cap_reached) {
        quotaExceeded = true;
        spendCapExceeded = true;
        quotaWarning = spendCapWarning(usage);
      } else if (!unlimitedAi && usage.images_used >= usage.image_limit) {
        quotaExceeded = true;
        quotaWarning = studioQuotaWarning(usage);
      } else {
        if (serverKeys.gemini_paid) geminiKey = serverKeys.gemini_paid;
        if (serverKeys.openai) openaiKey = serverKeys.openai;
        usingOwnerKey = true;
        usedOwnerPaidImage = true;
      }
    }
  } else if (purpose === "explore") {
    geminiImageKey = hasPersonalImage ? userGemini : "";
    if (!hasAnyPersonal && ownerKeyAllowed && serverKeys.gemini_free) {
      if (!unlimitedAi && usage.scans_used >= usage.scan_limit) {
        quotaExceeded = true;
        quotaWarning = scanQuotaWarning(usage);
      } else {
        geminiKey = serverKeys.gemini_free;
        usingOwnerKey = true;
        usedOwnerFreeVision = true;
      }
    }
    if (!hasPersonalImage && ownerKeyAllowed && (serverKeys.gemini_paid || serverKeys.openai)) {
      if (!unlimitedAi && usage.paid_spend_cap_reached) {
        imageQuotaExceeded = true;
        imageSpendCapExceeded = true;
        imageQuotaWarning = spendCapWarning(usage);
        geminiImageKey = "";
      } else if (!unlimitedAi && usage.images_used >= usage.image_limit) {
        imageQuotaExceeded = true;
        imageQuotaWarning = studioQuotaWarning(usage);
        geminiImageKey = "";
      } else {
        geminiImageKey = serverKeys.gemini_paid;
        if (serverKeys.openai) openaiKey = serverKeys.openai;
        usingOwnerKey = true;
        usedOwnerPaidImage = true;
      }
    }
  }

  return {
    gemini_api_key: geminiKey,
    gemini_image_api_key: geminiImageKey,
    openai_api_key: openaiKey,
    claude_api_key: claudeKey,
    using_owner_key: usingOwnerKey,
    used_owner_free_vision: usedOwnerFreeVision,
    used_owner_paid_image: usedOwnerPaidImage,
    quota_exceeded: quotaExceeded,
    spend_cap_exceeded: spendCapExceeded,
    quota_warning: quotaWarning,
    image_quota_exceeded: imageQuotaExceeded,
    image_spend_cap_exceeded: imageSpendCapExceeded,
    image_quota_warning: imageQuotaWarning,
    quota: usage,
  };
}

async function applyVisionUsageTracking(
  result,
  effKeys,
  access,
  env,
  { sourceKey = "ai_source", chargeWhenNoWarning = true } = {}
) {
  const email = String(access?.email || "");
  if (effKeys.quota_exceeded) {
    result.quota_exceeded = true;
    result.ai_warning = effKeys.quota_warning;
    return await getUserUsage(email, access, env);
  }
  if (effKeys.used_owner_free_vision) {
    const warn = String(result.ai_warning || "");
    if (warn && FREE_TIER_EXHAUSTED_RE.test(warn)) {
      result.free_tier_exhausted = true;
      result.ai_warning = FREE_TIER_EXHAUSTED_MSG;
      return await recordUserUsage(email, access, { freeTierHitsDelta: 1 }, env);
    }
    const src = String(result[sourceKey] || "");
    if (
      src === "gemini" ||
      (chargeWhenNoWarning &&
        !warn &&
        !["quality-check", "local-smart-scan", "local", "smart-engine"].includes(src))
    ) {
      return await recordUserUsage(email, access, { scansDelta: 1 }, env);
    }
  }
  return await getUserUsage(email, access, env);
}

export async function onRequest(context) {
  const { request, env: rawEnv } = context;
  const env = rawEnv || {};
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const serverKeys = getServerAiKeys(env);
  const serverKeyList = [
    serverKeys.gemini_free,
    serverKeys.gemini_paid,
    serverKeys.openai,
    serverKeys.claude,
  ];

  try {
    if (method === "GET") {
      if (path === "/api/health") {
        return jsonResponse(200, {
          status: "ok",
          storage_mode: "zero-server-storage",
          runtime: "cloudflare-pages",
          has_server_free_vision_key: Boolean(serverKeys.gemini_free),
          has_server_paid_image_key: Boolean(serverKeys.gemini_paid || serverKeys.openai),
          has_server_gemini_key: Boolean(serverKeys.gemini_free || serverKeys.gemini_paid),
          has_server_openai_key: Boolean(serverKeys.openai),
          has_server_claude_key: Boolean(serverKeys.claude),
        });
      }

      if (path === "/api/config") {
        const limits = getQuotaLimits(env);
        return jsonResponse(200, {
          google_client_id: String(env.GOOGLE_CLIENT_ID || "").trim(),
          has_server_free_vision_key: Boolean(serverKeys.gemini_free),
          has_server_paid_image_key: Boolean(serverKeys.gemini_paid || serverKeys.openai),
          has_server_gemini_key: Boolean(serverKeys.gemini_free || serverKeys.gemini_paid),
          has_server_openai_key: Boolean(serverKeys.openai),
          has_server_claude_key: Boolean(serverKeys.claude),
          owner_weekly_scan_limit: limits.scan_limit,
          owner_weekly_image_limit: limits.image_limit,
          owner_paid_spend_limit_cents: limits.paid_spend_limit_cents,
          owner_paid_spend_limit_usd: (limits.paid_spend_limit_cents / 100).toFixed(2),
          kv_quota_enabled: Boolean(env.USAGE_QUOTA_KV),
          storage_policy: "zero-server-storage",
          default_subcategories: DEFAULT_SUBCATEGORIES,
          fashion_colors: FASHION_COLORS.map(([name, hex, undertone, is_neutral]) => ({
            name,
            hex,
            undertone,
            is_neutral,
          })),
        });
      }

      if (path === "/api/quota") {
        const userEmail = String(
          request.headers.get("X-Tanuki-User-Email") || request.headers.get("X-Atelier-User-Email") || url.searchParams.get("email") || ""
        );
        const devTier = request.headers.get("X-Tanuki-Dev-Tier") || request.headers.get("X-Atelier-Dev-Tier");
        const access = evaluateAccess(userEmail, env, devTier);
        if (!access.allowed) {
          return jsonResponse(403, access);
        }
        const usage = await getUserUsage(access.email, access, env);
        return jsonResponse(200, {
          ...usage,
          has_server_free_vision_key: Boolean(serverKeys.gemini_free),
          has_server_paid_image_key: Boolean(serverKeys.gemini_paid || serverKeys.openai),
          has_server_openai_key: Boolean(serverKeys.openai),
          has_server_claude_key: Boolean(serverKeys.claude),
        });
      }

      if (path === "/api/admin/usage") {
        const userEmail = String(
          request.headers.get("X-Tanuki-User-Email") || request.headers.get("X-Atelier-User-Email") || url.searchParams.get("email") || ""
        );
        const devTier = request.headers.get("X-Tanuki-Dev-Tier") || request.headers.get("X-Atelier-Dev-Tier");
        const access = evaluateAccess(userEmail, env, devTier);
        if (!access.allowed || !access.is_admin) {
          return jsonResponse(403, { error: "Admin access required." });
        }
        return jsonResponse(200, await listAllWeeklyUsage(env));
      }

      if (path === "/api/trends") {
        return jsonResponse(200, {
          trends: Object.entries(TREND_PROFILES).map(([key, v]) => ({
            key,
            label: v.label,
            description: v.description,
          })),
        });
      }

      if (path === "/api/weekly-trends") {
        if (env.WEEKLY_TRENDS_KV) {
          const kvData = await env.WEEKLY_TRENDS_KV.get("current", "json");
          if (kvData) return jsonResponse(200, kvData);
        }
        const assetRes = await env.ASSETS?.fetch(new URL("/weekly-trends.json", url.origin));
        if (assetRes && assetRes.ok) {
          return jsonResponse(200, await assetRes.json());
        }
        return jsonResponse(200, { week_key: "", looks: [] });
      }

      if (path === "/api/starter-wardrobe") {
        return jsonResponse(200, buildStarterBundle());
      }

      if (path === "/api/cities") {
        const q = url.searchParams.get("q") || "";
        return jsonResponse(200, { cities: await searchCities(q, 8) });
      }

      if (path === "/api/weather") {
        const city = url.searchParams.get("city") || "";
        const lat = url.searchParams.get("lat");
        const lon = url.searchParams.get("lon");
        const label = url.searchParams.get("label") || city;
        const dateStr = url.searchParams.get("date") || "";
        try {
          const wx =
            lat && lon
              ? await fetchWeatherForCoords(Number(lat), Number(lon), label, dateStr)
              : await fetchWeatherForCity(city, dateStr);
          return jsonResponse(200, wx);
        } catch (err) {
          return jsonResponse(400, { error: err.message || "Weather lookup failed." });
        }
      }

      return jsonResponse(404, { error: "Endpoint not found." });
    }

    if (method === "POST") {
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
          request.headers.get("X-Tanuki-User-Email") || request.headers.get("X-Atelier-User-Email") || body.user_email || ""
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

      let access = null;
      if (path === "/api/ai/verify-key" || path === "/api/ai/check-features" || path === "/api/analyze" || path === "/api/match-outfit-photo" || path === "/api/shop-fit-check" || path === "/api/studio-photo" || path === "/api/recommend" || path === "/api/trip-plan" || path === "/api/suggest-pieces" || path === "/api/explore-generate" || path === "/api/explore-weekly" || path === "/api/validate-person-photo" || path === "/api/explore-tryon" || path === "/api/outfit-tryon") {
        const userEmail = String(
          request.headers.get("X-Tanuki-User-Email") || request.headers.get("X-Atelier-User-Email") || body.user_email || ""
        );
        const devTier = request.headers.get("X-Tanuki-Dev-Tier") || request.headers.get("X-Atelier-Dev-Tier");
        access = evaluateAccess(userEmail, env, devTier);
        if (!access.allowed) {
          return jsonResponse(403, access);
        }
        if (path === "/api/trip-plan" && !access.features?.trip_planner) {
          return jsonResponse(403, {
            error: "Trip Planner is a Tier 2 (Paid) or Tier 3 (Admin) feature. Sign in with a Paid or Admin account to unlock it.",
            required_tier: 2,
            current_tier: access.tier ?? 0,
          });
        }
        if (path === "/api/suggest-pieces" && !access.features?.piece_suggester) {
          return jsonResponse(403, {
            error: "Piece Suggester is a Tier 2 (Paid) or Tier 3 (Admin) feature. Sign in with a Paid or Admin account to unlock it.",
            required_tier: 2,
            current_tier: access.tier ?? 0,
          });
        }
        if (
          (path === "/api/explore-generate" || path === "/api/explore-weekly" || path === "/api/explore-tryon") &&
          !access.features?.fashion_trends
        ) {
          return jsonResponse(403, {
            error: "Fashion Trends is available on Tier 1 (Free), Tier 2 (Paid), and Tier 3 (Admin) accounts. Sign in with an allowlisted Google account to unlock it.",
            required_tier: 1,
            current_tier: access.tier ?? 0,
          });
        }
        if (path === "/api/outfit-tryon" && access.is_guest) {
          return jsonResponse(403, {
            error: "Virtual Try-On is available on Tier 1+ signed-in accounts with Paid Gemini or OpenAI image credits (or Paid/Admin Owner Paid Image Key).",
            required_tier: 1,
            current_tier: access.tier ?? 0,
          });
        }
      }

      if (path === "/api/ai/verify-key") {
        const provider = String(body.provider || "gemini").trim().toLowerCase();
        const apiKey = String(body.api_key || body[`${provider}_api_key`] || body.gemini_api_key || "");
        const result = await verifyAiApiKey(provider, apiKey);
        return jsonResponse(result.valid ? 200 : 400, result);
      }

      if (path === "/api/ai/check-features") {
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
          image_gen: { ok: false, model: null, paid_tier_required: false, unsupported_by_provider: provider === "claude", error: "No API key available." },
          error: "No API key available. Enter a personal API key or sign in with a Paid/Admin account.",
        });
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
        const parseImg = (raw) => {
          const s = String(raw || "");
          if (!s) return { b64: "", mime: "image/jpeg" };
          if (s.startsWith("data:")) {
            const commaIdx = s.indexOf(",");
            const header = commaIdx >= 0 ? s.slice(0, commaIdx) : "";
            const m = header.match(/data:([^;]+)/);
            return { b64: commaIdx >= 0 ? s.slice(commaIdx + 1) : "", mime: m ? m[1] : "image/jpeg" };
          }
          return { b64: s, mime: "image/jpeg" };
        };
        const frontImg = parseImg(body.image_data);
        const backImg = parseImg(body.back_image_data);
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

      if (path === "/api/recommend") {
        const wardrobe = body.wardrobe || [];
        if (!Array.isArray(wardrobe)) {
          return jsonResponse(400, { error: "Wardrobe must be a list of items." });
        }
        const effKeys = await resolveEffectiveAiKeys(body, access, request, env, "vision");
        let result = await recommendOutfits({
          wardrobe,
          occasion: String(body.occasion || ""),
          tempF: Number(body.temp_f ?? 68),
          condition: String(body.condition || "mild"),
          trend: String(body.trend || "balanced"),
          anchorItemId: body.anchor_item_id || null,
          limit: Number(body.limit ?? 3),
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
          env,
        });
        if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
        result.quota = await applyVisionUsageTracking(result, effKeys, access, env, {
          sourceKey: "ai_source",
          chargeWhenNoWarning: wardrobe.length > 0,
        });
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

    return jsonResponse(405, { error: "Method not allowed." });
  } catch (err) {
    return jsonResponse(500, { error: redactSecrets(`Server error: ${err.message || err}`, serverKeyList) });
  }
}
