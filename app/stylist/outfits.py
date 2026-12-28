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


def _safe_int(val: Any, default: int) -> int:
    """Parse an integer value safely, falling back to ``default`` on invalid or missing input.

    Args:
        val: Arbitrary value expected to represent an integer.
        default: Fallback integer returned when parsing fails.

    Returns:
        Parsed integer value or ``default``.
    """
    if val is None or isinstance(val, bool):
        return default
    try:
        return int(round(float(val)))
    except (TypeError, ValueError):
        return default


def _is_shorts_bottom(item: Dict[str, Any]) -> bool:
    """Return whether a wardrobe item is shorts or a skort in the bottoms category.

    Args:
        item: Wardrobe garment dictionary.

    Returns:
        ``True`` when the item represents shorts/bermudas/boardshorts/jorts/skort.
    """
    if item.get("category") != "bottoms":
        return False
    text = f"{item.get('name', '')} {item.get('subcategory', '')}".lower()
    return bool(re.search(r"\b(shorts?|bermuda|boardshorts?|sweatshorts?|jorts|skort)\b", text))


def _is_open_sandal(item: Dict[str, Any]) -> bool:
    """Return whether a wardrobe item is an open-toe sandal, slide, flip-flop, or espadrille.

    Args:
        item: Wardrobe garment dictionary.

    Returns:
        ``True`` when the item represents open-toe warm-weather footwear.
    """
    if item.get("category") != "shoes":
        return False
    text = f"{item.get('name', '')} {item.get('subcategory', '')}".lower()
    return bool(re.search(r"\b(sandals?|slides?|flip[\s-]?flops?|espadrilles?)\b", text))


def _is_sleeveless_top(item: Dict[str, Any]) -> bool:
    """Return whether a wardrobe item is a sleeveless top such as a tank or camisole.

    Args:
        item: Wardrobe garment dictionary.

    Returns:
        ``True`` when the item represents a sleeveless warm-weather top.
    """
    if item.get("category") != "tops":
        return False
    text = f"{item.get('name', '')} {item.get('subcategory', '')}".lower()
    return bool(re.search(r"\b(tank|camisole|sleeveless|halter|tube\s+top)\b", text))


def _is_hooded_garment(item: Dict[str, Any]) -> bool:
    """Return whether a wardrobe item is a hoodie or hooded garment.

    Args:
        item: Wardrobe garment dictionary.

    Returns:
        ``True`` when the garment's name or subcategory indicates a hoodie or hood.
    """
    text = f"{item.get('name', '')} {item.get('subcategory', '')}".lower()
    return bool(re.search(r"\b(hoodies?|hooded)\b", text))


def _is_high_neck_or_zip_collar_outer(item: Dict[str, Any]) -> bool:
    """Return whether an outerwear piece has a high/stand or fitted full-zip collar likely to clash with a hood.

    Roomy coats (overcoats, trench coats, parkas, puffers, and oversized fits) are generally
    compatible over hoodies, whereas fitted high-neck, funnel-neck, mock-neck, stand-collar,
    track-jacket, quarter-zip, half-zip, and non-roomy full-zip jackets clash with hoods.

    Args:
        item: Wardrobe garment dictionary.

    Returns:
        ``True`` when the outerwear piece is likely to bunch or clash over a hooded garment.
    """
    if item.get("category") != "outerwear":
        return False
    tags_str = " ".join(str(t) for t in (item.get("style_tags") or []))
    fit_low = str(item.get("fit") or "").strip().lower()
    text = f"{item.get('name', '')} {item.get('subcategory', '')} {tags_str} {fit_low}".lower()
    is_roomy_coat = (
        bool(re.search(r"\b(overcoat|trench|parka|puffer)\b", text))
        or fit_low == "oversized"
        or "oversized" in text
    )
    if re.search(
        r"\b(high[\s-]?neck|funnel[\s-]?neck|mock[\s-]?neck|stand[\s-]?collar|turtleneck|track\s+jacket|quarter[\s-]?zip|half[\s-]?zip)\b",
        text,
    ):
        return not bool(re.search(r"\b(overcoat|trench)\b", text))
    if re.search(r"\b(full[\s-]?zip|zip[\s-]?up)\b", text):
        return not is_roomy_coat
    return False


_INSULATED_OUTER_RE = re.compile(
    r"\b(puffer|parka|down|overcoat|peacoat|duffle|shearling|sherpa|quilted|padded|insulated|thermal|fleece[\s-]?lined|wool|cashmere|heavy(?:weight)?|winter\s+coat|lined\s+coat|lined\s+jacket|fleece)\b"
)

_LIGHT_SHELL_OUTER_RE = re.compile(
    r"\b(utility|chore|denim|windbreaker|bomber|track|shell|rain|anorak|shacket|overshirt|lightweight|unlined|coach|harrington|field)\b"
)

_WARM_MIDLAYER_TOP_RE = re.compile(
    r"\b(sweater|knit|hoodie|sweatshirt|fleece|flannel|thermal|wool|cashmere|merino|cardigan|pullover)\b"
)

DEFAULT_COMFORT_TEMP_MIN_F = 58
DEFAULT_COMFORT_TEMP_MAX_F = 76


def _normalize_comfort_range(min_raw: Any, max_raw: Any) -> Tuple[Optional[int], Optional[int]]:
    """Clamp personalized About Me comfort temperature bounds (°F) with a minimum 6°F span.

    Returns ``(None, None)`` when both bounds are absent, empty, boolean, or unparseable.

    Args:
        min_raw: Lower comfort bound ("feels cold below", °F).
        max_raw: Upper comfort bound ("feels warm above", °F).

    Returns:
        Tuple ``(comfort_temp_min_f, comfort_temp_max_f)`` or ``(None, None)``.
    """
    def _is_empty(v: Any) -> bool:
        """Return whether a raw temperature input should be treated as unset."""
        return v is None or v == "" or isinstance(v, bool)

    def _to_float(v: Any) -> Optional[float]:
        """Parse a numeric temperature value, returning ``None`` when invalid."""
        if _is_empty(v):
            return None
        try:
            num = float(v)
        except (TypeError, ValueError):
            return None
        if num != num or num in (float("inf"), float("-inf")):
            return None
        return num

    if _is_empty(min_raw) and _is_empty(max_raw):
        return (None, None)
    min_num = _to_float(min_raw)
    max_num = _to_float(max_raw)
    if min_num is None and max_num is None:
        return (None, None)
    min_f = int(round(min_num)) if min_num is not None else DEFAULT_COMFORT_TEMP_MIN_F
    max_f = int(round(max_num)) if max_num is not None else DEFAULT_COMFORT_TEMP_MAX_F
    min_f = max(35, min(80, min_f))
    max_f = max(50, min(95, max_f))
    if max_f < min_f + 6:
        max_f = min(95, min_f + 6)
        if max_f < min_f + 6:
            min_f = max(35, max_f - 6)
    return (min_f, max_f)


def _resolve_comfort_thresholds(about_me: Any = None) -> Dict[str, int]:
    """Derive personalized temperature cutoffs from About Me comfort bounds.

    Falls back to ``58–76°F`` when unset so existing defaults stay consistent.

    Args:
        about_me: Optional raw or normalized About Me styling profile dictionary.

    Returns:
        Dictionary of derived integer thresholds in degrees Fahrenheit.
    """
    norm = _normalize_about_me(about_me)
    cmin = norm["comfort_temp_min_f"] if norm["comfort_temp_min_f"] is not None else DEFAULT_COMFORT_TEMP_MIN_F
    cmax = norm["comfort_temp_max_f"] if norm["comfort_temp_max_f"] is not None else DEFAULT_COMFORT_TEMP_MAX_F
    return {
        "comfort_min_f": cmin,
        "comfort_max_f": cmax,
        "cold_layer_cut": cmin,
        "deep_cold_cut": cmin - 8,
        "warm_fabric_cut": cmin - 3,
        "shorts_cut": cmin + 4,
        "disqualify_shorts_cut": cmin + 2,
        "allow_two_tops_cut": cmin + 8,
        "allow_two_tops_ceil": cmax - 2,
        "hot_two_tops_pen": cmax,
        "hot_cut": cmax,
    }


def _is_insulated_or_heavy_outer(item: Dict[str, Any]) -> bool:
    """Return whether an outerwear piece offers real thermal insulation for cold weather.

    Args:
        item: Wardrobe garment dictionary.

    Returns:
        ``True`` for insulated/heavy coats (puffer, parka, down, wool, fleece-lined,
        quilted, shearling, ``"insulated"`` weather tag, or ``temp_min_f <= 35``).
    """
    if item.get("category") != "outerwear":
        return False
    wtags = {str(t).lower() for t in (item.get("weather_tags") or [])}
    if "insulated" in wtags:
        return True
    if _safe_int(item.get("temp_min_f", 45), 45) <= 35:
        return True
    tags_str = " ".join(str(t) for t in (item.get("style_tags") or []))
    raw_text = f"{item.get('name', '')} {item.get('subcategory', '')} {item.get('fabric', '')} {tags_str}".lower()
    cleaned = re.sub(r"\b(unlined|non[\s-]?insulated|not\s+insulated)\b", " ", raw_text)
    return bool(_INSULATED_OUTER_RE.search(cleaned))


def _is_light_shell_outer(item: Dict[str, Any]) -> bool:
    """Return whether an outerwear piece is a thin unlined shell, utility, or windbreaker jacket.

    Args:
        item: Wardrobe garment dictionary.

    Returns:
        ``True`` when the piece is outerwear matching light shell terms and not insulated/heavy.
    """
    if item.get("category") != "outerwear":
        return False
    if _is_insulated_or_heavy_outer(item):
        return False
    tags_str = " ".join(str(t) for t in (item.get("style_tags") or []))
    text = f"{item.get('name', '')} {item.get('subcategory', '')} {item.get('fabric', '')} {tags_str}".lower()
    return bool(_LIGHT_SHELL_OUTER_RE.search(text))


def _has_warm_midlayer_top(tops: List[Dict[str, Any]]) -> bool:
    """Return whether any top in ``tops`` is a warm knit, hoodie, fleece, flannel, or thermal.

    Args:
        tops: List of top garment dictionaries in a candidate outfit.

    Returns:
        ``True`` when at least one top provides genuine midlayer warmth.
    """
    for t in tops:
        txt = f"{t.get('name', '')} {t.get('subcategory', '')} {t.get('fabric', '')}".lower()
        if _is_hooded_garment(t) or _WARM_MIDLAYER_TOP_RE.search(txt):
            return True
    return False


def _has_warm_layered_tops(items: List[Dict[str, Any]]) -> bool:
    """Return whether an outfit has a valid two-top pairing including a hoodie or warm midlayer.

    Args:
        items: List of garment dictionaries forming a candidate outfit.

    Returns:
        ``True`` when two compatible layered tops include a hoodie, sweatshirt, fleece,
        sweater, wool, cashmere, or knit piece.
    """
    tops = [i for i in items if i.get("category") == "tops"]
    if len(tops) < 2 or not _is_valid_top_layer_pair(tops[0], tops[1]):
        return False
    warm_kws = ("hoodie", "sweatshirt", "fleece", "sweater", "wool", "cashmere", "knit")
    return any(
        _is_hooded_garment(t)
        or any(k in f"{t.get('name', '')} {t.get('subcategory', '')} {t.get('fabric', '')}".lower() for k in warm_kws)
        for t in tops
    )


_MIDLAYER_KEYWORDS = (
    "jacket",
    "coat",
    "overcoat",
    "trench",
    "parka",
    "puffer",
    "bomber",
    "blazer",
    "anorak",
    "windbreaker",
    "shell",
    "shacket",
    "overshirt",
    "chore",
    "zip-up",
    "zip up",
    "full-zip",
    "quarter-zip",
    "half-zip",
    "sweater",
    "cardigan",
    "hoodie",
    "sweatshirt",
    "pullover",
    "fleece",
    "jumper",
    "knit top",
    "cashmere knit",
    "merino knit",
    "cable knit",
    "gilet",
    "cape",
    "poncho",
)

_BOTH_LAYER_KEYWORDS = (
    "flannel",
    "button-up",
    "button down",
    "oxford",
    "turtleneck",
    "mock neck",
)

_BASE_LAYER_KEYWORDS = (
    "t-shirt",
    "tshirt",
    "tank",
    "camisole",
    "polo",
    "henley",
    "long-sleeve",
    "long sleeve",
    "thermal",
    "undershirt",
    "base layer",
    "blouse",
    "bodysuit",
    "crop top",
)


def _infer_top_layer_role(item: Dict[str, Any]) -> str:
    """Infer whether a top garment acts as a base layer, midlayer, both, or solo piece.

    Checks explicit ``item["layer_role"]`` values in ``{"base", "midlayer", "both", "solo"}``
    first, then legacy strict boolean ``item["is_base_layer"]`` (``True`` -> ``"base"``,
    ``False`` -> ``"midlayer"``), then keyword inference from subcategory, name, and fabric.
    Unrecognized tops safely default to ``"solo"``.

    Args:
        item: Wardrobe garment dictionary.

    Returns:
        One of ``"base"``, ``"midlayer"``, ``"both"``, ``"solo"``, or ``""`` for non-tops.
    """
    if item.get("category") != "tops":
        return ""
    explicit = str(item.get("layer_role") or "").strip().lower()
    if explicit in {"base", "midlayer", "both", "solo"}:
        return explicit
    is_base = item.get("is_base_layer")
    if isinstance(is_base, bool):
        return "base" if is_base else "midlayer"

    text = f"{item.get('subcategory', '')} {item.get('name', '')} {item.get('fabric', '')}".lower()
    if any(k in text for k in _MIDLAYER_KEYWORDS) or re.search(r"\bvests?\b", text):
        return "midlayer"
    if any(k in text for k in _BOTH_LAYER_KEYWORDS) or (
        re.search(r"\bshirt\b", text)
        and not re.search(r"\b(?:t[\s-]?shirts?|tees?|sweatshirts?|overshirts?)\b", text)
    ):
        return "both"
    if any(k in text for k in _BASE_LAYER_KEYWORDS) or re.search(r"\btees?\b", text):
        return "base"
    return "solo"


def _is_valid_top_layer_pair(base_top: Dict[str, Any], mid_top: Dict[str, Any]) -> bool:
    """Return whether two tops form a valid base-under-midlayer pairing.

    Allows ``base + midlayer``, ``base + both``, and ``both + midlayer`` for distinct tops
    while rejecting ``solo`` pieces and redundant pairs such as sweater+sweater, tee+tee,
    or button-up+button-up.

    Args:
        base_top: Inner (base) top garment dictionary.
        mid_top: Outer (midlayer) top garment dictionary.

    Returns:
        ``True`` when the ordered pair is valid for two-top layering.
    """
    if base_top.get("id") == mid_top.get("id"):
        return False
    base_role = _infer_top_layer_role(base_top)
    mid_role = _infer_top_layer_role(mid_top)
    if base_role == "solo" or mid_role == "solo":
        return False
    return (base_role == "base" and mid_role in ("midlayer", "both")) or (
        base_role == "both" and mid_role == "midlayer"
    )


def _is_base_capable_top(item: Dict[str, Any]) -> bool:
    """Return whether a top garment can be worn directly as a solo or inner base layer.

    Args:
        item: Wardrobe garment dictionary.

    Returns:
        ``True`` when ``item`` is a top with inferred role ``"base"``, ``"both"``, or ``"solo"``.
    """
    return item.get("category") == "tops" and _infer_top_layer_role(item) in ("base", "both", "solo")


def _pick_best_base_top_for_midlayer(
    mid_top: Dict[str, Any],
    bottom_item: Optional[Dict[str, Any]],
    ranked_tops: List[Dict[str, Any]],
) -> Optional[Dict[str, Any]]:
    """Select the best compatible base-layer top to wear underneath a midlayer top.

    Evaluates every candidate in ``ranked_tops`` that forms a valid layer pair with
    ``mid_top``, maximizing palette harmony score minus a small rank-order tiebreaker.

    Args:
        mid_top: Midlayer top garment dictionary needing a base layer.
        bottom_item: Optional paired bottom garment dictionary included in harmony scoring.
        ranked_tops: Ranked list of available top garment dictionaries.

    Returns:
        Best compatible base top garment dictionary, or ``None`` if no valid pairing exists.
    """
    best_cand: Optional[Dict[str, Any]] = None
    best_score = float("-inf")
    tail = [bottom_item] if bottom_item else []
    for idx, cand in enumerate(ranked_tops):
        if not _is_valid_top_layer_pair(cand, mid_top):
            continue
        score = evaluate_palette_harmony([cand, mid_top] + tail)["score"] - idx * 0.25
        if score > best_score:
            best_score = score
            best_cand = cand
    return best_cand


def _normalize_wind_mph(val: Any) -> Optional[int]:
    """Parse an optional wind speed in mph into a clamped integer ``0..100``.

    Args:
        val: Raw wind speed value from weather API or manual override.

    Returns:
        Rounded wind speed integer in ``[0, 100]``, or ``None`` when unset, boolean,
        non-finite, negative, or unparseable.
    """
    if val is None or val == "" or isinstance(val, bool):
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if num != num or num in (float("inf"), float("-inf")) or num < 0:
        return None
    return max(0, min(100, int(round(num))))


def _is_windy_weather(condition: str, wind_mph: Optional[int] = None) -> bool:
    """Return whether weather conditions indicate meaningful wind (breezy or stronger).

    Args:
        condition: Lowercase weather condition label.
        wind_mph: Optional normalized wind speed in mph.

    Returns:
        ``True`` when condition text mentions ``"wind"`` or ``wind_mph >= 12``.
    """
    cond = (condition or "mild").lower()
    return ("wind" in cond) or (wind_mph is not None and wind_mph >= 12)


def _effective_temp_f(
    temp_f: int,
    condition: str,
    time_of_day: str = "all_day",
    wind_mph: Optional[int] = None,
) -> int:
    """Estimate feels-like temperature factoring in live wind chill and evening/night cooling.

    Args:
        temp_f: Ambient temperature in degrees Fahrenheit.
        condition: Weather condition text (e.g. ``"windy"``, ``"cloudy"``).
        time_of_day: Time-of-day selector (``"all_day"``, ``"night"``, ``"evening"``, etc.).
        wind_mph: Optional live or manual wind speed in mph.

    Returns:
        Adjusted effective temperature in degrees Fahrenheit.
    """
    eff = _safe_int(temp_f, 68)
    cond = (condition or "mild").lower()
    tod = (time_of_day or "all_day").lower()
    norm_wind = _normalize_wind_mph(wind_mph)
    if norm_wind is not None and eff <= 68:
        if norm_wind >= 28:
            eff -= 10
        elif norm_wind >= 20:
            eff -= 7
        elif norm_wind >= 12:
            eff -= 4
        elif "wind" in cond and eff <= 65:
            eff -= 5
    elif "wind" in cond and eff <= 65:
        eff -= 5
    if tod in ("night", "evening") and eff <= 65:
        eff -= 3
    return eff


