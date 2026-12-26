"""Wardrobe cataloging, photo quality, batch cap, batch delete, and stale metadata tests."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import unittest
from io import BytesIO
from pathlib import Path
from unittest import mock

from tests.helpers import ROOT, TINY_DATA_URL, TINY_PNG_B64, StatelessServerTestCase, api_req, read_frontend_js


class TestWardrobeAndUpload(StatelessServerTestCase):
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

    def test_high_key_white_studio_quality_and_pre_scan_duplicates(self) -> None:
        import re
        from collections import Counter

        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        mod_uri = (ROOT / "static" / "wardrobe_utils.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{ scorePhotoQualityMetrics, isExactFingerprintMatch, findPreScanExactDuplicate }} from {json.dumps(mod_uri)};

// 1) Crisp pure-white studio tee on uniform #F3F3F4 background -> great (>=85)
const whiteStudio = scorePhotoQualityMetrics({{
  meanEdge: 3.9,
  edgeP95: 13.5,
  meanLum: 233.5,
  dynRange: 20,
  darkRatio: 0,
  brightRatio: 0.02,
  blownRatio: 0.0,
  meanBR: 231.5,
  meanBG: 231.5,
  meanBB: 231.5,
  meanBL: 231.5,
  borderLumStd: 0.4,
  meanFR: 235,
  meanFG: 235,
  meanFB: 235,
  meanFL: 235,
  maxDim: 1152,
  edgeBusyRatio: 0.0,
}});
assert.equal(whiteStudio.isHighKeyStudioWhite, true);
assert.ok(whiteStudio.score >= 85, `Expected white studio >=85, got ${{whiteStudio.score}}`);
assert.equal(whiteStudio.tier, "great");

// 2) Blurry white studio blob -> stays low (<70)
const blurryWhite = scorePhotoQualityMetrics({{
  meanEdge: 2.5,
  edgeP95: 6.0,
  meanLum: 238,
  dynRange: 10,
  darkRatio: 0,
  brightRatio: 0.05,
  blownRatio: 0.0,
  meanBR: 235,
  meanBG: 235,
  meanBB: 235,
  meanBL: 235,
  borderLumStd: 0.4,
  meanFR: 238,
  meanFG: 238,
  meanFB: 238,
  meanFL: 238,
  maxDim: 1152,
  edgeBusyRatio: 0.0,
}});
assert.ok(blurryWhite.score < 70, `Expected blurry white <70, got ${{blurryWhite.score}}`);
assert.equal(blurryWhite.tier, "low");

// 3) Cluttered room white tee -> NOT high-key studio
const roomWhite = scorePhotoQualityMetrics({{
  meanEdge: 6.0,
  edgeP95: 35.0,
  meanLum: 185,
  dynRange: 140,
  darkRatio: 0.02,
  brightRatio: 0.05,
  blownRatio: 0.0,
  meanBR: 170,
  meanBG: 165,
  meanBB: 155,
  meanBL: 165,
  borderLumStd: 24.5,
  meanFR: 210,
  meanFG: 205,
  meanFB: 195,
  meanFL: 205,
  maxDim: 1200,
  edgeBusyRatio: 0.35,
}});
assert.equal(roomWhite.isHighKeyStudioWhite, false);

// 4) Colored studio jacket -> stays 100 great
const coloredStudio = scorePhotoQualityMetrics({{
  meanEdge: 20.3,
  edgeP95: 127.6,
  meanLum: 157.4,
  dynRange: 180,
  darkRatio: 0.05,
  brightRatio: 0.01,
  blownRatio: 0.0,
  meanBR: 242.2,
  meanBG: 242.2,
  meanBB: 242.2,
  meanBL: 242.2,
  borderLumStd: 0.4,
  meanFR: 45,
  meanFG: 55,
  meanFB: 85,
  meanFL: 55,
  maxDim: 1152,
  edgeBusyRatio: 0.0,
}});
assert.equal(coloredStudio.isHighKeyStudioWhite, false);
assert.equal(coloredStudio.score, 100);

// Pre-scan exact duplicate checks
const fpA = new Uint8Array(256).fill(200);
fpA[10] = 50;
const fpSame = new Uint8Array(fpA);
fpSame[10] = 51;
const fpDifferentWhite = new Uint8Array(256).fill(200);
fpDifferentWhite[10] = 190; // diff 140 on logo/collar!

const wardrobe = [
  {{ id: "w1", name: "White Tee A", original_hash: "abc123", image_data: "data:image/jpeg;base64,AAA", fingerprint: fpA }},
];
// Exact SHA-256 hash match
const hHit = findPreScanExactDuplicate({{ originalHash: "abc123", dataUrl: "data:x", fingerprint: fpDifferentWhite }}, wardrobe, []);
assert.equal(hHit?.source, "wardrobe");
assert.equal(hHit?.matchType, "exact_file");

// Legacy wardrobe item without original_hash -> exact dataUrl match
const legacyWardrobe = [{{ id: "w2", name: "Legacy Tee", image_data: "data:image/jpeg;base64,SAME", fingerprint: null }}];
const dHit = findPreScanExactDuplicate({{ originalHash: "other", dataUrl: "data:image/jpeg;base64,SAME", fingerprint: null }}, legacyWardrobe, []);
assert.equal(dHit?.source, "wardrobe");
assert.equal(dHit?.matchType, "exact_image");

// Same photo duplicated inside staged batch
const sHit = findPreScanExactDuplicate(
  {{ originalHash: "new", dataUrl: "data:z", fingerprint: fpSame }},
  [],
  [{{ stagedId: "st1", filename: "tee1.jpg", originalHash: "h1", dataUrl: "data:y", fingerprint: fpA }}]
);
assert.equal(sHit?.source, "staged");
assert.equal(sHit?.matchType, "exact_visual");

// Different photo of another white tee -> NOT flagged!
const noHit = findPreScanExactDuplicate(
  {{ originalHash: "different-file", dataUrl: "data:image/jpeg;base64,BBB", fingerprint: fpDifferentWhite }},
  wardrobe,
  []
);
assert.equal(noHit, null);

// Regression: same-color shirts where 16 of 1024 pixels differ sharply (buttons vs. black cat logo).
// Old meanDiff-only formula rounded ~99.6% and falsely flagged as duplicate!
const fpButtonsShirt = new Uint8Array(1024).fill(215);
const fpBlackCatShirt = new Uint8Array(1024).fill(215);
for (let i = 300; i < 316; i += 1) {{
  fpBlackCatShirt[i] = 155;
}}
assert.equal(isExactFingerprintMatch(fpButtonsShirt, fpBlackCatShirt), false);
assert.equal(
  findPreScanExactDuplicate(
    {{ originalHash: "cat-logo-hash", dataUrl: "data:image/jpeg;base64,CAT", fingerprint: fpBlackCatShirt }},
    [{{ id: "w-btn", name: "Button Shirt", original_hash: "btn-hash", image_data: "data:image/jpeg;base64,BTN", fingerprint: fpButtonsShirt }}],
    []
  ),
  null
);
const fpButtonsReencoded = new Uint8Array(fpButtonsShirt);
fpButtonsReencoded[10] = 216;
fpButtonsReencoded[50] = 214;
assert.equal(isExactFingerprintMatch(fpButtonsShirt, fpButtonsReencoded), true);

console.log("WHITE_QUALITY_AND_PRE_DUP_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"STDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("WHITE_QUALITY_AND_PRE_DUP_OK", proc.stdout)

        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        for attr in (
            'id="staged-dup-banner"',
            'id="remove-staged-dups-btn"',
            'id="pdp-photo-zoom-frame"',
            'id="image-lightbox-modal"',
            'id="image-lightbox-img"',
            'See Full View',
        ):
            self.assertIn(attr, html)

        app_js = read_frontend_js()
        for token in ('data-q-rescan-hint="', 'data-q-rescan="', "[data-q-rescan]", "isExactFingerprintMatch(candFp, exFp)"):
            self.assertIn(token, app_js)
        self.assertNotIn("if (sim >= 99 &&", app_js)

        stripped_html = re.sub(r"<!--.*?-->", "", html, flags=re.S)
        stripped_html = re.sub(r"<script\b[^>]*>.*?</script>", "", stripped_html, flags=re.S | re.I)
        stripped_html = re.sub(r"<style\b[^>]*>.*?</style>", "", stripped_html, flags=re.S | re.I)
        html_ids = re.findall(r'\bid="([^"]+)"', stripped_html)
        dupes = [k for k, v in Counter(html_ids).items() if v > 1]
        self.assertEqual(dupes, [], msg=f"Duplicate HTML IDs: {dupes}")

    def test_back_photo_rescan_prompt_and_batch_scan_lock_hooks(self) -> None:
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        app_js = read_frontend_js()
        events_js = (ROOT / "static" / "js" / "events_core_and_wardrobe.js").read_text(encoding="utf-8")
        upload_js = (ROOT / "static" / "js" / "upload_scan.js").read_text(encoding="utf-8")

        for attr in (
            'id="pdp-photo-rescan-banner"',
            'id="pdp-photo-rescan-text"',
            'id="pdp-photo-rescan-hint"',
            'id="pdp-photo-rescan-btn"',
            'id="pdp-photo-rescan-dismiss-btn"',
        ):
            self.assertIn(attr, html)

        for token in (
            "function showPdpPhotoRescanBanner(",
            "function hidePdpPhotoRescanBanner(",
            "async function rescanOpenEditItem(",
            'showPdpPhotoRescanBanner("back")',
            'showPdpPhotoRescanBanner("front")',
            "isScanningBatch:",
            'title: hadUserKey ? "Running AI scan now…" : "Running Basic Scan now…"',
        ):
            self.assertIn(token, app_js)

        fn_start = events_js.index("async function rescanOpenEditItem(")
        fn_end = events_js.index('$("#rescan-item-btn")?.addEventListener', fn_start)
        fn_body = events_js[fn_start:fn_end]
        self.assertIn("back_image_data: scanBack", fn_body)
        self.assertIn("hidePdpPhotoRescanBanner()", fn_body)

        scan_start = upload_js.index("async function runStagedBatchScan(")
        scan_end = upload_js.index("function syncQueueHeaderButtons(", scan_start)
        scan_body = upload_js[scan_start:scan_end]
        self.assertIn("showBlockingSaveOverlay(", scan_body)
        self.assertIn("updateBlockingSaveOverlay(", scan_body)
        self.assertIn("hideBlockingSaveOverlay()", scan_body)
        self.assertIn("state.isScanningBatch = true;", scan_body)
        self.assertIn("state.isScanningBatch = false;", scan_body)


if __name__ == "__main__":
    unittest.main()
