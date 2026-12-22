"""End-to-end stateless API, allowlist, and fashion engine tests for Atelier Wardrobe."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

TINY_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
TINY_DATA_URL = f"data:image/png;base64,{TINY_PNG_B64}"


def api_req(base_url: str, method: str, path: str, body=None, extra_headers=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if body is not None else {}
    if extra_headers:
        headers.update(extra_headers)
    r = urllib.request.Request(f"{base_url}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8"))


class AtelierStatelessTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        os.environ["ATELIER_QUIET"] = "1"
        from server import AtelierStatelessHandler

        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), AtelierStatelessHandler)
        port = cls.server.server_address[1]
        cls.base_url = f"http://127.0.0.1:{port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def test_whitelist_and_developer_accounts(self) -> None:
        # Site password gate
        st, wrong = api_req(self.base_url, "POST", "/api/access/unlock", {"password": "wrongpassword"})
        self.assertEqual(st, 403)
        self.assertFalse(wrong["unlocked"])

        st, ok = api_req(self.base_url, "POST", "/api/access/unlock", {"password": "kelvinwong"})
        self.assertEqual(st, 200)
        self.assertTrue(ok["unlocked"])

        # Developer account
        st, dev = api_req(self.base_url, "POST", "/api/access/verify", {"email": "kelvinwong623@gmail.com"})
        self.assertEqual(st, 200)
        self.assertTrue(dev["allowed"])
        self.assertTrue(dev["is_developer"])
        self.assertEqual(dev["role"], "developer")
        self.assertTrue(dev["features"]["all_features"])

        # Dedicated test developer account
        st, test_dev = api_req(self.base_url, "POST", "/api/access/verify", {"email": "test@atelier.dev"})
        self.assertEqual(st, 200)
        self.assertTrue(test_dev["allowed"])
        self.assertTrue(test_dev["is_developer"])
        self.assertEqual(test_dev["role"], "developer")
        self.assertTrue(test_dev["features"]["all_features"])
        self.assertTrue(test_dev["features"]["developer_tools"])
        self.assertTrue(test_dev["features"]["cloud_storage"])

        # Standard whitelisted account
        st, member = api_req(self.base_url, "POST", "/api/access/verify", {"email": "plateskpl@gmail.com"})
        self.assertEqual(st, 200)
        self.assertTrue(member["allowed"])
        self.assertFalse(member["is_developer"])
        self.assertEqual(member["role"], "member")
        self.assertFalse(member["features"]["all_features"])
        self.assertTrue(member["features"]["cloud_storage"])

        # Guest local-only account
        st, guest = api_req(self.base_url, "POST", "/api/access/verify", {"email": "guest@local.browser"})
        self.assertEqual(st, 200)
        self.assertTrue(guest["allowed"])
        self.assertTrue(guest["is_guest"])
        self.assertFalse(guest["is_developer"])
        self.assertEqual(guest["role"], "guest")
        self.assertFalse(guest["features"]["cloud_storage"])

        # Blocked non-whitelisted account
        st, blocked = api_req(self.base_url, "POST", "/api/access/verify", {"email": "stranger@example.com"})
        self.assertEqual(st, 403)
        self.assertFalse(blocked["allowed"])

        # Blocked account cannot call /api/analyze
        st, denied = api_req(
            self.base_url,
            "POST",
            "/api/analyze",
            {"image_data": TINY_DATA_URL, "filename": "shirt.png"},
            extra_headers={"X-Atelier-User-Email": "stranger@example.com"},
        )
        self.assertEqual(st, 403)
        self.assertFalse(denied["allowed"])

    def test_stateless_endpoints_multicolor_and_subcategories(self) -> None:
        auth_headers = {"X-Atelier-User-Email": "kelvinwong623@gmail.com"}

        status, health = api_req(self.base_url, "GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(health["storage_mode"], "zero-server-storage")

        status, cfg = api_req(self.base_url, "GET", "/api/config")
        self.assertEqual(status, 200)
        self.assertEqual(cfg["storage_policy"], "zero-server-storage")
        self.assertIn("tops", cfg["default_subcategories"])
        self.assertIn("Crewneck Sweater", cfg["default_subcategories"]["tops"])
        self.assertGreaterEqual(len(cfg["fashion_colors"]), 35)

        status, starter = api_req(self.base_url, "GET", "/api/starter-wardrobe")
        self.assertEqual(status, 200)
        self.assertEqual(len(starter["items"]), 13)
        self.assertTrue(starter["items"][0]["image_data"].startswith("data:image/svg+xml;base64,"))
        self.assertIsInstance(starter["items"][0]["colors"], list)
        self.assertGreaterEqual(len(starter["items"][0]["colors"]), 1)

        status, scan = api_req(
            self.base_url,
            "POST",
            "/api/analyze",
            {
                "image_data": TINY_DATA_URL,
                "filename": "striped_rugby_sweater.png",
                "dominant_hex": "#1E3A5F",
                "extracted_hexes": ["#1E3A5F", "#F5F0E6", "#6B1D2F"],
            },
            extra_headers=auth_headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual(scan["analysis"]["category"], "tops")
        self.assertEqual(scan["analysis"]["subcategory"], "Crewneck Sweater")
        self.assertEqual(len(scan["analysis"]["colors"]), 3)
        self.assertEqual(scan["analysis"]["colors"][0]["name"], "Classic Navy")
        self.assertEqual(scan["analysis"]["colors"][2]["name"], "Burgundy")

        light_wardrobe = [
            {k: v for k, v in item.items() if k != "image_data"}
            for item in starter["items"]
        ]
        multi_piece = {**scan["analysis"], "id": "multi-rugby-1"}
        light_wardrobe.insert(0, multi_piece)
        status, rec = api_req(
            self.base_url,
            "POST",
            "/api/recommend",
            {
                "wardrobe": light_wardrobe,
                "occasion": "Casual Weekend",
                "temp_f": 55,
                "condition": "cloudy",
                "trend": "preppy-layered",
                "anchor_item_id": "multi-rugby-1",
                "limit": 3,
            },
            extra_headers=auth_headers,
        )
        self.assertEqual(status, 200)
        self.assertGreaterEqual(len(rec["outfits"]), 1)
        self.assertIn("multi-rugby-1", rec["outfits"][0]["item_ids"])

        status, cities = api_req(self.base_url, "GET", "/api/cities?q=tok")
        self.assertEqual(status, 200)
        self.assertGreaterEqual(len(cities["cities"]), 1)
        self.assertTrue(any("Tokyo" in c["name"] for c in cities["cities"]))

        # Verify time_of_day forwarding & fashion_trends tier/dev-override gating on server.py
        status, night_rec = api_req(
            self.base_url,
            "POST",
            "/api/recommend",
            {
                "wardrobe": light_wardrobe,
                "occasion": "",
                "temp_f": 60,
                "condition": "clear",
                "time_of_day": "night",
                "limit": 1,
            },
            extra_headers=auth_headers,
        )
        self.assertEqual(status, 200)
        self.assertIn("nighttime", night_rec["outfits"][0]["stylist_note"].lower())

        st, denied_t0 = api_req(
            self.base_url,
            "POST",
            "/api/explore-tryon",
            {"title": "Test Look", "pieces": [], "model_photo_data": TINY_DATA_URL},
            extra_headers={**auth_headers, "X-Atelier-Dev-Tier": "0"},
        )
        self.assertEqual(st, 403)
        self.assertEqual(denied_t0.get("required_tier"), 1)

        self.assertFalse((ROOT / "data").exists())

    def test_gemini_model_lists_and_generation_config(self) -> None:
        from app.ai_stylist import (
            GEMINI_IMAGE_MODELS,
            GEMINI_TEXT_VISION_MODELS,
            _build_generation_config,
        )

        self.assertEqual(
            GEMINI_TEXT_VISION_MODELS,
            (
                "gemini-3.5-flash-lite",
                "gemini-4-hydrogen",
                "gemini-3.1-flash-lite",
                "gemini-flash-latest",
                "gemini-2.5-flash-lite",
            ),
        )
        self.assertNotIn("gemini-2.0-flash", GEMINI_TEXT_VISION_MODELS)
        self.assertNotIn("gemini-2.5-flash", GEMINI_TEXT_VISION_MODELS)
        self.assertIn("gemini-3.1-flash-lite-image", GEMINI_IMAGE_MODELS)
        self.assertIn("gemini-nano-banana-2.1", GEMINI_IMAGE_MODELS)
        self.assertEqual(
            GEMINI_IMAGE_MODELS,
            (
                "gemini-3.1-flash-lite-image",
                "gemini-nano-banana-2.1",
                "gemini-3.1-flash-image",
                "gemini-2.5-flash-image",
            ),
        )

        g4_cfg = _build_generation_config("gemini-4-hydrogen", max_output_tokens=450, use_json=True)
        self.assertNotIn("temperature", g4_cfg)
        self.assertGreaterEqual(g4_cfg["maxOutputTokens"], 2048)
        self.assertEqual(g4_cfg["thinkingConfig"], {"thinkingLevel": "low"})
        self.assertEqual(g4_cfg["responseMimeType"], "application/json")

        g3_cfg = _build_generation_config("gemini-3.5-flash-lite", max_output_tokens=450, use_json=True)
        self.assertEqual(g3_cfg["temperature"], 0.25)
        self.assertEqual(g3_cfg["maxOutputTokens"], 450)
        self.assertEqual(g3_cfg["responseMimeType"], "application/json")
        self.assertNotIn("thinkingConfig", g3_cfg)

    def test_classify_gemini_error(self) -> None:
        from app.ai_stylist import _classify_gemini_error

        # Paid tier / billing / quota-0 detection
        for sample in (
            (429, "Quota exceeded for metric: generate_content_free_tier_requests, limit: 0"),
            (403, "Free tier does not support Nano Banana image generation"),
            (400, "Billing must be enabled on this project"),
            (403, "Model is not enabled for your key"),
            (400, "Requires Paid Tier Google AI Studio account"),
        ):
            msg = _classify_gemini_error(*sample)
            self.assertIn("Paid Tier", msg)
            self.assertIn("Free Tier", msg)

        # Generic 400 should NOT be misclassified as invalid API key
        bad_param = _classify_gemini_error(400, "Temperature is not supported on gemini-4-hydrogen")
        self.assertNotIn("API key is invalid", bad_param)
        self.assertIn("not supported", bad_param)

        # Explicit invalid key / auth errors
        for sample in (
            (400, "API key not valid. Please pass a valid API key."),
            (400, "Request failed (API_KEY_INVALID)"),
            (401, "Unauthorized"),
            (403, "Caller does not have permission"),
            (400, "UNAUTHENTICATED request"),
        ):
            self.assertIn("API key is invalid", _classify_gemini_error(*sample))

        # 404 & 429 quota
        self.assertIn("isn't available", _classify_gemini_error(404, "models/foo not found"))
        self.assertIn("quota is temporarily exceeded", _classify_gemini_error(429, "Rate limit exceeded"))

    def test_discovery_fallback_text_vision_and_image(self) -> None:
        from app.ai_stylist import (
            GEMINI_IMAGE_MODELS,
            GEMINI_TEXT_VISION_MODELS,
            _call_gemini_image_with_error,
            _call_gemini_with_error,
            analyze_garment,
            validate_person_photo,
        )

        class FakeResp:
            def __init__(self, status: int, body: dict):
                self.status = status
                self._raw = json.dumps(body).encode("utf-8")

            def read(self):
                return self._raw

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        def http_err(url: str, code: int, message: str) -> urllib.error.HTTPError:
            return urllib.error.HTTPError(
                url, code, message, {}, BytesIO(json.dumps({"error": {"message": message}}).encode("utf-8"))
            )

        # 1) _call_gemini_with_error skips 400 param error & falls back to Gemini 4 without temperature
        seen_configs = {}

        def fake_g4_fallback(req, timeout=20):
            url = req.full_url
            payload = json.loads(req.data.decode("utf-8"))
            model = url.split("/models/")[1].split(":")[0]
            seen_configs[model] = payload["generationConfig"]
            if model == "gemini-3.5-flash-lite":
                raise http_err(url, 400, "Unknown field temperature")
            return FakeResp(200, {"candidates": [{"content": {"parts": [{"text": '{"ok": true}'}]}}]})

        with mock.patch("urllib.request.urlopen", side_effect=fake_g4_fallback):
            parsed, err = _call_gemini_with_error("test-key", "Hello")
        self.assertIsNone(err)
        self.assertEqual(parsed, {"ok": True})
        self.assertIn("temperature", seen_configs["gemini-3.5-flash-lite"])
        self.assertNotIn("temperature", seen_configs["gemini-4-hydrogen"])
        self.assertEqual(seen_configs["gemini-4-hydrogen"]["thinkingConfig"], {"thinkingLevel": "low"})

        # 2) All GEMINI_TEXT_VISION_MODELS 404 -> discovery fallback works for _call_gemini_with_error,
        #    analyze_garment, and validate_person_photo
        def make_discovery_urlopen(reply_payload: dict):
            def _urlopen(req, timeout=20):
                url = req.full_url
                if url.endswith("/v1beta/models"):
                    return FakeResp(
                        200,
                        {
                            "models": [
                                {"name": "models/gemini-3.8-flash", "supportedGenerationMethods": ["generateContent"]}
                            ]
                        },
                    )
                model = url.split("/models/")[1].split(":")[0]
                if model in GEMINI_TEXT_VISION_MODELS:
                    raise http_err(url, 404, f"models/{model} is not found")
                if model == "gemini-3.8-flash":
                    return FakeResp(200, {"candidates": [{"content": {"parts": [{"text": json.dumps(reply_payload)}]}}]})
                raise AssertionError(f"Unexpected model {model}")

            return _urlopen

        with mock.patch("urllib.request.urlopen", side_effect=make_discovery_urlopen({"discovered": True})):
            data, err = _call_gemini_with_error("test-key", "Hello")
        self.assertIsNone(err)
        self.assertEqual(data, {"discovered": True})

        with mock.patch(
            "urllib.request.urlopen",
            side_effect=make_discovery_urlopen(
                {"quality_ok": True, "category": "tops", "subcategory": "T-Shirt", "name": "Navy Tee"}
            ),
        ):
            garment = analyze_garment(image_b64=TINY_PNG_B64, gemini_api_key="test-key")
        self.assertEqual(garment["ai_source"], "gemini")
        self.assertEqual(garment["category"], "tops")

        with mock.patch(
            "urllib.request.urlopen",
            side_effect=make_discovery_urlopen({"is_person": True, "usable": True, "reason": "Clear person."}),
        ):
            v_res = validate_person_photo(image_data=TINY_DATA_URL, gemini_api_key="test-key")
        self.assertTrue(v_res["valid"])
        self.assertEqual(v_res["source"], "gemini")

        # 3) Image generation uses responseModalities=["TEXT","IMAGE"], reads inlineData/inline_data,
        #    and falls back to _discover_gemini_image_model when GEMINI_IMAGE_MODELS return 404
        captured_img_modalities = []

        def fake_image_discovery(req, timeout=30):
            url = req.full_url
            if url.endswith("/v1beta/models"):
                return FakeResp(
                    200,
                    {
                        "models": [
                            {"name": "models/gemini-nano-banana-3", "supportedGenerationMethods": ["generateContent"]}
                        ]
                    },
                )
            payload = json.loads(req.data.decode("utf-8"))
            captured_img_modalities.append(payload["generationConfig"]["responseModalities"])
            model = url.split("/models/")[1].split(":")[0]
            if model in GEMINI_IMAGE_MODELS:
                raise http_err(url, 404, f"models/{model} is not found")
            if model == "gemini-nano-banana-3":
                return FakeResp(
                    200,
                    {
                        "candidates": [
                            {
                                "content": {
                                    "parts": [
                                        {"text": "Generated."},
                                        {"inlineData": {"mimeType": "image/png", "data": TINY_PNG_B64}},
                                    ]
                                }
                            }
                        ]
                    },
                )
            raise AssertionError(f"Unexpected image model {model}")

        with mock.patch("urllib.request.urlopen", side_effect=fake_image_discovery):
            img_url, img_err = _call_gemini_image_with_error("test-key", "A coat")
        self.assertIsNone(img_err)
        self.assertEqual(img_url, f"data:image/png;base64,{TINY_PNG_B64}")
        self.assertTrue(all(m == ["TEXT", "IMAGE"] for m in captured_img_modalities))

    def test_check_gemini_features_and_endpoint(self) -> None:
        from app.ai_stylist import (
            FEATURE_CHECK_SWATCH_PROMPT,
            GEMINI_IMAGE_MODELS,
            check_gemini_features,
        )

        empty_res = check_gemini_features("")
        self.assertFalse(empty_res["valid"])
        self.assertFalse(empty_res["text_vision"]["ok"])
        self.assertFalse(empty_res["image_gen"]["ok"])
        self.assertFalse(empty_res["image_gen"]["paid_tier_required"])
        self.assertIn("Please enter a Gemini API key", empty_res["error"])

        class FakeResp:
            def __init__(self, status: int, body: dict):
                self.status = status
                self._raw = json.dumps(body).encode("utf-8")

            def read(self):
                return self._raw

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        # End-to-end free-tier probe with mocked urlopen (text_vision OK, image_gen 429 limit: 0)
        seen_image_prompts = []

        def free_tier_urlopen(req, timeout=20):
            url = req.full_url
            model = url.split("/models/")[1].split(":")[0]
            payload = json.loads(req.data.decode("utf-8"))
            if model in GEMINI_IMAGE_MODELS:
                seen_image_prompts.append(payload["contents"][0]["parts"][0]["text"])
                raise urllib.error.HTTPError(
                    url,
                    429,
                    "Too Many Requests",
                    {},
                    BytesIO(
                        json.dumps(
                            {
                                "error": {
                                    "message": "Quota exceeded for metric: generate_content_free_tier_requests, limit: 0"
                                }
                            }
                        ).encode("utf-8")
                    ),
                )
            return FakeResp(200, {"candidates": [{"content": {"parts": [{"text": "OK"}]}}]})

        with mock.patch("urllib.request.urlopen", side_effect=free_tier_urlopen):
            ft_res = check_gemini_features("free-tier-key")
        self.assertTrue(ft_res["valid"])
        self.assertTrue(ft_res["text_vision"]["ok"])
        self.assertEqual(ft_res["text_vision"]["model"], "gemini-3.5-flash-lite")
        self.assertFalse(ft_res["image_gen"]["ok"])
        self.assertTrue(ft_res["image_gen"]["paid_tier_required"])
        self.assertIn("Paid Tier", ft_res["image_gen"]["error"])
        self.assertTrue(all(p == FEATURE_CHECK_SWATCH_PROMPT for p in seen_image_prompts))

        auth_headers = {"X-Atelier-User-Email": "kelvinwong623@gmail.com"}

        # Blocked user cannot call /api/ai/check-features
        st, denied = api_req(
            self.base_url,
            "POST",
            "/api/ai/check-features",
            {"gemini_api_key": "abc"},
            extra_headers={"X-Atelier-User-Email": "stranger@example.com"},
        )
        self.assertEqual(st, 403)
        self.assertFalse(denied["allowed"])

        # Empty key rejected cleanly with 400
        st, bad = api_req(
            self.base_url,
            "POST",
            "/api/ai/check-features",
            {"gemini_api_key": ""},
            extra_headers=auth_headers,
        )
        self.assertEqual(st, 400)
        self.assertFalse(bad["text_vision"]["ok"])
        self.assertFalse(bad["image_gen"]["ok"])

        # Free Tier key via HTTP endpoint -> HTTP 200
        with mock.patch("server.check_ai_features", return_value=ft_res):
            st, ok_free = api_req(
                self.base_url,
                "POST",
                "/api/ai/check-features",
                {"provider": "gemini", "api_key": "free-tier-key"},
                extra_headers=auth_headers,
            )
        self.assertEqual(st, 200)
        self.assertTrue(ok_free["text_vision"]["ok"])
        self.assertFalse(ok_free["image_gen"]["ok"])
        self.assertTrue(ok_free["image_gen"]["paid_tier_required"])

    def test_multi_provider_and_studio_photo_endpoints(self) -> None:
        from app.ai_stylist import (
            check_ai_features,
            generate_studio_garment_photo,
            verify_ai_api_key,
        )

        class FakeResp:
            def __init__(self, status: int, body: dict):
                self.status = status
                self._raw = json.dumps(body).encode("utf-8")

            def read(self):
                return self._raw

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        # 1) OpenAI verify + check_ai_features + multipart studio photo (no response_format!)
        seen_openai = []

        def fake_openai(req, timeout=20):
            url = req.full_url
            seen_openai.append((url, dict(req.header_items()), req.data))
            if "/v1/chat/completions" in url:
                return FakeResp(200, {"choices": [{"message": {"content": "OK"}}]})
            if "/v1/images/edits" in url or "/v1/images/generations" in url:
                return FakeResp(200, {"data": [{"b64_json": TINY_PNG_B64}]})
            raise AssertionError(f"Unexpected OpenAI URL: {url}")

        with mock.patch("urllib.request.urlopen", side_effect=fake_openai):
            oa_ver = verify_ai_api_key("openai", "sk-test")
            self.assertTrue(oa_ver["valid"])
            self.assertEqual(oa_ver["provider"], "openai")
            oa_feat = check_ai_features("openai", "sk-test")
            self.assertTrue(oa_feat["valid"])
            self.assertTrue(oa_feat["text_vision"]["ok"])
            self.assertTrue(oa_feat["image_gen"]["ok"])
            self.assertFalse(oa_feat["image_gen"]["unsupported_by_provider"])
            studio_back = generate_studio_garment_photo(
                image_data=TINY_DATA_URL,
                side="back",
                item_name="Navy Zip Hoodie",
                category="tops",
                primary_color="Navy",
                extra_context="keep small chest logo, remove hanger",
                openai_api_key="sk-test",
            )
        self.assertTrue(studio_back["imageUrl"].startswith("data:image/jpeg;base64,"))
        self.assertEqual(studio_back["provider"], "openai")
        edit_calls = [c for c in seen_openai if "/v1/images/edits" in c[0]]
        self.assertEqual(len(edit_calls), 1)
        edit_raw = edit_calls[0][2].decode("latin-1")
        self.assertNotIn("response_format", edit_raw)
        self.assertIn("back view", edit_raw)
        self.assertIn("keep small chest logo, remove hanger", edit_raw)

        # 2) Claude verify + check_ai_features (image_gen unsupported) + vision ordering (image before text)
        claude_payloads = []

        def fake_claude(req, timeout=20):
            url = req.full_url
            payload = json.loads(req.data.decode("utf-8"))
            claude_payloads.append(payload)
            return FakeResp(200, {"content": [{"type": "text", "text": "OK"}]})

        with mock.patch("urllib.request.urlopen", side_effect=fake_claude):
            cl_ver = verify_ai_api_key("claude", "sk-ant-test")
            self.assertTrue(cl_ver["valid"])
            self.assertEqual(cl_ver["provider"], "claude")
            cl_feat = check_ai_features("claude", "sk-ant-test")
            self.assertTrue(cl_feat["valid"])
            self.assertTrue(cl_feat["text_vision"]["ok"])
            self.assertFalse(cl_feat["image_gen"]["ok"])
            self.assertTrue(cl_feat["image_gen"]["unsupported_by_provider"])

        # Claude-only studio photo returns clear unsupported warning without throwing
        no_img_claude = generate_studio_garment_photo(
            image_data=TINY_DATA_URL,
            side="front",
            claude_api_key="sk-ant-test",
        )
        self.assertIsNone(no_img_claude["imageUrl"])
        self.assertTrue(no_img_claude["unsupported_by_provider"])
        self.assertIn("Claude", no_img_claude["warning"])

        # Verify POST /api/studio-photo enforces auth and returns mocked image
        auth_headers = {"X-Atelier-User-Email": "kelvinwong623@gmail.com"}
        st_denied, _ = api_req(
            self.base_url,
            "POST",
            "/api/studio-photo",
            {"image_data": TINY_DATA_URL},
            extra_headers={"X-Atelier-User-Email": "stranger@example.com"},
        )
        self.assertEqual(st_denied, 403)

        with mock.patch(
            "server.generate_studio_garment_photo",
            return_value={"imageUrl": TINY_DATA_URL, "provider": "openai", "model": "gpt-image-1-mini", "paid_tier_required": False, "unsupported_by_provider": False, "warning": None},
        ):
            st_ok, ok_body = api_req(
                self.base_url,
                "POST",
                "/api/studio-photo",
                {"image_data": TINY_DATA_URL, "side": "front", "extra_context": "flat lay", "openai_api_key": "sk-test"},
                extra_headers=auth_headers,
            )
        self.assertEqual(st_ok, 200)
        self.assertEqual(ok_body["imageUrl"], TINY_DATA_URL)
        self.assertEqual(ok_body["provider"], "openai")

    def test_cloudflare_js_parity(self) -> None:
        from app.ai_stylist import GEMINI_IMAGE_MODELS, GEMINI_TEXT_VISION_MODELS

        js_ai = (ROOT / "functions" / "_lib" / "ai_stylist.js").read_text(encoding="utf-8")
        js_router = (ROOT / "functions" / "api" / "[[path]].js").read_text(encoding="utf-8")

        # Verify broken GET blocks were removed from functions/api/[[path]].js and check-features is wired
        get_section = js_router.split('if (method === "POST")')[0]
        self.assertNotIn("/api/validate-person-photo", get_section)
        self.assertNotIn("/api/explore-tryon", get_section)
        self.assertIn('path === "/api/ai/check-features"', js_router)
        self.assertIn("checkGeminiFeatures", js_router)
        post_section = js_router.split('if (method === "POST")')[1]
        self.assertIn('path === "/api/validate-person-photo"', post_section)
        self.assertIn('path === "/api/explore-tryon"', post_section)
        self.assertIn("timeOfDay", js_router)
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
        script = f"""
