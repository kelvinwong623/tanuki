"""Outfit scoring, About Me profile formatting, recommendations, Explore lookbooks, and virtual try-on."""

from __future__ import annotations

import itertools
import json
import os
import re
import time
from typing import Any, Dict, List, Optional, Tuple

from app.color_utils import evaluate_palette_harmony, extract_item_colors
from app.stylist import _dispatch
from app.stylist.constants import (
    ABOUT_ME_BODY_BUILD_LABELS,
    ABOUT_ME_FACE_SHAPE_LABELS,
    ABOUT_ME_SILHOUETTE_LABELS,
    ABOUT_ME_SKIN_DEPTH_LABELS,
    ABOUT_ME_UNDERTONE_LABELS,
    CATEGORIES,
    CLAUDE_NO_IMAGE_ERROR,
    TREND_PROFILES,
)
from app.stylist.providers import (
    _call_gemini,
    _call_gemini_image,
    _parse_data_url_parts,
    _resolve_image_provider,
    _resolve_text_provider,
)


def _infer_occasion_target(occasion: str) -> Tuple[float, str, List[str]]:
    """Infer target formality score (1-5), label, and bonus style tags from occasion text.

    Args:
        occasion: Free-text occasion description (e.g. ``"office"``, ``"date night"``).

    Returns:
        A ``(target_formality, display_label, bonus_tags)`` tuple.
    """
    low = (occasion or "").lower().strip()
    if not low:
        return (2.3, "Everyday Versatile", ["casual", "everyday", "minimal"])

    mapping = [
        (("wedding", "gala", "cocktail", "black tie", "formal", "ceremony"), 4.6, "Formal / Special Event", ["formal", "elevated", "tailored"]),
        (("interview", "presentation", "client", "boardroom", "conference", "work", "office", "business"), 3.6, "Work / Smart Tailored", ["tailored", "smart", "classic", "minimal"]),
        (("date", "dinner", "gallery", "museum", "theater", "bar", "night out", "anniversary"), 3.2, "Date / Evening Out", ["elevated", "chic", "date", "tailored"]),
        (("brunch", "coffee", "lunch", "shopping", "casual", "hangout", "weekend", "walk"), 2.0, "Casual Daytime", ["casual", "everyday", "90s", "relaxed"]),
        (("gym", "workout", "run", "hike", "errand", "flight", "travel", "airport"), 1.3, "Active / Travel Comfort", ["athleisure", "sporty", "comfort", "utility", "travel"]),
        (("rain", "commute", "outdoor", "festival", "concert"), 2.1, "Outdoor / All-Weather", ["utility", "layered", "street"]),
    ]
    for keywords, target_form, label, tags in mapping:
        if any(k in low for k in keywords):
            return (target_form, label, tags)
    return (2.5, occasion.title(), ["elevated", "casual"])


def _score_weather_fit(
    items: List[Dict[str, Any]], temp_f: int, condition: str
) -> Tuple[float, List[str]]:
    """Score how well an outfit candidate handles temperature and weather conditions (0-24).

    Args:
        items: List of garment dictionaries forming a candidate outfit.
        temp_f: Ambient temperature in degrees Fahrenheit.
        condition: Weather condition label (e.g. ``"mild"``, ``"rainy"``, ``"windy"``).

    Returns:
        A ``(weather_score, applied_tips)`` tuple.
    """
    score = 16.0
    tips: List[str] = []
    cond = (condition or "mild").lower()

    has_outer = any(i["category"] == "outerwear" for i in items)
    all_weather_tags = {tag for i in items for tag in i.get("weather_tags", [])}
    all_text = " ".join(
        f"{i.get('name','')} {i.get('subcategory','')} {i.get('fabric','')}".lower()
        for i in items
    )

    in_range_count = 0
    for it in items:
        tmin = int(it.get("temp_min_f", 45))
        tmax = int(it.get("temp_max_f", 82))
        if tmin - 5 <= temp_f <= tmax + 5:
            in_range_count += 1
        elif temp_f < tmin - 12 or temp_f > tmax + 12:
            score -= 3.5
    if items:
        score += (in_range_count / len(items)) * 4.0

    if temp_f <= 58:
        if has_outer:
            score += 3.5
            tips.append(f"Thermal Layering: Outerwear included for {temp_f}°F temperatures.")
        else:
            score -= 5.0
    elif temp_f >= 78:
        if has_outer:
            score -= 5.5
        if "breathable" in all_weather_tags or any(f in all_text for f in ("linen", "cotton", "short")):
            score += 3.0
            tips.append(f"Warm-Weather Breathability: Lightweight fabrics keep {temp_f}°F comfortable.")

    if cond in ("rainy", "snowy"):
        if "waterproof" in all_weather_tags or "water-resistant" in all_weather_tags:
            score += 3.5
            tips.append(f"Weather Protection: Water-resistant piece selected for {cond} conditions.")
        elif has_outer:
            score += 1.0
        else:
            score -= 4.0
        if "sandal" in all_text or "suede" in all_text:
            score -= 5.0
    elif cond == "windy":
        if "windproof" in all_weather_tags or has_outer:
            score += 2.5
            tips.append("Wind-Ready Layer: Outer layer blocks wind chill.")
    elif cond in ("hot", "humid"):
        if "wool" in all_text or "fleece" in all_text:
            score -= 6.0
        elif "breathable" in all_weather_tags:
            score += 2.5

    return (round(max(0.0, min(24.0, score)), 1), tips)