_EXPERIENCE_BUCKET_LABELS: Dict[str, str] = {
    "formal": "Formal / Special Event",
    "work": "Work / Office",
    "evening_party": "Date / Evening / Party",
    "active_travel": "Active / Travel",
    "outdoor": "Outdoor / Commute",
    "casual_day": "Casual Daytime",
}


def _experience_bucket(occasion: str, target_formality: Optional[float] = None) -> str:
    """Classify an occasion string (with optional formality fallback) into an experience bucket.

    Used to ensure reference outfits only apply across compatible occasions/experiences.

    Args:
        occasion: Free-text occasion label.
        target_formality: Optional explicit or effective formality score (1.0-5.0).

    Returns:
        One of ``"formal"``, ``"work"``, ``"evening_party"``, ``"active_travel"``,
        ``"outdoor"``, or ``"casual_day"``.
    """
    low = (occasion or "").lower().strip()
    rules = (
        (("wedding", "gala", "cocktail", "black tie", "formal", "ceremony", "tuxedo", "prom"), "formal"),
        (("interview", "presentation", "client", "boardroom", "conference", "work", "office", "business"), "work"),
        (
            (
                "date",
                "dinner",
                "gallery",
                "museum",
                "theater",
                "bar",
                "night out",
                "anniversary",
                "christmas",
                "xmas",
                "holiday",
                "thanksgiving",
                "new year",
                "hanukkah",
                "festive",
                "party",
                "celebration",
                "reception",
                "gathering",
                "family",
                "birthday",
                "banquet",
            ),
            "evening_party",
        ),
        (("gym", "workout", "run", "hike", "errand", "flight", "travel", "airport", "sport", "athleisure"), "active_travel"),
        (("rain", "commute", "outdoor", "festival", "concert", "camping"), "outdoor"),
        (("brunch", "coffee", "lunch", "shopping", "casual", "hangout", "weekend", "walk"), "casual_day"),
    )
    if low:
        for keywords, bucket in rules:
            if any(re.search(rf"\b{re.escape(k)}\b", low) for k in keywords):
                return bucket
    if target_formality is not None:
        tf = float(target_formality)
        if tf >= 4.1:
            return "formal"
        if tf >= 3.3:
            return "work"
        if tf <= 1.5:
            return "active_travel"
    return "casual_day"


def _normalize_reference_outfit(raw: Any) -> Optional[Dict[str, Any]]:
    """Validate and normalize a compact reference outfit DNA payload (zero images).

    Args:
        raw: Arbitrary client payload representing a liked outfit reference.

    Returns:
        Normalized reference outfit dictionary, or ``None`` if empty or unusable.
    """
    if not isinstance(raw, dict):
        return None

    def _clean_str_list(val: Any, max_items: int, max_len: int = 40) -> List[str]:
        """Trim, deduplicate, and length-cap an optional list of strings."""
        if not isinstance(val, list):
            return []
        out: List[str] = []
        seen_low = set()
        for entry in val:
            s = str(entry or "").strip()[:max_len]
            low = s.lower()
            if not s or low in seen_low:
                continue
            seen_low.add(low)
            out.append(s)
            if len(out) >= max_items:
                break
        return out

    title = str(raw.get("title") or "").strip()[:80]
    occasion = str(raw.get("occasion") or "").strip()[:80]
    harmony_type = str(raw.get("harmony_type") or "").strip()[:60]
    stylist_note = str(raw.get("stylist_note") or "").strip()[:220]
    colors = _clean_str_list(raw.get("colors"), 6, 32)
    fabrics = _clean_str_list(raw.get("fabrics"), 6, 32)
    fits = _clean_str_list(raw.get("fits"), 4, 24)
    style_tags = _clean_str_list(raw.get("style_tags"), 8, 28)
    item_summaries = _clean_str_list(raw.get("item_summaries"), 6, 64)
    item_ids = _clean_str_list(raw.get("item_ids"), 8, 64)
    core_signature = str(raw.get("core_signature") or "").strip()[:180]

    if not (title or item_summaries or colors or style_tags):
        return None

    inferred_form, _lbl, _tags = _infer_occasion_target(occasion)
    raw_form = raw.get("avg_formality")
    avg_form: float
    if raw_form not in (None, "") and not isinstance(raw_form, bool):
        try:
            fnum = float(raw_form)
            avg_form = max(1.0, min(5.0, fnum)) if fnum == fnum else float(inferred_form)
        except (TypeError, ValueError):
            avg_form = float(inferred_form)
    else:
        avg_form = float(inferred_form)

    raw_bucket = str(raw.get("experience_bucket") or "").strip().lower()
    bucket = raw_bucket if raw_bucket in _EXPERIENCE_BUCKET_LABELS else _experience_bucket(occasion, avg_form)

    return {
        "title": title or "Liked Look",
        "occasion": occasion,
        "experience_bucket": bucket,
        "avg_formality": round(avg_form, 2),
        "harmony_type": harmony_type,
        "colors": colors,
        "fabrics": fabrics,
        "fits": fits,
        "style_tags": style_tags,
        "item_summaries": item_summaries,
        "item_ids": item_ids,
        "core_signature": core_signature,
        "is_layered_tops": bool(raw.get("is_layered_tops", False)),
        "has_outerwear": bool(raw.get("has_outerwear", False)),
        "stylist_note": stylist_note,
    }


def _is_reference_outfit_compatible(
    ref_outfit: Optional[Dict[str, Any]],
    target_occasion: str,
    target_formality: float,
) -> Tuple[bool, str]:
    """Check whether a reference outfit is appropriate for the target occasion and formality.

    Prevents casual coffee looks from leaking into formal weddings/galas (or gym/active looks
    into office presentations) by enforcing both experience-bucket and formality-gap guards.

    Args:
        ref_outfit: Normalized reference outfit dictionary.
        target_occasion: Effective occasion string for the new styling request.
        target_formality: Effective target formality score (1.0-5.0).

    Returns:
        Tuple ``(compatible, reason)`` where ``reason`` explains why it was skipped when ``False``.
    """
    if not ref_outfit:
        return (False, "")
    ref_bucket = str(ref_outfit.get("experience_bucket") or "casual_day")
    target_bucket = _experience_bucket(target_occasion, target_formality)
    ref_form = float(ref_outfit.get("avg_formality", 2.3))
    form_gap = abs(float(target_formality) - ref_form)

    if form_gap > 1.25:
        return (
            False,
            f"Skipped reference look '{ref_outfit.get('title', 'Liked Look')}': formality differs too much for this request.",
        )

    compatible = False
    if ref_bucket == target_bucket:
        compatible = True
    elif ref_bucket == "formal" or target_bucket == "formal":
        compatible = False
    elif ref_bucket == "active_travel":
        compatible = target_bucket == "outdoor"
    elif ref_bucket == "work":
        compatible = target_bucket == "evening_party" and form_gap <= 1.0
    elif ref_bucket == "evening_party":
        compatible = target_bucket in ("work", "casual_day") and form_gap <= 1.0
    elif ref_bucket == "casual_day":
        compatible = target_bucket == "outdoor" or (target_bucket == "evening_party" and form_gap <= 1.0)
    elif ref_bucket == "outdoor":
        compatible = target_bucket in ("casual_day", "active_travel")

    if not compatible:
        ref_lbl = _EXPERIENCE_BUCKET_LABELS.get(ref_bucket, ref_bucket)
        tgt_lbl = _EXPERIENCE_BUCKET_LABELS.get(target_bucket, target_bucket)
        return (
            False,
            f"Skipped reference look '{ref_outfit.get('title', 'Liked Look')}' ({ref_lbl}) — not a match for {tgt_lbl}.",
        )
    return (True, "")


def _format_reference_outfit_prompt_block(ref_outfit: Optional[Dict[str, Any]], for_shortlist: bool = False) -> str:
    """Format a compact ReferenceOutfitVibe prompt block for Turn 1 or Turn 2 AI styling.

    Args:
        ref_outfit: Compatible normalized reference outfit dictionary.
        for_shortlist: When ``True``, tailors wording for Turn 1 shortlisting instead of Turn 2 curation.

    Returns:
        Prompt instruction line ending with a newline, or empty string when unset.
    """
    if not ref_outfit:
        return ""
    bits: List[str] = [f"Title='{ref_outfit['title']}'"]
    if ref_outfit.get("harmony_type"):
        bits.append(f"Harmony='{ref_outfit['harmony_type']}'")
    if ref_outfit.get("colors"):
        bits.append(f"Colors=[{', '.join(ref_outfit['colors'])}]")
    if ref_outfit.get("fabrics"):
        bits.append(f"Fabrics=[{', '.join(ref_outfit['fabrics'])}]")
    if ref_outfit.get("fits"):
        bits.append(f"Fits=[{', '.join(ref_outfit['fits'])}]")
    if ref_outfit.get("style_tags"):
        bits.append(f"Tags=[{', '.join(ref_outfit['style_tags'])}]")
    if ref_outfit.get("is_layered_tops"):
        bits.append("Structure=layered base+midlayer")
    if ref_outfit.get("item_summaries"):
        bits.append(f"Pieces=[{'; '.join(ref_outfit['item_summaries'])}]")
    if ref_outfit.get("stylist_note"):
        bits.append(f"OriginalNote='{ref_outfit['stylist_note']}'")
    action_cue = (
        "Prioritize pieces that recreate this mood, color temperature, fabric mix, and silhouette with fresh variations."
        if for_shortlist
        else "Build FRESH, DIFFERENT outfits that echo this palette, texture mix, silhouette, and vibe — do NOT copy the exact reference combination, and always prioritize weather, wind chill, ComfortRange, and layering safety rules."
    )
    return f"ReferenceOutfitVibe: {'; '.join(bits)}. {action_cue}\n"


def _score_reference_outfit_item_affinity(item: Dict[str, Any], ref_outfit: Optional[Dict[str, Any]]) -> float:
    """Compute a soft capped per-item affinity bonus (``<= 2.0``) toward a compatible reference outfit.

    Args:
        item: Wardrobe garment dictionary.
        ref_outfit: Compatible normalized reference outfit dictionary.

    Returns:
        Affinity bonus capped at ``2.0`` points.
    """
    if not ref_outfit:
        return 0.0
    bonus = 0.0
    ref_colors = [c.lower() for c in (ref_outfit.get("colors") or [])]
    ref_fabrics = [f.lower() for f in (ref_outfit.get("fabrics") or [])]
    ref_fits = {f.lower() for f in (ref_outfit.get("fits") or [])}
    ref_tags = {t.lower() for t in (ref_outfit.get("style_tags") or [])}

    cnames = " ".join(c["name"].lower() for c in extract_item_colors(item))
    if ref_colors and any(rc in cnames or (cnames and any(tok in rc for tok in cnames.split() if len(tok) >= 4)) for rc in ref_colors):
        bonus += 0.7
    fabric = str(item.get("fabric") or "").lower()
    if fabric and any(rf in fabric or fabric in rf for rf in ref_fabrics):
        bonus += 0.5
    fit = str(item.get("fit") or "").lower()
    if fit and fit in ref_fits:
        bonus += 0.4
    tags = {str(t).lower() for t in (item.get("style_tags") or [])}
    if ref_tags and tags.intersection(ref_tags):
        bonus += 0.4
    return min(2.0, round(bonus, 2))


def _score_reference_outfit_affinity(
    items: List[Dict[str, Any]],
    ref_outfit: Optional[Dict[str, Any]],
) -> Tuple[float, List[str]]:
    """Score soft aesthetic similarity (capped at ``4.5`` pts) toward a compatible reference outfit.

    Args:
        items: Garment dictionaries forming a candidate outfit.
        ref_outfit: Compatible normalized reference outfit dictionary.

    Returns:
        Tuple ``(affinity_bonus, tips)`` where ``affinity_bonus`` is in ``[0.0, 4.5]``.
    """
    if not ref_outfit or not items:
        return (0.0, [])
    ref_colors = [c.lower() for c in (ref_outfit.get("colors") or [])]
    ref_fabrics = [f.lower() for f in (ref_outfit.get("fabrics") or [])]
    ref_fits = {f.lower() for f in (ref_outfit.get("fits") or [])}
    ref_tags = {t.lower() for t in (ref_outfit.get("style_tags") or [])}

    color_pts = 0.0
    if ref_colors:
        for it in items:
            cnames = " ".join(c["name"].lower() for c in extract_item_colors(it))
            if any(rc in cnames for rc in ref_colors):
                color_pts += 0.8
        color_pts = min(1.8, color_pts)

    fabric_hits = 0
    if ref_fabrics:
        seen_f = set()
        for it in items:
            fab = str(it.get("fabric") or "").lower()
            if fab and fab not in seen_f and any(rf in fab or fab in rf for rf in ref_fabrics):
                seen_f.add(fab)
                fabric_hits += 1
    fabric_pts = min(1.2, fabric_hits * 0.6)

    fit_hits = sum(1 for it in items if str(it.get("fit") or "").lower() in ref_fits) if ref_fits else 0
    fit_pts = min(1.0, fit_hits * 0.5)

    item_tags = {str(t).lower() for it in items for t in (it.get("style_tags") or [])}
    tag_pts = min(1.0, len(item_tags.intersection(ref_tags)) * 0.4) if ref_tags else 0.0

    tops_count = sum(1 for it in items if it.get("category") == "tops")
    layer_pts = 0.5 if (ref_outfit.get("is_layered_tops") and tops_count >= 2) else 0.0

    total_bonus = round(min(4.5, color_pts + fabric_pts + fit_pts + tag_pts + layer_pts), 1)
    tips = (
        [f"Vibe Match: Echoes '{ref_outfit.get('title', 'Liked Look')}' palette and silhouette."]
        if total_bonus >= 1.5
        else []
    )
    return (total_bonus, tips)


def _is_winter_holiday_occasion(occasion: str) -> bool:
    """Return whether free-text occasion refers to a winter or cold-season holiday gathering.

    Args:
        occasion: Free-text occasion description.

    Returns:
        ``True`` when winter holiday keywords are detected.
    """
    low = (occasion or "").lower()
    return any(k in low for k in ("christmas", "xmas", "holiday", "thanksgiving", "new year", "hanukkah", "festive"))


def _outfit_core_signature(items: List[Dict[str, Any]]) -> str:
    """Build a deterministic signature identifying an outfit's core garment IDs.

    Args:
        items: Garment dictionaries forming an outfit candidate.

    Returns:
        Comma-separated sorted IDs of tops/bottoms/dresses (or all pieces as fallback).
    """
    core = sorted(
        str(i.get("id", ""))
        for i in items
        if i.get("category") in ("tops", "bottoms", "dresses")
    )
    if not core:
        core = sorted(str(i.get("id", "")) for i in items)
    return ",".join(core)


_FORMAL_COLLARED_RE = re.compile(
    r"\b(?:dress\s+shirts?|button[\s-]?downs?|oxfords?|blazers?|suits?|ties?)\b"
)

_REFINEMENT_DOWN_PHRASES = (
    "too formal",
    "less formal",
    "more casual",
    "casual",
    "relaxed",
    "chill",
    "dressed down",
    "not formal",
    "no collar",
    "no dress shirt",
)

_REFINEMENT_UP_PHRASES = (
    "more formal",
    "dressier",
    "sharper",
    "elevated",
    "dressed up",
    "business",
    "smarter",
)

_AVOID_COLLARED_PHRASES = (
    "no collar",
    "without collar",
    "no collared",
    "no button",
    "no dress shirt",
    "too formal",
    "less formal",
)

_REFINEMENT_COOL_PHRASES = (
    "lighter",
    "cooler",
    "breathable",
    "less heavy",
    "no layers",
)

_REFINEMENT_WARM_RE = re.compile(r"\b(?:warmer|cozy|layered|layering|layers?|cold|chilly)\b")

_REFINEMENT_COLOR_WORDS = (
    "black",
    "dark",
    "monochrome",
    "white",
    "navy",
    "blue",
    "grey",
    "gray",
    "beige",
    "brown",
    "earth",
    "green",
    "olive",
    "red",
    "burgundy",
    "bright",
    "colorful",
)

_REFINEMENT_FIT_WORDS = (
    "oversized",
    "relaxed",
    "baggy",
    "slim",
    "tailored",
    "fitted",
    "boxy",
)

_AVOID_STOP_WORDS = {
    "more",
    "less",
    "very",
    "really",
    "super",
    "too",
    "that",
    "this",
    "what",
    "when",
    "with",
    "into",
    "wear",
    "wearing",
    "like",
    "want",
    "need",
    "good",
    "bad",
    "formal",
    "casual",
    "heavy",
    "layers",
    "layer",
    "anything",
    "something",
}

_AVOID_COLLARED_SKIP_TERMS = {
    "collar",
    "collared",
    "button",
    "button-up",
    "button-down",
    "dress",
    "shirt",
    "shirts",
    "oxford",
    "oxfords",
    "blazer",
    "blazers",
}


def _normalize_target_formality(val: Any) -> Optional[float]:
    """Parse an optional formality slider value into ``[1.0, 5.0]`` when ``>= 1``.

    Args:
        val: Raw target formality input from API or caller.

    Returns:
        Clamped float in ``[1.0, 5.0]``, or ``None`` when unset, invalid, boolean, or ``< 1``.
    """
    if val is None or val == "" or isinstance(val, bool):
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if num != num or num in (float("inf"), float("-inf")) or num < 1.0:
        return None
    return max(1.0, min(5.0, num))


def _is_formal_collared_piece(item: Dict[str, Any]) -> bool:
    """Return whether a garment is a formal collared dress shirt, blazer, suit, or tie.

    Excludes footwear so Oxford dress shoes are not mistaken for Oxford collared shirts.

    Args:
        item: Wardrobe garment dictionary.

    Returns:
        ``True`` when the piece matches formal collared attire keywords.
    """
    if item.get("category") == "shoes":
        return False
    text = f"{item.get('name', '')} {item.get('subcategory', '')}".lower()
    return bool(_FORMAL_COLLARED_RE.search(text))