import assert from "node:assert/strict";
import * as ai from {json.dumps(js_url)};
import {{ onRequest }} from {json.dumps(router_url)};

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
    headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "kelvinwong623@gmail.com" }},
    body: JSON.stringify({{
      image_data: "{TINY_DATA_URL}",
      stats: {{ width: 320, height: 480, uniqueBuckets: 40, skinRatio: 0.12 }},
    }}),
  }}),
  env: {{}},
}});
assert.equal(postValidateOk.status, 200);
const postValidateOkJson = await postValidateOk.json();
assert.equal(postValidateOkJson.valid, true);

const postValidateEmpty = await onRequest({{
  request: new Request("https://example.test/api/validate-person-photo", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "kelvinwong623@gmail.com" }},
    body: JSON.stringify({{ image_data: "" }}),
  }}),
  env: {{}},
}});
assert.equal(postValidateEmpty.status, 400);

// Verify POST /api/explore-tryon is routed & tier-gated (403 on Tier 0, 400 on missing key, 200 with mocked image)
const postTryOnTier0 = await onRequest({{
  request: new Request("https://example.test/api/explore-tryon", {{
    method: "POST",
    headers: {{
      "Content-Type": "application/json",
      "X-Atelier-User-Email": "kelvinwong623@gmail.com",
      "X-Atelier-Dev-Tier": "0",
    }},
    body: JSON.stringify({{ title: "Test Look", pieces: [], model_photo_data: "{TINY_DATA_URL}" }}),
  }}),
  env: {{}},
}});
assert.equal(postTryOnTier0.status, 403);