def _score_occasion_fit(
    items: List[Dict[str, Any]], occasion: str
) -> Tuple[float, List[str]]:
    """Score formality alignment and cross-piece formality cohesion for an occasion (0-20).

    Args:
        items: List of garment dictionaries forming a candidate outfit.
        occasion: Target occasion string.

    Returns:
        A ``(occasion_score, applied_tips)`` tuple.
    """
    target_form, occ_label, occ_tags = _infer_occasion_target(occasion)
    formalities = [int(i.get("formality", 2)) for i in items]
    avg_form = sum(formalities) / len(formalities)
    form_diff = abs(avg_form - target_form)
    score = max(4.0, 15.0 - form_diff * 4.0)

    spread = max(formalities) - min(formalities)
    if spread >= 3:
        score -= 3.5
    elif spread <= 1:
        score += 2.5

    item_tags = {
        t.lower()
        for i in items
        for t in (i.get("style_tags") or [])
    }
    overlap = len(item_tags.intersection(occ_tags))
    score += min(3.0, overlap * 1.2)

    tips = [f"Occasion Fit ({occ_label}): Piece formalities align at {avg_form:.1f}/5."]
    return (round(max(0.0, min(20.0, score)), 1), tips)


def _score_proportion_texture(items: List[Dict[str, Any]]) -> Tuple[float, List[str]]:
    """Score silhouette proportion balance and fabric texture contrast (0-10).

    Args:
        items: List of garment dictionaries forming a candidate outfit.

    Returns:
        A ``(proportion_score, applied_tips)`` tuple.
    """
    score = 6.0
    tips: List[str] = []
    by_cat = {i["category"]: i for i in items}
    top = by_cat.get("tops")
    bottom = by_cat.get("bottoms")
    outer = by_cat.get("outerwear")

    if top and bottom:
        tf = str(top.get("fit", "Regular")).lower()
        bf = str(bottom.get("fit", "Regular")).lower()
        if (tf in ("relaxed", "oversized", "boxy") and bf in ("slim", "tailored", "regular", "straight")) or (
            bf in ("relaxed", "wide", "straight") and tf in ("slim", "tailored", "regular")
        ):
            score += 2.0
            tips.append("Proportion Balance: Contrasting volumes between top and bottom create an intentional silhouette.")
        elif outer and str(outer.get("fit", "")).lower() in ("tailored", "relaxed"):
            score += 1.5

    fabrics = {str(i.get("fabric", "")).lower() for i in items if i.get("fabric")}
    if len(fabrics) >= 2:
        score += 2.0
        tips.append("Texture Contrast: Mixing materials (e.g., denim, knit, leather, cotton) adds visual richness.")

    return (round(min(10.0, score), 1), tips)


def _score_trend_fit(items: List[Dict[str, Any]], trend_key: str) -> Tuple[float, List[str]]:
    """Score alignment of an outfit candidate with the selected trend profile (0-10).

    Args:
        items: List of garment dictionaries forming a candidate outfit.
        trend_key: Trend profile key from ``TREND_PROFILES``.

    Returns:
        A ``(trend_score, applied_tips)`` tuple.
    """
    profile = TREND_PROFILES.get(trend_key, TREND_PROFILES["balanced"])
    score = 4.5
    for it in items:
        c_list = extract_item_colors(it)
        cnames = " ".join(c["name"].lower() for c in c_list)
        fit = str(it.get("fit", "")).lower()
        tags = [str(t).lower() for t in (it.get("style_tags") or [])]
        if any(pc in cnames for pc in profile["preferred_colors"]):
            score += 1.0
        if fit in profile["preferred_fits"]:
            score += 0.6
        if any(pt in tags for pt in profile["preferred_tags"]):
            score += 0.8
    return (round(min(10.0, score), 1), [profile["tip"]])


def _build_swap_options(
    combo: List[Dict[str, Any]],
    by_cat: Dict[str, List[Dict[str, Any]]],
) -> Dict[str, List[Dict[str, Any]]]:
    """Build per-category alternative wardrobe items so users can swap pieces in an outfit.

    Args:
        combo: Garment items currently in the outfit.
        by_cat: Wardrobe items grouped by canonical category.

    Returns:
        Dictionary mapping each category present in ``combo`` to up to 8 swap candidates.
    """
    selected_ids = {i["id"] for i in combo}
    swaps: Dict[str, List[Dict[str, Any]]] = {}
    for it in combo:
        cat = it["category"]
        alts = [cand for cand in by_cat.get(cat, []) if cand["id"] not in selected_ids]
        swaps[cat] = [
            {
                "id": a["id"],
                "name": a["name"],
                "colors": extract_item_colors(a),
                "primary_color": a.get("primary_color", ""),
                "primary_hex": a.get("primary_hex", "#3F3F46"),
                "image_data": a.get("image_data") or a.get("image_path") or "",
            }
            for a in alts[:8]
        ]
    return swaps