def _parse_refinement_feedback(feedback: str) -> Dict[str, Any]:
    """Parse free-text restyle feedback into deterministic scoring nudges and a summary.

    Args:
        feedback: Optional user restyle feedback string (capped at 280 characters).

    Returns:
        Dictionary containing ``raw``, ``formality_delta``, ``avoid_collared``,
        ``avoid_terms``, ``warmth_bias``, ``preferred_colors``, ``preferred_fits``,
        and ``summary``.
    """
    raw = str(feedback or "").strip()[:280]
    if not raw:
        return {
            "raw": "",
            "formality_delta": 0.0,
            "avoid_collared": False,
            "avoid_terms": [],
            "warmth_bias": 0,
            "preferred_colors": [],
            "preferred_fits": [],
            "summary": "",
        }
    low = raw.lower()
    if any(p in low for p in _REFINEMENT_DOWN_PHRASES):
        formality_delta = -1.0
    elif any(p in low for p in _REFINEMENT_UP_PHRASES):
        formality_delta = 1.0
    else:
        formality_delta = 0.0

    avoid_collared = any(p in low for p in _AVOID_COLLARED_PHRASES)

    avoid_terms: List[str] = []
    seen_avoid = set()
    for m in re.finditer(r"\b(?:no|without|avoid|not)\s+(?:a\s+|an\s+|the\s+|any\s+|too\s+)?([a-z][a-z-]{2,20})\b", low):
        term = m.group(1)
        if term in _AVOID_STOP_WORDS:
            continue
        if avoid_collared and term in _AVOID_COLLARED_SKIP_TERMS:
            continue
        if term not in seen_avoid:
            seen_avoid.add(term)
            avoid_terms.append(term)
            if len(avoid_terms) >= 8:
                break

    if any(p in low for p in _REFINEMENT_COOL_PHRASES):
        warmth_bias = -1
    elif _REFINEMENT_WARM_RE.search(low):
        warmth_bias = 1
    else:
        warmth_bias = 0

    preferred_colors = [c for c in _REFINEMENT_COLOR_WORDS if re.search(rf"\b{re.escape(c)}\b", low)]
    preferred_fits = [f for f in _REFINEMENT_FIT_WORDS if re.search(rf"\b{re.escape(f)}\b", low)]

    parts: List[str] = []
    if formality_delta < 0:
        parts.append("more casual")
    elif formality_delta > 0:
        parts.append("more formal")
    if avoid_collared:
        parts.append("no collared dress shirts")
    if avoid_terms:
        parts.append(f"avoid {', '.join(avoid_terms)}")
    if warmth_bias > 0:
        parts.append("warmer / layered")
    elif warmth_bias < 0:
        parts.append("lighter / cooler")
    if preferred_colors:
        parts.append(f"colors: {', '.join(preferred_colors)}")
    if preferred_fits:
        parts.append(f"fit: {', '.join(preferred_fits)}")

    return {
        "raw": raw,
        "formality_delta": formality_delta,
        "avoid_collared": avoid_collared,
        "avoid_terms": avoid_terms,
        "warmth_bias": warmth_bias,
        "preferred_colors": preferred_colors,
        "preferred_fits": preferred_fits,
        "summary": "; ".join(parts) if parts else raw,
    }


def _item_matches_color_pref(item: Dict[str, Any], pref_colors: List[str]) -> bool:
    """Return whether a garment matches any requested color family preference.

    Args:
        item: Wardrobe garment dictionary.
        pref_colors: List of preferred color words from parsed refinement feedback.

    Returns:
        ``True`` when at least one preferred color matches the garment's colors.
    """
    if not pref_colors:
        return False
    cnames = " ".join(c["name"].lower() for c in extract_item_colors(item))
    hay = f"{cnames} {item.get('primary_color', '')}".lower()
    groups = {
        "dark": ("black", "charcoal", "navy", "espresso", "chocolate", "burgundy", "oxblood", "forest", "slate", "midnight", "dark"),
        "monochrome": ("black", "white", "grey", "gray", "charcoal", "ivory", "silver"),
        "earth": ("olive", "khaki", "sand", "camel", "brown", "espresso", "rust", "terracotta", "tan", "beige", "taupe", "sage", "forest"),
        "bright": ("red", "blue", "green", "yellow", "orange", "purple", "pink", "coral", "teal", "cobalt", "emerald", "burgundy", "wine", "rust"),
        "colorful": ("red", "blue", "green", "yellow", "orange", "purple", "pink", "coral", "teal", "cobalt", "emerald", "burgundy", "wine", "rust"),
        "grey": ("grey", "gray", "charcoal", "slate"),
        "gray": ("grey", "gray", "charcoal", "slate"),
    }
    for pref in pref_colors:
        targets = groups.get(pref, (pref,))
        if any(t in hay for t in targets):
            return True
    return False


def _item_matches_fit_pref(item: Dict[str, Any], pref_fits: List[str]) -> bool:
    """Return whether a garment matches any requested fit preference.

    Args:
        item: Wardrobe garment dictionary.
        pref_fits: List of preferred fit words from parsed refinement feedback.

    Returns:
        ``True`` when the garment's fit or descriptor text matches a requested fit.
    """
    if not pref_fits:
        return False
    hay = f"{item.get('fit', '')} {item.get('name', '')} {item.get('subcategory', '')}".lower()
    groups = {
        "baggy": ("baggy", "oversized", "relaxed", "wide"),
        "fitted": ("fitted", "slim", "tailored"),
    }
    for pref in pref_fits:
        targets = groups.get(pref, (pref,))
        if any(t in hay for t in targets):
            return True
    return False


def _item_matches_warmth_bias(item: Dict[str, Any], warmth_bias: int) -> bool:
    """Return whether a garment aligns with a warmer (``+1``) or lighter (``-1``) bias.

    Args:
        item: Wardrobe garment dictionary.
        warmth_bias: ``1`` for warmer/layered, ``-1`` for lighter/cooler, ``0`` for neutral.

    Returns:
        ``True`` when the garment aligns with ``warmth_bias``.
    """
    if not warmth_bias:
        return False
    wtags = {str(t).lower() for t in (item.get("weather_tags") or [])}
    text = f"{item.get('name', '')} {item.get('subcategory', '')} {item.get('fabric', '')}".lower()
    if warmth_bias > 0:
        return (
            item.get("category") == "outerwear"
            or _infer_top_layer_role(item) == "midlayer"
            or "insulated" in wtags
            or "windproof" in wtags
            or any(
                k in text
                for k in ("wool", "cashmere", "fleece", "knit", "sweater", "flannel", "corduroy", "hoodie", "jacket", "coat", "heavy", "thermal", "insulated")
            )
        )
    return "breathable" in wtags or any(
        k in text
        for k in ("linen", "cotton", "t-shirt", "tee", "tank", "shorts", "light", "sheer", "mesh", "short sleeve", "short-sleeve")
    )


def _item_matches_avoid_terms(item: Dict[str, Any], avoid_terms: List[str]) -> bool:
    """Return whether a garment matches any avoided keyword from refinement feedback.

    Args:
        item: Wardrobe garment dictionary.
        avoid_terms: List of avoided words extracted from user feedback.

    Returns:
        ``True`` when any avoided word matches the item's text, color, or style tags.
    """
    if not avoid_terms:
        return False
    cnames = " ".join(c["name"].lower() for c in extract_item_colors(item))
    tags = " ".join(str(t).lower() for t in (item.get("style_tags") or []))
    hay = f"{item.get('name', '')} {item.get('subcategory', '')} {item.get('fabric', '')} {item.get('pattern', '')} {cnames} {tags}".lower()
    return any(re.search(rf"\b{re.escape(term)}s?\b", hay) for term in avoid_terms)


def _score_refinement_bias(item: Dict[str, Any], refinement: Optional[Dict[str, Any]]) -> float:
    """Compute the deterministic per-item score adjustment from parsed refinement feedback.

    Args:
        item: Wardrobe garment dictionary.
        refinement: Parsed refinement dictionary from ``_parse_refinement_feedback``.

    Returns:
        Floating-point score adjustment to apply during category ranking.
    """
    if not refinement:
        return 0.0
    delta = 0.0
    if refinement.get("avoid_collared") and _is_formal_collared_piece(item):
        delta -= 5.5
    if _item_matches_avoid_terms(item, refinement.get("avoid_terms") or []):
        delta -= 7.0
    if _item_matches_color_pref(item, refinement.get("preferred_colors") or []):
        delta += 3.5
    if _item_matches_fit_pref(item, refinement.get("preferred_fits") or []):
        delta += 2.5
    if _item_matches_warmth_bias(item, int(refinement.get("warmth_bias") or 0)):
        delta += 3.5
    return delta


def _score_combo_refinement_bias(items: List[Dict[str, Any]], refinement: Optional[Dict[str, Any]]) -> float:
    """Compute the deterministic outfit-level score adjustment from parsed refinement feedback.

    Args:
        items: List of garment dictionaries forming a candidate outfit.
        refinement: Parsed refinement dictionary from ``_parse_refinement_feedback``.

    Returns:
        Floating-point score adjustment to apply during Stage 1/Stage 2 outfit scoring.
    """
    if not refinement or not items:
        return 0.0
    delta = 0.0
    avoid_collared = bool(refinement.get("avoid_collared"))
    avoid_terms = refinement.get("avoid_terms") or []
    pref_colors = refinement.get("preferred_colors") or []
    pref_fits = refinement.get("preferred_fits") or []
    warmth_bias = int(refinement.get("warmth_bias") or 0)

    for it in items:
        if avoid_collared and _is_formal_collared_piece(it):
            delta -= 5.5
        if _item_matches_avoid_terms(it, avoid_terms):
            delta -= 7.0
        if _item_matches_color_pref(it, pref_colors):
            delta += 3.5
        if _item_matches_fit_pref(it, pref_fits):
            delta += 2.5

    if warmth_bias > 0:
        has_outer = any(i.get("category") == "outerwear" for i in items)
        tops_count = sum(1 for i in items if i.get("category") == "tops")
        if has_outer or tops_count >= 2 or any(_item_matches_warmth_bias(i, 1) for i in items):
            delta += 3.5
    elif warmth_bias < 0:
        has_outer = any(i.get("category") == "outerwear" for i in items)
        tops_count = sum(1 for i in items if i.get("category") == "tops")
        if not has_outer and tops_count <= 1 and any(_item_matches_warmth_bias(i, -1) for i in items):
            delta += 3.5
    return delta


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
        (("interview", "presentation", "client", "boardroom", "conference"), 3.6, "Work / Smart Tailored", ["tailored", "smart", "classic", "minimal"]),
        (("work", "office", "business"), 3.2, "Work / Office", ["tailored", "smart", "classic", "minimal"]),
        (("christmas", "xmas", "holiday", "thanksgiving", "new year", "hanukkah", "festive", "party", "celebration", "reception", "gathering", "family", "birthday", "banquet"), 3.2, "Holiday / Party Gathering", ["elevated", "classic", "smart", "cozy", "layered", "tailored"]),
        (("date", "dinner", "gallery", "museum", "theater", "bar", "night out", "anniversary"), 2.9, "Date / Evening Out", ["elevated", "chic", "date", "tailored"]),
        (("brunch", "coffee", "lunch", "shopping", "casual", "hangout", "weekend", "walk"), 2.0, "Casual Daytime", ["casual", "everyday", "90s", "relaxed"]),
        (("gym", "workout", "run", "hike", "errand", "flight", "travel", "airport"), 1.3, "Active / Travel Comfort", ["athleisure", "sporty", "comfort", "utility", "travel"]),
        (("rain", "commute", "outdoor", "festival", "concert"), 2.1, "Outdoor / All-Weather", ["utility", "layered", "street"]),
    ]
    for keywords, target_form, label, tags in mapping:
        if any(k in low for k in keywords):
            return (target_form, label, tags)
    return (2.5, occasion.title(), ["elevated", "casual"])


def _score_weather_fit(
    items: List[Dict[str, Any]],
    temp_f: int,
    condition: str,
    time_of_day: str = "all_day",
    comfort_thresholds: Optional[Dict[str, int]] = None,
    wind_mph: Optional[int] = None,
) -> Tuple[float, List[str]]:
    """Score how well an outfit candidate handles temperature, wind chill, rain, and time of day (0-24).

    Uses personalized ``comfort_thresholds`` (default ``58–76°F``) to penalize warm-weather
    garments in cold weather, separate windproofing from thermal insulation, reward wind-blocking
    layers during breezy/windy weather (including rainy+windy combos), and penalize a bare tee
    paired only with a thin unlined utility/windbreaker shell below ``deep_cold_cut``.

    Args:
        items: List of garment dictionaries forming a candidate outfit.
        temp_f: Ambient temperature in degrees Fahrenheit.
        condition: Weather condition label (e.g. ``"mild"``, ``"rainy"``, ``"windy"``).
        time_of_day: Time-of-day selector used for evening/night cooling adjustments.
        comfort_thresholds: Optional derived thresholds from ``_resolve_comfort_thresholds``.
        wind_mph: Optional live or manual wind speed in mph.

    Returns:
        A ``(weather_score, applied_tips)`` tuple.
    """
    score = 16.0
    tips: List[str] = []
    cond = (condition or "mild").lower()
    norm_wind = _normalize_wind_mph(wind_mph)
    eff_temp = _effective_temp_f(temp_f, cond, time_of_day, wind_mph=norm_wind)
    is_windy = _is_windy_weather(cond, norm_wind)
    strong_wind = (norm_wind is not None and norm_wind >= 18) or ("wind" in cond)
    ct = comfort_thresholds or _resolve_comfort_thresholds(None)
    cold_cut = ct["cold_layer_cut"]
    deep_cold_cut = ct["deep_cold_cut"]
    warm_fabric_cut = ct["warm_fabric_cut"]
    shorts_cut = ct["shorts_cut"]
    hot_cut = ct["hot_cut"]
    hot_two_tops_pen = ct["hot_two_tops_pen"]

    outers = [i for i in items if i.get("category") == "outerwear"]
    tops = [i for i in items if i.get("category") == "tops"]
    has_outer = bool(outers)
    all_weather_tags = {str(tag).lower() for i in items for tag in (i.get("weather_tags") or [])}
    all_text = " ".join(
        f"{i.get('name','')} {i.get('subcategory','')} {i.get('fabric','')}".lower()
        for i in items
    )

    in_range_count = 0
    for it in items:
        tmin = _safe_int(it.get("temp_min_f", 45), 45)
        tmax = _safe_int(it.get("temp_max_f", 82), 82)
        if tmin - 5 <= eff_temp <= tmax + 5:
            in_range_count += 1
        elif eff_temp < tmin - 14:
            score -= 8.0
        elif eff_temp < tmin - 6:
            score -= 5.0
        elif eff_temp > tmax + 12:
            score -= 4.0

        seasons = {str(s).lower() for s in (it.get("seasons") or [])}
        if eff_temp <= warm_fabric_cut and seasons == {"summer"}:
            score -= 5.0
    if items:
        score += (in_range_count / len(items)) * 4.0

    if eff_temp <= shorts_cut:
        if any(_is_shorts_bottom(i) for i in items):
            score -= 18.0 if eff_temp <= warm_fabric_cut else 14.0
        if any(_is_open_sandal(i) for i in items):
            score -= 10.0
        if any(_is_sleeveless_top(i) for i in items):
            score -= 3.0 if has_outer else 8.0

    is_wet_or_windy = any(k in cond for k in ("rain", "snow")) or is_windy
    standalone_hoodie_floor = max(42, deep_cold_cut - 4)
    if eff_temp <= cold_cut:
        if has_outer:
            score += 3.5
            tips.append(f"Thermal Layering: Outerwear included for {temp_f}°F temperatures.")
        elif _has_warm_layered_tops(items) and eff_temp >= standalone_hoodie_floor and not is_wet_or_windy:
            score += 1.5
            tips.append(
                "Hoodie / Midlayer Warmth: Layered base and warm top handle cool dry weather without forcing an extra jacket."
            )
        else:
            score -= 5.0
        if eff_temp <= warm_fabric_cut and any(
            k in all_text or k in all_weather_tags
            for k in ("wool", "cashmere", "fleece", "knit", "sweater", "flannel", "corduroy", "insulated")
        ):
            score += 2.5
        if eff_temp <= deep_cold_cut:
            has_insulated = any(_is_insulated_or_heavy_outer(o) for o in outers)
            has_warm_mid = _has_warm_midlayer_top(tops)
            has_only_light_shell = has_outer and not has_insulated and all(_is_light_shell_outer(o) for o in outers)
            if has_insulated or (has_outer and (len(tops) >= 2 or has_warm_mid)):
                score += 2.5
                tips.append(f"Cold-Weather Insulation: Heavy coat or layered warmth selected for {temp_f}°F.")
            elif has_only_light_shell and len(tops) < 2 and not has_warm_mid:
                score -= 4.5
    elif eff_temp >= hot_cut:
        if has_outer:
            score -= 5.5
        if "breathable" in all_weather_tags or any(f in all_text for f in ("linen", "cotton", "short")):
            score += 3.0
            tips.append(f"Warm-Weather Breathability: Lightweight fabrics keep {temp_f}°F comfortable.")

    if "rain" in cond or "snow" in cond:
        if "waterproof" in all_weather_tags or "water-resistant" in all_weather_tags:
            score += 3.5
            tips.append(f"Weather Protection: Water-resistant piece selected for {cond} conditions.")
        elif has_outer:
            score += 1.0
        else:
            score -= 4.0
        if any(_is_open_sandal(i) for i in items) or "suede" in all_text:
            score -= 5.0
    elif "hot" in cond or "humid" in cond:
        if "wool" in all_text or "fleece" in all_text:
            score -= 6.0
        elif "breathable" in all_weather_tags:
            score += 2.5

    if is_windy:
        if "windproof" in all_weather_tags:
            score += 3.0 if strong_wind else 2.5
            tips.append(
                f"Wind-Ready Layer: Windproof outer blocks {norm_wind} mph wind chill."
                if norm_wind is not None
                else "Wind-Ready Layer: Outer layer blocks wind chill."
            )
        elif has_outer:
            score += 2.5 if strong_wind else 2.0
            tips.append(
                f"Wind-Ready Layer: Outer layer helps block {norm_wind} mph wind."
                if norm_wind is not None
                else "Wind-Ready Layer: Outer layer blocks wind chill."
            )
        elif strong_wind and eff_temp <= shorts_cut:
            score -= 2.5

    if len(tops) >= 2 and _is_valid_top_layer_pair(tops[0], tops[1]):
        if eff_temp <= shorts_cut:
            score += 3.0
            tips.append("Smart Top Layering: Base layer paired under midlayer for comfortable warmth.")
        elif eff_temp >= hot_two_tops_pen:
            score -= 5.0

    return (round(max(0.0, min(24.0, score)), 1), tips)


