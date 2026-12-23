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
        bg_url = (ROOT / "static" / "bg_removal.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import * as ai from {json.dumps(js_url)};
import * as accessMod from {json.dumps(access_url)};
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
assert.equal(cfgJson.kv_quota_enabled, false);

// Mock cursor-paginated USAGE_QUOTA_KV to test 4-tier dual-key throttling & admin usage in Cloudflare JS
function createMockKv() {{
  const map = new Map();
  return {{
    async get(k, type) {{
      if (!map.has(k)) return null;
      const val = map.get(k);
      return type === "json" ? JSON.parse(val) : val;
    }},
    async put(k, v) {{ map.set(k, String(v)); }},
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
