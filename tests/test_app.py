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
        cls._prev_env = {
            k: os.environ.get(k)
            for k in (
                "ATELIER_QUIET",
                "ADMIN_EMAILS",
                "PAID_TIER_EMAILS",
                "FREE_TIER_EMAILS",
                "DEVELOPER_EMAILS",
                "TIER2_EMAILS",
                "WHITELIST_EMAILS",
                "GEMINI_API_KEY",
                "GEMINI_FREE_API_KEY",
                "GEMINI_PAID_API_KEY",
                "OPENAI_API_KEY",
                "CLAUDE_API_KEY",
                "OWNER_WEEKLY_SCAN_LIMIT",
                "OWNER_WEEKLY_IMAGE_LIMIT",
                "OWNER_PAID_SPEND_LIMIT_CENTS",
                "REQUIRE_OAUTH_FOR_OWNER_KEY",
            )
        }
        os.environ["ATELIER_QUIET"] = "1"
        os.environ["ADMIN_EMAILS"] = "admin@example.test"
        os.environ["PAID_TIER_EMAILS"] = "paid@example.test,admin@example.test"
        os.environ["FREE_TIER_EMAILS"] = "free@example.test"
        for k in (
            "DEVELOPER_EMAILS",
            "TIER2_EMAILS",
            "WHITELIST_EMAILS",
            "GEMINI_API_KEY",
            "GEMINI_FREE_API_KEY",
            "GEMINI_PAID_API_KEY",
            "OPENAI_API_KEY",
            "CLAUDE_API_KEY",
            "OWNER_WEEKLY_SCAN_LIMIT",
            "OWNER_WEEKLY_IMAGE_LIMIT",
            "OWNER_PAID_SPEND_LIMIT_CENTS",
            "REQUIRE_OAUTH_FOR_OWNER_KEY",
        ):
            os.environ.pop(k, None)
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
        for k, v in cls._prev_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def test_whitelist_and_developer_accounts(self) -> None:
        # Site password gate
        st, wrong = api_req(self.base_url, "POST", "/api/access/unlock", {"password": "wrongpassword"})
        self.assertEqual(st, 403)
        self.assertFalse(wrong["unlocked"])

        st, ok = api_req(self.base_url, "POST", "/api/access/unlock", {"password": "kelvinwong"})
        self.assertEqual(st, 200)
        self.assertTrue(ok["unlocked"])

        # Admin account (Tier 3 Unlimited + Developer Tools + Usage Dashboard)
        st, dev = api_req(self.base_url, "POST", "/api/access/verify", {"email": "admin@example.test"})
        self.assertEqual(st, 200)
        self.assertTrue(dev["allowed"])
        self.assertTrue(dev["is_admin"])
        self.assertTrue(dev["is_developer"])
        self.assertTrue(dev["is_paid"])
        self.assertEqual(dev["role"], "admin")
        self.assertEqual(dev["tier"], 3)
        self.assertTrue(dev["features"]["all_features"])
        self.assertTrue(dev["features"]["developer_tools"])
        self.assertTrue(dev["features"]["cloud_storage"])
        self.assertTrue(dev["features"]["owner_ai_key"])
        self.assertTrue(dev["features"]["unlimited_ai"])
        self.assertTrue(dev["features"]["admin_usage_view"])

        # Paid Tier account (Tier 2 · 100/wk Owner Dev Key, not admin)
        st, paid = api_req(self.base_url, "POST", "/api/access/verify", {"email": "paid@example.test"})
        self.assertEqual(st, 200)
        self.assertTrue(paid["allowed"])
        self.assertFalse(paid["is_admin"])
        self.assertFalse(paid["is_developer"])
        self.assertTrue(paid["is_paid"])
        self.assertEqual(paid["role"], "paid")
        self.assertEqual(paid["tier"], 2)
        self.assertFalse(paid["features"]["all_features"])
        self.assertTrue(paid["features"]["cloud_storage"])
        self.assertTrue(paid["features"]["trip_planner"])
        self.assertTrue(paid["features"]["piece_suggester"])
        self.assertTrue(paid["features"]["owner_ai_key"])
        self.assertFalse(paid["features"]["unlimited_ai"])
        self.assertFalse(paid["features"]["admin_usage_view"])

        # Free Tier account (Tier 1, no Owner Dev Key, BYOK still allowed)
        st, member = api_req(self.base_url, "POST", "/api/access/verify", {"email": "free@example.test"})
        self.assertEqual(st, 200)
        self.assertTrue(member["allowed"])
        self.assertFalse(member["is_admin"])
        self.assertFalse(member["is_developer"])
        self.assertFalse(member["is_paid"])
        self.assertEqual(member["role"], "free")
        self.assertEqual(member["tier"], 1)
        self.assertFalse(member["features"]["all_features"])
        self.assertFalse(member["features"]["trip_planner"])
        self.assertFalse(member["features"]["owner_ai_key"])
        self.assertTrue(member["features"]["cloud_storage"])

        # Guest local-only account
        st, guest = api_req(self.base_url, "POST", "/api/access/verify", {"email": "guest@local.browser"})
        self.assertEqual(st, 200)
        self.assertTrue(guest["allowed"])
        self.assertTrue(guest["is_guest"])
        self.assertFalse(guest["is_developer"])
        self.assertFalse(guest["is_paid"])
        self.assertEqual(guest["role"], "guest")
        self.assertFalse(guest["features"]["cloud_storage"])
        self.assertFalse(guest["features"]["owner_ai_key"])

        # Blocked non-allowlisted account
        st, blocked = api_req(self.base_url, "POST", "/api/access/verify", {"email": "stranger@example.com"})
        self.assertEqual(st, 403)
        self.assertFalse(blocked["allowed"])
        self.assertFalse(blocked["features"]["owner_ai_key"])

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

    def test_encrypted_allowlists_and_owner_key_proxy(self) -> None:
        from app.access import evaluate_access

        # 1) Empty env -> zero hardcoded personal emails (only Guest allowed)
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertFalse(evaluate_access("anyone@example.com")["allowed"])
            self.assertTrue(evaluate_access("guest@local.browser")["allowed"])
            self.assertFalse(evaluate_access("guest@local.browser")["features"]["owner_ai_key"])

        # 2) Legacy env var fallback works when new vars are unset
        with mock.patch.dict(
            os.environ,
            {
                "DEVELOPER_EMAILS": "legacy-dev@example.test",
                "TIER2_EMAILS": "legacy-paid@example.test",
                "WHITELIST_EMAILS": "legacy-free@example.test",
            },
            clear=True,
        ):
            self.assertTrue(evaluate_access("legacy-dev@example.test")["is_admin"])
            self.assertTrue(evaluate_access("legacy-paid@example.test")["features"]["owner_ai_key"])
            self.assertTrue(evaluate_access("legacy-free@example.test")["allowed"])
            self.assertFalse(evaluate_access("legacy-free@example.test")["features"]["owner_ai_key"])

        # 3) Admin preview toggles gate owner_ai_key & unlimited_ai live (keeping admin_usage_view True)
        prev0 = evaluate_access("admin@example.test", dev_tier_override="0")
        prev1 = evaluate_access("admin@example.test", dev_tier_override="1")
        prev2 = evaluate_access("admin@example.test", dev_tier_override="2")
        prev3 = evaluate_access("admin@example.test", dev_tier_override="3")
        self.assertFalse(prev0["features"]["owner_ai_key"])
        self.assertFalse(prev1["features"]["owner_ai_key"])
        self.assertTrue(prev2["features"]["owner_ai_key"])
        self.assertFalse(prev2["features"]["unlimited_ai"])
        self.assertTrue(prev2["features"]["admin_usage_view"])
        self.assertTrue(prev3["features"]["owner_ai_key"])
        self.assertTrue(prev3["features"]["unlimited_ai"])
        self.assertEqual(prev3["tier"], 3)

        # 4) Server-side owner developer key proxy (never leaks raw secret)
        secret_free = "SECRET-OWNER-FREE-GEM-111"
        secret_paid = "SECRET-OWNER-PAID-GEM-999"
        secret_oai = "SECRET-OWNER-OAI-XYZ-888"
        from app.quota import reset_quota_store

        reset_quota_store()
        with mock.patch.dict(
            os.environ,
            {
                "GEMINI_FREE_API_KEY": secret_free,
                "GEMINI_PAID_API_KEY": secret_paid,
                "OPENAI_API_KEY": secret_oai,
            },
            clear=False,
        ):
            st, health = api_req(self.base_url, "GET", "/api/health")
            self.assertEqual(st, 200)
            self.assertTrue(health["has_server_free_vision_key"])
            self.assertTrue(health["has_server_paid_image_key"])
            self.assertTrue(health["has_server_gemini_key"])
            self.assertTrue(health["has_server_openai_key"])
            self.assertFalse(health["has_server_claude_key"])
            self.assertNotIn(secret_free, json.dumps(health))
            self.assertNotIn(secret_paid, json.dumps(health))
            self.assertNotIn(secret_oai, json.dumps(health))

            st, cfg = api_req(self.base_url, "GET", "/api/config")
            self.assertEqual(st, 200)
            self.assertTrue(cfg["has_server_free_vision_key"])
            self.assertTrue(cfg["has_server_paid_image_key"])
            self.assertEqual(cfg["owner_weekly_scan_limit"], 100)
            self.assertEqual(cfg["owner_weekly_image_limit"], 100)
            self.assertNotIn(secret_free, json.dumps(cfg))
            self.assertNotIn(secret_paid, json.dumps(cfg))

            # Paid user gets paid image key fallback on /api/studio-photo when passing no personal key
            with mock.patch("server.generate_studio_garment_photo", return_value={"imageUrl": TINY_DATA_URL, "provider": "gemini"}) as mocked_studio:
                st, ok_paid = api_req(
                    self.base_url,
                    "POST",
                    "/api/studio-photo",
                    {"image_data": TINY_DATA_URL},
                    extra_headers={"X-Atelier-User-Email": "paid@example.test"},
                )
            self.assertEqual(st, 200)
            self.assertEqual(mocked_studio.call_args.kwargs["gemini_api_key"], secret_paid)
            self.assertEqual(mocked_studio.call_args.kwargs["openai_api_key"], secret_oai)
            self.assertNotIn(secret_paid, json.dumps(ok_paid))
            self.assertEqual(ok_paid["quota"]["images_used"], 1)

            # Free user does NOT get server key fallback, but BYOK stays open
            with mock.patch("server.generate_studio_garment_photo", return_value={"imageUrl": None, "warning": "no key"}) as mocked_free:
                st, _ = api_req(
                    self.base_url,
                    "POST",
                    "/api/studio-photo",
                    {"image_data": TINY_DATA_URL},
                    extra_headers={"X-Atelier-User-Email": "free@example.test"},
                )
            self.assertEqual(st, 200)
            self.assertEqual(mocked_free.call_args.kwargs["gemini_api_key"], "")
            self.assertEqual(mocked_free.call_args.kwargs["openai_api_key"], "")

            with mock.patch("server.generate_studio_garment_photo", return_value={"imageUrl": TINY_DATA_URL, "provider": "openai"}) as mocked_byok:
                st, _ = api_req(
                    self.base_url,
                    "POST",
                    "/api/studio-photo",
                    {"image_data": TINY_DATA_URL, "openai_api_key": "user-own-key"},
                    extra_headers={"X-Atelier-User-Email": "free@example.test"},
                )
            self.assertEqual(st, 200)
            self.assertEqual(mocked_byok.call_args.kwargs["openai_api_key"], "user-own-key")
            self.assertEqual(mocked_byok.call_args.kwargs["gemini_api_key"], "")

            # Admin previewing Tier 1 (Free) does NOT get server key fallback
            with mock.patch("server.generate_studio_garment_photo", return_value={"imageUrl": None}) as mocked_prev1:
                st, _ = api_req(
                    self.base_url,
                    "POST",
                    "/api/studio-photo",
                    {"image_data": TINY_DATA_URL},
                    extra_headers={"X-Atelier-User-Email": "admin@example.test", "X-Atelier-Dev-Tier": "1"},
                )
            self.assertEqual(st, 200)
            self.assertEqual(mocked_prev1.call_args.kwargs["gemini_api_key"], "")

            # /api/ai/check-features with use_owner_key probes both keys & redacts raw keys
            with mock.patch(
                "server.check_ai_features",
                side_effect=[
                    {"valid": True, "text_vision": {"ok": True, "error": f"ok {secret_free}"}, "image_gen": {"ok": False}},
                    {"valid": True, "text_vision": {"ok": True}, "image_gen": {"ok": True, "error": f"paid {secret_paid}"}},
                ],
            ):
                st, chk = api_req(
                    self.base_url,
                    "POST",
                    "/api/ai/check-features",
                    {"provider": "gemini", "use_owner_key": True},
                    extra_headers={"X-Atelier-User-Email": "paid@example.test"},
                )
            self.assertEqual(st, 200)
            self.assertTrue(chk["using_owner_key"])
            self.assertTrue(chk["split_keys"])
            self.assertTrue(chk["text_vision"]["ok"])
            self.assertTrue(chk["image_gen"]["ok"])
            self.assertNotIn(secret_free, json.dumps(chk))
            self.assertNotIn(secret_paid, json.dumps(chk))

            # REQUIRE_OAUTH_FOR_OWNER_KEY="true" denies unverified Bearer-less owner key
            with mock.patch.dict(os.environ, {"REQUIRE_OAUTH_FOR_OWNER_KEY": "true"}, clear=False):
                with mock.patch("server.generate_studio_garment_photo", return_value={"imageUrl": None}) as mocked_req_oauth:
                    st, _ = api_req(
                        self.base_url,
                        "POST",
                        "/api/studio-photo",
                        {"image_data": TINY_DATA_URL},
                        extra_headers={"X-Atelier-User-Email": "paid@example.test"},
                    )
                self.assertEqual(st, 200)
                self.assertEqual(mocked_req_oauth.call_args.kwargs["gemini_api_key"], "")

    def test_dual_key_split_and_weekly_quota_throttling(self) -> None:
        from app.quota import reset_quota_store

        reset_quota_store()
        free_key = "FREE-VISION-ONLY-KEY-123"
        paid_key = "PAID-STUDIO-ONLY-KEY-456"

        # 1) When ONLY GEMINI_PAID_API_KEY is set, /api/analyze NEVER injects it (keeps scanning $0!)
        with mock.patch.dict(os.environ, {"GEMINI_PAID_API_KEY": paid_key}, clear=False):
            os.environ.pop("GEMINI_FREE_API_KEY", None)
            with mock.patch("server.analyze_garment", return_value={"category": "tops", "ai_source": "local-smart-scan"}) as m_scan:
                st, _ = api_req(
                    self.base_url,
                    "POST",
                    "/api/analyze",
                    {"image_data": TINY_DATA_URL},
                    extra_headers={"X-Atelier-User-Email": "paid@example.test"},
                )
            self.assertEqual(st, 200)
            self.assertEqual(m_scan.call_args.kwargs["gemini_api_key"], "")

        # 2) When ONLY GEMINI_FREE_API_KEY is set, /api/studio-photo NEVER injects it
        with mock.patch.dict(os.environ, {"GEMINI_FREE_API_KEY": free_key}, clear=False):
            os.environ.pop("GEMINI_PAID_API_KEY", None)
            with mock.patch("server.generate_studio_garment_photo", return_value={"imageUrl": None}) as m_img:
                st, _ = api_req(
                    self.base_url,
                    "POST",
                    "/api/studio-photo",
                    {"image_data": TINY_DATA_URL},
                    extra_headers={"X-Atelier-User-Email": "paid@example.test"},
                )
            self.assertEqual(st, 200)
            self.assertEqual(m_img.call_args.kwargs["gemini_api_key"], "")

        # 3) Weekly throttling (limit=2) for Paid vs. Admin unlimited vs. Admin preview Tier 2
        with mock.patch.dict(
            os.environ,
            {
                "GEMINI_FREE_API_KEY": free_key,
                "GEMINI_PAID_API_KEY": paid_key,
                "OWNER_WEEKLY_SCAN_LIMIT": "2",
                "OWNER_WEEKLY_IMAGE_LIMIT": "2",
            },
            clear=False,
        ):
            # Scans 1 & 2 succeed and increment Paid user's counter
            for expected_used in (1, 2):
                with mock.patch("server.analyze_garment", return_value={"category": "tops", "ai_source": "gemini"}) as m_scan:
                    st, r = api_req(
                        self.base_url,
                        "POST",
                        "/api/analyze",
                        {"image_data": TINY_DATA_URL},
                        extra_headers={"X-Atelier-User-Email": "paid@example.test"},
                    )
                self.assertEqual(st, 200)
                self.assertEqual(m_scan.call_args.kwargs["gemini_api_key"], free_key)
                self.assertEqual(r["quota"]["scans_used"], expected_used)

            # Scan 3 is throttled (no key injected, quota_exceeded=True)
            with mock.patch("server.analyze_garment", return_value={"category": "tops", "ai_source": "local-smart-scan"}) as m_scan3:
                st, r3 = api_req(
                    self.base_url,
                    "POST",
                    "/api/analyze",
                    {"image_data": TINY_DATA_URL},
                    extra_headers={"X-Atelier-User-Email": "paid@example.test"},
                )
            self.assertEqual(st, 200)
            self.assertEqual(m_scan3.call_args.kwargs["gemini_api_key"], "")
            self.assertTrue(r3["analysis"]["quota_exceeded"])
            self.assertEqual(r3["quota"]["scans_used"], 2)

            # Paid user BYOK key bypasses weekly owner throttle cleanly
            with mock.patch("server.analyze_garment", return_value={"category": "tops", "ai_source": "gemini"}) as m_byok:
                st, _ = api_req(
                    self.base_url,
                    "POST",
                    "/api/analyze",
                    {"image_data": TINY_DATA_URL, "gemini_api_key": "user-byok-key"},
                    extra_headers={"X-Atelier-User-Email": "paid@example.test"},
                )
            self.assertEqual(st, 200)
            self.assertEqual(m_byok.call_args.kwargs["gemini_api_key"], "user-byok-key")

            # Studio photos 1 & 2 succeed; photo 3 is throttled without calling provider
            for _ in range(2):
                with mock.patch("server.generate_studio_garment_photo", return_value={"imageUrl": TINY_DATA_URL, "provider": "gemini"}):
                    st, sr = api_req(
                        self.base_url,
                        "POST",
                        "/api/studio-photo",
                        {"image_data": TINY_DATA_URL},
                        extra_headers={"X-Atelier-User-Email": "paid@example.test"},
                    )
                self.assertEqual(st, 200)
            with mock.patch("server.generate_studio_garment_photo") as m_blocked_img:
                st, sr3 = api_req(
                    self.base_url,
                    "POST",
                    "/api/studio-photo",
                    {"image_data": TINY_DATA_URL},
                    extra_headers={"X-Atelier-User-Email": "paid@example.test"},
                )
            self.assertEqual(st, 200)
            m_blocked_img.assert_not_called()
            self.assertIsNone(sr3["imageUrl"])
            self.assertTrue(sr3["quota_exceeded"])

            # Admin Tier 3 is UNLIMITED past limit=2
            for _ in range(3):
                with mock.patch("server.analyze_garment", return_value={"category": "tops", "ai_source": "gemini"}) as m_adm:
                    st, ar = api_req(
                        self.base_url,
                        "POST",
                        "/api/analyze",
                        {"image_data": TINY_DATA_URL},
                        extra_headers={"X-Atelier-User-Email": "admin@example.test"},
                    )
                self.assertEqual(st, 200)
                self.assertEqual(m_adm.call_args.kwargs["gemini_api_key"], free_key)
                self.assertTrue(ar["quota"]["unlimited_ai"])

            # Admin previewing Tier 2 IS throttled once already at >=2 scans
            with mock.patch("server.analyze_garment", return_value={"category": "tops", "ai_source": "local-smart-scan"}) as m_adm_p2:
                st, ar_p2 = api_req(
                    self.base_url,
                    "POST",
                    "/api/analyze",
                    {"image_data": TINY_DATA_URL},
                    extra_headers={"X-Atelier-User-Email": "admin@example.test", "X-Atelier-Dev-Tier": "2"},
                )
            self.assertEqual(st, 200)
            self.assertEqual(m_adm_p2.call_args.kwargs["gemini_api_key"], "")
            self.assertTrue(ar_p2["analysis"]["quota_exceeded"])

            # Admin usage dashboard + RBAC + reset
            st_deny_free, _ = api_req(self.base_url, "GET", "/api/admin/usage", extra_headers={"X-Atelier-User-Email": "free@example.test"})
            st_deny_paid, _ = api_req(self.base_url, "GET", "/api/admin/usage", extra_headers={"X-Atelier-User-Email": "paid@example.test"})
            self.assertEqual(st_deny_free, 403)
            self.assertEqual(st_deny_paid, 403)

            st_usage, usage = api_req(self.base_url, "GET", "/api/admin/usage", extra_headers={"X-Atelier-User-Email": "admin@example.test"})
            self.assertEqual(st_usage, 200)
            self.assertEqual(usage["total_scans"], 5)
            self.assertEqual(usage["total_images"], 2)

            st_reset, reset_res = api_req(
                self.base_url,
                "POST",
                "/api/admin/usage/reset",
                {"email": "paid@example.test"},
                extra_headers={"X-Atelier-User-Email": "admin@example.test"},
            )
            self.assertEqual(st_reset, 200)
            self.assertTrue(reset_res["reset"])

            # Google Free Tier 429 on GEMINI_FREE_API_KEY increments free_tier_hits, NOT scans_used
            with mock.patch(
                "server.analyze_garment",
                return_value={"category": "tops", "ai_source": "local-smart-scan", "ai_warning": "Quota exceeded 429"},
            ):
                st, r429 = api_req(
                    self.base_url,
                    "POST",
                    "/api/analyze",
                    {"image_data": TINY_DATA_URL},
                    extra_headers={"X-Atelier-User-Email": "paid@example.test"},
                )
            self.assertEqual(st, 200)
            self.assertTrue(r429["analysis"]["free_tier_exhausted"])
            self.assertIn("no paid credits were used", r429["analysis"]["ai_warning"])
            self.assertEqual(r429["quota"]["scans_used"], 0)
            self.assertEqual(r429["quota"]["free_tier_hits"], 1)

            st_q, q_paid = api_req(self.base_url, "GET", "/api/quota", extra_headers={"X-Atelier-User-Email": "paid@example.test"})
            self.assertEqual(st_q, 200)
            self.assertEqual(q_paid["free_tier_hits"], 1)
            self.assertTrue(q_paid["has_server_free_vision_key"])
            self.assertTrue(q_paid["has_server_paid_image_key"])

    def test_stateless_endpoints_multicolor_and_subcategories(self) -> None:
        auth_headers = {"X-Atelier-User-Email": "admin@example.test"}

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
        front_back_items = [i for i in starter["items"] if i.get("back_image_data", "").startswith("data:image/svg+xml;base64,")]
        self.assertEqual(len(front_back_items), 7)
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

    def test_paid_spend_cap_enforcement_and_reset(self) -> None:
        from app.quota import estimate_paid_image_cost_cents, reset_quota_store

        reset_quota_store()
        self.assertEqual(estimate_paid_image_cost_cents("gemini"), 4)
        self.assertEqual(estimate_paid_image_cost_cents("openai", "low"), 2)
        self.assertEqual(estimate_paid_image_cost_cents("openai", "high"), 5)
        self.assertEqual(estimate_paid_image_cost_cents("unknown"), 0)

        # Default config exposes $10.00 hard paid spend cap
        st_cfg, cfg = api_req(self.base_url, "GET", "/api/config")
        self.assertEqual(st_cfg, 200)
        self.assertEqual(cfg["owner_paid_spend_limit_cents"], 1000)
        self.assertEqual(cfg["owner_paid_spend_limit_usd"], "10.00")

        free_key = "FREE-VISION-SPEND-TEST-111"
        paid_key = "PAID-IMAGE-SPEND-TEST-999"
        paid_headers = {"X-Atelier-User-Email": "paid@example.test"}
        free_headers = {"X-Atelier-User-Email": "free@example.test"}
        admin_headers = {"X-Atelier-User-Email": "admin@example.test"}

        with mock.patch.dict(
            os.environ,
            {
                "GEMINI_FREE_API_KEY": free_key,
                "GEMINI_PAID_API_KEY": paid_key,
                "OWNER_PAID_SPEND_LIMIT_CENTS": "8",
                "OWNER_WEEKLY_IMAGE_LIMIT": "100",
                "OWNER_WEEKLY_SCAN_LIMIT": "100",
            },
            clear=False,
        ):
            st_cfg_override, cfg_override = api_req(self.base_url, "GET", "/api/config")
            self.assertEqual(st_cfg_override, 200)
            self.assertEqual(cfg_override["owner_paid_spend_limit_cents"], 8)
            self.assertEqual(cfg_override["owner_paid_spend_limit_usd"], "0.08")

            # Failed studio generation (imageUrl=None) does NOT increment spend
            with mock.patch(
                "server.generate_studio_garment_photo",
                return_value={"imageUrl": None, "provider": "gemini", "warning": "Transient error"},
            ):
                st_fail, fail_body = api_req(
                    self.base_url,
                    "POST",
                    "/api/studio-photo",
                    {"image_data": TINY_DATA_URL},
                    extra_headers=paid_headers,
                )
            self.assertEqual(st_fail, 200)
            self.assertEqual(fail_body["quota"]["paid_spend_cents"], 0)
            self.assertEqual(fail_body["quota"]["images_used"], 0)
            self.assertFalse(fail_body["quota"]["paid_spend_cap_reached"])

            # Tier 2 Paid user: 1st call -> 4c, 2nd call -> 8c (cap reached!)
            with mock.patch(
                "server.generate_studio_garment_photo",
                return_value={"imageUrl": TINY_DATA_URL, "provider": "gemini"},
            ) as m_gen:
                st1, r1 = api_req(
                    self.base_url,
                    "POST",
                    "/api/studio-photo",
                    {"image_data": TINY_DATA_URL},
                    extra_headers=paid_headers,
                )
                st2, r2 = api_req(
                    self.base_url,
                    "POST",
                    "/api/studio-photo",
                    {"image_data": TINY_DATA_URL},
                    extra_headers=paid_headers,
                )
            self.assertEqual(m_gen.call_count, 2)
            self.assertEqual(st1, 200)
            self.assertEqual(r1["quota"]["paid_spend_cents"], 4)
            self.assertEqual(r1["quota"]["paid_spend_usd"], "0.04")
            self.assertEqual(r1["quota"]["paid_spend_remaining_cents"], 4)
            self.assertFalse(r1["quota"]["paid_spend_cap_reached"])
            self.assertEqual(st2, 200)
            self.assertEqual(r2["quota"]["paid_spend_cents"], 8)
            self.assertEqual(r2["quota"]["paid_spend_usd"], "0.08")
            self.assertEqual(r2["quota"]["paid_spend_remaining_cents"], 0)
            self.assertTrue(r2["quota"]["paid_spend_cap_reached"])

            # 3rd call for Tier 2 Paid is hard-blocked without calling generator
            with mock.patch("server.generate_studio_garment_photo") as m_blocked:
                st3, r3 = api_req(
                    self.base_url,
                    "POST",
                    "/api/studio-photo",
                    {"image_data": TINY_DATA_URL},
                    extra_headers=paid_headers,
                )
            self.assertEqual(st3, 200)
            m_blocked.assert_not_called()
            self.assertIsNone(r3["imageUrl"])
            self.assertTrue(r3["spend_cap_exceeded"])
            self.assertTrue(r3["quota_exceeded"])
            self.assertIn("0.08", r3["warning"])

            # Personal BYOK key on Tier 1 Free & Tier 2 Paid bypasses cap and does NOT increment owner spend
            for headers, byok_key in ((free_headers, "tier1-byok-key"), (paid_headers, "tier2-byok-key")):
                with mock.patch(
                    "server.generate_studio_garment_photo",
                    return_value={"imageUrl": TINY_DATA_URL, "provider": "gemini"},
                ) as m_byok:
                    st_byok, r_byok = api_req(
                        self.base_url,
                        "POST",
                        "/api/studio-photo",
                        {"image_data": TINY_DATA_URL, "gemini_api_key": byok_key},
                        extra_headers=headers,
                    )
                self.assertEqual(st_byok, 200)
                self.assertEqual(m_byok.call_args.kwargs["gemini_api_key"], byok_key)
                self.assertEqual(r_byok["imageUrl"], TINY_DATA_URL)
            self.assertEqual(r_byok["quota"]["paid_spend_cents"], 8)
            self.assertEqual(r_byok["quota"]["images_used"], 2)

            # Tier 3 Admin (unlimited_ai=True) is NEVER blocked above 8c and still records spend
            for expected_cents in (4, 8, 12):
                with mock.patch(
                    "server.generate_studio_garment_photo",
                    return_value={"imageUrl": TINY_DATA_URL, "provider": "gemini"},
                ) as m_adm:
                    st_adm, r_adm = api_req(
                        self.base_url,
                        "POST",
                        "/api/studio-photo",
                        {"image_data": TINY_DATA_URL},
                        extra_headers=admin_headers,
                    )
                self.assertEqual(st_adm, 200)
                self.assertEqual(m_adm.call_args.kwargs["gemini_api_key"], paid_key)
                self.assertEqual(r_adm["imageUrl"], TINY_DATA_URL)
                self.assertTrue(r_adm["quota"]["unlimited_ai"])
                self.assertFalse(r_adm["quota"]["paid_spend_cap_reached"])
                self.assertIsNone(r_adm["quota"]["paid_spend_remaining_cents"])
                self.assertEqual(r_adm["quota"]["paid_spend_cents"], expected_cents)

            st_usage, usage = api_req(self.base_url, "GET", "/api/admin/usage", extra_headers=admin_headers)
            self.assertEqual(st_usage, 200)
            self.assertEqual(usage["total_spend_cents"], 20)
            self.assertEqual(usage["total_spend_usd"], "0.20")
            self.assertEqual(usage["paid_spend_limit_cents"], 8)

            # /api/explore-generate: $0 vision text still runs while image step reports image_spend_cap_exceeded
            with mock.patch(
                "server.generate_explore_look",
                return_value={
                    "id": "exp-mock-1",
                    "title": "Spend Cap Look",
                    "imageUrl": "/explore/female/editorial-balanced.jpg",
                    "imageGeneratedByUserKey": False,
                    "imageProvider": None,
                },
            ) as m_exp:
                st_exp, exp_body = api_req(
                    self.base_url,
                    "POST",
                    "/api/explore-generate",
                    {"gender": "female", "style_prompt": "minimal"},
                    extra_headers=paid_headers,
                )
            self.assertEqual(st_exp, 200)
            self.assertEqual(m_exp.call_args.kwargs["gemini_api_key"], free_key)
            self.assertEqual(m_exp.call_args.kwargs["gemini_image_api_key"], "")
            self.assertEqual(m_exp.call_args.kwargs["openai_api_key"], "")
            self.assertTrue(exp_body["look"]["image_quota_exceeded"])
            self.assertTrue(exp_body["look"]["image_spend_cap_exceeded"])
            self.assertTrue(exp_body["look"].get("image_warning"))
            self.assertEqual(exp_body["quota"]["scans_used"], 1)
            self.assertEqual(exp_body["quota"]["images_used"], 2)
            self.assertEqual(exp_body["quota"]["paid_spend_cents"], 8)

            # /api/explore-tryon returns 429 with spend_cap_exceeded=True when spend cap reached
            with mock.patch("server.generate_trend_tryon") as m_tryon:
                st_tryon, tryon_body = api_req(
                    self.base_url,
                    "POST",
                    "/api/explore-tryon",
                    {"title": "Test Look", "pieces": [], "model_photo_data": TINY_DATA_URL},
                    extra_headers=paid_headers,
                )
            self.assertEqual(st_tryon, 429)
            m_tryon.assert_not_called()
            self.assertTrue(tryon_body["quota_exceeded"])
            self.assertTrue(tryon_body["spend_cap_exceeded"])
            self.assertIn("0.08", tryon_body["error"])

            # Tier 3 Admin on /api/explore-tryon above cap succeeds and records spend
            with mock.patch(
                "server.generate_trend_tryon",
                return_value={"imageUrl": TINY_DATA_URL, "provider": "gemini"},
            ):
                st_adm_tryon, adm_tryon = api_req(
                    self.base_url,
                    "POST",
                    "/api/explore-tryon",
                    {"title": "Admin Look", "pieces": [], "model_photo_data": TINY_DATA_URL},
                    extra_headers=admin_headers,
                )
            self.assertEqual(st_adm_tryon, 200)
            self.assertEqual(adm_tryon["quota"]["paid_spend_cents"], 16)

            # reset_spend=False clears weekly counters while preserving lifetime paid_spend_cents
            st_reset_soft, reset_soft = api_req(
                self.base_url,
                "POST",
                "/api/admin/usage/reset",
                {"email": "paid@example.test", "reset_spend": False},
                extra_headers=admin_headers,
            )
            self.assertEqual(st_reset_soft, 200)
            self.assertTrue(reset_soft["reset"])
            self.assertFalse(reset_soft["reset_spend"])
            st_q_after_soft, q_soft = api_req(self.base_url, "GET", "/api/quota", extra_headers=paid_headers)
            self.assertEqual(st_q_after_soft, 200)
            self.assertEqual(q_soft["scans_used"], 0)
            self.assertEqual(q_soft["images_used"], 0)
            self.assertEqual(q_soft["paid_spend_cents"], 8)
            self.assertTrue(q_soft["paid_spend_cap_reached"])

            # Still blocked after weekly-only reset
            with mock.patch("server.generate_studio_garment_photo") as m_still_blocked:
                st_sb, sb = api_req(
                    self.base_url,
                    "POST",
                    "/api/studio-photo",
                    {"image_data": TINY_DATA_URL},
                    extra_headers=paid_headers,
                )
            self.assertEqual(st_sb, 200)
            m_still_blocked.assert_not_called()
            self.assertTrue(sb["spend_cap_exceeded"])

            # reset_spend=True clears lifetime paid_spend_cents too, unblocking Paid user
            st_reset_hard, reset_hard = api_req(
                self.base_url,
                "POST",
                "/api/admin/usage/reset",
                {"email": "paid@example.test", "reset_spend": True},
                extra_headers=admin_headers,
            )
            self.assertEqual(st_reset_hard, 200)
            self.assertTrue(reset_hard["reset_spend"])
            st_q_after_hard, q_hard = api_req(self.base_url, "GET", "/api/quota", extra_headers=paid_headers)
            self.assertEqual(st_q_after_hard, 200)
            self.assertEqual(q_hard["paid_spend_cents"], 0)
            self.assertFalse(q_hard["paid_spend_cap_reached"])

            with mock.patch(
                "server.generate_studio_garment_photo",
                return_value={"imageUrl": TINY_DATA_URL, "provider": "gemini"},
            ):
                st_unblocked, unblocked = api_req(
                    self.base_url,
                    "POST",
                    "/api/studio-photo",
                    {"image_data": TINY_DATA_URL},
                    extra_headers=paid_headers,
                )
            self.assertEqual(st_unblocked, 200)
            self.assertEqual(unblocked["imageUrl"], TINY_DATA_URL)
            self.assertEqual(unblocked["quota"]["paid_spend_cents"], 4)

    def test_match_outfit_photo_endpoint_and_isolation(self) -> None:
        from app.quota import reset_quota_store

        reset_quota_store()
        paid_headers = {"X-Atelier-User-Email": "paid@example.test"}
        wardrobe = [
            {
                "id": "top-navy",
                "name": "Navy Merino Crew",
                "category": "tops",
                "primary_color": "Classic Navy",
                "primary_hex": "#1E3A5F",
                "formality": 2,
            },
            {
                "id": "bottom-charcoal",
                "name": "Charcoal Wool Trousers",
                "category": "bottoms",
                "primary_color": "Charcoal",
                "primary_hex": "#3F3F46",
                "formality": 4,
            },
            {
                "id": "shoes-white",
                "name": "White Leather Sneakers",
                "category": "shoes",
                "primary_color": "White",
                "primary_hex": "#F5F5F4",
                "formality": 2,
            },
            {
                "id": "outer-black",
                "name": "Black Overcoat",
                "category": "outerwear",
                "primary_color": "Black",
                "primary_hex": "#18181B",
                "formality": 4,
            },
        ]

        # 1) Non-allowlisted -> 403; empty image_data -> 400; non-list wardrobe -> 400
        st_deny, _ = api_req(
            self.base_url,
            "POST",
            "/api/match-outfit-photo",
            {"image_data": TINY_DATA_URL, "wardrobe": wardrobe},
            extra_headers={"X-Atelier-User-Email": "stranger@example.com"},
        )
        self.assertEqual(st_deny, 403)

        st_empty, err_empty = api_req(
            self.base_url,
            "POST",
            "/api/match-outfit-photo",
            {"image_data": "   ", "wardrobe": wardrobe},
            extra_headers=paid_headers,
        )
        self.assertEqual(st_empty, 400)
        self.assertIn("image_data", err_empty["error"])

        st_bad_w, _ = api_req(
            self.base_url,
            "POST",
            "/api/match-outfit-photo",
            {"image_data": TINY_DATA_URL, "wardrobe": "not-a-list"},
            extra_headers=paid_headers,
        )
        self.assertEqual(st_bad_w, 400)

        # 2) Strict key isolation: ONLY GEMINI_PAID_API_KEY set -> NEVER uses paid key, runs local fallback cleanly
        real_urlopen = urllib.request.urlopen
        external_calls = []

        def guard_external_urlopen(req, *args, **kwargs):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if url.startswith(self.base_url):
                return real_urlopen(req, *args, **kwargs)
            external_calls.append(url)
            raise AssertionError(f"Unexpected external call: {url}")

        with mock.patch.dict(os.environ, {"GEMINI_PAID_API_KEY": "PAID-ONLY-MUST-NOT-USE"}, clear=False):
            os.environ.pop("GEMINI_FREE_API_KEY", None)
            with mock.patch("urllib.request.urlopen", side_effect=guard_external_urlopen):
                st_iso, iso_res = api_req(
                    self.base_url,
                    "POST",
                    "/api/match-outfit-photo",
                    {
                        "image_data": TINY_DATA_URL,
                        "wardrobe": wardrobe,
                        "color_bands": {
                            "top_hex": "#203C60",
                            "outerwear_hex": "#FF6B00",  # far from black overcoat -> unmatched!
                            "bottom_hex": "#3B3B42",
                            "shoes_hex": "#EFEFEE",
                        },
                    },
                    extra_headers=paid_headers,
                )
        self.assertEqual(st_iso, 200)
        self.assertEqual(external_calls, [])
        self.assertEqual(iso_res["source"], "local-color-match")
        matched_by_role = {m["role"]: m for m in iso_res["matched_items"]}
        self.assertEqual(matched_by_role["top"]["item_id"], "top-navy")
        self.assertEqual(matched_by_role["bottom"]["item_id"], "bottom-charcoal")
        self.assertEqual(matched_by_role["shoes"]["item_id"], "shoes-white")
        self.assertNotIn("outerwear", matched_by_role)
        self.assertEqual(len(iso_res["unmatched_items"]), 1)
        self.assertEqual(iso_res["unmatched_items"][0]["role"], "outerwear")
        self.assertEqual(iso_res["unmatched_items"][0]["category"], "outerwear")
        # Average formality of (2 + 4 + 2) / 3 = 2.67 -> semi_formal
        self.assertEqual(iso_res["formality_estimate"], "semi_formal")
        # Local fallback must not charge scan quota or paid spend
        self.assertEqual(iso_res["quota"]["scans_used"], 0)
        self.assertEqual(iso_res["quota"]["paid_spend_cents"], 0)

        # 3) Mocked AI vision response filters hallucinated IDs, deduplicates valid IDs,
        #    clamps confidence and formality_estimate, and charges 1 Free Vision scan
        class FakeResp:
            def __init__(self, body: dict):
                self._raw = json.dumps(body).encode("utf-8")

            def read(self):
                return self._raw

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        ai_payload = {
            "outfit_name": "City Commute Layers",
            "formality_estimate": "smart casual",
            "detected_colors": [
                {"name": "Ivory", "hex": "#fff"},
                {"name": "Duplicate White", "hex": "#FFFFFF"},
                {"name": "Invalid", "hex": "not-hex"},
            ],
            "matched_items": [
                {"item_id": "top-navy", "role": "top", "confidence": 1.9, "reason": "Exact navy knit"},
                {"item_id": "top-navy", "role": "top", "confidence": 0.4, "reason": "Duplicate should drop"},
                {"item_id": "hallucinated-999", "role": "bottom", "confidence": 0.99, "reason": "Should filter"},
                {"item_id": "bottom-charcoal", "role": "bottom", "confidence": -0.4, "reason": "Low conf"},
                {"item_id": "shoes-white", "role": "shoes", "confidence": "invalid", "reason": "Fallback conf"},
            ],
            "unmatched_items": [
                {"role": "bag", "description": "Brown tote", "color": "Cognac", "category": "bogus_cat"}
            ],
        }
        seen_keys = []

        def fake_vision_urlopen(req, *args, **kwargs):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if url.startswith(self.base_url):
                return real_urlopen(req, *args, **kwargs)
            seen_keys.append(req.get_header("X-goog-api-key"))
            return FakeResp({"candidates": [{"content": {"parts": [{"text": json.dumps(ai_payload)}]}}]})

        with mock.patch.dict(
            os.environ,
            {"GEMINI_FREE_API_KEY": "FREE-MATCH-KEY-123", "GEMINI_PAID_API_KEY": "PAID-MATCH-KEY-999"},
            clear=False,
        ):
            with mock.patch("urllib.request.urlopen", side_effect=fake_vision_urlopen):
                st_ai, ai_res = api_req(
                    self.base_url,
                    "POST",
                    "/api/match-outfit-photo",
                    {"image_data": TINY_DATA_URL, "wardrobe": wardrobe},
                    extra_headers=paid_headers,
                )
        self.assertEqual(st_ai, 200)
        self.assertEqual(seen_keys, ["FREE-MATCH-KEY-123"])
        self.assertEqual(ai_res["source"], "gemini")
        self.assertEqual(ai_res["outfit_name"], "City Commute Layers")
        self.assertEqual(ai_res["formality_estimate"], "semi_formal")
        self.assertEqual(ai_res["detected_colors"], [{"name": "Ivory", "hex": "#FFFFFF"}])
        self.assertEqual(
            [m["item_id"] for m in ai_res["matched_items"]],
            ["top-navy", "bottom-charcoal", "shoes-white"],
        )
        self.assertEqual([m["confidence"] for m in ai_res["matched_items"]], [1.0, 0.0, 0.7])
        self.assertEqual(ai_res["unmatched_items"][0]["category"], "tops")
        self.assertEqual(ai_res["quota"]["scans_used"], 1)
        self.assertEqual(ai_res["quota"]["paid_spend_cents"], 0)

        # Verify formality clamping helper edge cases directly
        from app.ai_stylist import _clamp_formality_label

        self.assertEqual(_clamp_formality_label("black-tie"), "formal")
        self.assertEqual(_clamp_formality_label("business casual"), "semi_formal")
        self.assertEqual(_clamp_formality_label("unknown_vibe"), "casual")

    def test_shop_fit_check_and_product_url(self) -> None:
        import base64
        import socket
        from app.quota import reset_quota_store

        reset_quota_store()
        paid_headers = {"X-Atelier-User-Email": "paid@example.test"}
        base_wardrobe = [
            {
                "id": "bot-charcoal",
                "name": "Charcoal Tailored Trousers",
                "category": "bottoms",
                "subcategory": "Tailored Trousers",
                "primary_color": "Charcoal",
                "primary_hex": "#3F3F46",
                "formality": 3,
                "seasons": ["spring", "fall", "winter"],
                "temp_min_f": 40,
                "temp_max_f": 78,
            },
            {
                "id": "shoe-white",
                "name": "White Leather Sneakers",
                "category": "shoes",
                "subcategory": "Low-Top Sneakers",
                "primary_color": "White",
                "primary_hex": "#F5F5F4",
                "formality": 2,
                "seasons": ["spring", "summer", "fall"],
                "temp_min_f": 45,
                "temp_max_f": 88,
            },
            {
                "id": "out-camel",
                "name": "Camel Wool Overcoat",
                "category": "outerwear",
                "subcategory": "Overcoat",
                "primary_color": "Camel",
                "primary_hex": "#C19A6B",
                "formality": 3,
                "seasons": ["fall", "winter"],
                "temp_min_f": 30,
                "temp_max_f": 68,
            },
        ]
        dup_top = {
            "id": "top-navy-dup",
            "name": "Navy Crewneck Sweater",
            "category": "tops",
            "subcategory": "Crewneck Sweater",
            "primary_color": "Classic Navy",
            "primary_hex": "#1E3A5F",
            "formality": 2,
            "seasons": ["spring", "fall", "winter"],
            "temp_min_f": 40,
            "temp_max_f": 75,
        }
        wardrobe_with_dup = [dup_top, *base_wardrobe]

        # 1) Auth & validation errors
        st_deny, _ = api_req(
            self.base_url,
            "POST",
            "/api/shop-fit-check",
            {"image_data": TINY_DATA_URL, "wardrobe": base_wardrobe},
            extra_headers={"X-Atelier-User-Email": "stranger@example.com"},
        )
        self.assertEqual(st_deny, 403)

        st_empty, err_empty = api_req(
            self.base_url,
            "POST",
            "/api/shop-fit-check",
            {"wardrobe": base_wardrobe},
            extra_headers=paid_headers,
        )
        self.assertEqual(st_empty, 400)
        self.assertIn("image_data", err_empty["error"])

        st_bad_w, _ = api_req(
            self.base_url,
            "POST",
            "/api/shop-fit-check",
            {"image_data": TINY_DATA_URL, "wardrobe": "not-a-list"},
            extra_headers=paid_headers,
        )
        self.assertEqual(st_bad_w, 400)

        # 2) Photo scan local fallback + overlap warning + outfits with "__shop_candidate__" + exact -6 dup penalty
        st_no_dup, no_dup = api_req(
            self.base_url,
            "POST",
            "/api/shop-fit-check",
            {
                "image_data": TINY_DATA_URL,
                "filename": "navy_crewneck_sweater.png",
                "dominant_hex": "#1E3A5F",
                "wardrobe": base_wardrobe,
                "temp_f": 60,
            },
            extra_headers=paid_headers,
        )
        self.assertEqual(st_no_dup, 200)
        self.assertEqual(no_dup["ai_source"], "local-smart-scan")
        self.assertEqual(no_dup["similar_owned_items"], [])
        self.assertIsNone(no_dup["verdict"]["overlap_warning"])
        self.assertGreaterEqual(len(no_dup["outfits"]), 1)
        self.assertTrue(all("__shop_candidate__" in o["item_ids"] for o in no_dup["outfits"]))
        self.assertGreaterEqual(no_dup["verdict"]["score"], 10)
        self.assertLessEqual(no_dup["verdict"]["score"], 99)

        st_dup, with_dup = api_req(
            self.base_url,
            "POST",
            "/api/shop-fit-check",
            {
                "image_data": TINY_DATA_URL,
                "filename": "navy_crewneck_sweater.png",
                "dominant_hex": "#1E3A5F",
                "wardrobe": wardrobe_with_dup,
                "temp_f": 60,
            },
            extra_headers=paid_headers,
        )
        self.assertEqual(st_dup, 200)
        self.assertEqual(with_dup["ai_source"], "local-smart-scan")
        self.assertEqual([x["id"] for x in with_dup["similar_owned_items"]], ["top-navy-dup"])
        self.assertIn("Possible duplicate", with_dup["verdict"]["overlap_warning"])
        self.assertTrue(all("__shop_candidate__" in o["item_ids"] for o in with_dup["outfits"]))
        # Exact same anchor outfits, exact -6 duplicate penalty
        self.assertEqual(no_dup["verdict"]["score"] - with_dup["verdict"]["score"], 6)

        # 3) candidate_override returns ai_source == "override" and charges 0 scans even with GEMINI_FREE_API_KEY
        real_urlopen = urllib.request.urlopen
        external_calls = []

        def guard_external_urlopen(req, *args, **kwargs):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if url.startswith(self.base_url):
                return real_urlopen(req, *args, **kwargs)
            external_calls.append(url)
            raise AssertionError(f"Unexpected external call: {url}")

        with mock.patch.dict(os.environ, {"GEMINI_FREE_API_KEY": "FREE-MUST-NOT-CHARGE"}, clear=False):
            with mock.patch("urllib.request.urlopen", side_effect=guard_external_urlopen):
                st_ov, ov_res = api_req(
                    self.base_url,
                    "POST",
                    "/api/shop-fit-check",
                    {
                        "wardrobe": wardrobe_with_dup,
                        "candidate_override": {
                            "name": "Navy Crewneck Sweater",
                            "category": "tops",
                            "subcategory": "Crewneck Sweater",
                            "primary_hex": "#1E3A5F",
                        },
                        "temp_f": 60,
                    },
                    extra_headers=paid_headers,
                )
        self.assertEqual(st_ov, 200)
        self.assertEqual(external_calls, [])
        self.assertEqual(ov_res["ai_source"], "override")
        self.assertEqual(ov_res["quota"]["scans_used"], 0)
        self.assertEqual([x["id"] for x in ov_res["similar_owned_items"]], ["top-navy-dup"])

        # 4) Strict key isolation: ONLY GEMINI_PAID_API_KEY set -> NEVER calls paid key
        with mock.patch.dict(os.environ, {"GEMINI_PAID_API_KEY": "PAID-ONLY-MUST-NOT-USE"}, clear=False):
            os.environ.pop("GEMINI_FREE_API_KEY", None)
            with mock.patch("urllib.request.urlopen", side_effect=guard_external_urlopen):
                st_iso, iso_res = api_req(
                    self.base_url,
                    "POST",
                    "/api/shop-fit-check",
                    {
                        "image_data": TINY_DATA_URL,
                        "filename": "olive_overshirt.png",
                        "dominant_hex": "#556B2F",
                        "wardrobe": base_wardrobe,
                    },
                    extra_headers=paid_headers,
                )
        self.assertEqual(st_iso, 200)
        self.assertEqual(external_calls, [])
        self.assertEqual(iso_res["ai_source"], "local-smart-scan")
        self.assertEqual(iso_res["quota"]["scans_used"], 0)
        self.assertEqual(iso_res["quota"]["paid_spend_cents"], 0)

        # 5) product_url SSRF validation rejects private/loopback/metadata/non-http/credential URLs with 400
        ssrf_urls = (
            "http://127.0.0.1/x",
            "http://localhost:8080",
            "http://169.254.169.254/latest",
            "http://192.168.1.1/item",
            "file:///etc/passwd",
            "ftp://example.com",
            "https://user:pass@example.com/item",
        )
        with mock.patch("urllib.request.build_opener") as m_opener:
            for bad_url in ssrf_urls:
                st_ssrf, ssrf_body = api_req(
                    self.base_url,
                    "POST",
                    "/api/shop-fit-check",
                    {"product_url": bad_url, "wardrobe": base_wardrobe},
                    extra_headers=paid_headers,
                )
                self.assertEqual(st_ssrf, 400, msg=f"Expected 400 for SSRF URL: {bad_url}")
                self.assertIn("https://", ssrf_body["error"])
            m_opener.assert_not_called()

        # 6) Mocked product_url JSON-LD @graph Product + relative image download -> 200 with product_meta
        product_html = json.dumps(
            {
                "@context": "https://schema.org",
                "@graph": [
                    {"@type": "WebSite", "name": "Atelier Store"},
                    {
                        "@type": "Product",
                        "name": "Merino Navy Crewneck Sweater",
                        "brand": {"@type": "Brand", "name": "North Loom"},
                        "color": "Navy",
                        "description": "Soft merino wool knit sweater.",
                        "image": "/images/merino-navy.png",
                        "offers": {"@type": "Offer", "price": "128.00", "priceCurrency": "USD"},
                    },
                ],
            }
        )
        html_doc = f'<html><head><script type="application/ld+json">{product_html}</script></head><body></body></html>'.encode(
            "utf-8"
        )
        png_bytes = base64.b64decode(TINY_PNG_B64)

        class FakeProductResp:
            def __init__(self, status: int, content_type: str, data: bytes):
                self.status = status
                self.headers = {"Content-Type": content_type, "Content-Length": str(len(data))}
                self._data = data

            def getcode(self):
                return self.status

            def read(self, n=-1):
                return self._data if n is None or n < 0 else self._data[:n]

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        seen_fetch_urls = []

        class FakeOpener:
            def open(self, req, timeout=8):
                url = req.full_url
                seen_fetch_urls.append(url)
                if url == "https://shop.example.test/products/navy-sweater":
                    return FakeProductResp(200, "text/html; charset=utf-8", html_doc)
                if url == "https://shop.example.test/images/merino-navy.png":
                    return FakeProductResp(200, "image/png", png_bytes)
                raise AssertionError(f"Unexpected store fetch URL: {url}")

        real_getaddrinfo = socket.getaddrinfo
        public_dns = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]

        def fake_getaddrinfo(host, port, *args, **kwargs):
            if str(host) == "shop.example.test":
                return public_dns
            return real_getaddrinfo(host, port, *args, **kwargs)

        with mock.patch("socket.getaddrinfo", side_effect=fake_getaddrinfo):
            with mock.patch("urllib.request.build_opener", return_value=FakeOpener()):
                st_url, url_res = api_req(
                    self.base_url,
                    "POST",
                    "/api/shop-fit-check",
                    {
                        "product_url": "https://shop.example.test/products/navy-sweater",
                        "wardrobe": base_wardrobe,
                        "temp_f": 60,
                    },
                    extra_headers=paid_headers,
                )
        self.assertEqual(st_url, 200)
        self.assertEqual(
            seen_fetch_urls,
            [
                "https://shop.example.test/products/navy-sweater",
                "https://shop.example.test/images/merino-navy.png",
            ],
        )
        self.assertEqual(url_res["product_meta"]["title"], "Merino Navy Crewneck Sweater")
        self.assertEqual(url_res["product_meta"]["brand"], "North Loom")
        self.assertEqual(url_res["product_meta"]["price"], "$128.00")
        self.assertEqual(url_res["product_meta"]["image_data"], TINY_DATA_URL)
        self.assertEqual(url_res["candidate"]["brand"], "North Loom")
        self.assertIn("verdict", url_res)
        self.assertGreaterEqual(len(url_res["outfits"]), 1)

        # 7) 403 and cf-challenge CAPTCHA HTML -> HTTP 200 with blocked_by_store: True (single honest request each)
        for label, resp_obj in (
            ("403", FakeProductResp(403, "text/html", b"Forbidden")),
            ("cf-challenge", FakeProductResp(200, "text/html", b"<html><body>cf-challenge captcha verify you are human</body></html>")),
        ):
            attempts = []

            class BlockedOpener:
                def open(self, req, timeout=8):
                    attempts.append(req.full_url)
                    return resp_obj

            with mock.patch("socket.getaddrinfo", side_effect=fake_getaddrinfo):
                with mock.patch("urllib.request.build_opener", return_value=BlockedOpener()):
                    st_blk, blk_res = api_req(
                        self.base_url,
                        "POST",
                        "/api/shop-fit-check",
                        {
                            "product_url": f"https://shop.example.test/{label}",
                            "wardrobe": base_wardrobe,
                        },
                        extra_headers=paid_headers,
                    )
            self.assertEqual(st_blk, 200, msg=f"Expected 200 for {label}")
            self.assertTrue(blk_res["blocked_by_store"], msg=f"Expected blocked_by_store for {label}")
            self.assertEqual(len(attempts), 1, msg=f"Must not retry/bypass on {label}")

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

    def test_cloudflare_js_parity(self) -> None:
        from app.ai_stylist import GEMINI_IMAGE_MODELS, GEMINI_TEXT_VISION_MODELS

        js_ai = (ROOT / "functions" / "_lib" / "ai_stylist.js").read_text(encoding="utf-8")
        js_router = (ROOT / "functions" / "api" / "[[path]].js").read_text(encoding="utf-8")

        # Verify broken GET blocks were removed from functions/api/[[path]].js and check-features is wired
        get_section = js_router.split('if (method === "POST")')[0]
        self.assertNotIn("/api/validate-person-photo", get_section)
        self.assertNotIn("/api/explore-tryon", get_section)
        self.assertIn('path === "/api/ai/check-features"', js_router)
        self.assertIn("checkAiFeatures", js_router)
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

    def test_photo_quality_score_fields(self) -> None:
        from app.ai_stylist import _build_garment_scan_prompt, analyze_garment

        # 1) Prompt includes all 3 fields and zero local heuristic / color anchoring strings
        prompt = _build_garment_scan_prompt(has_back=False, clean_user_cat="", hint="")
        self.assertIn('"front_photo_quality_pct":', prompt)
        self.assertIn('"photo_quality_tip":', prompt)
        self.assertIn('"recommend_back_photo":', prompt)
        for forbidden in ("#3F3F46", "#1E3A5F", "dominant_hex", "local_score", "heuristic", "estimated_color"):
            self.assertNotIn(forbidden, prompt)

        # 2) Valid AI scan passes through cleanly (and tip is trimmed)
        with mock.patch(
            "app.ai_stylist._call_ai_with_error",
            return_value=(
                {
                    "quality_ok": True,
                    "name": "Navy Overshirt",
                    "category": "tops",
                    "subcategory": "Button-Down Shirt",
                    "front_photo_quality_pct": 62,
                    "photo_quality_tip": "  Lay flat in brighter daylight.  ",
                    "recommend_back_photo": True,
                },
                None,
            ),
        ):
            res = analyze_garment(image_b64=TINY_PNG_B64, gemini_api_key="test-key", dominant_hex="#1E3A5F")
        self.assertEqual(res["ai_source"], "gemini")
        self.assertEqual(res["front_photo_quality_pct"], 62)
        self.assertEqual(res["photo_quality_tip"], "Lay flat in brighter daylight.")
        self.assertTrue(res["recommend_back_photo"])

        # 3) Clamping (145 -> 100, -12 -> 0) and tip 140-char cap
        with mock.patch(
            "app.ai_stylist._call_ai_with_error",
            return_value=(
                {
                    "quality_ok": True,
                    "category": "tops",
                    "front_photo_quality_pct": 145,
                    "photo_quality_tip": "x" * 180,
                    "recommend_back_photo": True,
                },
                None,
            ),
        ):
            high = analyze_garment(image_b64=TINY_PNG_B64, gemini_api_key="test-key")
        self.assertEqual(high["front_photo_quality_pct"], 100)
        self.assertEqual(len(high["photo_quality_tip"]), 140)
        self.assertTrue(high["recommend_back_photo"])

        with mock.patch(
            "app.ai_stylist._call_ai_with_error",
            return_value=(
                {
                    "quality_ok": True,
                    "category": "tops",
                    "front_photo_quality_pct": -12,
                    "photo_quality_tip": None,
                    "recommend_back_photo": False,
                },
                None,
            ),
        ):
            low = analyze_garment(image_b64=TINY_PNG_B64, gemini_api_key="test-key")
        self.assertEqual(low["front_photo_quality_pct"], 0)
        self.assertEqual(low["photo_quality_tip"], "")
        self.assertFalse(low["recommend_back_photo"])

        # 4) Non-numeric, bool, and non-finite values -> None
        for bad_pct in ("85", True, False, None, float("nan"), float("inf")):
            with mock.patch(
                "app.ai_stylist._call_ai_with_error",
                return_value=({"quality_ok": True, "category": "tops", "front_photo_quality_pct": bad_pct}, None),
            ):
                bad = analyze_garment(image_b64=TINY_PNG_B64, gemini_api_key="test-key")
            self.assertIsNone(bad["front_photo_quality_pct"])
            self.assertEqual(bad["photo_quality_tip"], "")
            self.assertFalse(bad["recommend_back_photo"])

        # 5) recommend_back_photo forced False for shoes, accessories, and when back_image_b64 is supplied
        for cat in ("shoes", "accessories"):
            with mock.patch(
                "app.ai_stylist._call_ai_with_error",
                return_value=(
                    {
                        "quality_ok": True,
                        "category": cat,
                        "front_photo_quality_pct": 50,
                        "photo_quality_tip": "Move closer.",
                        "recommend_back_photo": True,
                    },
                    None,
                ),
            ):
                cat_res = analyze_garment(image_b64=TINY_PNG_B64, gemini_api_key="test-key")
            self.assertEqual(cat_res["category"], cat)
            self.assertFalse(cat_res["recommend_back_photo"])

        with mock.patch(
            "app.ai_stylist._call_ai_with_error",
            return_value=(
                {
                    "quality_ok": True,
                    "category": "tops",
                    "front_photo_quality_pct": 55,
                    "photo_quality_tip": "Even lighting.",
                    "recommend_back_photo": True,
                },
                None,
            ),
        ):
            with_back = analyze_garment(
                image_b64=TINY_PNG_B64,
                back_image_b64=TINY_PNG_B64,
                gemini_api_key="test-key",
            )
        self.assertFalse(with_back["recommend_back_photo"])

        # 6) Local fallback returns None / "" / False
        local_res = analyze_garment(image_b64=TINY_PNG_B64, filename="navy_tee.png", dominant_hex="#1E3A5F")
        self.assertEqual(local_res["ai_source"], "local-smart-scan")
        self.assertIsNone(local_res["front_photo_quality_pct"])
        self.assertEqual(local_res["photo_quality_tip"], "")
        self.assertFalse(local_res["recommend_back_photo"])

    def test_calendar_utils_js(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            return

        cal_url = (ROOT / "static" / "calendar_utils.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import * as cal from {json.dumps(cal_url)};

// parsePlainDate validation & leap year handling
assert.equal(cal.parsePlainDate("2026-02-30"), null);
assert.equal(cal.parsePlainDate("2025-02-29"), null);
assert.deepEqual(cal.parsePlainDate("2024-02-29"), {{ year: 2024, month: 2, day: 29 }});
assert.equal(cal.parsePlainDate("2026-13-01"), null);
assert.equal(cal.parsePlainDate("2026-00-10"), null);
assert.equal(cal.parsePlainDate("not-a-date"), null);
assert.equal(cal.parsePlainDate(null), null);

// shiftYearMonth across year boundaries
assert.deepEqual(cal.shiftYearMonth(2026, 1, -1), {{ year: 2025, month: 12 }});
assert.deepEqual(cal.shiftYearMonth(2026, 12, 1), {{ year: 2027, month: 1 }});
assert.deepEqual(cal.shiftYearMonth(2026, 3, 14), {{ year: 2027, month: 5 }});
assert.deepEqual(cal.shiftYearMonth(2024, 3, -15), {{ year: 2022, month: 12 }});

// buildMonthGrid for leap Feb 2024, non-leap Feb 2025, and 6-row Aug 2026
const feb2024 = cal.buildMonthGrid(2024, 2, "2024-02-29");
assert.equal(feb2024.length, 35);
assert.equal(feb2024.filter((c) => c.inMonth).length, 29);
assert.equal(feb2024.find((c) => c.dateStr === "2024-02-29")?.isToday, true);

const feb2025 = cal.buildMonthGrid(2025, 2, "2025-02-01");
assert.equal(feb2025.filter((c) => c.inMonth).length, 28);

const aug2026 = cal.buildMonthGrid(2026, 8, "2026-08-15");
assert.equal(aug2026.length, 42);
assert.equal(aug2026.filter((c) => c.inMonth).length, 31);
assert.equal(aug2026.find((c) => c.isToday)?.dateStr, "2026-08-15");

// computeOutfitWearInsights: deduping calendar logs vs saved outfit wear_count, formality lean, go-to colors
const wardrobe = [
  {{ id: "t1", name: "Navy Tee", category: "tops", primary_color: "Navy", primary_hex: "#1e3a5f", formality: 2, wear_count: 5 }},
  {{ id: "b1", name: "Charcoal Chinos", category: "bottoms", primary_color: "Charcoal", primary_hex: "#3f3f46", formality: 3, wear_count: 3 }},
  {{ id: "t2", name: "Cream Shirt", category: "tops", primary_color: "Cream", primary_hex: "#fff", formality: 4, wear_count: 2 }},
  {{ id: "b2", name: "Black Trousers", category: "bottoms", primary_color: "Obsidian", primary_hex: "#111111", formality: 4, wear_count: 1 }},
  {{ id: "s1", name: "Black Loafers", category: "shoes", primary_color: "Black", primary_hex: "#18181b", formality: 4, wear_count: 2 }},
];
const outfits = [
  // Should be DEDUPED by outfit_id match against calendar log
  {{ id: "o-logged", name: "Daily Navy Look", item_ids: ["t1", "b1"], wear_count: 7, formality_estimate: "casual" }},
  // Should be DEDUPED by item_ids signature match (reversed order!)
  {{ id: "o-sig-dup", name: "Sig Dup Look", item_ids: ["b1", "t1"], wear_count: 9, formality_estimate: "casual" }},
  // Unlogged saved outfit SHOULD be included with wear_count: 4
  {{ id: "o-formal", name: "Boardroom Classic", item_ids: ["t2", "b2", "s1"], wear_count: 4, formality_estimate: "formal", last_worn_date: "2026-08-10" }},
];
const logs = [
  {{ id: "l1", date: "2026-08-01", outfit_id: "o-logged", item_ids: ["t1", "b1"], formality_estimate: "casual", unmatched_items: [{{ role: "hat" }}] }},
  {{ id: "l2", date: "2026-08-05", outfit_id: "o-logged", item_ids: ["t1", "b1"], formality_estimate: "casual" }},
  {{ id: "l3", date: "2026-08-05", outfit_id: "o-logged", item_ids: ["t1", "b1"], formality_estimate: "casual" }},
  {{ id: "l4", date: "2026-07-20", item_ids: ["t2", "s1"], formality_estimate: "formal", unmatched_count: 2 }},
];

const insights = cal.computeOutfitWearInsights(logs, outfits, wardrobe, "2026-08");
assert.equal(insights.totalLogs, 4);
assert.equal(insights.activeMonthLogs, 3);
assert.equal(insights.uniqueOutfitsLogged, 2);
// 2 distinct days logged in Aug 2026 (08-01, 08-05) out of 31 -> round(2/31 * 100) = 6
assert.equal(insights.calendarCoveragePct, 6);
assert.equal(insights.unmatchedDetectedCount, 3);
// Deduped: o-formal (4) beats o-logged (3), and o-sig-dup (9) is NOT added!
assert.equal(insights.mostRepeatedOutfit.name, "Boardroom Classic");
assert.equal(insights.mostRepeatedOutfit.count, 4);
assert.equal(insights.favoriteOutfits.length, 3); // o-formal(4), o-logged(3), l4(1)
assert.equal(insights.favoriteOutfits.some((f) => f.name === "Sig Dup Look"), false);
// Formality: casual=3 (o-logged), formal=1 (l4) + 4 (o-formal) = 5 -> dominant formal
assert.equal(insights.formalityProfile.basis, "calendar_and_outfits");
assert.equal(insights.formalityProfile.dominant, "formal");
assert.equal(insights.formalityProfile.casual.count, 3);
assert.equal(insights.formalityProfile.formal.count, 5);
assert.equal(insights.formalityProfile.formal.pct, 63);
// Go-to colors from resolved logs: Navy (3), Charcoal (3), Cream (1), Black (1); #fff normalized to #FFFFFF
assert.equal(insights.goToColors[0].name, "Charcoal");
assert.equal(insights.goToColors[0].count, 3);
assert.equal(insights.goToColors[1].name, "Navy");
assert.equal(insights.goToColors[1].count, 3);
assert.equal(insights.goToColors.find((c) => c.name === "Cream")?.hex, "#FFFFFF");

// Wardrobe baseline fallback when no calendar logs & no worn outfits
const baseline = cal.computeOutfitWearInsights([], [], wardrobe, "2026-08");
assert.equal(baseline.totalLogs, 0);
assert.equal(baseline.mostRepeatedOutfit, null);
assert.equal(baseline.formalityProfile.basis, "wardrobe_baseline");
assert.equal(baseline.formalityProfile.dominant, "formal"); // 2 formal (t2, s1) vs 1 casual (t1) vs 1 semi_formal (b1)
assert.equal(baseline.goToColors[0].name, "Navy"); // wear_count 5 > 3 > 2
assert.equal(baseline.goToColors[0].count, 5);

console.log("CALENDAR_UTILS_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"calendar_utils failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("CALENDAR_UTILS_OK", proc.stdout)

    def test_about_me_helpers_and_prompt_injection(self) -> None:
        from app.ai_stylist import (
            _format_about_me_prompt_block,
            _normalize_about_me,
            generate_explore_look,
            plan_trip_packing,
            recommend_outfits,
            shop_fit_check,
            suggest_wardrobe_additions,
        )

        # 1) Normalization, enums, truncation, defaults, explicit false
        empty_norm = _normalize_about_me(None)
        self.assertEqual(empty_norm["skin_depth"], "")
        self.assertTrue(empty_norm["use_photo_for_stylist"])
        self.assertEqual(_format_about_me_prompt_block(None), "")
        self.assertEqual(_format_about_me_prompt_block({}), "")
        self.assertEqual(_format_about_me_prompt_block({"skin_depth": "invalid", "use_photo_for_stylist": False}), "")

        norm = _normalize_about_me(
            {
                "skin_depth": "  MEDIUM ",
                "skin_undertone": "Warm",
                "face_shape": "OVAL",
                "height": "  " + ("5'10\" " * 10),
                "weight": "  " + ("165 lbs " * 10),
                "body_build": "FULLER",
                "silhouette_goal": "Elongate",
                "style_notes": "  " + ("A" * 200),
                "use_photo_for_stylist": False,
            }
        )
        self.assertEqual(norm["skin_depth"], "medium")
        self.assertEqual(norm["skin_undertone"], "warm")
        self.assertEqual(norm["face_shape"], "oval")
        self.assertEqual(len(norm["height"]), 24)
        self.assertEqual(len(norm["weight"]), 24)
        self.assertEqual(norm["body_build"], "fuller")
        self.assertEqual(norm["silhouette_goal"], "elongate")
        self.assertEqual(len(norm["style_notes"]), 160)
        self.assertFalse(norm["use_photo_for_stylist"])

        # Invalid enums clear to ""
        bad_norm = _normalize_about_me({"skin_depth": "neon", "skin_undertone": "magenta", "face_shape": "star", "body_build": "giant", "silhouette_goal": "tiny"})
        for k in ("skin_depth", "skin_undertone", "face_shape", "body_build", "silhouette_goal"):
            self.assertEqual(bad_norm[k], "")

        # Verify all required human labels and respectful framing
        expected_labels = (
            ("streamline", "Streamline / Slimming"),
            ("elongate", "Elongate / Look Taller"),
            ("structure", "Add Structure"),
            ("balanced", "Balanced"),
            ("relaxed", "Relaxed / Oversized"),
        )
        for key, label in expected_labels:
            blk = _format_about_me_prompt_block({"body_build": "fuller", "silhouette_goal": key})
            self.assertIn("Fuller / Plus", blk)
            self.assertIn(label, blk)
            self.assertIn("constructively", blk.lower())
            self.assertIn("never comment negatively", blk.lower())

        about = {
            "skin_depth": "tan",
            "skin_undertone": "olive",
            "face_shape": "square",
            "height": "5'9\"",
            "weight": "170 lb",
            "body_build": "broad",
            "silhouette_goal": "streamline",
            "style_notes": "Prefer open collars and clean drape",
            "use_photo_for_stylist": True,
        }
        wardrobe = [
            {"id": "t1", "name": "Ivory Oxford Shirt", "category": "tops", "primary_color": "Ivory", "primary_hex": "#F5F0E6", "fabric": "Cotton", "fit": "Relaxed", "formality": 3, "seasons": ["spring", "fall"], "temp_min_f": 50, "temp_max_f": 82},
            {"id": "b1", "name": "Navy Tailored Trousers", "category": "bottoms", "primary_color": "Classic Navy", "primary_hex": "#1E3A5F", "fabric": "Wool", "fit": "Straight", "formality": 3, "seasons": ["spring", "fall", "winter"], "temp_min_f": 40, "temp_max_f": 78},
            {"id": "s1", "name": "Espresso Loafers", "category": "shoes", "primary_color": "Espresso", "primary_hex": "#3B2314", "fabric": "Leather", "fit": "", "formality": 3, "seasons": ["spring", "fall"], "temp_min_f": 40, "temp_max_f": 85},
        ]

        # 2) recommend_outfits non-AI scores identical with vs without about_me
        base_rec = recommend_outfits(wardrobe=wardrobe, occasion="Smart Casual", temp_f=65, limit=2)
        about_no_key = recommend_outfits(wardrobe=wardrobe, occasion="Smart Casual", temp_f=65, limit=2, about_me=about)
        self.assertEqual([o["score"] for o in base_rec["outfits"]], [o["score"] for o in about_no_key["outfits"]])
        self.assertFalse(base_rec["about_me_applied"])
        self.assertFalse(base_rec["used_profile_photo_vision"])
        self.assertTrue(about_no_key["about_me_applied"])
        self.assertFalse(about_no_key["used_profile_photo_vision"])

        # 3) recommend_outfits with about_me only -> text-only AI call
        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=({"notes": ["Note A"]}, None)) as m_ai:
            rec_txt = recommend_outfits(
                wardrobe=wardrobe,
                occasion="Smart Casual",
                temp_f=65,
                limit=1,
                gemini_api_key="test-key",
                about_me=about,
            )
        self.assertTrue(rec_txt["about_me_applied"])
        self.assertFalse(rec_txt["used_profile_photo_vision"])
        self.assertEqual(m_ai.call_args.kwargs.get("image_b64"), None)
        sent_prompt = m_ai.call_args.args[2]
        self.assertIn("Olive", sent_prompt)
        self.assertIn("Streamline / Slimming", sent_prompt)
        self.assertIn("Prefer open collars and clean drape", sent_prompt)
        self.assertNotIn("reference photo of the user is attached", sent_prompt)

        # 4) recommend_outfits with about_me + user_photo_data -> Vision call
        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=({"notes": ["Vision note"]}, None)) as m_vis:
            rec_vis = recommend_outfits(
                wardrobe=wardrobe,
                occasion="Smart Casual",
                temp_f=65,
                limit=1,
                gemini_api_key="test-key",
                about_me=about,
                user_photo_data=TINY_DATA_URL,
            )
        self.assertTrue(rec_vis["about_me_applied"])
        self.assertTrue(rec_vis["used_profile_photo_vision"])
        self.assertEqual(m_vis.call_args.kwargs["image_b64"], TINY_PNG_B64)
        self.assertEqual(m_vis.call_args.kwargs["mime_type"], "image/png")
        self.assertEqual(m_vis.call_args.kwargs["timeout"], 18)
        self.assertIn("reference photo of the user is attached", m_vis.call_args.args[2])

        # 5) use_photo_for_stylist=False disables Vision even when user_photo_data provided
        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=({"notes": ["Text only"]}, None)) as m_no_vis:
            rec_no_vis = recommend_outfits(
                wardrobe=wardrobe,
                occasion="Smart Casual",
                temp_f=65,
                limit=1,
                gemini_api_key="test-key",
                about_me={**about, "use_photo_for_stylist": False},
                user_photo_data=TINY_DATA_URL,
            )
        self.assertTrue(rec_no_vis["about_me_applied"])
        self.assertFalse(rec_no_vis["used_profile_photo_vision"])
        self.assertEqual(m_no_vis.call_args.kwargs.get("image_b64"), None)

        # 6) shop_fit_check, suggest_wardrobe_additions, plan_trip_packing, generate_explore_look
        with mock.patch(
            "app.ai_stylist._call_ai_with_error",
            return_value=({"about_me_note": "Olive undertone pairs nicely with deep forest tones."}, None),
        ) as m_shop:
            shop_res = shop_fit_check(
                wardrobe=wardrobe,
                candidate_override={"name": "Forest Linen Jacket", "category": "outerwear", "primary_color": "Forest", "primary_hex": "#1B4332"},
                gemini_api_key="test-key",
                about_me=about,
            )
        self.assertTrue(shop_res["about_me_applied"])
        self.assertIn("Olive undertone", shop_res["about_me_note"])
        self.assertIn("User Styling Profile (About Me):", m_shop.call_args.args[2])
        self.assertIn("Streamline / Slimming", m_shop.call_args.args[2])

        with mock.patch(
            "app.ai_stylist._call_ai_with_error",
            return_value=({"suggestions": [{"name": "Navy Blazer", "category": "outerwear", "why_it_fits": "Great."}]}, None),
        ) as m_sug:
            sug_res = suggest_wardrobe_additions(wardrobe=wardrobe, gemini_api_key="test-key", about_me=about)
        self.assertEqual(sug_res["source"], "gemini")
        self.assertIn("User Styling Profile (About Me):", m_sug.call_args.args[2])
        self.assertIn("Olive", m_sug.call_args.args[2])

        with mock.patch(
            "app.ai_stylist._call_ai_with_error",
            return_value=({"tips": ["Roll the wool trousers."]}, None),
        ) as m_trip:
            trip_res = plan_trip_packing(wardrobe=wardrobe, destination="Lisbon", days=2, gemini_api_key="test-key", about_me=about)
        self.assertEqual(trip_res["source"], "gemini")
        self.assertIn("User Styling Profile (About Me):", m_trip.call_args.args[2])
        self.assertIn("Square", m_trip.call_args.args[2])

        with (
            mock.patch(
                "app.ai_stylist._call_ai_with_error",
                return_value=(
                    {
                        "title": "Olive Minimal",
                        "category": "minimal",
                        "trendKey": "quiet-luxury",
                        "pieces": [{"slot": "Top", "name": "Knit", "colorName": "Cream", "hex": "#F5F0E6"}],
                        "palette": [],
                        "explanation": {},
                    },
                    None,
                ),
            ) as m_exp_txt,
            mock.patch(
                "app.ai_stylist._call_ai_image_detailed",
                return_value=(TINY_DATA_URL, "gemini-3.1-flash-lite-image", None),
            ) as m_exp_img,
        ):
            exp_res = generate_explore_look(
                gender="male",
                gemini_api_key="test-key",
                gemini_image_api_key="paid-img-key",
                about_me=about,
            )
        self.assertTrue(exp_res["imageGeneratedByUserKey"])
        self.assertIn("User Styling Profile (About Me):", m_exp_txt.call_args.args[2])
        self.assertIn("without overriding likeness", m_exp_img.call_args.args[2])
        self.assertIn("Streamline / Slimming", m_exp_img.call_args.args[2])

    def test_outfit_tryon_endpoint_and_key_isolation(self) -> None:
        from app.ai_stylist import generate_outfit_tryon
        from app.quota import record_user_usage, reset_quota_store

        reset_quota_store()
        free_key = "TRYON-FREE-KEY-NEVER-USE"
        paid_key = "TRYON-PAID-IMG-KEY-999"
        guest_headers = {"X-Atelier-User-Email": "guest@local.browser"}
        paid_headers = {"X-Atelier-User-Email": "paid@example.test"}
        sample_pieces = [
            {"name": "Blazer", "category": "outerwear", "primary_color": "Navy", "fit": "Relaxed", "fabric": "Wool"},
            {"name": "Oxford Shirt", "subcategory": "Button-Up Shirt", "primary_color": "Ivory"},
        ]

        # 1) Tier 0 Guest -> 403 required_tier == 1
        st_guest, guest_body = api_req(
            self.base_url,
            "POST",
            "/api/outfit-tryon",
            {"title": "Evening Edit", "pieces": sample_pieces, "model_photo_data": TINY_DATA_URL},
            extra_headers=guest_headers,
        )
        self.assertEqual(st_guest, 403)
        self.assertEqual(guest_body["required_tier"], 1)
        self.assertEqual(guest_body["current_tier"], 0)

        # 2) Missing photo / missing paid key -> 400
        with mock.patch.dict(os.environ, {"GEMINI_FREE_API_KEY": free_key}, clear=False):
            os.environ.pop("GEMINI_PAID_API_KEY", None)
            os.environ.pop("OPENAI_API_KEY", None)
            st_no_key, no_key_body = api_req(
                self.base_url,
                "POST",
                "/api/outfit-tryon",
                {"title": "Evening Edit", "pieces": sample_pieces, "model_photo_data": TINY_DATA_URL},
                extra_headers=paid_headers,
            )
        self.assertEqual(st_no_key, 400)
        self.assertIn("Paid Gemini or ChatGPT", no_key_body["error"])

        with self.assertRaises(ValueError) as ctx_no_photo:
            generate_outfit_tryon(
                title="Evening Edit",
                pieces=sample_pieces,
                model_photo_data="   ",
                gemini_api_key=paid_key,
            )
        self.assertIn("Settings → About Me", str(ctx_no_photo.exception))

        # Verify Claude-only throws CLAUDE_NO_IMAGE_ERROR
        with self.assertRaises(ValueError) as ctx_claude:
            generate_outfit_tryon(
                title="Evening Edit",
                pieces=sample_pieces,
                model_photo_data=TINY_DATA_URL,
                claude_api_key="sk-ant-test",
            )
        self.assertIn("Claude (Anthropic) does not offer native image generation", str(ctx_claude.exception))

        # 3) Tier 2 with mocked Paid Image Key -> 200, increments images_used=1 & paid_spend_cents=4, never passes free key
        with mock.patch.dict(
            os.environ,
            {
                "GEMINI_FREE_API_KEY": free_key,
                "GEMINI_PAID_API_KEY": paid_key,
                "OWNER_PAID_SPEND_LIMIT_CENTS": "1000",
            },
            clear=False,
        ):
            with mock.patch(
                "server.generate_outfit_tryon",
                return_value={"imageUrl": TINY_DATA_URL, "provider": "gemini", "debug": f"ok {paid_key}"},
            ) as m_tryon:
                st_ok, ok_body = api_req(
                    self.base_url,
                    "POST",
                    "/api/outfit-tryon",
                    {
                        "title": "Evening Edit",
                        "pieces": sample_pieces,
                        "model_photo_data": TINY_DATA_URL,
                        "about_me": {"skin_undertone": "warm", "silhouette_goal": "elongate"},
                    },
                    extra_headers=paid_headers,
                )
            self.assertEqual(st_ok, 200)
            self.assertEqual(ok_body["imageUrl"], TINY_DATA_URL)
            self.assertEqual(ok_body["provider"], "gemini")
            self.assertEqual(m_tryon.call_args.kwargs["gemini_api_key"], paid_key)
            self.assertNotEqual(m_tryon.call_args.kwargs["gemini_api_key"], free_key)
            self.assertNotIn(paid_key, json.dumps(ok_body))
            self.assertEqual(ok_body["quota"]["images_used"], 1)
            self.assertEqual(ok_body["quota"]["paid_spend_cents"], 4)

            # 4) Tier 2 with $10.00 spend cap reached -> 429, spend_cap_exceeded=True
            record_user_usage("paid@example.test", {"email": "paid@example.test", "role": "paid", "features": {}}, spend_cents_delta=996)
            with mock.patch("server.generate_outfit_tryon") as m_blocked:
                st_cap, cap_body = api_req(
                    self.base_url,
                    "POST",
                    "/api/outfit-tryon",
                    {"title": "Evening Edit", "pieces": sample_pieces, "model_photo_data": TINY_DATA_URL},
                    extra_headers=paid_headers,
                )
            self.assertEqual(st_cap, 429)
            m_blocked.assert_not_called()
            self.assertTrue(cap_body["quota_exceeded"])
            self.assertTrue(cap_body["spend_cap_exceeded"])
            self.assertIn("10.00", cap_body["error"])

        # 5) Direct generate_outfit_tryon prompt formatting check
        with mock.patch(
            "app.ai_stylist._call_ai_image_detailed",
            return_value=(TINY_DATA_URL, "gemini-3.1-flash-lite-image", None),
        ) as m_img_call:
            out = generate_outfit_tryon(
                title="Gallery Night",
                pieces=sample_pieces,
                model_photo_data=TINY_DATA_URL,
                about_me={"skin_undertone": "warm", "body_build": "fuller", "silhouette_goal": "elongate"},
                gemini_api_key=paid_key,
            )
        self.assertEqual(out, {"imageUrl": TINY_DATA_URL, "provider": "gemini"})
        p_txt = m_img_call.call_args.args[2]
        self.assertIn('("Gallery Night")', p_txt)
        self.assertIn("Navy Relaxed Wool Blazer (outerwear)", p_txt)
        self.assertIn("Ivory Oxford Shirt (Button-Up Shirt)", p_txt)
        self.assertIn("Fuller / Plus", p_txt)
        self.assertIn("Elongate / Look Taller", p_txt)

    def test_about_me_and_outfit_tryon_js_parity(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            return

        js_url = (ROOT / "functions" / "_lib" / "ai_stylist.js").as_uri()
        router_url = (ROOT / "functions" / "api" / "[[path]].js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import * as ai from {json.dumps(js_url)};
import {{ onRequest }} from {json.dumps(router_url)};

const TINY_B64 = {json.dumps(TINY_PNG_B64)};
const TINY_URL = {json.dumps(TINY_DATA_URL)};

// 1) normalizeAboutMe & formatAboutMePromptBlock parity
assert.equal(ai.formatAboutMePromptBlock(null), "");
assert.equal(ai.formatAboutMePromptBlock({{}}), "");
assert.equal(ai.formatAboutMePromptBlock({{ skin_depth: "bogus", use_photo_for_stylist: false }}), "");
const norm = ai.normalizeAboutMe({{
  skin_depth: " TAN ",
  skin_undertone: "Olive",
  face_shape: "ROUND",
  height: "  " + "x".repeat(40),
  weight: "  " + "y".repeat(40),
  body_build: "FULLER",
  silhouette_goal: "streamline",
  style_notes: "  " + "z".repeat(200),
  use_photo_for_stylist: false,
}});
assert.equal(norm.skin_depth, "tan");
assert.equal(norm.skin_undertone, "olive");
assert.equal(norm.face_shape, "round");
assert.equal(norm.height.length, 24);
assert.equal(norm.weight.length, 24);
assert.equal(norm.body_build, "fuller");
assert.equal(norm.silhouette_goal, "streamline");
assert.equal(norm.style_notes.length, 160);
assert.equal(norm.use_photo_for_stylist, false);
assert.equal(ai.normalizeAboutMe({{}}).use_photo_for_stylist, true);

const block = ai.formatAboutMePromptBlock({{ body_build: "fuller", silhouette_goal: "elongate", skin_undertone: "warm" }});
assert.ok(block.includes("Fuller / Plus"));
assert.ok(block.includes("Elongate / Look Taller"));
assert.ok(block.includes("Undertone: Warm"));
assert.ok(block.toLowerCase().includes("never comment negatively"));

const wardrobe = [
  {{ id: "t1", name: "Ivory Shirt", category: "tops", primary_color: "Ivory", primary_hex: "#F5F0E6", formality: 3, seasons: ["spring", "fall"], temp_min_f: 50, temp_max_f: 82 }},
  {{ id: "b1", name: "Navy Trousers", category: "bottoms", primary_color: "Navy", primary_hex: "#1E3A5F", formality: 3, seasons: ["spring", "fall", "winter"], temp_min_f: 40, temp_max_f: 78 }},
  {{ id: "s1", name: "Espresso Loafers", category: "shoes", primary_color: "Espresso", primary_hex: "#3B2314", formality: 3, seasons: ["spring", "fall"], temp_min_f: 40, temp_max_f: 85 }},
];
const about = {{ skin_undertone: "warm", body_build: "broad", silhouette_goal: "relaxed", use_photo_for_stylist: true }};

// 2) Mock fetch for recommendOutfits (vision + text-only) & generateOutfitTryOn
const captured = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {{}}) => {{
  const bodyObj = init.body ? JSON.parse(String(init.body)) : null;
  captured.push({{ url: String(url), bodyObj }});
  if (bodyObj?.generationConfig?.responseModalities) {{
    return new Response(JSON.stringify({{
      candidates: [{{ content: {{ parts: [{{ inlineData: {{ mimeType: "image/png", data: TINY_B64 }} }}] }} }}],
    }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  }}
  const promptText = bodyObj?.contents?.[0]?.parts?.[0]?.text || "";
  if (promptText.includes('"about_me_note"')) {{
    return new Response(JSON.stringify({{
      candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{ about_me_note: "Warm tone match." }}) }}] }} }}],
    }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  }}
  if (promptText.includes('"suggestions"')) {{
    return new Response(JSON.stringify({{
      candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{ suggestions: [{{ name: "Camel Coat", category: "outerwear" }}] }}) }}] }} }}],
    }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  }}
  if (promptText.includes('"tips"')) {{
    return new Response(JSON.stringify({{
      candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{ tips: ["Pack light."] }}) }}] }} }}],
    }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  }}
  if (promptText.includes("trendKey values:")) {{
    return new Response(JSON.stringify({{
      candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{ title: "Warm Relaxed", category: "minimal", trendKey: "quiet-luxury", pieces: [{{ slot: "Top", name: "Knit", colorName: "Cream", hex: "#F5F0E6" }}] }}) }}] }} }}],
    }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  }}
  return new Response(JSON.stringify({{
    candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{ notes: ["Great harmony."] }}) }}] }} }}],
  }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
}};

