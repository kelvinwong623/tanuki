/** Cloudflare Pages Functions catch-all API router for /api/* (Zero-Server-Storage). */

import { evaluateAccess, verifySitePassword } from "../_lib/access.js";
import {
  analyzeGarment,
  checkAiFeatures,
  checkGeminiFeatures,
  DEFAULT_SUBCATEGORIES,
  generateExploreLook,
  generateStudioGarmentPhoto,
  generateTrendTryOn,
  generateWeeklyExploreLooks,
  planTripPacking,
  recommendOutfits,
  suggestWardrobeAdditions,
  TREND_PROFILES,
  validatePersonPhoto,
  verifyAiApiKey,
  verifyGeminiApiKey,
} from "../_lib/ai_stylist.js";
import { FASHION_COLORS } from "../_lib/color_utils.js";
import { buildStarterBundle } from "../_lib/starter_wardrobe.js";
import { fetchWeatherForCity, fetchWeatherForCoords, searchCities } from "../_lib/weather.js";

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
    gemini: String(src.GEMINI_API_KEY || "").trim(),
    openai: String(src.OPENAI_API_KEY || "").trim(),
    claude: String(src.CLAUDE_API_KEY || "").trim(),
  };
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

async function resolveEffectiveAiKeys(body, access, request, env = {}) {
  const userGemini = String(body?.gemini_api_key || "").trim();
  const userOpenai = String(body?.openai_api_key || "").trim();
  const userClaude = String(body?.claude_api_key || "").trim();

  const serverKeys = getServerAiKeys(env);
  let ownerKeyAllowed = Boolean(access?.features?.owner_ai_key);
  const needsFallback =
    (!userGemini && Boolean(serverKeys.gemini)) ||
    (!userOpenai && Boolean(serverKeys.openai)) ||
    (!userClaude && Boolean(serverKeys.claude));

  if (ownerKeyAllowed && needsFallback) {
    const { hasBearer, token } = extractBearerToken(request?.headers);
    if (hasBearer) {
      ownerKeyAllowed = await verifyGoogleBearerEmail(token, access?.email || "");
    } else if (String(env?.REQUIRE_OAUTH_FOR_OWNER_KEY || "").trim().toLowerCase() === "true") {
      ownerKeyAllowed = false;
    }
  }

  let geminiKey = userGemini;
  let openaiKey = userOpenai;
  let claudeKey = userClaude;
  let usingOwnerKey = false;

  if (ownerKeyAllowed) {
    if (!geminiKey && serverKeys.gemini) {
      geminiKey = serverKeys.gemini;
      usingOwnerKey = true;
    }
    if (!openaiKey && serverKeys.openai) {
      openaiKey = serverKeys.openai;
      usingOwnerKey = true;
    }
    if (!claudeKey && serverKeys.claude) {
      claudeKey = serverKeys.claude;
      usingOwnerKey = true;
    }
  }

  return {
    gemini_api_key: geminiKey,
    openai_api_key: openaiKey,
    claude_api_key: claudeKey,
    using_owner_key: usingOwnerKey,
  };
}