def _build_scored_outfit_candidates(
    wardrobe: List[Dict[str, Any]],
    occasion: str = "",
    temp_f: int = 68,
    condition: str = "mild",
    trend: str = "balanced",
    anchor_item_id: Optional[str] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, List[Dict[str, Any]]]]:
    """Generate and rank all valid outfit combinations from a wardrobe.

    Args:
        wardrobe: List of wardrobe garment dictionaries.
        occasion: Optional occasion text.
        temp_f: Ambient temperature in degrees Fahrenheit.
        condition: Weather condition label.
        trend: Selected trend profile key.
        anchor_item_id: Optional garment ID that must appear in returned combinations.

    Returns:
        A ``(scored_candidates, items_by_category)`` tuple sorted descending by score.
    """
    by_cat: Dict[str, List[Dict[str, Any]]] = {c: [] for c in CATEGORIES}
    for item in wardrobe:
        cat = item.get("category", "tops")
        if cat in by_cat:
            by_cat[cat].append(item)

    anchor_item = next((i for i in wardrobe if i["id"] == anchor_item_id), None)

    need_outer = temp_f <= 62 or condition.lower() in ("rainy", "snowy", "windy")
    outer_choices: List[Optional[Dict[str, Any]]] = (
        by_cat["outerwear"] if (need_outer and by_cat["outerwear"]) else [None] + by_cat["outerwear"][:4]
    )
    if temp_f >= 78 and condition.lower() not in ("rainy", "windy"):
        outer_choices = [None]

    shoe_choices: List[Optional[Dict[str, Any]]] = by_cat["shoes"] if by_cat["shoes"] else [None]
    acc_choices: List[Optional[Dict[str, Any]]] = [None] + by_cat["accessories"][:3]

    candidates: List[List[Dict[str, Any]]] = []

    if by_cat["tops"] and by_cat["bottoms"]:
        tops = by_cat["tops"][:10]
        bottoms = by_cat["bottoms"][:10]
        for top, bottom, outer, shoe, acc in itertools.product(
            tops, bottoms, outer_choices[:5], shoe_choices[:5], acc_choices[:3]
        ):
            combo = [top, bottom]
            if outer:
                combo.append(outer)
            if shoe:
                combo.append(shoe)
            if acc:
                combo.append(acc)
            candidates.append(combo)

    if by_cat["dresses"]:
        for dress, outer, shoe, acc in itertools.product(
            by_cat["dresses"][:8], outer_choices[:5], shoe_choices[:5], acc_choices[:3]
        ):
            combo = [dress]
            if outer:
                combo.append(outer)
            if shoe:
                combo.append(shoe)
            if acc:
                combo.append(acc)
            candidates.append(combo)

    if not candidates:
        available_cats = [c for c in ("tops", "bottoms", "outerwear", "dresses", "shoes", "accessories") if by_cat[c]]
        if available_cats:
            pools = [by_cat[c][:4] for c in available_cats]
            for tup in itertools.product(*pools):
                candidates.append(list(tup))

    if anchor_item:
        anchored = [c for c in candidates if any(it["id"] == anchor_item["id"] for it in c)]
        if anchored:
            candidates = anchored

    scored: List[Dict[str, Any]] = []
    for combo in candidates[:1200]:
        color_res = evaluate_palette_harmony(combo)
        wx_score, wx_tips = _score_weather_fit(combo, temp_f, condition)
        occ_score, occ_tips = _score_occasion_fit(combo, occasion)
        prop_score, prop_tips = _score_proportion_texture(combo)
        trend_score, trend_tips = _score_trend_fit(combo, trend)

        total = round(color_res["score"] + wx_score + occ_score + prop_score + trend_score, 1)
        all_tips = list(dict.fromkeys(color_res["tips"] + wx_tips + prop_tips + occ_tips + trend_tips))

        scored.append(
            {
                "items": combo,
                "score": min(100.0, total),
                "breakdown": {
                    "color": color_res["score"],
                    "weather": wx_score,
                    "occasion": occ_score,
                    "proportion": prop_score,
                    "trend": trend_score,
                },
                "harmony_type": color_res["harmony_type"],
                "color_palette": color_res["colors"],
                "tips_applied": all_tips[:6],
                "item_ids": [i["id"] for i in combo],
            }
        )

    scored.sort(key=lambda x: x["score"], reverse=True)
    return scored, by_cat


def _normalize_about_me(raw: Any) -> Dict[str, Any]:
    """Normalize optional user About Me styling profile fields into validated values.

    Args:
        raw: Arbitrary user profile input (typically a dict or ``None``).

    Returns:
        Dictionary containing validated About Me fields and ``use_photo_for_stylist`` flag.
    """
    if not isinstance(raw, dict):
        return {
            "skin_depth": "",
            "skin_undertone": "",
            "face_shape": "",
            "height": "",
            "weight": "",
            "body_build": "",
            "silhouette_goal": "",
            "style_notes": "",
            "use_photo_for_stylist": True,
        }

    def _norm_enum(val: Any, allowed: Dict[str, str]) -> str:
        """Normalize an enum string if present in the allowed label mapping."""
        s = "" if val is None else str(val).strip().lower()
        return s if s in allowed else ""

    def _norm_str(val: Any, max_len: int) -> str:
        """Trim and length-cap an optional string field."""
        return "" if val is None else str(val).strip()[:max_len]

    raw_use_photo = raw.get("use_photo_for_stylist")
    use_photo = True if raw_use_photo is None else bool(raw_use_photo)
    return {
        "skin_depth": _norm_enum(raw.get("skin_depth"), ABOUT_ME_SKIN_DEPTH_LABELS),
        "skin_undertone": _norm_enum(raw.get("skin_undertone"), ABOUT_ME_UNDERTONE_LABELS),
        "face_shape": _norm_enum(raw.get("face_shape"), ABOUT_ME_FACE_SHAPE_LABELS),
        "height": _norm_str(raw.get("height"), 24),
        "weight": _norm_str(raw.get("weight"), 24),
        "body_build": _norm_enum(raw.get("body_build"), ABOUT_ME_BODY_BUILD_LABELS),
        "silhouette_goal": _norm_enum(raw.get("silhouette_goal"), ABOUT_ME_SILHOUETTE_LABELS),
        "style_notes": _norm_str(raw.get("style_notes"), 160),
        "use_photo_for_stylist": use_photo,
    }


