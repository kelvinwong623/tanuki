"""Prospective store garment fit checks and SSRF-guarded product URL metadata extraction."""

from __future__ import annotations

import base64
import html as html_lib
import ipaddress
import json
import math
import re
import socket
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

from app.color_utils import FASHION_COLORS, nearest_fashion_color, normalize_color_list
from app.stylist import _dispatch
from app.stylist.constants import (
    BLOCKED_BY_STORE_MSG,
    BOT_GATE_RE,
    CATEGORIES,
    DEFAULT_SUBCATEGORIES,
    IMAGE_FETCH_FALLBACK_WARNING,
    INVALID_PRODUCT_URL_MSG,
    PRODUCT_FETCH_TIMEOUT_SEC,
    PRODUCT_FETCH_USER_AGENT,
    PRODUCT_HTML_MAX_BYTES,
    PRODUCT_IMAGE_MAX_BYTES,
    PRODUCT_MAX_REDIRECTS,
    SHOP_CANDIDATE_ID,
    UNREADABLE_PRODUCT_MSG,
    _CGNAT_NET,
    _RETAIL_COLOR_SYNONYMS,
)
from app.stylist.garment import _local_smart_scan, _normalize_garment_fields, analyze_garment
from app.stylist.outfits import _format_about_me_prompt_block, recommend_outfits
from app.stylist.planning import _normalize_hex_str, _rgb_distance
from app.stylist.providers import _parse_data_url_parts, _resolve_text_provider


def _round_half_up(val: float) -> int:
    """Round a non-negative floating-point value to the nearest integer (half-up).

    Args:
        val: Numeric score value.

    Returns:
        Integer rounded with 0.5 rounding up.
    """
    return int(math.floor(val + 0.5))


def _resolve_color_hex_from_name(color_name: str) -> str:
    """Look up a canonical hex color code from ``FASHION_COLORS`` by exact or substring name.

    Args:
        color_name: Color name string (e.g. ``"Navy"``, ``"Espresso"``).

    Returns:
        Uppercase ``#RRGGBB`` string, or ``""`` when no match exists.
    """
    low = (color_name or "").strip().lower()
    if not low:
        return ""
    for name, hx, _ut, _neu in FASHION_COLORS:
        if name.lower() == low:
            return hx.upper()
    for name, hx, _ut, _neu in FASHION_COLORS:
        nl = name.lower()
        if low in nl or nl in low:
            return hx.upper()
    return ""


def _get_item_primary_hex(item: Dict[str, Any]) -> str:
    """Extract the normalized primary hex color of a wardrobe item dictionary.

    Args:
        item: Wardrobe garment dictionary.

    Returns:
        Canonical ``#RRGGBB`` color string (defaults to ``"#3F3F46"``).
    """
    raw_colors = item.get("colors")
    if isinstance(raw_colors, list) and raw_colors:
        first = raw_colors[0]
        hx = _normalize_hex_str(first.get("hex") if isinstance(first, dict) else first)
        if hx:
            return hx
    return (
        _normalize_hex_str(item.get("primary_hex"))
        or _normalize_hex_str(item.get("color_hex"))
        or "#3F3F46"
    )


def _format_shop_candidate(normalized: Dict[str, Any]) -> Dict[str, Any]:
    """Wrap a normalized garment dictionary into a shop-check candidate payload.

    Args:
        normalized: Normalized garment dictionary.

    Returns:
        Candidate dictionary stamped with ``SHOP_CANDIDATE_ID`` and ``is_shop_candidate=True``.
    """
    primary_hex = _normalize_hex_str(normalized.get("primary_hex") or normalized.get("color_hex")) or "#3F3F46"
    return {
        "id": SHOP_CANDIDATE_ID,
        "is_shop_candidate": True,
        "name": str(normalized.get("name") or "Shop Piece"),
        "brand": str(normalized.get("brand") or ""),
        "category": str(normalized.get("category") or "tops"),
        "subcategory": str(normalized.get("subcategory") or ""),
        "primary_color": str(normalized.get("primary_color") or nearest_fashion_color(primary_hex)["name"]),
        "primary_hex": primary_hex,
        "color_hex": primary_hex,
        "colors": normalized.get("colors") or normalize_color_list(None, fallback_hex=primary_hex),
        "fabric": str(normalized.get("fabric") or "Cotton"),
        "pattern": str(normalized.get("pattern") or "Solid"),
        "fit": str(normalized.get("fit") or ""),
        "formality": int(normalized.get("formality") or 2),
        "seasons": list(normalized.get("seasons") or ["spring", "fall"]),
        "temp_min_f": int(normalized.get("temp_min_f") if normalized.get("temp_min_f") is not None else 50),
        "temp_max_f": int(normalized.get("temp_max_f") if normalized.get("temp_max_f") is not None else 78),
        "weather_tags": list(normalized.get("weather_tags") or []),
        "style_tags": list(normalized.get("style_tags") or []),
        "notes": str(normalized.get("notes") or ""),
    }