def _score_occasion_fit(
    items: List[Dict[str, Any]],
    occasion: str,
    target_formality: Optional[float] = None,
    refinement: Optional[Dict[str, Any]] = None,
) -> Tuple[float, List[str]]:
    """Score formality alignment and cross-piece formality cohesion for an occasion (0-20).

    Args:
        items: List of garment dictionaries forming a candidate outfit.
        occasion: Target occasion string.
        target_formality: Optional explicit formality target override (1.0-5.0).
        refinement: Optional parsed refinement feedback dictionary.

    Returns:
        A ``(occasion_score, applied_tips)`` tuple.
    """
    inferred_form, occ_label, occ_tags = _infer_occasion_target(occasion)
    norm_tf = _normalize_target_formality(target_formality)
    fb_delta = float(refinement.get("formality_delta") or 0.0) if refinement else 0.0
    target_form = max(1.0, min(5.0, (norm_tf if norm_tf is not None else inferred_form) + fb_delta))
    formalities = [_safe_int(i.get("formality", 2), 2) for i in items]
    avg_form = sum(formalities) / len(formalities)
    form_diff = abs(avg_form - target_form)
    score = max(4.0, 15.0 - form_diff * 4.0)

    spread = max(formalities) - min(formalities)
    if spread >= 3:
        score -= 3.5
    elif spread <= 1:
        score += 2.5

    item_tags = {
        str(t).lower()
        for i in items
        for t in (i.get("style_tags") or [])
    }
    overlap = len(item_tags.intersection(occ_tags))
    score += min(3.0, overlap * 1.2)

    is_winter_holiday = _is_winter_holiday_occasion(occasion)
    if target_form >= 3.0:
        if any(_is_shorts_bottom(i) for i in items):
            score -= 10.0 if is_winter_holiday else 8.0
        if any(_is_open_sandal(i) for i in items):
            score -= 10.0 if is_winter_holiday else 8.0
    if target_form <= 2.5:
        for it in items:
            if _is_formal_collared_piece(it):
                score -= 3.5
    if is_winter_holiday and any({str(s).lower() for s in (i.get("seasons") or [])} == {"summer"} for i in items):
        score -= 4.0

    tips = [f"Occasion Fit ({occ_label}): Piece formalities align at {avg_form:.1f}/5."]
    return (round(max(0.0, min(20.0, score)), 1), tips)


def _score_proportion_texture(items: List[Dict[str, Any]]) -> Tuple[float, List[str]]:
    """Score silhouette proportion balance and fabric texture contrast (0-10).

    Uses the outermost top when multiple tops are layered so top/bottom volume balance
    reflects the visible silhouette while still scoring texture contrast across all pieces.

    Args:
        items: List of garment dictionaries forming a candidate outfit.

    Returns:
        A ``(proportion_score, applied_tips)`` tuple.
    """
    score = 6.0
    tips: List[str] = []
    tops = [i for i in items if i.get("category") == "tops"]
    top = tops[-1] if tops else None
    bottom = next((i for i in items if i.get("category") == "bottoms"), None)
    outer = next((i for i in items if i.get("category") == "outerwear"), None)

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

    if outer and any(_is_hooded_garment(t) for t in tops) and _is_high_neck_or_zip_collar_outer(outer):
        score -= 6.5

    return (round(max(0.0, min(10.0, score)), 1), tips)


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