def _about_me_profile_parts(raw: Any) -> List[str]:
    """Convert an About Me profile dictionary into human-readable ``Key: Value`` fragments.

    Args:
        raw: Raw or normalized About Me profile input.

    Returns:
        List of formatted profile attribute strings.
    """
    norm = _normalize_about_me(raw)
    parts: List[str] = []
    if norm["skin_depth"]:
        parts.append(f"Skin depth: {ABOUT_ME_SKIN_DEPTH_LABELS[norm['skin_depth']]}")
    if norm["skin_undertone"]:
        parts.append(f"Undertone: {ABOUT_ME_UNDERTONE_LABELS[norm['skin_undertone']]}")
    if norm["face_shape"]:
        parts.append(f"Face shape: {ABOUT_ME_FACE_SHAPE_LABELS[norm['face_shape']]}")
    if norm["body_build"]:
        parts.append(f"Build: {ABOUT_ME_BODY_BUILD_LABELS[norm['body_build']]}")
    if norm["height"]:
        parts.append(f"Height: {norm['height']}")
    if norm["weight"]:
        parts.append(f"Weight: {norm['weight']}")
    if norm["silhouette_goal"]:
        parts.append(f"Silhouette goal: {ABOUT_ME_SILHOUETTE_LABELS[norm['silhouette_goal']]}")
    if norm["style_notes"]:
        parts.append(f"Style notes: {norm['style_notes']}")
    return parts


def _format_about_me_prompt_block(raw: Any) -> str:
    """Format a concise, respectful About Me styling-context block for AI prompts.

    Args:
        raw: Raw or normalized About Me profile input.

    Returns:
        Prompt context sentence, or an empty string when no profile fields are set.
    """
    parts = _about_me_profile_parts(raw)
    if not parts:
        return ""
    return (
        f"User Styling Profile (About Me): {'; '.join(parts)}. "
        "Tailor recommendations constructively for flattering color harmony near the face, "
        "necklines/collars, and proportion/drape (never comment negatively on appearance)."
    )


def _parse_data_url(data_url: str) -> Optional[Tuple[str, str]]:
    """Parse a data URL (or raw base64 string) into ``(mime_type, base64_data)``.

    Args:
        data_url: Input data URL or base64 payload string.

    Returns:
        A ``(mime_type, base64_data)`` tuple, or ``None`` if empty or malformed.
    """
    s = (data_url or "").strip()
    if not s:
        return None
    if s.startswith("data:") and "," not in s:
        return None
    enc, mime = _parse_data_url_parts(s)
    if not enc:
        return None
    return mime, enc