export async function onRequest(context) {
  const { request, env: rawEnv } = context;
  const env = rawEnv || {};
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const serverKeys = getServerAiKeys(env);
  const serverKeyList = [serverKeys.gemini, serverKeys.openai, serverKeys.claude];

  try {
    if (method === "GET") {
      if (path === "/api/health") {
        return jsonResponse(200, {
          status: "ok",
          storage_mode: "zero-server-storage",
          runtime: "cloudflare-pages",
          has_server_gemini_key: Boolean(serverKeys.gemini),
          has_server_openai_key: Boolean(serverKeys.openai),
          has_server_claude_key: Boolean(serverKeys.claude),
        });
      }

      if (path === "/api/config") {
        return jsonResponse(200, {
          google_client_id: String(env.GOOGLE_CLIENT_ID || "").trim(),
          has_server_gemini_key: Boolean(serverKeys.gemini),
          has_server_openai_key: Boolean(serverKeys.openai),
          has_server_claude_key: Boolean(serverKeys.claude),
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

      let access = null;
      if (path === "/api/ai/verify-key" || path === "/api/ai/check-features" || path === "/api/analyze" || path === "/api/studio-photo" || path === "/api/recommend" || path === "/api/trip-plan" || path === "/api/suggest-pieces" || path === "/api/explore-generate" || path === "/api/explore-weekly" || path === "/api/validate-person-photo" || path === "/api/explore-tryon") {
        const userEmail = String(
          request.headers.get("X-Atelier-User-Email") || body.user_email || ""
        );
        const devTier = request.headers.get("X-Atelier-Dev-Tier");
        access = evaluateAccess(userEmail, env, devTier);
        if (!access.allowed) {
          return jsonResponse(403, access);
        }
        if (path === "/api/trip-plan" && !access.features?.trip_planner) {
          return jsonResponse(403, {
            error: "Trip Planner is a Tier 2 feature. Sign in with a Tier 2 allowlisted account to unlock it.",
            required_tier: 2,
            current_tier: access.tier ?? 0,
          });
        }
        if (path === "/api/suggest-pieces" && !access.features?.piece_suggester) {
          return jsonResponse(403, {
            error: "Piece Suggester is a Tier 2 feature. Sign in with a Tier 2 allowlisted account to unlock it.",
            required_tier: 2,
            current_tier: access.tier ?? 0,
          });
        }
        if (
          (path === "/api/explore-generate" || path === "/api/explore-weekly" || path === "/api/explore-tryon") &&
          !access.features?.fashion_trends
        ) {
          return jsonResponse(403, {
            error: "Fashion Trends is a Tier 1+ feature. Sign in with an allowlisted Google account to unlock it.",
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

        if (personalKey) {
          if (effectiveProvider === "auto") effectiveProvider = "gemini";
          const result = await checkAiFeatures(effectiveProvider, personalKey);
          result.using_owner_key = false;
          return jsonResponse(result.valid ? 200 : 400, result);
        }

        const wantsOwnerKey = Boolean(body.use_owner_key) || Boolean(access?.features?.owner_ai_key);
        if (wantsOwnerKey) {
          const effKeys = await resolveEffectiveAiKeys({}, access, request, env);
          let resolvedKey = "";
          let resolvedProvider = provider;
          if (provider === "auto") {
            for (const cand of ["gemini", "openai", "claude"]) {
              const candKey = effKeys[`${cand}_api_key`] || "";
              if (candKey) {
                resolvedKey = candKey;
                resolvedProvider = cand;
                break;
              }
            }
          } else if (isKnownProvider) {
            resolvedKey = effKeys[`${provider}_api_key`] || "";
          }
          if (resolvedKey) {
            let result = await checkAiFeatures(resolvedProvider, resolvedKey);
            result.using_owner_key = true;
            result = redactSecrets(result, [resolvedKey, ...serverKeyList]);
            return jsonResponse(result.valid ? 200 : 400, result);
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
        const effKeys = await resolveEffectiveAiKeys(body, access, request, env);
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
        const effKeys = await resolveEffectiveAiKeys(body, access, request, env);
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
        return jsonResponse(200, { analysis: result });
      }

      if (path === "/api/recommend") {
        const wardrobe = body.wardrobe || [];
        if (!Array.isArray(wardrobe)) {
          return jsonResponse(400, { error: "Wardrobe must be a list of items." });
        }
        const effKeys = await resolveEffectiveAiKeys(body, access, request, env);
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
          env,
        });
        if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
        return jsonResponse(200, result);
      }

      if (path === "/api/trip-plan") {
        const wardrobe = body.wardrobe || [];
        if (!Array.isArray(wardrobe)) {
          return jsonResponse(400, { error: "Wardrobe must be a list of items." });
        }
        const effKeys = await resolveEffectiveAiKeys(body, access, request, env);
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
        });
        if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
        return jsonResponse(200, result);
      }

      if (path === "/api/suggest-pieces") {
        const wardrobe = body.wardrobe || [];
        if (!Array.isArray(wardrobe)) {
          return jsonResponse(400, { error: "Wardrobe must be a list of items." });
        }
        const effKeys = await resolveEffectiveAiKeys(body, access, request, env);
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
        });
        if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
        return jsonResponse(200, result);
      }

      if (path === "/api/explore-generate") {
        try {
          const effKeys = await resolveEffectiveAiKeys(body, access, request, env);
          let look = await generateExploreLook({
            gender: String(body.gender || "female"),
            category: String(body.category || "all"),
            stylePrompt: String(body.style_prompt || ""),
            modelPhotoData: String(body.model_photo_data || ""),
            geminiApiKey: effKeys.gemini_api_key,
            aiProvider: String(body.ai_provider || ""),
            imageProvider: String(body.image_provider || ""),
            openaiApiKey: effKeys.openai_api_key,
            claudeApiKey: effKeys.claude_api_key,
          });
          if (effKeys.using_owner_key) look = redactSecrets(look, serverKeyList);
          return jsonResponse(200, { look });
        } catch (err) {
          return jsonResponse(400, { error: redactSecrets(err.message || "Explore generation failed.", serverKeyList) });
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
        const effKeys = await resolveEffectiveAiKeys(body, access, request, env);
        let result = await validatePersonPhoto({
          imageData: String(body.image_data || ""),
          geminiApiKey: effKeys.gemini_api_key,
          aiProvider: String(body.ai_provider || ""),
          openaiApiKey: effKeys.openai_api_key,
          claudeApiKey: effKeys.claude_api_key,
          stats: body.stats || null,
        });
        if (effKeys.using_owner_key) result = redactSecrets(result, serverKeyList);
        if (!result.valid) result.error = result.reason;
        return jsonResponse(result.valid ? 200 : 400, result);
      }

      if (path === "/api/explore-tryon") {
        try {
          const effKeys = await resolveEffectiveAiKeys(body, access, request, env);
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
