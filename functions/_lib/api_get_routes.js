/**
 * Cloudflare Pages Functions GET route handlers for `/api/*`.
 */

import { evaluateAccess } from "./access.js";
import { DEFAULT_SUBCATEGORIES, TREND_PROFILES } from "./ai_stylist.js";
import { getServerAiKeys, jsonResponse } from "./api_helpers.js";
import { FASHION_COLORS } from "./color_utils.js";
import { getQuotaLimits, getUserUsage, listAllWeeklyUsage } from "./quota.js";
import { buildStarterBundle } from "./starter_wardrobe.js";
import { fetchWeatherForCity, fetchWeatherForCoords, searchCities } from "./weather.js";

/**
 * Handle all `GET /api/*` requests for Cloudflare Pages Functions.
 * @param {object} params - Request dispatch context.
 * @param {string} params.path - Request URL pathname (e.g. `"/api/config"`).
 * @param {URL} params.url - Parsed request URL instance.
 * @param {Request} params.request - Incoming HTTP request.
 * @param {Record<string, any>} params.env - Cloudflare Pages environment bindings.
 * @returns {Promise<Response>} JSON HTTP `Response` for the matched route or 404.
 */
export async function handleGetRequest({ path, url, request, env }) {
  const serverKeys = getServerAiKeys(env);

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
      request.headers.get("X-Tanuki-User-Email") ||
        request.headers.get("X-Atelier-User-Email") ||
        url.searchParams.get("email") ||
        ""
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
      request.headers.get("X-Tanuki-User-Email") ||
        request.headers.get("X-Atelier-User-Email") ||
        url.searchParams.get("email") ||
        ""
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
