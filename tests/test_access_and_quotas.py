"""Access tiers, encrypted allowlists, dual-key quotas, and spend caps."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import unittest
from io import BytesIO
from pathlib import Path
from unittest import mock

from tests.helpers import ROOT, TINY_DATA_URL, TINY_PNG_B64, StatelessServerTestCase, api_req


class TestAccessAndQuotas(StatelessServerTestCase):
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


if __name__ == "__main__":
    unittest.main()
