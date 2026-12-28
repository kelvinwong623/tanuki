"""Cloudflare Pages Functions parity tests."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import unittest
from io import BytesIO
from pathlib import Path
from unittest import mock

from tests.helpers import (
    ROOT,
    TINY_DATA_URL,
    TINY_PNG_B64,
    StatelessServerTestCase,
    api_req,
    read_cf_router_js,
    read_cf_stylist_js,
)


class TestCloudflareParity(StatelessServerTestCase):
    def test_cloudflare_js_parity(self) -> None:
        from app.ai_stylist import GEMINI_IMAGE_MODELS, GEMINI_TEXT_VISION_MODELS

        js_ai = read_cf_stylist_js()
        js_router = read_cf_router_js()
        get_section = (ROOT / "functions" / "_lib" / "api_get_routes.js").read_text(encoding="utf-8")
        post_section = (ROOT / "functions" / "_lib" / "api_post_routes.js").read_text(encoding="utf-8")

        # Verify broken GET blocks stay removed from GET routes and check-features is wired in POST routes
        self.assertNotIn("/api/validate-person-photo", get_section)
        self.assertNotIn("/api/explore-tryon", get_section)
        self.assertIn('path === "/api/ai/check-features"', post_section)
        self.assertIn("checkAiFeatures", js_router)
        self.assertIn('path === "/api/validate-person-photo"', post_section)
        self.assertIn('path === "/api/explore-tryon"', post_section)
        self.assertIn("timeOfDay", post_section)
        self.assertIn('["TEXT", "IMAGE"]', js_ai)
        for m in GEMINI_TEXT_VISION_MODELS:
            self.assertIn(f'"{m}"', js_ai)
        for m in GEMINI_IMAGE_MODELS:
            self.assertIn(f'"{m}"', js_ai)
        self.assertNotIn('"gemini-2.0-flash"', js_ai)
        self.assertNotIn('"gemini-2.5-flash"', js_ai)

        node_bin = shutil.which("node")
        if not node_bin:
            return

        js_url = (ROOT / "functions" / "_lib" / "ai_stylist.js").as_uri()
        router_url = (ROOT / "functions" / "api" / "[[path]].js").as_uri()
        access_url = (ROOT / "functions" / "_lib" / "access.js").as_uri()
        quota_url = (ROOT / "functions" / "_lib" / "quota.js").as_uri()
        bg_url = (ROOT / "static" / "bg_removal.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import * as ai from {json.dumps(js_url)};
import * as accessMod from {json.dumps(access_url)};
import * as quotaMod from {json.dumps(quota_url)};
import * as bgMod from {json.dumps(bg_url)};
import {{ onRequest }} from {json.dumps(router_url)};

const TEST_ENV = {{
  ADMIN_EMAILS: "admin@example.test",
  PAID_TIER_EMAILS: "paid@example.test,admin@example.test",
  FREE_TIER_EMAILS: "free@example.test",
}};

// Verify zero hardcoded personal emails in access.js
assert.equal(accessMod.evaluateAccess("anyone@example.com", {{}}).allowed, false);
assert.equal(accessMod.evaluateAccess("guest@local.browser", {{}}).allowed, true);
assert.equal(accessMod.evaluateAccess("guest@local.browser", {{}}).features.owner_ai_key, false);
assert.equal(accessMod.evaluateAccess("admin@example.test", TEST_ENV).is_admin, true);
assert.equal(accessMod.evaluateAccess("admin@example.test", TEST_ENV, "1").features.owner_ai_key, false);
assert.equal(accessMod.evaluateAccess("paid@example.test", TEST_ENV).features.owner_ai_key, true);
assert.equal(accessMod.evaluateAccess("free@example.test", TEST_ENV).features.owner_ai_key, false);

// Verify static/bg_removal.js pure geometry helpers
const alpha = new Uint8Array(10 * 10);
for (let y = 2; y <= 6; y++) {{
  for (let x = 3; x <= 7; x++) alpha[y * 10 + x] = 255;
}}
const bounds = bgMod.computeTrimBounds(alpha, 10, 10, 18);
assert.equal(bounds.isEmpty, false);
assert.deepEqual({{ minX: bounds.minX, minY: bounds.minY, maxX: bounds.maxX, maxY: bounds.maxY, width: bounds.width, height: bounds.height }}, {{ minX: 3, minY: 2, maxX: 7, maxY: 6, width: 5, height: 5 }});
assert.equal(bgMod.computeTrimBounds(new Uint8Array(16), 4, 4, 18).isEmpty, true);
const rect = bgMod.computeCenteredDrawRect(500, 500, 600, 750, 0.08);
assert.ok(rect.dw > 0 && rect.dw <= 600 && rect.dh <= 750);
assert.equal(rect.dw, rect.dh);
assert.deepEqual(bgMod.computeCenteredDrawRect(0, 10, 600, 750), {{ dx: 0, dy: 0, dw: 0, dh: 0 }});

// Verify /api/health & /api/config expose booleans only (never raw keys)
const secretEnv = {{
  ...TEST_ENV,
  GEMINI_FREE_API_KEY: "CF-SECRET-FREE-111",
  GEMINI_PAID_API_KEY: "CF-SECRET-PAID-777",
  OPENAI_API_KEY: "CF-SECRET-OAI-666",
}};
const cfgResp = await onRequest({{ request: new Request("https://example.test/api/config"), env: secretEnv }});
assert.equal(cfgResp.status, 200);
const cfgText = await cfgResp.text();
assert.ok(!cfgText.includes("CF-SECRET-FREE-111"));
assert.ok(!cfgText.includes("CF-SECRET-PAID-777"));
assert.ok(!cfgText.includes("CF-SECRET-OAI-666"));
const cfgJson = JSON.parse(cfgText);
assert.equal(cfgJson.has_server_free_vision_key, true);
assert.equal(cfgJson.has_server_paid_image_key, true);
assert.equal(cfgJson.has_server_gemini_key, true);
assert.equal(cfgJson.has_server_openai_key, true);
assert.equal(cfgJson.has_server_claude_key, false);
assert.equal(cfgJson.owner_weekly_scan_limit, 100);
assert.equal(cfgJson.owner_paid_spend_limit_cents, 1000);
assert.equal(cfgJson.owner_paid_spend_limit_usd, "10.00");
assert.equal(cfgJson.kv_quota_enabled, false);

// Mock cursor-paginated USAGE_QUOTA_KV with put-options spy to test TTL separation, spend cap & reset
function createMockKv() {{
  const map = new Map();
  const putCalls = [];
  return {{
    putCalls,
    async get(k, type) {{
      if (!map.has(k)) return null;
      const val = map.get(k);
      return type === "json" ? JSON.parse(val) : val;
    }},
    async put(k, v, options) {{
      putCalls.push({{ key: k, options }});
      map.set(k, String(v));
    }},
    async delete(k) {{ map.delete(k); }},
    async list({{ prefix = "", cursor }} = {{}}) {{
      const keys = [...map.keys()].filter((k) => k.startsWith(prefix)).sort();
      const idx = cursor ? Number(cursor) : 0;
      const page = keys.slice(idx, idx + 1);
      const next = idx + 1 < keys.length ? String(idx + 1) : undefined;
      return {{ keys: page.map((name) => ({{ name }})), list_complete: !next, cursor: next }};
    }},
  }};
}}
const mockKv = createMockKv();
const kvEnv = {{
  ...secretEnv,
  USAGE_QUOTA_KV: mockKv,
  OWNER_WEEKLY_SCAN_LIMIT: "1",
  OWNER_WEEKLY_IMAGE_LIMIT: "1",
}};
assert.equal(accessMod.evaluateAccess("admin@example.test", kvEnv).tier, 3);
assert.equal(accessMod.evaluateAccess("admin@example.test", kvEnv).features.unlimited_ai, true);
assert.equal(accessMod.evaluateAccess("admin@example.test", kvEnv, "2").features.unlimited_ai, false);

const origKvFetch = globalThis.fetch;
try {{
  globalThis.fetch = async () => new Response(JSON.stringify({{
    candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{ quality_ok: true, category: "tops", subcategory: "T-Shirt", name: "Tee" }}) }}] }} }}],
  }}), {{ status: 200 }});
  const scan1 = await onRequest({{
    request: new Request("https://example.test/api/analyze", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ image_data: "{TINY_DATA_URL}" }}),
    }}),
    env: kvEnv,
  }});
  const scan1Json = await scan1.json();
  assert.equal(scan1Json.quota.scans_used, 1);
  assert.equal(scan1Json.quota.kv_backed, true);

  const scan2 = await onRequest({{
    request: new Request("https://example.test/api/analyze", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ image_data: "{TINY_DATA_URL}" }}),
    }}),
    env: kvEnv,
  }});
  const scan2Json = await scan2.json();
  assert.equal(scan2Json.analysis.quota_exceeded, true);
  assert.equal(scan2Json.quota.scans_used, 1);

  const denyAdmin = await onRequest({{
    request: new Request("https://example.test/api/admin/usage", {{
      headers: {{ "X-Atelier-User-Email": "paid@example.test" }},
    }}),
    env: kvEnv,
  }});
  assert.equal(denyAdmin.status, 403);

  const okAdmin = await onRequest({{
    request: new Request("https://example.test/api/admin/usage", {{
      headers: {{ "X-Atelier-User-Email": "admin@example.test" }},
    }}),
    env: kvEnv,
  }});
  assert.equal(okAdmin.status, 200);
  const okAdminJson = await okAdmin.json();
  assert.equal(okAdminJson.kv_backed, true);
  assert.equal(okAdminJson.total_scans, 1);
}} finally {{
  globalThis.fetch = origKvFetch;
}}

assert.deepEqual(ai.GEMINI_TEXT_VISION_MODELS, {json.dumps(list(GEMINI_TEXT_VISION_MODELS))});
assert.deepEqual(ai.GEMINI_IMAGE_MODELS, {json.dumps(list(GEMINI_IMAGE_MODELS))});

const g4 = ai.buildGenerationConfig("gemini-4-hydrogen", 450, true);
assert.equal("temperature" in g4, false);
assert.ok(g4.maxOutputTokens >= 2048);
assert.deepEqual(g4.thinkingConfig, {{ thinkingLevel: "low" }});

const g3 = ai.buildGenerationConfig("gemini-3.5-flash-lite", 450, true);
assert.equal(g3.temperature, 0.25);
assert.equal(g3.maxOutputTokens, 450);

assert.match(ai.classifyGeminiError(429, "free tier limit: 0"), /Paid Tier/);
assert.doesNotMatch(ai.classifyGeminiError(400, "temperature unsupported"), /API key is invalid/);
assert.match(ai.classifyGeminiError(400, "API_KEY_INVALID"), /API key is invalid/);

const emptyCheck = await ai.checkGeminiFeatures("");
assert.equal(emptyCheck.valid, false);
assert.equal(emptyCheck.text_vision.ok, false);
assert.equal(emptyCheck.image_gen.ok, false);

// Mock fetch to verify discovery fallback in analyzeGarment, validatePersonPhoto,
// and checkGeminiFeatures (inline_data + Paid Tier detection)
const origFetch = globalThis.fetch;
try {{
  globalThis.fetch = async (url, init = {{}}) => {{
    if (String(url).endsWith("/v1beta/models")) {{
      return new Response(JSON.stringify({{
        models: [
          {{ name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] }},
          {{ name: "models/gemini-nano-banana-3", supportedGenerationMethods: ["generateContent"] }},
        ],
      }}), {{ status: 200 }});
    }}
    const model = String(url).split("/models/")[1].split(":")[0];
    const body = JSON.parse(init.body || "{{}}");
    if (ai.GEMINI_TEXT_VISION_MODELS.includes(model)) {{
      return new Response(JSON.stringify({{ error: {{ message: "not found" }} }}), {{ status: 404 }});
    }}
    if (model === "gemini-3.8-flash") {{
      const txt = body.contents?.[0]?.parts?.[0]?.text || "";
      if (txt.includes("Inspect this image")) {{
        return new Response(JSON.stringify({{
          candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{ is_person: true, usable: true, reason: "OK" }}) }}] }} }}],
        }}), {{ status: 200 }});
      }}
      if (txt.includes("Reply OK")) {{
        return new Response(JSON.stringify({{
          candidates: [{{ content: {{ parts: [{{ text: "OK" }}] }} }}],
        }}), {{ status: 200 }});
      }}
      return new Response(JSON.stringify({{
        candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{ quality_ok: true, category: "tops", subcategory: "T-Shirt", name: "Navy Tee" }}) }}] }} }}],
      }}), {{ status: 200 }});
    }}
    if (ai.GEMINI_IMAGE_MODELS.includes(model)) {{
      assert.deepEqual(body.generationConfig.responseModalities, ["TEXT", "IMAGE"]);
      return new Response(JSON.stringify({{ error: {{ message: "not found" }} }}), {{ status: 404 }});
    }}
    if (model === "gemini-nano-banana-3") {{
      assert.deepEqual(body.generationConfig.responseModalities, ["TEXT", "IMAGE"]);
      return new Response(JSON.stringify({{
        candidates: [{{ content: {{ parts: [{{ inline_data: {{ mime_type: "image/png", data: "{TINY_PNG_B64}" }} }}] }} }}],
      }}), {{ status: 200 }});
    }}
    throw new Error("Unexpected URL: " + url);
  }};

  const scanned = await ai.analyzeGarment({{ imageB64: "{TINY_PNG_B64}", geminiApiKey: "k" }});
  assert.equal(scanned.ai_source, "gemini");
  assert.equal(scanned.category, "tops");

  const personRes = await ai.validatePersonPhoto({{ imageData: "{TINY_DATA_URL}", geminiApiKey: "k" }});
  assert.equal(personRes.valid, true);
  assert.equal(personRes.source, "gemini");

  const featRes = await ai.checkGeminiFeatures("k");
  assert.equal(featRes.text_vision.ok, true);
  assert.equal(featRes.text_vision.model, "gemini-3.8-flash");
  assert.equal(featRes.image_gen.ok, true);
  assert.equal(featRes.image_gen.model, "gemini-nano-banana-3");
  assert.equal(featRes.image_gen.paid_tier_required, false);
}} finally {{
  globalThis.fetch = origFetch;
}}

// Verify GET /api/validate-person-photo & GET /api/explore-tryon return 404 (not ReferenceError 500)
const getValidateResp = await onRequest({{
  request: new Request("https://example.test/api/validate-person-photo", {{ method: "GET" }}),
  env: {{}},
}});
assert.equal(getValidateResp.status, 404);

const getTryOnResp = await onRequest({{
  request: new Request("https://example.test/api/explore-tryon", {{ method: "GET" }}),
  env: {{}},
}});
assert.equal(getTryOnResp.status, 404);

// Verify POST /api/validate-person-photo is routed (200 on valid local stats, 400 on empty)
const postValidateOk = await onRequest({{
  request: new Request("https://example.test/api/validate-person-photo", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "admin@example.test" }},
    body: JSON.stringify({{
      image_data: "{TINY_DATA_URL}",
      stats: {{ width: 320, height: 480, uniqueBuckets: 40, skinRatio: 0.12 }},
    }}),
  }}),
  env: TEST_ENV,
}});
assert.equal(postValidateOk.status, 200);
const postValidateOkJson = await postValidateOk.json();
assert.equal(postValidateOkJson.valid, true);

const postValidateEmpty = await onRequest({{
  request: new Request("https://example.test/api/validate-person-photo", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "admin@example.test" }},
    body: JSON.stringify({{ image_data: "" }}),
  }}),
  env: TEST_ENV,
}});
assert.equal(postValidateEmpty.status, 400);

// Verify POST /api/explore-tryon is routed & tier-gated (403 on Tier 0, 400 on missing key, 200 with mocked image)
const postTryOnTier0 = await onRequest({{
  request: new Request("https://example.test/api/explore-tryon", {{
    method: "POST",
    headers: {{
      "Content-Type": "application/json",
      "X-Atelier-User-Email": "admin@example.test",
      "X-Atelier-Dev-Tier": "0",
    }},
    body: JSON.stringify({{ title: "Test Look", pieces: [], model_photo_data: "{TINY_DATA_URL}" }}),
  }}),
  env: TEST_ENV,
}});
assert.equal(postTryOnTier0.status, 403);

const postTryOnNoKey = await onRequest({{
  request: new Request("https://example.test/api/explore-tryon", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "admin@example.test" }},
    body: JSON.stringify({{ title: "Test Look", pieces: [], model_photo_data: "{TINY_DATA_URL}" }}),
  }}),
  env: TEST_ENV,
}});
assert.equal(postTryOnNoKey.status, 400);

const origTryOnFetch = globalThis.fetch;
try {{
  globalThis.fetch = async () => new Response(JSON.stringify({{
    candidates: [{{ content: {{ parts: [{{ inlineData: {{ mimeType: "image/png", data: "{TINY_PNG_B64}" }} }}] }} }}],
  }}), {{ status: 200 }});
  const postTryOnOk = await onRequest({{
    request: new Request("https://example.test/api/explore-tryon", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "admin@example.test" }},
      body: JSON.stringify({{
        title: "Minimalist Coat",
        pieces: [{{ colorName: "Camel", name: "Overcoat" }}],
        model_photo_data: "{TINY_DATA_URL}",
        gemini_api_key: "test-key",
      }}),
    }}),
    env: TEST_ENV,
  }});
  assert.equal(postTryOnOk.status, 200);
  const tryOnJson = await postTryOnOk.json();
  assert.equal(tryOnJson.imageUrl, "data:image/png;base64,{TINY_PNG_B64}");
}} finally {{
  globalThis.fetch = origTryOnFetch;
}}

// Verify POST /api/recommend forwards time_of_day cleanly
const recNightResp = await onRequest({{
  request: new Request("https://example.test/api/recommend", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "admin@example.test" }},
    body: JSON.stringify({{
      wardrobe: [
        {{ id: "t1", name: "Black Shirt", category: "tops", primary_color: "Black", primary_hex: "#18181B" }},
        {{ id: "b1", name: "Dark Trousers", category: "bottoms", primary_color: "Charcoal", primary_hex: "#3F3F46" }},
        {{ id: "s1", name: "Chelsea Boots", category: "shoes", primary_color: "Black", primary_hex: "#18181B" }},
      ],
      occasion: "",
      temp_f: 60,
      condition: "clear",
      time_of_day: "night",
      limit: 1,
    }}),
  }}),
  env: TEST_ENV,
}});
assert.equal(recNightResp.status, 200);
const recNightJson = await recNightResp.json();
assert.match(recNightJson.outfits[0].stylist_note.toLowerCase(), /nighttime/);

// Verify POST /api/ai/check-features enforces auth & rejects empty key cleanly
const blockedResp = await onRequest({{
  request: new Request("https://example.test/api/ai/check-features", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "stranger@example.com" }},
    body: JSON.stringify({{ gemini_api_key: "abc" }}),
  }}),
  env: TEST_ENV,
}});
assert.equal(blockedResp.status, 403);

const emptyKeyResp = await onRequest({{
  request: new Request("https://example.test/api/ai/check-features", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "admin@example.test" }},
    body: JSON.stringify({{ gemini_api_key: "" }}),
  }}),
  env: TEST_ENV,
}});
assert.equal(emptyKeyResp.status, 400);

// Verify multi-provider AI (OpenAI + Claude) & POST /api/studio-photo in Cloudflare JS
const origMpFetch = globalThis.fetch;
try {{
  globalThis.fetch = async (url, init = {{}}) => {{
    const u = String(url);
    if (u.includes("api.openai.com/v1/chat/completions")) {{
      const payload = JSON.parse(init.body || "{{}}");
      if (String(payload.model || "").startsWith("gpt-5")) {{
        assert.equal("temperature" in payload, false);
        assert.ok(payload.max_completion_tokens >= 32);
      }}
      return new Response(JSON.stringify({{ choices: [{{ message: {{ content: "OK" }} }}] }}), {{ status: 200 }});
    }}
    if (u.includes("api.openai.com/v1/images/edits")) {{
      assert.ok(init.body instanceof FormData);
      assert.equal(init.body.has("response_format"), false);
      assert.match(String(init.body.get("prompt") || ""), /back view/);
      return new Response(JSON.stringify({{ data: [{{ b64_json: "{TINY_PNG_B64}" }}] }}), {{ status: 200 }});
    }}
    if (u.includes("api.openai.com/v1/images/generations")) {{
      const payload = JSON.parse(init.body || "{{}}");
      assert.equal("response_format" in payload, false);
      return new Response(JSON.stringify({{ data: [{{ b64_json: "{TINY_PNG_B64}" }}] }}), {{ status: 200 }});
    }}
    if (u.includes("api.anthropic.com/v1/messages")) {{
      const payload = JSON.parse(init.body || "{{}}");
      return new Response(JSON.stringify({{ content: [{{ type: "text", text: "OK" }}] }}), {{ status: 200 }});
    }}
    throw new Error("Unexpected multi-provider URL: " + u);
  }};

  const oaFeat = await ai.checkAiFeatures("openai", "sk-test");
  assert.equal(oaFeat.valid, true);
  assert.equal(oaFeat.text_vision.ok, true);
  assert.equal(oaFeat.image_gen.ok, true);

  const clFeat = await ai.checkAiFeatures("claude", "sk-ant-test");
  assert.equal(clFeat.valid, true);
  assert.equal(clFeat.text_vision.ok, true);
  assert.equal(clFeat.image_gen.ok, false);
  assert.equal(clFeat.image_gen.unsupported_by_provider, true);

  const studioResp = await onRequest({{
    request: new Request("https://example.test/api/studio-photo", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "admin@example.test" }},
      body: JSON.stringify({{
        image_data: "{TINY_DATA_URL}",
        side: "back",
        extra_context: "keep back print",
        openai_api_key: "sk-test",
      }}),
    }}),
    env: TEST_ENV,
  }});
  assert.equal(studioResp.status, 200);
  const studioJson = await studioResp.json();
  assert.equal(studioJson.provider, "openai");
  assert.ok(studioJson.imageUrl.startsWith("data:image/jpeg;base64,"));

  const clStudioResp = await onRequest({{
    request: new Request("https://example.test/api/studio-photo", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "admin@example.test" }},
      body: JSON.stringify({{
        image_data: "{TINY_DATA_URL}",
        side: "front",
        claude_api_key: "sk-ant-test",
      }}),
    }}),
    env: TEST_ENV,
  }});
  assert.equal(clStudioResp.status, 200);
  const clStudioJson = await clStudioResp.json();
  assert.equal(clStudioJson.imageUrl, null);
  assert.equal(clStudioJson.unsupported_by_provider, true);
}} finally {{
  globalThis.fetch = origMpFetch;
}}

const starterResp = await onRequest({{ request: new Request("https://example.test/api/starter-wardrobe"), env: TEST_ENV }});
assert.equal(starterResp.status, 200);
const starterJson = await starterResp.json();
assert.equal(starterJson.items.length, 13);
assert.equal(starterJson.items.filter((i) => String(i.back_image_data || "").startsWith("data:image/svg+xml;base64,")).length, 7);

// --- quota.js direct unit tests: TTL rules, spend cap, Tier 3 exemption, resetSpend false vs true ---
assert.equal(quotaMod.estimatePaidImageCostCents("gemini"), 4);
assert.equal(quotaMod.estimatePaidImageCostCents("openai", "mini"), 2);
assert.equal(quotaMod.estimatePaidImageCostCents("openai", "standard"), 5);
assert.equal(quotaMod.estimatePaidImageCostCents("other"), 0);

const spendKv = createMockKv();
const spendEnv = {{
  ...secretEnv,
  USAGE_QUOTA_KV: spendKv,
  OWNER_PAID_SPEND_LIMIT_CENTS: "8",
  OWNER_WEEKLY_IMAGE_LIMIT: "100",
  OWNER_WEEKLY_SCAN_LIMIT: "100",
}};
const paidAccess = accessMod.evaluateAccess("paid@example.test", spendEnv);
const adminAccess = accessMod.evaluateAccess("admin@example.test", spendEnv);

const u1 = await quotaMod.recordUserUsage("paid@example.test", paidAccess, {{ imagesDelta: 1, spendCentsDelta: 4 }}, spendEnv);
assert.equal(u1.paid_spend_cents, 4);
assert.equal(u1.paid_spend_cap_reached, false);
const u2 = await quotaMod.recordUserUsage("paid@example.test", paidAccess, {{ imagesDelta: 1, spendCentsDelta: 4 }}, spendEnv);
assert.equal(u2.paid_spend_cents, 8);
assert.equal(u2.paid_spend_cap_reached, true);

const quotaPuts = spendKv.putCalls.filter((c) => c.key.startsWith("quota:"));
const spendPuts = spendKv.putCalls.filter((c) => c.key.startsWith("spend:total:"));
assert.ok(quotaPuts.length >= 2);
assert.ok(spendPuts.length >= 2);
assert.ok(quotaPuts.every((c) => typeof c.options?.expirationTtl === "number" && c.options.expirationTtl > 0));
assert.ok(spendPuts.every((c) => c.options === undefined || !("expirationTtl" in c.options)));

// Admin exempt above 8c
const admOver = await quotaMod.recordUserUsage("admin@example.test", adminAccess, {{ imagesDelta: 3, spendCentsDelta: 12 }}, spendEnv);
assert.equal(admOver.paid_spend_cents, 12);
assert.equal(admOver.paid_spend_cap_reached, false);
assert.equal(admOver.paid_spend_remaining_cents, null);

// resetSpend: false preserves spend:total:*; resetSpend: true deletes it
await quotaMod.resetUserUsage("paid@example.test", spendEnv, {{ resetSpend: false }});
const afterSoft = await quotaMod.getUserUsage("paid@example.test", paidAccess, spendEnv);
assert.equal(afterSoft.images_used, 0);
assert.equal(afterSoft.paid_spend_cents, 8);
assert.equal(afterSoft.paid_spend_cap_reached, true);

await quotaMod.resetUserUsage("paid@example.test", spendEnv, {{ resetSpend: true }});
const afterHard = await quotaMod.getUserUsage("paid@example.test", paidAccess, spendEnv);
assert.equal(afterHard.paid_spend_cents, 0);
assert.equal(afterHard.paid_spend_cap_reached, false);

// --- Router spend-cap & reset_spend parity ---
const routerSpendKv = createMockKv();
const routerSpendEnv = {{
  ...secretEnv,
  OPENAI_API_KEY: "",
  USAGE_QUOTA_KV: routerSpendKv,
  OWNER_PAID_SPEND_LIMIT_CENTS: "8",
}};
const origSpendFetch = globalThis.fetch;
try {{
  globalThis.fetch = async (url, init = {{}}) => {{
    const bodyText = String(init.body || "");
    if (bodyText.includes("editorial fashion director")) {{
      return new Response(JSON.stringify({{
        candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{ title: "Cap Look", category: "minimal", trendKey: "balanced", pieces: [], palette: [] }}) }}] }} }}],
      }}), {{ status: 200 }});
    }}
    return new Response(JSON.stringify({{
      candidates: [{{ content: {{ parts: [{{ inlineData: {{ mimeType: "image/png", data: "{TINY_PNG_B64}" }} }}] }} }}],
    }}), {{ status: 200 }});
  }};
  const sp1 = await (await onRequest({{
    request: new Request("https://example.test/api/studio-photo", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ image_data: "{TINY_DATA_URL}" }}),
    }}),
    env: routerSpendEnv,
  }})).json();
  const sp2 = await (await onRequest({{
    request: new Request("https://example.test/api/studio-photo", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ image_data: "{TINY_DATA_URL}" }}),
    }}),
    env: routerSpendEnv,
  }})).json();
  const sp3 = await (await onRequest({{
    request: new Request("https://example.test/api/studio-photo", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ image_data: "{TINY_DATA_URL}" }}),
    }}),
    env: routerSpendEnv,
  }})).json();
  assert.ok(sp1.imageUrl);
  assert.equal(sp1.provider, "gemini");
  assert.equal(sp1.quota.paid_spend_cents, 4);
  assert.ok(sp2.imageUrl);
  assert.equal(sp2.provider, "gemini");
  assert.equal(sp2.quota.paid_spend_cents, 8);
  assert.equal(sp2.quota.paid_spend_cap_reached, true);
  assert.equal(sp3.imageUrl, null);
  assert.equal(sp3.spend_cap_exceeded, true);
  assert.equal(sp3.quota_exceeded, true);

  // /api/explore-tryon returns 429 with spend_cap_exceeded: true
  const capTryOnResp = await onRequest({{
    request: new Request("https://example.test/api/explore-tryon", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ title: "Look", pieces: [], model_photo_data: "{TINY_DATA_URL}" }}),
    }}),
    env: routerSpendEnv,
  }});
  assert.equal(capTryOnResp.status, 429);
  const capTryOnJson = await capTryOnResp.json();
  assert.equal(capTryOnJson.spend_cap_exceeded, true);

  // /api/explore-generate runs $0 vision text and flags image_spend_cap_exceeded: true
  const capExpJson = await (await onRequest({{
    request: new Request("https://example.test/api/explore-generate", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ gender: "female", style_prompt: "minimal" }}),
    }}),
    env: routerSpendEnv,
  }})).json();
  assert.equal(capExpJson.look.title, "Cap Look");
  assert.equal(capExpJson.look.image_spend_cap_exceeded, true);
  assert.equal(capExpJson.look.image_quota_exceeded, true);
  assert.equal(capExpJson.quota.paid_spend_cents, 8);

  // Admin NOT blocked above 8c
  for (let i = 0; i < 3; i++) {{
    const admRes = await (await onRequest({{
      request: new Request("https://example.test/api/studio-photo", {{
        method: "POST",
        headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "admin@example.test" }},
        body: JSON.stringify({{ image_data: "{TINY_DATA_URL}" }}),
      }}),
      env: routerSpendEnv,
    }})).json();
    assert.ok(admRes.imageUrl);
    assert.equal(admRes.quota.paid_spend_cents, (i + 1) * 4);
  }}

  // POST /api/admin/usage/reset with reset_spend false vs true
  const rSoft = await (await onRequest({{
    request: new Request("https://example.test/api/admin/usage/reset", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "admin@example.test" }},
      body: JSON.stringify({{ email: "paid@example.test", reset_spend: false }}),
    }}),
    env: routerSpendEnv,
  }})).json();
  assert.equal(rSoft.reset_spend, false);
  assert.equal(rSoft.usage.users.find((u) => u.email === "paid@example.test").paid_spend_cents, 8);

  const rHard = await (await onRequest({{
    request: new Request("https://example.test/api/admin/usage/reset", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "admin@example.test" }},
      body: JSON.stringify({{ email: "paid@example.test", reset_spend: true }}),
    }}),
    env: routerSpendEnv,
  }})).json();
  assert.equal(rHard.reset_spend, true);
  assert.equal(rHard.usage.users.find((u) => u.email === "paid@example.test"), undefined);
}} finally {{
  globalThis.fetch = origSpendFetch;
}}

// --- ai_stylist.js matchOutfitPhoto + router /api/match-outfit-photo ---
const matchWardrobe = [
  {{ id: "top-1", name: "Navy Knit", category: "tops", primary_color: "Classic Navy", primary_hex: "#1E3A5F", formality: 2 }},
  {{ id: "bot-1", name: "Charcoal Pants", category: "bottoms", primary_color: "Charcoal", primary_hex: "#3F3F46", formality: 3 }},
  {{ id: "out-1", name: "Black Coat", category: "outerwear", primary_color: "Black", primary_hex: "#18181B", formality: 4 }},
];
const matchEmptyResp = await onRequest({{
  request: new Request("https://example.test/api/match-outfit-photo", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
    body: JSON.stringify({{ image_data: "", wardrobe: matchWardrobe }}),
  }}),
  env: TEST_ENV,
}});
assert.equal(matchEmptyResp.status, 400);

// Strict key isolation: ONLY GEMINI_PAID_API_KEY set -> router runs local-color-match without calling fetch
const origMatchFetch = globalThis.fetch;
try {{
  globalThis.fetch = async () => {{ throw new Error("fetch must NOT be called with only GEMINI_PAID_API_KEY"); }};
  const matchIsoResp = await onRequest({{
    request: new Request("https://example.test/api/match-outfit-photo", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{
        image_data: "{TINY_DATA_URL}",
        wardrobe: matchWardrobe,
        color_bands: {{ top_hex: "#213B5E", outerwear_hex: "#FF6B00", bottom_hex: "#3E3E44" }},
      }}),
    }}),
    env: {{ ...TEST_ENV, GEMINI_PAID_API_KEY: "PAID-ONLY-NO-FREE" }},
  }});
  assert.equal(matchIsoResp.status, 200);
  const matchIsoJson = await matchIsoResp.json();
  assert.equal(matchIsoJson.source, "local-color-match");
  assert.deepEqual(matchIsoJson.matched_items.map((m) => m.item_id), ["top-1", "bot-1"]);
  assert.equal(matchIsoJson.unmatched_items.length, 1);
  assert.equal(matchIsoJson.unmatched_items[0].role, "outerwear");
  assert.equal(matchIsoJson.formality_estimate, "semi_formal");

  // AI hallucination filtering, deduplication & clamping in matchOutfitPhoto
  globalThis.fetch = async () => new Response(JSON.stringify({{
    candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{
      outfit_name: "AI Matched Look",
      formality_estimate: "smart casual",
      detected_colors: [{{ name: "White", hex: "#fff" }}, {{ name: "Dup", hex: "#FFFFFF" }}],
      matched_items: [
        {{ item_id: "top-1", role: "top", confidence: 1.7, reason: "Exact" }},
        {{ item_id: "top-1", role: "top", confidence: 0.3, reason: "Dup" }},
        {{ item_id: "ghost-id", role: "shoes", confidence: 0.9, reason: "Hallucinated" }},
        {{ item_id: "bot-1", role: "bottom", confidence: -0.2, reason: "Clamp low" }},
        {{ item_id: "out-1", role: "outerwear", confidence: "", reason: "Empty string defaults 0.7" }},
      ],
      unmatched_items: [{{ role: "shoes", description: "Tan loafers", color: "Tan", category: "invalid" }}],
    }}) }}] }} }}],
  }}), {{ status: 200 }});

  const aiMatch = await ai.matchOutfitPhoto({{
    imageData: "{TINY_DATA_URL}",
    wardrobe: matchWardrobe,
    geminiApiKey: "test-free-key",
  }});
  assert.equal(aiMatch.source, "gemini");
  assert.equal(aiMatch.formality_estimate, "semi_formal");
  assert.deepEqual(aiMatch.detected_colors, [{{ name: "White", hex: "#FFFFFF" }}]);
  assert.deepEqual(aiMatch.matched_items.map((m) => [m.item_id, m.confidence]), [["top-1", 1], ["bot-1", 0], ["out-1", 0.7]]);
  assert.equal(aiMatch.unmatched_items[0].category, "tops");
}} finally {{
  globalThis.fetch = origMatchFetch;
}}

// --- ai_stylist.js shopFitCheck + fetchProductFromUrl + router /api/shop-fit-check ---
const shopBaseWardrobe = [
  {{ id: "bot-c", name: "Charcoal Trousers", category: "bottoms", subcategory: "Tailored Trousers", primary_color: "Charcoal", primary_hex: "#3F3F46", formality: 3, seasons: ["spring", "fall", "winter"], temp_min_f: 40, temp_max_f: 78 }},
  {{ id: "shoe-w", name: "White Sneakers", category: "shoes", subcategory: "Low-Top Sneakers", primary_color: "White", primary_hex: "#F5F5F4", formality: 2, seasons: ["spring", "summer", "fall"], temp_min_f: 45, temp_max_f: 88 }},
  {{ id: "out-c", name: "Camel Overcoat", category: "outerwear", subcategory: "Overcoat", primary_color: "Camel", primary_hex: "#C19A6B", formality: 3, seasons: ["fall", "winter"], temp_min_f: 30, temp_max_f: 68 }},
];
const shopDupWardrobe = [
  {{ id: "top-dup", name: "Navy Crewneck Sweater", category: "tops", subcategory: "Crewneck Sweater", primary_color: "Classic Navy", primary_hex: "#1E3A5F", formality: 2, seasons: ["spring", "fall", "winter"], temp_min_f: 40, temp_max_f: 75 }},
  ...shopBaseWardrobe,
];

const sfcNoDup = await ai.shopFitCheck({{
  imageData: "{TINY_DATA_URL}",
  filename: "navy_crewneck_sweater.png",
  dominantHex: "#1E3A5F",
  wardrobe: shopBaseWardrobe,
  tempF: 60,
}});
assert.equal(sfcNoDup.ai_source, "local-smart-scan");
assert.equal(sfcNoDup.similar_owned_items.length, 0);
assert.ok(sfcNoDup.outfits.length >= 1);
assert.ok(sfcNoDup.outfits.every((o) => o.item_ids.includes("__shop_candidate__")));

const sfcDup = await ai.shopFitCheck({{
  imageData: "{TINY_DATA_URL}",
  filename: "navy_crewneck_sweater.png",
  dominantHex: "#1E3A5F",
  wardrobe: shopDupWardrobe,
  tempF: 60,
}});
assert.deepEqual(sfcDup.similar_owned_items.map((x) => x.id), ["top-dup"]);
assert.match(sfcDup.verdict.overlap_warning, /Possible duplicate/);
assert.equal(sfcNoDup.verdict.score - sfcDup.verdict.score, 6);

const sfcOverride = await ai.shopFitCheck({{
  wardrobe: shopDupWardrobe,
  candidateOverride: {{ name: "Navy Crewneck Sweater", category: "tops", subcategory: "Crewneck Sweater", primary_hex: "#1E3A5F" }},
  tempF: 60,
}});
assert.equal(sfcOverride.ai_source, "override");
assert.deepEqual(sfcOverride.similar_owned_items.map((x) => x.id), ["top-dup"]);

// SSRF rejections in fetchProductFromUrl & POST /api/shop-fit-check
const jsSsrfUrls = [
  "http://127.0.0.1/x",
  "http://localhost:8080",
  "http://169.254.169.254/latest",
  "http://192.168.1.1/item",
  "file:///etc/passwd",
  "ftp://example.com",
  "https://user:pass@example.com/item",
];
const origShopFetch = globalThis.fetch;
try {{
  globalThis.fetch = async () => {{ throw new Error("fetch must NOT be called for SSRF or paid-only isolation"); }};
  for (const badUrl of jsSsrfUrls) {{
    const fRes = await ai.fetchProductFromUrl(badUrl);
    assert.equal(fRes.invalid_url, true, "Expected invalid_url for " + badUrl);
    assert.equal(fRes.ok, false);
    const rBad = await onRequest({{
      request: new Request("https://example.test/api/shop-fit-check", {{
        method: "POST",
        headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
        body: JSON.stringify({{ product_url: badUrl, wardrobe: shopBaseWardrobe }}),
      }}),
      env: TEST_ENV,
    }});
    assert.equal(rBad.status, 400, "Expected 400 for " + badUrl);
  }}

  // Router candidate_override returns 200 override with zero fetch
  const rOverride = await onRequest({{
    request: new Request("https://example.test/api/shop-fit-check", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{
        wardrobe: shopDupWardrobe,
        candidate_override: {{ name: "Navy Crewneck Sweater", category: "tops", subcategory: "Crewneck Sweater", primary_hex: "#1E3A5F" }},
      }}),
    }}),
    env: {{ ...TEST_ENV, GEMINI_FREE_API_KEY: "FREE-KEY-NOT-USED" }},
  }});
  assert.equal(rOverride.status, 200);
  const rOverrideJson = await rOverride.json();
  assert.equal(rOverrideJson.ai_source, "override");

  // Strict GEMINI_PAID_API_KEY isolation on POST /api/shop-fit-check
  const rIso = await onRequest({{
    request: new Request("https://example.test/api/shop-fit-check", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{
        image_data: "{TINY_DATA_URL}",
        filename: "navy_sweater.png",
        dominant_hex: "#1E3A5F",
        wardrobe: shopBaseWardrobe,
      }}),
    }}),
    env: {{ ...TEST_ENV, GEMINI_PAID_API_KEY: "PAID-ONLY-NO-FREE" }},
  }});
  assert.equal(rIso.status, 200);
  const rIsoJson = await rIso.json();
  assert.equal(rIsoJson.ai_source, "local-smart-scan");

  // Mocked product_url JSON-LD @graph + relative image download
  const prodLd = JSON.stringify({{
    "@context": "https://schema.org",
    "@graph": [
      {{ "@type": "WebSite", name: "Store" }},
      {{
        "@type": "Product",
        name: "Merino Navy Crewneck Sweater",
        brand: {{ "@type": "Brand", name: "North Loom" }},
        color: "Navy",
        description: "Soft merino wool knit sweater.",
        image: "/images/merino-navy.png",
        offers: {{ "@type": "Offer", price: "128.00", priceCurrency: "USD" }},
      }},
    ],
  }});
  const prodHtml = `<html><head><script type="application/ld+json">${{prodLd}}</script></head><body></body></html>`;
  const pngRaw = Uint8Array.from(atob("{TINY_PNG_B64}"), (c) => c.charCodeAt(0));
  const shopCalls = [];
  globalThis.fetch = async (url) => {{
    const u = String(url);
    shopCalls.push(u);
    if (u === "https://shop.example.test/products/navy-sweater") {{
      return new Response(prodHtml, {{ status: 200, headers: {{ "Content-Type": "text/html; charset=utf-8" }} }});
    }}
    if (u === "https://shop.example.test/images/merino-navy.png") {{
      return new Response(pngRaw, {{ status: 200, headers: {{ "Content-Type": "image/png" }} }});
    }}
    if (u === "https://shop.example.test/blocked-403") {{
      return new Response("Forbidden", {{ status: 403, headers: {{ "Content-Type": "text/html" }} }});
    }}
    if (u === "https://shop.example.test/blocked-captcha") {{
      return new Response("<html><body>cf-challenge captcha verify you are human</body></html>", {{ status: 200, headers: {{ "Content-Type": "text/html" }} }});
    }}
    throw new Error("Unexpected URL: " + u);
  }};

  const rUrl = await onRequest({{
    request: new Request("https://example.test/api/shop-fit-check", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ product_url: "https://shop.example.test/products/navy-sweater", wardrobe: shopBaseWardrobe, temp_f: 60 }}),
    }}),
    env: TEST_ENV,
  }});
  assert.equal(rUrl.status, 200);
  const rUrlJson = await rUrl.json();
  assert.deepEqual(shopCalls, [
    "https://shop.example.test/products/navy-sweater",
    "https://shop.example.test/images/merino-navy.png",
  ]);
  assert.equal(rUrlJson.product_meta.title, "Merino Navy Crewneck Sweater");
  assert.equal(rUrlJson.product_meta.brand, "North Loom");
  assert.equal(rUrlJson.product_meta.price, "$128.00");
  assert.equal(rUrlJson.product_meta.image_data, "{TINY_DATA_URL}");
  assert.equal(rUrlJson.candidate.brand, "North Loom");
  assert.ok(rUrlJson.outfits.length >= 1);

  const b403 = await ai.fetchProductFromUrl("https://shop.example.test/blocked-403");
  assert.equal(b403.blocked_by_store, true);
  const bCap = await ai.fetchProductFromUrl("https://shop.example.test/blocked-captcha");
  assert.equal(bCap.blocked_by_store, true);
}} finally {{
  globalThis.fetch = origShopFetch;
}}

// --- Zero-cost Gemini key ping via POST /api/ai/check-features (zero_cost: true) ---
const zFree = "CF-SECRET-FREE-PING-111";
const zPaid = "CF-SECRET-PAID-PING-999";
const origZeroFetch = globalThis.fetch;
try {{
  const zeroCalls = [];
  globalThis.fetch = async (url, init = {{}}) => {{
    const method = String(init.method || "GET").toUpperCase();
    const u = String(url);
    zeroCalls.push({{ method, url: u, key: init.headers?.["x-goog-api-key"] || "" }});
    assert.equal(method, "GET");
    assert.equal(u, "https://generativelanguage.googleapis.com/v1beta/models");
    return new Response(JSON.stringify({{
      models: [
        {{ name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] }},
        {{ name: "models/gemini-3.1-flash-lite-image", supportedGenerationMethods: ["generateContent"] }},
      ],
    }}), {{ status: 200 }});
  }};

  const zResp = await onRequest({{
    request: new Request("https://example.test/api/ai/check-features", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ provider: "gemini", use_owner_key: true, zero_cost: true }}),
    }}),
    env: {{ ...TEST_ENV, GEMINI_FREE_API_KEY: zFree, GEMINI_PAID_API_KEY: zPaid }},
  }});
  assert.equal(zResp.status, 200);
  const zText = await zResp.text();
  assert.ok(!zText.includes(zFree));
  assert.ok(!zText.includes(zPaid));
  const zJson = JSON.parse(zText);
  assert.equal(zeroCalls.length, 2);
  assert.equal(zJson.valid, true);
  assert.equal(zJson.zero_cost, true);
  assert.equal(zJson.split_keys, true);
  assert.equal(zJson.using_owner_key, true);
  assert.equal(zJson.free_vision_key.valid, true);
  assert.equal(zJson.paid_image_key.valid, true);
  assert.equal(zJson.free_vision_key.flash_model, "gemini-3.5-flash-lite");
  assert.equal(zJson.paid_image_key.image_model, "gemini-3.1-flash-lite-image");

  // Error echoing raw keys must redact them cleanly
  globalThis.fetch = async (url, init = {{}}) => {{
    assert.equal(String(init.method || "GET").toUpperCase(), "GET");
    const k = init.headers?.["x-goog-api-key"] || "";
    return new Response(JSON.stringify({{ error: {{ message: `Upstream rejected value ${{k}}` }} }}), {{ status: 400 }});
  }};
  const zErrResp = await onRequest({{
    request: new Request("https://example.test/api/ai/check-features", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ provider: "gemini", use_owner_key: true, zero_cost: true }}),
    }}),
    env: {{ ...TEST_ENV, GEMINI_FREE_API_KEY: zFree, GEMINI_PAID_API_KEY: zPaid }},
  }});
  assert.equal(zErrResp.status, 400);
  const zErrText = await zErrResp.text();
  assert.ok(!zErrText.includes(zFree));
  assert.ok(!zErrText.includes(zPaid));
  const zErrJson = JSON.parse(zErrText);
  assert.equal(zErrJson.valid, false);
  assert.equal(zErrJson.zero_cost, true);
  assert.match(zErrJson.free_vision_key.error, /\[REDACTED\]/);
  assert.match(zErrJson.paid_image_key.error, /\[REDACTED\]/);

  // Unconfigured Gemini keys -> 400 with zero fetch
  globalThis.fetch = async () => {{ throw new Error("fetch must NOT be called when unconfigured"); }};
  const zNoneResp = await onRequest({{
    request: new Request("https://example.test/api/ai/check-features", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ provider: "gemini", use_owner_key: true, zero_cost: true }}),
    }}),
    env: TEST_ENV,
  }});
  assert.equal(zNoneResp.status, 400);
  const zNoneJson = await zNoneResp.json();
  assert.equal(zNoneJson.valid, false);
  assert.equal(zNoneJson.zero_cost, true);
  assert.equal(zNoneJson.free_vision_key.configured, false);
  assert.equal(zNoneJson.paid_image_key.configured, false);
}} finally {{
  globalThis.fetch = origZeroFetch;
}}

// --- ai_stylist.js photo quality score fields parity ---
const origQualFetch = globalThis.fetch;
try {{
  let capturedScanPrompt = "";
  let nextScanPayload = {{}};
  globalThis.fetch = async (_url, init = {{}}) => {{
    const bodyObj = JSON.parse(String(init.body || "{{}}"));
    const parts = bodyObj?.contents?.[0]?.parts || [];
    const textPart = parts.find((p) => typeof p.text === "string");
    if (textPart) capturedScanPrompt = textPart.text;
    return new Response(JSON.stringify({{
      candidates: [{{ content: {{ parts: [{{ text: JSON.stringify(nextScanPayload) }}] }} }}],
    }}), {{ status: 200 }});
  }};

  // 1) Valid pass-through + prompt schema check (no local heuristic anchoring)
  nextScanPayload = {{
    quality_ok: true,
    name: "Navy Overshirt",
    category: "tops",
    subcategory: "Button-Down Shirt",
    front_photo_quality_pct: 62,
    photo_quality_tip: "  Lay flat in brighter daylight.  ",
    recommend_back_photo: true,
  }};
  const qValid = await ai.analyzeGarment({{
    imageB64: "{TINY_PNG_B64}",
    geminiApiKey: "test-key",
    dominantHex: "#1E3A5F",
    extractedHexes: ["#1E3A5F", "#F5F0E6"],
  }});
  assert.ok(capturedScanPrompt.includes('"front_photo_quality_pct":'));
  assert.ok(capturedScanPrompt.includes('"photo_quality_tip":'));
  assert.ok(capturedScanPrompt.includes('"recommend_back_photo":'));
  assert.ok(!capturedScanPrompt.includes("#1E3A5F"));
  assert.ok(!capturedScanPrompt.includes("#F5F0E6"));
  assert.ok(!capturedScanPrompt.includes("local_score"));
  assert.ok(!capturedScanPrompt.includes("heuristic"));
  assert.equal(qValid.front_photo_quality_pct, 62);
  assert.equal(qValid.photo_quality_tip, "Lay flat in brighter daylight.");
  assert.equal(qValid.recommend_back_photo, true);

  // 2) Clamping, 140-char tip cap, and non-numeric/bool/non-finite handling
  nextScanPayload = {{
    quality_ok: true,
    category: "tops",
    front_photo_quality_pct: 145,
    photo_quality_tip: "x".repeat(180),
    recommend_back_photo: true,
  }};
  const qHigh = await ai.analyzeGarment({{ imageB64: "{TINY_PNG_B64}", geminiApiKey: "test-key" }});
  assert.equal(qHigh.front_photo_quality_pct, 100);
  assert.equal(qHigh.photo_quality_tip.length, 140);
  assert.equal(qHigh.recommend_back_photo, true);

  nextScanPayload = {{
    quality_ok: true,
    category: "tops",
    front_photo_quality_pct: -12,
    photo_quality_tip: null,
    recommend_back_photo: false,
  }};
  const qLow = await ai.analyzeGarment({{ imageB64: "{TINY_PNG_B64}", geminiApiKey: "test-key" }});
  assert.equal(qLow.front_photo_quality_pct, 0);
  assert.equal(qLow.photo_quality_tip, "");
  assert.equal(qLow.recommend_back_photo, false);

  for (const badPct of ["85", true, false, null]) {{
    nextScanPayload = {{
      quality_ok: true,
      category: "tops",
      front_photo_quality_pct: badPct,
    }};
    const qBad = await ai.analyzeGarment({{ imageB64: "{TINY_PNG_B64}", geminiApiKey: "test-key" }});
    assert.equal(qBad.front_photo_quality_pct, null);
    assert.equal(qBad.photo_quality_tip, "");
    assert.equal(qBad.recommend_back_photo, false);
  }}

  // 3) recommend_back_photo forced false for shoes, accessories, and when back photo supplied
  for (const cat of ["shoes", "accessories"]) {{
    nextScanPayload = {{
      quality_ok: true,
      category: cat,
      front_photo_quality_pct: 50,
      photo_quality_tip: "Move closer.",
      recommend_back_photo: true,
    }};
    const qCat = await ai.analyzeGarment({{ imageB64: "{TINY_PNG_B64}", geminiApiKey: "test-key" }});
    assert.equal(qCat.category, cat);
    assert.equal(qCat.recommend_back_photo, false);
  }}

  nextScanPayload = {{
    quality_ok: true,
    category: "tops",
    front_photo_quality_pct: 55,
    photo_quality_tip: "Good angle.",
    recommend_back_photo: true,
  }};
  const qWithBack = await ai.analyzeGarment({{
    imageB64: "{TINY_PNG_B64}",
    backImageB64: "{TINY_PNG_B64}",
    geminiApiKey: "test-key",
  }});
  assert.equal(qWithBack.recommend_back_photo, false);

  // 4) Local fallback returns null / "" / false
  globalThis.fetch = async () => {{ throw new Error("fetch must NOT be called for local scan"); }};
  const qLocal = await ai.analyzeGarment({{
    imageB64: "{TINY_PNG_B64}",
    filename: "navy_tee.png",
    dominantHex: "#1E3A5F",
  }});
  assert.equal(qLocal.ai_source, "local-smart-scan");
  assert.equal(qLocal.front_photo_quality_pct, null);
  assert.equal(qLocal.photo_quality_tip, "");
  assert.equal(qLocal.recommend_back_photo, false);
}} finally {{
  globalThis.fetch = origQualFetch;
}}

console.log("JS_PARITY_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"Node parity failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("JS_PARITY_OK", proc.stdout)

    def test_kv_put_429_retry_and_non_fatal_fallback(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        quota_uri = (ROOT / "functions" / "_lib" / "quota.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{ recordUserUsage, resetQuotaStore }} from {json.dumps(quota_uri)};

resetQuotaStore();
let attempts = 0;
const flakyKv = {{
  async get() {{ return null; }},
  async put() {{
    attempts += 1;
    throw new Error("KV PUT failed: 429 Too Many Requests");
  }},
}};
const env = {{ USAGE_QUOTA_KV: flakyKv }};
const access = {{ tier: 3, role: "admin", features: {{ unlimited_ai: true, owner_ai_key: true }} }};
const usage = await recordUserUsage("admin@example.test", access, {{ scansDelta: 1 }}, env);
assert.equal(attempts, 2, "Should retry KV 429 once before graceful fallback");
assert.equal(usage.scans_used, 1, "In-memory counter should still reflect completed scan");
console.log("KV_429_RESILIENCE_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"KV 429 test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("KV_429_RESILIENCE_OK", proc.stdout)

    def test_cold_night_holiday_party_excludes_shorts_and_rotates_outfits(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        js_url = (ROOT / "functions" / "_lib" / "ai_stylist.js").as_uri()
        router_url = (ROOT / "functions" / "api" / "[[path]].js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{ recommendOutfits }} from {json.dumps(js_url)};
import {{ onRequest }} from {json.dumps(router_url)};

const wardrobe = [];
for (let i = 1; i <= 12; i++) {{
  wardrobe.push({{
    id: `short-${{i}}`,
    name: `Chino Shorts #${{i}}`,
    category: "bottoms",
    subcategory: "Shorts",
    primary_color: i % 2 === 0 ? "Khaki" : "Classic Navy",
    primary_hex: i % 2 === 0 ? "#C3B091" : "#1E3A5F",
    fabric: "Cotton",
    fit: "Regular",
    formality: 2,
    seasons: ["summer"],
    temp_min_f: 68,
    temp_max_f: 95,
    style_tags: ["casual", "everyday"],
    weather_tags: ["breathable"],
  }});
}}
wardrobe.push(
  {{ id: "pant-1", name: "Charcoal Wool Trousers", category: "bottoms", subcategory: "Tailored Trousers", primary_color: "Charcoal", primary_hex: "#3F3F46", fabric: "Wool", fit: "Straight", formality: 4, seasons: ["fall", "winter"], temp_min_f: 30, temp_max_f: 68, style_tags: ["classic", "smart", "elevated"], weather_tags: ["layerable"] }},
  {{ id: "pant-2", name: "Dark Indigo Straight Jeans", category: "bottoms", subcategory: "Straight Jeans", primary_color: "Classic Navy", primary_hex: "#1E3A5F", fabric: "Denim", fit: "Straight", formality: 3, seasons: ["spring", "fall", "winter"], temp_min_f: 35, temp_max_f: 76, style_tags: ["classic", "smart"], weather_tags: ["layerable"] }},
  {{ id: "pant-3", name: "Espresso Corduroy Chinos", category: "bottoms", subcategory: "Chinos", primary_color: "Espresso", primary_hex: "#3D2B1F", fabric: "Corduroy", fit: "Straight", formality: 3, seasons: ["fall", "winter"], temp_min_f: 32, temp_max_f: 70, style_tags: ["classic", "cozy"], weather_tags: ["warm"] }},
  {{ id: "pant-4", name: "Black Slim Trousers", category: "bottoms", subcategory: "Tailored Trousers", primary_color: "Obsidian Black", primary_hex: "#18181B", fabric: "Wool", fit: "Straight", formality: 4, seasons: ["fall", "winter", "spring"], temp_min_f: 32, temp_max_f: 72, style_tags: ["classic", "smart", "elevated"], weather_tags: [] }},
  {{ id: "tank-1", name: "Ribbed Tank #1", category: "tops", subcategory: "Tank / Camisole", primary_color: "Crisp White", primary_hex: "#FAFAFA", fabric: "Cotton", fit: "Slim", formality: 1, seasons: ["summer"], temp_min_f: 70, temp_max_f: 98, style_tags: ["casual"], weather_tags: ["breathable"] }},
  {{ id: "top-1", name: "Ivory Merino Sweater", category: "tops", subcategory: "Crewneck Sweater", primary_color: "Ivory", primary_hex: "#F5F0E6", fabric: "Wool", fit: "Relaxed", formality: 3, seasons: ["fall", "winter"], temp_min_f: 35, temp_max_f: 68, style_tags: ["classic", "smart", "cozy"], weather_tags: ["warm"] }},
  {{ id: "top-2", name: "Forest Cashmere Knit", category: "tops", subcategory: "Knit Top", primary_color: "Forest Green", primary_hex: "#1B4332", fabric: "Cashmere", fit: "Relaxed", formality: 4, seasons: ["fall", "winter"], temp_min_f: 35, temp_max_f: 68, style_tags: ["classic", "elevated"], weather_tags: ["warm"] }},
  {{ id: "top-3", name: "Burgundy Oxford Button-Up", category: "tops", subcategory: "Button-Up Shirt", primary_color: "Burgundy", primary_hex: "#6B1D2F", fabric: "Cotton", fit: "Relaxed", formality: 4, seasons: ["fall", "winter"], temp_min_f: 35, temp_max_f: 68, style_tags: ["classic", "smart"], weather_tags: [] }},
  {{ id: "top-4", name: "Navy Flannel Overshirt", category: "tops", subcategory: "Button-Up Shirt", primary_color: "Midnight Navy", primary_hex: "#1E293B", fabric: "Flannel", fit: "Relaxed", formality: 3, seasons: ["fall", "winter"], temp_min_f: 35, temp_max_f: 68, style_tags: ["classic", "cozy"], weather_tags: ["warm"] }},
  {{ id: "out-1", name: "Camel Wool Overcoat", category: "outerwear", subcategory: "Overcoat", primary_color: "Camel", primary_hex: "#C19A6B", fabric: "Wool", fit: "Tailored", formality: 4, seasons: ["fall", "winter"], temp_min_f: 25, temp_max_f: 60, style_tags: ["elevated", "classic", "layered"], weather_tags: ["windproof", "warm"] }},
  {{ id: "sand-1", name: "Leather Slides", category: "shoes", subcategory: "Sandals / Slides", primary_color: "Black", primary_hex: "#18181B", fabric: "Leather", fit: "Regular", formality: 1, seasons: ["summer"], temp_min_f: 68, temp_max_f: 98, style_tags: ["casual"], weather_tags: ["breathable"] }},
  {{ id: "shoe-1", name: "Dark Brown Chelsea Boots", category: "shoes", subcategory: "Chelsea Boots", primary_color: "Chocolate", primary_hex: "#5C3A21", fabric: "Leather", fit: "Regular", formality: 4, seasons: ["fall", "winter"], temp_min_f: 25, temp_max_f: 72, style_tags: ["classic", "elevated"], weather_tags: ["water-resistant"] }},
);

const isShort = (i) => i.id.startsWith("short-");
const cold = await recommendOutfits({{
  wardrobe,
  occasion: "Christmas party with the family",
  tempF: 50,
  condition: "windy",
  timeOfDay: "night",
  limit: 3,
}});
assert.equal(cold.outfits.length, 3);
assert.equal(cold.cycled_all, false);
for (const o of cold.outfits) {{
  assert.ok(!o.items.some(isShort), "No shorts allowed at 50F windy night Christmas party");
  assert.ok(!o.items.some((i) => i.id === "sand-1"), "No sandals allowed");
  assert.ok(!o.items.some((i) => i.id === "tank-1"), "No tanks allowed");
  assert.ok(o.items.some((i) => i.category === "outerwear"), "Expected outerwear");
  assert.ok(o.swap_options.bottoms.length >= 12, "Expected >= 12 bottom swap options");
  assert.ok(o.swap_options.bottoms[0].id.startsWith("pant-"), "Pants must be ranked first in swap_options");
}}

const firstSigs = cold.outfits.map((o) => o.core_signature);
const mildXmas = await recommendOutfits({{ wardrobe, occasion: "Christmas party", tempF: 68, condition: "sunny", limit: 3 }});
for (const o of mildXmas.outfits) {{
  assert.ok(!o.items.some(isShort), "Christmas party excludes shorts even at mild 68F");
}}

// Cloudflare router forward + graceful fallback on Gemini HTTP 503
const origFetch = globalThis.fetch;
try {{
  globalThis.fetch = async () => new Response(JSON.stringify({{ error: {{ message: "model overloaded" }} }}), {{ status: 503 }});
  const resp = await onRequest({{
    request: new Request("https://example.test/api/recommend", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Tanuki-User-Email": "guest@local.browser" }},
      body: JSON.stringify({{
        wardrobe,
        occasion: "Christmas party with the family",
        temp_f: "50.4",
        condition: "windy",
        time_of_day: "night",
        limit: 3,
        exclude_signatures: firstSigs,
        gemini_api_key: "TEST-503-FALLBACK",
      }}),
    }}),
    env: {{}},
  }});
  assert.equal(resp.status, 200);
  const body = await resp.json();
  assert.equal(body.outfits.length, 3);
  assert.ok(body.outfits.every((o) => !firstSigs.includes(o.core_signature)));
  assert.ok(body.outfits.every((o) => !o.items.some(isShort)));
}} finally {{
  globalThis.fetch = origFetch;
}}

const hot = await recommendOutfits({{ wardrobe, occasion: "casual weekend hangout", tempF: 86, condition: "sunny", limit: 3 }});
assert.ok(hot.outfits.some((o) => o.items.some(isShort)), "Shorts should still be allowed in hot 86F casual");
assert.ok(!hot.outfits.some((o) => o.items.some((i) => i.category === "outerwear")), "No outerwear at 86F sunny");
console.log("CF_COLD_HOLIDAY_STYLIST_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"CF cold holiday stylist failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("CF_COLD_HOLIDAY_STYLIST_OK", proc.stdout)

    def test_two_top_base_midlayer_layering_parity(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        js_url = (ROOT / "functions" / "_lib" / "ai_stylist.js").as_uri()
        outfits_url = (ROOT / "functions" / "_lib" / "stylist" / "outfits.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{ recommendOutfits }} from {json.dumps(js_url)};
import {{ inferTopLayerRole }} from {json.dumps(outfits_url)};

assert.equal(inferTopLayerRole({{ category: "bottoms", name: "Sweater Pants" }}), "");
assert.equal(inferTopLayerRole({{ category: "tops", name: "White Tee", subcategory: "T-Shirt" }}), "base");
assert.equal(inferTopLayerRole({{ category: "tops", name: "Cashmere Crew", subcategory: "Crewneck Sweater" }}), "midlayer");
assert.equal(inferTopLayerRole({{ category: "tops", name: "Blue Oxford", subcategory: "Button-Up Shirt" }}), "both");
assert.equal(inferTopLayerRole({{ category: "tops", name: "Heavy Cardigan", layer_role: "solo" }}), "solo");

const tee = {{ id: "tee-1", category: "tops", name: "Crisp White Crewneck T-Shirt", subcategory: "T-Shirt", primary_color: "Crisp White", primary_hex: "#FAFAFA", fabric: "Cotton", fit: "Regular", formality: 2, seasons: ["spring", "summer", "fall", "winter"], temp_min_f: 45, temp_max_f: 92, style_tags: ["classic", "everyday"], weather_tags: ["breathable"] }};
const sweater = {{ id: "sw-1", category: "tops", name: "Forest Cashmere Sweater", subcategory: "Crewneck Sweater", primary_color: "Forest Green", primary_hex: "#1B4332", fabric: "Cashmere", fit: "Relaxed", formality: 4, seasons: ["fall", "winter"], temp_min_f: 32, temp_max_f: 66, style_tags: ["classic", "cozy", "elevated"], weather_tags: ["warm"] }};
const cardigan = {{ id: "sw-2", category: "tops", name: "Charcoal Merino Cardigan", subcategory: "Cardigan", primary_color: "Charcoal", primary_hex: "#3F3F46", fabric: "Wool", fit: "Relaxed", formality: 3, seasons: ["fall", "winter"], temp_min_f: 35, temp_max_f: 68, style_tags: ["classic", "layered", "cozy"], weather_tags: ["warm"] }};
const soloTop = {{ ...sweater, id: "solo-1", name: "Burgundy Solo Sweater", layer_role: "solo" }};
const wardrobe = [
  tee,
  sweater,
  cardigan,
  soloTop,
  {{ id: "short-1", category: "bottoms", name: "Khaki Shorts", subcategory: "Shorts", primary_color: "Khaki", primary_hex: "#C3B091", fabric: "Cotton", fit: "Regular", formality: 2, seasons: ["summer"], temp_min_f: 68, temp_max_f: 95, style_tags: ["casual"], weather_tags: ["breathable"] }},
  {{ id: "pant-1", category: "bottoms", name: "Charcoal Wool Trousers", subcategory: "Tailored Trousers", primary_color: "Charcoal", primary_hex: "#3F3F46", fabric: "Wool", fit: "Straight", formality: 4, seasons: ["fall", "winter"], temp_min_f: 30, temp_max_f: 68, style_tags: ["classic", "smart", "elevated"], weather_tags: [] }},
  {{ id: "pant-2", category: "bottoms", name: "Espresso Corduroy Chinos", subcategory: "Chinos", primary_color: "Espresso", primary_hex: "#3D2B1F", fabric: "Corduroy", fit: "Straight", formality: 3, seasons: ["fall", "winter"], temp_min_f: 32, temp_max_f: 70, style_tags: ["classic", "cozy"], weather_tags: ["warm"] }},
  {{ id: "out-1", category: "outerwear", name: "Camel Wool Overcoat", subcategory: "Overcoat", primary_color: "Camel", primary_hex: "#C19A6B", fabric: "Wool", fit: "Tailored", formality: 4, seasons: ["fall", "winter"], temp_min_f: 25, temp_max_f: 60, style_tags: ["elevated", "classic", "layered"], weather_tags: ["windproof", "warm"] }},
  {{ id: "shoe-1", category: "shoes", name: "Dark Brown Chelsea Boots", subcategory: "Chelsea Boots", primary_color: "Chocolate", primary_hex: "#5C3A21", fabric: "Leather", fit: "Regular", formality: 4, seasons: ["fall", "winter"], temp_min_f: 25, temp_max_f: 72, style_tags: ["classic", "elevated"], weather_tags: ["water-resistant"] }},
];

const cold = await recommendOutfits({{
  wardrobe,
  occasion: "Christmas party with the family",
  tempF: 50,
  condition: "windy",
  timeOfDay: "night",
  limit: 3,
}});
const layered = cold.outfits.filter((o) => Object.keys(o.layer_roles || {{}}).length === 2);
assert.ok(layered.length >= 1, "Expected >= 1 layered two-top outfit in CF cold holiday styling");
for (const o of cold.outfits) {{
  assert.ok(!o.items.some((i) => i.id === "short-1"), "No shorts allowed");
  const topsIn = o.items.filter((i) => i.category === "tops");
  if (topsIn.length === 2) {{
    assert.equal(o.layer_roles[topsIn[0].id], "base");
    assert.equal(o.layer_roles[topsIn[1].id], "midlayer");
    assert.ok(!topsIn.some((i) => i.id === "solo-1"), "Solo top must never double-layer");
  }}
}}

const hot = await recommendOutfits({{
  wardrobe,
  occasion: "casual weekend hangout",
  tempF: 86,
  condition: "sunny",
  limit: 3,
}});
for (const o of hot.outfits) {{
  assert.ok(o.items.filter((i) => i.category === "tops").length <= 1, "Hot 86F must not layer two tops");
  assert.deepEqual(o.layer_roles || {{}}, {{}});
}}
console.log("CF_TWO_TOP_LAYERING_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"CF two-top layering parity failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("CF_TWO_TOP_LAYERING_OK", proc.stdout)

    def test_stylist_formality_restyle_layer_priority_and_trends_parity(self) -> None:
        from app.stylist.constants import TREND_PROFILES as PY_TRENDS

        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        constants_url = (ROOT / "functions" / "_lib" / "stylist" / "constants.js").as_uri()
        outfits_url = (ROOT / "functions" / "_lib" / "stylist" / "outfits.js").as_uri()
        garment_url = (ROOT / "functions" / "_lib" / "stylist" / "garment.js").as_uri()
        router_url = (ROOT / "functions" / "api" / "[[path]].js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{ TREND_PROFILES }} from {json.dumps(constants_url)};
import {{ inferTopLayerRole, parseRefinementFeedback, recommendOutfits }} from {json.dumps(outfits_url)};
import {{ normalizeGarmentFields }} from {json.dumps(garment_url)};
import {{ onRequest }} from {json.dumps(router_url)};

// 1) Plain-English Style Vibes parity with Python
const pyTrends = {json.dumps(PY_TRENDS)};
assert.deepEqual(Object.keys(TREND_PROFILES).sort(), Object.keys(pyTrends).sort());
for (const k of Object.keys(pyTrends)) {{
  assert.equal(TREND_PROFILES[k].label, pyTrends[k].label);
  assert.equal(TREND_PROFILES[k].description, pyTrends[k].description);
  assert.equal(TREND_PROFILES[k].tip, pyTrends[k].tip);
}}

// 2) layer_role precedence over legacy is_base_layer + jacket/coat -> midlayer + unknown -> solo
assert.equal(inferTopLayerRole({{ category: "tops", name: "Oxford", layer_role: "both", is_base_layer: false }}), "both");
assert.equal(inferTopLayerRole({{ category: "tops", name: "Tee", layer_role: "solo", is_base_layer: true }}), "solo");
assert.equal(inferTopLayerRole({{ category: "tops", name: "Legacy", is_base_layer: true }}), "base");
assert.equal(inferTopLayerRole({{ category: "tops", name: "Legacy", is_base_layer: false }}), "midlayer");
assert.equal(inferTopLayerRole({{ category: "tops", name: "Field Jacket", subcategory: "Jacket" }}), "midlayer");
assert.equal(inferTopLayerRole({{ category: "tops", name: "Mystery Garment XYZ" }}), "solo");
assert.equal(normalizeGarmentFields({{ category: "tops", name: "Flannel Shirt", layer_role: "both", is_base_layer: false }}).layer_role, "both");
assert.equal(normalizeGarmentFields({{ category: "tops", name: "Custom Top", is_base_layer: true }}).layer_role, "base");

// 3) parseRefinementFeedback + target_formality & restyle parity
const fb = parseRefinementFeedback("Too formal, no collared shirts, warmer layers, black");
assert.equal(fb.formality_delta, -1);
assert.equal(fb.avoid_collared, true);
assert.equal(fb.warmth_bias, 1);
assert.ok(fb.preferred_colors.includes("black"));

const wardrobe = [
  {{ id: "dress-1", category: "tops", name: "Crisp White Oxford Dress Shirt", subcategory: "Button-Up Shirt", primary_color: "White", primary_hex: "#FAFAFA", fabric: "Cotton", fit: "Tailored", formality: 4, seasons: ["spring", "summer", "fall", "winter"], temp_min_f: 45, temp_max_f: 85, style_tags: ["smart", "tailored"] }},
  {{ id: "casual-1", category: "tops", name: "Black Merino Crewneck Tee", subcategory: "T-Shirt", primary_color: "Black", primary_hex: "#18181B", fabric: "Merino", fit: "Relaxed", formality: 2, seasons: ["spring", "summer", "fall", "winter"], temp_min_f: 45, temp_max_f: 88, style_tags: ["minimal", "casual"] }},
  {{ id: "mid-1", category: "tops", name: "Charcoal Fleece Hoodie", subcategory: "Hoodie / Sweatshirt", primary_color: "Charcoal", primary_hex: "#3F3F46", fabric: "Fleece", fit: "Relaxed", formality: 1, seasons: ["fall", "winter"], temp_min_f: 35, temp_max_f: 68, style_tags: ["casual", "cozy"], weather_tags: ["insulated"] }},
  {{ id: "pants-1", category: "bottoms", name: "Black Straight Chinos", subcategory: "Chinos", primary_color: "Black", primary_hex: "#18181B", fabric: "Cotton", fit: "Straight", formality: 2, seasons: ["spring", "fall", "winter"], temp_min_f: 35, temp_max_f: 78, style_tags: ["minimal", "everyday"] }},
  {{ id: "shoe-1", category: "shoes", name: "White Low-Top Sneakers", subcategory: "Low-Top Sneakers", primary_color: "White", primary_hex: "#F5F5F5", fabric: "Leather", fit: "", formality: 2, seasons: ["spring", "summer", "fall", "winter"], temp_min_f: 35, temp_max_f: 90, style_tags: ["minimal", "casual"] }},
];

const rec = await recommendOutfits({{
  wardrobe,
  occasion: "Work / Office",
  tempF: 60,
  condition: "cloudy",
  targetFormality: 2,
  refinementFeedback: "Too formal, no collared shirts, warmer layers",
  limit: 1,
}});
assert.equal(rec.effective_formality, 1);
assert.ok(rec.applied_feedback.includes("no collared dress shirts"));
assert.ok(rec.applied_feedback.includes("warmer / layered"));
assert.ok(!rec.outfits[0].item_ids.includes("dress-1"));

const httpResp = await onRequest({{
  request: new Request("https://example.test/api/recommend", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json", "X-Tanuki-User-Email": "guest@local.browser" }},
    body: JSON.stringify({{
      wardrobe,
      occasion: "Work / Office",
      temp_f: 60,
      condition: "cloudy",
      target_formality: 2,
      refinement_feedback: "Too formal, no collared shirts",
      limit: 1,
    }}),
  }}),
  env: {{}},
}});
assert.equal(httpResp.status, 200);
const httpBody = await httpResp.json();
assert.equal(httpBody.effective_formality, 1);
assert.ok(!httpBody.outfits[0].item_ids.includes("dress-1"));
assert.equal(httpBody.selection_mode, "rules");

// 4) Direct AI Outfit Selection parity (full catalog, ID validation, cold shorts rejection, hybrid fill)
const aiOrigFetch = globalThis.fetch;
try {{
  let capturedPrompt = "";
  globalThis.fetch = async (_url, init = {{}}) => {{
    const bodyObj = JSON.parse(String(init.body || "{{}}"));
    capturedPrompt = bodyObj?.contents?.[0]?.parts?.[0]?.text || "";
    return new Response(JSON.stringify({{
      candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{
        outfits: [
          {{
            item_ids: ["mid-1", "casual-1", "pants-1", "shoe-1", "ghost-id"],
            base_top_id: "casual-1",
            midlayer_top_id: "mid-1",
            stylist_note: "AI picked charcoal fleece over black tee for cozy warmth.",
          }},
        ],
      }}) }}] }} }}],
    }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  }};
  const aiRec = await recommendOutfits({{
    wardrobe,
    occasion: "Casual Dinner",
    tempF: 48,
    condition: "windy",
    timeOfDay: "night",
    limit: 2,
    geminiApiKey: "cf-direct-ai-key",
  }});
  assert.ok(capturedPrompt.includes("DIRECTLY from the user's real wardrobe catalog"));
  assert.ok(capturedPrompt.includes("id=casual-1"));
  assert.equal(aiRec.ai_catalog_mode, "full");
  assert.equal(aiRec.ai_catalog_count, wardrobe.length);
  assert.equal(aiRec.selection_mode, "hybrid");
  assert.equal(aiRec.outfits[0].selection_source, "ai");
  assert.ok(!aiRec.outfits[0].item_ids.includes("ghost-id"));
  assert.deepEqual(aiRec.outfits[0].layer_roles, {{ "casual-1": "base", "mid-1": "midlayer" }});
  assert.equal(aiRec.outfits[1].selection_source, "rules");
}} finally {{
  globalThis.fetch = aiOrigFetch;
}}

// 5) Color harmony diversity + base-layer-required + StyleVibeDirective parity
const colorMod = await import({json.dumps((ROOT / "functions" / "_lib" / "color_utils.js").as_uri())});
const {{ isBaseCapableTop }} = await import({json.dumps(outfits_url)});
const earthHarm = colorMod.evaluatePaletteHarmony([
  {{ id: "e1", category: "tops", name: "Olive Shirt", primary_hex: "#556B2F" }},
  {{ id: "e2", category: "bottoms", name: "Sand Chinos", primary_hex: "#D6C5B3" }},
  {{ id: "e3", category: "shoes", name: "Espresso Boots", primary_hex: "#3D2B1F" }},
]);
assert.equal(earthHarm.harmony_type, "Warm Earth-Tone Palette");
assert.ok(!TREND_PROFILES["utility-earth"].preferred_colors.includes("black"));

const navyWarmHarm = colorMod.evaluatePaletteHarmony([
  {{ id: "n1", category: "tops", name: "Ivory Tee", primary_hex: "#F5F0E6" }},
  {{ id: "n2", category: "bottoms", name: "Navy Trousers", primary_hex: "#1E3A5F" }},
]);
assert.equal(navyWarmHarm.harmony_type, "Classic Navy & Warm Neutrals");

const crispMonoHarm = colorMod.evaluatePaletteHarmony([
  {{ id: "m1", category: "tops", name: "White Tee", primary_hex: "#FAFAFA" }},
  {{ id: "m2", category: "bottoms", name: "Black Trousers", primary_hex: "#18181B" }},
]);
assert.equal(crispMonoHarm.harmony_type, "Crisp Monochrome Contrast");

assert.equal(isBaseCapableTop({{ category: "tops", name: "Tee", layer_role: "base" }}), true);
assert.equal(isBaseCapableTop({{ category: "tops", name: "Overshirt", layer_role: "midlayer" }}), false);

const cfOrigFetch2 = globalThis.fetch;
try {{
  let earthPrompt = "";
  globalThis.fetch = async (_url, init = {{}}) => {{
    const bodyObj = JSON.parse(String(init.body || "{{}}"));
    earthPrompt = bodyObj?.contents?.[0]?.parts?.[0]?.text || "";
    return new Response(JSON.stringify({{
      candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{
        outfits: [{{ item_ids: ["mid-1", "pants-1", "shoe-1"], stylist_note: "Layered midlayer check." }}],
      }}) }}] }} }}],
    }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  }};
  const earthRec = await recommendOutfits({{
    wardrobe,
    occasion: "Outdoor Coffee",
    tempF: 58,
    trend: "utility-earth",
    limit: 1,
    geminiApiKey: "cf-earth-key",
  }});
  assert.ok(earthPrompt.includes("StyleVibeDirective:"));
  assert.ok(earthPrompt.includes("TargetColors=[olive, sage, forest"));
  assert.ok(earthPrompt.includes("BASE LAYER REQUIRED, LAYER OPTIONAL"));
  assert.ok(earthPrompt.includes("HONOR StyleVibeDirective & DIVERSIFY PALETTES"));
  assert.equal(earthRec.outfits[0].selection_source, "ai");
  const earthTops = earthRec.outfits[0].items.filter((i) => i.category === "tops");
  assert.equal(earthTops.length, 2);
  assert.equal(earthRec.outfits[0].layer_roles["mid-1"], "midlayer");
  assert.ok(isBaseCapableTop(earthTops[0]));
}} finally {{
  globalThis.fetch = cfOrigFetch2;
}}
console.log("CF_FORMALITY_RESTYLE_PARITY_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"CF formality/restyle parity failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("CF_FORMALITY_RESTYLE_PARITY_OK", proc.stdout)

    def test_cf_multi_turn_shortlist_visual_sheets_and_hoodie_parity(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            return

        ai_url = (ROOT / "functions" / "_lib" / "ai_stylist.js").as_uri()
        router_url = (ROOT / "functions" / "api" / "[[path]].js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{ recommendOutfits, shortlistOutfitItems }} from {json.dumps(ai_url)};
import {{ onRequest }} from {json.dumps(router_url)};

const TINY_B64 = {json.dumps(TINY_PNG_B64)};
const TINY_URL = {json.dumps(TINY_DATA_URL)};
const wardrobe = [
  {{ id: "ls-1", category: "tops", name: "Charcoal Long-Sleeve T-Shirt", subcategory: "T-Shirt", layer_role: "base", primary_color: "Charcoal", primary_hex: "#3F3F46", fabric: "Cotton", fit: "Regular", formality: 2, seasons: ["spring", "fall", "winter"], temp_min_f: 45, temp_max_f: 78, style_tags: ["casual"] }},
  {{ id: "t-2", category: "tops", name: "Ivory Tee", subcategory: "T-Shirt", layer_role: "base", primary_color: "Ivory", primary_hex: "#F5F0E6", fabric: "Cotton", fit: "Regular", formality: 2, seasons: ["spring", "fall", "winter"], temp_min_f: 45, temp_max_f: 88, style_tags: ["minimal"] }},
  {{ id: "hd-1", category: "tops", name: "Olive Heavyweight Hoodie", subcategory: "Hoodie / Sweatshirt", layer_role: "midlayer", primary_color: "Olive", primary_hex: "#556B2F", fabric: "Fleece", fit: "Relaxed", formality: 1, seasons: ["fall", "winter"], temp_min_f: 38, temp_max_f: 68, style_tags: ["casual", "layered"] }},
  {{ id: "b-1", category: "bottoms", name: "Charcoal Chinos", subcategory: "Chinos", primary_color: "Charcoal", primary_hex: "#3F3F46", fabric: "Cotton", fit: "Straight", formality: 2, seasons: ["spring", "fall", "winter"], temp_min_f: 32, temp_max_f: 78, style_tags: ["casual"] }},
  {{ id: "b-2", category: "bottoms", name: "Indigo Straight Jeans", subcategory: "Straight Jeans", primary_color: "Navy", primary_hex: "#1E3A5F", fabric: "Denim", fit: "Straight", formality: 2, seasons: ["spring", "fall", "winter"], temp_min_f: 32, temp_max_f: 78, style_tags: ["casual"] }},
  {{ id: "out-zip", category: "outerwear", name: "Black High-Neck Full-Zip Jacket", subcategory: "Field / Utility Jacket", primary_color: "Black", primary_hex: "#18181B", fabric: "Nylon", fit: "Slim", formality: 2, seasons: ["fall", "winter"], temp_min_f: 38, temp_max_f: 64, style_tags: ["street"] }},
  {{ id: "out-coat", category: "outerwear", name: "Camel Wool Overcoat", subcategory: "Overcoat", primary_color: "Camel", primary_hex: "#C19A6B", fabric: "Wool", fit: "Relaxed", formality: 3, seasons: ["fall", "winter"], temp_min_f: 28, temp_max_f: 60, style_tags: ["classic", "layered"] }},
  {{ id: "s-1", category: "shoes", name: "Espresso Boots", subcategory: "Chelsea Boots", primary_color: "Espresso", primary_hex: "#3D2B1F", fabric: "Leather", fit: "", formality: 2, seasons: ["fall", "winter"], temp_min_f: 28, temp_max_f: 75, style_tags: ["casual"] }},
];

// 1) Hoodie + high-neck full-zip collar clash parity (dry 52F cloudy)
const zipOnlyRules = await recommendOutfits({{
  wardrobe: wardrobe.filter((i) => i.id !== "out-coat"),
  occasion: "Casual Coffee",
  tempF: 52,
  condition: "cloudy",
  limit: 3,
}});
assert.equal(zipOnlyRules.outfits[0].selection_source, "rules");
const soloHoodieIdx = zipOnlyRules.outfits.findIndex(
  (o) => o.item_ids.includes("hd-1") && !o.item_ids.includes("out-zip")
);
assert.ok(soloHoodieIdx >= 0);
const clashIdx = zipOnlyRules.outfits.findIndex(
  (o) => o.item_ids.includes("hd-1") && o.item_ids.includes("out-zip")
);
assert.ok(clashIdx === -1 || soloHoodieIdx < clashIdx);

const anchoredHoodie = await recommendOutfits({{
  wardrobe: wardrobe.filter((i) => i.id !== "out-coat"),
  occasion: "Casual Coffee",
  tempF: 52,
  condition: "cloudy",
  anchorItemId: "hd-1",
  limit: 2,
}});
assert.ok(anchoredHoodie.outfits[0].item_ids.includes("hd-1"));
assert.ok(!anchoredHoodie.outfits[0].item_ids.includes("out-zip"));

// 2) Auth gate on POST /api/recommend-shortlist
const mockMap = new Map();
const mockKv = {{
  async get(k, type) {{
    if (!mockMap.has(k)) return null;
    const v = mockMap.get(k);
    return type === "json" ? JSON.parse(v) : v;
  }},
  async put(k, v) {{ mockMap.set(k, String(v)); }},
  async delete(k) {{ mockMap.delete(k); }},
  async list() {{ return {{ keys: [...mockMap.keys()].map((name) => ({{ name }})), list_complete: true }}; }},
}};
const env = {{
  ADMIN_EMAILS: "admin@example.test",
  PAID_TIER_EMAILS: "paid@example.test",
  GEMINI_FREE_API_KEY: "CF-FREE-MULTI-TURN-KEY",
  OWNER_WEEKLY_SCAN_LIMIT: "10",
  USAGE_QUOTA_KV: mockKv,
}};

const rBlocked = await onRequest({{
  request: new Request("https://example.test/api/recommend-shortlist", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json", "X-Tanuki-User-Email": "stranger@example.com" }},
    body: JSON.stringify({{ wardrobe }}),
  }}),
  env,
}});
assert.equal(rBlocked.status, 403);

// 3) Full 2-turn KV flow: Turn 1 shortlist does NOT increment scans_used; Turn 2 increments to 1
const origFetch = globalThis.fetch;
const capturedParts = [];
try {{
  globalThis.fetch = async (_url, init = {{}}) => {{
    const bodyObj = JSON.parse(String(init.body || "{{}}"));
    const parts = bodyObj?.contents?.[0]?.parts || [];
    capturedParts.push(parts);
    const txt = String(parts[0]?.text || "");
    if (txt.includes("beginning Turn 1 of a multi-turn outfit-building session")) {{
      return new Response(JSON.stringify({{
        candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{
          item_ids: ["ghost-id", "hd-1", "ls-1"],
          shortlist_note: "Picked olive hoodie and charcoal base.",
        }}) }}] }} }}],
      }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
    }}
    return new Response(JSON.stringify({{
      candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{
        outfits: [{{
          item_ids: ["ls-1", "hd-1", "b-1", "s-1"],
          base_top_id: "ls-1",
          midlayer_top_id: "hd-1",
          stylist_note: "Skipped high-neck full-zip after inspecting contact sheet.",
        }}],
      }}) }}] }} }}],
    }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  }};

  const r1 = await onRequest({{
    request: new Request("https://example.test/api/recommend-shortlist", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Tanuki-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ wardrobe, occasion: "Casual Coffee", temp_f: 52, condition: "cloudy", max_items: 8 }}),
    }}),
    env,
  }});
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.quota.scans_used, 0);
  assert.ok(j1.shortlist_item_ids.includes("hd-1"));
  assert.ok(!j1.shortlist_item_ids.includes("ghost-id"));
  assert.ok(j1.shortlist_item_ids.includes("s-1"));
  assert.equal(j1.shortlist_item_ids.length, 8);

  const sheetMap = [{{ tag: "#01", id: "ls-1" }}, {{ tag: "#02", id: "hd-1" }}, {{ tag: "#03", id: "out-zip" }}];
  const r2 = await onRequest({{
    request: new Request("https://example.test/api/recommend", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Tanuki-User-Email": "paid@example.test" }},
      body: JSON.stringify({{
        wardrobe,
        occasion: "Casual Coffee",
        temp_f: 52,
        condition: "cloudy",
        limit: 1,
        shortlist_item_ids: j1.shortlist_item_ids,
        visual_sheets: [TINY_URL, TINY_URL],
        visual_item_map: sheetMap,
      }}),
    }}),
    env,
  }});
  assert.equal(r2.status, 200);
  const j2 = await r2.json();
  assert.equal(j2.used_garment_vision, true);
  assert.equal(j2.visual_item_count, 3);
  assert.equal(j2.visual_sheet_count, 2);
  assert.equal(j2.ai_visual_mode, "multi_turn_sheets");
  assert.equal(j2.ai_catalog_mode, "shortlist");
  assert.equal(j2.quota.scans_used, 1);
  assert.equal(capturedParts[1].length, 3); // text + 2 sheets
  assert.equal(capturedParts[1][1].inline_data.data, TINY_B64);
  assert.ok(capturedParts[1][0].text.includes("img=#01 |"));
  assert.ok(capturedParts[1][0].text.includes("COLLAR, HOOD & SILHOUETTE COMPATIBILITY"));

  // Turn 2 with user_photo_data + visual_sheets sends photo + sheet as inline_data parts
  capturedParts.length = 0;
  const rBoth = await recommendOutfits({{
    wardrobe,
    occasion: "Casual Coffee",
    tempF: 52,
    condition: "cloudy",
    limit: 1,
    geminiApiKey: "direct-key",
    aboutMe: {{ use_photo_for_stylist: true }},
    userPhotoData: TINY_URL,
    shortlistItemIds: ["ls-1", "hd-1", "b-1", "s-1"],
    visualSheets: [TINY_URL],
    visualItemMap: sheetMap,
  }});
  assert.equal(rBoth.used_profile_photo_vision, true);
  assert.equal(rBoth.used_garment_vision, true);
  assert.equal(capturedParts[0].length, 3); // text + user photo + 1 sheet
  assert.ok(capturedParts[0][0].text.includes("Image 1 is the user's optional reference photo"));

  // Dynamic shortlist wording (no fixed 12), exclude_item_ids, and need_more_items 0-charge Round 1 parity
  capturedParts.length = 0;
  const origFetchRetry = globalThis.fetch;
  let callIdx = 0;
  globalThis.fetch = async (url, init = {{}}) => {{
    const body = JSON.parse(init.body || "{{}}");
    capturedParts.push(body.contents?.[0]?.parts || []);
    callIdx += 1;
    if (callIdx === 1) {{
      return new Response(JSON.stringify({{
        candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{ item_ids: ["ls-1", "out-zip", "b-1", "s-1"], shortlist_note: "Flexible pick." }}) }}] }} }}],
      }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
    }}
    return new Response(JSON.stringify({{
      candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{
        need_more_items: true,
        reject_item_ids: ["out-zip"],
        requested_item_ids: ["out-coat"],
        request_reason: "High-neck zip clashes with hoodie.",
        outfits: [],
      }}) }}] }} }}],
    }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  }};
  const rExcl = await onRequest({{
    request: new Request("https://example.test/api/recommend-shortlist", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Tanuki-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ wardrobe, occasion: "Casual Coffee", temp_f: 52, condition: "cloudy", exclude_item_ids: ["out-zip"] }}),
    }}),
    env,
  }});
  const jExcl = await rExcl.json();
  assert.ok(capturedParts[0][0].text.includes("You are a world-class, editorial personal fashion stylist"));
  assert.ok(capturedParts[0][0].text.includes("no fixed minimum count"));
  assert.ok(!capturedParts[0][0].text.includes("Target 12-"));
  assert.ok(!jExcl.shortlist_item_ids.includes("out-zip"));

  const preScans = jExcl.quota.scans_used;
  const rRetry = await onRequest({{
    request: new Request("https://example.test/api/recommend", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Tanuki-User-Email": "paid@example.test" }},
      body: JSON.stringify({{
        wardrobe,
        occasion: "Casual Coffee",
        temp_f: 52,
        condition: "cloudy",
        limit: 1,
        shortlist_item_ids: ["ls-1", "hd-1", "b-1", "out-zip", "s-1"],
        visual_sheets: [TINY_URL],
        visual_item_map: sheetMap,
        visual_round: 1,
        allow_more_items: true,
      }}),
    }}),
    env,
  }});
  const jRetry = await rRetry.json();
  assert.equal(rRetry.status, 200);
  assert.equal(jRetry.need_more_items, true);
  assert.deepEqual(jRetry.reject_item_ids, ["out-zip"]);
  assert.deepEqual(jRetry.requested_item_ids, ["out-coat"]);
  assert.equal(jRetry.quota.scans_used, preScans);
  assert.ok(capturedParts[1][0].text.includes("You are a world-class, editorial personal fashion stylist completing visual curation"));
  assert.ok(capturedParts[1][0].text.includes("OtherAvailableClosetIDs"));
  globalThis.fetch = origFetchRetry;
}} finally {{
  globalThis.fetch = origFetch;
}}
console.log("CF_MULTI_TURN_VISUAL_PARITY_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"CF multi-turn visual parity failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("CF_MULTI_TURN_VISUAL_PARITY_OK", proc.stdout)

    def test_cf_comfort_range_and_thin_shell_parity(self) -> None:
        node_bin = shutil.which("node")
        self.assertIsNotNone(node_bin, "Node.js required for Cloudflare comfort parity tests")
        outfits_url = (ROOT / "functions" / "_lib" / "stylist" / "outfits.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{ aboutMeProfileParts, buildScoredOutfitCandidates, normalizeAboutMe, recommendOutfits, shortlistOutfitItems }} from {json.dumps(outfits_url)};

assert.equal(normalizeAboutMe({{}}).comfort_temp_min_f, null);
assert.equal(normalizeAboutMe({{ comfort_temp_min_f: 20, comfort_temp_max_f: 120 }}).comfort_temp_min_f, 35);
assert.equal(normalizeAboutMe({{ comfort_temp_min_f: 60, comfort_temp_max_f: 62 }}).comfort_temp_max_f, 66);
assert.ok(aboutMeProfileParts({{ comfort_temp_min_f: 62, comfort_temp_max_f: 80 }}).some((p) => p.includes("62–80°F")));

const lsTee = {{ id: "t-ls", name: "Cream Long-Sleeve T-Shirt", category: "tops", subcategory: "Long-Sleeve Tee", layer_role: "base", primary_color: "Cream", primary_hex: "#F5F0E6", fabric: "Cotton", fit: "Regular", formality: 2, seasons: ["spring", "fall", "winter"], temp_min_f: 40, temp_max_f: 72 }};
const sweater = {{ id: "t-sw", name: "Oatmeal Merino Sweater", category: "tops", subcategory: "Sweater", layer_role: "midlayer", primary_color: "Oatmeal", primary_hex: "#D6CBB8", fabric: "Wool", fit: "Relaxed", formality: 2, seasons: ["fall", "winter"], temp_min_f: 35, temp_max_f: 64 }};
const jeans = {{ id: "b-jn", name: "Dark Indigo Straight Jeans", category: "bottoms", subcategory: "Jeans", primary_color: "Classic Navy", primary_hex: "#1E3A5F", fabric: "Denim", fit: "Straight", formality: 2, seasons: ["spring", "fall", "winter"], temp_min_f: 35, temp_max_f: 78 }};
const utilityShell = {{ id: "o-ut", name: "Olive Unlined Utility Jacket", category: "outerwear", subcategory: "Utility Jacket", primary_color: "Olive", primary_hex: "#556B2F", fabric: "Cotton Twill", fit: "Regular", formality: 2, seasons: ["spring", "fall"], weather_tags: ["windproof"], temp_min_f: 42, temp_max_f: 70 }};
const woolCoat = {{ id: "o-wc", name: "Charcoal Insulated Wool Coat", category: "outerwear", subcategory: "Overcoat", primary_color: "Charcoal", primary_hex: "#36454F", fabric: "Wool", fit: "Tailored", formality: 2, seasons: ["fall", "winter"], weather_tags: ["insulated"], temp_min_f: 25, temp_max_f: 56 }};
const boots = {{ id: "s-bt", name: "Espresso Leather Boots", category: "shoes", subcategory: "Boots", primary_color: "Espresso", primary_hex: "#3B2314", fabric: "Leather", fit: "Regular", formality: 2, seasons: ["fall", "winter"], temp_min_f: 25, temp_max_f: 68 }};
const wardrobe = [lsTee, sweater, jeans, utilityShell, woolCoat, boots];

const {{ scored }} = buildScoredOutfitCandidates({{ wardrobe, occasion: "Casual Weekend", tempF: 49, condition: "cloudy" }});
const bareShell = scored.find((e) => e.item_ids.includes("t-ls") && !e.item_ids.includes("t-sw") && e.item_ids.includes("o-ut"));
const insulated = scored.find((e) => e.item_ids.includes("o-wc"));
const layered = scored.find((e) => e.item_ids.includes("t-ls") && e.item_ids.includes("t-sw") && e.item_ids.includes("o-ut"));
assert.ok(bareShell && insulated && layered);
assert.ok(bareShell.breakdown.weather < insulated.breakdown.weather);
assert.ok(bareShell.breakdown.weather < layered.breakdown.weather);

const hotRec = await recommendOutfits({{
  wardrobe,
  occasion: "Casual Coffee",
  tempF: 74,
  condition: "sunny",
  aboutMe: {{ comfort_temp_min_f: 45, comfort_temp_max_f: 70 }},
  limit: 2,
}});
assert.equal(hotRec.about_me_applied, true);
assert.ok(!hotRec.outfits[0].items.some((i) => i.category === "outerwear"));

const origFetch = globalThis.fetch;
const prompts = [];
try {{
  globalThis.fetch = async (_url, init = {{}}) => {{
    const body = JSON.parse(String(init.body || "{{}}"));
    prompts.push(String(body?.contents?.[0]?.parts?.[0]?.text || ""));
    return new Response(JSON.stringify({{
      candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{
        item_ids: ["t-ls", "t-sw", "b-jn", "o-wc", "s-bt"],
        outfits: [{{ item_ids: ["t-ls", "t-sw", "b-jn", "o-wc", "s-bt"], base_top_id: "t-ls", midlayer_top_id: "t-sw", stylist_note: "Insulated layers." }}],
      }}) }}] }} }}],
    }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  }};
  await shortlistOutfitItems({{ wardrobe, occasion: "Casual", tempF: 49, condition: "cloudy", aboutMe: {{ comfort_temp_min_f: 62, comfort_temp_max_f: 80 }}, geminiApiKey: "test-key" }});
  await recommendOutfits({{ wardrobe, occasion: "Casual", tempF: 49, condition: "cloudy", aboutMe: {{ comfort_temp_min_f: 62, comfort_temp_max_f: 80 }}, geminiApiKey: "test-key" }});
}} finally {{
  globalThis.fetch = origFetch;
}}
assert.ok(prompts[0].includes("world-class, editorial personal fashion stylist"));
assert.ok(prompts[0].includes("ComfortRange: Feels cold below 62F"));
assert.ok(prompts[1].includes("world-class, editorial personal fashion stylist"));
assert.ok(prompts[1].includes("clean neckline/collar harmony"));
console.log("CF_COMFORT_THIN_SHELL_PARITY_OK");
"""
        proc = subprocess.run([node_bin, "--input-type=module"], input=script, capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, msg=f"CF comfort parity failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("CF_COMFORT_THIN_SHELL_PARITY_OK", proc.stdout)

    def test_cloudflare_wind_and_reference_outfit_parity(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            return
        outfits_url = (ROOT / "functions" / "_lib" / "stylist" / "outfits.js").as_uri()
        weather_url = (ROOT / "functions" / "_lib" / "weather.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{
  effectiveTempF,
  isReferenceOutfitCompatible,
  normalizeReferenceOutfit,
  recommendOutfits,
  scoreReferenceOutfitAffinity,
}} from {json.dumps(outfits_url)};
import {{ fetchWeatherForCoords }} from {json.dumps(weather_url)};

assert.equal(effectiveTempF(60, "cloudy", "all_day", null), 60);
assert.equal(effectiveTempF(60, "windy", "all_day", null), 55);
assert.equal(effectiveTempF(60, "cloudy", "all_day", 22), 53);
assert.equal(effectiveTempF(60, "cloudy", "night", 28), 47);

const ref = normalizeReferenceOutfit({{
  title: "Olive Sweater & Jeans",
  occasion: "Casual Coffee / Weekend",
  avg_formality: 2.0,
  colors: ["Olive", "Classic Navy"],
  fabrics: ["Wool", "Denim"],
  fits: ["Relaxed"],
  style_tags: ["casual"],
  core_signature: "b1,t1",
}});
assert.equal(isReferenceOutfitCompatible(ref, "Weekend Brunch", 2.0).compatible, true);
assert.equal(isReferenceOutfitCompatible(ref, "Wedding / Formal Event", 4.6).compatible, false);

const wardrobe = [
  {{ id: "t1", name: "Olive Sweater", category: "tops", layer_role: "base", primary_color: "Olive", primary_hex: "#556B2F", fabric: "Wool", fit: "Relaxed", formality: 2, seasons: ["fall", "winter"], style_tags: ["casual"], temp_min_f: 35, temp_max_f: 65 }},
  {{ id: "b1", name: "Indigo Jeans", category: "bottoms", primary_color: "Classic Navy", primary_hex: "#1E3A5F", fabric: "Denim", fit: "Straight", formality: 2, seasons: ["spring", "fall", "winter"], style_tags: ["casual"], temp_min_f: 35, temp_max_f: 78 }},
  {{ id: "o1", name: "Windproof Shell", category: "outerwear", primary_color: "Charcoal", primary_hex: "#36454F", fabric: "Nylon", fit: "Relaxed", formality: 2, seasons: ["spring", "fall", "winter"], weather_tags: ["windproof"], temp_min_f: 35, temp_max_f: 68 }},
  {{ id: "s1", name: "Espresso Boots", category: "shoes", primary_color: "Espresso", primary_hex: "#3B2314", fabric: "Leather", fit: "Regular", formality: 2, seasons: ["fall", "winter"], temp_min_f: 25, temp_max_f: 68 }},
];
const [affBonus] = scoreReferenceOutfitAffinity(wardrobe.slice(0, 2), ref);
assert.ok(affBonus > 1.0 && affBonus <= 4.5);

const recMismatch = await recommendOutfits({{
  wardrobe,
  occasion: "Wedding / Formal Event",
  tempF: 55,
  condition: "cloudy",
  windMph: 22,
  referenceOutfit: ref,
  limit: 1,
}});
assert.equal(recMismatch.effective_temp_f, 48);
assert.equal(recMismatch.wind_mph, 22);
assert.equal(recMismatch.reference_outfit_applied, false);
assert.ok(recMismatch.reference_outfit_skipped_reason.includes("Skipped reference look"));

const origFetch = globalThis.fetch;
try {{
  globalThis.fetch = async () => new Response(JSON.stringify({{
    current: {{ temperature_2m: 54, apparent_temperature: 48, precipitation: 0, weather_code: 2, wind_speed_10m: 21 }},
    hourly: {{
      time: ["2026-12-27T09:00", "2026-12-27T14:00", "2026-12-27T19:00"],
      temperature_2m: [49, 55, 48],
      precipitation_probability: [10, 10, 20],
      weather_code: [2, 1, 2],
      wind_speed_10m: [18, 22, 16],
    }},
    daily: {{
      time: ["2026-12-27"],
      temperature_2m_max: [56],
      temperature_2m_min: [44],
      precipitation_sum: [0],
      weather_code: [2],
      wind_speed_10m_max: [22],
    }},
  }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  const wx = await fetchWeatherForCoords(37.77, -122.42, "San Francisco, CA");
  assert.equal(wx.wind_mph, 21);
  assert.equal(wx.max_wind_mph, 22);
  assert.equal(wx.slots.length, 3);
  assert.equal(wx.slots[1].wind_mph, 22);
  assert.equal(wx.outfit_condition, "windy");
  assert.ok(wx.day_alerts.some((a) => a.includes("Windy up to 22 mph")));
}} finally {{
  globalThis.fetch = origFetch;
}}
console.log("CF_WIND_WEATHER_REF_PARITY_OK");
"""
        proc = subprocess.run([node_bin, "--input-type=module"], input=script, capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, msg=f"CF wind/weather/ref parity failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("CF_WIND_WEATHER_REF_PARITY_OK", proc.stdout)


if __name__ == "__main__":
    unittest.main()