try {{
  // 2a) recommendOutfits with vision
  captured.length = 0;
  const recVis = await ai.recommendOutfits({{
    wardrobe,
    occasion: "Casual",
    tempF: 65,
    limit: 1,
    geminiApiKey: "js-test-key",
    aboutMe: about,
    userPhotoData: TINY_URL,
  }});
  assert.equal(recVis.about_me_applied, true);
  assert.equal(recVis.used_profile_photo_vision, true);
  assert.equal(captured[0].bodyObj.contents[0].parts.length, 2);
  assert.equal(captured[0].bodyObj.contents[0].parts[1].inline_data.data, TINY_B64);
  assert.ok(captured[0].bodyObj.contents[0].parts[0].text.includes("Relaxed / Oversized"));
  assert.ok(captured[0].bodyObj.contents[0].parts[0].text.includes("reference photo of the user is attached"));

  // 2b) recommendOutfits with use_photo_for_stylist=false -> no image sent
  captured.length = 0;
  const recNoVis = await ai.recommendOutfits({{
    wardrobe,
    occasion: "Casual",
    tempF: 65,
    limit: 1,
    geminiApiKey: "js-test-key",
    aboutMe: {{ ...about, use_photo_for_stylist: false }},
    userPhotoData: TINY_URL,
  }});
  assert.equal(recNoVis.about_me_applied, true);
  assert.equal(recNoVis.used_profile_photo_vision, false);
  assert.equal(captured[0].bodyObj.contents[0].parts.length, 1);

  // 2c) shopFitCheck, suggestWardrobeAdditions, planTripPacking, generateExploreLook prompts include About Me
  captured.length = 0;
  const shopRes = await ai.shopFitCheck({{
    wardrobe,
    candidateOverride: {{ name: "Camel Coat", category: "outerwear", primary_hex: "#C19A6B" }},
    geminiApiKey: "js-test-key",
    aboutMe: about,
  }});
  assert.equal(shopRes.about_me_applied, true);
  assert.equal(shopRes.about_me_note, "Warm tone match.");
  assert.ok(captured[0].bodyObj.contents[0].parts[0].text.includes("User Styling Profile (About Me):"));

  captured.length = 0;
  await ai.suggestWardrobeAdditions({{ wardrobe, geminiApiKey: "js-test-key", aboutMe: about }});
  assert.ok(captured[0].bodyObj.contents[0].parts[0].text.includes("User Styling Profile (About Me):"));

  captured.length = 0;
  await ai.planTripPacking({{ wardrobe, destination: "Tokyo", days: 2, geminiApiKey: "js-test-key", aboutMe: about }});
  assert.ok(captured[0].bodyObj.contents[0].parts[0].text.includes("User Styling Profile (About Me):"));

  captured.length = 0;
  await ai.generateExploreLook({{
    gender: "female",
    geminiApiKey: "js-test-key",
    geminiImageApiKey: "js-paid-key",
    aboutMe: about,
  }});
  assert.ok(captured[0].bodyObj.contents[0].parts[0].text.includes("User Styling Profile (About Me):"));
  assert.ok(captured[1].bodyObj.contents[0].parts[0].text.includes("without overriding likeness"));
  assert.ok(captured[1].bodyObj.contents[0].parts[0].text.includes("Relaxed / Oversized"));

  // 2d) generateOutfitTryOn mocked fetch + error checks
  captured.length = 0;
  const tryRes = await ai.generateOutfitTryOn({{
    title: "Evening Edit",
    pieces: [{{ name: "Blazer", category: "outerwear", primary_color: "Navy", fit: "Relaxed", fabric: "Wool" }}],
    modelPhotoData: TINY_URL,
    aboutMe: {{ skin_undertone: "warm", silhouette_goal: "elongate" }},
    geminiApiKey: "js-paid-key",
  }});
  assert.equal(tryRes.provider, "gemini");
  assert.equal(tryRes.imageUrl, TINY_URL);
  assert.ok(captured[0].bodyObj.contents[0].parts[0].text.includes("Navy Relaxed Wool Blazer (outerwear)"));
  assert.ok(captured[0].bodyObj.contents[0].parts[0].text.includes("Elongate / Look Taller"));

  // 3) Router tests for POST /api/outfit-tryon
  const mockMap = new Map();
  const mockKv = {{
    async get(k, type) {{
      if (!mockMap.has(k)) return null;
      const v = mockMap.get(k);
      return type === "json" ? JSON.parse(v) : v;
    }},
    async put(k, v) {{
      mockMap.set(k, String(v));
    }},
    async delete(k) {{
      mockMap.delete(k);
    }},
    async list() {{
      return {{ keys: [...mockMap.keys()].map((name) => ({{ name }})), list_complete: true }};
    }},
  }};
  const env = {{
    ADMIN_EMAILS: "admin@example.test",
    PAID_TIER_EMAILS: "paid@example.test,admin@example.test",
    FREE_TIER_EMAILS: "free@example.test",
    GEMINI_FREE_API_KEY: "CF-FREE-NEVER-FOR-TRYON",
    GEMINI_PAID_API_KEY: "CF-PAID-TRYON-KEY",
    OWNER_PAID_SPEND_LIMIT_CENTS: "1000",
    USAGE_QUOTA_KV: mockKv,
  }};

  // Tier 0 Guest -> 403
  const rGuest = await onRequest({{
    request: new Request("https://example.test/api/outfit-tryon", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "guest@local.browser" }},
      body: JSON.stringify({{ title: "Test", pieces: [], model_photo_data: TINY_URL }}),
    }}),
    env,
  }});
  assert.equal(rGuest.status, 403);
  const guestJson = await rGuest.json();
  assert.equal(guestJson.required_tier, 1);

  // Success 200 + spend tracking (must NOT send GEMINI_FREE_API_KEY)
  const sentHeaders = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {{}}) => {{
    sentHeaders.push(init.headers?.["x-goog-api-key"] || "");
    return prevFetch(url, init);
  }};
  const rOk = await onRequest({{
    request: new Request("https://example.test/api/outfit-tryon", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{
        title: "Test",
        pieces: [{{ name: "Coat", category: "outerwear", primary_color: "Camel" }}],
        model_photo_data: TINY_URL,
      }}),
    }}),
    env,
  }});
  globalThis.fetch = prevFetch;
  assert.equal(rOk.status, 200);
  assert.deepEqual(sentHeaders, ["CF-PAID-TRYON-KEY"]);
  const okText = await rOk.text();
  assert.ok(!okText.includes("CF-PAID-TRYON-KEY"));
  const okJson = JSON.parse(okText);
  assert.equal(okJson.quota.images_used, 1);
  assert.equal(okJson.quota.paid_spend_cents, 4);

  // $10 cap reached -> 429 with spend_cap_exceeded: true
  const spendKey = [...mockMap.keys()].find((k) => k.startsWith("spend:"));
  assert.ok(spendKey, "expected spend key in KV");
  mockMap.set(spendKey, JSON.stringify({{ total_spend_cents: 1000 }}));
  const rCap = await onRequest({{
    request: new Request("https://example.test/api/outfit-tryon", {{
      method: "POST",
      headers: {{ "Content-Type": "application/json", "X-Atelier-User-Email": "paid@example.test" }},
      body: JSON.stringify({{ title: "Test", pieces: [], model_photo_data: TINY_URL }}),
    }}),
    env,
  }});
  assert.equal(rCap.status, 429);
  const capJson = await rCap.json();
  assert.equal(capJson.quota_exceeded, true);
  assert.equal(capJson.spend_cap_exceeded, true);
}} finally {{
  globalThis.fetch = realFetch;
}}

