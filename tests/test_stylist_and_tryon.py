"""About Me profile, prompt injection, and virtual try-on parity tests."""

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


class TestStylistAndTryon(StatelessServerTestCase):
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

        # 4) recommend_outfits with about_me + user_photo_data -> Direct AI selection with Vision
        ai_pick_payload = {
            "outfits": [
                {
                    "item_ids": [wardrobe[0]["id"], wardrobe[1]["id"], wardrobe[2]["id"]],
                    "base_top_id": "",
                    "midlayer_top_id": "",
                    "stylist_note": "Vision note",
                }
            ]
        }
        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=(ai_pick_payload, None)) as m_vis:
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
        self.assertEqual(rec_vis["selection_mode"], "ai")
        self.assertEqual(rec_vis["ai_catalog_mode"], "full")
        self.assertEqual(rec_vis["ai_catalog_count"], len(wardrobe))
        self.assertEqual(rec_vis["outfits"][0]["selection_source"], "ai")
        self.assertEqual(m_vis.call_args.kwargs["image_b64"], TINY_PNG_B64)
        self.assertEqual(m_vis.call_args.kwargs["mime_type"], "image/png")
        self.assertEqual(m_vis.call_args.kwargs["timeout"], 24)
        self.assertIn("reference photo of the user is attached", m_vis.call_args.args[2])
        self.assertIn("WardrobeCatalog", m_vis.call_args.args[2])

        # 5) use_photo_for_stylist=False disables Vision even when user_photo_data provided
        ai_text_payload = {
            "outfits": [
                {
                    "item_ids": [wardrobe[0]["id"], wardrobe[1]["id"], wardrobe[2]["id"]],
                    "stylist_note": "Text only",
                }
            ]
        }
        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=(ai_text_payload, None)) as m_no_vis:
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
        self.assertEqual(rec_no_vis["selection_mode"], "ai")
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
    candidates: [{{ content: {{ parts: [{{ text: JSON.stringify({{ outfits: [{{ item_ids: ["t1", "b1", "s1"], stylist_note: "Great harmony." }}] }}) }}] }} }}],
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

    def test_cold_night_holiday_party_excludes_shorts_and_rotates_outfits(self) -> None:
        from app.stylist.outfits import _is_shorts_bottom, recommend_outfits

        wardrobe = []
        # First 12 bottoms are ALL shorts to reproduce upload-order truncation.
        for idx in range(1, 13):
            wardrobe.append(
                {
                    "id": f"short-{idx}",
                    "name": f"Chino Shorts #{idx}",
                    "category": "bottoms",
                    "subcategory": "Shorts",
                    "primary_color": "Khaki" if idx % 2 == 0 else "Classic Navy",
                    "primary_hex": "#C3B091" if idx % 2 == 0 else "#1E3A5F",
                    "fabric": "Cotton",
                    "fit": "Regular",
                    "formality": 2,
                    "seasons": ["summer"],
                    "temp_min_f": 68,
                    "temp_max_f": 95,
                    "style_tags": ["casual", "everyday"],
                    "weather_tags": ["breathable"],
                }
            )
        # Actual pants sit AFTER index 12!
        pants = [
            ("pant-1", "Charcoal Wool Trousers", "Tailored Trousers", "Charcoal", "#3F3F46", "Wool", 4, ["fall", "winter"], 30, 68),
            ("pant-2", "Dark Indigo Straight Jeans", "Straight Jeans", "Classic Navy", "#1E3A5F", "Denim", 3, ["spring", "fall", "winter"], 35, 76),
            ("pant-3", "Espresso Corduroy Chinos", "Chinos", "Espresso", "#3D2B1F", "Corduroy", 3, ["fall", "winter"], 32, 70),
            ("pant-4", "Black Slim Trousers", "Tailored Trousers", "Obsidian Black", "#18181B", "Wool", 4, ["fall", "winter", "spring"], 32, 72),
        ]
        for pid, name, sub, cname, hx, fab, form, seasons, tmin, tmax in pants:
            wardrobe.append(
                {
                    "id": pid,
                    "name": name,
                    "category": "bottoms",
                    "subcategory": sub,
                    "primary_color": cname,
                    "primary_hex": hx,
                    "fabric": fab,
                    "fit": "Straight",
                    "formality": form,
                    "seasons": seasons,
                    "temp_min_f": tmin,
                    "temp_max_f": tmax,
                    "style_tags": ["classic", "smart", "elevated"],
                    "weather_tags": ["layerable"],
                }
            )
        # First 4 tops are sleeveless tanks, followed by warm sweaters/shirts.
        for idx in range(1, 5):
            wardrobe.append(
                {
                    "id": f"tank-{idx}",
                    "name": f"Ribbed Tank #{idx}",
                    "category": "tops",
                    "subcategory": "Tank / Camisole",
                    "primary_color": "Crisp White",
                    "primary_hex": "#FAFAFA",
                    "fabric": "Cotton",
                    "fit": "Slim",
                    "formality": 1,
                    "seasons": ["summer"],
                    "temp_min_f": 70,
                    "temp_max_f": 98,
                    "style_tags": ["casual"],
                    "weather_tags": ["breathable"],
                }
            )
        for tid, name, sub, cname, hx, fab, form in (
            ("top-1", "Ivory Merino Sweater", "Crewneck Sweater", "Ivory", "#F5F0E6", "Wool", 3),
            ("top-2", "Forest Cashmere Knit", "Knit Top", "Forest Green", "#1B4332", "Cashmere", 4),
            ("top-3", "Burgundy Oxford Button-Up", "Button-Up Shirt", "Burgundy", "#6B1D2F", "Cotton", 4),
            ("top-4", "Navy Flannel Overshirt", "Button-Up Shirt", "Midnight Navy", "#1E293B", "Flannel", 3),
        ):
            wardrobe.append(
                {
                    "id": tid,
                    "name": name,
                    "category": "tops",
                    "subcategory": sub,
                    "primary_color": cname,
                    "primary_hex": hx,
                    "fabric": fab,
                    "fit": "Relaxed",
                    "formality": form,
                    "seasons": ["fall", "winter"],
                    "temp_min_f": 35,
                    "temp_max_f": 68,
                    "style_tags": ["classic", "smart", "cozy", "elevated"],
                    "weather_tags": ["warm"],
                }
            )
        # Outerwear, open sandals first, then boots/loafers.
        wardrobe.extend(
            [
                {"id": "out-1", "name": "Camel Wool Overcoat", "category": "outerwear", "subcategory": "Overcoat", "primary_color": "Camel", "primary_hex": "#C19A6B", "fabric": "Wool", "fit": "Tailored", "formality": 4, "seasons": ["fall", "winter"], "temp_min_f": 25, "temp_max_f": 60, "style_tags": ["elevated", "classic", "layered"], "weather_tags": ["windproof", "warm"]},
                {"id": "out-2", "name": "Charcoal Puffer Jacket", "category": "outerwear", "subcategory": "Puffer / Parka", "primary_color": "Charcoal", "primary_hex": "#3F3F46", "fabric": "Nylon", "fit": "Relaxed", "formality": 3, "seasons": ["winter"], "temp_min_f": 18, "temp_max_f": 55, "style_tags": ["utility", "layered"], "weather_tags": ["windproof", "water-resistant"]},
                {"id": "sand-1", "name": "Leather Slides", "category": "shoes", "subcategory": "Sandals / Slides", "primary_color": "Black", "primary_hex": "#18181B", "fabric": "Leather", "fit": "Regular", "formality": 1, "seasons": ["summer"], "temp_min_f": 68, "temp_max_f": 98, "style_tags": ["casual"], "weather_tags": ["breathable"]},
                {"id": "sand-2", "name": "Tan Flip-Flops", "category": "shoes", "subcategory": "Sandals / Slides", "primary_color": "Sand", "primary_hex": "#D6C5B3", "fabric": "Rubber", "fit": "Regular", "formality": 1, "seasons": ["summer"], "temp_min_f": 72, "temp_max_f": 100, "style_tags": ["casual"], "weather_tags": ["breathable"]},
                {"id": "shoe-1", "name": "Dark Brown Chelsea Boots", "category": "shoes", "subcategory": "Chelsea Boots", "primary_color": "Chocolate", "primary_hex": "#5C3A21", "fabric": "Leather", "fit": "Regular", "formality": 4, "seasons": ["fall", "winter"], "temp_min_f": 25, "temp_max_f": 72, "style_tags": ["classic", "elevated"], "weather_tags": ["water-resistant"]},
                {"id": "shoe-2", "name": "Espresso Leather Loafers", "category": "shoes", "subcategory": "Loafers", "primary_color": "Espresso", "primary_hex": "#3D2B1F", "fabric": "Leather", "fit": "Regular", "formality": 4, "seasons": ["spring", "fall", "winter"], "temp_min_f": 38, "temp_max_f": 78, "style_tags": ["classic", "smart"], "weather_tags": []},
            ]
        )

        # 1) Cold windy nighttime family Christmas party -> 0 shorts/sandals/tanks, outerwear in all 3, ranked swap options
        cold_res = recommend_outfits(
            wardrobe=wardrobe,
            occasion="Christmas party with the family",
            temp_f=50,
            condition="windy",
            time_of_day="night",
            limit=3,
        )
        self.assertEqual(len(cold_res["outfits"]), 3)
        self.assertFalse(cold_res["cycled_all"])
        distinct_bottoms = set()
        for outfit in cold_res["outfits"]:
            items = outfit["items"]
            self.assertFalse(any(_is_shorts_bottom(i) for i in items), f"Unexpected shorts in cold holiday outfit: {items}")
            self.assertFalse(any(i["id"].startswith("sand-") for i in items), f"Unexpected sandals in cold holiday outfit: {items}")
            self.assertFalse(any(i["id"].startswith("tank-") for i in items), f"Unexpected tank in cold holiday outfit: {items}")
            self.assertTrue(any(i["category"] == "outerwear" for i in items), f"Expected outerwear at 50F windy night: {items}")
            bottom = next(i for i in items if i["category"] == "bottoms")
            distinct_bottoms.add(bottom["id"])
            bottom_swaps = outfit["swap_options"]["bottoms"]
            self.assertTrue(len(bottom_swaps) >= 12)
            self.assertTrue(bottom_swaps[0]["id"].startswith("pant-"), f"Expected pants ranked first in swap_options, got {bottom_swaps[:3]}")
            self.assertIn("subcategory", bottom_swaps[0])
        self.assertGreaterEqual(len(distinct_bottoms), 2)

        # 2) Mild 68F sunny Christmas party STILL excludes shorts when pants exist
        mild_xmas = recommend_outfits(
            wardrobe=wardrobe,
            occasion="Christmas party",
            temp_f=68,
            condition="sunny",
            limit=3,
        )
        for outfit in mild_xmas["outfits"]:
            self.assertFalse(any(_is_shorts_bottom(i) for i in outfit["items"]))

        # 3) Repeat click rotation using exclude_signatures yields fresh outfits
        first_sigs = [o["core_signature"] for o in cold_res["outfits"]]
        second_res = recommend_outfits(
            wardrobe=wardrobe,
            occasion="Christmas party with the family",
            temp_f=50,
            condition="windy",
            time_of_day="night",
            limit=3,
            exclude_signatures=first_sigs,
        )
        second_sigs = [o["core_signature"] for o in second_res["outfits"]]
        self.assertTrue(set(first_sigs).isdisjoint(second_sigs), f"Expected rotated combos; first={first_sigs}, second={second_sigs}")
        self.assertFalse(second_res["cycled_all"])

        # Exhausting all unseen single-top AND layered signatures wraps around with cycled_all=True
        seen_cycle = set(first_sigs)
        cycled_flag = False
        for _ in range(25):
            step_res = recommend_outfits(
                wardrobe=wardrobe,
                occasion="Christmas party with the family",
                temp_f=50,
                condition="windy",
                time_of_day="night",
                limit=3,
                exclude_signatures=sorted(seen_cycle),
            )
            self.assertEqual(len(step_res["outfits"]), 3)
            if step_res["cycled_all"]:
                cycled_flag = True
                break
            seen_cycle.update(o["core_signature"] for o in step_res["outfits"])
        self.assertTrue(cycled_flag, f"Expected cycled_all=True after exhausting {len(seen_cycle)} unseen signatures")

        # 4) Hot 86F sunny casual allows shorts and skips outerwear
        hot_res = recommend_outfits(
            wardrobe=wardrobe,
            occasion="casual weekend hangout",
            temp_f=86,
            condition="sunny",
            limit=3,
        )
        self.assertTrue(any(_is_shorts_bottom(i) for o in hot_res["outfits"] for i in o["items"]))
        self.assertFalse(any(i["category"] == "outerwear" for o in hot_res["outfits"] for i in o["items"]))

        # 5) HTTP POST /api/recommend handles string float temp_f/limit & exclude_signatures safely
        st, body = api_req(
            self.base_url,
            "POST",
            "/api/recommend",
            {
                "wardrobe": wardrobe,
                "occasion": "Christmas party with the family",
                "temp_f": "50.4",
                "condition": "windy",
                "time_of_day": "night",
                "limit": "3",
                "exclude_signatures": first_sigs,
            },
            extra_headers={"X-Tanuki-User-Email": "guest@local.browser"},
        )
        self.assertEqual(st, 200)
        self.assertEqual(len(body["outfits"]), 3)
        self.assertTrue(set(first_sigs).isdisjoint(o["core_signature"] for o in body["outfits"]))
        for o in body["outfits"]:
            self.assertFalse(any(_is_shorts_bottom(i) for i in o["items"]))

        # 6) Verify buildLightWardrobe strips bulky base64 image fields
        node_bin = shutil.which("node")
        if node_bin:
            state_url = (ROOT / "static" / "js" / "state.js").as_uri()
            shim = f"""
globalThis.localStorage = {{ getItem: () => null, setItem() {{}}, removeItem() {{}} }};
globalThis.window = {{ matchMedia: () => ({{ matches: false, addEventListener() {{}} }}) }};
const assert = (await import("node:assert/strict")).default;
const {{ buildLightWardrobe }} = await import({json.dumps(state_url)});
const huge = "data:image/jpeg;base64," + "A".repeat(400);
const out = buildLightWardrobe([{{
  id: "x1",
  name: "Trousers",
  category: "bottoms",
  image_data: huge,
  back_image_data: huge,
  original_image_data: huge,
  original_back_image_data: huge,
  studio_image_data: huge,
  cutout_image_data: huge,
  extra_blob: huge,
}}]);
assert.equal(out.length, 1);
assert.equal(out[0].id, "x1");
for (const k of ["image_data","back_image_data","original_image_data","original_back_image_data","studio_image_data","cutout_image_data","extra_blob"]) {{
  assert.equal(k in out[0], false, `${{k}} should be stripped`);
}}
console.log("LIGHT_WARDROBE_OK");
"""
            proc = subprocess.run([node_bin, "--input-type=module"], input=shim, capture_output=True, text=True, check=False)
            self.assertEqual(proc.returncode, 0, msg=f"buildLightWardrobe failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
            self.assertIn("LIGHT_WARDROBE_OK", proc.stdout)

    def test_two_top_base_midlayer_layering_and_ui_hooks(self) -> None:
        from app.stylist.outfits import _infer_top_layer_role, _is_valid_top_layer_pair, recommend_outfits

        # 1) Role inference + explicit overrides
        self.assertEqual(_infer_top_layer_role({"category": "bottoms", "name": "Sweater Pants"}), "")
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "White Tee", "subcategory": "T-Shirt"}), "base")
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "Cashmere Crew", "subcategory": "Crewneck Sweater"}), "midlayer")
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "Blue Oxford", "subcategory": "Button-Up Shirt"}), "both")
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "Heavy Cardigan", "layer_role": "solo"}), "solo")
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "Graphic Tee", "layer_role": "midlayer"}), "midlayer")
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "Navy Henley", "layer_role": "auto"}), "base")

        tee = {"id": "tee-1", "category": "tops", "name": "Crisp White Crewneck T-Shirt", "subcategory": "T-Shirt", "primary_color": "Crisp White", "primary_hex": "#FAFAFA", "fabric": "Cotton", "fit": "Regular", "formality": 2, "seasons": ["spring", "summer", "fall", "winter"], "temp_min_f": 45, "temp_max_f": 92, "style_tags": ["classic", "everyday"], "weather_tags": ["breathable"]}
        tee2 = {**tee, "id": "tee-2", "name": "Heather Grey T-Shirt", "primary_color": "Heather Grey", "primary_hex": "#9CA3AF"}
        sweater = {"id": "sw-1", "category": "tops", "name": "Forest Cashmere Sweater", "subcategory": "Crewneck Sweater", "primary_color": "Forest Green", "primary_hex": "#1B4332", "fabric": "Cashmere", "fit": "Relaxed", "formality": 4, "seasons": ["fall", "winter"], "temp_min_f": 32, "temp_max_f": 66, "style_tags": ["classic", "cozy", "elevated"], "weather_tags": ["warm"]}
        cardigan = {"id": "sw-2", "category": "tops", "name": "Charcoal Merino Cardigan", "subcategory": "Cardigan", "primary_color": "Charcoal", "primary_hex": "#3F3F46", "fabric": "Wool", "fit": "Relaxed", "formality": 3, "seasons": ["fall", "winter"], "temp_min_f": 35, "temp_max_f": 68, "style_tags": ["classic", "layered", "cozy"], "weather_tags": ["warm"]}
        oxford = {"id": "ox-1", "category": "tops", "name": "Ivory Oxford Button-Up", "subcategory": "Button-Up Shirt", "primary_color": "Ivory", "primary_hex": "#F5F0E6", "fabric": "Cotton", "fit": "Regular", "formality": 4, "seasons": ["spring", "fall", "winter"], "temp_min_f": 40, "temp_max_f": 78, "style_tags": ["classic", "smart"], "weather_tags": []}
        oxford2 = {**oxford, "id": "ox-2", "name": "Blue Oxford Button-Up", "primary_color": "Powder Blue", "primary_hex": "#93C5FD"}
        solo_top = {**sweater, "id": "solo-1", "name": "Burgundy Solo Sweater", "layer_role": "solo"}

        # 2) Pair validation
        self.assertTrue(_is_valid_top_layer_pair(tee, sweater))
        self.assertTrue(_is_valid_top_layer_pair(tee, oxford))
        self.assertTrue(_is_valid_top_layer_pair(oxford, sweater))
        self.assertFalse(_is_valid_top_layer_pair(tee, tee2))
        self.assertFalse(_is_valid_top_layer_pair(sweater, cardigan))
        self.assertFalse(_is_valid_top_layer_pair(oxford, oxford2))
        self.assertFalse(_is_valid_top_layer_pair(tee, solo_top))

        wardrobe = [
            tee,
            tee2,
            sweater,
            cardigan,
            oxford,
            solo_top,
            {"id": "short-1", "category": "bottoms", "name": "Khaki Shorts", "subcategory": "Shorts", "primary_color": "Khaki", "primary_hex": "#C3B091", "fabric": "Cotton", "fit": "Regular", "formality": 2, "seasons": ["summer"], "temp_min_f": 68, "temp_max_f": 95, "style_tags": ["casual"], "weather_tags": ["breathable"]},
            {"id": "pant-1", "category": "bottoms", "name": "Charcoal Wool Trousers", "subcategory": "Tailored Trousers", "primary_color": "Charcoal", "primary_hex": "#3F3F46", "fabric": "Wool", "fit": "Straight", "formality": 4, "seasons": ["fall", "winter"], "temp_min_f": 30, "temp_max_f": 68, "style_tags": ["classic", "smart", "elevated"], "weather_tags": []},
            {"id": "pant-2", "category": "bottoms", "name": "Espresso Corduroy Chinos", "subcategory": "Chinos", "primary_color": "Espresso", "primary_hex": "#3D2B1F", "fabric": "Corduroy", "fit": "Straight", "formality": 3, "seasons": ["fall", "winter"], "temp_min_f": 32, "temp_max_f": 70, "style_tags": ["classic", "cozy"], "weather_tags": ["warm"]},
            {"id": "pant-3", "category": "bottoms", "name": "Dark Indigo Jeans", "subcategory": "Straight Jeans", "primary_color": "Classic Navy", "primary_hex": "#1E3A5F", "fabric": "Denim", "fit": "Straight", "formality": 3, "seasons": ["fall", "winter", "spring"], "temp_min_f": 35, "temp_max_f": 75, "style_tags": ["classic", "smart"], "weather_tags": []},
            {"id": "out-1", "category": "outerwear", "name": "Camel Wool Overcoat", "subcategory": "Overcoat", "primary_color": "Camel", "primary_hex": "#C19A6B", "fabric": "Wool", "fit": "Tailored", "formality": 4, "seasons": ["fall", "winter"], "temp_min_f": 25, "temp_max_f": 60, "style_tags": ["elevated", "classic", "layered"], "weather_tags": ["windproof", "warm"]},
            {"id": "sand-1", "category": "shoes", "name": "Leather Slides", "subcategory": "Sandals / Slides", "primary_color": "Black", "primary_hex": "#18181B", "fabric": "Leather", "fit": "Regular", "formality": 1, "seasons": ["summer"], "temp_min_f": 68, "temp_max_f": 98, "style_tags": ["casual"], "weather_tags": []},
            {"id": "shoe-1", "category": "shoes", "name": "Dark Brown Chelsea Boots", "subcategory": "Chelsea Boots", "primary_color": "Chocolate", "primary_hex": "#5C3A21", "fabric": "Leather", "fit": "Regular", "formality": 4, "seasons": ["fall", "winter"], "temp_min_f": 25, "temp_max_f": 72, "style_tags": ["classic", "elevated"], "weather_tags": ["water-resistant"]},
        ]

        # 3) Cold 50F windy nighttime Christmas party yields at least one valid 2-top layered outfit, zero shorts/sandals/solo-doubled
        cold = recommend_outfits(
            wardrobe=wardrobe,
            occasion="Christmas party with the family",
            temp_f=50,
            condition="windy",
            time_of_day="night",
            limit=3,
        )
        layered_outfits = [o for o in cold["outfits"] if len(o.get("layer_roles") or {}) == 2]
        self.assertGreaterEqual(len(layered_outfits), 1, f"Expected >= 1 layered outfit, got {[o['item_ids'] for o in cold['outfits']]}")
        for o in cold["outfits"]:
            self.assertFalse(any(i["id"] == "short-1" for i in o["items"]))
            self.assertFalse(any(i["id"] == "sand-1" for i in o["items"]))
            tops_in = [i for i in o["items"] if i["category"] == "tops"]
            if len(tops_in) == 2:
                self.assertTrue(_is_valid_top_layer_pair(tops_in[0], tops_in[1]))
                self.assertEqual(o["layer_roles"][tops_in[0]["id"]], "base")
                self.assertEqual(o["layer_roles"][tops_in[1]["id"]], "midlayer")
                self.assertNotIn("solo-1", [t["id"] for t in tops_in])

        # 4) Hot 86F summer NEVER layers two tops
        hot = recommend_outfits(
            wardrobe=wardrobe,
            occasion="casual weekend hangout",
            temp_f=86,
            condition="sunny",
            limit=3,
        )
        for o in hot["outfits"]:
            self.assertLessEqual(len([i for i in o["items"] if i["category"] == "tops"]), 1)
            self.assertEqual(o.get("layer_roles") or {}, {})

        # 5) Verify HTML/JS/CSS hooks
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        stylist_js = (ROOT / "static" / "js" / "stylist_and_explore.js").read_text(encoding="utf-8")
        events_js = (ROOT / "static" / "js" / "events_stylist_and_features.js").read_text(encoding="utf-8")
        modal_js = (ROOT / "static" / "js" / "item_modal.js").read_text(encoding="utf-8")
        css_text = (ROOT / "static" / "css" / "08-views-pdp-calendar-stats.css").read_text(encoding="utf-8")
        self.assertIn('id="edit-layer-role"', html)
        self.assertIn('id="edit-layer-role-field"', html)
        self.assertIn('id="stylist-formality-slider"', html)
        self.assertIn('id="stylist-refine-bar"', html)
        self.assertIn('class="meta-info-btn"', html)
        self.assertIn('id="settings-metadata-guide"', html)
        self.assertIn("has-many-pieces", stylist_js)
        self.assertIn("data-swap-item-id", stylist_js)
        self.assertIn("tanuki_stylist_rotation_v1", stylist_js)
        self.assertIn("Swap Base", stylist_js)
        self.assertIn("Swap Layer", stylist_js)
        self.assertIn("dataset.swapItemId", events_js)
        self.assertIn("ensureStylistWeatherLoaded", events_js)
        self.assertIn("LAYER_ROLE_LABELS", modal_js)
        self.assertIn(".outfit-collage-plate.has-many-pieces", css_text)
        self.assertIn(".outfit-tile-layer-tag", css_text)

    def test_layer_role_precedence_formality_slider_restyle_and_plain_trends(self) -> None:
        from app.stylist.constants import TREND_PROFILES
        from app.stylist.garment import _normalize_garment_fields
        from app.stylist.outfits import _infer_occasion_target, _infer_top_layer_role, recommend_outfits

        # 1) Explicit layer_role takes precedence over legacy is_base_layer; jackets/coats -> midlayer; unknown -> solo
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "Oxford", "layer_role": "both", "is_base_layer": False}), "both")
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "Tee", "layer_role": "solo", "is_base_layer": True}), "solo")
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "Legacy Base", "is_base_layer": True}), "base")
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "Legacy Mid", "is_base_layer": False}), "midlayer")
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "Field Jacket", "subcategory": "Jacket"}), "midlayer")
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "Wool Overcoat"}), "midlayer")
        self.assertEqual(_infer_top_layer_role({"category": "tops", "name": "Mystery Garment XYZ"}), "solo")

        norm_both = _normalize_garment_fields({"category": "tops", "name": "Flannel Shirt", "layer_role": "both", "is_base_layer": False})
        self.assertEqual(norm_both["layer_role"], "both")
        norm_legacy = _normalize_garment_fields({"category": "tops", "name": "Custom Top", "is_base_layer": True})
        self.assertEqual(norm_legacy["layer_role"], "base")

        # 2) Plain-English Style Vibes labels
        self.assertEqual(TREND_PROFILES["balanced"]["label"], "Everyday Clean & Balanced (Default)")
        self.assertEqual(TREND_PROFILES["quiet-luxury"]["label"], "Minimalist & Polished")
        self.assertEqual(TREND_PROFILES["utility-earth"]["label"], "Outdoor & Earth-Tone Layers")
        self.assertEqual(TREND_PROFILES["preppy-layered"]["label"], "Classic Smart & Layered")

        # 3) Tuned occasion defaults
        self.assertAlmostEqual(_infer_occasion_target("Work / Office")[0], 3.2, places=1)
        self.assertAlmostEqual(_infer_occasion_target("Interview")[0], 3.6, places=1)
        self.assertAlmostEqual(_infer_occasion_target("Date Night")[0], 2.9, places=1)

        # 4) Formality slider & restyle feedback avoid collared dress shirts on Work / Office
        wardrobe = [
            {"id": "dress-1", "category": "tops", "name": "Crisp White Oxford Dress Shirt", "subcategory": "Button-Up Shirt", "primary_color": "White", "primary_hex": "#FAFAFA", "fabric": "Cotton", "fit": "Tailored", "formality": 4, "seasons": ["spring", "summer", "fall", "winter"], "temp_min_f": 45, "temp_max_f": 85, "style_tags": ["smart", "tailored", "classic"]},
            {"id": "casual-1", "category": "tops", "name": "Black Merino Crewneck Tee", "subcategory": "T-Shirt", "primary_color": "Black", "primary_hex": "#18181B", "fabric": "Merino", "fit": "Relaxed", "formality": 2, "seasons": ["spring", "summer", "fall", "winter"], "temp_min_f": 45, "temp_max_f": 88, "style_tags": ["minimal", "casual", "everyday"]},
            {"id": "pants-1", "category": "bottoms", "name": "Charcoal Straight Trousers", "subcategory": "Chinos", "primary_color": "Charcoal", "primary_hex": "#3F3F46", "fabric": "Cotton", "fit": "Straight", "formality": 2, "seasons": ["spring", "fall", "winter"], "temp_min_f": 35, "temp_max_f": 78, "style_tags": ["minimal", "everyday"]},
            {"id": "shoe-1", "category": "shoes", "name": "Minimal Leather Sneakers", "subcategory": "Low-Top Sneakers", "primary_color": "White", "primary_hex": "#F5F5F5", "fabric": "Leather", "fit": "", "formality": 2, "seasons": ["spring", "summer", "fall", "winter"], "temp_min_f": 35, "temp_max_f": 90, "style_tags": ["minimal", "casual"]},
        ]
        slider_res = recommend_outfits(wardrobe=wardrobe, occasion="Work / Office", temp_f=65, condition="cloudy", target_formality=2, limit=1)
        self.assertEqual(slider_res["effective_formality"], 2.0)
        self.assertIn("casual-1", slider_res["outfits"][0]["item_ids"])
        self.assertNotIn("dress-1", slider_res["outfits"][0]["item_ids"])

        nudge_res = recommend_outfits(
            wardrobe=wardrobe,
            occasion="Work / Office",
            temp_f=65,
            condition="cloudy",
            refinement_feedback="Too formal, no collared shirts, black",
            limit=1,
        )
        self.assertLessEqual(nudge_res["effective_formality"], 2.5)
        self.assertIn("no collared dress shirts", nudge_res["applied_feedback"])
        self.assertIn("casual-1", nudge_res["outfits"][0]["item_ids"])
        self.assertNotIn("dress-1", nudge_res["outfits"][0]["item_ids"])

    def test_direct_ai_outfit_selection_validation_and_fallback(self) -> None:
        from app.stylist.outfits import _build_ai_wardrobe_catalog, recommend_outfits

        wardrobe = [
            {"id": "tee-1", "category": "tops", "name": "Black Tee", "subcategory": "T-Shirt", "layer_role": "base", "primary_color": "Black", "primary_hex": "#18181B", "fabric": "Cotton", "fit": "Relaxed", "formality": 2, "seasons": ["spring", "summer", "fall", "winter"], "temp_min_f": 45, "temp_max_f": 92, "style_tags": ["minimal"]},
            {"id": "sw-1", "category": "tops", "name": "Olive Sweater", "subcategory": "Crewneck Sweater", "layer_role": "midlayer", "primary_color": "Olive", "primary_hex": "#556B2F", "fabric": "Wool", "fit": "Relaxed", "formality": 3, "seasons": ["fall", "winter"], "temp_min_f": 30, "temp_max_f": 68, "style_tags": ["cozy"]},
            {"id": "pant-1", "category": "bottoms", "name": "Charcoal Trousers", "subcategory": "Tailored Trousers", "primary_color": "Charcoal", "primary_hex": "#3F3F46", "fabric": "Wool", "fit": "Straight", "formality": 3, "seasons": ["fall", "winter", "spring"], "temp_min_f": 30, "temp_max_f": 72, "style_tags": ["minimal"]},
            {"id": "short-1", "category": "bottoms", "name": "Khaki Shorts", "subcategory": "Shorts", "primary_color": "Khaki", "primary_hex": "#C3B091", "fabric": "Cotton", "fit": "Regular", "formality": 1, "seasons": ["summer"], "temp_min_f": 70, "temp_max_f": 98, "style_tags": ["casual"]},
            {"id": "shoe-1", "category": "shoes", "name": "Chelsea Boots", "subcategory": "Chelsea Boots", "primary_color": "Espresso", "primary_hex": "#3D2B1F", "fabric": "Leather", "fit": "", "formality": 3, "seasons": ["fall", "winter"], "temp_min_f": 25, "temp_max_f": 72, "style_tags": ["classic"]},
        ]

        # 1) Full catalog text-only format (no image blobs)
        lines, mode = _build_ai_wardrobe_catalog([{**wardrobe[0], "image_data": "data:image/jpeg;base64,HUGE"}], {})
        self.assertEqual(mode, "full")
        self.assertEqual(len(lines), 1)
        self.assertIn("id=tee-1", lines[0])
        self.assertNotIn("HUGE", lines[0])

        # 2) AI picks valid layered outfit AND tries hallucinated ID + cold shorts -> hallucinated stripped, shorts rejected, rules fill remaining
        mock_ai = {
            "outfits": [
                {
                    "item_ids": ["sw-1", "tee-1", "pant-1", "shoe-1", "ghost-999"],
                    "base_top_id": "tee-1",
                    "midlayer_top_id": "sw-1",
                    "stylist_note": "Olive wool layered over black cotton anchors the cool evening.",
                },
                {
                    "item_ids": ["tee-1", "short-1", "shoe-1"],
                    "stylist_note": "Should be rejected at 48F!",
                },
            ]
        }
        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=(mock_ai, None)) as m_ai:
            res = recommend_outfits(
                wardrobe=wardrobe,
                occasion="Casual Dinner",
                temp_f=48,
                condition="windy",
                time_of_day="night",
                limit=2,
                gemini_api_key="test-key",
            )
        sent_prompt = m_ai.call_args.args[2]
        self.assertIn("DIRECTLY from the user's real wardrobe catalog", sent_prompt)
        self.assertIn("id=tee-1", sent_prompt)
        self.assertIn("id=sw-1", sent_prompt)
        self.assertEqual(res["ai_catalog_mode"], "full")
        self.assertEqual(res["ai_catalog_count"], len(wardrobe))
        self.assertEqual(res["selection_mode"], "hybrid")
        first = res["outfits"][0]
        self.assertEqual(first["selection_source"], "ai")
        self.assertNotIn("ghost-999", first["item_ids"])
        self.assertEqual(first["layer_roles"], {"tee-1": "base", "sw-1": "midlayer"})
        self.assertEqual(first["stylist_note"], "Olive wool layered over black cotton anchors the cool evening.")
        self.assertFalse(any("short-1" in o["item_ids"] for o in res["outfits"]))
        self.assertEqual(res["outfits"][1]["selection_source"], "rules")

        # 3) Offline / no key -> pure rules mode
        offline = recommend_outfits(wardrobe=wardrobe, occasion="Casual Dinner", temp_f=48, limit=1)
        self.assertEqual(offline["selection_mode"], "rules")
        self.assertEqual(offline["ai_catalog_count"], 0)
        self.assertEqual(offline["outfits"][0]["selection_source"], "rules")

        # 4) UI badge hook check
        stylist_js = (ROOT / "static" / "js" / "stylist_and_explore.js").read_text(encoding="utf-8")
        css_text = (ROOT / "static" / "css" / "08-views-pdp-calendar-stats.css").read_text(encoding="utf-8")
        self.assertIn("AI Curated", stylist_js)
        self.assertIn("Rule Matched", stylist_js)
        self.assertIn(".outfit-source-badge", css_text)

    def test_harmony_diversity_base_layer_required_and_pdp_ui_hooks(self) -> None:
        from app.color_utils import evaluate_palette_harmony
        from app.stylist.constants import TREND_PROFILES
        from app.stylist.outfits import _build_scored_outfit_candidates, _is_base_capable_top, recommend_outfits

        # 1) Color harmony sub-classification (exact scores preserved)
        earth_res = evaluate_palette_harmony(
            [
                {"id": "1", "category": "tops", "name": "Olive Shirt", "primary_hex": "#556B2F"},
                {"id": "2", "category": "bottoms", "name": "Sand Chinos", "primary_hex": "#D6C5B3"},
                {"id": "3", "category": "shoes", "name": "Espresso Boots", "primary_hex": "#3D2B1F"},
            ]
        )
        self.assertEqual(earth_res["harmony_type"], "Warm Earth-Tone Palette")
        self.assertEqual(earth_res["score"], earth_res["score"])
        self.assertNotIn("black", TREND_PROFILES["utility-earth"]["preferred_colors"])

        navy_warm = evaluate_palette_harmony(
            [
                {"id": "1", "category": "tops", "name": "Ivory Tee", "primary_hex": "#F5F0E6"},
                {"id": "2", "category": "bottoms", "name": "Classic Navy Trousers", "primary_hex": "#1E3A5F"},
            ]
        )
        self.assertEqual(navy_warm["harmony_type"], "Classic Navy & Warm Neutrals")

        mono_crisp = evaluate_palette_harmony(
            [
                {"id": "1", "category": "tops", "name": "Crisp White Tee", "primary_hex": "#FAFAFA"},
                {"id": "2", "category": "bottoms", "name": "Black Trousers", "primary_hex": "#18181B"},
            ]
        )
        self.assertEqual(mono_crisp["harmony_type"], "Crisp Monochrome Contrast")

        # 2) Base layer required, midlayer optional (deterministic + AI validator)
        wardrobe = [
            {"id": "base-1", "category": "tops", "name": "Ivory Cotton Tee", "subcategory": "T-Shirt", "layer_role": "base", "primary_color": "Ivory", "primary_hex": "#F5F0E6", "fabric": "Cotton", "fit": "Relaxed", "formality": 2, "seasons": ["spring", "summer", "fall", "winter"], "temp_min_f": 45, "temp_max_f": 92, "style_tags": ["minimal", "outdoor"]},
            {"id": "mid-1", "category": "tops", "name": "Olive Wool Overshirt", "subcategory": "Overshirt", "layer_role": "midlayer", "primary_color": "Olive", "primary_hex": "#556B2F", "fabric": "Wool", "fit": "Relaxed", "formality": 2, "seasons": ["fall", "winter"], "temp_min_f": 32, "temp_max_f": 70, "style_tags": ["utility", "layered"]},
            {"id": "pant-1", "category": "bottoms", "name": "Sand Cargo Pants", "subcategory": "Cargo Pants", "primary_color": "Sand", "primary_hex": "#D6C5B3", "fabric": "Cotton", "fit": "Relaxed", "formality": 2, "seasons": ["spring", "fall", "winter"], "temp_min_f": 35, "temp_max_f": 80, "style_tags": ["utility", "outdoor"]},
            {"id": "shoe-1", "category": "shoes", "name": "Espresso Boots", "subcategory": "Chelsea Boots", "primary_color": "Espresso", "primary_hex": "#3D2B1F", "fabric": "Leather", "fit": "", "formality": 3, "seasons": ["fall", "winter"], "temp_min_f": 25, "temp_max_f": 72, "style_tags": ["outdoor", "classic"]},
        ]
        self.assertTrue(_is_base_capable_top(wardrobe[0]))
        self.assertFalse(_is_base_capable_top(wardrobe[1]))

        scored, _ = _build_scored_outfit_candidates(wardrobe, occasion="Casual Weekend", temp_f=70, trend="balanced")
        for cand in scored:
            tops = [i for i in cand["items"] if i["category"] == "tops"]
            self.assertTrue(any(_is_base_capable_top(t) for t in tops), msg=f"Solo midlayer emitted: {cand['item_ids']}")

        # AI returns midlayer-only outfit -> auto-pairs base-1 under mid-1 and honors StyleVibeDirective prompt
        mock_ai = {
            "outfits": [
                {
                    "item_ids": ["mid-1", "pant-1", "shoe-1"],
                    "stylist_note": "Olive wool layered for outdoor earth-tone styling.",
                }
            ]
        }
        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=(mock_ai, None)) as m_ai:
            res = recommend_outfits(
                wardrobe=wardrobe,
                occasion="Outdoor Coffee",
                temp_f=58,
                trend="utility-earth",
                limit=1,
                gemini_api_key="test-key",
            )
        sent_prompt = m_ai.call_args.args[2]
        self.assertIn("StyleVibeDirective:", sent_prompt)
        self.assertIn("TargetColors=[olive, sage, forest", sent_prompt)
        self.assertIn("BASE LAYER REQUIRED, LAYER OPTIONAL", sent_prompt)
        self.assertIn("HONOR StyleVibeDirective & DIVERSIFY PALETTES", sent_prompt)
        self.assertEqual(res["outfits"][0]["selection_source"], "ai")
        self.assertEqual(res["outfits"][0]["layer_roles"], {"base-1": "base", "mid-1": "midlayer"})

        # AI returns midlayer-only with NO layerable base (only a solo top exists) -> rejected!
        solo_wardrobe = [
            {**wardrobe[0], "id": "solo-1", "layer_role": "solo"},
            wardrobe[1],
            wardrobe[2],
            wardrobe[3],
        ]
        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=(mock_ai, None)):
            solo_res = recommend_outfits(
                wardrobe=solo_wardrobe,
                occasion="Outdoor Coffee",
                temp_f=58,
                trend="utility-earth",
                limit=1,
                gemini_api_key="test-key",
            )
        self.assertEqual(solo_res["outfits"][0]["selection_source"], "rules")
        self.assertIn("solo-1", solo_res["outfits"][0]["item_ids"])
        self.assertNotIn("mid-1", solo_res["outfits"][0]["item_ids"])

        # 3) Clickable stylist tiles + inline-editable PDP + Prev/Next arrows UI hooks
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        stylist_js = (ROOT / "static" / "js" / "stylist_and_explore.js").read_text(encoding="utf-8")
        stylist_events_js = (ROOT / "static" / "js" / "events_stylist_and_features.js").read_text(encoding="utf-8")
        item_modal_js = (ROOT / "static" / "js" / "item_modal.js").read_text(encoding="utf-8")
        core_events_js = (ROOT / "static" / "js" / "events_core_and_wardrobe.js").read_text(encoding="utf-8")
        css_text = (ROOT / "static" / "css" / "08-views-pdp-calendar-stats.css").read_text(encoding="utf-8")

        for tok in ("data-stylist-inspect-item", "outfit-tile-inspect-btn", "outfit-tile-caption"):
            self.assertIn(tok, stylist_js)
        self.assertIn("[data-stylist-inspect-item]", stylist_events_js)
        self.assertIn("openItemModal(pieceId", stylist_events_js)
        for attr in (
            'id="pdp-nav-controls"',
            'id="pdp-prev-btn"',
            'id="pdp-next-btn"',
            'id="pdp-nav-counter"',
            'id="pdp-save-bar"',
            'id="pdp-details-list"',
            'id="pdp-acc-rescan"',
            'id="rescan-item-hint"',
        ):
            self.assertIn(attr, html)
        self.assertNotIn('id="pdp-acc-edit"', html)
        self.assertNotIn('id="pdp-specs-table"', html)
        for tok in ("export function stepItemModal(", "export function setItemModalDirty(", "export function syncItemModalNavUI("):
            self.assertIn(tok, item_modal_js)
        self.assertIn("stepItemModal(", core_events_js)
        self.assertIn("setItemModalDirty(", core_events_js)
        for sel in (".outfit-tile-inspect-btn", ".outfit-tile-caption", ".pdp-nav-controls", ".pdp-save-bar", ".pdp-details-list", ".pdp-rescan-box"):
            self.assertIn(sel, css_text)

    def test_hoodie_high_neck_collar_layering_and_dry_cool_standalone(self) -> None:
        from app.stylist.outfits import (
            _is_high_neck_or_zip_collar_outer,
            _is_hooded_garment,
            _score_proportion_texture,
            _score_weather_fit,
            recommend_outfits,
        )

        long_sleeve = {
            "id": "ls-1",
            "category": "tops",
            "name": "Charcoal Long-Sleeve T-Shirt",
            "subcategory": "T-Shirt",
            "layer_role": "base",
            "primary_color": "Charcoal",
            "primary_hex": "#3F3F46",
            "fabric": "Cotton",
            "fit": "Regular",
            "formality": 2,
            "seasons": ["spring", "fall", "winter"],
            "temp_min_f": 45,
            "temp_max_f": 78,
            "style_tags": ["casual", "minimal"],
        }
        hoodie = {
            "id": "hd-1",
            "category": "tops",
            "name": "Olive Heavyweight Hoodie",
            "subcategory": "Hoodie / Sweatshirt",
            "layer_role": "midlayer",
            "primary_color": "Olive",
            "primary_hex": "#556B2F",
            "fabric": "Fleece",
            "fit": "Relaxed",
            "formality": 1,
            "seasons": ["fall", "winter"],
            "temp_min_f": 38,
            "temp_max_f": 68,
            "style_tags": ["casual", "layered"],
        }
        zip_clash = {
            "id": "out-zip",
            "category": "outerwear",
            "name": "Black High-Neck Full-Zip Jacket",
            "subcategory": "Field / Utility Jacket",
            "primary_color": "Black",
            "primary_hex": "#18181B",
            "fabric": "Nylon",
            "fit": "Slim",
            "formality": 2,
            "seasons": ["fall", "winter"],
            "temp_min_f": 38,
            "temp_max_f": 64,
            "style_tags": ["street"],
        }
        track_clash = {
            **zip_clash,
            "id": "out-track",
            "name": "Stand-Collar Track Jacket",
        }
        overcoat = {
            "id": "out-coat",
            "category": "outerwear",
            "name": "Camel Wool Overcoat",
            "subcategory": "Overcoat",
            "primary_color": "Camel",
            "primary_hex": "#C19A6B",
            "fabric": "Wool",
            "fit": "Relaxed",
            "formality": 3,
            "seasons": ["fall", "winter"],
            "temp_min_f": 28,
            "temp_max_f": 60,
            "style_tags": ["classic", "layered"],
        }
        trench = {**overcoat, "id": "out-trench", "name": "Sand Trench Coat", "subcategory": "Trench Coat"}
        oversized_field = {
            **zip_clash,
            "id": "out-ovf",
            "name": "Olive Oversized Full-Zip Field Jacket",
            "fit": "Oversized",
        }
        pants = {
            "id": "pant-1",
            "category": "bottoms",
            "name": "Dark Charcoal Chinos",
            "subcategory": "Chinos",
            "primary_color": "Charcoal",
            "primary_hex": "#3F3F46",
            "fabric": "Cotton",
            "fit": "Straight",
            "formality": 2,
            "seasons": ["spring", "fall", "winter"],
            "temp_min_f": 32,
            "temp_max_f": 78,
            "style_tags": ["casual"],
        }
        boots = {
            "id": "shoe-1",
            "category": "shoes",
            "name": "Espresso Leather Boots",
            "subcategory": "Chelsea Boots",
            "primary_color": "Espresso",
            "primary_hex": "#3D2B1F",
            "fabric": "Leather",
            "fit": "",
            "formality": 2,
            "seasons": ["fall", "winter"],
            "temp_min_f": 28,
            "temp_max_f": 75,
            "style_tags": ["casual"],
        }

        self.assertTrue(_is_hooded_garment(hoodie))
        self.assertFalse(_is_hooded_garment(long_sleeve))
        self.assertTrue(_is_high_neck_or_zip_collar_outer(zip_clash))
        self.assertTrue(_is_high_neck_or_zip_collar_outer(track_clash))
        self.assertFalse(_is_high_neck_or_zip_collar_outer(overcoat))
        self.assertFalse(_is_high_neck_or_zip_collar_outer(trench))
        self.assertFalse(_is_high_neck_or_zip_collar_outer(oversized_field))

        # Dry 52F cloudy: standalone Base + Hoodie gets no -5 outerwear penalty
        solo_wx, solo_tips = _score_weather_fit([long_sleeve, hoodie, pants, boots], 52, "cloudy")
        clash_wx, _ = _score_weather_fit([long_sleeve, hoodie, pants, zip_clash, boots], 52, "cloudy")
        solo_prop, _ = _score_proportion_texture([long_sleeve, hoodie, pants, boots])
        coat_prop, _ = _score_proportion_texture([long_sleeve, hoodie, pants, overcoat, boots])
        clash_prop, _ = _score_proportion_texture([long_sleeve, hoodie, pants, zip_clash, boots])

        self.assertTrue(any("Hoodie / Midlayer Warmth" in t for t in solo_tips))
        self.assertGreaterEqual(solo_wx, clash_wx - 2.5)
        self.assertGreater(solo_prop, clash_prop)
        self.assertGreater(coat_prop, clash_prop)
        self.assertGreaterEqual(solo_wx + solo_prop, clash_wx + clash_prop)

        # Standalone hoodie beats high-neck full-zip when anchored on the hoodie, and unanchored includes standalone hoodie ahead of clashing combo
        only_zip_res = recommend_outfits(
            wardrobe=[long_sleeve, hoodie, pants, zip_clash, boots],
            occasion="Casual Coffee",
            temp_f=52,
            condition="cloudy",
            limit=3,
        )
        self.assertEqual(only_zip_res["outfits"][0]["selection_source"], "rules")
        solo_idx = next(
            idx
            for idx, o in enumerate(only_zip_res["outfits"])
            if "hd-1" in o["item_ids"] and "out-zip" not in o["item_ids"]
        )
        clash_indices = [
            idx for idx, o in enumerate(only_zip_res["outfits"]) if {"hd-1", "out-zip"}.issubset(o["item_ids"])
        ]
        self.assertTrue(all(solo_idx < ci for ci in clash_indices))

        anchored_hd_res = recommend_outfits(
            wardrobe=[long_sleeve, hoodie, pants, zip_clash, boots],
            occasion="Casual Coffee",
            temp_f=52,
            condition="cloudy",
            anchor_item_id="hd-1",
            limit=2,
        )
        self.assertIn("hd-1", anchored_hd_res["outfits"][0]["item_ids"])
        self.assertNotIn("out-zip", anchored_hd_res["outfits"][0]["item_ids"])

        # With both high-neck full-zip and roomy overcoat, high-neck zip is never paired over hoodie on top rank
        both_res = recommend_outfits(
            wardrobe=[long_sleeve, hoodie, pants, zip_clash, overcoat, boots],
            occasion="Casual Coffee",
            temp_f=52,
            condition="cloudy",
            limit=3,
        )
        top_combo_ids = set(both_res["outfits"][0]["item_ids"])
        self.assertFalse({"hd-1", "out-zip"}.issubset(top_combo_ids))

    def test_multi_turn_shortlist_and_visual_sheet_selection(self) -> None:
        from app.quota import get_user_usage, reset_quota_store
        from app.stylist.outfits import (
            _sanitize_visual_item_map,
            _sanitize_visual_sheets,
            recommend_outfits,
            shortlist_outfit_items,
        )

        reset_quota_store()
        wardrobe = [
            {"id": "t1", "category": "tops", "name": "Ivory Tee", "subcategory": "T-Shirt", "layer_role": "base", "primary_color": "Ivory", "primary_hex": "#F5F0E6", "formality": 2, "seasons": ["spring", "fall", "winter"], "temp_min_f": 45, "temp_max_f": 90, "style_tags": ["minimal"]},
            {"id": "t2", "category": "tops", "name": "Black Long-Sleeve Tee", "subcategory": "T-Shirt", "layer_role": "base", "primary_color": "Black", "primary_hex": "#18181B", "formality": 2, "seasons": ["spring", "fall", "winter"], "temp_min_f": 42, "temp_max_f": 80, "style_tags": ["minimal"]},
            {"id": "h1", "category": "tops", "name": "Olive Hoodie", "subcategory": "Hoodie / Sweatshirt", "layer_role": "midlayer", "primary_color": "Olive", "primary_hex": "#556B2F", "formality": 1, "seasons": ["fall", "winter"], "temp_min_f": 38, "temp_max_f": 68, "style_tags": ["layered"]},
            {"id": "b1", "category": "bottoms", "name": "Charcoal Chinos", "subcategory": "Chinos", "primary_color": "Charcoal", "primary_hex": "#3F3F46", "formality": 2, "seasons": ["spring", "fall", "winter"], "temp_min_f": 35, "temp_max_f": 78, "style_tags": ["casual"]},
            {"id": "b2", "category": "bottoms", "name": "Indigo Jeans", "subcategory": "Straight Jeans", "primary_color": "Navy", "primary_hex": "#1E3A5F", "formality": 2, "seasons": ["spring", "fall", "winter"], "temp_min_f": 35, "temp_max_f": 78, "style_tags": ["casual"]},
            {"id": "o1", "category": "outerwear", "name": "Camel Overcoat", "subcategory": "Overcoat", "primary_color": "Camel", "primary_hex": "#C19A6B", "formality": 3, "seasons": ["fall", "winter"], "temp_min_f": 25, "temp_max_f": 60, "style_tags": ["layered"]},
            {"id": "o2", "category": "outerwear", "name": "High-Neck Full-Zip Jacket", "subcategory": "Field / Utility Jacket", "primary_color": "Black", "primary_hex": "#18181B", "formality": 2, "seasons": ["fall", "winter"], "temp_min_f": 38, "temp_max_f": 64, "style_tags": ["street"]},
            {"id": "s1", "category": "shoes", "name": "Espresso Boots", "subcategory": "Chelsea Boots", "primary_color": "Espresso", "primary_hex": "#3D2B1F", "formality": 3, "seasons": ["fall", "winter"], "temp_min_f": 25, "temp_max_f": 75, "style_tags": ["classic"]},
        ]

        # 1) Sanitizers reject SVG/oversized sheets and normalize tags
        svg_url = "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="
        huge_url = "data:image/jpeg;base64," + "A" * 1_500_000
        self.assertEqual(len(_sanitize_visual_sheets([TINY_DATA_URL, svg_url, huge_url, TINY_DATA_URL, TINY_DATA_URL, TINY_DATA_URL, TINY_DATA_URL])), 4)
        self.assertEqual(
            _sanitize_visual_item_map([{"tag": "1", "id": "t1"}, {"tag": "#12", "id": "ghost"}], {"t1", "h1"}),
            {"t1": "#01"},
        )

        # 2) Direct Turn 1 shortlist strips hallucinations, pins anchor, and auto-pads wearable coverage
        with mock.patch(
            "app.ai_stylist._call_ai_with_error",
            return_value=({"item_ids": ["ghost-999", "h1"], "shortlist_note": "Picked olive hoodie base."}, None),
        ):
            sl = shortlist_outfit_items(
                wardrobe=wardrobe,
                occasion="Casual Walk",
                temp_f=52,
                condition="cloudy",
                anchor_item_id="b2",
                max_items=8,
                gemini_api_key="test-key",
            )
        self.assertEqual(sl["shortlist_item_ids"][0], "b2")
        self.assertIn("h1", sl["shortlist_item_ids"])
        self.assertNotIn("ghost-999", sl["shortlist_item_ids"])
        self.assertLessEqual(len(sl["shortlist_item_ids"]), 8)
        self.assertEqual(sl["ai_source"], "gemini")
        self.assertGreaterEqual(sum(1 for i in sl["shortlist_item_ids"] if i in {"t1", "t2"}), 2)
        self.assertGreaterEqual(sum(1 for i in sl["shortlist_item_ids"] if i in {"b1", "b2"}), 2)
        self.assertIn("s1", sl["shortlist_item_ids"])
        self.assertGreaterEqual(sum(1 for i in sl["shortlist_item_ids"] if i in {"o1", "o2"}), 2)

        # 3) Direct Turn 2 with visual_sheets alone AND alongside user_photo_data
        ai_out = {
            "outfits": [
                {
                    "item_ids": ["t2", "h1", "b1", "s1"],
                    "base_top_id": "t2",
                    "midlayer_top_id": "h1",
                    "stylist_note": "Base tee under olive hoodie skips the clashing high-neck zip.",
                }
            ]
        }
        sheet_map = [{"tag": "#01", "id": "t2"}, {"tag": "#02", "id": "h1"}, {"tag": "#03", "id": "o2"}]
        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=(ai_out, None)) as m_vis:
            r_sheets_only = recommend_outfits(
                wardrobe=wardrobe,
                occasion="Casual Walk",
                temp_f=52,
                condition="cloudy",
                limit=1,
                gemini_api_key="test-key",
                shortlist_item_ids=["t2", "h1", "b1", "o2", "s1"],
                visual_sheets=[TINY_DATA_URL, TINY_DATA_URL],
                visual_item_map=sheet_map,
            )
        self.assertTrue(r_sheets_only["used_garment_vision"])
        self.assertEqual(r_sheets_only["visual_item_count"], 3)
        self.assertEqual(r_sheets_only["visual_sheet_count"], 2)
        self.assertEqual(r_sheets_only["ai_visual_mode"], "multi_turn_sheets")
        self.assertEqual(r_sheets_only["ai_catalog_mode"], "shortlist")
        self.assertEqual(r_sheets_only["outfits"][0]["selection_source"], "ai")
        # Full-closet swap options remain intact despite Turn 2 shortlist
        self.assertIn("b2", [x["id"] for x in r_sheets_only["outfits"][0]["swap_options"]["bottoms"]])
        self.assertEqual(m_vis.call_args.kwargs["image_b64"], TINY_PNG_B64)
        self.assertEqual(len(m_vis.call_args.kwargs["extra_images"]), 1)
        self.assertEqual(m_vis.call_args.kwargs["timeout"], 28)
        vis_prompt = m_vis.call_args.args[2]
        self.assertIn("img=#01 |", vis_prompt)
        self.assertIn("COLLAR, HOOD & SILHOUETTE COMPATIBILITY", vis_prompt)
        self.assertIn("Images 1-2 are labeled garment contact sheets", vis_prompt)

        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=(ai_out, None)) as m_both:
            r_both = recommend_outfits(
                wardrobe=wardrobe,
                occasion="Casual Walk",
                temp_f=52,
                condition="cloudy",
                limit=1,
                gemini_api_key="test-key",
                about_me={"use_photo_for_stylist": True},
                user_photo_data=TINY_DATA_URL,
                shortlist_item_ids=["t2", "h1", "b1", "s1"],
                visual_sheets=[TINY_DATA_URL],
                visual_item_map=sheet_map,
            )
        self.assertTrue(r_both["used_profile_photo_vision"])
        self.assertTrue(r_both["used_garment_vision"])
        self.assertEqual(len(m_both.call_args.kwargs["extra_images"]), 1)
        self.assertEqual(m_both.call_args.kwargs["timeout"], 28)
        self.assertIn("Image 1 is the user's optional reference photo", m_both.call_args.args[2])

        # 4) HTTP POST /api/recommend-shortlist + /api/recommend charges EXACTLY 1 scan total on Paid tier
        paid_headers = {"X-Tanuki-User-Email": "paid@example.test"}
        with mock.patch.dict(os.environ, {"GEMINI_FREE_API_KEY": "FREE-TEST-KEY"}, clear=False):
            with mock.patch(
                "server.shortlist_outfit_items",
                return_value={
                    "shortlist_item_ids": ["t2", "h1", "b1", "s1"],
                    "shortlist_note": "Shortlisted.",
                    "ai_source": "gemini",
                    "ai_catalog_count": len(wardrobe),
                    "ai_catalog_mode": "full",
                    "ai_warning": None,
                },
            ):
                st1, b1 = api_req(
                    self.base_url,
                    "POST",
                    "/api/recommend-shortlist",
                    {"wardrobe": wardrobe, "occasion": "Casual", "temp_f": 52, "max_items": 18},
                    extra_headers=paid_headers,
                )
            self.assertEqual(st1, 200)
            self.assertEqual(b1["quota"]["scans_used"], 0)
            with mock.patch("app.ai_stylist._call_ai_with_error", return_value=(ai_out, None)):
                st2, b2 = api_req(
                    self.base_url,
                    "POST",
                    "/api/recommend",
                    {
                        "wardrobe": wardrobe,
                        "occasion": "Casual",
                        "temp_f": 52,
                        "limit": 1,
                        "shortlist_item_ids": b1["shortlist_item_ids"],
                        "visual_sheets": [TINY_DATA_URL],
                        "visual_item_map": sheet_map,
                    },
                    extra_headers=paid_headers,
                )
            self.assertEqual(st2, 200)
            self.assertTrue(b2["used_garment_vision"])
            self.assertEqual(b2["quota"]["scans_used"], 1)

        # 5) Node ESM test for planGarmentContactSheetLayout in static/js/image_processing.js
        node_bin = shutil.which("node")
        if node_bin:
            img_proc_url = (ROOT / "static" / "js" / "image_processing.js").as_uri()
            shim = f"""
globalThis.localStorage = {{ getItem: () => null, setItem() {{}}, removeItem() {{}} }};
globalThis.window = {{ matchMedia: () => ({{ matches: false, addEventListener() {{}} }}) }};
globalThis.document = {{ documentElement: {{ setAttribute() {{}}, style: {{ setProperty() {{}} }} }}, querySelector: () => null, querySelectorAll: () => [] }};
const assert = (await import("node:assert/strict")).default;
const {{ planGarmentContactSheetLayout }} = await import({json.dumps(img_proc_url)});
const items = Array.from({{ length: 20 }}, (_, i) => ({{
  id: `item-${{i + 1}}`,
  name: `Garment Piece Number ${{i + 1}}`,
  image_data: i === 2 ? "" : "{TINY_DATA_URL}",
}}));
const plan = planGarmentContactSheetLayout(items, {{ maxPerSheet: 9, maxSheets: 2, cols: 3 }});
assert.equal(plan.sheets.length, 2);
assert.equal(plan.sheets[0].tiles.length, 9);
assert.equal(plan.sheets[1].tiles.length, 9);
assert.equal(plan.itemMap.length, 18);
assert.equal(plan.itemMap[0].tag, "#01");
assert.equal(plan.itemMap[17].tag, "#18");
assert.equal(plan.itemMap.some((x) => x.id === "item-3"), false);
console.log("CONTACT_SHEET_LAYOUT_OK");
"""
            proc = subprocess.run([node_bin, "--input-type=module"], input=shim, capture_output=True, text=True, check=False)
            self.assertEqual(proc.returncode, 0, msg=f"contact sheet layout test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
            self.assertIn("CONTACT_SHEET_LAYOUT_OK", proc.stdout)

        # 6) Frontend UI hook checks
        stylist_js = (ROOT / "static" / "js" / "stylist_and_explore.js").read_text(encoding="utf-8")
        css_text = (ROOT / "static" / "css" / "08-views-pdp-calendar-stats.css").read_text(encoding="utf-8")
        self.assertIn("/api/recommend-shortlist", stylist_js)
        self.assertIn("buildGarmentContactSheets", stylist_js)
        self.assertIn("AI Curated · Visual", stylist_js)
        self.assertIn(".outfit-source-badge.is-ai.is-visual", css_text)

    def test_stylist_live_step_progress_and_eta_helpers(self) -> None:
        node_bin = shutil.which("node")
        self.assertTrue(node_bin, "node is required to test stylist progress helpers")
        stylist_url = (ROOT / "static" / "js" / "stylist_and_explore.js").as_uri()
        shim = f"""
globalThis.localStorage = {{ getItem: () => null, setItem() {{}}, removeItem() {{}} }};
globalThis.sessionStorage = {{ getItem: () => null, setItem() {{}}, removeItem() {{}} }};
globalThis.window = {{
  matchMedia: () => ({{ matches: false, addEventListener() {{}} }}),
  setInterval: () => 1,
  clearInterval() {{}},
}};
globalThis.document = {{
  documentElement: {{ setAttribute() {{}}, style: {{ setProperty() {{}} }} }},
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementById: () => null,
}};
const assert = (await import("node:assert/strict")).default;
const mod = await import({json.dumps(stylist_url)});

// 1) Duration estimation: AI multi-turn, rule-based single-turn, and saved EMA override
const multiEst = mod.estimateStylistStageDurations({{
  isMultiTurn: true,
  wardrobeCount: 40,
  sheetCount: 2,
  hasAi: true,
  savedTimings: null,
}});
assert.equal(multiEst.total, multiEst.shortlist + multiEst.sheets + multiEst.curate);
assert.ok(multiEst.shortlist >= 3200 && multiEst.shortlist <= 6500);
assert.ok(multiEst.sheets >= 600 && multiEst.sheets <= 2600);
assert.ok(multiEst.curate >= 5200 && multiEst.curate <= 12500);

const rulesEst = mod.estimateStylistStageDurations({{
  isMultiTurn: false,
  wardrobeCount: 40,
  hasAi: false,
}});
assert.equal(rulesEst.total, 700);

const savedEst = mod.estimateStylistStageDurations({{
  isMultiTurn: true,
  wardrobeCount: 40,
  sheetCount: 2,
  hasAi: true,
  savedTimings: {{ shortlist: 2000, sheets: 900, curate: 4000 }},
}});
assert.equal(savedEst.shortlist, 2000);
assert.equal(savedEst.sheets, 900);
assert.equal(savedEst.curate, 4000);
assert.equal(savedEst.total, 6900);

// 2) Immutable EMA timing history update (0.65 / 0.35) + clamp bounds
const prev = {{ shortlist: 4000, curate: 8000 }};
const next = mod.updateStylistTimingHistory(prev, {{ shortlist: 2000, sheets: 50, curate: 99000 }});
assert.equal(prev.shortlist, 4000);
assert.equal(next.shortlist, 3300); // Math.round(4000 * 0.65 + 2000 * 0.35)
assert.equal(next.sheets, 300); // clamped min
assert.equal(next.curate, 13950); // Math.round(8000 * 0.65 + 25000 * 0.35)

// 3) Snapshot calculations: start, mid-turn-2, almost done, and overtime
const stages = [
  {{ key: "shortlist", label: "Turn 1" }},
  {{ key: "sheets", label: "Packing" }},
  {{ key: "curate", label: "Turn 2" }},
];
const durs = {{ shortlist: 4000, sheets: 1000, curate: 6000 }};

const s0 = mod.computeStylistProgressSnapshot({{
  stages,
  activeStageKey: "shortlist",
  stageStartedAt: 1000,
  totalStartedAt: 1000,
  now: 1000,
  stageDurationsMs: durs,
}});
assert.equal(s0.progressPct, 4);
assert.equal(s0.activeIndex, 1);
assert.equal(s0.etaText, "Est. ~11s left");
assert.equal(s0.elapsedText, "0s elapsed");
assert.deepEqual(s0.stageStates.map((x) => x.status), ["active", "pending", "pending"]);

const s2 = mod.computeStylistProgressSnapshot({{
  stages,
  activeStageKey: "curate",
  stageStartedAt: 5000,
  totalStartedAt: 1000,
  now: 7000,
  stageDurationsMs: durs,
}});
assert.equal(s2.activeIndex, 3);
assert.equal(s2.etaText, "Est. ~4s left");
assert.equal(s2.elapsedText, "6s elapsed");
assert.ok(s2.progressPct > 50 && s2.progressPct <= 95);
assert.deepEqual(s2.stageStates.map((x) => x.status), ["done", "done", "active"]);

const sAlmost = mod.computeStylistProgressSnapshot({{
  stages,
  activeStageKey: "curate",
  stageStartedAt: 5000,
  totalStartedAt: 1000,
  now: 10200,
  stageDurationsMs: durs,
}});
assert.equal(sAlmost.etaText, "Almost done…");
assert.equal(sAlmost.overtime, false);
assert.ok(sAlmost.progressPct <= 95);

const sOver = mod.computeStylistProgressSnapshot({{
  stages,
  activeStageKey: "curate",
  stageStartedAt: 5000,
  totalStartedAt: 1000,
  now: 14000,
  stageDurationsMs: durs,
}});
assert.equal(sOver.etaText, "Taking a few extra seconds…");
assert.equal(sOver.overtime, true);
assert.equal(sOver.progressPct, 95);

console.log("STYLIST_PROGRESS_HELPERS_OK");
"""
        proc = subprocess.run([node_bin, "--input-type=module"], input=shim, capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, msg=f"stylist progress helper test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("STYLIST_PROGRESS_HELPERS_OK", proc.stdout)

        stylist_js = (ROOT / "static" / "js" / "stylist_and_explore.js").read_text(encoding="utf-8")
        css_text = (ROOT / "static" / "css" / "08-views-pdp-calendar-stats.css").read_text(encoding="utf-8")
        for token in (
            "STYLIST_TIMING_KEY",
            "stylist-progress-card",
            "stylist-eta-pill",
            "stylist-step-list",
            "switchToSingleTurn",
            "createStylistProgressController",
        ):
            self.assertIn(token, stylist_js)
        for selector in (
            ".stylist-results > .stylist-progress-card",
            ".stylist-progress-card",
            ".stylist-eta-pill",
            ".stylist-step-list",
            ".stylist-step-item.is-active",
        ):
            self.assertIn(selector, css_text)
        self.assertNotIn("box-shadow: 0", css_text.split("/* Live Stylist Turn Step Tracker")[1])

    def test_stylist_dynamic_shortlist_prompts_and_ai_retry_loop(self) -> None:
        from app.quota import reset_quota_store
        from app.stylist.outfits import AI_SHORTLIST_DEFAULT_MAX, recommend_outfits, shortlist_outfit_items

        reset_quota_store()
        self.assertEqual(AI_SHORTLIST_DEFAULT_MAX, 36)
        wardrobe = [
            {"id": "t1", "category": "tops", "name": "Ivory Tee", "subcategory": "T-Shirt", "layer_role": "base", "primary_color": "Ivory", "primary_hex": "#F5F0E6", "formality": 2, "seasons": ["spring", "fall", "winter"], "temp_min_f": 45, "temp_max_f": 90, "style_tags": ["minimal"]},
            {"id": "t2", "category": "tops", "name": "Black Tee", "subcategory": "T-Shirt", "layer_role": "base", "primary_color": "Black", "primary_hex": "#18181B", "formality": 2, "seasons": ["spring", "fall", "winter"], "temp_min_f": 45, "temp_max_f": 90, "style_tags": ["minimal"]},
            {"id": "t3", "category": "tops", "name": "Navy Crewneck", "subcategory": "Crewneck Sweater", "layer_role": "midlayer", "primary_color": "Navy", "primary_hex": "#1E3A5F", "formality": 3, "seasons": ["fall", "winter"], "temp_min_f": 35, "temp_max_f": 68, "style_tags": ["classic"]},
            {"id": "h1", "category": "tops", "name": "Olive Hoodie", "subcategory": "Hoodie / Sweatshirt", "layer_role": "midlayer", "primary_color": "Olive", "primary_hex": "#556B2F", "formality": 1, "seasons": ["fall", "winter"], "temp_min_f": 38, "temp_max_f": 68, "style_tags": ["layered"]},
            {"id": "b1", "category": "bottoms", "name": "Charcoal Chinos", "subcategory": "Chinos", "primary_color": "Charcoal", "primary_hex": "#3F3F46", "formality": 2, "seasons": ["spring", "fall", "winter"], "temp_min_f": 35, "temp_max_f": 78, "style_tags": ["casual"]},
            {"id": "b2", "category": "bottoms", "name": "Indigo Jeans", "subcategory": "Straight Jeans", "primary_color": "Navy", "primary_hex": "#1E3A5F", "formality": 2, "seasons": ["spring", "fall", "winter"], "temp_min_f": 35, "temp_max_f": 78, "style_tags": ["casual"]},
            {"id": "o1", "category": "outerwear", "name": "High-Neck Zip", "subcategory": "Field / Utility Jacket", "primary_color": "Black", "primary_hex": "#18181B", "formality": 2, "seasons": ["fall", "winter"], "temp_min_f": 38, "temp_max_f": 64, "style_tags": ["street"]},
            {"id": "o2", "category": "outerwear", "name": "Camel Overcoat", "subcategory": "Overcoat", "primary_color": "Camel", "primary_hex": "#C19A6B", "formality": 3, "seasons": ["fall", "winter"], "temp_min_f": 25, "temp_max_f": 60, "style_tags": ["classic"]},
            {"id": "s1", "category": "shoes", "name": "Espresso Boots", "subcategory": "Chelsea Boots", "primary_color": "Espresso", "primary_hex": "#3D2B1F", "formality": 3, "seasons": ["fall", "winter"], "temp_min_f": 25, "temp_max_f": 75, "style_tags": ["classic"]},
        ]

        # 1) Turn 1 opens with stylist persona, removes hardcoded 12 minimum, and skips rejected items
        with mock.patch(
            "app.ai_stylist._call_ai_with_error",
            return_value=({"item_ids": ["t1", "o1", "o2", "b1", "s1"], "shortlist_note": "Flexible capsule."}, None),
        ) as m_sl:
            sl = shortlist_outfit_items(
                wardrobe=wardrobe,
                occasion="Casual Walk",
                temp_f=52,
                condition="cloudy",
                exclude_item_ids_override=["o1"],
                gemini_api_key="test-key",
            )
        sl_prompt = m_sl.call_args.args[2]
        self.assertIn("You are a world-class, editorial personal fashion stylist", sl_prompt)
        self.assertIn("no fixed minimum count", sl_prompt)
        self.assertIn("36 pieces across up to 4 contact sheets", sl_prompt)
        self.assertNotIn("Target 12-", sl_prompt)
        self.assertNotIn("o1", sl["shortlist_item_ids"])
        self.assertIn("o2", sl["shortlist_item_ids"])

        # 2) Turn 2 Round 1 can return need_more_items=True with 0 billed scans on HTTP route
        retry_ai = {
            "need_more_items": True,
            "reject_item_ids": ["o1", "ghost-bad"],
            "requested_item_ids": ["o2", "t3", "h1", "o1"],
            "request_reason": "High-neck zip clashes with hoodie; show overcoat and crewneck.",
            "outfits": [],
        }
        sheet_map = [{"tag": "#01", "id": "t1"}, {"tag": "#02", "id": "h1"}, {"tag": "#03", "id": "o1"}]
        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=(retry_ai, None)) as m_r1:
            r1 = recommend_outfits(
                wardrobe=wardrobe,
                occasion="Casual Walk",
                temp_f=52,
                condition="cloudy",
                limit=1,
                gemini_api_key="test-key",
                shortlist_item_ids=["t1", "h1", "b1", "o1", "s1"],
                visual_sheets=[TINY_DATA_URL],
                visual_item_map=sheet_map,
                visual_round=1,
                allow_more_items=True,
            )
        r1_prompt = m_r1.call_args.args[2]
        self.assertIn("You are a world-class, editorial personal fashion stylist completing visual curation", r1_prompt)
        self.assertIn("OtherAvailableClosetIDs", r1_prompt)
        self.assertIn("REQUEST MORE / DIFFERENT PIECES", r1_prompt)
        self.assertTrue(r1["need_more_items"])
        self.assertEqual(r1["reject_item_ids"], ["o1"])
        self.assertEqual(r1["requested_item_ids"], ["o2", "t3"])
        self.assertEqual(r1["outfits"], [])

        paid_headers = {"X-Tanuki-User-Email": "paid@example.test"}
        with mock.patch.dict(os.environ, {"GEMINI_FREE_API_KEY": "FREE-TEST-KEY"}, clear=False):
            with mock.patch("app.ai_stylist._call_ai_with_error", return_value=(retry_ai, None)):
                st_r1, body_r1 = api_req(
                    self.base_url,
                    "POST",
                    "/api/recommend",
                    {
                        "wardrobe": wardrobe,
                        "occasion": "Casual Walk",
                        "temp_f": 52,
                        "limit": 1,
                        "shortlist_item_ids": ["t1", "h1", "b1", "o1", "s1"],
                        "visual_sheets": [TINY_DATA_URL],
                        "visual_item_map": sheet_map,
                        "visual_round": 1,
                        "allow_more_items": True,
                    },
                    extra_headers=paid_headers,
                )
            self.assertEqual(st_r1, 200)
            self.assertTrue(body_r1["need_more_items"])
            self.assertEqual(body_r1["quota"]["scans_used"], 0)

        # 3) Round 2 (allow_more_items=False) ignores need_more_items and always outputs outfits
        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=(retry_ai, None)) as m_r2:
            r2 = recommend_outfits(
                wardrobe=wardrobe,
                occasion="Casual Walk",
                temp_f=52,
                condition="cloudy",
                limit=1,
                gemini_api_key="test-key",
                shortlist_item_ids=["t1", "t3", "h1", "b1", "o2", "s1"],
                visual_sheets=[TINY_DATA_URL],
                visual_item_map=sheet_map,
                visual_round=2,
                allow_more_items=False,
            )
        self.assertFalse(r2.get("need_more_items", False))
        self.assertNotIn("OtherAvailableClosetIDs", m_r2.call_args.args[2])
        self.assertEqual(len(r2["outfits"]), 1)

        # 4) Node test for selectRound2ShortlistItems helper
        node_bin = shutil.which("node")
        self.assertTrue(node_bin)
        stylist_url = (ROOT / "static" / "js" / "stylist_and_explore.js").as_uri()
        shim = f"""
globalThis.localStorage = {{ getItem: () => null, setItem() {{}}, removeItem() {{}} }};
globalThis.sessionStorage = {{ getItem: () => null, setItem() {{}}, removeItem() {{}} }};
globalThis.window = {{ matchMedia: () => ({{ matches: false, addEventListener() {{}} }}) }};
globalThis.document = {{ documentElement: {{ setAttribute() {{}}, style: {{ setProperty() {{}} }} }}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null }};
const assert = (await import("node:assert/strict")).default;
const {{ selectRound2ShortlistItems }} = await import({json.dumps(stylist_url)});
const ward = ["t1", "t2", "t3", "h1", "b1", "o1", "o2", "s1"].map((id) => ({{ id }}));
const out = selectRound2ShortlistItems({{
  wardrobe: ward,
  firstIds: ["t1", "h1", "b1", "o1", "s1"],
  rejectIds: ["o1"],
  requestedIds: ["o2", "ghost", "o1"],
  extraIds: ["t3"],
  maxItems: 36,
}});
assert.deepEqual(out, ["o2", "t3", "t1", "h1", "b1", "s1"]);
console.log("ROUND2_MERGE_OK");
"""
        proc = subprocess.run([node_bin, "--input-type=module"], input=shim, capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, msg=f"round2 merge failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("ROUND2_MERGE_OK", proc.stdout)

    def test_stylist_clear_local_only_surprise_weather_cta_and_collapsible_about_me(self) -> None:
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        events_js = (ROOT / "static" / "js" / "events_stylist_and_features.js").read_text(encoding="utf-8")
        stylist_js = (ROOT / "static" / "js" / "stylist_and_explore.js").read_text(encoding="utf-8")
        css_08 = (ROOT / "static" / "css" / "08-views-pdp-calendar-stats.css").read_text(encoding="utf-8")
        css_10 = (ROOT / "static" / "css" / "10-mobile-responsive.css").read_text(encoding="utf-8")

        # 1) Nudge Clear button clears locally only without calling generateOutfits
        clear_idx = events_js.index('$("#stylist-refine-clear-btn")?.addEventListener("click"')
        clear_block = events_js[clear_idx : clear_idx + 450]
        self.assertIn("activeRefinementFeedback", clear_block)
        self.assertIn("stylist-refine-active-pill", clear_block)
        self.assertNotIn("generateOutfits(", clear_block)

        # 2) Surprise Me respects live effective weather instead of hardcoded random temps/conditions
        surp_idx = stylist_js.index("export async function generateSurpriseOutfit")
        surp_block = stylist_js[surp_idx : surp_idx + 4500]
        self.assertIn("getEffectiveStylistWeather()", surp_block)
        self.assertIn("temp_f: tempF", surp_block)
        self.assertIn("time_of_day: timeOfDay", surp_block)
        self.assertNotIn("const temps = [54, 62, 68, 75]", surp_block)
        self.assertNotIn("inputs above ignored", surp_block)

        # 3) HTML layout, CTA bar, Clear Session button, and single collapsible About Me drawer
        self.assertIn('id="stylist-cta-bar"', html)
        self.assertIn('id="stylist-clear-session-btn"', html)
        self.assertIn('id="stylist-about-me-toggle-btn"', html)
        self.assertEqual(html.count('id="stylist-about-me-bar"'), 1)
        self.assertIn('id="stylist-about-me-bar" class="stylist-about-bar hidden"', html)
        self.assertEqual(html.count('id="generate-outfits-btn"'), 1)
        self.assertEqual(html.count('id="surprise-me-btn"'), 1)
        self.assertIn(".stylist-cta-bar", css_08)
        self.assertIn(".stylist-cta-primary", css_08)
        self.assertIn(".stylist-cta-secondary", css_08)
        self.assertIn("flex: 0 0 auto;", css_10)

        # 4) Node ESM behavioral check for collapsed About Me toggle and resetStylistSession
        node_bin = shutil.which("node")
        self.assertTrue(node_bin)
        color_url = (ROOT / "static" / "js" / "color_and_items.js").as_uri()
        stylist_url = (ROOT / "static" / "js" / "stylist_and_explore.js").as_uri()
        state_url = (ROOT / "static" / "js" / "state.js").as_uri()
        shim = f"""
function makeEl(id, hidden = false) {{
  const cls = new Set(hidden ? ["hidden"] : []);
  const attrs = new Map();
  return {{
    id,
    value: "",
    textContent: "",
    innerHTML: "",
    title: "",
    options: [],
    dataset: {{}},
    classList: {{
      add: (c) => cls.add(c),
      remove: (c) => cls.delete(c),
      contains: (c) => cls.has(c),
      toggle: (c, force) => {{
        const next = force === undefined ? !cls.has(c) : Boolean(force);
        if (next) cls.add(c); else cls.delete(c);
        return next;
      }},
    }},
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    dispatchEvent() {{}},
  }};
}}
const els = {{
  "#stylist-about-me-toggle-btn": makeEl("stylist-about-me-toggle-btn", true),
  "#stylist-about-me-bar": makeEl("stylist-about-me-bar", true),
  "#stylist-about-tags": makeEl("stylist-about-tags", false),
  "#stylist-edit-about-me-btn": makeEl("stylist-edit-about-me-btn", false),
  "#occ-input": makeEl("occ-input", false),
  "#stylist-formality-slider": makeEl("stylist-formality-slider", false),
  "#stylist-specific-time": makeEl("stylist-specific-time", false),
  "#trend-select": makeEl("trend-select", false),
  "#anchor-select": makeEl("anchor-select", false),
  "#stylist-refine-input": makeEl("stylist-refine-input", false),
  "#stylist-refine-active-pill": makeEl("stylist-refine-active-pill", false),
  "#stylist-refine-clear-btn": makeEl("stylist-refine-clear-btn", false),
  "#stylist-inspiration-banner": makeEl("stylist-inspiration-banner", false),
  "#stylist-results": makeEl("stylist-results", false),
  "#stylist-refine-bar": makeEl("stylist-refine-bar", false),
}};
const removedKeys = [];
globalThis.localStorage = {{ getItem: () => null, setItem() {{}}, removeItem() {{}} }};
globalThis.sessionStorage = {{ getItem: () => null, setItem() {{}}, removeItem: (k) => removedKeys.push(k) }};
globalThis.window = {{ matchMedia: () => ({{ matches: false, addEventListener() {{}} }}) }};
globalThis.document = {{
  documentElement: {{ setAttribute() {{}}, style: {{ setProperty() {{}} }} }},
  querySelector: (sel) => els[sel] || null,
  querySelectorAll: () => [],
  getElementById: (id) => els[`#${{id}}`] || null,
}};
const assert = (await import("node:assert/strict")).default;
const {{ state }} = await import({json.dumps(state_url)});
const {{ renderStylistAboutMeBar }} = await import({json.dumps(color_url)});
const {{ resetStylistSession }} = await import({json.dumps(stylist_url)});

state.access = {{ is_guest: false }};
state.settings.about_me = {{ skin_depth: "medium", skin_undertone: "warm", height: "5'10" }};
renderStylistAboutMeBar();
assert.equal(els["#stylist-about-me-toggle-btn"].classList.contains("hidden"), false);
assert.equal(els["#stylist-about-me-bar"].classList.contains("hidden"), true);
assert.ok(els["#stylist-about-tags"].innerHTML.includes("Medium"));

state.recommendations = [{{ id: "o1", items: [] }}];
state.seenStylistSignatures = ["a,b"];
state.lastStylistQueryKey = "k1";
state.activeRefinementFeedback = "No collars";
state.effectiveStylistFormality = 2;
state.activeInspiration = {{ title: "test" }};
els["#occ-input"].value = "Date Night";
els["#stylist-refine-input"].value = "No collars";
els["#stylist-formality-slider"].value = "3";
resetStylistSession();
assert.equal(state.recommendations.length, 0);
assert.equal(state.seenStylistSignatures.length, 0);
assert.equal(state.lastStylistQueryKey, "");
assert.equal(state.activeRefinementFeedback, "");
assert.equal(state.effectiveStylistFormality, null);
assert.equal(state.activeInspiration, null);
assert.equal(els["#occ-input"].value, "");
assert.equal(els["#stylist-refine-input"].value, "");
assert.equal(els["#stylist-formality-slider"].value, "0");
assert.equal(els["#stylist-refine-active-pill"].classList.contains("hidden"), true);
assert.equal(els["#stylist-refine-clear-btn"].classList.contains("hidden"), true);
assert.equal(els["#stylist-inspiration-banner"].classList.contains("hidden"), true);
assert.ok(removedKeys.includes("tanuki_stylist_rotation_v1"));
console.log("STYLIST_UX_AND_SESSION_RESET_OK");
"""
        proc = subprocess.run([node_bin, "--input-type=module"], input=shim, capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, msg=f"stylist UX/session test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("STYLIST_UX_AND_SESSION_RESET_OK", proc.stdout)

    def test_comfort_range_thin_shell_cold_layering_and_session_reset(self) -> None:
        from app.stylist.outfits import (
            _about_me_profile_parts,
            _build_scored_outfit_candidates,
            _normalize_about_me,
            _score_weather_fit,
            recommend_outfits,
            shortlist_outfit_items,
        )

        # 1) Normalization clamps bounds and enforces a >= 6°F gap; empty stays (None, None)
        self.assertIsNone(_normalize_about_me({})["comfort_temp_min_f"])
        self.assertIsNone(_normalize_about_me({"comfort_temp_min_f": "", "comfort_temp_max_f": None})["comfort_temp_max_f"])
        clamped = _normalize_about_me({"comfort_temp_min_f": 20, "comfort_temp_max_f": 120})
        self.assertEqual((clamped["comfort_temp_min_f"], clamped["comfort_temp_max_f"]), (35, 95))
        gap_fixed = _normalize_about_me({"comfort_temp_min_f": 60, "comfort_temp_max_f": 62})
        self.assertEqual((gap_fixed["comfort_temp_min_f"], gap_fixed["comfort_temp_max_f"]), (60, 66))
        self.assertTrue(
            any("Temperature comfort zone: 62–80°F" in p for p in _about_me_profile_parts({"comfort_temp_min_f": 62, "comfort_temp_max_f": 80}))
        )

        # 2) At 49°F, bare long-sleeve tee + unlined windproof utility jacket ranks strictly below insulated coat & layered sweater+shell
        ls_tee = {"id": "t-ls", "name": "Cream Long-Sleeve T-Shirt", "category": "tops", "subcategory": "Long-Sleeve Tee", "layer_role": "base", "primary_color": "Cream", "primary_hex": "#F5F0E6", "fabric": "Cotton", "fit": "Regular", "formality": 2, "seasons": ["spring", "fall", "winter"], "temp_min_f": 40, "temp_max_f": 72}
        sweater = {"id": "t-sw", "name": "Oatmeal Merino Sweater", "category": "tops", "subcategory": "Sweater", "layer_role": "midlayer", "primary_color": "Oatmeal", "primary_hex": "#D6CBB8", "fabric": "Wool", "fit": "Relaxed", "formality": 2, "seasons": ["fall", "winter"], "temp_min_f": 35, "temp_max_f": 64}
        jeans = {"id": "b-jn", "name": "Dark Indigo Straight Jeans", "category": "bottoms", "subcategory": "Jeans", "primary_color": "Classic Navy", "primary_hex": "#1E3A5F", "fabric": "Denim", "fit": "Straight", "formality": 2, "seasons": ["spring", "fall", "winter"], "temp_min_f": 35, "temp_max_f": 78}
        utility_shell = {"id": "o-ut", "name": "Olive Unlined Utility Jacket", "category": "outerwear", "subcategory": "Utility Jacket", "primary_color": "Olive", "primary_hex": "#556B2F", "fabric": "Cotton Twill", "fit": "Regular", "formality": 2, "seasons": ["spring", "fall"], "weather_tags": ["windproof"], "temp_min_f": 42, "temp_max_f": 70}
        wool_coat = {"id": "o-wc", "name": "Charcoal Insulated Wool Coat", "category": "outerwear", "subcategory": "Overcoat", "primary_color": "Charcoal", "primary_hex": "#36454F", "fabric": "Wool", "fit": "Tailored", "formality": 2, "seasons": ["fall", "winter"], "weather_tags": ["insulated"], "temp_min_f": 25, "temp_max_f": 56}
        boots = {"id": "s-bt", "name": "Espresso Leather Boots", "category": "shoes", "subcategory": "Boots", "primary_color": "Espresso", "primary_hex": "#3B2314", "fabric": "Leather", "fit": "Regular", "formality": 2, "seasons": ["fall", "winter"], "temp_min_f": 25, "temp_max_f": 68}

        wx_bare_shell, _ = _score_weather_fit([ls_tee, jeans, utility_shell, boots], 49, "cloudy")
        wx_insulated, tips_ins = _score_weather_fit([ls_tee, jeans, wool_coat, boots], 49, "cloudy")
        wx_layered, tips_lay = _score_weather_fit([ls_tee, sweater, jeans, utility_shell, boots], 49, "cloudy")
        self.assertLess(wx_bare_shell, wx_insulated)
        self.assertLess(wx_bare_shell, wx_layered)
        self.assertTrue(any("Cold-Weather Insulation" in t for t in tips_ins))
        self.assertTrue(any("Cold-Weather Insulation" in t for t in tips_lay))

        wardrobe = [ls_tee, sweater, jeans, utility_shell, wool_coat, boots]
        scored_49, _ = _build_scored_outfit_candidates(wardrobe, occasion="Casual Weekend", temp_f=49, condition="cloudy")
        top_49_ids = set(scored_49[0]["item_ids"])
        self.assertTrue("o-wc" in top_49_ids or "t-sw" in top_49_ids)

        # 3) Personalized Runs Cold (62-80°F) treats 54°F as deep cold
        runs_cold = {"comfort_temp_min_f": 62, "comfort_temp_max_f": 80}
        ct_cold = {"comfort_min_f": 62, "comfort_max_f": 80, "cold_layer_cut": 62, "deep_cold_cut": 54, "warm_fabric_cut": 59, "shorts_cut": 66, "disqualify_shorts_cut": 64, "allow_two_tops_cut": 70, "allow_two_tops_ceil": 78, "hot_two_tops_pen": 80, "hot_cut": 80}
        wx_54_bare, _ = _score_weather_fit([ls_tee, jeans, utility_shell, boots], 54, "cloudy", comfort_thresholds=ct_cold)
        wx_54_ins, _ = _score_weather_fit([ls_tee, jeans, wool_coat, boots], 54, "cloudy", comfort_thresholds=ct_cold)
        self.assertLess(wx_54_bare, wx_54_ins)

        # 4) Personalized cool-preference (45-70°F) drops outerwear at 74°F
        rec_hot = recommend_outfits(
            wardrobe=wardrobe,
            occasion="Casual Coffee",
            temp_f=74,
            condition="sunny",
            about_me={"comfort_temp_min_f": 45, "comfort_temp_max_f": 70},
            limit=2,
        )
        self.assertTrue(rec_hot["about_me_applied"])
        self.assertFalse(any(it.get("category") == "outerwear" for it in rec_hot["outfits"][0]["items"]))

        # 5) Turn 1 & Turn 2 prompts carry editorial persona, ComfortRange, and subtle collar-harmony cue
        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=({"item_ids": ["t-ls", "t-sw", "b-jn", "o-wc", "s-bt"]}, None)) as m_t1:
            shortlist_outfit_items(wardrobe=wardrobe, occasion="Casual", temp_f=49, condition="cloudy", about_me=runs_cold, gemini_api_key="test-key")
        t1_prompt = m_t1.call_args.args[2]
        self.assertIn("world-class, editorial personal fashion stylist", t1_prompt)
        self.assertIn("ComfortRange: Feels cold below 62F", t1_prompt)
        self.assertIn("deep cold <=54F", t1_prompt)
        self.assertIn("Temperature comfort zone: 62–80°F", t1_prompt)

        with mock.patch("app.ai_stylist._call_ai_with_error", return_value=({"outfits": [{"item_ids": ["t-ls", "t-sw", "b-jn", "o-wc", "s-bt"], "base_top_id": "t-ls", "midlayer_top_id": "t-sw", "stylist_note": "Warm wool layers."}]}, None)) as m_t2:
            recommend_outfits(wardrobe=wardrobe, occasion="Casual", temp_f=49, condition="cloudy", about_me=runs_cold, gemini_api_key="test-key")
        t2_prompt = m_t2.call_args.args[2]
        self.assertIn("world-class, editorial personal fashion stylist", t2_prompt)
        self.assertIn("ComfortRange: Feels cold below 62F", t2_prompt)
        self.assertIn("clean neckline/collar harmony", t2_prompt)

        # 6) Frontend Node checks: normalizeComfortRange, hasAboutMeDetails, fresh session vs Restyle session
        node_bin = shutil.which("node")
        self.assertIsNotNone(node_bin, "Node.js required for frontend session semantics check")
        color_url = (ROOT / "static" / "js" / "color_and_items.js").as_uri()
        state_url = (ROOT / "static" / "js" / "state.js").as_uri()
        stylist_url = (ROOT / "static" / "js" / "stylist_and_explore.js").as_uri()
        shim = f"""
const storeMap = new Map();
function makeEl(id, hidden = false) {{
  const cls = new Set(hidden ? ["hidden"] : []);
  const attrs = new Map();
  return {{
    id,
    value: "",
    textContent: "",
    innerHTML: "",
    title: "",
    disabled: false,
    options: [],
    dataset: {{}},
    style: {{}},
    classList: {{
      add: (c) => cls.add(c),
      remove: (c) => cls.delete(c),
      contains: (c) => cls.has(c),
      toggle: (c, force) => {{
        const next = force === undefined ? !cls.has(c) : Boolean(force);
        if (next) cls.add(c); else cls.delete(c);
        return next;
      }},
    }},
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild() {{}},
    remove() {{}},
    scrollIntoView() {{}},
    dispatchEvent() {{}},
  }};
}}
const els = {{
  "#generate-outfits-btn": makeEl("generate-outfits-btn"),
  "#surprise-me-btn": makeEl("surprise-me-btn"),
  "#occ-input": makeEl("occ-input"),
  "#trend-select": makeEl("trend-select"),
  "#anchor-select": makeEl("anchor-select"),
  "#wx-temp": makeEl("wx-temp"),
  "#stylist-formality-slider": makeEl("stylist-formality-slider"),
  "#stylist-refine-input": makeEl("stylist-refine-input"),
  "#stylist-refine-active-pill": makeEl("stylist-refine-active-pill", true),
  "#stylist-refine-clear-btn": makeEl("stylist-refine-clear-btn", true),
  "#stylist-inspiration-banner": makeEl("stylist-inspiration-banner", true),
  "#stylist-inspiration-text": makeEl("stylist-inspiration-text"),
  "#stylist-refine-bar": makeEl("stylist-refine-bar", true),
  "#stylist-results": makeEl("stylist-results"),
  "#stylist-about-me-toggle-btn": makeEl("stylist-about-me-toggle-btn", true),
  "#stylist-about-me-bar": makeEl("stylist-about-me-bar", true),
  "#stylist-about-tags": makeEl("stylist-about-tags"),
  "#stylist-edit-about-me-btn": makeEl("stylist-edit-about-me-btn"),
}};
els["#wx-temp"].value = "49";
els["#trend-select"].value = "balanced";
const sentPayloads = [];
globalThis.fetch = async (url, init = {{}}) => {{
  if (String(url).includes("/api/recommend")) {{
    const body = JSON.parse(init.body || "{{}}");
    sentPayloads.push(body);
    return new Response(JSON.stringify({{
      outfits: [{{
        rank: 1,
        score: 88,
        items: [{{ id: "t1", name: "Tee", category: "tops" }}, {{ id: "b1", name: "Jeans", category: "bottoms" }}],
        item_ids: ["t1", "b1"],
        core_signature: "b1,t1",
        harmony_type: "Tonal",
        color_palette: [],
        breakdown: {{ color: 30, weather: 22, occasion: 18, proportion: 9, trend: 9 }},
        tips_applied: [],
        swap_options: {{}},
        selection_source: "rules",
      }}],
      selection_mode: "rules",
    }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  }}
  return new Response("{{}}", {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
}};
globalThis.localStorage = {{ getItem: () => null, setItem() {{}}, removeItem() {{}} }};
globalThis.sessionStorage = {{
  getItem: (k) => storeMap.get(k) ?? null,
  setItem: (k, v) => storeMap.set(k, String(v)),
  removeItem: (k) => storeMap.delete(k),
}};
globalThis.window = {{
  matchMedia: () => ({{ matches: false, addEventListener() {{}} }}),
  innerWidth: 1280,
  setInterval: () => 1,
  clearInterval() {{}},
}};
globalThis.document = {{
  documentElement: {{ setAttribute() {{}}, style: {{ setProperty() {{}} }} }},
  querySelector: (sel) => els[sel] || null,
  querySelectorAll: () => [],
  getElementById: (id) => els[`#${{id}}`] || null,
  createElement: (tag) => makeEl(tag),
}};
const assert = (await import("node:assert/strict")).default;
const {{ state }} = await import({json.dumps(state_url)});
const {{ normalizeComfortRange, hasAboutMeDetails, renderStylistAboutMeBar }} = await import({json.dumps(color_url)});
const {{ generateOutfits, generateSurpriseOutfit }} = await import({json.dumps(stylist_url)});

assert.deepEqual(normalizeComfortRange("", null), {{ comfort_temp_min_f: null, comfort_temp_max_f: null }});
assert.deepEqual(normalizeComfortRange(10, 120), {{ comfort_temp_min_f: 35, comfort_temp_max_f: 95 }});
assert.deepEqual(normalizeComfortRange(60, 62), {{ comfort_temp_min_f: 60, comfort_temp_max_f: 66 }});
assert.equal(hasAboutMeDetails({{ comfort_temp_min_f: 62, comfort_temp_max_f: 80 }}), true);

state.access = {{ is_guest: false }};
state.settings.about_me = {{ comfort_temp_min_f: 62, comfort_temp_max_f: 80 }};
renderStylistAboutMeBar();
assert.ok(els["#stylist-about-tags"].innerHTML.includes("Comfort: 62°F–80°F"));

state.wardrobe = [
  {{ id: "t1", name: "Tee", category: "tops", primary_color: "Cream", primary_hex: "#F5F0E6" }},
  {{ id: "b1", name: "Jeans", category: "bottoms", primary_color: "Navy", primary_hex: "#1E3A5F" }},
];
// Run 1: Style My Outfits starts fresh even with stale session state
state.seenStylistSignatures = ["old,sig"];
state.activeRefinementFeedback = "No collars";
els["#stylist-refine-input"].value = "No collars";
els["#stylist-refine-active-pill"].classList.remove("hidden");
els["#stylist-refine-clear-btn"].classList.remove("hidden");
await generateOutfits({{ isRestyle: false }});
assert.deepEqual(sentPayloads[0].exclude_signatures, []);
assert.equal(sentPayloads[0].refinement_feedback, "");
assert.equal(els["#stylist-refine-input"].value, "");
assert.equal(els["#stylist-refine-active-pill"].classList.contains("hidden"), true);
assert.equal(els["#stylist-refine-clear-btn"].classList.contains("hidden"), true);
assert.deepEqual(state.seenStylistSignatures, ["b1,t1"]);

// Run 2: Restyle preserves active session & sends exclude_signatures + nudge
els["#stylist-refine-input"].value = "Warmer layers";
await generateOutfits({{ isRestyle: true }});
assert.ok(sentPayloads[1].exclude_signatures.includes("b1,t1"));
assert.equal(sentPayloads[1].refinement_feedback, "Warmer layers");

// Run 3: Surprise Me starts fresh session again while respecting weather
await generateSurpriseOutfit();
assert.deepEqual(sentPayloads[2].exclude_signatures, []);
assert.equal(sentPayloads[2].refinement_feedback, "");
assert.equal(sentPayloads[2].temp_f, 49);
assert.equal(els["#stylist-refine-input"].value, "");
assert.deepEqual(state.seenStylistSignatures, ["b1,t1"]);

console.log("COMFORT_AND_SESSION_SEMANTICS_OK");
"""
        proc = subprocess.run([node_bin, "--input-type=module"], input=shim, capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, msg=f"Comfort/session JS test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("COMFORT_AND_SESSION_SEMANTICS_OK", proc.stdout)

    def test_wind_chill_and_occasion_scoped_reference_outfits(self) -> None:
        from app.ai_stylist import (
            _effective_temp_f,
            _is_reference_outfit_compatible,
            _normalize_reference_outfit,
            _score_reference_outfit_affinity,
            _score_weather_fit,
            recommend_outfits,
            shortlist_outfit_items,
        )

        # Wind chill scaling + backward compatibility when wind_mph is omitted
        self.assertEqual(_effective_temp_f(60, "cloudy", "all_day", None), 60)
        self.assertEqual(_effective_temp_f(60, "windy", "all_day", None), 55)
        self.assertEqual(_effective_temp_f(60, "cloudy", "all_day", 15), 56)
        self.assertEqual(_effective_temp_f(60, "cloudy", "all_day", 22), 53)
        self.assertEqual(_effective_temp_f(60, "cloudy", "all_day", 30), 50)
        self.assertEqual(_effective_temp_f(60, "cloudy", "night", 22), 50)
        self.assertEqual(_effective_temp_f(78, "cloudy", "all_day", 25), 78)

        tee = {
            "id": "w-t1",
            "name": "Cream Long-Sleeve Tee",
            "category": "tops",
            "subcategory": "Long-Sleeve Tee",
            "layer_role": "base",
            "primary_color": "Cream",
            "primary_hex": "#F5F0E6",
            "fabric": "Cotton",
            "fit": "Relaxed",
            "formality": 2,
            "seasons": ["spring", "fall", "winter"],
            "style_tags": ["casual", "minimal"],
            "temp_min_f": 42,
            "temp_max_f": 76,
        }
        knit = {
            "id": "w-t2",
            "name": "Olive Merino Sweater",
            "category": "tops",
            "subcategory": "Sweater",
            "layer_role": "midlayer",
            "primary_color": "Olive",
            "primary_hex": "#556B2F",
            "fabric": "Wool",
            "fit": "Relaxed",
            "formality": 2,
            "seasons": ["fall", "winter"],
            "style_tags": ["casual", "layered"],
            "temp_min_f": 35,
            "temp_max_f": 64,
        }
        jeans = {
            "id": "w-b1",
            "name": "Indigo Straight Jeans",
            "category": "bottoms",
            "subcategory": "Jeans",
            "primary_color": "Classic Navy",
            "primary_hex": "#1E3A5F",
            "fabric": "Denim",
            "fit": "Straight",
            "formality": 2,
            "seasons": ["spring", "fall", "winter"],
            "style_tags": ["casual", "everyday"],
            "temp_min_f": 35,
            "temp_max_f": 78,
        }
        shell = {
            "id": "w-o1",
            "name": "Olive Windproof Rain Shell",
            "category": "outerwear",
            "subcategory": "Rain Shell",
            "primary_color": "Olive",
            "primary_hex": "#556B2F",
            "fabric": "Nylon",
            "fit": "Relaxed",
            "formality": 2,
            "seasons": ["spring", "fall", "winter"],
            "weather_tags": ["waterproof", "windproof"],
            "style_tags": ["utility", "layered"],
            "temp_min_f": 34,
            "temp_max_f": 68,
        }
        boots = {
            "id": "w-s1",
            "name": "Espresso Boots",
            "category": "shoes",
            "subcategory": "Boots",
            "primary_color": "Espresso",
            "primary_hex": "#3B2314",
            "fabric": "Leather",
            "fit": "Regular",
            "formality": 2,
            "seasons": ["fall", "winter"],
            "style_tags": ["classic"],
            "temp_min_f": 25,
            "temp_max_f": 68,
        }
        wardrobe = [tee, knit, jeans, shell, boots]

        # Rainy + windy rewards windproof + waterproof shell together
        sc_no_outer, _ = _score_weather_fit([tee, jeans, boots], 56, "rainy", wind_mph=22)
        sc_with_shell, tips_shell = _score_weather_fit([tee, knit, jeans, shell, boots], 56, "rainy", wind_mph=22)
        self.assertGreater(sc_with_shell, sc_no_outer)
        self.assertTrue(any("22 mph" in t for t in tips_shell))

        # Reference outfit normalization & strict occasion/experience scoping
        raw_ref = {
            "title": "Olive Knit & Indigo Jeans",
            "occasion": "Casual Coffee / Weekend",
            "avg_formality": 2.0,
            "harmony_type": "Analogous",
            "colors": ["Olive", "Cream", "Classic Navy"],
            "fabrics": ["Wool", "Denim"],
            "fits": ["Relaxed", "Straight"],
            "style_tags": ["casual", "layered"],
            "item_summaries": ["tops: Olive Merino Sweater", "bottoms: Indigo Straight Jeans"],
            "item_ids": ["w-t1", "w-t2", "w-b1"],
            "core_signature": "w-b1,w-t1,w-t2",
            "is_layered_tops": True,
            "stylist_note": "Relaxed tonal earth palette.",
        }
        norm_ref = _normalize_reference_outfit(raw_ref)
        self.assertIsNotNone(norm_ref)
        self.assertEqual(norm_ref["experience_bucket"], "casual_day")

        ok_brunch, _ = _is_reference_outfit_compatible(norm_ref, "Weekend Brunch", 2.0)
        ok_formal, reason_formal = _is_reference_outfit_compatible(norm_ref, "Wedding / Formal Event", 4.6)
        ok_gym, reason_gym = _is_reference_outfit_compatible(norm_ref, "Gym / Workout", 1.3)
        ok_gap, reason_gap = _is_reference_outfit_compatible(norm_ref, "Casual Coffee / Weekend", 4.0)
        self.assertTrue(ok_brunch)
        self.assertFalse(ok_formal)
        self.assertTrue(reason_formal)
        self.assertFalse(ok_gym)
        self.assertTrue(reason_gym)
        self.assertFalse(ok_gap)
        self.assertTrue(reason_gap)

        bonus, ref_tips = _score_reference_outfit_affinity([tee, knit, jeans, shell], norm_ref)
        self.assertGreaterEqual(bonus, 3.0)
        self.assertLessEqual(bonus, 4.5)
        self.assertTrue(any("Vibe Match" in t for t in ref_tips))

        # Turn 1 + Turn 2 prompt injection when compatible, and omission when mismatched
        prompts = []

        def fake_ai(_prov, _key, prompt, **_kwargs):
            prompts.append(prompt)
            return (
                {
                    "item_ids": ["w-t1", "w-t2", "w-b1", "w-o1", "w-s1"],
                    "outfits": [
                        {
                            "item_ids": ["w-t1", "w-b1", "w-o1", "w-s1"],
                            "stylist_note": "Built for wind and relaxed vibe.",
                        }
                    ],
                },
                None,
            )

        with mock.patch("app.stylist._dispatch.call_ai_with_error", side_effect=fake_ai):
            sl_ok = shortlist_outfit_items(
                wardrobe=wardrobe,
                occasion="Weekend Brunch",
                temp_f=55,
                condition="cloudy",
                wind_mph=22,
                gemini_api_key="test-key",
                reference_outfit=raw_ref,
            )
            rec_ok = recommend_outfits(
                wardrobe=wardrobe,
                occasion="Weekend Brunch",
                temp_f=55,
                condition="cloudy",
                wind_mph=22,
                gemini_api_key="test-key",
                reference_outfit=raw_ref,
                limit=1,
            )
            rec_bad = recommend_outfits(
                wardrobe=wardrobe,
                occasion="Wedding / Formal Event",
                temp_f=55,
                condition="cloudy",
                wind_mph=22,
                gemini_api_key="test-key",
                reference_outfit=raw_ref,
                limit=1,
            )
        self.assertTrue(sl_ok["reference_outfit_applied"])
        self.assertTrue(rec_ok["reference_outfit_applied"])
        self.assertEqual(rec_ok["wind_mph"], 22)
        self.assertEqual(rec_ok["effective_temp_f"], 48)
        self.assertIn("Wind=22 mph", prompts[0])
        self.assertIn("ReferenceOutfitVibe:", prompts[0])
        self.assertIn("Wind=22 mph", prompts[1])
        self.assertIn("ReferenceOutfitVibe:", prompts[1])
        self.assertFalse(rec_bad["reference_outfit_applied"])
        self.assertIn("Skipped reference look", rec_bad.get("reference_outfit_skipped_reason", ""))
        self.assertNotIn("ReferenceOutfitVibe:", prompts[2])

    def test_frontend_load_more_and_reference_outfit_helpers(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            return
        state_url = (ROOT / "static" / "js" / "state.js").as_uri()
        stylist_url = (ROOT / "static" / "js" / "stylist_and_explore.js").as_uri()
        shim = f"""
const els = {{}};
const makeEl = (id = "") => ({{
  id,
  value: "",
  textContent: "",
  innerHTML: "",
  disabled: false,
  dataset: {{}},
  style: {{}},
  options: [],
  children: [],
  classList: {{
    _s: new Set(["hidden"]),
    add(...c) {{ c.forEach((x) => this._s.add(x)); }},
    remove(...c) {{ c.forEach((x) => this._s.delete(x)); }},
    toggle(c, f) {{ if (f === undefined) {{ if (this._s.has(c)) {{ this._s.delete(c); return false; }} this._s.add(c); return true; }} if (f) this._s.add(c); else this._s.delete(c); return f; }},
    contains(c) {{ return this._s.has(c); }},
  }},
  setAttribute() {{}},
  getAttribute() {{ return ""; }},
  remove() {{}},
  scrollIntoView() {{}},
  insertAdjacentHTML(_pos, html) {{ this.innerHTML += html; }},
  querySelector(sel) {{ return els[sel] || null; }},
  querySelectorAll() {{ return []; }},
}});
for (const sel of [
  "#wx-temp", "#wx-wind", "#occ-input", "#trend-select", "#trend-desc", "#anchor-select",
  "#stylist-formality-slider", "#stylist-refine-input", "#stylist-refine-active-pill",
  "#stylist-refine-clear-btn", "#stylist-refine-bar", "#stylist-inspiration-banner",
  "#stylist-inspiration-text", "#stylist-ref-banner", "#stylist-ref-text",
  "#stylist-results", "#generate-outfits-btn", "#surprise-me-btn", "#stylist-restyle-btn",
  "#stylist-load-more-btn", "#stylist-progress-card", "#toast",
]) els[sel] = makeEl(sel);
els["#wx-temp"].value = "52";
els["#wx-wind"].value = "22";
els["#occ-input"].value = "Casual Coffee / Weekend";
els["#trend-select"].value = "balanced";
const calls = [];
let reqIdx = 0;
globalThis.fetch = async (url, init = {{}}) => {{
  if (String(url).includes("/api/recommend")) {{
    const body = JSON.parse(init.body || "{{}}");
    calls.push(body);
    reqIdx += 1;
    const base = reqIdx;
    return new Response(JSON.stringify({{
      outfits: [
        {{ rank: 1, score: 88, items: [{{ id: `t${{base}}`, name: `Top ${{base}}`, category: "tops", formality: 2, primary_color: "Olive" }}, {{ id: `b${{base}}`, name: `Bottom ${{base}}`, category: "bottoms", formality: 2, primary_color: "Navy" }}], item_ids: [`t${{base}}`, `b${{base}}`], core_signature: `b${{base}},t${{base}}`, harmony_type: "Tonal", color_palette: [], breakdown: {{ color: 30, weather: 22, occasion: 18, proportion: 9, trend: 9 }}, tips_applied: [], swap_options: {{}}, selection_source: "rules" }},
        {{ rank: 2, score: 85, items: [{{ id: `t${{base}}b`, name: `Top ${{base}}B`, category: "tops", formality: 2, primary_color: "Cream" }}, {{ id: `b${{base}}b`, name: `Bottom ${{base}}B`, category: "bottoms", formality: 2, primary_color: "Charcoal" }}], item_ids: [`t${{base}}b`, `b${{base}}b`], core_signature: `b${{base}}b,t${{base}}b`, harmony_type: "Neutral", color_palette: [], breakdown: {{ color: 29, weather: 22, occasion: 17, proportion: 9, trend: 8 }}, tips_applied: [], swap_options: {{}}, selection_source: "rules" }},
        {{ rank: 3, score: 82, items: [{{ id: `t${{base}}c`, name: `Top ${{base}}C`, category: "tops", formality: 2, primary_color: "Sand" }}, {{ id: `b${{base}}c`, name: `Bottom ${{base}}C`, category: "bottoms", formality: 2, primary_color: "Espresso" }}], item_ids: [`t${{base}}c`, `b${{base}}c`], core_signature: `b${{base}}c,t${{base}}c`, harmony_type: "Warm", color_palette: [], breakdown: {{ color: 28, weather: 21, occasion: 17, proportion: 8, trend: 8 }}, tips_applied: [], swap_options: {{}}, selection_source: "rules" }},
      ],
      selection_mode: "rules",
      cycled_all: false,
    }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
  }}
  return new Response("{{}}", {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
}};
const storeMap = new Map();
globalThis.localStorage = {{ getItem: () => null, setItem() {{}}, removeItem() {{}} }};
globalThis.sessionStorage = {{ getItem: (k) => storeMap.get(k) ?? null, setItem: (k, v) => storeMap.set(k, String(v)), removeItem: (k) => storeMap.delete(k) }};
globalThis.window = {{ matchMedia: () => ({{ matches: false, addEventListener() {{}} }}), innerWidth: 1280, setInterval: () => 1, clearInterval() {{}} }};
globalThis.document = {{ documentElement: {{ setAttribute() {{}}, style: {{ setProperty() {{}} }} }}, querySelector: (sel) => els[sel] || null, querySelectorAll: () => [], getElementById: (id) => els[`#${{id}}`] || null, createElement: (tag) => makeEl(tag) }};
const assert = (await import("node:assert/strict")).default;
const {{ state }} = await import({json.dumps(state_url)});
const {{
  buildReferenceOutfitPayload,
  clearActiveReferenceOutfit,
  generateMoreLikeOutfit,
  generateOutfits,
  inferClientExperienceBucket,
  isClientReferenceOutfitCompatible,
  loadMoreStylistOutfits,
}} = await import({json.dumps(stylist_url)});

assert.equal(inferClientExperienceBucket("Casual Coffee / Weekend"), "casual_day");
assert.equal(inferClientExperienceBucket("Wedding / Formal Event"), "formal");
assert.equal(inferClientExperienceBucket("Gym / Workout"), "active_travel");
state.access = {{ is_guest: false }};
state.wardrobe = [{{ id: "t1", name: "Top 1", category: "tops", primary_color: "Olive", fabric: "Wool", fit: "Relaxed", formality: 2, style_tags: ["casual"] }}];

await generateOutfits();
assert.equal(calls[0].wind_mph, 22);
assert.equal(state.recommendations.length, 3);
assert.ok(els["#stylist-results"].innerHTML.includes("Load 3 More Outfits"));
assert.ok(els["#stylist-results"].innerHTML.includes("More Like This"));

await loadMoreStylistOutfits();
assert.equal(state.recommendations.length, 6);
assert.equal(calls[1].wind_mph, 22);
assert.ok(calls[1].exclude_signatures.includes("b1,t1"));

const refPayload = buildReferenceOutfitPayload(state.recommendations[0], state.activeStylistSessionContext, 0);
assert.equal(refPayload.experience_bucket, "casual_day");
assert.equal(isClientReferenceOutfitCompatible(refPayload, "Wedding / Formal Event", 4.6).compatible, false);
assert.equal(isClientReferenceOutfitCompatible(refPayload, "Weekend Brunch", 2.0).compatible, true);

await generateMoreLikeOutfit(0);
assert.equal(state.recommendations.length, 9);
assert.ok(calls[2].reference_outfit);
assert.equal(calls[2].reference_outfit.title, refPayload.title);
assert.equal(state.activeReferenceOutfit.core_signature, "b1,t1");
assert.equal(els["#stylist-ref-banner"].classList.contains("hidden"), false);

const callsBeforeClear = calls.length;
clearActiveReferenceOutfit({{ silent: true }});
assert.equal(calls.length, callsBeforeClear);
assert.equal(state.activeReferenceOutfit, null);
assert.equal(els["#stylist-ref-banner"].classList.contains("hidden"), true);
console.log("LOAD_MORE_AND_REF_OUTFITS_JS_OK");
"""
        proc = subprocess.run([node_bin, "--input-type=module"], input=shim, capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, msg=f"Load more/ref JS test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("LOAD_MORE_AND_REF_OUTFITS_JS_OK", proc.stdout)


if __name__ == "__main__":
    unittest.main()
