"""Calendar helpers, outfit photo matching, and Shop Fit Check tests."""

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


class TestCalendarAndShopping(StatelessServerTestCase):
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


if __name__ == "__main__":
    unittest.main()
