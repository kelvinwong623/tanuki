/**
 * Cloudflare Pages Functions catch-all API router for `/api/*` (Zero-Server-Storage).
 * Delegates GET and POST requests to modular route handlers while enforcing
 * method validation and top-level secret-redacted error handling.
 */

import { handleGetRequest } from "../_lib/api_get_routes.js";
import { getServerKeyList, jsonResponse, redactSecrets } from "../_lib/api_helpers.js";
import { handlePostRequest } from "../_lib/api_post_routes.js";

/**
 * Cloudflare Pages Functions entrypoint handling all `/api/*` HTTP requests.
 * @param {object} context - Cloudflare Pages Functions request context.
 * @param {Request} context.request - Incoming HTTP request.
 * @param {Record<string, any>} [context.env] - Cloudflare Pages environment bindings (KV, ASSETS, secrets).
 * @returns {Promise<Response>} HTTP `Response` for the matched API route.
 */
export async function onRequest(context) {
  const { request, env: rawEnv } = context;
  const env = rawEnv || {};
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const serverKeyList = getServerKeyList(env);

  try {
    if (method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          Allow: "GET, POST, OPTIONS",
          "Cache-Control": "no-store",
        },
      });
    }

    if (method === "GET") {
      return await handleGetRequest({ path, url, request, env });
    }

    if (method === "POST") {
      return await handlePostRequest({ path, request, env });
    }

    return jsonResponse(405, { error: "Method not allowed." });
  } catch (err) {
    return jsonResponse(500, {
      error: redactSecrets(`Server error: ${err.message || err}`, serverKeyList),
    });
  }
}