def _build_shop_candidate_from_override(
    override: Dict[str, Any],
    fallback_hex: str = "#3F3F46",
    user_category: str = "",
    hint: str = "",
    filename: str = "",
    secondary_hex: str = "",
    extracted_hexes: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Construct a complete shop candidate from user-edited override fields and local defaults.

    Args:
        override: User-supplied candidate override dictionary.
        fallback_hex: Fallback primary hex color.
        user_category: Optional category hint.
        hint: Optional text hint.
        filename: Optional original filename.
        secondary_hex: Optional secondary hex color.
        extracted_hexes: Optional list of extracted hex colors.

    Returns:
        Formatted shop candidate garment dictionary.
    """
    raw_colors = override.get("colors") if isinstance(override.get("colors"), list) else []
    first_list_hex = ""
    if raw_colors:
        first_entry = raw_colors[0]
        first_list_hex = _normalize_hex_str(first_entry.get("hex") if isinstance(first_entry, dict) else first_entry)

    c_hex = _normalize_hex_str(override.get("color_hex"))
    p_hex = _normalize_hex_str(override.get("primary_hex"))
    if c_hex and p_hex and c_hex != p_hex:
        explicit_hex = p_hex if (first_list_hex and c_hex == first_list_hex) else c_hex
    else:
        explicit_hex = c_hex or p_hex

    fb_hex = _normalize_hex_str(fallback_hex) or "#3F3F46"
    if explicit_hex:
        merged_colors: Any = [explicit_hex]
        for entry in raw_colors[1:]:
            hx = _normalize_hex_str(entry.get("hex") if isinstance(entry, dict) else entry)
            if hx and hx != explicit_hex:
                merged_colors.append(hx)
        primary_hex_in = explicit_hex
    elif first_list_hex:
        merged_colors = raw_colors
        primary_hex_in = first_list_hex
    else:
        named_hex = _resolve_color_hex_from_name(str(override.get("primary_color") or ""))
        primary_hex_in = named_hex or fb_hex
        merged_colors = None

    raw_name = str(override.get("name") or "").strip()
    raw_subcat = str(override.get("subcategory") or "").strip()
    raw_cat = str(override.get("category") or user_category or "").strip().lower()

    local_defaults = _local_smart_scan(
        filename=filename,
        hint=" ".join(p for p in (raw_name, raw_subcat, hint) if p),
        dominant_hex=primary_hex_in,
        secondary_hex=secondary_hex,
        extracted_hexes=extracted_hexes,
    )
    if raw_cat:
        target_cat = _normalize_garment_fields({"category": raw_cat}, fallback_hex=primary_hex_in)["category"]
    else:
        target_cat = local_defaults["category"]
    use_local = local_defaults["category"] == target_cat

    merged: Dict[str, Any] = {
        "name": raw_name,
        "brand": str(override.get("brand") or "").strip(),
        "category": target_cat,
        "subcategory": raw_subcat or (local_defaults["subcategory"] if use_local else ""),
        "primary_hex": primary_hex_in,
        "colors": merged_colors,
        "fabric": str(override.get("fabric") or "").strip() or (local_defaults["fabric"] if use_local else ""),
        "pattern": str(override.get("pattern") or "").strip() or (local_defaults["pattern"] if use_local else "Solid"),
        "fit": override.get("fit") if override.get("fit") not in (None, "") else (local_defaults["fit"] if use_local else "Regular"),
        "formality": override.get("formality") if override.get("formality") not in (None, "") else (local_defaults["formality"] if use_local else 2),
        "seasons": override.get("seasons") if override.get("seasons") else (local_defaults["seasons"] if use_local else ["spring", "summer", "fall"]),
        "temp_min_f": override.get("temp_min_f") if override.get("temp_min_f") not in (None, "") else (local_defaults["temp_min_f"] if use_local else 50),
        "temp_max_f": override.get("temp_max_f") if override.get("temp_max_f") not in (None, "") else (local_defaults["temp_max_f"] if use_local else 78),
        "weather_tags": override.get("weather_tags") if override.get("weather_tags") is not None else (local_defaults["weather_tags"] if use_local else []),
        "style_tags": override.get("style_tags") if override.get("style_tags") is not None else (local_defaults["style_tags"] if use_local else []),
        "notes": str(override.get("notes") or "").strip(),
    }
    normalized = _normalize_garment_fields(merged, fallback_hex=primary_hex_in)
    return _format_shop_candidate(normalized)


def _find_similar_owned_items(
    candidate: Dict[str, Any],
    clean_wardrobe: List[Dict[str, Any]],
) -> Tuple[List[Dict[str, Any]], bool]:
    """Identify up to 3 owned wardrobe pieces similar in category and color to a shop candidate.

    Args:
        candidate: Prospective store garment dictionary.
        clean_wardrobe: Existing wardrobe item dictionaries.

    Returns:
        A ``(similar_items, has_exact_duplicate)`` tuple.
    """
    cand_cat = str(candidate.get("category") or "").strip().lower()
    cand_subcat = str(candidate.get("subcategory") or "").strip().lower()
    cand_color = str(candidate.get("primary_color") or "").strip().lower()
    cand_hex = _get_item_primary_hex(candidate)

    matches: List[Tuple[Tuple[int, int, float, str], Dict[str, Any], bool]] = []
    for item in clean_wardrobe:
        item_cat = str(item.get("category") or "").strip().lower()
        if item_cat != cand_cat:
            continue
        item_hex = _get_item_primary_hex(item)
        item_color = str(item.get("primary_color") or nearest_fashion_color(item_hex)["name"]).strip()
        dist = _rgb_distance(cand_hex, item_hex)
        same_color_name = bool(cand_color and item_color.lower() == cand_color)
        close_color = dist <= 75.0
        if not (close_color or same_color_name):
            continue

        item_subcat = str(item.get("subcategory") or "").strip()
        same_subcat = bool(cand_subcat and item_subcat and item_subcat.lower() == cand_subcat)
        is_exact_dup = bool(same_subcat and (same_color_name or dist <= 45.0))

        if same_subcat:
            reason = "Same subcategory & color" if (same_color_name or dist <= 35.0) else "Same subcategory & very close color"
        else:
            reason = "Same category & matching color" if (same_color_name or dist <= 35.0) else "Same category & very close color"

        item_name = str(item.get("name") or "Owned Piece")
        sort_key = (0 if same_subcat else 1, 0 if same_color_name else 1, dist, item_name.lower())
        entry = {
            "id": str(item["id"]),
            "name": item_name,
            "brand": str(item.get("brand") or ""),
            "category": str(item.get("category") or ""),
            "subcategory": item_subcat,
            "primary_color": item_color,
            "color_hex": item_hex,
            "similarity_reason": reason,
        }
        matches.append((sort_key, entry, is_exact_dup))

    matches.sort(key=lambda x: x[0])
    top = matches[:3]
    has_exact_dup = any(m[2] for m in top)
    return [m[1] for m in top], has_exact_dup


def shop_fit_check(
    image_data: str = "",
    wardrobe: Optional[List[Dict[str, Any]]] = None,
    user_category: str = "",
    hint: str = "",
    filename: str = "",
    dominant_hex: str = "#3F3F46",
    secondary_hex: str = "",
    extracted_hexes: Optional[List[str]] = None,
    occasion: str = "",
    temp_f: int = 68,
    condition: str = "mild",
    trend: str = "balanced",
    candidate_override: Optional[Dict[str, Any]] = None,
    gemini_api_key: str = "",
    ai_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
    about_me: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Evaluate how a prospective store garment pairs with the user's existing wardrobe.

    Resolves the candidate (from manual override or vision/local garment scan),
    checks for overlapping owned pieces, scores anchored outfit pairings, and
    optionally adds an About Me styling note.

    Args:
        image_data: Store garment photo data URL or base64 payload.
        wardrobe: List of existing wardrobe item dictionaries.
        user_category: Optional user-selected category override.
        hint: Optional product title/brand/text hint.
        filename: Optional uploaded image filename.
        dominant_hex: Primary extracted or inferred hex color.
        secondary_hex: Optional secondary hex color.
        extracted_hexes: Optional list of extracted hex colors.
        occasion: Optional target occasion text.
        temp_f: Ambient temperature in degrees Fahrenheit.
        condition: Weather condition label.
        trend: Target trend profile key.
        candidate_override: Optional manual candidate fields bypassing image scan.
        gemini_api_key: Optional Gemini API key.
        ai_provider: Optional preferred AI provider.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Anthropic Claude API key.
        about_me: Optional user About Me profile dictionary.

    Returns:
        Dictionary containing ``candidate``, ``ai_source``, ``ai_warning``,
        ``about_me_applied``, ``about_me_note``, ``verdict``, ``similar_owned_items``,
        and ``outfits``.
    """
    clean_wardrobe = [
        it
        for it in (wardrobe or [])
        if isinstance(it, dict)
        and str(it.get("id") or "").strip()
        and str(it.get("id") or "").strip() != SHOP_CANDIDATE_ID
    ]

    has_override = isinstance(candidate_override, dict) and bool(
        str(candidate_override.get("category") or "").strip()
        or str(candidate_override.get("name") or "").strip()
    )
    if has_override:
        assert isinstance(candidate_override, dict)
        candidate = _build_shop_candidate_from_override(
            candidate_override,
            fallback_hex=dominant_hex,
            user_category=user_category,
            hint=hint,
            filename=filename,
            secondary_hex=secondary_hex,
            extracted_hexes=extracted_hexes,
        )
        ai_source = "override"
        ai_warning: Optional[str] = None
    else:
        image_b64, mime_type = _parse_data_url_parts(image_data)
        analysis = analyze_garment(
            image_b64=image_b64,
            mime_type=mime_type,
            user_category=user_category,
            filename=filename,
            hint=hint,
            dominant_hex=dominant_hex,
            secondary_hex=secondary_hex,
            extracted_hexes=extracted_hexes,
            gemini_api_key=gemini_api_key,
            ai_provider=ai_provider,
            openai_api_key=openai_api_key,
            claude_api_key=claude_api_key,
        )
        ai_source = str(analysis.get("ai_source") or "local-smart-scan")
        ai_warning = analysis.get("ai_warning") or None
        if analysis.get("quality_ok") is False:
            ai_warning = str(
                analysis.get("quality_reason")
                or "Photo is not clear enough for AI scan. Using Local Smart Scan fallback."
            )
            fallback_scan = _local_smart_scan(
                filename=filename,
                hint=f"{hint} {user_category}".strip() if user_category else hint,
                dominant_hex=dominant_hex,
                secondary_hex=secondary_hex,
                extracted_hexes=extracted_hexes,
            )
            clean_uc = user_category.strip().lower() if user_category and user_category.strip().lower() in CATEGORIES else ""
            if clean_uc and fallback_scan.get("category") != clean_uc:
                fallback_scan["category"] = clean_uc
                fallback_scan["subcategory"] = DEFAULT_SUBCATEGORIES.get(clean_uc, ["Item"])[0]
                fallback_scan["name"] = f"{fallback_scan['primary_color']} {fallback_scan['subcategory']}"
            candidate = _format_shop_candidate(fallback_scan)
        else:
            candidate = _format_shop_candidate(analysis)

    similar_owned_items, has_exact_dup = _find_similar_owned_items(candidate, clean_wardrobe)

    outfits: List[Dict[str, Any]] = []
    if clean_wardrobe:
        rec = recommend_outfits(
            wardrobe=[candidate, *clean_wardrobe],
            occasion=occasion,
            temp_f=temp_f,
            condition=condition,
            trend=trend,
            anchor_item_id=SHOP_CANDIDATE_ID,
            limit=4,
            gemini_api_key="",
            openai_api_key="",
            claude_api_key="",
        )
        for o in rec.get("outfits") or []:
            if not isinstance(o, dict):
                continue
            raw_ids = o.get("item_ids")
            if isinstance(raw_ids, list) and raw_ids:
                o_ids = [str(x).strip() for x in raw_ids if str(x or "").strip()]
            else:
                o_ids = [
                    str(it.get("id") or "").strip()
                    for it in (o.get("items") or [])
                    if isinstance(it, dict) and str(it.get("id") or "").strip()
                ]
            if SHOP_CANDIDATE_ID in o_ids and any(iid != SHOP_CANDIDATE_ID for iid in o_ids):
                o["rank"] = len(outfits) + 1
                outfits.append(o)

    outfit_count = len(outfits)
    compatible_piece_ids: List[str] = []
    seen_compat: set[str] = set()
    for o in outfits:
        raw_ids = o.get("item_ids") or [
            it.get("id") for it in (o.get("items") or []) if isinstance(it, dict)
        ]
        for iid in raw_ids:
            sid = str(iid or "").strip()
            if sid and sid != SHOP_CANDIDATE_ID and sid not in seen_compat:
                seen_compat.add(sid)
                compatible_piece_ids.append(sid)
    compatible_piece_count = len(compatible_piece_ids)

    if similar_owned_items:
        n_sim = len(similar_owned_items)
        sim_names = ", ".join(it["name"] for it in similar_owned_items)
        sim_piece_word = "piece" if n_sim == 1 else "pieces"
        overlap_warning: Optional[str] = (
            f"Possible duplicate: you already own {n_sim} similar {candidate['category']} {sim_piece_word} ({sim_names})."
        )
    else:
        overlap_warning = None

    if not clean_wardrobe:
        level = "empty"
        compat_score = 0
        title = "Add Pieces First"
        summary = "Your closet is empty — add a few pieces or load the starter set to check store pairings."
    else:
        avg_score = (
            sum(float(o.get("score") or 0.0) for o in outfits) / outfit_count
            if outfit_count > 0
            else 0.0
        )
        if outfit_count == 0:
            compat_score = 0
        else:
            raw_score = (
                avg_score * 0.85
                + min(4, outfit_count) * 2.5
                + min(8, compatible_piece_count) * 0.75
                - (6.0 if has_exact_dup else 0.0)
            )
            compat_score = max(0, min(100, _round_half_up(raw_score)))

        outfit_word = "outfit" if outfit_count == 1 else "outfits"
        piece_word = "piece" if compatible_piece_count == 1 else "pieces"
        cand_name = candidate["name"]

        if compat_score >= 78 and outfit_count >= 2:
            level = "strong"
            title = "Strong Closet Match"
            summary = f"{cand_name} builds {outfit_count} strong {outfit_word} using {compatible_piece_count} {piece_word} you already own."
        elif compat_score >= 60 and outfit_count >= 1:
            level = "good"
            title = "Good Match"
            summary = f"{cand_name} pairs into {outfit_count} wearable {outfit_word} across {compatible_piece_count} existing closet {piece_word}."
        elif compat_score >= 42 and outfit_count >= 1:
            level = "mixed"
            title = "Selective Match"
            summary = f"{cand_name} works selectively in {outfit_count} {outfit_word} with {compatible_piece_count} closet {piece_word}, though styling versatility is limited."
        else:
            level = "low"
            title = "Hard to Pair"
            if outfit_count == 0:
                summary = f"{cand_name} produced 0 complete outfits with 0 compatible pieces from your current closet for these settings."
            else:
                summary = f"{cand_name} only forms {outfit_count} low-scoring {outfit_word} with {compatible_piece_count} closet {piece_word} and may be hard to style regularly."

    about_me_text = _format_about_me_prompt_block(about_me)
    about_me_note = ""
    txt_provider, txt_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    if txt_key and about_me_text:
        fit_prompt = (
            "You are a personal fashion stylist giving a concise, constructive buy/skip fit check for a store garment.\n"
            f"Store piece: {candidate['name']} (category: {candidate['category']}, color: {candidate['primary_color']}, "
            f"pattern: {candidate.get('pattern') or 'Solid'}, fabric: {candidate.get('fabric') or 'unknown'}, "
            f"fit: {candidate.get('fit') or 'standard'}).\n"
            f"Context: Occasion='{occasion or 'Everyday'}', Temp={temp_f}F, Weather={condition}, "
            f"Closet verdict='{title}' ({compat_score}/100, {outfit_count} outfits).\n"
            f"{about_me_text}\n"
            "In 2 crisp, encouraging sentences, explain whether this store piece flatters the user's undertone, "
            "face shape/neckline, build, and silhouette goal, plus one quick styling tip (never comment negatively on appearance).\n"
            'Return ONLY JSON: {"about_me_note": "2-sentence flattering fit note"}'
        )
        fit_res, fit_err = _dispatch.call_ai_with_error(txt_provider, txt_key, fit_prompt, timeout=14)
        if fit_res and isinstance(fit_res.get("about_me_note"), str) and fit_res["about_me_note"].strip():
            about_me_note = fit_res["about_me_note"].strip()
        elif fit_err and not ai_warning:
            ai_warning = fit_err

    return {
        "candidate": candidate,
        "ai_source": ai_source,
        "ai_warning": ai_warning,
        "about_me_applied": bool(about_me_text),
        "about_me_note": about_me_note,
        "verdict": {
            "level": level,
            "score": compat_score,
            "title": title,
            "summary": summary,
            "outfit_count": outfit_count,
            "compatible_piece_count": compatible_piece_count,
            "overlap_warning": overlap_warning,
        },
        "similar_owned_items": similar_owned_items,
        "outfits": outfits,
    }


def _infer_color_hex_from_product_text(color_str: str = "", title_str: str = "") -> str:
    """Infer a fashion hex color from product color or title metadata using word boundaries.

    Args:
        color_str: Product color attribute string.
        title_str: Product listing title string.

    Returns:
        Uppercase ``#RRGGBB`` color string, or ``""`` if no color keyword matches.
    """
    c_clean = (color_str or "").strip()
    if c_clean:
        exact = _resolve_color_hex_from_name(c_clean)
        if exact:
            return exact
        c_low = c_clean.lower()
        for kw, hx in _RETAIL_COLOR_SYNONYMS:
            if re.search(rf"\b{re.escape(kw)}\b", c_low):
                return hx

    t_low = (title_str or "").strip().lower()
    if not t_low:
        return ""
    sorted_colors = sorted(FASHION_COLORS, key=lambda entry: len(entry[0]), reverse=True)
    for name, hx, _ut, _neu in sorted_colors:
        if re.search(rf"\b{re.escape(name.lower())}\b", t_low):
            return hx.upper()
    for kw, hx in _RETAIL_COLOR_SYNONYMS:
        if re.search(rf"\b{re.escape(kw)}\b", t_low):
            return hx
    return ""


def _is_public_ip_address(ip_obj: Any) -> bool:
    """Return whether an ``ipaddress`` object is a globally routable public IP address.

    Args:
        ip_obj: ``ipaddress.IPv4Address`` or ``ipaddress.IPv6Address`` instance.

    Returns:
        ``True`` if public and safe to contact; ``False`` for private, loopback,
        link-local, multicast, reserved, unspecified, or CGNAT addresses.
    """
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return _is_public_ip_address(ip_obj.ipv4_mapped)
    if (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    ):
        return False
    if isinstance(ip_obj, ipaddress.IPv4Address):
        if ip_obj in _CGNAT_NET:
            return False
        if ip_obj.packed[0] == 0 or ip_obj.packed[0] >= 224:
            return False
    return True


def _validate_public_url(raw_url: str, resolve_dns: bool = True) -> Tuple[bool, str]:
    """Validate that a product or image URL targets a public HTTP(S) host (SSRF guard).

    Args:
        raw_url: Candidate URL string.
        resolve_dns: Whether to resolve DNS via ``socket.getaddrinfo`` and verify all IPs.

    Returns:
        A ``(is_valid, normalized_url_or_error_message)`` tuple.
    """
    url = str(raw_url or "").strip()
    if not url or len(url) > 2048 or any(ch.isspace() or ord(ch) < 32 for ch in url):
        return False, INVALID_PRODUCT_URL_MSG
    try:
        parsed = urllib.parse.urlsplit(url)
    except ValueError:
        return False, INVALID_PRODUCT_URL_MSG

    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        return False, INVALID_PRODUCT_URL_MSG

    if parsed.username is not None or parsed.password is not None or "@" in (parsed.netloc or ""):
        return False, INVALID_PRODUCT_URL_MSG

    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False, INVALID_PRODUCT_URL_MSG
    host_nodot = host.rstrip(".")
    if not host_nodot:
        return False, INVALID_PRODUCT_URL_MSG

    if (
        host_nodot == "localhost"
        or host_nodot.endswith(".localhost")
        or host_nodot.endswith(".local")
        or host_nodot.endswith(".internal")
    ):
        return False, INVALID_PRODUCT_URL_MSG

    ip_literal: Optional[Any] = None
    try:
        ip_literal = ipaddress.ip_address(host_nodot)
    except ValueError:
        ip_literal = None

    if ip_literal is not None:
        if not _is_public_ip_address(ip_literal):
            return False, INVALID_PRODUCT_URL_MSG
    else:
        if "." not in host_nodot:
            return False, INVALID_PRODUCT_URL_MSG
        labels = host_nodot.split(".")
        if any(not lbl for lbl in labels):
            return False, INVALID_PRODUCT_URL_MSG
        if all(re.match(r"^(?:0x[0-9a-f]+|\d+)$", lbl) for lbl in labels):
            return False, INVALID_PRODUCT_URL_MSG

        if resolve_dns:
            port = parsed.port or (443 if scheme == "https" else 80)
            try:
                infos = socket.getaddrinfo(host_nodot, port, type=socket.SOCK_STREAM)
            except OSError:
                return False, INVALID_PRODUCT_URL_MSG
            if not infos:
                return False, INVALID_PRODUCT_URL_MSG
            for info in infos:
                sockaddr = info[4]
                if not sockaddr:
                    return False, INVALID_PRODUCT_URL_MSG
                resolved_ip_str = str(sockaddr[0]).split("%")[0]
                try:
                    resolved_ip = ipaddress.ip_address(resolved_ip_str)
                except ValueError:
                    return False, INVALID_PRODUCT_URL_MSG
                if not _is_public_ip_address(resolved_ip):
                    return False, INVALID_PRODUCT_URL_MSG

    return True, url


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Redirect handler that returns 3xx responses unfollowed so every hop can be SSRF-checked."""

    def http_error_301(self, req: Any, fp: Any, code: int, msg: Any, headers: Any) -> Any:
        """Return the raw redirect response stream without following ``Location``.

        Args:
            req: Original ``urllib.request.Request``.
            fp: Open response file-like object.
            code: HTTP 3xx status code.
            msg: HTTP status message.
            headers: Response headers mapping.

        Returns:
            The unfollowed response object ``fp``.
        """
        return fp

    http_error_302 = http_error_303 = http_error_307 = http_error_308 = http_error_301


def _fetch_public_url_bytes(
    url: str,
    *,
    accept: str,
    max_bytes: int,
    reject_oversized: bool = False,
    timeout: int = PRODUCT_FETCH_TIMEOUT_SEC,
) -> Dict[str, Any]:
    """Perform a single honest GET request with up to 3 SSRF-validated manual redirects.

    Args:
        url: Initial public HTTP(S) URL.
        accept: HTTP ``Accept`` header value.
        max_bytes: Maximum response byte count to read.
        reject_oversized: If ``True``, reject responses exceeding ``max_bytes`` instead of truncating.
        timeout: Per-hop HTTP timeout in seconds.

    Returns:
        Dictionary describing fetch status, bytes, content type, final URL, and block/error flags.
    """
    ok, validated = _validate_public_url(url, resolve_dns=True)
    if not ok:
        return {"ok": False, "invalid_url": True, "error": INVALID_PRODUCT_URL_MSG}

    opener = urllib.request.build_opener(_NoRedirectHandler())
    current_url = validated

    for hop in range(PRODUCT_MAX_REDIRECTS + 1):
        req = urllib.request.Request(
            current_url,
            headers={
                "Accept": accept,
                "User-Agent": PRODUCT_FETCH_USER_AGENT,
            },
            method="GET",
        )
        try:
            with opener.open(req, timeout=timeout) as resp:
                status = int(getattr(resp, "status", None) or resp.getcode() or 200)
                headers = resp.headers
                if status in (301, 302, 303, 307, 308):
                    location = str(headers.get("Location") or "").strip() if headers else ""
                    if not location or hop >= PRODUCT_MAX_REDIRECTS:
                        return {"ok": False, "status": status, "blocked": True, "final_url": current_url}
                    next_url = urllib.parse.urljoin(current_url, location)
                    next_ok, next_validated = _validate_public_url(next_url, resolve_dns=True)
                    if not next_ok:
                        return {"ok": False, "invalid_url": True, "error": INVALID_PRODUCT_URL_MSG}
                    current_url = next_validated
                    continue

                if status in (401, 403, 429, 503):
                    return {"ok": False, "status": status, "blocked": True, "final_url": current_url}
                if status < 200 or status >= 300:
                    return {"ok": False, "status": status, "blocked": False, "final_url": current_url}

                content_type = str(headers.get("Content-Type") or "").strip().lower() if headers else ""
                cl_raw = str(headers.get("Content-Length") or "").strip() if headers else ""
                if reject_oversized and cl_raw.isdigit() and int(cl_raw) > max_bytes:
                    return {"ok": False, "status": status, "oversized": True, "final_url": current_url}

                read_limit = max_bytes + 1 if reject_oversized else max_bytes
                data = resp.read(read_limit)
                if reject_oversized and len(data) > max_bytes:
                    return {"ok": False, "status": status, "oversized": True, "final_url": current_url}
                return {
                    "ok": True,
                    "status": status,
                    "content_type": content_type,
                    "data": data,
                    "final_url": current_url,
                }
        except urllib.error.HTTPError as exc:
            code = int(exc.code)
            if code in (401, 403, 429, 503):
                return {"ok": False, "status": code, "blocked": True, "final_url": current_url}
            return {"ok": False, "status": code, "blocked": False, "final_url": current_url}
        except Exception:
            return {"ok": False, "status": 0, "blocked": False, "final_url": current_url}

    return {"ok": False, "status": 0, "blocked": True, "final_url": current_url}


def _clean_html_text(raw: Any, max_len: int = 240) -> str:
    """Strip HTML tags, unescape HTML entities, collapse whitespace, and truncate text.

    Args:
        raw: Raw HTML or metadata text value.
        max_len: Maximum character length to retain.

    Returns:
        Cleaned plain-text string.
    """
    s = str(raw or "")
    if not s:
        return ""
    s = re.sub(r"<[^>]+>", " ", s)
    s = html_lib.unescape(s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:max_len]


def _format_product_price(raw_price: Any, raw_currency: Any = "") -> str:
    """Format a product price value and optional ISO currency code for display.

    Args:
        raw_price: Numeric or string price value.
        raw_currency: Optional ISO currency code (e.g. ``"USD"``, ``"EUR"``).

    Returns:
        Human-readable price string (e.g. ``"$88.00"``) or ``""``.
    """
    if raw_price is None:
        return ""
    price_str = str(raw_price).strip()
    if not price_str:
        return ""
    curr = str(raw_currency or "").strip().upper()
    symbols = {"USD": "$", "EUR": "€", "GBP": "£", "JPY": "¥", "CAD": "CA$", "AUD": "A$"}
    if curr and not any(sym in price_str for sym in ("$", "€", "£", "¥")):
        sym = symbols.get(curr)
        return f"{sym}{price_str}" if sym else f"{curr} {price_str}"
    return price_str


def _extract_jsonld_image(val: Any) -> str:
    """Extract the first image URL from a JSON-LD ``image`` field (string, dict, or list).

    Args:
        val: JSON-LD ``image`` property value.

    Returns:
        Trimmed image URL string, or ``""`` if not found.
    """
    if isinstance(val, str):
        return val.strip()
    if isinstance(val, dict):
        for key in ("url", "contentUrl", "@id"):
            cand = val.get(key)
            if isinstance(cand, str) and cand.strip():
                return cand.strip()
        return ""
    if isinstance(val, list):
        for entry in val:
            found = _extract_jsonld_image(entry)
            if found:
                return found
    return ""


def _extract_jsonld_brand(val: Any) -> str:
    """Extract a cleaned brand name from a JSON-LD ``brand`` field.

    Args:
        val: JSON-LD ``brand`` property value (string, object, or list).

    Returns:
        Cleaned brand string, or ``""`` if absent.
    """
    if isinstance(val, str):
        return _clean_html_text(val, 80)
    if isinstance(val, dict):
        return _clean_html_text(val.get("name") or "", 80)
    if isinstance(val, list):
        for entry in val:
            b = _extract_jsonld_brand(entry)
            if b:
                return b
    return ""


def _extract_jsonld_price(offers: Any) -> str:
    """Extract a formatted product price from a JSON-LD ``offers`` object or list.

    Args:
        offers: JSON-LD ``offers`` value.

    Returns:
        Formatted price string, or ``""`` if unavailable.
    """
    if isinstance(offers, list):
        for entry in offers:
            p = _extract_jsonld_price(entry)
            if p:
                return p
        return ""
    if isinstance(offers, dict):
        curr = offers.get("priceCurrency") or ""
        for key in ("price", "lowPrice"):
            val = offers.get(key)
            if val not in (None, ""):
                return _format_product_price(val, curr)
        spec = offers.get("priceSpecification")
        if isinstance(spec, (dict, list)):
            return _extract_jsonld_price(spec)
    return ""


def _node_is_product_type(node: Dict[str, Any]) -> int:
    """Score how closely a JSON-LD node's ``@type`` matches ``schema.org/Product``.

    Args:
        node: JSON-LD dictionary node.

    Returns:
        ``2`` for exact ``Product`` match, ``1`` for type containing ``"product"``, else ``0``.
    """
    raw_type = node.get("@type")
    types = raw_type if isinstance(raw_type, list) else ([raw_type] if raw_type is not None else [])
    best = 0
    for t in types:
        s = str(t or "").strip().lower()
        if not s:
            continue
        short = s.rsplit("/", 1)[-1].rsplit(":", 1)[-1]
        if short == "product":
            return 2
        if "product" in short:
            best = max(best, 1)
    return best


def _find_product_jsonld(data: Any) -> Optional[Dict[str, Any]]:
    """Recursively locate a schema.org Product node across ``@graph`` and nested containers.

    Args:
        data: Parsed JSON-LD structure (dict or list).

    Returns:
        Best matching Product dictionary node, or ``None``.
    """
    best_node: Optional[Dict[str, Any]] = None
    best_rank = 0

    def _walk(node: Any) -> None:
        """Recursively inspect JSON-LD nodes to select the highest-ranked Product object."""
        nonlocal best_node, best_rank
        if isinstance(node, list):
            for item in node:
                _walk(item)
            return
        if not isinstance(node, dict):
            return
        rank = _node_is_product_type(node)
        if rank > best_rank:
            best_rank = rank
            best_node = node
            if best_rank == 2:
                return
        if "@graph" in node:
            _walk(node["@graph"])
        for key in ("mainEntity", "item", "about"):
            if key in node and best_rank < 2:
                _walk(node[key])

    _walk(data)
    return best_node


def _extract_product_metadata_from_html(html_text: str) -> Dict[str, Any]:
    """Parse product title, brand, image, color, description, and price from HTML markup.

    Prioritizes JSON-LD ``Product`` blocks and falls back to OpenGraph, Twitter Card,
    and ``<title>`` tags.

    Args:
        html_text: Decoded HTML document text.

    Returns:
        Dictionary of extracted product metadata fields and detection flags.
    """
    title = ""
    brand = ""
    image_url = ""
    color = ""
    description = ""
    price = ""
    has_product_jsonld = False

    script_re = re.compile(
        r"<script\b[^>]*type\s*=\s*(?:[\"']application/ld\+json[\"']|application/ld\+json)[^>]*>(.*?)</script>",
        re.I | re.S,
    )
    for match in script_re.finditer(html_text):
        raw_block = match.group(1).strip()
        if not raw_block:
            continue
        raw_block = re.sub(r"^\s*<!--|-->\s*$", "", raw_block).strip()
        try:
            parsed = json.loads(raw_block)
        except Exception:
            continue
        prod = _find_product_jsonld(parsed)
        if prod:
            has_product_jsonld = True
            if not title:
                title = _clean_html_text(prod.get("name"), 160)
            if not brand:
                brand = _extract_jsonld_brand(prod.get("brand"))
            if not image_url:
                image_url = _extract_jsonld_image(prod.get("image"))
            if not color:
                raw_color = prod.get("color")
                if isinstance(raw_color, list):
                    raw_color = raw_color[0] if raw_color else ""
                color = _clean_html_text(raw_color, 60)
            if not description:
                description = _clean_html_text(prod.get("description"), 300)
            if not price:
                price = _extract_jsonld_price(prod.get("offers"))

    meta_map: Dict[str, str] = {}
    attr_re = re.compile(r'([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s"\'=<>`]+))')
    for meta_match in re.finditer(r"<meta\b[^>]*>", html_text, re.I):
        attrs: Dict[str, str] = {}
        for am in attr_re.finditer(meta_match.group(0)):
            k = am.group(1).lower()
            v = am.group(2) if am.group(2) is not None else (am.group(3) if am.group(3) is not None else (am.group(4) or ""))
            attrs[k] = v
        key = (attrs.get("property") or attrs.get("name") or "").strip().lower()
        content = attrs.get("content")
        if key and content is not None and key not in meta_map:
            cleaned = _clean_html_text(content, 400)
            if cleaned:
                meta_map[key] = cleaned

    has_og_image = bool(meta_map.get("og:image") or meta_map.get("og:image:secure_url"))

    if not title:
        title = meta_map.get("og:title") or meta_map.get("twitter:title") or ""
        if not title:
            title_m = re.search(r"<title\b[^>]*>(.*?)</title>", html_text, re.I | re.S)
            if title_m:
                title = _clean_html_text(title_m.group(1), 160)
    if not image_url:
        image_url = (
            meta_map.get("og:image")
            or meta_map.get("og:image:secure_url")
            or meta_map.get("twitter:image")
            or meta_map.get("twitter:image:src")
            or ""
        )
    if not brand:
        brand = meta_map.get("product:brand") or meta_map.get("og:site_name") or ""
    if not description:
        description = (
            meta_map.get("og:description")
            or meta_map.get("twitter:description")
            or meta_map.get("description")
            or ""
        )[:300]
    if not color:
        color = meta_map.get("product:color") or ""
    if not price:
        meta_price = meta_map.get("product:price:amount") or meta_map.get("og:price:amount") or ""
        meta_curr = meta_map.get("product:price:currency") or meta_map.get("og:price:currency") or ""
        if meta_price:
            price = _format_product_price(meta_price, meta_curr)

    return {
        "title": title,
        "brand": brand,
        "image_url": image_url,
        "color": color,
        "description": description,
        "price": price,
        "has_product_jsonld": has_product_jsonld,
        "has_og_image": has_og_image,
    }


def fetch_product_from_url(product_url: str) -> Dict[str, Any]:
    """Fetch and parse product metadata and optional preview image from a public store URL.

    Enforces strict SSRF validation on the initial URL, redirects, and image URL,
    and detects store anti-bot gates gracefully.

    Args:
        product_url: Public ``http://`` or ``https://`` store product URL.

    Returns:
        Dictionary containing ``ok``, ``invalid_url``, ``blocked_by_store``, product
        metadata (``title``, ``brand``, ``price``, ``color``, ``description``,
        ``image_url``, ``image_data``), and optional ``url_warning`` or ``error``.
    """
    source_url = str(product_url or "").strip()
    ok, _validated = _validate_public_url(source_url, resolve_dns=True)
    if not ok:
        return {
            "ok": False,
            "invalid_url": True,
            "blocked_by_store": False,
            "source_url": source_url,
            "error": INVALID_PRODUCT_URL_MSG,
        }

    page = _fetch_public_url_bytes(
        source_url,
        accept="text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        max_bytes=PRODUCT_HTML_MAX_BYTES,
        reject_oversized=False,
        timeout=PRODUCT_FETCH_TIMEOUT_SEC,
    )
    if page.get("invalid_url"):
        return {
            "ok": False,
            "invalid_url": True,
            "blocked_by_store": False,
            "source_url": source_url,
            "error": INVALID_PRODUCT_URL_MSG,
        }
    if not page.get("ok"):
        return {
            "ok": False,
            "invalid_url": False,
            "blocked_by_store": True,
            "source_url": source_url,
            "error": BLOCKED_BY_STORE_MSG if page.get("blocked") else UNREADABLE_PRODUCT_MSG,
        }

    final_url = str(page.get("final_url") or source_url)
    content_type = str(page.get("content_type") or "")
    raw_bytes: bytes = page.get("data") or b""

    if content_type.startswith("image/"):
        img_mime = content_type.split(";", 1)[0].strip() or "image/jpeg"
        if raw_bytes:
            b64 = base64.b64encode(raw_bytes).decode("ascii")
            return {
                "ok": True,
                "invalid_url": False,
                "blocked_by_store": False,
                "source_url": source_url,
                "final_url": final_url,
                "title": "",
                "brand": "",
                "price": "",
                "color": "",
                "description": "",
                "image_url": final_url,
                "image_data": f"data:{img_mime};base64,{b64}",
                "url_warning": None,
            }
        return {
            "ok": False,
            "invalid_url": False,
            "blocked_by_store": True,
            "source_url": source_url,
            "error": UNREADABLE_PRODUCT_MSG,
        }

    html_text = raw_bytes.decode("utf-8", errors="replace")
    meta = _extract_product_metadata_from_html(html_text)

    if BOT_GATE_RE.search(html_text) and not meta["has_product_jsonld"] and not meta["has_og_image"]:
        return {
            "ok": False,
            "invalid_url": False,
            "blocked_by_store": True,
            "source_url": source_url,
            "error": BLOCKED_BY_STORE_MSG,
        }

    resolved_image_url = ""
    fetched_image_data = ""
    url_warning: Optional[str] = None
    raw_img_url = str(meta.get("image_url") or "").strip()

    if raw_img_url:
        candidate_img_url = urllib.parse.urljoin(final_url, raw_img_url)
        img_ok, _ = _validate_public_url(candidate_img_url, resolve_dns=True)
        if img_ok:
            resolved_image_url = candidate_img_url
            img_res = _fetch_public_url_bytes(
                candidate_img_url,
                accept="image/*,*/*;q=0.8",
                max_bytes=PRODUCT_IMAGE_MAX_BYTES,
                reject_oversized=True,
                timeout=PRODUCT_FETCH_TIMEOUT_SEC,
            )
            img_ct = str(img_res.get("content_type") or "")
            img_bytes: bytes = img_res.get("data") or b""
            if img_res.get("ok") and img_ct.startswith("image/") and img_bytes:
                img_mime = img_ct.split(";", 1)[0].strip() or "image/jpeg"
                fetched_image_data = f"data:{img_mime};base64,{base64.b64encode(img_bytes).decode('ascii')}"
            elif meta["title"]:
                url_warning = IMAGE_FETCH_FALLBACK_WARNING
        elif meta["title"]:
            url_warning = IMAGE_FETCH_FALLBACK_WARNING

    if not meta["title"] and not fetched_image_data:
        return {
            "ok": False,
            "invalid_url": False,
            "blocked_by_store": True,
            "source_url": source_url,
            "error": UNREADABLE_PRODUCT_MSG,
        }

    return {
        "ok": True,
        "invalid_url": False,
        "blocked_by_store": False,
        "source_url": source_url,
        "final_url": final_url,
        "title": meta["title"],
        "brand": meta["brand"],
        "price": meta["price"],
        "color": meta["color"],
        "description": meta["description"],
        "image_url": resolved_image_url,
        "image_data": fetched_image_data,
        "url_warning": url_warning,
    }