def _rank_category_pool(
    items: List[Dict[str, Any]],
    category: str,
    eff_temp: int,
    condition: str,
    target_form: float,
    occ_tags: List[str],
    trend_key: str,
    anchor_id: Optional[str] = None,
    exclude_item_ids: Optional[set] = None,
    is_winter_holiday: bool = False,
    refinement: Optional[Dict[str, Any]] = None,
    comfort_thresholds: Optional[Dict[str, int]] = None,
    wind_mph: Optional[int] = None,
    reference_outfit: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Filter and rank every wardrobe item in one category by weather, occasion, and trend fit.

    Inspects the full category pool (never slicing before filtering), respects personalized
    comfort temperature cutoffs, promotes insulated outerwear over thin unlined shells in
    deep cold, and excludes shorts, open sandals, or sleeveless tops when alternatives exist.

    Args:
        items: Full list of wardrobe items belonging to ``category``.
        category: Canonical wardrobe category name.
        eff_temp: Effective feels-like temperature in degrees Fahrenheit.
        condition: Lowercase weather condition keyword.
        target_form: Target formality score (1-5) for the requested occasion.
        occ_tags: Style tags preferred for the requested occasion.
        trend_key: Selected trend profile key.
        anchor_id: Optional item ID that must remain pinned at the front.
        exclude_item_ids: Optional set of item IDs to gently deprioritize for rotation.
        is_winter_holiday: Whether the occasion specifies a winter/holiday gathering.
        refinement: Optional parsed refinement feedback dictionary.
        comfort_thresholds: Optional derived thresholds from ``_resolve_comfort_thresholds``.

    Returns:
        Sorted list of items starting with the best weather/occasion matches.
    """
    if not items:
        return []
    ct = comfort_thresholds or _resolve_comfort_thresholds(None)
    cold_cut = ct["cold_layer_cut"]
    deep_cold_cut = ct["deep_cold_cut"]
    warm_fabric_cut = ct["warm_fabric_cut"]
    shorts_cut = ct["shorts_cut"]
    disqualify_shorts_cut = ct["disqualify_shorts_cut"]
    hot_cut = ct["hot_cut"]

    excluded_ids = exclude_item_ids or set()
    profile = TREND_PROFILES.get(trend_key, TREND_PROFILES["balanced"])
    disqualify_shorts = eff_temp <= disqualify_shorts_cut or target_form >= 3.0 or is_winter_holiday
    disqualify_sandals = (
        eff_temp <= disqualify_shorts_cut
        or target_form >= 3.0
        or is_winter_holiday
        or "rain" in condition
        or "snow" in condition
    )
    disqualify_sleeveless = eff_temp <= cold_cut

    def _is_disqualified(it: Dict[str, Any]) -> bool:
        """Return whether an item should be excluded when suitable alternatives exist."""
        if anchor_id and it.get("id") == anchor_id:
            return False
        if category == "bottoms" and disqualify_shorts and _is_shorts_bottom(it):
            return True
        if category == "shoes" and disqualify_sandals and _is_open_sandal(it):
            return True
        if category == "tops" and disqualify_sleeveless and _is_sleeveless_top(it):
            return True
        return False

    eligible = [it for it in items if not _is_disqualified(it)]
    pool = eligible if eligible else list(items)

    def _item_rank_score(it: Dict[str, Any]) -> float:
        """Compute individual weather, formality, and trend suitability score for ranking."""
        if anchor_id and it.get("id") == anchor_id:
            return 1000.0
        s = 0.0
        tmin = _safe_int(it.get("temp_min_f", 45), 45)
        tmax = _safe_int(it.get("temp_max_f", 82), 82)
        if tmin - 5 <= eff_temp <= tmax + 5:
            s += 8.0
        elif eff_temp < tmin - 14:
            s -= 12.0
        elif eff_temp < tmin - 6:
            s -= 7.0
        elif eff_temp > tmax + 12:
            s -= 6.0

        seasons = {str(x).lower() for x in (it.get("seasons") or [])}
        if (eff_temp <= warm_fabric_cut or is_winter_holiday) and seasons == {"summer"}:
            s -= 8.0
        elif eff_temp <= warm_fabric_cut and ("winter" in seasons or "fall" in seasons):
            s += 3.0
        elif eff_temp >= hot_cut and "summer" in seasons:
            s += 3.0

        if eff_temp <= shorts_cut or is_winter_holiday:
            if _is_shorts_bottom(it):
                s -= 20.0
            if _is_open_sandal(it):
                s -= 14.0
            if _is_sleeveless_top(it):
                s -= 6.0

        form = _safe_int(it.get("formality", 2), 2)
        s += max(-4.0, 5.0 - abs(form - target_form) * 2.2)
        if target_form <= 2.5 and _is_formal_collared_piece(it):
            s -= 3.5

        tags = {str(t).lower() for t in (it.get("style_tags") or [])}
        wtags = {str(t).lower() for t in (it.get("weather_tags") or [])}
        text = f"{it.get('name', '')} {it.get('subcategory', '')} {it.get('fabric', '')}".lower()
        s += min(3.0, len(tags.intersection(occ_tags)) * 1.1)
        cnames = " ".join(c["name"].lower() for c in extract_item_colors(it))
        if any(pc in cnames for pc in profile["preferred_colors"]):
            s += 1.5
        if any(pt in tags for pt in profile["preferred_tags"]):
            s += 1.0
        if str(it.get("fit", "")).lower() in profile["preferred_fits"]:
            s += 0.6

        if ("rain" in condition or "snow" in condition) and ("waterproof" in wtags or "water-resistant" in wtags):
            s += 4.0
        norm_wind = _normalize_wind_mph(wind_mph)
        is_windy = _is_windy_weather(condition, norm_wind)
        strong_wind = (norm_wind is not None and norm_wind >= 18) or ("wind" in condition)
        if is_windy:
            if "windproof" in wtags:
                s += 3.5 if strong_wind else 3.0
            elif category == "outerwear" and eff_temp <= shorts_cut:
                s += 1.5
        if eff_temp <= warm_fabric_cut and any(k in text for k in ("wool", "cashmere", "fleece", "knit", "sweater", "flannel", "corduroy", "insulated")):
            s += 2.5
        if category == "outerwear" and eff_temp <= deep_cold_cut:
            if _is_insulated_or_heavy_outer(it):
                s += 3.5
            elif _is_light_shell_outer(it):
                s -= 2.0

        s += _score_refinement_bias(it, refinement)
        if reference_outfit:
            s += _score_reference_outfit_item_affinity(it, reference_outfit)

        if it.get("id") in excluded_ids:
            s -= 1.5
        return s

    return sorted(pool, key=_item_rank_score, reverse=True)


def _build_swap_options(
    combo: List[Dict[str, Any]],
    by_cat: Dict[str, List[Dict[str, Any]]],
    ranked_by_cat: Optional[Dict[str, List[Dict[str, Any]]]] = None,
) -> Dict[str, List[Dict[str, Any]]]:
    """Build per-category alternative wardrobe items so users can swap pieces in an outfit.

    Weather- and occasion-ranked alternatives appear first, followed by any deprioritized
    items (such as shorts in cold weather) so every bottom remains reachable without hiding
    pants or trousers behind arbitrary upload-order slices.

    Args:
        combo: Garment items currently in the outfit.
        by_cat: Full wardrobe items grouped by canonical category.
        ranked_by_cat: Optional weather/occasion-ranked pools keyed by category.

    Returns:
        Dictionary mapping each category present in ``combo`` to up to 24 swap candidates.
    """
    selected_ids = {i["id"] for i in combo}
    swaps: Dict[str, List[Dict[str, Any]]] = {}
    for it in combo:
        cat = it["category"]
        ordered: List[Dict[str, Any]] = []
        seen_ids = set(selected_ids)
        if ranked_by_cat and ranked_by_cat.get(cat):
            for cand in ranked_by_cat[cat]:
                if cand["id"] not in seen_ids:
                    ordered.append(cand)
                    seen_ids.add(cand["id"])
        for cand in by_cat.get(cat, []):
            if cand["id"] not in seen_ids:
                ordered.append(cand)
                seen_ids.add(cand["id"])
        swaps[cat] = [
            {
                "id": a["id"],
                "name": a["name"],
                "subcategory": a.get("subcategory", ""),
                "colors": extract_item_colors(a),
                "primary_color": a.get("primary_color", ""),
                "primary_hex": a.get("primary_hex", "#3F3F46"),
                "image_data": a.get("image_data") or a.get("image_path") or "",
            }
            for a in ordered[:24]
        ]
    return swaps


def _build_scored_outfit_candidates(
    wardrobe: List[Dict[str, Any]],
    occasion: str = "",
    temp_f: int = 68,
    condition: str = "mild",
    trend: str = "balanced",
    anchor_item_id: Optional[str] = None,
    time_of_day: str = "all_day",
    exclude_item_ids: Optional[set] = None,
    ranked_out: Optional[Dict[str, List[Dict[str, Any]]]] = None,
    target_formality: Optional[float] = None,
    refinement_feedback: str = "",
    comfort_thresholds: Optional[Dict[str, int]] = None,
    wind_mph: Optional[int] = None,
    reference_outfit: Optional[Dict[str, Any]] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, List[Dict[str, Any]]]]:
    """Generate and rank outfit combinations using full-closet filtering and two-stage scoring.

    Stage 1 evaluates 100% of every category pool via ``_rank_category_pool`` and scores all
    top/bottom (and dress) cores, keeping a diverse set of top cores. Stage 2 attaches
    outerwear, shoes, and accessories without arbitrary cartesian truncation.

    Args:
        wardrobe: List of wardrobe garment dictionaries.
        occasion: Optional occasion text.
        temp_f: Ambient temperature in degrees Fahrenheit.
        condition: Weather condition label.
        trend: Selected trend profile key.
        anchor_item_id: Optional garment ID that must appear in returned combinations.
        time_of_day: Time-of-day selector (``"all_day"``, ``"day"``, ``"night"``, etc.).
        exclude_item_ids: Optional set of item IDs to gently deprioritize for repeat rotation.
        ranked_out: Optional dict populated in place with ranked category pools for swaps.
        target_formality: Optional explicit formality slider target (1.0-5.0).
        refinement_feedback: Optional free-text restyle feedback string.
        comfort_thresholds: Optional derived thresholds from ``_resolve_comfort_thresholds``.

    Returns:
        A ``(scored_candidates, items_by_category)`` tuple sorted descending by score.
    """
    ct = comfort_thresholds or _resolve_comfort_thresholds(None)
    shorts_cut = ct["shorts_cut"]
    hot_cut = ct["hot_cut"]
    allow_two_tops_cut = ct["allow_two_tops_cut"]
    allow_two_tops_ceil = ct["allow_two_tops_ceil"]
    standalone_hoodie_floor = max(42, ct["deep_cold_cut"] - 4)

    by_cat: Dict[str, List[Dict[str, Any]]] = {c: [] for c in CATEGORIES}
    for item in wardrobe:
        if not isinstance(item, dict):
            continue
        cat = item.get("category", "tops")
        if cat in by_cat:
            by_cat[cat].append(item)

    anchor_item = next((i for i in wardrobe if isinstance(i, dict) and i.get("id") == anchor_item_id), None)
    anchor_id = anchor_item["id"] if anchor_item else None
    cond_low = (condition or "mild").lower()
    norm_wind = _normalize_wind_mph(wind_mph)
    eff_temp = _effective_temp_f(temp_f, cond_low, time_of_day, wind_mph=norm_wind)
    is_windy_wx = _is_windy_weather(cond_low, norm_wind)
    inferred_form, _occ_label, occ_tags = _infer_occasion_target(occasion)
    norm_tf = _normalize_target_formality(target_formality)
    parsed_fb = _parse_refinement_feedback(refinement_feedback)
    effective_target_form = max(
        1.0,
        min(5.0, (norm_tf if norm_tf is not None else inferred_form) + parsed_fb["formality_delta"]),
    )
    is_winter_holiday = _is_winter_holiday_occasion(occasion)

    ranked_by_cat: Dict[str, List[Dict[str, Any]]] = {
        c: _rank_category_pool(
            by_cat[c],
            c,
            eff_temp=eff_temp,
            condition=cond_low,
            target_form=effective_target_form,
            occ_tags=occ_tags,
            trend_key=trend,
            anchor_id=anchor_id,
            exclude_item_ids=exclude_item_ids,
            is_winter_holiday=is_winter_holiday,
            refinement=parsed_fb,
            comfort_thresholds=ct,
            wind_mph=norm_wind,
            reference_outfit=reference_outfit,
        )
        for c in CATEGORIES
    }
    if ranked_out is not None:
        ranked_out.update(ranked_by_cat)

    need_outer = (
        eff_temp <= ct["cold_layer_cut"]
        or "rain" in cond_low
        or "snow" in cond_low
        or (is_windy_wx and eff_temp <= shorts_cut + 6)
    )
    if anchor_item and anchor_item.get("category") == "outerwear":
        outer_choices: List[Optional[Dict[str, Any]]] = [anchor_item]
    elif eff_temp >= hot_cut and "rain" not in cond_low and not is_windy_wx:
        outer_choices = [None]
    elif need_outer and ranked_by_cat["outerwear"]:
        outer_choices = ranked_by_cat["outerwear"][:5]
    else:
        outer_choices = [None] + ranked_by_cat["outerwear"][:4]

    if anchor_item and anchor_item.get("category") == "shoes":
        shoe_choices: List[Optional[Dict[str, Any]]] = [anchor_item]
    else:
        shoe_choices = ranked_by_cat["shoes"][:5] if ranked_by_cat["shoes"] else [None]

    if anchor_item and anchor_item.get("category") == "accessories":
        acc_choices: List[Optional[Dict[str, Any]]] = [anchor_item]
    else:
        acc_choices = [None] + ranked_by_cat["accessories"][:3]

    # Stage 1: Score all core combinations (single-top, layered two-top, and dress) and keep top diverse cores.
    has_base_capable_top = any(_is_base_capable_top(t) for t in ranked_by_cat["tops"])
    has_layerable_base = any(_infer_top_layer_role(t) in ("base", "both") for t in ranked_by_cat["tops"])
    anchor_is_midlayer = bool(
        anchor_item and anchor_item.get("category") == "tops" and _infer_top_layer_role(anchor_item) == "midlayer"
    )
    allow_two_tops = (anchor_is_midlayer and has_layerable_base) or (
        eff_temp < allow_two_tops_ceil and (
            eff_temp <= allow_two_tops_cut
            or trend in ("preppy-layered", "90s-relaxed", "utility-earth")
            or is_winter_holiday
        )
    )
    core_scored: List[Tuple[float, List[Dict[str, Any]], bool]] = []
    if ranked_by_cat["tops"] and ranked_by_cat["bottoms"]:
        if not (anchor_is_midlayer and has_layerable_base):
            if anchor_item and anchor_item.get("category") == "tops":
                tops = [anchor_item]
            elif has_base_capable_top:
                tops = [t for t in ranked_by_cat["tops"] if _is_base_capable_top(t)][:14]
            else:
                tops = ranked_by_cat["tops"][:14]
            bottoms = [anchor_item] if (anchor_item and anchor_item.get("category") == "bottoms") else ranked_by_cat["bottoms"][:12]
            for top, bottom in itertools.product(tops, bottoms):
                core = [top, bottom]
                c_score = evaluate_palette_harmony(core)["score"]
                wx_s, _ = _score_weather_fit(
                    core, temp_f, condition, time_of_day=time_of_day, comfort_thresholds=ct, wind_mph=norm_wind
                )
                occ_s, _ = _score_occasion_fit(core, occasion, target_formality=norm_tf, refinement=parsed_fb)
                prop_s, _ = _score_proportion_texture(core)
                fb_s = _score_combo_refinement_bias(core, parsed_fb)
                ref_s, _ = _score_reference_outfit_affinity(core, reference_outfit)
                core_scored.append((c_score + wx_s + occ_s + prop_s + fb_s + ref_s, core, False))

        if allow_two_tops and len(ranked_by_cat["tops"]) >= 2:
            top_pool = list(ranked_by_cat["tops"][:12])
            if anchor_item and anchor_item.get("category") == "tops" and all(
                t.get("id") != anchor_item.get("id") for t in top_pool
            ):
                top_pool.insert(0, anchor_item)
            base_tops = [t for t in top_pool if _infer_top_layer_role(t) in ("base", "both")][:6]
            mid_tops = [t for t in top_pool if _infer_top_layer_role(t) in ("midlayer", "both")][:6]
            if anchor_item and anchor_item.get("category") == "tops":
                anchor_role = _infer_top_layer_role(anchor_item)
                if anchor_role in ("base", "both") and all(t.get("id") != anchor_id for t in base_tops):
                    base_tops = [anchor_item] + base_tops[:5]
                if anchor_role in ("midlayer", "both") and all(t.get("id") != anchor_id for t in mid_tops):
                    mid_tops = [anchor_item] + mid_tops[:5]
            layered_bottoms = (
                [anchor_item]
                if (anchor_item and anchor_item.get("category") == "bottoms")
                else ranked_by_cat["bottoms"][:10]
            )
            for base_top, mid_top, bottom in itertools.product(base_tops, mid_tops, layered_bottoms):
                if not _is_valid_top_layer_pair(base_top, mid_top):
                    continue
                if anchor_item and anchor_item.get("category") == "tops" and anchor_id not in (
                    base_top.get("id"),
                    mid_top.get("id"),
                ):
                    continue
                core = [base_top, mid_top, bottom]
                c_score = evaluate_palette_harmony(core)["score"]
                wx_s, _ = _score_weather_fit(
                    core, temp_f, condition, time_of_day=time_of_day, comfort_thresholds=ct, wind_mph=norm_wind
                )
                occ_s, _ = _score_occasion_fit(core, occasion, target_formality=norm_tf, refinement=parsed_fb)
                prop_s, _ = _score_proportion_texture(core)
                fb_s = _score_combo_refinement_bias(core, parsed_fb)
                ref_s, _ = _score_reference_outfit_affinity(core, reference_outfit)
                core_scored.append((c_score + wx_s + occ_s + prop_s + fb_s + ref_s, core, True))

    if ranked_by_cat["dresses"]:
        dresses = [anchor_item] if (anchor_item and anchor_item.get("category") == "dresses") else ranked_by_cat["dresses"][:10]
        for dress in dresses:
            core = [dress]
            c_score = evaluate_palette_harmony(core)["score"]
            wx_s, _ = _score_weather_fit(
                core, temp_f, condition, time_of_day=time_of_day, comfort_thresholds=ct, wind_mph=norm_wind
            )
            occ_s, _ = _score_occasion_fit(core, occasion, target_formality=norm_tf, refinement=parsed_fb)
            fb_s = _score_combo_refinement_bias(core, parsed_fb)
            ref_s, _ = _score_reference_outfit_affinity(core, reference_outfit)
            core_scored.append((c_score + wx_s + occ_s + 5.0 + fb_s + ref_s, core, False))

    if anchor_item and anchor_item.get("category") in ("tops", "bottoms", "dresses"):
        anchored_cores = [tup for tup in core_scored if any(it["id"] == anchor_item["id"] for it in tup[1])]
        if anchored_cores:
            core_scored = anchored_cores

    core_scored.sort(key=lambda tup: tup[0], reverse=True)
    selected_cores: List[List[Dict[str, Any]]] = []
    if core_scored:
        used_core_sigs = set()

        def _pick_diverse_cores(pool: List[Tuple[float, List[Dict[str, Any]], bool]], max_add: int) -> None:
            """Append up to ``max_add`` diverse cores from ``pool`` into ``selected_cores``.

            Args:
                pool: Score-sorted ``(score, core_items, is_layered)`` tuples.
                max_add: Maximum number of cores to append from this pool.

            Returns:
                None. Updates ``selected_cores`` and ``used_core_sigs`` in place.
            """
            top_counts: Dict[Tuple[str, ...], int] = {}
            bottom_counts: Dict[str, int] = {}
            added = 0
            for _s, core, _is_layered in pool:
                if len(selected_cores) >= 45 or added >= max_add:
                    break
                sig = _outfit_core_signature(core)
                if sig in used_core_sigs:
                    continue
                top_key = tuple(sorted(i["id"] for i in core if i["category"] == "tops"))
                b_id = next((i["id"] for i in core if i["category"] == "bottoms"), "")
                top_anchored = bool(anchor_id and anchor_id in top_key)
                if (top_key and top_counts.get(top_key, 0) >= 4 and not top_anchored) or (
                    b_id and bottom_counts.get(b_id, 0) >= 4 and not (anchor_id == b_id)
                ):
                    continue
                selected_cores.append(core)
                used_core_sigs.add(sig)
                if top_key:
                    top_counts[top_key] = top_counts.get(top_key, 0) + 1
                if b_id:
                    bottom_counts[b_id] = bottom_counts.get(b_id, 0) + 1
                added += 1

        layered_pool = [tup for tup in core_scored if tup[2]]
        single_pool = [tup for tup in core_scored if not tup[2]]
        # Pass 1: reserve slots for both layered two-top cores and single-top/dress cores.
        if layered_pool:
            _pick_diverse_cores(layered_pool, 18)
            _pick_diverse_cores(single_pool, 27)
        else:
            _pick_diverse_cores(single_pool, 45)
        if len(selected_cores) < 45:
            for _s, core, _is_layered in core_scored:
                sig = _outfit_core_signature(core)
                if sig in used_core_sigs:
                    continue
                selected_cores.append(core)
                used_core_sigs.add(sig)
                if len(selected_cores) >= 45:
                    break

    # Stage 2: Attach top outer/shoe/accessory layers without truncating tops.
    candidates: List[List[Dict[str, Any]]] = []
    if selected_cores:
        is_rain_or_snow = "rain" in cond_low or "snow" in cond_low
        is_windy = is_windy_wx
        for core in selected_cores:
            core_outer_choices = list(outer_choices[:4])
            if (
                (not anchor_item or anchor_item.get("category") != "outerwear")
                and None not in core_outer_choices
                and any(_is_hooded_garment(i) for i in core)
                and eff_temp >= standalone_hoodie_floor
            ):
                non_none_outers = [o for o in core_outer_choices if o is not None]
                all_clashing = bool(non_none_outers) and all(
                    _is_high_neck_or_zip_collar_outer(o) for o in non_none_outers
                )
                if (not is_rain_or_snow and not is_windy) or (not is_rain_or_snow and all_clashing):
                    core_outer_choices = [None] + list(outer_choices[:3])
            for outer, shoe, acc in itertools.product(core_outer_choices, shoe_choices[:3], acc_choices[:2]):
                combo = list(core)
                if outer:
                    combo.append(outer)
                if shoe:
                    combo.append(shoe)
                if acc:
                    combo.append(acc)
                candidates.append(combo)
    else:
        available_cats = [c for c in ("tops", "bottoms", "outerwear", "dresses", "shoes", "accessories") if ranked_by_cat[c]]
        if available_cats:
            pools = [ranked_by_cat[c][:4] for c in available_cats]
            for tup in itertools.product(*pools):
                candidates.append(list(tup))

    if anchor_item:
        anchored = [c for c in candidates if any(it["id"] == anchor_item["id"] for it in c)]
        if anchored:
            candidates = anchored

    scored: List[Dict[str, Any]] = []
    for combo in candidates:
        color_res = evaluate_palette_harmony(combo)
        wx_score, wx_tips = _score_weather_fit(
            combo, temp_f, condition, time_of_day=time_of_day, comfort_thresholds=ct, wind_mph=norm_wind
        )
        occ_score, occ_tips = _score_occasion_fit(combo, occasion, target_formality=norm_tf, refinement=parsed_fb)
        prop_score, prop_tips = _score_proportion_texture(combo)
        trend_score, trend_tips = _score_trend_fit(combo, trend)
        fb_score = _score_combo_refinement_bias(combo, parsed_fb)
        ref_score, ref_tips = _score_reference_outfit_affinity(combo, reference_outfit)

        total = round(color_res["score"] + wx_score + occ_score + prop_score + trend_score + fb_score + ref_score, 1)
        fb_tips = [f"Restyle Adjustment: {parsed_fb['summary']}."] if parsed_fb["summary"] else []
        all_tips = list(dict.fromkeys(color_res["tips"] + wx_tips + prop_tips + occ_tips + trend_tips + fb_tips + ref_tips))

        tops_in_combo = [i for i in combo if i.get("category") == "tops"]
        layer_roles = (
            {tops_in_combo[0]["id"]: "base", tops_in_combo[1]["id"]: "midlayer"}
            if len(tops_in_combo) == 2
            else {}
        )
        scored.append(
            {
                "items": combo,
                "layer_roles": layer_roles,
                "score": round(max(0.0, min(100.0, total)), 1),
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
                "core_signature": _outfit_core_signature(combo),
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
            "comfort_temp_min_f": None,
            "comfort_temp_max_f": None,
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
    cmin, cmax = _normalize_comfort_range(raw.get("comfort_temp_min_f"), raw.get("comfort_temp_max_f"))
    return {
        "skin_depth": _norm_enum(raw.get("skin_depth"), ABOUT_ME_SKIN_DEPTH_LABELS),
        "skin_undertone": _norm_enum(raw.get("skin_undertone"), ABOUT_ME_UNDERTONE_LABELS),
        "face_shape": _norm_enum(raw.get("face_shape"), ABOUT_ME_FACE_SHAPE_LABELS),
        "height": _norm_str(raw.get("height"), 24),
        "weight": _norm_str(raw.get("weight"), 24),
        "body_build": _norm_enum(raw.get("body_build"), ABOUT_ME_BODY_BUILD_LABELS),
        "silhouette_goal": _norm_enum(raw.get("silhouette_goal"), ABOUT_ME_SILHOUETTE_LABELS),
        "style_notes": _norm_str(raw.get("style_notes"), 160),
        "comfort_temp_min_f": cmin,
        "comfort_temp_max_f": cmax,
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
    if norm["comfort_temp_min_f"] is not None and norm["comfort_temp_max_f"] is not None:
        cmin = norm["comfort_temp_min_f"]
        cmax = norm["comfort_temp_max_f"]
        parts.append(
            f"Temperature comfort zone: {cmin}–{cmax}°F (add warm layers below {cmin}°F; drop extra layers above {cmax}°F)"
        )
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


AI_CATALOG_FULL_LIMIT = 220
AI_SHORTLIST_DEFAULT_MAX = 36
MAX_VISUAL_SHEETS = 4
MAX_VISUAL_SHEET_B64_CHARS = 1_400_000


def _sanitize_visual_sheets(raw_sheets: Any) -> List[Tuple[str, str]]:
    """Validate and normalize compressed garment contact sheet data URLs for AI vision calls.

    Rejects empty strings, SVGs, malformed data URLs, and oversized base64 blobs exceeding
    ``MAX_VISUAL_SHEET_B64_CHARS``, capping the returned list at ``MAX_VISUAL_SHEETS``.

    Args:
        raw_sheets: Sequence of data URL strings or dicts containing an ``image_data`` field.

    Returns:
        List of ``(base64_payload, mime_type)`` tuples ready for provider ``extra_images``.
    """
    if not isinstance(raw_sheets, list):
        return []
    cleaned: List[Tuple[str, str]] = []
    for entry in raw_sheets:
        if len(cleaned) >= MAX_VISUAL_SHEETS:
            break
        raw_url = entry.get("image_data") if isinstance(entry, dict) else entry
        if not isinstance(raw_url, str) or not raw_url.strip():
            continue
        parsed = _parse_data_url(raw_url)
        if not parsed:
            continue
        mime, b64 = parsed
        if not b64 or "svg" in (mime or "").lower():
            continue
        if len(b64) > MAX_VISUAL_SHEET_B64_CHARS:
            continue
        cleaned.append((b64, mime))
    return cleaned


def _sanitize_visual_item_map(raw_map: Any, valid_ids: set) -> Dict[str, str]:
    """Validate contact-sheet tile tag mappings (``#01``..``#999``) against real wardrobe IDs.

    Args:
        raw_map: List of ``{"tag", "id"}`` objects or dict mapping ``{item_id: tag}``.
        valid_ids: Set of valid wardrobe item ID strings.

    Returns:
        Dictionary mapping verified ``item_id`` strings to normalized ``"#NN"`` tags.
    """
    out: Dict[str, str] = {}

    def _norm_tag(val: Any) -> Optional[str]:
        """Normalize a contact-sheet tile index string (e.g. ``'1'`` or ``'#01'``) to ``'#NN'``.

        Args:
            val: Raw tile tag string or number.

        Returns:
            Normalized tag string with leading ``#``, or ``None`` if invalid.
        """
        s = str(val or "").strip()
        m = re.match(r"^#?(\d{1,3})$", s)
        if not m:
            return None
        return f"#{m.group(1).zfill(2)}"

    if isinstance(raw_map, list):
        for entry in raw_map:
            if not isinstance(entry, dict):
                continue
            iid = str(entry.get("id") or "").strip()
            tag = _norm_tag(entry.get("tag"))
            if iid and tag and iid in valid_ids:
                out[iid] = tag
    elif isinstance(raw_map, dict):
        for raw_id, raw_tag in raw_map.items():
            iid = str(raw_id or "").strip()
            tag = _norm_tag(raw_tag)
            if iid and tag and iid in valid_ids:
                out[iid] = tag
    return out


def _build_ai_wardrobe_catalog(
    wardrobe: List[Dict[str, Any]],
    ranked_by_cat: Dict[str, List[Dict[str, Any]]],
    anchor_id: Optional[str] = None,
    max_items: int = AI_CATALOG_FULL_LIMIT,
    restrict_ids: Optional[set] = None,
    item_tag_map: Optional[Dict[str, str]] = None,
) -> Tuple[List[str], str]:
    """Build a compact text-only closet catalog for Direct AI Outfit Selection.

    Sends 100% of the user's wardrobe (zero images) when ``len(valid_items) <= max_items``.
    For very large closets exceeding ``max_items``, selects an anchored, weather/occasion-ranked
    subset across every category so context stays compact while keeping full choice across slots.
    When ``restrict_ids`` is supplied (Turn 2 visual shortlist), narrows the catalog to those
    IDs (preserving ``anchor_id`` when present) and labels mode ``"shortlist"``. When
    ``item_tag_map`` maps item IDs to contact-sheet tags (e.g. ``"#01"``), prepends
    ``"img=#01 | "`` to each tagged line.

    Args:
        wardrobe: Full list of wardrobe garment dictionaries.
        ranked_by_cat: Weather/occasion-ranked garment lists keyed by category.
        anchor_id: Optional pinned garment ID that must always appear in the catalog.
        max_items: Maximum number of items included before subsetting.
        restrict_ids: Optional set of shortlisted garment IDs to restrict Turn 2 selection.
        item_tag_map: Optional dict mapping ``item_id`` to contact-sheet tag (e.g. ``"#01"``).

    Returns:
        A ``(catalog_lines, catalog_mode)`` tuple where ``catalog_mode`` is ``"full"``,
        ``"filtered_subset"``, or ``"shortlist"``.
    """
    valid_items = [it for it in wardrobe if isinstance(it, dict) and str(it.get("id") or "").strip()]
    if not valid_items:
        return [], "full"

    tag_map = item_tag_map if isinstance(item_tag_map, dict) else {}
    if restrict_ids:
        restrict_set = {str(x).strip() for x in restrict_ids if str(x).strip()}
        if anchor_id:
            restrict_set.add(str(anchor_id).strip())
        filtered = [it for it in valid_items if str(it.get("id") or "").strip() in restrict_set]
        if filtered:
            tagged_items = [it for it in filtered if str(it.get("id") or "").strip() in tag_map]
            untagged_items = [it for it in filtered if str(it.get("id") or "").strip() not in tag_map]
            selected = tagged_items + untagged_items
            mode = "shortlist"
        elif len(valid_items) <= max_items:
            selected = valid_items
            mode = "full"
        else:
            selected = []
            mode = "filtered_subset"
    elif len(valid_items) <= max_items:
        selected = valid_items
        mode = "full"
    else:
        mode = "filtered_subset"
        selected = []

    if mode == "filtered_subset":
        selected_ids = set()
        if anchor_id:
            anchor_it = next((it for it in valid_items if str(it.get("id")) == str(anchor_id)), None)
            if anchor_it:
                selected.append(anchor_it)
                selected_ids.add(str(anchor_it["id"]))

        active_cats = [c for c in CATEGORIES if ranked_by_cat.get(c)]
        cat_quotas: Dict[str, int] = {}
        remaining_slots = max(0, max_items - len(selected))
        if active_cats:
            total_ranked = sum(len(ranked_by_cat[c]) for c in active_cats) or 1
            for c in active_cats:
                cat_quotas[c] = max(8, int(round((len(ranked_by_cat[c]) / total_ranked) * remaining_slots)))
            for c in active_cats:
                for it in ranked_by_cat[c][: cat_quotas[c]]:
                    iid = str(it.get("id") or "").strip()
                    if iid and iid not in selected_ids and len(selected) < max_items:
                        selected.append(it)
                        selected_ids.add(iid)
            if len(selected) < max_items:
                for c in active_cats:
                    for it in ranked_by_cat[c]:
                        iid = str(it.get("id") or "").strip()
                        if iid and iid not in selected_ids and len(selected) < max_items:
                            selected.append(it)
                            selected_ids.add(iid)

    lines: List[str] = []
    for it in selected:
        iid = str(it.get("id") or "").strip()
        cat = str(it.get("category") or "tops").strip()
        subcat = str(it.get("subcategory") or "").strip() or "-"
        name = str(it.get("name") or subcat).strip()[:60]
        role = _infer_top_layer_role(it) if cat == "tops" else ""
        role_str = role or "-"
        colors_list = extract_item_colors(it)
        colors_str = ",".join(c["name"] for c in colors_list[:3]) if colors_list else (str(it.get("primary_color") or "").strip() or "-")
        fabric = str(it.get("fabric") or "").strip() or "-"
        fit = str(it.get("fit") or "").strip() or "-"
        form = _safe_int(it.get("formality", 2), 2)
        tmin = _safe_int(it.get("temp_min_f", 45), 45)
        tmax = _safe_int(it.get("temp_max_f", 82), 82)
        seasons = ",".join(str(s) for s in (it.get("seasons") or [])) or "-"
        wtags = ",".join(str(w) for w in (it.get("weather_tags") or [])) or "-"
        stags = ",".join(str(t) for t in (it.get("style_tags") or [])[:5]) or "-"
        tag_prefix = f"img={tag_map[iid]} | " if iid in tag_map else ""
        lines.append(
            f"{tag_prefix}id={iid} | {cat} | {subcat} | {name} | role={role_str} | colors={colors_str} "
            f"| fabric={fabric} | fit={fit} | form={form} | temp={tmin}-{tmax}F "
            f"| seasons={seasons} | wx={wtags} | tags={stags}"
        )
    return lines, mode


def _score_and_build_outfit_entry(
    combo: List[Dict[str, Any]],
    *,
    temp_f: int,
    condition: str,
    time_of_day: str,
    occasion: str,
    trend: str,
    norm_tf: Optional[float],
    parsed_fb: Dict[str, Any],
    by_cat: Dict[str, List[Dict[str, Any]]],
    ranked_by_cat: Dict[str, List[Dict[str, Any]]],
    selection_source: str = "rules",
    stylist_note: str = "",
    explicit_layer_roles: Optional[Dict[str, str]] = None,
    comfort_thresholds: Optional[Dict[str, int]] = None,
    wind_mph: Optional[int] = None,
    reference_outfit: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Compute transparent breakdown scores and swap options for an outfit combination.

    Args:
        combo: Ordered list of garment dicts forming the outfit.
        temp_f: Ambient temperature in degrees Fahrenheit.
        condition: Weather condition string.
        time_of_day: Time-of-day selector.
        occasion: Effective occasion text.
        trend: Selected Style Vibe key.
        norm_tf: Normalized formality slider override (1.0-5.0) or ``None``.
        parsed_fb: Parsed restyle feedback dictionary.
        by_cat: Full wardrobe grouped by category.
        ranked_by_cat: Ranked wardrobe pools per category for swap ranking.
        selection_source: Either ``"ai"`` or ``"rules"``.
        stylist_note: Optional AI-generated note attached to the outfit.
        explicit_layer_roles: Optional validated ``{item_id: "base"|"midlayer"}`` map.

    Returns:
        Scored outfit dictionary ready for API responses.
    """
    color_res = evaluate_palette_harmony(combo)
    wx_score, wx_tips = _score_weather_fit(
        combo, temp_f, condition, time_of_day=time_of_day, comfort_thresholds=comfort_thresholds, wind_mph=wind_mph
    )
    occ_score, occ_tips = _score_occasion_fit(combo, occasion, target_formality=norm_tf, refinement=parsed_fb)
    prop_score, prop_tips = _score_proportion_texture(combo)
    trend_score, trend_tips = _score_trend_fit(combo, trend)
    fb_score = _score_combo_refinement_bias(combo, parsed_fb)
    ref_score, ref_tips = _score_reference_outfit_affinity(combo, reference_outfit)

    total = round(color_res["score"] + wx_score + occ_score + prop_score + trend_score + fb_score + ref_score, 1)
    fb_tips = [f"Restyle Adjustment: {parsed_fb['summary']}."] if parsed_fb.get("summary") else []
    all_tips = list(dict.fromkeys(color_res["tips"] + wx_tips + prop_tips + occ_tips + trend_tips + fb_tips + ref_tips))

    tops_in_combo = [i for i in combo if i.get("category") == "tops"]
    if explicit_layer_roles is not None:
        layer_roles = explicit_layer_roles
    elif len(tops_in_combo) == 2:
        layer_roles = {tops_in_combo[0]["id"]: "base", tops_in_combo[1]["id"]: "midlayer"}
    else:
        layer_roles = {}

    entry: Dict[str, Any] = {
        "items": combo,
        "layer_roles": layer_roles,
        "score": round(max(0.0, min(100.0, total)), 1),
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
        "core_signature": _outfit_core_signature(combo),
        "selection_source": selection_source,
        "swap_options": _build_swap_options(combo, by_cat, ranked_by_cat),
    }
    if stylist_note.strip():
        entry["stylist_note"] = stylist_note.strip()
    return entry


def _validate_and_score_ai_outfits(
    raw_outfits: Any,
    *,
    wardrobe: List[Dict[str, Any]],
    temp_f: int,
    eff_temp: int,
    condition: str,
    time_of_day: str,
    occasion: str,
    trend: str,
    norm_tf: Optional[float],
    effective_target_form: float,
    parsed_fb: Dict[str, Any],
    anchor_id: Optional[str],
    is_winter_holiday: bool,
    by_cat: Dict[str, List[Dict[str, Any]]],
    ranked_by_cat: Dict[str, List[Dict[str, Any]]],
    limit: int,
    comfort_thresholds: Optional[Dict[str, int]] = None,
    wind_mph: Optional[int] = None,
    reference_outfit: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Validate AI-selected garment IDs against the user's real closet and compute display scores.

    Rejects hallucinated IDs, duplicate cores, invalid two-top pairings, and cold/holiday
    shorts/sandals when appropriate alternatives exist in the wardrobe.

    Args:
        raw_outfits: Raw ``outfits`` list returned by the AI provider.
        wardrobe: Full user wardrobe list.
        temp_f: Ambient temperature in degrees Fahrenheit.
        eff_temp: Effective feels-like temperature in degrees Fahrenheit.
        condition: Weather condition label.
        time_of_day: Time-of-day selector.
        occasion: Effective occasion string.
        trend: Selected Style Vibe key.
        norm_tf: Normalized formality slider override or ``None``.
        effective_target_form: Combined formality target (1.0-5.0).
        parsed_fb: Parsed restyle feedback dictionary.
        anchor_id: Optional pinned garment ID.
        is_winter_holiday: Whether occasion is a winter/holiday gathering.
        by_cat: Full wardrobe grouped by category.
        ranked_by_cat: Weather/occasion-ranked pools per category.
        limit: Maximum number of outfits to accept.

    Returns:
        List of validated, scored outfit dictionaries tagged ``selection_source="ai"``.
    """
    if not isinstance(raw_outfits, list):
        return []

    by_id = {str(it["id"]): it for it in wardrobe if isinstance(it, dict) and str(it.get("id") or "").strip()}
    cond_low = (condition or "mild").lower()
    ct = comfort_thresholds or _resolve_comfort_thresholds(None)
    disqualify_shorts_cut = ct["disqualify_shorts_cut"]
    disqualify_shorts = eff_temp <= disqualify_shorts_cut or effective_target_form >= 3.0 or is_winter_holiday
    disqualify_sandals = (
        eff_temp <= disqualify_shorts_cut
        or effective_target_form >= 3.0
        or is_winter_holiday
        or "rain" in cond_low
        or "snow" in cond_low
    )
    has_non_short_bottom = any(not _is_shorts_bottom(b) for b in ranked_by_cat.get("bottoms", []))
    has_non_sandal_shoe = any(not _is_open_sandal(s) for s in ranked_by_cat.get("shoes", []))
    has_base_capable_top = any(_is_base_capable_top(t) for t in ranked_by_cat.get("tops", []))

    validated: List[Dict[str, Any]] = []
    seen_cores = set()

    for raw_o in raw_outfits:
        if not isinstance(raw_o, dict):
            continue
        raw_ids = raw_o.get("item_ids")
        if not isinstance(raw_ids, list):
            continue
        seen_ids = set()
        resolved: List[Dict[str, Any]] = []
        for rid in raw_ids:
            key = str(rid or "").strip()
            if not key or key in seen_ids or key not in by_id:
                continue
            seen_ids.add(key)
            resolved.append(by_id[key])

        if not resolved:
            continue

        tops_raw = [it for it in resolved if it.get("category") == "tops"]
        bottoms_raw = [it for it in resolved if it.get("category") == "bottoms"]
        dresses_raw = [it for it in resolved if it.get("category") == "dresses"]
        outer_raw = [it for it in resolved if it.get("category") == "outerwear"]
        shoes_raw = [it for it in resolved if it.get("category") == "shoes"]
        acc_raw = [it for it in resolved if it.get("category") == "accessories"]

        layer_roles: Dict[str, str] = {}
        tops_clean: List[Dict[str, Any]] = []
        if len(tops_raw) >= 2:
            req_base = str(raw_o.get("base_top_id") or "").strip()
            req_mid = str(raw_o.get("midlayer_top_id") or "").strip()
            pair_found: Optional[Tuple[Dict[str, Any], Dict[str, Any]]] = None
            if req_base and req_mid and req_base != req_mid:
                b_it = next((t for t in tops_raw if str(t.get("id")) == req_base), None)
                m_it = next((t for t in tops_raw if str(t.get("id")) == req_mid), None)
                if b_it and m_it and _is_valid_top_layer_pair(b_it, m_it):
                    pair_found = (b_it, m_it)
            if pair_found is None:
                for i_idx in range(len(tops_raw)):
                    for j_idx in range(len(tops_raw)):
                        if i_idx == j_idx:
                            continue
                        if _is_valid_top_layer_pair(tops_raw[i_idx], tops_raw[j_idx]):
                            pair_found = (tops_raw[i_idx], tops_raw[j_idx])
                            break
                    if pair_found is not None:
                        break
            if pair_found is not None:
                tops_clean = [pair_found[0], pair_found[1]]
                layer_roles = {str(pair_found[0]["id"]): "base", str(pair_found[1]["id"]): "midlayer"}
            else:
                kept = (
                    next((t for t in tops_raw if anchor_id and str(t.get("id")) == str(anchor_id)), None)
                    or next((t for t in tops_raw if _is_base_capable_top(t)), None)
                    or tops_raw[0]
                )
                tops_clean = [kept]
        elif len(tops_raw) == 1:
            tops_clean = [tops_raw[0]]

        if dresses_raw and not (tops_clean and bottoms_raw):
            combo: List[Dict[str, Any]] = [dresses_raw[0]]
            layer_roles = {}
        elif tops_clean and bottoms_raw:
            if len(tops_clean) == 1 and _infer_top_layer_role(tops_clean[0]) == "midlayer":
                mid_top = tops_clean[0]
                best_base = _pick_best_base_top_for_midlayer(
                    mid_top,
                    bottoms_raw[0],
                    ranked_by_cat.get("tops", []),
                )
                if best_base is not None:
                    tops_clean = [best_base, mid_top]
                    layer_roles = {str(best_base["id"]): "base", str(mid_top["id"]): "midlayer"}
                elif has_base_capable_top:
                    continue
            combo = list(tops_clean) + [bottoms_raw[0]]
        else:
            continue

        if outer_raw:
            combo.append(outer_raw[0])
        if shoes_raw:
            combo.append(shoes_raw[0])
        if acc_raw:
            combo.append(acc_raw[0])

        if anchor_id and all(str(it.get("id")) != str(anchor_id) for it in combo):
            continue
        if disqualify_shorts and has_non_short_bottom and any(_is_shorts_bottom(it) for it in combo):
            continue
        if disqualify_sandals and has_non_sandal_shoe and any(_is_open_sandal(it) for it in combo):
            continue

        core_sig = _outfit_core_signature(combo)
        if core_sig in seen_cores:
            continue
        seen_cores.add(core_sig)

        note_text = str(raw_o.get("stylist_note") or "").strip()
        validated.append(
            _score_and_build_outfit_entry(
                combo,
                temp_f=temp_f,
                condition=condition,
                time_of_day=time_of_day,
                occasion=occasion,
                trend=trend,
                norm_tf=norm_tf,
                parsed_fb=parsed_fb,
                by_cat=by_cat,
                ranked_by_cat=ranked_by_cat,
                selection_source="ai",
                stylist_note=note_text,
                explicit_layer_roles=layer_roles,
                comfort_thresholds=ct,
                wind_mph=wind_mph,
                reference_outfit=reference_outfit,
            )
        )
        if len(validated) >= limit:
            break

    return validated


def shortlist_outfit_items(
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
    exclude_signatures: Optional[List[str]] = None,
    exclude_item_ids_override: Optional[List[str]] = None,
    target_formality: Optional[float] = None,
    refinement_feedback: str = "",
    max_items: int = AI_SHORTLIST_DEFAULT_MAX,
    wind_mph: Optional[int] = None,
    reference_outfit: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Turn 1 of Multi-Turn Visual Selection: ask AI to shortlist candidate garment IDs from JSON metadata.

    Validates every returned ID against the real wardrobe, pins ``anchor_item_id`` at index 0,
    excludes any visually rejected IDs supplied via ``exclude_item_ids_override`` when enough
    alternatives exist, and pads minimal wearable slot coverage from ``ranked_by_cat`` (without
    exceeding ``max_items``) when the AI returns at least one valid ID.

    Args:
        wardrobe: Full list of wardrobe garment dictionaries.
        occasion: Optional occasion text.
        temp_f: Ambient temperature in degrees Fahrenheit.
        condition: Weather condition label.
        trend: Selected trend profile key.
        anchor_item_id: Optional garment ID to pin in the shortlist.
        limit: Number of final outfits Turn 2 will curate.
        gemini_api_key: Optional Gemini API key.
        time_of_day: Time-of-day selector.
        ai_provider: Optional preferred AI provider.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Anthropic Claude API key.
        about_me: Optional user About Me profile dictionary.
        exclude_signatures: Optional previously shown outfit core signatures to rotate past.
        exclude_item_ids_override: Optional garment IDs visually rejected in an earlier turn to skip.
        target_formality: Optional explicit formality slider target (1.0-5.0).
        refinement_feedback: Optional free-text restyle feedback string.
        max_items: Maximum number of shortlisted item IDs to return (clamped to 6..24).

    Returns:
        Dictionary with ``shortlist_item_ids``, ``shortlist_note``, ``ai_source``,
        ``ai_catalog_count``, ``ai_catalog_mode``, and ``ai_warning``.
    """
    provider, api_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    valid_items = [it for it in (wardrobe or []) if isinstance(it, dict) and str(it.get("id") or "").strip()]
    if not api_key or not valid_items:
        return {
            "shortlist_item_ids": [],
            "shortlist_note": "",
            "ai_source": None,
            "ai_catalog_count": 0,
            "ai_catalog_mode": "",
            "ai_warning": None,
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

    safe_temp = _safe_int(temp_f, 68)
    safe_limit = max(1, min(10, _safe_int(limit, 3)))
    safe_max = max(6, min(36, _safe_int(max_items, AI_SHORTLIST_DEFAULT_MAX)))
    cond_low = (condition or "mild").lower()
    norm_wind = _normalize_wind_mph(wind_mph)
    eff_temp = _effective_temp_f(safe_temp, cond_low, tod_key, wind_mph=norm_wind)
    is_windy_wx = _is_windy_weather(cond_low, norm_wind)
    ct_shortlist = _resolve_comfort_thresholds(about_me)
    is_winter_holiday = _is_winter_holiday_occasion(effective_occasion)
    inferred_form, _occ_label, occ_tags = _infer_occasion_target(effective_occasion)
    norm_tf = _normalize_target_formality(target_formality)
    parsed_fb = _parse_refinement_feedback(refinement_feedback)
    effective_target_form = max(
        1.0,
        min(5.0, (norm_tf if norm_tf is not None else inferred_form) + parsed_fb["formality_delta"]),
    )
    eff_form_rounded = round(effective_target_form, 1)
    norm_ref = _normalize_reference_outfit(reference_outfit)
    ref_ok, ref_skip_reason = _is_reference_outfit_compatible(norm_ref, effective_occasion, effective_target_form)
    active_ref = norm_ref if (norm_ref and ref_ok) else None
    ref_skipped_reason = ref_skip_reason if (norm_ref and not ref_ok) else ""
    excluded_sigs = {str(s).strip() for s in (exclude_signatures or []) if str(s).strip()}
    if active_ref and active_ref.get("core_signature"):
        excluded_sigs.add(active_ref["core_signature"])
    explicit_excluded_ids = {
        str(x).strip() for x in (exclude_item_ids_override or []) if str(x).strip()
    }
    excluded_item_ids = {
        part.strip()
        for sig in excluded_sigs
        for part in sig.split(",")
        if part.strip()
    } | explicit_excluded_ids

    by_cat: Dict[str, List[Dict[str, Any]]] = {c: [] for c in CATEGORIES}
    for it in valid_items:
        cat = str(it.get("category") or "tops")
        if cat in by_cat:
            by_cat[cat].append(it)
    by_id = {str(it["id"]).strip(): it for it in valid_items}
    anchor_clean = str(anchor_item_id).strip() if anchor_item_id and str(anchor_item_id).strip() in by_id else None
    if anchor_clean:
        explicit_excluded_ids.discard(anchor_clean)

    pool_items = (
        [it for it in valid_items if str(it["id"]).strip() not in explicit_excluded_ids]
        if explicit_excluded_ids
        else valid_items
    )
    # Fall back to full wardrobe only if exclusions remove almost everything.
    if len(pool_items) < 4:
        pool_items = valid_items
        explicit_excluded_ids = set()

    ranked_by_cat: Dict[str, List[Dict[str, Any]]] = {
        c: _rank_category_pool(
            [it for it in by_cat[c] if str(it["id"]).strip() not in explicit_excluded_ids],
            c,
            eff_temp=eff_temp,
            condition=cond_low,
            target_form=effective_target_form,
            occ_tags=occ_tags,
            trend_key=trend,
            anchor_id=anchor_clean,
            exclude_item_ids=excluded_item_ids,
            is_winter_holiday=is_winter_holiday,
            refinement=parsed_fb,
            comfort_thresholds=ct_shortlist,
            wind_mph=norm_wind,
            reference_outfit=active_ref,
        )
        for c in CATEGORIES
    }

    catalog_lines, ai_catalog_mode = _build_ai_wardrobe_catalog(
        pool_items,
        ranked_by_cat,
        anchor_id=anchor_clean,
        max_items=AI_CATALOG_FULL_LIMIT,
    )
    ai_catalog_count = len(catalog_lines)
    target_count = min(ai_catalog_count, safe_max)
    trend_obj = TREND_PROFILES.get(trend, TREND_PROFILES["balanced"])
    wind_prompt_bit = f", Wind={norm_wind} mph" if norm_wind is not None else ""
    temp_prompt_str = (
        f"{safe_temp}F (feels ~{eff_temp}F with wind/nighttime chill)"
        if eff_temp < safe_temp
        else f"{safe_temp}F"
    )
    formality_clause = (
        f"FormalityTarget={eff_form_rounded:.1f}/5 (user slider: {norm_tf:.1f}/5)"
        if norm_tf is not None
        else f"FormalityTarget={eff_form_rounded:.1f}/5"
    )
    anchor_clause = (
        f"AnchorItemID='{anchor_clean}' (MUST be included first).\n"
        if anchor_clean
        else ""
    )
    ref_block = _format_reference_outfit_prompt_block(active_ref, for_shortlist=True)
    exclude_clause = (
        f"PreviouslyShownCoreSignatures={json.dumps(sorted(excluded_sigs)[:15])} (favor fresh alternatives).\n"
        if excluded_sigs
        else ""
    )
    about_me_text = _format_about_me_prompt_block(about_me)
    sl_cold = ct_shortlist["cold_layer_cut"]
    sl_deep_cold = ct_shortlist["deep_cold_cut"]
    sl_hot = ct_shortlist["hot_cut"]
    sl_shorts_cut = ct_shortlist["shorts_cut"]
    sl_disq_shorts = ct_shortlist["disqualify_shorts_cut"]
    prompt = (
        f"You are a world-class, editorial personal fashion stylist beginning Turn 1 of a multi-turn outfit-building session. "
        f"Apply expert judgment in real-world thermal comfort, intentional silhouette and proportion balance, fabric weight, color harmony, and clean neckline pairing. "
        f"The shortlist you choose now will be used directly in the next turn — where we attach actual photos of these shortlisted pieces — "
        f"to build {safe_limit} distinct, complete, wearable outfits.\n"
        f"Context: Occasion='{effective_occasion or 'Everyday'}', {formality_clause}, TimeOfDay='{tod_label}', "
        f"Temp={temp_prompt_str}, Weather={condition}{wind_prompt_bit}, StyleVibe='{trend_obj['label']} — {trend_obj['description']}'.\n"
        f"ComfortRange: Feels cold below {sl_cold}F (add warm midlayers/insulated outerwear; deep cold <={sl_deep_cold}F requires real insulation or base+midlayer+shell — never a bare tee under a thin unlined utility/windbreaker jacket alone); feels warm above {sl_hot}F (drop extra layers).\n"
        f"StyleVibeDirective: TargetColors=[{', '.join(trend_obj['preferred_colors'])}]; "
        f"TargetFits=[{', '.join(trend_obj['preferred_fits'])}]; TargetTags=[{', '.join(trend_obj['preferred_tags'])}].\n"
        + (f"UserRestyleRequest='{parsed_fb['raw']}'.\n" if parsed_fb["raw"] else "")
        + ref_block
        + anchor_clause
        + exclude_clause
        + (
            f"ExcludedRejectedItemIDs={json.dumps(sorted(explicit_excluded_ids)[:30])} (already rejected in a prior visual check — do NOT include them).\n"
            if explicit_excluded_ids
            else ""
        )
        + (f"{about_me_text}\n" if about_me_text else "")
        + "Shortlist rules:\n"
        + "1. ONLY return exact `id` strings present in WardrobeCatalog.\n"
        + "2. Choose as many versatile outfit-building pieces as you genuinely need for the weather, occasion, and StyleVibe — there is no fixed minimum count (just stay within the visual payload cap of "
        + f"{safe_max} pieces across up to {MAX_VISUAL_SHEETS} contact sheets). Include strong base-capable tops (role=base/both/solo), warm midlayers (hoodies/sweaters/fleece/flannels — essential when <={sl_deep_cold}F), bottoms, outerwear (include insulated coats when <={sl_deep_cold}F, and wind-blocking/general outerwear when <={sl_shorts_cut}F, rainy, or windy >=12 mph), shoes, and optional accessories or dresses. If the first batch of photos falls short during visual review, you may request additional or different pieces in the next turn.\n"
        + f"3. Respect weather, formality, ComfortRange, StyleVibeDirective, and restyle feedback. Avoid shorts, sandals, or sleeveless tops in cold (<={sl_disq_shorts}F), rainy/snowy, or formal/holiday contexts when better options exist.\n"
        + f"WardrobeCatalog ({ai_catalog_count} items, mode={ai_catalog_mode}):\n"
        + "\n".join(catalog_lines)
        + '\nReturn ONLY valid JSON: {"item_ids":["exact-id-1","exact-id-2"],"shortlist_note":"1 short sentence describing the shortlisted capsule."}'
    )

    ai_res, ai_err = _dispatch.call_ai_with_error(provider, api_key, prompt, timeout=18)
    raw_ids = ai_res.get("item_ids") if isinstance(ai_res, dict) else None
    shortlist_ids: List[str] = []
    seen = set()

    if anchor_clean:
        shortlist_ids.append(anchor_clean)
        seen.add(anchor_clean)

    ai_valid_count = 0
    if isinstance(raw_ids, list):
        for rid in raw_ids:
            key = str(rid or "").strip()
            if not key or key not in by_id or key in explicit_excluded_ids:
                continue
            ai_valid_count += 1
            if key not in seen and len(shortlist_ids) < safe_max:
                shortlist_ids.append(key)
                seen.add(key)

    if ai_valid_count == 0:
        return {
            "shortlist_item_ids": [],
            "shortlist_note": "",
            "ai_source": None,
            "ai_catalog_count": ai_catalog_count,
            "ai_catalog_mode": ai_catalog_mode,
            "ai_warning": ai_err or "AI did not return valid shortlisted garment IDs.",
        }

    # Auto-pad minimal wearable coverage strictly within safe_max so Turn 2 always has complete choices.
    def _ensure_min_from(pool: List[Dict[str, Any]], current_count: int, target_min: int) -> None:
        """Append ranked fallback items from ``pool`` until ``target_min`` or ``safe_max`` is met.

        Args:
            pool: Ranked wardrobe items for a category or layer role.
            current_count: Number of matching items already in ``shortlist_ids``.
            target_min: Minimum desired count for that slot.

        Returns:
            None. Mutates ``shortlist_ids`` and ``seen`` in place.
        """
        needed = max(0, target_min - current_count)
        if needed <= 0 or len(shortlist_ids) >= safe_max:
            return
        added = 0
        for cand in pool:
            cid = str(cand.get("id") or "").strip()
            if not cid or cid in seen:
                continue
            shortlist_ids.append(cid)
            seen.add(cid)
            added += 1
            if added >= needed or len(shortlist_ids) >= safe_max:
                break

    base_tops_ranked = [t for t in ranked_by_cat["tops"] if _is_base_capable_top(t)]
    cur_base = sum(1 for i in shortlist_ids if _is_base_capable_top(by_id[i]))
    if base_tops_ranked:
        _ensure_min_from(base_tops_ranked, cur_base, 2)

    cur_bottoms = sum(1 for i in shortlist_ids if by_id[i].get("category") == "bottoms")
    if ranked_by_cat["bottoms"]:
        _ensure_min_from(ranked_by_cat["bottoms"], cur_bottoms, 2)

    cur_shoes = sum(1 for i in shortlist_ids if by_id[i].get("category") == "shoes")
    if ranked_by_cat["shoes"]:
        _ensure_min_from(ranked_by_cat["shoes"], cur_shoes, 1)

    need_outer = (
        eff_temp <= ct_shortlist["cold_layer_cut"]
        or any(k in cond_low for k in ("rain", "snow"))
        or (is_windy_wx and eff_temp <= ct_shortlist["shorts_cut"] + 6)
    )
    cur_outer = sum(1 for i in shortlist_ids if by_id[i].get("category") == "outerwear")
    if need_outer and ranked_by_cat["outerwear"]:
        _ensure_min_from(ranked_by_cat["outerwear"], cur_outer, 2)

    sl_out: Dict[str, Any] = {
        "shortlist_item_ids": shortlist_ids[:safe_max],
        "shortlist_note": str((ai_res or {}).get("shortlist_note") or "").strip()[:240],
        "ai_source": provider,
        "ai_catalog_count": ai_catalog_count,
        "ai_catalog_mode": ai_catalog_mode,
        "ai_warning": None,
        "reference_outfit_applied": bool(active_ref),
    }
    if ref_skipped_reason:
        sl_out["reference_outfit_skipped_reason"] = ref_skipped_reason
    return sl_out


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
    exclude_signatures: Optional[List[str]] = None,
    target_formality: Optional[float] = None,
    refinement_feedback: str = "",
    shortlist_item_ids: Optional[List[str]] = None,
    visual_sheets: Optional[List[Any]] = None,
    visual_item_map: Any = None,
    visual_round: int = 1,
    allow_more_items: bool = True,
    wind_mph: Optional[int] = None,
    reference_outfit: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Generate ranked outfit recommendations with Direct AI Outfit Selection when AI is connected.

    When an AI provider key is configured, sends a compact text-only catalog of the user's
    wardrobe (full closet up to 220 items, a ranked subset when larger, or the Turn 1
    ``shortlist_item_ids`` during multi-turn visual styling) plus optional compressed labeled
    garment contact sheets so Gemini/OpenAI/Claude directly selects the outfit combinations,
    ``base``/``midlayer`` top pairings, collar/hood checks, and styling notes. On Round 1 of
    visual styling (``visual_round < 2`` and ``allow_more_items=True``), the AI may return
    ``need_more_items=True`` with ``reject_item_ids`` and optional ``requested_item_ids`` when
    the first batch of photos does not work well together, allowing the caller to fetch fresh
    replacement photos without charging an extra scan. Validates every returned ID against the
    real closet and computes transparent 0–100 breakdown scores afterward.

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
        user_photo_data: Optional user reference photo data URL for vision-assisted styling.
        exclude_signatures: Optional list of previously shown outfit core signatures to skip.
        target_formality: Optional explicit formality slider target (1.0-5.0).
        refinement_feedback: Optional free-text restyle feedback string.
        shortlist_item_ids: Optional Turn 1 shortlisted item IDs to focus Turn 2 catalog selection.
        visual_sheets: Optional list of compressed JPEG contact-sheet data URLs (max 4).
        visual_item_map: Optional mapping of contact-sheet tile tags (``#01``..``#NN``) to item IDs.
        visual_round: Current visual curation round (``1`` allows one follow-up request; ``2`` forces final picks).
        allow_more_items: When ``True`` on round 1 with unseen closet items, permits returning ``need_more_items``.

    Returns:
        Dictionary containing ``outfits``, ``missing_categories``, ``trend_info``,
        ``about_me_applied``, ``used_profile_photo_vision``, ``used_garment_vision``,
        ``visual_item_count``, ``visual_sheet_count``, ``ai_visual_mode``, ``cycled_all``,
        ``effective_formality``, ``applied_feedback``, ``selection_mode``,
        ``ai_catalog_count``, ``ai_catalog_mode``, and optional ``ai_source``/``ai_warning``
        or ``need_more_items`` follow-up request fields.
    """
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

    inferred_form, _occ_label, _occ_tags = _infer_occasion_target(effective_occasion)
    norm_tf = _normalize_target_formality(target_formality)
    parsed_fb = _parse_refinement_feedback(refinement_feedback)
    effective_target_form = max(
        1.0,
        min(5.0, (norm_tf if norm_tf is not None else inferred_form) + parsed_fb["formality_delta"]),
    )
    eff_form_rounded = round(effective_target_form, 1)

    if not wardrobe:
        return {
            "outfits": [],
            "missing_categories": list(CATEGORIES),
            "trend_info": TREND_PROFILES.get(trend, TREND_PROFILES["balanced"]),
            "about_me_applied": False,
            "used_profile_photo_vision": False,
            "used_garment_vision": False,
            "visual_item_count": 0,
            "visual_sheet_count": 0,
            "ai_visual_mode": "",
            "cycled_all": False,
            "effective_formality": eff_form_rounded,
            "applied_feedback": parsed_fb["summary"],
            "selection_mode": "rules",
            "ai_catalog_count": 0,
            "ai_catalog_mode": "",
        }

    safe_temp = _safe_int(temp_f, 68)
    safe_limit = max(1, min(10, _safe_int(limit, 3)))
    norm_wind = _normalize_wind_mph(wind_mph)
    eff_temp = _effective_temp_f(safe_temp, condition, tod_key, wind_mph=norm_wind)
    norm_ref = _normalize_reference_outfit(reference_outfit)
    ref_ok, ref_skip_reason = _is_reference_outfit_compatible(norm_ref, effective_occasion, effective_target_form)
    active_ref = norm_ref if (norm_ref and ref_ok) else None
    ref_skipped_reason = ref_skip_reason if (norm_ref and not ref_ok) else ""
    excluded_sigs = {str(s).strip() for s in (exclude_signatures or []) if str(s).strip()}
    if active_ref and active_ref.get("core_signature"):
        excluded_sigs.add(active_ref["core_signature"])
    excluded_item_ids = {
        part.strip()
        for sig in excluded_sigs
        for part in sig.split(",")
        if part.strip()
    }
    ct = _resolve_comfort_thresholds(about_me)
    is_winter_holiday = _is_winter_holiday_occasion(effective_occasion)

    ranked_by_cat: Dict[str, List[Dict[str, Any]]] = {}
    scored, by_cat = _build_scored_outfit_candidates(
        wardrobe,
        occasion=effective_occasion,
        temp_f=safe_temp,
        condition=condition,
        trend=trend,
        anchor_item_id=anchor_item_id,
        time_of_day=tod_key,
        exclude_item_ids=excluded_item_ids,
        ranked_out=ranked_by_cat,
        target_formality=norm_tf,
        refinement_feedback=parsed_fb["raw"],
        comfort_thresholds=ct,
        wind_mph=norm_wind,
        reference_outfit=active_ref,
    )

    wind_prompt_bit = f", Wind={norm_wind} mph" if norm_wind is not None else ""
    temp_prompt_str = (
        f"{safe_temp}F (feels ~{eff_temp}F with wind/nighttime chill)"
        if eff_temp < safe_temp
        else f"{safe_temp}F"
    )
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
        and wardrobe
        and parsed_user_photo
        and parsed_user_photo[1]
        and normalized_about["use_photo_for_stylist"] is not False
    )

    picked: List[Dict[str, Any]] = []
    seen_cores = set()
    used_bottoms = set()
    used_top_keys = set()
    picked_sigs = set()
    ai_warning: Optional[str] = None
    ai_source_used: Optional[str] = None
    ai_catalog_count = 0
    ai_catalog_mode = ""

    safe_round = max(1, min(2, _safe_int(visual_round, 1)))
    valid_ids = {str(it.get("id") or "").strip() for it in wardrobe if isinstance(it, dict) and str(it.get("id") or "").strip()}
    parsed_sheets = _sanitize_visual_sheets(visual_sheets)
    tag_map = _sanitize_visual_item_map(visual_item_map, valid_ids)
    has_garment_vision = bool(api_key and wardrobe and parsed_sheets)

    if api_key:
        restrict_candidates = set()
        if isinstance(shortlist_item_ids, list):
            for sid in shortlist_item_ids:
                s = str(sid or "").strip()
                if s in valid_ids:
                    restrict_candidates.add(s)
        for tid in tag_map.keys():
            if tid in valid_ids:
                restrict_candidates.add(tid)
        if anchor_item_id and str(anchor_item_id).strip() in valid_ids:
            restrict_candidates.add(str(anchor_item_id).strip())

        restrict_ids_to_use: Optional[set] = None
        if restrict_candidates:
            by_id_check = {str(it.get("id") or "").strip(): it for it in wardrobe if isinstance(it, dict)}
            r_items = [by_id_check[rid] for rid in restrict_candidates if rid in by_id_check]
            can_complete = any(it.get("category") == "dresses" for it in r_items) or (
                any(_is_base_capable_top(it) for it in r_items)
                and any(it.get("category") == "bottoms" for it in r_items)
            )
            if can_complete:
                restrict_ids_to_use = restrict_candidates

        catalog_lines, ai_catalog_mode = _build_ai_wardrobe_catalog(
            wardrobe,
            ranked_by_cat,
            anchor_id=anchor_item_id,
            max_items=AI_CATALOG_FULL_LIMIT,
            restrict_ids=restrict_ids_to_use,
            item_tag_map=tag_map if has_garment_vision else None,
        )
        ai_catalog_count = len(catalog_lines)

        shown_ids = set(restrict_ids_to_use) if restrict_ids_to_use else set(tag_map.keys())
        unseen_lines: List[str] = []
        if has_garment_vision and allow_more_items and safe_round < 2 and shown_ids:
            for c in CATEGORIES:
                for it in ranked_by_cat.get(c, []):
                    iid = str(it.get("id") or "").strip()
                    if not iid or iid in shown_ids:
                        continue
                    role = _infer_top_layer_role(it) if c == "tops" else "-"
                    unseen_lines.append(
                        f"{iid}|{c}|{it.get('subcategory') or ''}|{it.get('primary_color') or ''}|role={role}"
                    )
                    if len(unseen_lines) >= 40:
                        break
                if len(unseen_lines) >= 40:
                    break
        can_request_more = bool(has_garment_vision and allow_more_items and safe_round < 2 and unseen_lines)
        trend_obj = TREND_PROFILES.get(trend, TREND_PROFILES["balanced"])
        formality_clause = (
            f"FormalityTarget={eff_form_rounded:.1f}/5 (user slider: {norm_tf:.1f}/5)"
            if norm_tf is not None
            else f"FormalityTarget={eff_form_rounded:.1f}/5"
        )
        anchor_clause = (
            f"AnchorItemID='{anchor_item_id}' (MUST appear in every outfit).\n"
            if anchor_item_id
            else ""
        )
        ref_block = _format_reference_outfit_prompt_block(active_ref, for_shortlist=False)
        exclude_clause = (
            f"PreviouslyShownCoreSignatures={json.dumps(sorted(excluded_sigs)[:15])} (avoid repeating these exact core combinations unless no other wearable options exist).\n"
            if excluded_sigs
            else ""
        )
        if has_garment_vision and has_photo_vision:
            image_mapping_block = (
                f"Attached images: Image 1 is the user's optional reference photo (use strictly for constructive "
                f"skin-tone harmony, neckline balance, and drape — never comment negatively on appearance). "
                f"Images 2-{1 + len(parsed_sheets)} are labeled garment contact sheets showing actual photos "
                f"for WardrobeCatalog items tagged img=#01..#NN.\n"
            )
        elif has_garment_vision:
            image_mapping_block = (
                f"Attached images: Images 1-{len(parsed_sheets)} are labeled garment contact sheets showing "
                f"actual photos for WardrobeCatalog items tagged img=#01..#NN.\n"
            )
        elif has_photo_vision:
            image_mapping_block = (
                "An optional reference photo of the user is attached — use it strictly as constructive visual context "
                "for flattering skin-tone harmony, collar/neckline balance, and silhouette/drape choices "
                "(never comment negatively on appearance).\n"
            )
        else:
            image_mapping_block = ""

        rule_6_visual = (
            "Inspect the attached labeled garment contact sheet photos (#01..#NN matching each catalog row's img=#XX tag) "
            "for actual collar/neck height, full-zip stand collars, hoods, bulk, drape, prints, and true colors before pairing pieces. "
            if has_garment_vision
            else ""
        )
        opening_line = (
            f"You are a world-class, editorial personal fashion stylist completing visual curation (Turn {safe_round + 1}) of a multi-turn outfit-building session. "
            f"Apply expert judgment in real-world thermal comfort, intentional silhouette and proportion balance, fabric weight, color harmony, and neckline pairing. "
            f"The WardrobeCatalog below is the shortlist prepared specifically for building {safe_limit} distinct, complete, wearable outfits from the user's real wardrobe.\n"
            if has_garment_vision
            else f"You are a world-class, editorial personal fashion stylist curating {safe_limit} distinct, complete, wearable outfits DIRECTLY from the user's real wardrobe catalog below.\n"
        )
        rec_cold = ct["cold_layer_cut"]
        rec_deep_cold = ct["deep_cold_cut"]
        rec_hot = ct["hot_cut"]
        rec_shorts_cut = ct["shorts_cut"]
        rec_disq_shorts = ct["disqualify_shorts_cut"]
        standalone_hoodie_floor = max(42, rec_deep_cold - 4)
        more_items_rule = (
            "7. REQUEST MORE / DIFFERENT PIECES IF SHORTLIST FALLS SHORT: If after visually inspecting the attached photos some or ALL of the shortlisted pieces do NOT work well together (clashing collars/hoods, bulky silhouettes, wrong drape/vibe, or not enough strong matches), do NOT force weak outfits. Set need_more_items=true, list the weak or clashing IDs in reject_item_ids, optionally pick exact replacement IDs from OtherAvailableClosetIDs in requested_item_ids, and write 1 short sentence in request_reason explaining what didn't work and what you want instead.\n"
            if can_request_more
            else ""
        )
        more_items_block = (
            f"OtherAvailableClosetIDs ({len(unseen_lines)} unseen items not pictured yet — request replacements from here if needed):\n"
            + "\n".join(unseen_lines)
            + "\n"
            if can_request_more
            else ""
        )
        json_schema = (
            '{"need_more_items":false,"reject_item_ids":[],"requested_item_ids":[],"request_reason":"","outfits":[{"item_ids":["exact-id-1","exact-id-2"],"base_top_id":"","midlayer_top_id":"","stylist_note":"2 crisp practical sentences explaining why these exact pieces work together for the weather, occasion, and vibe."}]}'
            if can_request_more
            else '{"outfits":[{"item_ids":["exact-id-1","exact-id-2"],"base_top_id":"","midlayer_top_id":"","stylist_note":"2 crisp practical sentences explaining why these exact pieces work together for the weather, occasion, and vibe."}]}'
        )
        prompt = (
            opening_line
            + f"Context: Occasion='{effective_occasion or 'Everyday'}', {formality_clause}, TimeOfDay='{tod_label}', "
            f"Temp={temp_prompt_str}, Weather={condition}{wind_prompt_bit}, StyleVibe='{trend_obj['label']} — {trend_obj['description']}'.\n"
            + f"ComfortRange: Feels cold below {rec_cold}F (add warm midlayers/insulated outerwear; deep cold <={rec_deep_cold}F requires real insulation or base+midlayer+shell — never a bare tee under a thin unlined utility/windbreaker jacket alone); feels warm above {rec_hot}F (drop extra layers).\n"
            + f"StyleVibeDirective: '{trend_obj['label']}' — {trend_obj['description']} TargetColors=[{', '.join(trend_obj['preferred_colors'])}]; TargetFits=[{', '.join(trend_obj['preferred_fits'])}]; TargetTags=[{', '.join(trend_obj['preferred_tags'])}]; StylingCue='{trend_obj['tip']}'.\n"
            + (
                f"UserRestyleRequest='{parsed_fb['raw']}' (HIGH PRIORITY: follow these exact preferences and acknowledge them clearly in each stylist_note).\n"
                if parsed_fb["raw"]
                else ""
            )
            + ref_block
            + anchor_clause
            + exclude_clause
            + (f"{about_me_text}\n" if about_me_text else "")
            + image_mapping_block
            + "Strict selection rules:\n"
            + "1. ONLY use exact `id` values present in WardrobeCatalog below. Never invent or modify IDs.\n"
            + f"2. Each outfit needs either a dress OR (1-2 tops + 1 bottom), plus shoes if available, optional outerwear (recommended <={rec_cold}F or rainy/windy unless a warm Base + Hoodie/Fleece already covers dry {standalone_hoodie_floor}-{rec_shorts_cut}F weather; avoid >={rec_hot}F), and optional 1 accessory. At <={rec_deep_cold}F, pair either insulated outerwear (puffer, parka, wool/lined coat) OR a warm midlayer (sweater, hoodie, fleece, flannel) under a thin unlined shell/utility jacket — never a bare tee under a thin windbreaker/utility jacket alone.\n"
            + f"3. BASE LAYER REQUIRED, LAYER OPTIONAL: Every non-dress outfit MUST include a base-capable top (role=base, role=both, or role=solo). A role=midlayer top (sweater, hoodie, fleece, cardigan, overshirt, jacket, vest) is OPTIONAL and may ONLY be added as midlayer_top_id layered over a role=base or role=both base_top_id — NEVER as the sole top. Two-top layering is encouraged when Temp<={rec_shorts_cut}F or for layered vibes (Outdoor & Earth-Tone Layers, Classic Smart & Layered). Never double solo tops, never pair tee+tee or sweater+sweater, and never assign a midlayer/jacket/coat as base_top_id.\n"
            + f"4. Respect weather, ComfortRange & formality: avoid shorts, open sandals, or sleeveless tops in cold (<={rec_disq_shorts}F), rainy/snowy, or formal/holiday (formality>=3) settings when better pieces exist. Avoid stiff collared dress shirts when formality<=2.5 or requested.\n"
            + f"5. HONOR StyleVibeDirective & DIVERSIFY PALETTES: Actively prioritize WardrobeCatalog pieces matching StyleVibeDirective's TargetColors, TargetFits, TargetTags, and layering cues whenever available. Do NOT default to plain black/white/grey basics across all outfits unless Minimalist & Polished is selected or the closet lacks matching pieces. Vary color palettes and distinct pieces across the {safe_limit} outfits, and explain in each stylist_note how the outfit delivers the weather, occasion, and chosen StyleVibe.\n"
            + f"6. COLLAR, HOOD & SILHOUETTE COMPATIBILITY: {rule_6_visual}"
            + f"A Base + Hoodie (or warm sweater/fleece) may stand alone WITHOUT an extra jacket in dry {standalone_hoodie_floor}-{rec_shorts_cut}F weather. "
            + "Roomy/open coats or relaxed jackets (overcoats, chore/field jackets, denim jackets, parkas) MAY layer over hoodies when the neckline sits cleanly, "
            + "but NEVER stack a fitted high-neck, stand-collar, funnel-neck, or tight full-zip jacket over a hoodie when the collar and hood clash. "
            + "Also aim for clean neckline/collar harmony — avoid awkwardly stacking two competing structured collars (such as a collared button-up under a high-neck, zip-collar, or bulky shawl-collar layer) unless the neckline visibly frames cleanly.\n"
            + more_items_rule
            + f"WardrobeCatalog ({ai_catalog_count} items, mode={ai_catalog_mode}):\n"
            + "\n".join(catalog_lines)
            + "\n"
            + more_items_block
            + "Return ONLY valid JSON:\n"
            + json_schema
        )
        if has_photo_vision and parsed_user_photo is not None and has_garment_vision:
            photo_mime, photo_b64 = parsed_user_photo
            ai_res, ai_err = _dispatch.call_ai_with_error(
                provider,
                api_key,
                prompt,
                image_b64=photo_b64,
                mime_type=photo_mime,
                extra_images=parsed_sheets,
                timeout=28,
            )
        elif has_garment_vision:
            ai_res, ai_err = _dispatch.call_ai_with_error(
                provider,
                api_key,
                prompt,
                image_b64=parsed_sheets[0][0],
                mime_type=parsed_sheets[0][1],
                extra_images=parsed_sheets[1:] or None,
                timeout=28,
            )
        elif has_photo_vision and parsed_user_photo is not None:
            photo_mime, photo_b64 = parsed_user_photo
            ai_res, ai_err = _dispatch.call_ai_with_error(
                provider,
                api_key,
                prompt,
                image_b64=photo_b64,
                mime_type=photo_mime,
                timeout=24,
            )
        else:
            ai_res, ai_err = _dispatch.call_ai_with_error(provider, api_key, prompt, timeout=20)

        if can_request_more and isinstance(ai_res, dict) and bool(ai_res.get("need_more_items")):
            raw_rej = ai_res.get("reject_item_ids") if isinstance(ai_res.get("reject_item_ids"), list) else []
            reject_ids: List[str] = []
            for rid in raw_rej:
                s = str(rid or "").strip()
                if s in valid_ids and s not in reject_ids:
                    reject_ids.append(s)
            raw_req = ai_res.get("requested_item_ids") if isinstance(ai_res.get("requested_item_ids"), list) else []
            requested_ids: List[str] = []
            rej_set = set(reject_ids)
            for rid in raw_req:
                s = str(rid or "").strip()
                if s in valid_ids and s not in shown_ids and s not in rej_set and s not in requested_ids:
                    requested_ids.append(s)
                    if len(requested_ids) >= AI_SHORTLIST_DEFAULT_MAX:
                        break
            req_reason = str(ai_res.get("request_reason") or "").strip()[:240]
            missing = [c for c in ("tops", "bottoms", "shoes") if not by_cat[c] and not by_cat["dresses"]]
            return {
                "outfits": [],
                "need_more_items": True,
                "request_reason": req_reason or "Requesting fresh closet options after visual inspection.",
                "reject_item_ids": reject_ids,
                "requested_item_ids": requested_ids,
                "visual_round": safe_round,
                "missing_categories": missing,
                "trend_info": TREND_PROFILES.get(trend, TREND_PROFILES["balanced"]),
                "about_me_applied": bool(about_me_text or has_photo_vision),
                "used_profile_photo_vision": False,
                "used_garment_vision": True,
                "visual_item_count": len(tag_map),
                "visual_sheet_count": len(parsed_sheets),
                "ai_visual_mode": "multi_turn_sheets",
                "cycled_all": False,
                "effective_formality": eff_form_rounded,
                "applied_feedback": parsed_fb["summary"],
                "selection_mode": "ai",
                "ai_catalog_count": ai_catalog_count,
                "ai_catalog_mode": ai_catalog_mode,
                "ai_source": provider,
            }

        if ai_res and isinstance(ai_res.get("outfits"), list):
            ai_picked = _validate_and_score_ai_outfits(
                ai_res["outfits"],
                wardrobe=wardrobe,
                temp_f=safe_temp,
                eff_temp=eff_temp,
                condition=condition,
                time_of_day=tod_key,
                occasion=effective_occasion,
                trend=trend,
                norm_tf=norm_tf,
                effective_target_form=effective_target_form,
                parsed_fb=parsed_fb,
                anchor_id=anchor_item_id,
                is_winter_holiday=is_winter_holiday,
                by_cat=by_cat,
                ranked_by_cat=ranked_by_cat,
                limit=safe_limit,
                comfort_thresholds=ct,
                wind_mph=norm_wind,
                reference_outfit=active_ref,
            )
            if ai_picked:
                ai_source_used = provider
                for entry in ai_picked:
                    csig = entry.get("core_signature") or _outfit_core_signature(entry["items"])
                    fsig = ",".join(str(x) for x in entry["item_ids"])
                    seen_cores.add(csig)
                    picked_sigs.add(fsig)
                    b_id = next((i["id"] for i in entry["items"] if i["category"] == "bottoms"), "")
                    t_key = tuple(sorted(i["id"] for i in entry["items"] if i["category"] == "tops"))
                    if b_id:
                        used_bottoms.add(b_id)
                    if t_key:
                        used_top_keys.add(t_key)
                    picked.append(entry)
            elif ai_err:
                ai_warning = ai_err
            else:
                ai_warning = "AI did not return valid owned outfit combinations."
        elif ai_err:
            ai_warning = ai_err

    cycled_all = False
    if len(picked) < safe_limit:
        for entry in scored:
            core_sig = entry.get("core_signature") or _outfit_core_signature(entry["items"])
            full_sig = ",".join(str(x) for x in entry["item_ids"])
            if core_sig in excluded_sigs or core_sig in seen_cores:
                continue
            bottom_id = next((i["id"] for i in entry["items"] if i["category"] == "bottoms"), "")
            top_key = tuple(sorted(i["id"] for i in entry["items"] if i["category"] == "tops"))
            if bottom_id and bottom_id in used_bottoms:
                continue
            if top_key and top_key in used_top_keys:
                continue
            seen_cores.add(core_sig)
            picked_sigs.add(full_sig)
            if bottom_id:
                used_bottoms.add(bottom_id)
            if top_key:
                used_top_keys.add(top_key)
            entry["selection_source"] = "rules"
            entry["swap_options"] = _build_swap_options(entry["items"], by_cat, ranked_by_cat)
            picked.append(entry)
            if len(picked) >= safe_limit:
                break

        if len(picked) < safe_limit:
            for entry in scored:
                core_sig = entry.get("core_signature") or _outfit_core_signature(entry["items"])
                full_sig = ",".join(str(x) for x in entry["item_ids"])
                if core_sig in excluded_sigs or core_sig in seen_cores or full_sig in picked_sigs:
                    continue
                seen_cores.add(core_sig)
                picked_sigs.add(full_sig)
                entry["selection_source"] = "rules"
                entry["swap_options"] = _build_swap_options(entry["items"], by_cat, ranked_by_cat)
                picked.append(entry)
                if len(picked) >= safe_limit:
                    break

        if not ai_source_used and eff_temp <= ct["shorts_cut"] and picked and not any(e.get("layer_roles") for e in picked):
            top_single_score = max(
                (p["score"] for p in picked if sum(1 for i in p["items"] if i.get("category") == "tops") == 1),
                default=picked[0]["score"],
            )
            layered_cands = [
                e
                for e in scored
                if e.get("layer_roles")
                and (e.get("core_signature") or _outfit_core_signature(e["items"])) not in excluded_sigs
                and (e.get("core_signature") or _outfit_core_signature(e["items"])) not in seen_cores
                and e["score"] >= top_single_score - 5.0
            ]
            if layered_cands:
                kept_bottoms = {
                    next((i["id"] for i in p["items"] if i["category"] == "bottoms"), "")
                    for p in picked[:-1]
                }
                kept_bottoms.discard("")
                distinct_layered = [
                    e
                    for e in layered_cands
                    if next((i["id"] for i in e["items"] if i["category"] == "bottoms"), "") not in kept_bottoms
                ]
                replacement = distinct_layered[0] if distinct_layered else layered_cands[0]
                dropped = picked.pop()
                seen_cores.discard(dropped.get("core_signature") or _outfit_core_signature(dropped["items"]))
                picked_sigs.discard(",".join(str(x) for x in dropped["item_ids"]))
                rep_core_sig = replacement.get("core_signature") or _outfit_core_signature(replacement["items"])
                rep_full_sig = ",".join(str(x) for x in replacement["item_ids"])
                seen_cores.add(rep_core_sig)
                picked_sigs.add(rep_full_sig)
                replacement["selection_source"] = "rules"
                replacement["swap_options"] = _build_swap_options(replacement["items"], by_cat, ranked_by_cat)
                picked.append(replacement)

        if len(picked) < safe_limit and excluded_sigs:
            cycled_all = True
        if len(picked) < safe_limit:
            for entry in scored:
                core_sig = entry.get("core_signature") or _outfit_core_signature(entry["items"])
                if core_sig in seen_cores and len(scored) > safe_limit * 2:
                    continue
                full_sig = ",".join(str(x) for x in entry["item_ids"])
                if full_sig in picked_sigs:
                    continue
                seen_cores.add(core_sig)
                picked_sigs.add(full_sig)
                entry["selection_source"] = "rules"
                entry["swap_options"] = _build_swap_options(entry["items"], by_cat, ranked_by_cat)
                picked.append(entry)
                if len(picked) >= safe_limit:
                    break

        if len(picked) < safe_limit:
            for entry in scored:
                full_sig = ",".join(str(x) for x in entry["item_ids"])
                if full_sig not in picked_sigs:
                    entry["selection_source"] = "rules"
                    entry["swap_options"] = _build_swap_options(entry["items"], by_cat, ranked_by_cat)
                    picked.append(entry)
                    picked_sigs.add(full_sig)
                if len(picked) >= safe_limit:
                    break

    for idx, o in enumerate(picked):
        if not o.get("selection_source"):
            o["selection_source"] = "rules"
        if not o.get("stylist_note"):
            pieces_str = " + ".join(i["name"] for i in o["items"][:3])
            o["stylist_note"] = (
                f"{o['harmony_type']}: {pieces_str} balances color, {tod_label.lower()} {safe_temp}°F comfort, "
                f"and {TREND_PROFILES.get(trend, TREND_PROFILES['balanced'])['label']} proportions."
            )
        o["rank"] = idx + 1

    ai_count = sum(1 for o in picked if o.get("selection_source") == "ai")
    if ai_count == len(picked) and ai_count > 0:
        selection_mode = "ai"
    elif ai_count > 0:
        selection_mode = "hybrid"
    else:
        selection_mode = "rules"

    missing = [c for c in ("tops", "bottoms", "shoes") if not by_cat[c] and not by_cat["dresses"]]
    out_res: Dict[str, Any] = {
        "outfits": picked,
        "missing_categories": missing,
        "trend_info": TREND_PROFILES.get(trend, TREND_PROFILES["balanced"]),
        "about_me_applied": bool(about_me_text or has_photo_vision),
        "used_profile_photo_vision": bool(has_photo_vision and ai_source_used),
        "used_garment_vision": bool(has_garment_vision and ai_source_used),
        "visual_item_count": len(tag_map) if has_garment_vision else 0,
        "visual_sheet_count": len(parsed_sheets) if has_garment_vision else 0,
        "ai_visual_mode": "multi_turn_sheets" if (has_garment_vision and ai_source_used) else "",
        "cycled_all": cycled_all,
        "effective_formality": eff_form_rounded,
        "applied_feedback": parsed_fb["summary"],
        "selection_mode": selection_mode,
        "ai_catalog_count": ai_catalog_count,
        "ai_catalog_mode": ai_catalog_mode,
        "effective_temp_f": eff_temp,
        "wind_mph": norm_wind,
        "reference_outfit_applied": bool(active_ref),
    }
    if ref_skipped_reason:
        out_res["reference_outfit_skipped_reason"] = ref_skipped_reason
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
