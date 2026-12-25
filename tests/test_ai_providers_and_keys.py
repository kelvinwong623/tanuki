"""AI provider routing, error classification, discovery fallback, and key ping tests."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import unittest
import urllib.error
import urllib.request
from io import BytesIO
from pathlib import Path
from unittest import mock

from tests.helpers import ROOT, TINY_DATA_URL, TINY_PNG_B64, StatelessServerTestCase, api_req


class TestAiProvidersAndKeys(StatelessServerTestCase):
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

        auth_headers = {"X-Atelier-User-Email": "admin@example.test"}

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
        auth_headers = {"X-Atelier-User-Email": "admin@example.test"}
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

    def test_zero_cost_gemini_key_ping_and_parity(self) -> None:
        free_secret = "SECRET-FREE-PING-KEY-111"
        paid_secret = "SECRET-PAID-PING-KEY-999"
        paid_headers = {"X-Atelier-User-Email": "paid@example.test"}
        real_urlopen = urllib.request.urlopen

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

        models_body = {
            "models": [
                {"name": "models/gemini-3.5-flash-lite", "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/gemini-3.1-flash-lite-image", "supportedGenerationMethods": ["generateContent"]},
            ]
        }
        seen_calls = []

        def fake_ping_ok(req, *args, **kwargs):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if url.startswith(self.base_url):
                return real_urlopen(req, *args, **kwargs)
            method = req.get_method()
            seen_calls.append((method, url, req.get_header("X-goog-api-key")))
            self.assertEqual(method, "GET")
            self.assertEqual(url, "https://generativelanguage.googleapis.com/v1beta/models")
            self.assertNotIn("generateContent", url)
            return FakeResp(200, models_body)

        with mock.patch.dict(
            os.environ,
            {"GEMINI_FREE_API_KEY": free_secret, "GEMINI_PAID_API_KEY": paid_secret},
            clear=False,
        ):
            with mock.patch("urllib.request.urlopen", side_effect=fake_ping_ok):
                st_ok, res_ok = api_req(
                    self.base_url,
                    "POST",
                    "/api/ai/check-features",
                    {"provider": "gemini", "use_owner_key": True, "zero_cost": True},
                    extra_headers=paid_headers,
                )
        self.assertEqual(st_ok, 200)
        self.assertEqual(len(seen_calls), 2)
        self.assertTrue(all(m == "GET" for m, _, _ in seen_calls))
        self.assertEqual({k for _, _, k in seen_calls}, {free_secret, paid_secret})
        self.assertTrue(res_ok["valid"])
        self.assertTrue(res_ok["zero_cost"])
        self.assertTrue(res_ok["split_keys"])
        self.assertTrue(res_ok["using_owner_key"])
        self.assertTrue(res_ok["free_vision_key"]["valid"])
        self.assertTrue(res_ok["paid_image_key"]["valid"])
        self.assertEqual(res_ok["free_vision_key"]["model_count"], 2)
        self.assertEqual(res_ok["free_vision_key"]["flash_model"], "gemini-3.5-flash-lite")
        self.assertEqual(res_ok["paid_image_key"]["image_model"], "gemini-3.1-flash-lite-image")
        res_ok_raw = json.dumps(res_ok)
        self.assertNotIn(free_secret, res_ok_raw)
        self.assertNotIn(paid_secret, res_ok_raw)

        # Error echoing raw keys must redact them cleanly
        err_calls = []

        def fake_ping_err(req, *args, **kwargs):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if url.startswith(self.base_url):
                return real_urlopen(req, *args, **kwargs)
            key_used = req.get_header("X-goog-api-key") or ""
            err_calls.append((req.get_method(), url))
            self.assertEqual(req.get_method(), "GET")
            raise urllib.error.HTTPError(
                url,
                400,
                "Bad Request",
                {},
                BytesIO(json.dumps({"error": {"message": f"Upstream rejected value {key_used}"}}).encode("utf-8")),
            )

        with mock.patch.dict(
            os.environ,
            {"GEMINI_FREE_API_KEY": free_secret, "GEMINI_PAID_API_KEY": paid_secret},
            clear=False,
        ):
            with mock.patch("urllib.request.urlopen", side_effect=fake_ping_err):
                st_err, res_err = api_req(
                    self.base_url,
                    "POST",
                    "/api/ai/check-features",
                    {"provider": "gemini", "use_owner_key": True, "zero_cost": True},
                    extra_headers=paid_headers,
                )
        self.assertEqual(st_err, 400)
        self.assertEqual(len(err_calls), 2)
        self.assertFalse(res_err["valid"])
        self.assertTrue(res_err["zero_cost"])
        self.assertFalse(res_err["free_vision_key"]["valid"])
        self.assertFalse(res_err["paid_image_key"]["valid"])
        res_err_raw = json.dumps(res_err)
        self.assertNotIn(free_secret, res_err_raw)
        self.assertNotIn(paid_secret, res_err_raw)
        self.assertIn("[REDACTED]", res_err["free_vision_key"]["error"])
        self.assertIn("[REDACTED]", res_err["paid_image_key"]["error"])

        # Unconfigured Gemini keys -> HTTP 400 with zero external requests
        no_key_calls = []

        def guard_no_key(req, *args, **kwargs):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if url.startswith(self.base_url):
                return real_urlopen(req, *args, **kwargs)
            no_key_calls.append(url)
            raise AssertionError(f"Unexpected external call: {url}")

        with mock.patch.dict(os.environ, {}, clear=False):
            for k in ("GEMINI_FREE_API_KEY", "GEMINI_PAID_API_KEY", "GEMINI_API_KEY"):
                os.environ.pop(k, None)
            with mock.patch("urllib.request.urlopen", side_effect=guard_no_key):
                st_none, res_none = api_req(
                    self.base_url,
                    "POST",
                    "/api/ai/check-features",
                    {"provider": "gemini", "use_owner_key": True, "zero_cost": True},
                    extra_headers=paid_headers,
                )
        self.assertEqual(st_none, 400)
        self.assertEqual(no_key_calls, [])
        self.assertFalse(res_none["valid"])
        self.assertTrue(res_none["zero_cost"])
        self.assertFalse(res_none["free_vision_key"]["configured"])
        self.assertFalse(res_none["paid_image_key"]["configured"])


if __name__ == "__main__":
    unittest.main()