console.log("ABOUT_ME_TRYON_PARITY_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"about_me/tryon JS parity failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("ABOUT_ME_TRYON_PARITY_OK", proc.stdout)

    def test_wardrobe_batch_delete_utils_js(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        mod_uri = (ROOT / "static" / "wardrobe_utils.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{ computeBatchDeleteImpact, applyBatchDelete }} from {json.dumps(mod_uri)};

const wardrobe = [
  {{ id: "w1", name: "Navy Coat" }},
  {{ id: "w2", name: "White Tee" }},
  {{ id: "w3", name: "Olive Pants" }},
  {{ id: "w4", name: "Black Boots" }},
];
const outfits = [
  {{ id: "o1", name: "All Selected Look", item_ids: ["w1", "w2"] }},
  {{ id: "o2", name: "Partial Look", item_ids: ["w2", "w3"] }},
  {{ id: "o3", name: "Untouched Look", item_ids: ["w3", "w4"] }},
];
const calendarLogs = [
  {{ id: "c1", date: "2026-12-20", item_ids: ["w1", "w4"] }},
  {{ id: "c2", date: "2026-12-21", item_ids: ["w3", "w4"] }},
];

// Deduplication + stale ID filtering + exact counts
const impact = computeBatchDeleteImpact(["w1", "w2", "w2", "missing-id"], wardrobe, outfits, calendarLogs);
assert.equal(impact.deleteCount, 2);
assert.deepEqual(impact.deleteIds, ["w1", "w2"]);
assert.equal(impact.affectedOutfitCount, 2);
assert.equal(impact.emptiedOutfitCount, 1);
assert.equal(impact.updatedOutfitCount, 1);
assert.equal(impact.affectedCalendarCount, 1);
assert.deepEqual(impact.affectedOutfits[0], {{
  id: "o1", name: "All Selected Look", totalPieces: 2, removedCount: 2, remainingCount: 0, willBeEmpty: true,
}});
assert.deepEqual(impact.affectedOutfits[1], {{
  id: "o2", name: "Partial Look", totalPieces: 2, removedCount: 1, remainingCount: 1, willBeEmpty: false,
}});

// Mode 1: delete_affected (removes both o1 and o2, keeps o3)
const resDel = applyBatchDelete(["w1", "w2", "missing-id"], wardrobe, outfits, {{ outfitMode: "delete_affected" }});
assert.equal(resDel.deletedItemCount, 2);
assert.equal(resDel.deletedOutfitCount, 2);
assert.equal(resDel.updatedOutfitCount, 0);
assert.deepEqual(resDel.wardrobe.map((i) => i.id), ["w3", "w4"]);
assert.deepEqual(resDel.outfits.map((o) => o.id), ["o3"]);

// Mode 2: keep_updated (drops emptied o1, strips w2 from o2, leaves o3 untouched)
const resUpd = applyBatchDelete(["w1", "w2"], wardrobe, outfits, {{ outfitMode: "keep_updated" }});
assert.equal(resUpd.deletedItemCount, 2);
assert.equal(resUpd.deletedOutfitCount, 1);
assert.equal(resUpd.updatedOutfitCount, 1);
assert.deepEqual(resUpd.wardrobe.map((i) => i.id), ["w3", "w4"]);
assert.deepEqual(resUpd.outfits, [
  {{ id: "o2", name: "Partial Look", item_ids: ["w3"] }},
  {{ id: "o3", name: "Untouched Look", item_ids: ["w3", "w4"] }},
]);

// Empty / unknown selection is a clean no-op
const noop = applyBatchDelete(["nope"], wardrobe, outfits, {{ outfitMode: "delete_affected" }});
assert.equal(noop.deletedItemCount, 0);
assert.equal(noop.deletedOutfitCount, 0);
assert.equal(noop.wardrobe.length, 4);
assert.equal(noop.outfits.length, 3);

console.log("BATCH_DELETE_UTILS_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"batch delete utils test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("BATCH_DELETE_UTILS_OK", proc.stdout)

    def test_upload_batch_cap_and_large_wardrobe_scale(self) -> None:
        import re
        from collections import Counter

        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        mod_uri = (ROOT / "static" / "wardrobe_utils.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{
  MAX_UPLOAD_BATCH_SIZE,
  enforceUploadBatchCap,
  computeBatchDeleteImpact,
  applyBatchDelete,
}} from {json.dumps(mod_uri)};

const makeImages = (n, prefix = "img") =>
  Array.from({{ length: n }}, (_, i) => ({{ name: `${{prefix}}_${{i + 1}}.jpg`, type: "image/jpeg" }}));

// 1) Constant check
assert.equal(MAX_UPLOAD_BATCH_SIZE, 30);

// 2) 25 images at 0 staged -> all accepted, 5 slots remaining
const r25 = enforceUploadBatchCap(makeImages(25), 0);
assert.equal(r25.accepted.length, 25);
assert.equal(r25.skippedForBatchCap, 0);
assert.equal(r25.skippedNonImage, 0);
assert.equal(r25.remainingBatchSlots, 5);
assert.equal(r25.batchFull, false);
assert.equal(r25.nextStagedCount, 25);
assert.equal(r25.maxBatchSize, 30);

// 3) 45 images at 0 staged -> capped at 30, 15 skipped
const r45 = enforceUploadBatchCap(makeImages(45), 0);
assert.equal(r45.accepted.length, 30);
assert.equal(r45.skippedForBatchCap, 15);
assert.equal(r45.skippedNonImage, 0);
assert.equal(r45.remainingBatchSlots, 0);
assert.equal(r45.batchFull, true);
assert.equal(r45.nextStagedCount, 30);

// 4) Incremental 20 already staged + 15 incoming -> 10 accepted, 5 skipped
const rInc = enforceUploadBatchCap(makeImages(15, "more"), 20);
assert.equal(rInc.accepted.length, 10);
assert.equal(rInc.skippedForBatchCap, 5);
assert.equal(rInc.nextStagedCount, 30);
assert.equal(rInc.remainingBatchSlots, 0);
assert.equal(rInc.batchFull, true);

// 5) Full 30 already staged + 5 incoming -> 0 accepted, 5 skipped
const rFull = enforceUploadBatchCap(makeImages(5, "extra"), 30);
assert.equal(rFull.accepted.length, 0);
assert.equal(rFull.skippedForBatchCap, 5);
assert.equal(rFull.nextStagedCount, 30);
assert.equal(rFull.remainingBatchSlots, 0);
assert.equal(rFull.batchFull, true);

// 6) Mixed drop: 32 valid images (incl. empty MIME .heic/.jpg) + 3 non-image/folder entries
const mixedIncoming = [
  ...makeImages(30, "pic"),
  {{ name: "coat.heic", type: "" }},
  {{ name: "scarf.jpg", type: "" }},
  {{ name: "wardrobe", type: "" }},
  {{ name: "notes.txt", type: "text/plain" }},
  {{ name: "data.json", type: "application/json" }},
];
const rMixed = enforceUploadBatchCap(mixedIncoming, 0);
assert.equal(rMixed.accepted.length, 30);
assert.equal(rMixed.skippedForBatchCap, 2);
assert.equal(rMixed.skippedNonImage, 3);
assert.equal(rMixed.remainingBatchSlots, 0);
assert.equal(rMixed.batchFull, true);
assert.equal(rMixed.nextStagedCount, 30);

// Explicit maxBatchSize: 0 edge case + FileList-like iterable support
const fileListLike = {{
  0: {{ name: "a.webp", type: "image/webp" }},
  1: {{ name: "b.avif", type: "" }},
  length: 2,
}};
const rZero = enforceUploadBatchCap(fileListLike, 0, {{ maxBatchSize: 0 }});
assert.equal(rZero.accepted.length, 0);
assert.equal(rZero.skippedForBatchCap, 2);
assert.equal(rZero.batchFull, true);
assert.equal(rZero.maxBatchSize, 0);

// 7) Large-wardrobe scale: 212 items + 40 outfits + 60 calendar logs, deleting 30 items
const largeWardrobe = Array.from({{ length: 212 }}, (_, i) => ({{
  id: `w-${{i + 1}}`,
  name: `Piece ${{i + 1}}`,
}}));
const deleteIds = largeWardrobe.slice(0, 30).map((i) => i.id);
const deleteSet = new Set(deleteIds);

const largeOutfits = Array.from({{ length: 40 }}, (_, i) => {{
  if (i < 5) {{
    // Emptied: all items inside deleted 30
    return {{ id: `o-${{i + 1}}`, name: `Emptied ${{i + 1}}`, item_ids: [`w-${{i * 2 + 1}}`, `w-${{i * 2 + 2}}`] }};
  }}
  if (i < 20) {{
    // Partially affected: 1 deleted + 2 surviving
    const idx = i - 5;
    return {{
      id: `o-${{i + 1}}`,
      name: `Partial ${{i + 1}}`,
      item_ids: [`w-${{idx + 11}}`, `w-${{31 + idx}}`, `w-${{61 + idx}}`],
    }};
  }}
  // Untouched: all surviving
  const base = 91 + (i - 20) * 3;
  return {{
    id: `o-${{i + 1}}`,
    name: `Safe ${{i + 1}}`,
    item_ids: [`w-${{base}}`, `w-${{base + 1}}`, `w-${{base + 2}}`],
  }};
}});

const largeCalendarLogs = Array.from({{ length: 60 }}, (_, i) => ({{
  id: `c-${{i + 1}}`,
  date: `2026-11-${{String((i % 30) + 1).padStart(2, "0")}}`,
  item_ids: i < 15 ? [`w-${{i + 1}}`, `w-${{180 + i}}`] : [`w-${{100 + (i % 50)}}`, `w-${{160 + (i % 40)}}`],
}}));

const scaleImpact = computeBatchDeleteImpact(deleteIds, largeWardrobe, largeOutfits, largeCalendarLogs);
assert.equal(scaleImpact.deleteCount, 30);
assert.equal(scaleImpact.affectedOutfitCount, 20);
assert.equal(scaleImpact.emptiedOutfitCount, 5);
assert.equal(scaleImpact.updatedOutfitCount, 15);
assert.equal(scaleImpact.affectedCalendarCount, 15);

const scaleDel = applyBatchDelete(deleteIds, largeWardrobe, largeOutfits, {{ outfitMode: "delete_affected" }});
assert.equal(scaleDel.deletedItemCount, 30);
assert.equal(scaleDel.deletedOutfitCount, 20);
assert.equal(scaleDel.updatedOutfitCount, 0);
assert.equal(scaleDel.wardrobe.length, 182);
assert.equal(scaleDel.outfits.length, 20);
assert.ok(scaleDel.outfits.every((o) => o.item_ids.length > 0 && o.item_ids.every((id) => !deleteSet.has(id))));

const scaleKeep = applyBatchDelete(deleteIds, largeWardrobe, largeOutfits, {{ outfitMode: "keep_updated" }});
assert.equal(scaleKeep.deletedItemCount, 30);
assert.equal(scaleKeep.deletedOutfitCount, 5);
assert.equal(scaleKeep.updatedOutfitCount, 15);
assert.equal(scaleKeep.wardrobe.length, 182);
assert.equal(scaleKeep.outfits.length, 35);
assert.ok(scaleKeep.outfits.every((o) => o.item_ids.length > 0 && o.item_ids.every((id) => !deleteSet.has(id))));

console.log("UPLOAD_BATCH_CAP_SCALE_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(
            proc.returncode,
            0,
            msg=f"upload batch cap / scale utils test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}",
        )
        self.assertIn("UPLOAD_BATCH_CAP_SCALE_OK", proc.stdout)

        # Python live-server scale check: 212-piece wardrobe -> POST /api/recommend
        palette = [
            ("Classic Navy", "#1E3A5F"),
            ("Ivory", "#F5F0E6"),
            ("Charcoal", "#36454F"),
            ("Olive", "#556B2F"),
            ("Camel", "#C19A6B"),
            ("Espresso", "#3B2314"),
            ("Burgundy", "#6B1D2F"),
            ("Slate Blue", "#6A7BA2"),
        ]
        cat_specs = [
            ("tops", 60, "Crewneck Sweater", "Cotton", (42, 78)),
            ("bottoms", 45, "Tailored Trousers", "Wool Blend", (35, 80)),
            ("outerwear", 32, "Field / Utility Jacket", "Waxed Cotton", (25, 65)),
            ("dresses", 20, "Midi Dress", "Silk Blend", (55, 88)),
            ("shoes", 30, "Leather Loafers", "Leather", (32, 90)),
            ("accessories", 25, "Tote Bag", "Canvas", (20, 95)),
        ]
        wardrobe_212 = []
        valid_ids = set()
        for category, count, subcat, fabric, (tmin, tmax) in cat_specs:
            for idx in range(count):
                color_name, color_hex = palette[idx % len(palette)]
                item_id = f"scale-{category}-{idx + 1}"
                valid_ids.add(item_id)
                wardrobe_212.append(
                    {
                        "id": item_id,
                        "name": f"{color_name} {subcat} {idx + 1}",
                        "category": category,
                        "subcategory": subcat,
                        "primary_color": color_name,
                        "primary_hex": color_hex,
                        "colors": [{"name": color_name, "hex": color_hex}],
                        "pattern": "Solid",
                        "fabric": fabric,
                        "fit": "Relaxed" if idx % 2 == 0 else "Tailored",
                        "formality": (idx % 4) + 1,
                        "seasons": ["spring", "summer", "fall", "winter"],
                        "temp_min_f": tmin,
                        "temp_max_f": tmax,
                        "weather_tags": ["breathable", "windproof"] if category == "outerwear" else ["breathable"],
                        "style_tags": ["minimal", "casual", "layered"],
                    }
                )
        self.assertEqual(len(wardrobe_212), 212)

        st, rec = api_req(
            self.base_url,
            "POST",
            "/api/recommend",
            {
                "wardrobe": wardrobe_212,
                "occasion": "Casual Weekend",
                "temp_f": 58,
                "condition": "cloudy",
                "limit": 4,
            },
            extra_headers={"X-Atelier-User-Email": "guest@local.browser"},
        )
        self.assertEqual(st, 200)
        self.assertIsInstance(rec.get("outfits"), list)
        self.assertGreaterEqual(len(rec["outfits"]), 1)
        for outfit in rec["outfits"]:
            item_ids = outfit.get("item_ids", [])
            self.assertGreaterEqual(len(item_ids), 1)
            for oid in item_ids:
                self.assertIn(oid, valid_ids)
            for item_obj in outfit.get("items", []):
                if isinstance(item_obj, dict) and item_obj.get("id"):
                    self.assertIn(item_obj["id"], valid_ids)

        # Static HTML contract check for batch cap controls & unique IDs
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        for required_attr in (
            'id="drop-zone-batch-cap"',
            'id="staged-limit"',
            'id="staged-batch-notice"',
        ):
            self.assertIn(required_attr, html)
        self.assertRegex(html, r"(?i)\b30\s+photos?\s+per\s+batch\b")

        stripped_html = re.sub(r"<!--.*?-->", "", html, flags=re.S)
        stripped_html = re.sub(r"<script\b[^>]*>.*?</script>", "", stripped_html, flags=re.S | re.I)
        stripped_html = re.sub(r"<style\b[^>]*>.*?</style>", "", stripped_html, flags=re.S | re.I)
        html_ids = re.findall(r'\bid="([^"]+)"', stripped_html)
        dupes = [k for k, v in Counter(html_ids).items() if v > 1]
        self.assertEqual(dupes, [], msg=f"Duplicate HTML IDs in static/index.html: {dupes}")

    def test_stale_metadata_detection_and_rescan_hooks(self) -> None:
        import re
        from collections import Counter

        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        mod_uri = (ROOT / "static" / "wardrobe_utils.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{
  CURRENT_METADATA_VERSION,
  METADATA_VERSION_SUMMARY,
  assessItemMetadataFreshness,
  summarizeStaleWardrobe,
}} from {json.dumps(mod_uri)};

assert.equal(CURRENT_METADATA_VERSION, 2);
assert.equal(
  METADATA_VERSION_SUMMARY,
  "Photo quality clarity score, weather & style tags, temperature range, fabric & fit"
);

// Non-object defensive guard
const nullRes = assessItemMetadataFreshness(null);
assert.equal(nullRes.isStale, false);
assert.deepEqual(nullRes.reasons, []);
assert.deepEqual(nullRes.missingFields, []);
assert.equal(nullRes.itemMetadataVersion, 0);
assert.equal(nullRes.currentMetadataVersion, 2);

const freshBase = {{
  id: "fresh-top-1",
  category: "tops",
  schema_version: 4,
  metadata_version: 2,
  colors: [{{ name: "Navy", hex: "#1E3A5F" }}],
  fabric: "cotton",
  fit: "relaxed",
  formality: 2,
  temp_min_f: 50,
  temp_max_f: 78,
  weather_tags: ["mild"],
  style_tags: ["casual"],
}};

// 1) Fresh apparel item
const rFresh = assessItemMetadataFreshness(freshBase);
assert.equal(rFresh.isStale, false);
assert.equal(rFresh.reasons.length, 0);
assert.deepEqual(rFresh.missingFields, []);
assert.equal(rFresh.itemMetadataVersion, 2);
assert.equal(rFresh.currentMetadataVersion, 2);

// 2) Fresh shoes / accessories items with empty fit
const rShoes = assessItemMetadataFreshness({{ ...freshBase, id: "s1", category: "shoes", fit: "" }});
assert.equal(rShoes.isStale, false);
assert.equal(rShoes.reasons.length, 0);
const rAcc = assessItemMetadataFreshness({{ ...freshBase, id: "a1", category: "accessories", fit: "" }});
assert.equal(rAcc.isStale, false);
assert.equal(rAcc.reasons.length, 0);

// 3) Apparel item missing fit
const rMissingFit = assessItemMetadataFreshness({{ ...freshBase, id: "t1", category: "tops", fit: "" }});
assert.equal(rMissingFit.isStale, true);
assert.ok(rMissingFit.missingFields.includes("fit"));
assert.ok(rMissingFit.reasons.includes("missing_metadata_fields"));

// 4) Legacy items missing metadata_version or with metadata_version: 1
const legacyMissingVer = {{ ...freshBase, id: "old-0" }};
delete legacyMissingVer.metadata_version;
const rOldMissing = assessItemMetadataFreshness(legacyMissingVer);
assert.equal(rOldMissing.isStale, true);
assert.ok(rOldMissing.reasons.includes("older_metadata_version"));
assert.equal(rOldMissing.itemMetadataVersion, 0);

const rOldV1 = assessItemMetadataFreshness({{ ...freshBase, id: "old-1", metadata_version: 1 }});
assert.equal(rOldV1.isStale, true);
assert.ok(rOldV1.reasons.includes("older_metadata_version"));
assert.equal(rOldV1.itemMetadataVersion, 1);

// Null / empty string numeric metadata must be flagged missing (Number(null/"" ) === 0 trap)
const rNullNums = assessItemMetadataFreshness({{
  ...freshBase,
  id: "null-nums",
  formality: null,
  temp_min_f: "",
  temp_max_f: 70,
}});
assert.equal(rNullNums.isStale, true);
assert.ok(rNullNums.missingFields.includes("formality"));
assert.ok(rNullNums.missingFields.includes("temperature_range"));

// 5) Legacy item with schema_version: 3, metadata_version: 2
const rOldSchema = assessItemMetadataFreshness({{ ...freshBase, id: "old-schema", schema_version: 3, metadata_version: 2 }});
assert.equal(rOldSchema.isStale, true);
assert.ok(rOldSchema.reasons.includes("older_schema_version"));

// 6) 212-piece mixed closet: 150 fresh + 62 stale
const mixedWardrobe = [
  ...Array.from({{ length: 150 }}, (_, i) => ({{
    ...freshBase,
    id: `fresh-${{i + 1}}`,
    category: i % 5 === 0 ? "shoes" : i % 7 === 0 ? "accessories" : "tops",
    fit: i % 5 === 0 || i % 7 === 0 ? "" : "relaxed",
  }})),
  ...Array.from({{ length: 62 }}, (_, i) => ({{
    ...freshBase,
    id: `stale-${{i + 1}}`,
    metadata_version: i < 40 ? 1 : 2,
    fit: i >= 40 ? "" : "relaxed",
    fabric: i >= 52 ? "" : "cotton",
  }})),
];
assert.equal(mixedWardrobe.length, 212);

const summary = summarizeStaleWardrobe(mixedWardrobe);
assert.equal(summary.totalCount, 212);
assert.equal(summary.staleCount, 62);
assert.equal(summary.freshCount, 150);
assert.equal(summary.staleIds.length, 62);
assert.equal(summary.staleItems.length, 62);
assert.equal(summary.missingFieldCounts.fit, 22);
assert.equal(summary.missingFieldCounts.fabric, 10);
assert.equal(summary.currentMetadataVersion, 2);

console.log("STALE_METADATA_UTILS_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(
            proc.returncode,
            0,
            msg=f"stale metadata utils test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}",
        )
        self.assertIn("STALE_METADATA_UTILS_OK", proc.stdout)

        # Static HTML contract check for stale metadata rescan hooks & unique IDs
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        for required_attr in (
            'id="wardrobe-rescan-stale-btn"',
            'id="wardrobe-select-stale-btn"',
            'id="pdp-stale-meta-box"',
        ):
            self.assertIn(required_attr, html)

        stripped_html = re.sub(r"<!--.*?-->", "", html, flags=re.S)
        stripped_html = re.sub(r"<script\b[^>]*>.*?</script>", "", stripped_html, flags=re.S | re.I)
        stripped_html = re.sub(r"<style\b[^>]*>.*?</style>", "", stripped_html, flags=re.S | re.I)
        html_ids = re.findall(r'\bid="([^"]+)"', stripped_html)
        dupes = [k for k, v in Counter(html_ids).items() if v > 1]
        self.assertEqual(dupes, [], msg=f"Duplicate HTML IDs in static/index.html: {dupes}")

    def test_gdrive_tanuki_rename_approval_flow(self) -> None:
        import re
        from collections import Counter

        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        mod_uri = (ROOT / "static" / "storage.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{
  DRIVE_FOLDER_NAME,
  DRIVE_DATA_FILENAME,
  LEGACY_DRIVE_FOLDER_NAME,
  LEGACY_DRIVE_DATA_FILENAME,
  GoogleDriveStore,
}} from {json.dumps(mod_uri)};

assert.equal(DRIVE_FOLDER_NAME, "Tanuki");
assert.equal(DRIVE_DATA_FILENAME, "tanuki-wardrobe.json");
assert.equal(LEGACY_DRIVE_FOLDER_NAME, "Atelier Wardrobe");
assert.equal(LEGACY_DRIVE_DATA_FILENAME, "atelier-wardrobe.json");

function makeMockFetch(filesState) {{
  const calls = [];
  const fn = async (url, init = {{}}) => {{
    const method = (init.method || "GET").toUpperCase();
    const u = new URL(url);
    calls.push({{ method, pathname: u.pathname, search: u.search, body: init.body || "" }});

    if (method === "GET" && u.pathname === "/drive/v3/files") {{
      const q = decodeURIComponent(u.searchParams.get("q") || "");
      const nameMatch = q.match(/name='([^']+)'/);
      const targetName = nameMatch ? nameMatch[1] : "";
      const isFolder = q.includes("application/vnd.google-apps.folder");
      const matches = filesState.filter((f) =>
        f.name === targetName && (isFolder ? f.mimeType === "application/vnd.google-apps.folder" : f.mimeType !== "application/vnd.google-apps.folder")
      );
      return new Response(JSON.stringify({{ files: matches }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
    }}

    if (method === "POST" && u.pathname === "/drive/v3/files") {{
      const meta = JSON.parse(init.body);
      const created = {{ id: "new-folder-1", name: meta.name, mimeType: meta.mimeType }};
      filesState.push(created);
      return new Response(JSON.stringify(created), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
    }}

    if (method === "POST" && u.pathname === "/upload/drive/v3/files") {{
      const m = String(init.body).match(/"name":"([^"]+)"/);
      const created = {{ id: "new-file-1", name: m ? m[1] : "", mimeType: "application/json" }};
      filesState.push(created);
      return new Response(JSON.stringify(created), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
    }}

    if (method === "PATCH" && u.pathname.startsWith("/upload/drive/v3/files/")) {{
      const id = u.pathname.split("/").pop();
      const m = String(init.body).match(/"name":"([^"]+)"/);
      const hit = filesState.find((f) => f.id === id);
      assert.ok(hit, `Missing file id ${{id}}`);
      if (m) hit.name = m[1];
      return new Response(JSON.stringify(hit), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
    }}

    if (method === "PATCH" && u.pathname.startsWith("/drive/v3/files/")) {{
      const id = u.pathname.split("/").pop();
      const meta = JSON.parse(init.body);
      const hit = filesState.find((f) => f.id === id);
      assert.ok(hit, `Missing id ${{id}}`);
      hit.name = meta.name;
      return new Response(JSON.stringify(hit), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
    }}

    throw new Error(`Unexpected fetch: ${{method}} ${{url}}`);
  }};
  return {{ fn, calls }};
}}

const realFetch = globalThis.fetch;
try {{
  // Case 1: Brand-new Drive user gets Tanuki/tanuki-wardrobe.json immediately
  const newState = [];
  const mock1 = makeMockFetch(newState);
  globalThis.fetch = mock1.fn;
  const sNew = new GoogleDriveStore("client-id");
  sNew.accessToken = "tok";
  await sNew._ensureFolderAndFile();
  assert.equal(sNew.hasLegacyNames, false);
  assert.equal(sNew.getStorageDisplayPath(), "Tanuki/tanuki-wardrobe.json");
  assert.equal(newState[0].name, "Tanuki");
  await sNew.saveAll({{ items: [], outfits: [], calendar_logs: [], settings: null }});
  assert.equal(newState[1].name, "tanuki-wardrobe.json");

  // Case 2: Existing legacy Drive user -> detected, NOT silently renamed
  const legacyState = [
    {{ id: "old-folder", name: "Atelier Wardrobe", mimeType: "application/vnd.google-apps.folder" }},
    {{ id: "old-file", name: "atelier-wardrobe.json", mimeType: "application/json" }},
  ];
  const mock2 = makeMockFetch(legacyState);
  globalThis.fetch = mock2.fn;
  const sLegacy = new GoogleDriveStore("client-id");
  sLegacy.accessToken = "tok";
  await sLegacy._ensureFolderAndFile();
  assert.equal(mock2.calls.filter((c) => c.method === "PATCH").length, 0);
  assert.equal(sLegacy.hasLegacyNames, true);
  assert.equal(sLegacy.getStorageDisplayPath(), "Atelier Wardrobe/atelier-wardrobe.json");

  // Case 3: saveAll() before approval preserves legacy filename
  await sLegacy.saveAll({{ items: [], outfits: [], calendar_logs: [], settings: null }});
  assert.equal(legacyState[0].name, "Atelier Wardrobe");
  assert.equal(legacyState[1].name, "atelier-wardrobe.json");
  assert.equal(sLegacy.hasLegacyNames, true);

  // Case 4: User approves renameLegacyToTanuki() -> renames both in place
  mock2.calls.length = 0;
  const renamed = await sLegacy.renameLegacyToTanuki();
  assert.deepEqual(renamed, {{
    folderName: "Tanuki",
    fileName: "tanuki-wardrobe.json",
    renamedFolder: true,
    renamedFile: true,
  }});
  assert.equal(mock2.calls.filter((c) => c.method === "PATCH" && c.pathname.startsWith("/drive/v3/files/")).length, 2);
  assert.equal(legacyState[0].name, "Tanuki");
  assert.equal(legacyState[1].name, "tanuki-wardrobe.json");
  assert.equal(sLegacy.hasLegacyNames, false);
  assert.equal(sLegacy.getStorageDisplayPath(), "Tanuki/tanuki-wardrobe.json");

  // Case 5: Already-renamed user -> clean detection, no legacy prompt
  const mock3 = makeMockFetch(legacyState);
  globalThis.fetch = mock3.fn;
  const sFresh = new GoogleDriveStore("client-id");
  sFresh.accessToken = "tok";
  await sFresh._ensureFolderAndFile();
  assert.equal(sFresh.hasLegacyNames, false);
  assert.equal(sFresh.getStorageDisplayPath(), "Tanuki/tanuki-wardrobe.json");
}} finally {{
  globalThis.fetch = realFetch;
}}

console.log("GDRIVE_TANUKI_RENAME_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(
            proc.returncode,
            0,
            msg=f"gdrive rename approval test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}",
        )
        self.assertIn("GDRIVE_TANUKI_RENAME_OK", proc.stdout)

        # Static HTML checks for approval modal & Settings trigger
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        for required_attr in (
            'id="drive-rename-modal"',
            'id="drive-rename-current-path"',
            'id="drive-rename-target-path"',
            'id="drive-rename-confirm-btn"',
            'id="drive-rename-keep-btn"',
            'id="rename-gdrive-to-tanuki-btn"',
        ):
            self.assertIn(required_attr, html)

        stripped_html = re.sub(r"<!--.*?-->", "", html, flags=re.S)
        stripped_html = re.sub(r"<script\b[^>]*>.*?</script>", "", stripped_html, flags=re.S | re.I)
        stripped_html = re.sub(r"<style\b[^>]*>.*?</style>", "", stripped_html, flags=re.S | re.I)
        html_ids = re.findall(r'\bid="([^"]+)"', stripped_html)
        dupes = [k for k, v in Counter(html_ids).items() if v > 1]
        self.assertEqual(dupes, [], msg=f"Duplicate HTML IDs in static/index.html: {dupes}")


if __name__ == "__main__":
    unittest.main()