const postTryOnNoKey = await onRequest({{
  request: new Request("https://example.test/api/explore-tryon", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "kelvinwong623@gmail.com" }},
    body: JSON.stringify({{ title: "Test Look", pieces: [], model_photo_data: "{TINY_DATA_URL}" }}),
  }}),
  env: {{}},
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
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "kelvinwong623@gmail.com" }},
      body: JSON.stringify({{
        title: "Minimalist Coat",
        pieces: [{{ colorName: "Camel", name: "Overcoat" }}],
        model_photo_data: "{TINY_DATA_URL}",
        gemini_api_key: "test-key",
      }}),
    }}),
    env: {{}},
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
    headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "kelvinwong623@gmail.com" }},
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
  env: {{}},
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
  env: {{}},
}});
assert.equal(blockedResp.status, 403);

const emptyKeyResp = await onRequest({{
  request: new Request("https://example.test/api/ai/check-features", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "kelvinwong623@gmail.com" }},
    body: JSON.stringify({{ gemini_api_key: "" }}),
  }}),
  env: {{}},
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
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "kelvinwong623@gmail.com" }},
      body: JSON.stringify({{
        image_data: "{TINY_DATA_URL}",
        side: "back",
        extra_context: "keep back print",
        openai_api_key: "sk-test",
      }}),
    }}),
    env: {{}},
  }});
  assert.equal(studioResp.status, 200);
  const studioJson = await studioResp.json();
  assert.equal(studioJson.provider, "openai");
  assert.ok(studioJson.imageUrl.startsWith("data:image/jpeg;base64,"));

  const clStudioResp = await onRequest({{
    request: new Request("https://example.test/api/studio-photo", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "kelvinwong623@gmail.com" }},
      body: JSON.stringify({{
        image_data: "{TINY_DATA_URL}",
        side: "front",
        claude_api_key: "sk-ant-test",
      }}),
    }}),
    env: {{}},
  }});
  assert.equal(clStudioResp.status, 200);
  const clStudioJson = await clStudioResp.json();
  assert.equal(clStudioJson.imageUrl, null);
  assert.equal(clStudioJson.unsupported_by_provider, true);
}} finally {{
  globalThis.fetch = origMpFetch;
}}

console.log("JS_PARITY_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module", "-e", script],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"Node parity failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("JS_PARITY_OK", proc.stdout)


if __name__ == "__main__":
    unittest.main()
