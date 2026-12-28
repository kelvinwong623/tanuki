"""POST route handler for Tanuki's stateless compute-only AI and access APIs."""

from __future__ import annotations

import json
import re
import urllib.parse
from typing import Any, Dict, Optional

from app.access import evaluate_access, verify_site_password
from app.ai_stylist import (
    TEXT_VISION_FEATURES,
    _format_about_me_prompt_block,
    _infer_color_hex_from_product_text,
    analyze_garment,
    check_ai_features,
    fetch_product_from_url,
    generate_explore_look,
    generate_outfit_tryon,
    generate_studio_garment_photo,
    generate_trend_tryon,
    generate_weekly_explore_looks,
    match_outfit_photo,
    ping_gemini_api_key_zero_cost,
    plan_trip_packing,
    recommend_outfits,
    shop_fit_check,
    shortlist_outfit_items,
    suggest_wardrobe_additions,
    validate_person_photo,
    verify_ai_api_key,
)
from app.quota import (
    estimate_paid_image_cost_cents,
    get_user_usage,
    list_all_weekly_usage,
    record_user_usage,
    reset_user_usage,
)
from app.server_helpers import (
    FREE_TIER_EXHAUSTED_MSG,
    FREE_TIER_EXHAUSTED_RE,
    STATIC_DIR,
    _apply_vision_usage_tracking,
    _get_server_ai_keys,
    _redact_secrets,
    _resolve_effective_ai_keys,
    _resolve_server_attr,
    _tryon_quota_warning,
)