def recommend_outfits(
    wardrobe: List[Dict[str, Any]],
    occasion: str = "",
    temp_f: int = 68,
    condition: str = "mild",
    trend: str = "balanced",
    anchor_item_id: Optional[str] = None,
    limit: int = 3,
    gemini_api_key: str = "",
    time_of_day: str = "all_day",
    ai_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
    about_me: Optional[Dict[str, Any]] = None,
    user_photo_data: str = "",
) -> Dict[str, Any]:
    """Generate ranked outfit recommendations from the user's wardrobe with optional AI styling notes.

    Evaluates color harmony, weather/temperature suitability, occasion formality,
    silhouette proportion, and current fashion trends, then optionally enriches
    top picks with editorial AI notes tailored to the user's About Me profile.

    Args:
        wardrobe: List of wardrobe garment dictionaries.
        occasion: Optional occasion text.
        temp_f: Ambient temperature in degrees Fahrenheit.
        condition: Weather condition label.
        trend: Selected trend profile key.
        anchor_item_id: Optional garment ID to anchor every recommendation around.
        limit: Maximum number of outfits to return.
        gemini_api_key: Optional Gemini API key.
        time_of_day: Time-of-day selector (``"all_day"``, ``"day"``, ``"night"``, etc.).
        ai_provider: Optional preferred AI provider.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Anthropic Claude API key.
        about_me: Optional user About Me profile dictionary.
        user_photo_data: Optional user reference photo data URL for vision-assisted styling notes.

    Returns:
        Dictionary containing ``outfits``, ``missing_categories``, ``trend_info``,
        ``about_me_applied``, ``used_profile_photo_vision``, and optional ``ai_source``/``ai_warning``.
    """
    if not wardrobe:
        return {
            "outfits": [],
            "missing_categories": list(CATEGORIES),
            "trend_info": TREND_PROFILES.get(trend, TREND_PROFILES["balanced"]),
            "about_me_applied": False,
            "used_profile_photo_vision": False,
        }

    tod_labels = {
        "all_day": "All Day",
        "day": "Daytime",
        "night": "Nighttime",
        "morning": "Morning",
        "afternoon": "Afternoon",
        "evening": "Evening",
    }
    tod_key = (time_of_day or "all_day").strip().lower()
    tod_label = tod_labels.get(tod_key, "All Day")
    effective_occasion = occasion
    if not effective_occasion and tod_key in ("night", "evening"):
        effective_occasion = "Evening / Night Out"

    scored, by_cat = _build_scored_outfit_candidates(
        wardrobe,
        occasion=effective_occasion,
        temp_f=temp_f,
        condition=condition,
        trend=trend,
        anchor_item_id=anchor_item_id,
    )

    picked: List[Dict[str, Any]] = []
    seen_cores = set()
    for entry in scored:
        core_ids = tuple(
            sorted(
                i["id"]
                for i in entry["items"]
                if i["category"] in ("tops", "bottoms", "dresses")
            )
        )
        if core_ids in seen_cores and len(scored) > limit * 2:
            continue
        seen_cores.add(core_ids)
        entry["swap_options"] = _build_swap_options(entry["items"], by_cat)
        picked.append(entry)
        if len(picked) >= limit:
            break

    if len(picked) < limit:
        picked_sigs = {tuple(p["item_ids"]) for p in picked}
        for entry in scored:
            sig = tuple(entry["item_ids"])
            if sig not in picked_sigs:
                entry["swap_options"] = _build_swap_options(entry["items"], by_cat)
                picked.append(entry)
                picked_sigs.add(sig)
            if len(picked) >= limit:
                break

    normalized_about = _normalize_about_me(about_me)
    about_me_text = _format_about_me_prompt_block(normalized_about)
    parsed_user_photo = _parse_data_url(user_photo_data) if normalized_about["use_photo_for_stylist"] is not False else None
    provider, api_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    has_photo_vision = bool(
        api_key
        and picked
        and parsed_user_photo
        and parsed_user_photo[1]
        and normalized_about["use_photo_for_stylist"] is not False
    )
    ai_warning: Optional[str] = None
    ai_source_used: Optional[str] = None
    if api_key and picked:
        summary_payload = [
            {
                "index": idx,
                "pieces": [
                    f"{i['name']} ({', '.join(p for p in (i.get('primary_color'), i.get('fabric'), i.get('fit')) if p)})"
                    for i in o["items"]
                ],
                "harmony": o["harmony_type"],
            }
            for idx, o in enumerate(picked)
        ]
        prompt = (
            "You are a modern personal fashion stylist. Write one crisp, practical 2-sentence styling insight "
            f"for each outfit below tailored to: Occasion='{effective_occasion or 'Everyday'}', TimeOfDay='{tod_label}', Temp={temp_f}F, "
            f"Weather={condition}, Trend='{TREND_PROFILES.get(trend, TREND_PROFILES['balanced'])['label']}'.\n"
            + (f"{about_me_text}\n" if about_me_text else "")
            + (
                "An optional reference photo of the user is attached — use it strictly as constructive visual context "
                "for flattering skin-tone harmony, collar/neckline balance, and silhouette/drape advice in each note "
                "(never comment negatively on appearance).\n"
                if has_photo_vision
                else ""
            )
            + f"Outfits: {json.dumps(summary_payload)}\n"
            'Return ONLY JSON: {"notes": ["note 0", "note 1", "note 2"]}'
        )
        if has_photo_vision and parsed_user_photo is not None:
            photo_mime, photo_b64 = parsed_user_photo
            ai_notes, ai_err = _dispatch.call_ai_with_error(
                provider,
                api_key,
                prompt,
                image_b64=photo_b64,
                mime_type=photo_mime,
                timeout=18,
            )
        else:
            ai_notes, ai_err = _dispatch.call_ai_with_error(provider, api_key, prompt, timeout=14)
        if ai_notes and isinstance(ai_notes.get("notes"), list):
            ai_source_used = provider
            for idx, note in enumerate(ai_notes["notes"][: len(picked)]):
                if isinstance(note, str) and note.strip():
                    picked[idx]["stylist_note"] = note.strip()
        elif ai_err:
            ai_warning = ai_err

    for idx, o in enumerate(picked):
        if not o.get("stylist_note"):
            pieces_str = " + ".join(i["name"] for i in o["items"][:3])
            o["stylist_note"] = (
                f"{o['harmony_type']}: {pieces_str} balances color, {tod_label.lower()} {temp_f}°F comfort, "
                f"and {TREND_PROFILES.get(trend, TREND_PROFILES['balanced'])['label']} proportions."
            )
        o["rank"] = idx + 1

    missing = [c for c in ("tops", "bottoms", "shoes") if not by_cat[c] and not by_cat["dresses"]]
    out_res: Dict[str, Any] = {
        "outfits": picked,
        "missing_categories": missing,
        "trend_info": TREND_PROFILES.get(trend, TREND_PROFILES["balanced"]),
        "about_me_applied": bool(about_me_text or has_photo_vision),
        "used_profile_photo_vision": bool(has_photo_vision and ai_source_used),
    }
    if ai_source_used:
        out_res["ai_source"] = ai_source_used
    if ai_warning:
        out_res["ai_warning"] = ai_warning
    return out_res


