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


if __name__ == "__main__":
    unittest.main()