def handle_post_request(handler: Any) -> None:
    """Dispatch all ``POST /api/*`` endpoints for an active HTTP handler instance.

    Resolves AI service functions via ``_resolve_server_attr`` so existing
    ``mock.patch("server.<fn>")`` test hooks intercept calls cleanly.

    Args:
        handler: Active ``TanukiStatelessHandler`` instance providing ``path``,
            ``headers``, ``_read_json_body``, and ``_send_json``.
    """
    parsed = urllib.parse.urlparse(handler.path)
    path = parsed.path
    static_dir = _resolve_server_attr("STATIC_DIR", STATIC_DIR)

    try:
        body = handler._read_json_body()
    except ValueError as exc:
        handler._send_json(400, {"error": str(exc)})
        return
    except json.JSONDecodeError:
        handler._send_json(400, {"error": "Invalid JSON body."})
        return

    server_keys = _get_server_ai_keys()
    server_secret_list = list(server_keys.values())

    try:
        if path == "/api/access/unlock":
            ok = verify_site_password(str(body.get("password", "")))
            if not ok:
                handler._send_json(403, {"unlocked": False, "error": "Incorrect password. Please try again."})
                return
            handler._send_json(200, {"unlocked": True})
            return

        if path == "/api/access/verify":
            access = evaluate_access(str(body.get("email", "")))
            handler._send_json(200 if access["allowed"] else 403, access)
            return

        if path == "/api/admin/usage/reset":
            user_email = str(
                handler.headers.get("X-Tanuki-User-Email")
                or handler.headers.get("X-Atelier-User-Email")
                or body.get("user_email")
                or ""
            )
            dev_tier = handler.headers.get("X-Tanuki-Dev-Tier") or handler.headers.get("X-Atelier-Dev-Tier")
            access = evaluate_access(user_email, dev_tier_override=dev_tier)
            if not access["allowed"] or not access.get("is_admin"):
                handler._send_json(403, {"error": "Admin access required."})
                return
            target_email = str(body.get("email") or access.get("email") or "")
            reset_res = reset_user_usage(target_email, reset_spend=bool(body.get("reset_spend")))
            handler._send_json(200, {**reset_res, "usage": list_all_weekly_usage()})
            return

        if path in (
            "/api/ai/verify-key",
            "/api/ai/check-features",
            "/api/analyze",
            "/api/match-outfit-photo",
            "/api/shop-fit-check",
            "/api/studio-photo",
            "/api/recommend-shortlist",
            "/api/recommend",
            "/api/trip-plan",
            "/api/suggest-pieces",
            "/api/explore-generate",
            "/api/explore-weekly",
            "/api/validate-person-photo",
            "/api/explore-tryon",
            "/api/outfit-tryon",
        ):
            user_email = str(
                handler.headers.get("X-Tanuki-User-Email")
                or handler.headers.get("X-Atelier-User-Email")
                or body.get("user_email")
                or ""
            )
            dev_tier = handler.headers.get("X-Tanuki-Dev-Tier") or handler.headers.get("X-Atelier-Dev-Tier")
            access = evaluate_access(user_email, dev_tier_override=dev_tier)
            if not access["allowed"]:
                handler._send_json(403, access)
                return
            if path == "/api/trip-plan" and not access.get("features", {}).get("trip_planner"):
                handler._send_json(
                    403,
                    {
                        "error": "Trip Planner is a Tier 2 (Paid) or Tier 3 (Admin) feature. Sign in with a Paid or Admin account to unlock it.",
                        "required_tier": 2,
                        "current_tier": access.get("tier", 0),
                    },
                )
                return
            if path == "/api/suggest-pieces" and not access.get("features", {}).get("piece_suggester"):
                handler._send_json(
                    403,
                    {
                        "error": "Piece Suggester is a Tier 2 (Paid) or Tier 3 (Admin) feature. Sign in with a Paid or Admin account to unlock it.",
                        "required_tier": 2,
                        "current_tier": access.get("tier", 0),
                    },
                )
                return
            if path in ("/api/explore-generate", "/api/explore-weekly", "/api/explore-tryon") and not access.get("features", {}).get("fashion_trends"):
                handler._send_json(
                    403,
                    {
                        "error": "Fashion Trends is available on Tier 1 (Free), Tier 2 (Paid), and Tier 3 (Admin) accounts. Sign in with an allowlisted Google account to unlock it.",
                        "required_tier": 1,
                        "current_tier": access.get("tier", 0),
                    },
                )
                return
            if path == "/api/outfit-tryon" and access.get("is_guest"):
                handler._send_json(
                    403,
                    {
                        "error": "Virtual Try-On is available on Tier 1+ signed-in accounts with Paid Gemini or OpenAI image credits (or Paid/Admin Owner Paid Image Key).",
                        "required_tier": 1,
                        "current_tier": access.get("tier", 0),
                    },
                )
                return

        if path == "/api/ai/verify-key":
            provider = str(body.get("provider") or "gemini").strip().lower()
            api_key = str(
                body.get("api_key")
                or body.get(f"{provider}_api_key")
                or body.get("gemini_api_key")
                or ""
            )
            result = _resolve_server_attr("verify_ai_api_key", verify_ai_api_key)(
                provider=provider, api_key=api_key
            )
            handler._send_json(200 if result.get("valid") else 400, result)
            return

        if path == "/api/ai/check-features":
            check_fn = _resolve_server_attr("check_ai_features", check_ai_features)
            ping_fn = _resolve_server_attr("ping_gemini_api_key_zero_cost", ping_gemini_api_key_zero_cost)
            provider = str(body.get("provider") or "gemini").strip().lower()
            is_zero_cost = bool(body.get("zero_cost"))
            personal_key = str(
                body.get("api_key")
                or (body.get(f"{provider}_api_key") if provider in ("gemini", "openai", "claude") else "")
                or (body.get("gemini_api_key") if provider == "gemini" else "")
                or ""
            ).strip()
            effective_provider = provider
            if not personal_key and provider == "auto":
                for cand in ("gemini", "openai", "claude"):
                    cand_key = str(body.get(f"{cand}_api_key") or "").strip()
                    if cand_key:
                        personal_key = cand_key
                        effective_provider = cand
                        break

            if is_zero_cost and effective_provider in ("gemini", "auto"):
                zero_cost_note = (
                    "Verified via GET /v1beta/models (0 tokens, $0.00). Model listing confirms "
                    "key authentication and model visibility; billing status itself is only "
                    "checked by Google on a real image call."
                )
                if personal_key:
                    ping_res = ping_fn(personal_key)
                    result = _redact_secrets(
                        {**ping_res, "provider": "gemini", "using_owner_key": False},
                        [personal_key, *server_secret_list],
                    )
                    handler._send_json(200 if result.get("valid") else 400, result)
                    return

                wants_owner_key = bool(body.get("use_owner_key")) or bool(
                    access.get("features", {}).get("owner_ai_key")
                )
                if wants_owner_key:
                    eff_keys = _resolve_effective_ai_keys({}, access, handler.headers, purpose="check")
                    if eff_keys.get("using_owner_key"):
                        free_key = eff_keys.get("gemini_free_api_key", "")
                        paid_key = eff_keys.get("gemini_paid_api_key", "")
                        free_res = ping_fn(free_key)
                        paid_res = ping_fn(paid_key)
                        valid = bool(free_res["valid"] or paid_res["valid"])
                        result = {
                            "valid": valid,
                            "provider": "gemini",
                            "zero_cost": True,
                            "using_owner_key": True,
                            "split_keys": True,
                            "free_vision_key": dict(free_res),
                            "paid_image_key": dict(paid_res),
                            "note": zero_cost_note,
                        }
                        if not valid:
                            result["error"] = (
                                free_res.get("error")
                                or paid_res.get("error")
                                or "No Gemini API key available."
                            )
                        result = _redact_secrets(result, server_secret_list)
                        handler._send_json(200 if valid else 400, result)
                        return

                unconfigured = {
                    "configured": False,
                    "valid": False,
                    "zero_cost": True,
                    "model_count": 0,
                    "flash_model": None,
                    "image_model": None,
                    "error": "Key not configured.",
                }
                handler._send_json(
                    400,
                    {
                        "valid": False,
                        "provider": "gemini",
                        "zero_cost": True,
                        "using_owner_key": False,
                        "split_keys": False,
                        "free_vision_key": dict(unconfigured),
                        "paid_image_key": dict(unconfigured),
                        "error": "No Gemini API key available. Enter a personal API key or sign in with a Paid/Admin account.",
                    },
                )
                return

            if personal_key:
                if effective_provider == "auto":
                    effective_provider = "gemini"
                result = check_fn(provider=effective_provider, api_key=personal_key)
                result["using_owner_key"] = False
                handler._send_json(200 if result.get("valid") else 400, result)
                return

            wants_owner_key = bool(body.get("use_owner_key")) or bool(
                access.get("features", {}).get("owner_ai_key")
            )
            if wants_owner_key:
                eff_keys = _resolve_effective_ai_keys({}, access, handler.headers, purpose="check")
                if eff_keys.get("using_owner_key"):
                    free_key = eff_keys.get("gemini_free_api_key", "")
                    paid_key = eff_keys.get("gemini_paid_api_key", "")

                    if provider in ("gemini", "auto") and (free_key or paid_key):
                        if free_key and paid_key:
                            free_res = check_fn(provider="gemini", api_key=free_key)
                            paid_res = check_fn(provider="gemini", api_key=paid_key)
                            tv = free_res.get("text_vision") or {}
                            ig = paid_res.get("image_gen") or {}
                            valid = bool(tv.get("ok") or ig.get("ok"))
                            result = {
                                "valid": valid,
                                "provider": "gemini",
                                "error": None if valid else (tv.get("error") or ig.get("error")),
                                "text_vision": tv,
                                "image_gen": ig,
                                "using_owner_key": True,
                                "split_keys": True,
                            }
                        elif free_key:
                            result = check_fn(provider="gemini", api_key=free_key)
                            result["using_owner_key"] = True
                            result["split_keys"] = False
                        else:
                            paid_res = check_fn(provider="gemini", api_key=paid_key)
                            ig = paid_res.get("image_gen") or {}
                            tv_err = "GEMINI_FREE_API_KEY not set — Paid key is reserved strictly for Studio Images."
                            tv = {
                                "ok": False,
                                "model": None,
                                "features": list(TEXT_VISION_FEATURES),
                                "error": tv_err,
                            }
                            valid = bool(ig.get("ok"))
                            result = {
                                "valid": valid,
                                "provider": "gemini",
                                "error": None if valid else tv_err,
                                "text_vision": tv,
                                "image_gen": ig,
                                "using_owner_key": True,
                                "split_keys": True,
                            }
                        result = _redact_secrets(result, server_secret_list)
                        handler._send_json(200 if result.get("valid") else 400, result)
                        return

                    resolved_key = ""
                    resolved_provider = provider
                    if provider == "auto":
                        for cand in ("openai", "claude"):
                            cand_key = eff_keys.get(f"{cand}_api_key", "")
                            if cand_key:
                                resolved_key = cand_key
                                resolved_provider = cand
                                break
                    elif provider in ("openai", "claude"):
                        resolved_key = eff_keys.get(f"{provider}_api_key", "")
                    if resolved_key:
                        result = check_fn(provider=resolved_provider, api_key=resolved_key)
                        result["using_owner_key"] = True
                        result = _redact_secrets(result, [resolved_key, *server_secret_list])
                        handler._send_json(200 if result.get("valid") else 400, result)
                        return

            handler._send_json(
                400,
                {
                    "valid": False,
                    "provider": provider,
                    "using_owner_key": False,
                    "text_vision": {"ok": False, "model": None, "error": "No API key available."},
                    "image_gen": {"ok": False, "model": None, "paid_tier_required": False, "unsupported_by_provider": provider == "claude", "error": "No API key available."},
                    "error": "No API key available. Enter a personal API key or sign in with a Paid/Admin account.",
                },
            )
            return

        if path == "/api/studio-photo":
            eff_keys = _resolve_effective_ai_keys(body, access, handler.headers, purpose="image")
            if eff_keys.get("quota_exceeded"):
                handler._send_json(
                    200,
                    {
                        "imageUrl": None,
                        "provider": None,
                        "quota_exceeded": True,
                        "spend_cap_exceeded": bool(eff_keys.get("spend_cap_exceeded")),
                        "warning": eff_keys.get("quota_warning"),
                        "quota": eff_keys.get("quota"),
                    },
                )
                return
            studio_fn = _resolve_server_attr("generate_studio_garment_photo", generate_studio_garment_photo)
            result = studio_fn(
                image_data=str(body.get("image_data", "")),
                side=str(body.get("side", "front")),
                item_name=str(body.get("item_name", "")),
                category=str(body.get("category", "")),
                subcategory=str(body.get("subcategory", "")),
                primary_color=str(body.get("primary_color", "")),
                extra_context=str(body.get("extra_context", "")),
                ai_provider=str(body.get("ai_provider", "")),
                image_provider=str(body.get("image_provider", "")),
                gemini_api_key=eff_keys["gemini_api_key"],
                openai_api_key=eff_keys["openai_api_key"],
                claude_api_key=eff_keys["claude_api_key"],
            )
            if eff_keys["using_owner_key"]:
                result = _redact_secrets(result, server_secret_list)
            if eff_keys["used_owner_paid_image"] and bool(result.get("imageUrl")):
                provider_used = str(result.get("provider") or result.get("imageProvider") or "gemini").strip().lower()
                spend_delta = estimate_paid_image_cost_cents(provider_used)
                quota = record_user_usage(
                    access["email"], access, images_delta=1, spend_cents_delta=spend_delta
                )
            else:
                quota = get_user_usage(access["email"], access)
            result["quota"] = quota
            handler._send_json(200, result)
            return

        if path == "/api/suggest-pieces":
            wardrobe = body.get("wardrobe") or []
            if not isinstance(wardrobe, list):
                handler._send_json(400, {"error": "Wardrobe must be a list of items."})
                return
            eff_keys = _resolve_effective_ai_keys(body, access, handler.headers, purpose="vision")
            suggest_fn = _resolve_server_attr("suggest_wardrobe_additions", suggest_wardrobe_additions)
            result = suggest_fn(
                wardrobe=wardrobe,
                goal=str(body.get("goal", "expand_style")),
                trend=str(body.get("trend", "balanced")),
                category=str(body.get("category", "all")),
                deal_pref=str(body.get("deal_pref", "any")),
                max_budget=str(body.get("max_budget", "")),
                style_note=str(body.get("style_note", "")),
                gemini_api_key=eff_keys["gemini_api_key"],
                ai_provider=str(body.get("ai_provider", "")),
                openai_api_key=eff_keys["openai_api_key"],
                claude_api_key=eff_keys["claude_api_key"],
                about_me=body.get("about_me") if isinstance(body.get("about_me"), dict) else None,
            )
            if eff_keys["using_owner_key"]:
                result = _redact_secrets(result, server_secret_list)
            result["quota"] = _apply_vision_usage_tracking(
                result, eff_keys, access, source_key="source", charge_when_no_warning=False
            )
            handler._send_json(200, result)
            return

        if path == "/api/trip-plan":
            wardrobe = body.get("wardrobe") or []
            if not isinstance(wardrobe, list):
                handler._send_json(400, {"error": "Wardrobe must be a list of items."})
                return
            occasions = body.get("occasions")
            occ_list = occasions if isinstance(occasions, list) else [str(occasions or "")]
            eff_keys = _resolve_effective_ai_keys(body, access, handler.headers, purpose="vision")
            trip_fn = _resolve_server_attr("plan_trip_packing", plan_trip_packing)
            result = trip_fn(
                wardrobe=wardrobe,
                destination=str(body.get("destination", "")),
                days=int(body.get("days", 4)),
                occasions=occ_list,
                temp_f=int(body.get("temp_f", 68)),
                condition=str(body.get("condition", "mild")),
                strategy=str(body.get("strategy", "minimalist")),
                trend=str(body.get("trend", "balanced")),
                gemini_api_key=eff_keys["gemini_api_key"],
                ai_provider=str(body.get("ai_provider", "")),
                openai_api_key=eff_keys["openai_api_key"],
                claude_api_key=eff_keys["claude_api_key"],
                about_me=body.get("about_me") if isinstance(body.get("about_me"), dict) else None,
            )
            if eff_keys["using_owner_key"]:
                result = _redact_secrets(result, server_secret_list)
            result["quota"] = _apply_vision_usage_tracking(
                result, eff_keys, access, source_key="source", charge_when_no_warning=bool(wardrobe)
            )
            handler._send_json(200, result)
            return

        if path == "/api/analyze":
            def _parse_img(raw_val: Any) -> tuple[Optional[str], str]:
                """Split a data URL or raw base64 image string into (base64_data, mime_type)."""
                s = str(raw_val or "")
                if not s:
                    return None, "image/jpeg"
                if s.startswith("data:"):
                    header, _, enc = s.partition(",")
                    m = re.match(r"data:([^;]+)", header)
                    return (enc or None), (m.group(1) if m else "image/jpeg")
                return s, "image/jpeg"

            image_b64, mime = _parse_img(body.get("image_data"))
            back_b64, back_mime = _parse_img(body.get("back_image_data"))
            raw_hexes = body.get("extracted_hexes")
            hex_list = [str(x) for x in raw_hexes] if isinstance(raw_hexes, list) else None
            existing_subcats = body.get("existing_subcategories")
            eff_keys = _resolve_effective_ai_keys(body, access, handler.headers, purpose="vision")
            analyze_fn = _resolve_server_attr("analyze_garment", analyze_garment)
            result = analyze_fn(
                image_b64=image_b64,
                mime_type=mime,
                back_image_b64=back_b64,
                back_mime_type=back_mime,
                user_category=str(body.get("user_category", "")),
                image_stats=body.get("image_stats") if isinstance(body.get("image_stats"), dict) else None,
                filename=str(body.get("filename", "")),
                hint=str(body.get("hint", "")),
                dominant_hex=str(body.get("dominant_hex", "#3F3F46")),
                secondary_hex=str(body.get("secondary_hex", "")),
                extracted_hexes=hex_list,
                existing_subcategories=existing_subcats if isinstance(existing_subcats, dict) else None,
                gemini_api_key=eff_keys["gemini_api_key"],
                ai_provider=str(body.get("ai_provider", "")),
                openai_api_key=eff_keys["openai_api_key"],
                claude_api_key=eff_keys["claude_api_key"],
            )
            if eff_keys["using_owner_key"]:
                result = _redact_secrets(result, server_secret_list)
            quota = _apply_vision_usage_tracking(
                result, eff_keys, access, source_key="ai_source", charge_when_no_warning=True
            )
            handler._send_json(200, {"analysis": result, "quota": quota})
            return

        if path == "/api/match-outfit-photo":
            image_data = str(body.get("image_data") or "").strip()
            if not image_data:
                handler._send_json(400, {"error": "Outfit photo (image_data) is required."})
                return
            wardrobe = body.get("wardrobe") or []
            if not isinstance(wardrobe, list):
                handler._send_json(400, {"error": "Wardrobe must be a list of items."})
                return
            raw_bands = body.get("color_bands")
            color_bands = raw_bands if isinstance(raw_bands, dict) else None
            eff_keys = _resolve_effective_ai_keys(body, access, handler.headers, purpose="vision")
            match_fn = _resolve_server_attr("match_outfit_photo", match_outfit_photo)
            result = match_fn(
                image_data=image_data,
                wardrobe=wardrobe,
                color_bands=color_bands,
                gemini_api_key=eff_keys["gemini_api_key"],
                ai_provider=str(body.get("ai_provider", "")),
                openai_api_key=eff_keys["openai_api_key"],
                claude_api_key=eff_keys["claude_api_key"],
            )
            if eff_keys["using_owner_key"]:
                result = _redact_secrets(result, server_secret_list)
            quota = _apply_vision_usage_tracking(
                result, eff_keys, access, source_key="source", charge_when_no_warning=False
            )
            handler._send_json(200, {**result, "quota": quota})
            return

        if path == "/api/shop-fit-check":
            image_data = str(body.get("image_data") or "").strip()
            product_url = str(body.get("product_url") or "").strip()
            raw_override = body.get("candidate_override")
            has_valid_override = isinstance(raw_override, dict) and bool(
                str(raw_override.get("category") or "").strip()
                or str(raw_override.get("name") or "").strip()
            )
            if not image_data and not has_valid_override and not product_url:
                handler._send_json(
                    400,
                    {"error": "Garment photo (image_data), product_url, or candidate_override (with category or name) is required."},
                )
                return
            raw_wardrobe = body.get("wardrobe")
            if raw_wardrobe is None:
                wardrobe = []
            elif not isinstance(raw_wardrobe, list):
                handler._send_json(400, {"error": "Wardrobe must be a list of items."})
                return
            else:
                wardrobe = raw_wardrobe

            raw_hexes = body.get("extracted_hexes")
            hex_list = [str(x) for x in raw_hexes] if isinstance(raw_hexes, list) else None
            try:
                raw_temp = body.get("temp_f")
                temp_f = int(raw_temp) if raw_temp not in (None, "") else 68
            except (TypeError, ValueError):
                temp_f = 68

            shop_fn = _resolve_server_attr("shop_fit_check", shop_fit_check)
            fetch_fn = _resolve_server_attr("fetch_product_from_url", fetch_product_from_url)
            raw_about_me = body.get("about_me") if isinstance(body.get("about_me"), dict) else None
            if has_valid_override:
                has_about_me_text = bool(_format_about_me_prompt_block(raw_about_me))
                eff_keys = (
                    _resolve_effective_ai_keys(body, access, handler.headers, purpose="vision")
                    if has_about_me_text
                    else {
                        "gemini_api_key": "",
                        "openai_api_key": "",
                        "claude_api_key": "",
                        "using_owner_key": False,
                        "used_owner_free_vision": False,
                        "quota_exceeded": False,
                    }
                )
                result = shop_fn(
                    image_data=image_data,
                    wardrobe=wardrobe,
                    user_category=str(body.get("user_category") or ""),
                    hint=str(body.get("hint") or ""),
                    filename=str(body.get("filename") or ""),
                    dominant_hex=str(body.get("dominant_hex") or "#3F3F46"),
                    secondary_hex=str(body.get("secondary_hex") or ""),
                    extracted_hexes=hex_list,
                    occasion=str(body.get("occasion") or ""),
                    temp_f=temp_f,
                    condition=str(body.get("condition") or "mild"),
                    trend=str(body.get("trend") or "balanced"),
                    candidate_override=raw_override,
                    gemini_api_key=eff_keys["gemini_api_key"],
                    ai_provider=str(body.get("ai_provider") or ""),
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                    about_me=raw_about_me,
                )
                if eff_keys["using_owner_key"]:
                    result = _redact_secrets(result, server_secret_list)
                quota = (
                    _apply_vision_usage_tracking(
                        result, eff_keys, access, source_key="ai_source", charge_when_no_warning=False
                    )
                    if has_about_me_text
                    else get_user_usage(access["email"], access)
                )
                handler._send_json(200, {**result, "quota": quota})
                return

            product_meta: Optional[Dict[str, Any]] = None
            url_warning: Optional[str] = None
            effective_image_data = image_data
            effective_hint = str(body.get("hint") or "").strip()
            raw_dom_hex = str(body.get("dominant_hex") or "").strip()
            effective_dom_hex = raw_dom_hex or "#3F3F46"

            if product_url:
                fetched = fetch_fn(product_url)
                if fetched.get("invalid_url"):
                    handler._send_json(400, {"error": fetched.get("error") or "Please enter a valid public https:// product URL."})
                    return
                if fetched.get("blocked_by_store"):
                    handler._send_json(
                        200,
                        {
                            "blocked_by_store": True,
                            "source_url": product_url,
                            "error": fetched.get("error"),
                        },
                    )
                    return

                fetched_img = str(fetched.get("image_data") or "")
                if not effective_image_data and fetched_img:
                    effective_image_data = fetched_img
                meta_hint = " ".join(
                    part
                    for part in (
                        str(fetched.get("brand") or "").strip(),
                        str(fetched.get("title") or "").strip(),
                        str(fetched.get("color") or "").strip(),
                        str(fetched.get("description") or "").strip()[:180],
                    )
                    if part
                ).strip()
                effective_hint = " ".join(p for p in (meta_hint, effective_hint) if p).strip()
                if not raw_dom_hex:
                    inferred_hex = _infer_color_hex_from_product_text(
                        str(fetched.get("color") or ""),
                        str(fetched.get("title") or ""),
                    )
                    if inferred_hex:
                        effective_dom_hex = inferred_hex
                product_meta = {
                    "url": product_url,
                    "title": str(fetched.get("title") or ""),
                    "brand": str(fetched.get("brand") or ""),
                    "price": str(fetched.get("price") or ""),
                    "image_url": str(fetched.get("image_url") or ""),
                    "image_data": fetched_img,
                }
                url_warning = fetched.get("url_warning") or None

            eff_keys = _resolve_effective_ai_keys(body, access, handler.headers, purpose="vision")
            result = shop_fn(
                image_data=effective_image_data,
                wardrobe=wardrobe,
                user_category=str(body.get("user_category") or ""),
                hint=effective_hint,
                filename=str(body.get("filename") or ""),
                dominant_hex=effective_dom_hex,
                secondary_hex=str(body.get("secondary_hex") or ""),
                extracted_hexes=hex_list,
                occasion=str(body.get("occasion") or ""),
                temp_f=temp_f,
                condition=str(body.get("condition") or "mild"),
                trend=str(body.get("trend") or "balanced"),
                candidate_override=None,
                gemini_api_key=eff_keys["gemini_api_key"],
                ai_provider=str(body.get("ai_provider") or ""),
                openai_api_key=eff_keys["openai_api_key"],
                claude_api_key=eff_keys["claude_api_key"],
                about_me=raw_about_me,
            )
            if product_meta and product_meta.get("brand") and not result.get("candidate", {}).get("brand"):
                result["candidate"]["brand"] = str(product_meta["brand"])[:50]
            if eff_keys["using_owner_key"]:
                result = _redact_secrets(result, server_secret_list)
            quota = _apply_vision_usage_tracking(
                result, eff_keys, access, source_key="ai_source", charge_when_no_warning=False
            )
            payload: Dict[str, Any] = {**result, "quota": quota}
            if product_meta is not None:
                payload["product_meta"] = product_meta
            if url_warning:
                payload["url_warning"] = url_warning
            handler._send_json(200, payload)
            return

        if path == "/api/recommend-shortlist":
            wardrobe = body.get("wardrobe") or []
            if not isinstance(wardrobe, list):
                handler._send_json(400, {"error": "Wardrobe must be a list of items."})
                return
            eff_keys = _resolve_effective_ai_keys(body, access, handler.headers, purpose="vision")
            email = str(access.get("email") or "")
            if eff_keys.get("quota_exceeded"):
                handler._send_json(
                    200,
                    {
                        "shortlist_item_ids": [],
                        "shortlist_note": "",
                        "ai_source": None,
                        "ai_catalog_count": 0,
                        "ai_catalog_mode": "",
                        "quota_exceeded": True,
                        "ai_warning": eff_keys.get("quota_warning"),
                        "quota": get_user_usage(email, access),
                    },
                )
                return
            shortlist_fn = _resolve_server_attr("shortlist_outfit_items", shortlist_outfit_items)
            raw_temp = body.get("temp_f", 68)
            try:
                safe_temp_f = int(round(float(raw_temp))) if raw_temp not in (None, "") else 68
            except (TypeError, ValueError):
                safe_temp_f = 68
            raw_limit = body.get("limit", 3)
            try:
                safe_limit = max(1, min(10, int(round(float(raw_limit))))) if raw_limit not in (None, "") else 3
            except (TypeError, ValueError):
                safe_limit = 3
            raw_max = body.get("max_items", 36)
            try:
                safe_max_items = max(6, min(36, int(round(float(raw_max))))) if raw_max not in (None, "") else 36
            except (TypeError, ValueError):
                safe_max_items = 36
            raw_excl = body.get("exclude_signatures")
            exclude_signatures = [str(s) for s in raw_excl] if isinstance(raw_excl, list) else []
            raw_excl_ids = body.get("exclude_item_ids")
            exclude_item_ids = [str(s) for s in raw_excl_ids] if isinstance(raw_excl_ids, list) else []
            raw_tf = body.get("target_formality")
            target_formality: Optional[float] = None
            if raw_tf not in (None, "") and not isinstance(raw_tf, bool):
                try:
                    parsed_tf = float(raw_tf)
                    if parsed_tf == parsed_tf and parsed_tf not in (float("inf"), float("-inf")) and parsed_tf >= 1.0:
                        target_formality = max(1.0, min(5.0, parsed_tf))
                except (TypeError, ValueError):
                    target_formality = None
            refinement_feedback = str(body.get("refinement_feedback") or "").strip()[:280]
            raw_wind = body.get("wind_mph")
            safe_wind_mph: Optional[int] = None
            if raw_wind not in (None, "") and not isinstance(raw_wind, bool):
                try:
                    wval = float(raw_wind)
                    if wval == wval and wval not in (float("inf"), float("-inf")) and wval >= 0:
                        safe_wind_mph = max(0, min(100, int(round(wval))))
                except (TypeError, ValueError):
                    safe_wind_mph = None
            raw_ref = body.get("reference_outfit")
            reference_outfit = raw_ref if isinstance(raw_ref, dict) else None
            result = shortlist_fn(
                wardrobe=wardrobe,
                occasion=str(body.get("occasion", "")),
                temp_f=safe_temp_f,
                condition=str(body.get("condition", "mild")),
                trend=str(body.get("trend", "balanced")),
                anchor_item_id=body.get("anchor_item_id") or None,
                limit=safe_limit,
                gemini_api_key=eff_keys["gemini_api_key"],
                time_of_day=str(body.get("time_of_day", "all_day")),
                ai_provider=str(body.get("ai_provider", "")),
                openai_api_key=eff_keys["openai_api_key"],
                claude_api_key=eff_keys["claude_api_key"],
                about_me=body.get("about_me") if isinstance(body.get("about_me"), dict) else None,
                exclude_signatures=exclude_signatures,
                exclude_item_ids_override=exclude_item_ids,
                target_formality=target_formality,
                refinement_feedback=refinement_feedback,
                max_items=safe_max_items,
                wind_mph=safe_wind_mph,
                reference_outfit=reference_outfit,
            )
            if eff_keys["using_owner_key"]:
                result = _redact_secrets(result, server_secret_list)
            warn = str(result.get("ai_warning") or "")
            if eff_keys.get("used_owner_free_vision") and warn and FREE_TIER_EXHAUSTED_RE.search(warn):
                result["free_tier_exhausted"] = True
                result["ai_warning"] = FREE_TIER_EXHAUSTED_MSG
                result["quota"] = record_user_usage(email, access, free_tier_hits_delta=1)
            else:
                # Turn 2 (/api/recommend) charges the single weekly scan counter to avoid double charging.
                result["quota"] = get_user_usage(email, access)
            handler._send_json(200, result)
            return

        if path == "/api/recommend":
            wardrobe = body.get("wardrobe") or []
            if not isinstance(wardrobe, list):
                handler._send_json(400, {"error": "Wardrobe must be a list of items."})
                return
            eff_keys = _resolve_effective_ai_keys(body, access, handler.headers, purpose="vision")
            rec_fn = _resolve_server_attr("recommend_outfits", recommend_outfits)
            raw_temp = body.get("temp_f", 68)
            try:
                safe_temp_f = int(round(float(raw_temp))) if raw_temp not in (None, "") else 68
            except (TypeError, ValueError):
                safe_temp_f = 68
            raw_limit = body.get("limit", 3)
            try:
                safe_limit = max(1, min(10, int(round(float(raw_limit))))) if raw_limit not in (None, "") else 3
            except (TypeError, ValueError):
                safe_limit = 3
            raw_excl = body.get("exclude_signatures")
            exclude_signatures = [str(s) for s in raw_excl] if isinstance(raw_excl, list) else []
            raw_tf = body.get("target_formality")
            target_formality: Optional[float] = None
            if raw_tf not in (None, "") and not isinstance(raw_tf, bool):
                try:
                    parsed_tf = float(raw_tf)
                    if parsed_tf == parsed_tf and parsed_tf not in (float("inf"), float("-inf")) and parsed_tf >= 1.0:
                        target_formality = max(1.0, min(5.0, parsed_tf))
                except (TypeError, ValueError):
                    target_formality = None
            refinement_feedback = str(body.get("refinement_feedback") or "").strip()[:280]
            raw_shortlist = body.get("shortlist_item_ids")
            shortlist_item_ids = [str(s) for s in raw_shortlist] if isinstance(raw_shortlist, list) else None
            raw_sheets = body.get("visual_sheets")
            visual_sheets = raw_sheets if isinstance(raw_sheets, list) else None
            raw_map = body.get("visual_item_map")
            visual_item_map = raw_map if isinstance(raw_map, (list, dict)) else None
            raw_round = body.get("visual_round", 1)
            try:
                safe_visual_round = max(1, min(2, int(round(float(raw_round))))) if raw_round not in (None, "") else 1
            except (TypeError, ValueError):
                safe_visual_round = 1
            allow_more_items = bool(body.get("allow_more_items", True))
            raw_wind = body.get("wind_mph")
            safe_wind_mph = None
            if raw_wind not in (None, "") and not isinstance(raw_wind, bool):
                try:
                    wval = float(raw_wind)
                    if wval == wval and wval not in (float("inf"), float("-inf")) and wval >= 0:
                        safe_wind_mph = max(0, min(100, int(round(wval))))
                except (TypeError, ValueError):
                    safe_wind_mph = None
            raw_ref = body.get("reference_outfit")
            reference_outfit = raw_ref if isinstance(raw_ref, dict) else None
            result = rec_fn(
                wardrobe=wardrobe,
                occasion=str(body.get("occasion", "")),
                temp_f=safe_temp_f,
                condition=str(body.get("condition", "mild")),
                trend=str(body.get("trend", "balanced")),
                anchor_item_id=body.get("anchor_item_id") or None,
                limit=safe_limit,
                gemini_api_key=eff_keys["gemini_api_key"],
                time_of_day=str(body.get("time_of_day", "all_day")),
                ai_provider=str(body.get("ai_provider", "")),
                openai_api_key=eff_keys["openai_api_key"],
                claude_api_key=eff_keys["claude_api_key"],
                about_me=body.get("about_me") if isinstance(body.get("about_me"), dict) else None,
                user_photo_data=str(body.get("user_photo_data") or ""),
                exclude_signatures=exclude_signatures,
                target_formality=target_formality,
                refinement_feedback=refinement_feedback,
                shortlist_item_ids=shortlist_item_ids,
                visual_sheets=visual_sheets,
                visual_item_map=visual_item_map,
                visual_round=safe_visual_round,
                allow_more_items=allow_more_items,
                wind_mph=safe_wind_mph,
                reference_outfit=reference_outfit,
            )
            if eff_keys["using_owner_key"]:
                result = _redact_secrets(result, server_secret_list)
            if result.get("need_more_items"):
                # Follow-up request for fresh replacement photos does not charge a second scan.
                result["quota"] = get_user_usage(access["email"], access)
            else:
                result["quota"] = _apply_vision_usage_tracking(
                    result, eff_keys, access, source_key="ai_source", charge_when_no_warning=bool(wardrobe)
                )
            handler._send_json(200, result)
            return

        if path == "/api/explore-generate":
            eff_keys = _resolve_effective_ai_keys(body, access, handler.headers, purpose="explore")
            if eff_keys.get("quota_exceeded"):
                handler._send_json(
                    429,
                    {
                        "error": eff_keys.get("quota_warning"),
                        "quota_exceeded": True,
                        "quota": eff_keys.get("quota"),
                    },
                )
                return
            try:
                explore_fn = _resolve_server_attr("generate_explore_look", generate_explore_look)
                look = explore_fn(
                    gender=str(body.get("gender", "female")),
                    category=str(body.get("category", "all")),
                    style_prompt=str(body.get("style_prompt", "")),
                    model_photo_data=str(body.get("model_photo_data", "")),
                    gemini_api_key=eff_keys["gemini_api_key"],
                    gemini_image_api_key=eff_keys["gemini_image_api_key"],
                    ai_provider=str(body.get("ai_provider", "")),
                    image_provider=str(body.get("image_provider", "")),
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                    about_me=body.get("about_me") if isinstance(body.get("about_me"), dict) else None,
                )
                if eff_keys["using_owner_key"]:
                    look = _redact_secrets(look, server_secret_list)
                if eff_keys.get("image_quota_exceeded"):
                    look["image_quota_exceeded"] = True
                    look["image_spend_cap_exceeded"] = bool(eff_keys.get("image_spend_cap_exceeded"))
                    look["image_warning"] = eff_keys.get("image_quota_warning")
                scans_delta = 1 if eff_keys["used_owner_free_vision"] else 0
                images_delta = 1 if (eff_keys["used_owner_paid_image"] and bool(look.get("imageGeneratedByUserKey"))) else 0
                spend_cents_delta = 0
                if images_delta:
                    provider_used = str(look.get("provider") or look.get("imageProvider") or "gemini").strip().lower()
                    spend_cents_delta = estimate_paid_image_cost_cents(provider_used)
                if scans_delta or images_delta or spend_cents_delta:
                    quota = record_user_usage(
                        access["email"],
                        access,
                        scans_delta=scans_delta,
                        images_delta=images_delta,
                        spend_cents_delta=spend_cents_delta,
                    )
                else:
                    quota = get_user_usage(access["email"], access)
                handler._send_json(200, {"look": look, "quota": quota})
            except ValueError as exc:
                msg = _redact_secrets(str(exc), server_secret_list)
                if eff_keys["used_owner_free_vision"] and FREE_TIER_EXHAUSTED_RE.search(msg):
                    quota = record_user_usage(access["email"], access, free_tier_hits_delta=1)
                    handler._send_json(
                        429,
                        {
                            "error": FREE_TIER_EXHAUSTED_MSG,
                            "free_tier_exhausted": True,
                            "quota": quota,
                        },
                    )
                    return
                handler._send_json(400, {"error": msg})
            return

        if path == "/api/explore-weekly":
            try:
                model_photo = str(body.get("model_photo_data", ""))
                weekly_fn = _resolve_server_attr("generate_weekly_explore_looks", generate_weekly_explore_looks)
                looks = weekly_fn(
                    gender=str(body.get("gender", "female")),
                    model_photo_data=model_photo,
                    gemini_api_key=str(body.get("gemini_api_key", "")),
                )
                if not model_photo.strip():
                    wt_file = static_dir / "weekly-trends.json"
                    wt_file.write_text(
                        json.dumps(
                            {
                                "week_key": str(body.get("week_key", "")),
                                "updated_at": "",
                                "looks": looks,
                            },
                            indent=2,
                        ),
                        encoding="utf-8",
                    )
                handler._send_json(200, {"looks": looks, "shared_on_site": not model_photo.strip()})
            except ValueError as exc:
                handler._send_json(400, {"error": str(exc)})
            return

        if path == "/api/validate-person-photo":
            eff_keys = _resolve_effective_ai_keys(body, access, handler.headers, purpose="vision")
            validate_fn = _resolve_server_attr("validate_person_photo", validate_person_photo)
            res = validate_fn(
                image_data=str(body.get("image_data", "")),
                gemini_api_key=eff_keys["gemini_api_key"],
                stats=body.get("stats") if isinstance(body.get("stats"), dict) else None,
                ai_provider=str(body.get("ai_provider", "")),
                openai_api_key=eff_keys["openai_api_key"],
                claude_api_key=eff_keys["claude_api_key"],
            )
            if eff_keys["using_owner_key"]:
                res = _redact_secrets(res, server_secret_list)
            res["quota"] = _apply_vision_usage_tracking(
                res, eff_keys, access, source_key="source", charge_when_no_warning=False
            )
            if not res.get("valid"):
                res["error"] = res.get("reason") or "Invalid person photo."
            handler._send_json(200 if res.get("valid") else 400, res)
            return

        if path == "/api/explore-tryon":
            eff_keys = _resolve_effective_ai_keys(body, access, handler.headers, purpose="image")
            if eff_keys.get("quota_exceeded"):
                usage = eff_keys.get("quota") or get_user_usage(access["email"], access)
                spend_cap = bool(eff_keys.get("spend_cap_exceeded"))
                handler._send_json(
                    429,
                    {
                        "error": eff_keys.get("quota_warning") if spend_cap else _tryon_quota_warning(usage),
                        "quota_exceeded": True,
                        "spend_cap_exceeded": spend_cap,
                        "quota": usage,
                    },
                )
                return
            try:
                trend_tryon_fn = _resolve_server_attr("generate_trend_tryon", generate_trend_tryon)
                res = trend_tryon_fn(
                    title=str(body.get("title", "")),
                    pieces=body.get("pieces") if isinstance(body.get("pieces"), list) else [],
                    model_photo_data=str(body.get("model_photo_data", "")),
                    gemini_api_key=eff_keys["gemini_api_key"],
                    ai_provider=str(body.get("ai_provider", "")),
                    image_provider=str(body.get("image_provider", "")),
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                )
                if eff_keys["using_owner_key"]:
                    res = _redact_secrets(res, server_secret_list)
                if eff_keys["used_owner_paid_image"] and bool(res.get("imageUrl")):
                    provider_used = str(res.get("provider") or res.get("imageProvider") or "gemini").strip().lower()
                    spend_delta = estimate_paid_image_cost_cents(provider_used)
                    quota = record_user_usage(
                        access["email"], access, images_delta=1, spend_cents_delta=spend_delta
                    )
                else:
                    quota = get_user_usage(access["email"], access)
                res["quota"] = quota
                handler._send_json(200, res)
            except ValueError as exc:
                msg = _redact_secrets(str(exc), server_secret_list)
                handler._send_json(400, {"error": msg})
            return

        if path == "/api/outfit-tryon":
            eff_keys = _resolve_effective_ai_keys(body, access, handler.headers, purpose="image")
            if eff_keys.get("quota_exceeded"):
                usage = eff_keys.get("quota") or get_user_usage(access["email"], access)
                spend_cap = bool(eff_keys.get("spend_cap_exceeded"))
                handler._send_json(
                    429,
                    {
                        "error": eff_keys.get("quota_warning") if spend_cap else _tryon_quota_warning(usage),
                        "quota_exceeded": True,
                        "spend_cap_exceeded": spend_cap,
                        "quota": usage,
                    },
                )
                return
            try:
                outfit_tryon_fn = _resolve_server_attr("generate_outfit_tryon", generate_outfit_tryon)
                res = outfit_tryon_fn(
                    title=str(body.get("title", "")),
                    pieces=body.get("pieces") if isinstance(body.get("pieces"), list) else [],
                    model_photo_data=str(body.get("model_photo_data", "")),
                    about_me=body.get("about_me") if isinstance(body.get("about_me"), dict) else None,
                    gemini_api_key=eff_keys["gemini_api_key"],
                    ai_provider=str(body.get("ai_provider", "")),
                    image_provider=str(body.get("image_provider", "")),
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                )
                if eff_keys["using_owner_key"]:
                    res = _redact_secrets(res, server_secret_list)
                if eff_keys["used_owner_paid_image"] and bool(res.get("imageUrl")):
                    provider_used = str(res.get("provider") or res.get("imageProvider") or "gemini").strip().lower()
                    spend_delta = estimate_paid_image_cost_cents(provider_used)
                    quota = record_user_usage(
                        access["email"], access, images_delta=1, spend_cents_delta=spend_delta
                    )
                else:
                    quota = get_user_usage(access["email"], access)
                res["quota"] = quota
                handler._send_json(200, res)
            except ValueError as exc:
                msg = _redact_secrets(str(exc), server_secret_list)
                handler._send_json(400, {"error": msg})
            return

        handler._send_json(404, {"error": "Endpoint not found."})
    except Exception as exc:
        msg = _redact_secrets(f"Server error: {exc}", server_secret_list)
        handler._send_json(500, {"error": msg})