def generate_explore_look(
    gender: str = "female",
    category: str = "all",
    style_prompt: str = "",
    model_photo_data: str = "",
    gemini_api_key: str = "",
    ai_provider: str = "",
    image_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
    gemini_image_api_key: Optional[str] = None,
    about_me: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Generate a new Explore lookbook concept and optional AI editorial photograph.

    Args:
        gender: Target model presentation (``"female"`` or ``"male"``).
        category: Optional aesthetic filter (``"all"``, ``"minimal"``, ``"casual"``, ``"editorial"``, ``"utility"``).
        style_prompt: Optional free-text inspiration prompt.
        model_photo_data: Optional reference person photo data URL.
        gemini_api_key: Optional Gemini text/vision API key.
        ai_provider: Optional preferred text provider.
        image_provider: Optional preferred image provider.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Anthropic Claude API key.
        gemini_image_api_key: Optional split Paid Gemini image key (overrides ``gemini_api_key`` for image calls when not ``None``).
        about_me: Optional user About Me profile dictionary.

    Returns:
        Explore lookbook card dictionary with pieces, palette, explanation, and image metadata.
    """
    txt_provider, txt_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    if not txt_key:
        raise ValueError("Add a Gemini, ChatGPT (OpenAI), or Claude API key in Settings to generate new AI Explore looks.")

    clean_gender = "male" if gender == "male" else "female"
    trend_keys = list(TREND_PROFILES.keys())
    about_parts = _about_me_profile_parts(about_me)
    about_me_text = _format_about_me_prompt_block(about_me)
    prompt = (
        f"You are an editorial fashion director. Invent ONE fresh, cohesive outfit lookbook concept for a {clean_gender} model"
        + (f' inspired by "{style_prompt}"' if style_prompt else "")
        + (f' in the "{category}" aesthetic' if category and category != "all" else "")
        + f".\nUse one of these trendKey values: {', '.join(trend_keys)}.\n"
        + (f"{about_me_text}\n" if about_me_text else "")
        + "Return ONLY valid JSON with keys: title, category (minimal|casual|editorial|utility), trendKey, occasion, "
        "weatherLabel, pieces (list of 4 objects with slot, type, name, colorName, hex), "
        "palette (list of 3 objects with name, hex, pct summing to 100), "
        "explanation (object with aesthetic, proportion, colorTheory)."
    )
    concept, concept_err = _dispatch.call_ai_with_error(txt_provider, txt_key, prompt, timeout=18)
    if not concept or not concept.get("title"):
        raise ValueError(concept_err or "Could not generate lookbook concept. Please check your AI API key in Settings.")

    trend_key = concept.get("trendKey") if concept.get("trendKey") in TREND_PROFILES else "balanced"
    pieces = concept.get("pieces") if isinstance(concept.get("pieces"), list) else []
    pieces_desc = ", ".join(f"{p.get('colorName', '')} {p.get('name', '')}".strip() for p in pieces if isinstance(p, dict))
    has_ref = bool((model_photo_data or "").strip())
    about_img_cue = (
        f" Keep flattering fit, drape, and color harmony without overriding likeness ({'; '.join(about_parts)})."
        if about_parts
        else ""
    )
    img_prompt = (
        f"Using the person in the provided reference photo as the model (preserving their face, likeness, hair, and build), "
        f"generate a full-body editorial fashion lookbook photograph of this exact person wearing: {pieces_desc}."
        f"{about_img_cue} "
        "Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks."
        if has_ref
        else (
            f"Full-body editorial fashion lookbook photograph of a stylish {clean_gender} model wearing: {pieces_desc}."
            f"{about_img_cue} "
            "Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks."
        )
    )
    eff_img_gemini_key = gemini_api_key if gemini_image_api_key is None else gemini_image_api_key
    img_provider, img_key = _resolve_image_provider(
        image_provider=image_provider,
        ai_provider=ai_provider,
        gemini_api_key=eff_img_gemini_key,
        openai_api_key=openai_api_key,
    )
    if img_key:
        generated_image, _img_model, img_err = _dispatch.call_ai_image_detailed(
            img_provider, img_key, img_prompt, model_photo_data, timeout=45
        )
    else:
        generated_image = None
        img_err = (
            CLAUDE_NO_IMAGE_ERROR
            if txt_provider == "claude"
            else "Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate custom lookbook photos."
        )
    fallback_slug = (
        "editorial-balanced"
        if trend_key == "balanced"
        else ("90s-heritage" if trend_key == "90s-relaxed" else trend_key)
    )

    res: Dict[str, Any] = {
        "id": f"exp-ai-{int(time.time() * 1000)}",
        "title": str(concept.get("title")),
        "category": concept.get("category") if concept.get("category") in ("minimal", "casual", "editorial", "utility") else "editorial",
        "trendKey": trend_key,
        "trendLabel": TREND_PROFILES[trend_key]["label"],
        "occasion": str(concept.get("occasion") or "Everyday Editorial"),
        "weatherLabel": str(concept.get("weatherLabel") or "Mild (64°F)"),
        "pieces": pieces[:4],
        "palette": (concept.get("palette") or [])[:3],
        "explanation": concept.get("explanation") or {
            "aesthetic": TREND_PROFILES[trend_key]["description"],
            "proportion": TREND_PROFILES[trend_key]["tip"],
            "colorTheory": "Balanced 60-30-10 neutral and accent harmony.",
        },
        "imageUrl": generated_image or f"/explore/{clean_gender}/{fallback_slug}.jpg",
        "imageGeneratedByUserKey": bool(generated_image),
        "conceptProvider": txt_provider,
        "imageProvider": img_provider if generated_image else None,
    }
    if not generated_image and img_err:
        res["image_warning"] = img_err
    return res


def generate_weekly_explore_looks(
    gender: str = "female",
    model_photo_data: str = "",
    gemini_api_key: str = "",
) -> List[Dict[str, Any]]:
    """Generate 10 weekly fashion trend looks using Gemini.

    Without a user photo, uses the owner's ``GEMINI_API_KEY`` so visitor quota is not spent.
    When a user supplies their own photo, strictly requires the user's own Gemini API key.

    Args:
        gender: Target model presentation (``"female"`` or ``"male"``).
        model_photo_data: Optional personal reference photo data URL.
        gemini_api_key: Optional user-supplied Gemini API key.

    Returns:
        List of up to 10 Explore lookbook card dictionaries.
    """
    has_user_photo = bool((model_photo_data or "").strip())
    api_key = (
        (gemini_api_key or "").strip()
        if has_user_photo
        else (os.environ.get("GEMINI_API_KEY", "") or gemini_api_key or "").strip()
    )
    if not api_key:
        raise ValueError(
            "Add your own free Gemini API key in Settings to generate AI lookbook images with your own photo."
            if has_user_photo
            else "Website owner GEMINI_API_KEY is not configured yet for live weekly AI generation."
        )

    clean_gender = "male" if gender == "male" else "female"
    trend_keys = list(TREND_PROFILES.keys())
    prompt = (
        f"You are an editorial fashion director curating 10 fresh, distinct weekly fashion trend looks for a {clean_gender} model.\n"
        f"Distribute across categories (minimal, casual, editorial, utility) and use trendKey values from: {', '.join(trend_keys)}.\n"
        'Return ONLY valid JSON: {"looks": [ ...10 objects, each with title, category, trendKey, occasion, weatherLabel, '
        "pieces (4 items with slot, type, name, colorName, hex), palette (3 items with name, hex, pct summing to 100), "
        "explanation (object with aesthetic, proportion, colorTheory) ]}"
    )
    res = _call_gemini(api_key, prompt, timeout=25)
    raw_looks = res.get("looks")[:10] if res and isinstance(res.get("looks"), list) else []
    if not raw_looks:
        raise ValueError("Could not generate weekly trends. Please verify your Gemini API key in Settings.")

    looks: List[Dict[str, Any]] = []
    for i, c in enumerate(raw_looks):
        if not isinstance(c, dict):
            continue
        trend_key = c.get("trendKey") if c.get("trendKey") in TREND_PROFILES else "balanced"
        fallback_slug = (
            "editorial-balanced"
            if trend_key == "balanced"
            else ("90s-heritage" if trend_key == "90s-relaxed" else trend_key)
        )
        pieces = c.get("pieces")[:4] if isinstance(c.get("pieces"), list) else []
        pieces_desc = ", ".join(f"{p.get('colorName', '')} {p.get('name', '')}".strip() for p in pieces if isinstance(p, dict))
        generated_image = None
        if i < 4:
            has_ref = bool((model_photo_data or "").strip())
            img_prompt = (
                f"Using the person in the provided reference photo as the model (preserving their face, likeness, hair, and build), "
                f"generate a full-body editorial fashion lookbook photograph of this exact person wearing: {pieces_desc}. "
                "Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks."
                if has_ref
                else (
                    f"Full-body editorial fashion lookbook photograph of a stylish {clean_gender} model wearing: {pieces_desc}. "
                    "Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks."
                )
            )
            generated_image = _call_gemini_image(api_key, img_prompt, model_photo_data)

        looks.append(
            {
                "id": f"exp-wk-{int(time.time() * 1000)}-{i}",
                "title": str(c.get("title") or f"Weekly Trend #{i + 1}"),
                "category": c.get("category") if c.get("category") in ("minimal", "casual", "editorial", "utility") else "editorial",
                "trendKey": trend_key,
                "trendLabel": TREND_PROFILES[trend_key]["label"],
                "occasion": str(c.get("occasion") or "Everyday Editorial"),
                "weatherLabel": str(c.get("weatherLabel") or "Mild (64°F)"),
                "pieces": pieces,
                "palette": (c.get("palette") or [])[:3],
                "explanation": c.get("explanation") or {
                    "aesthetic": TREND_PROFILES[trend_key]["description"],
                    "proportion": TREND_PROFILES[trend_key]["tip"],
                    "colorTheory": "Balanced 60-30-10 neutral and accent harmony.",
                },
                "imageUrl": generated_image or f"/explore/{clean_gender}/{fallback_slug}.jpg",
                "imageGeneratedByUserKey": bool(generated_image),
            }
        )
    return looks


def validate_person_photo(
    image_data: str = "",
    gemini_api_key: str = "",
    stats: Optional[Dict[str, Any]] = None,
    ai_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, Any]:
    """Verify that an uploaded reference photo clearly contains a usable person.

    Args:
        image_data: Data URL or base64-encoded image string.
        gemini_api_key: Optional Gemini API key.
        stats: Optional client-computed image dimension/color/skin-ratio stats for local fallback.
        ai_provider: Optional preferred AI provider.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Anthropic Claude API key.

    Returns:
        Dictionary containing ``valid`` bool, ``reason``, and optional ``source``.
    """
    raw = (image_data or "").strip()
    if not raw:
        return {"valid": False, "reason": "Invalid or empty image file."}
    mime = "image/jpeg"
    b64 = raw
    if raw.startswith("data:") and "," in raw:
        header, b64 = raw.split(",", 1)
        m = re.search(r"data:([^;]+)", header)
        if m:
            mime = m.group(1)
    if not b64:
        return {"valid": False, "reason": "Invalid or empty image file."}

    provider, api_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    if api_key:
        prompt = (
            "Inspect this image. Determine if it clearly shows a real or illustrated PERSON (human) "
            "whose face/body can be used as a fashion model reference to generate an outfit lookbook photo.\n"
            'Return ONLY JSON: {"is_person": true/false, "usable": true/false, "reason": "short 1-sentence explanation"}'
        )
        res, _err = _dispatch.call_ai_with_error(provider, api_key, prompt, image_b64=b64, mime_type=mime, timeout=15)
        if res is not None:
            ok = bool(res.get("is_person") and res.get("usable"))
            return {
                "valid": ok,
                "source": provider,
                "reason": "Person verified for trend try-on."
                if ok
                else str(res.get("reason") or "No clear person detected in this photo. Please upload a photo of a person."),
            }

    if isinstance(stats, dict):
        w = int(stats.get("width") or 0)
        h = int(stats.get("height") or 0)
        unique_buckets = int(stats.get("uniqueBuckets") or 0)
        skin_ratio = float(stats.get("skinRatio") or 0)
        if w < 150 or h < 150:
            return {"valid": False, "source": "local", "reason": "Photo is too small. Please upload a clearer photo of a person (at least 150×150)."}
        if unique_buckets < 12:
            return {"valid": False, "source": "local", "reason": "This looks like a flat or blank graphic rather than a photo of a person."}
        if skin_ratio < 0.015:
            return {"valid": False, "source": "local", "reason": "Could not detect a person in this photo. Please upload a clear photo of a person."}

    return {"valid": True, "source": "local", "reason": "Photo looks valid for trend try-on."}


def generate_trend_tryon(
    title: str = "",
    pieces: Optional[List[Dict[str, Any]]] = None,
    model_photo_data: str = "",
    gemini_api_key: str = "",
    ai_provider: str = "",
    image_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, str]:
    """Generate a single weekly trend lookbook photograph wearing the trend on the user's photo.

    Args:
        title: Trend look title.
        pieces: List of garment piece dictionaries describing the trend outfit.
        model_photo_data: Reference person photo data URL.
        gemini_api_key: Optional Paid Gemini API key.
        ai_provider: Optional general AI provider preference.
        image_provider: Optional explicit image provider preference.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Claude API key (triggers unsupported-provider error if sole key).

    Returns:
        Dictionary with ``imageUrl`` and ``provider``.
    """
    img_provider, img_key = _resolve_image_provider(
        image_provider=image_provider,
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
    )
    if not img_key:
        if (claude_api_key or "").strip():
            raise ValueError(CLAUDE_NO_IMAGE_ERROR)
        raise ValueError("Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate a try-on image with your photo.")
    if not (model_photo_data or "").strip():
        raise ValueError("Upload a photo of a person first using '+ My Model Photo'.")
    pieces_desc = ", ".join(
        f"{p.get('colorName', '')} {p.get('name', '')}".strip()
        for p in (pieces or [])
        if isinstance(p, dict)
    )
    prompt = (
        f"Using the person in the provided reference photo as the model (preserving their face, likeness, hair, and build), "
        f'generate a full-body editorial fashion lookbook photograph of this exact person wearing the "{title}" outfit: {pieces_desc}. '
        "Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks."
    )
    img, _model, img_err = _dispatch.call_ai_image_detailed(img_provider, img_key, prompt, model_photo_data, timeout=45)
    if not img:
        raise ValueError(img_err or "Could not generate try-on image with your API key. Make sure your key has image generation enabled.")
    return {"imageUrl": img, "provider": img_provider}


def _format_tryon_piece(piece: Dict[str, Any]) -> str:
    """Format a wardrobe or trend piece dictionary into a concise try-on prompt descriptor.

    Args:
        piece: Garment piece dictionary.

    Returns:
        Compact descriptive phrase including non-redundant color, fit, fabric, name, and category.
    """
    name = str(piece.get("name") or "").strip()
    color = str(piece.get("primary_color") or piece.get("colorName") or "").strip()
    fit = str(piece.get("fit") or "").strip()
    fabric = str(piece.get("fabric") or "").strip()
    cat = str(piece.get("subcategory") or piece.get("category") or piece.get("slot") or "").strip()
    name_low = name.lower()
    head_parts: List[str] = []
    for part in (color, fit, fabric):
        if part and part.lower() not in name_low:
            head_parts.append(part)
    if name:
        head_parts.append(name)
    desc = " ".join(head_parts).strip()
    if cat:
        return f"{desc} ({cat})" if desc else cat
    return desc


def generate_outfit_tryon(
    title: str = "",
    pieces: Optional[List[Dict[str, Any]]] = None,
    model_photo_data: str = "",
    about_me: Optional[Dict[str, Any]] = None,
    gemini_api_key: str = "",
    ai_provider: str = "",
    image_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, str]:
    """Generate a full-body virtual try-on photograph wearing a recommended outfit.

    Args:
        title: Optional outfit title.
        pieces: List of garment dictionaries composing the outfit.
        model_photo_data: Reference person photo data URL.
        about_me: Optional user About Me profile dictionary for fit/proportion cues.
        gemini_api_key: Optional Paid Gemini API key.
        ai_provider: Optional general AI provider preference.
        image_provider: Optional explicit image provider preference.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Claude API key (triggers unsupported-provider error if sole key).

    Returns:
        Dictionary with ``imageUrl`` and ``provider``.
    """
    img_provider, img_key = _resolve_image_provider(
        image_provider=image_provider,
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
    )
    if not img_key:
        if (claude_api_key or "").strip():
            raise ValueError(CLAUDE_NO_IMAGE_ERROR)
        raise ValueError("Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate a try-on image with your photo.")
    if not (model_photo_data or "").strip():
        raise ValueError("Upload a photo of yourself first in Settings → About Me (or '+ My Model Photo' in Explore).")
    pieces_desc = ", ".join(
        desc
        for desc in (_format_tryon_piece(p) for p in (pieces or []) if isinstance(p, dict))
        if desc
    )
    about_parts = _about_me_profile_parts(about_me)
    about_cue = (
        f" Flattering fit & proportion guidance (never alter likeness or skin tone): {'; '.join(about_parts)}."
        if about_parts
        else ""
    )
    clean_title = (title or "").strip()
    title_clause = f' ("{clean_title}")' if clean_title else ""
    prompt = (
        "Using the person in the provided reference photo as the model "
        "(preserving their exact face, likeness, skin tone, hair, and natural build), "
        f"generate a full-body editorial fashion photograph of this exact person wearing the following outfit{title_clause}: "
        f"{pieces_desc}.{about_cue} "
        "Minimalist clean studio/architectural background, natural soft lighting, crisp garment drape and fabric accuracy, sharp focus, no text or watermarks."
    )
    img, _model, img_err = _dispatch.call_ai_image_detailed(img_provider, img_key, prompt, model_photo_data, timeout=45)
    if not img:
        raise ValueError(img_err or "Could not generate try-on image with your API key. Make sure your key has image generation enabled.")
    return {"imageUrl": img, "provider": img_provider}
