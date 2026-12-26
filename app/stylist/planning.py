"""Trip capsule packing planner, wardrobe addition suggester, and outfit photo matcher."""

from __future__ import annotations

import json
import math
import re
import time
import urllib.parse
from typing import Any, Dict, List, Optional

from app.color_utils import extract_item_colors, hex_to_rgb, nearest_fashion_color
from app.stylist import _dispatch
from app.stylist.constants import CATEGORIES, PACKING_STRATEGIES, TREND_PROFILES
from app.stylist.outfits import _build_scored_outfit_candidates, _format_about_me_prompt_block
from app.stylist.providers import _parse_data_url_parts, _resolve_text_provider


def _score_packing_candidate(
    entry: Dict[str, Any],
    packed_counts: Dict[str, int],
    packed_cats: set[str],
    strategy: str,
    prev_sig: str,
) -> float:
    """Adjust an outfit candidate's score for multi-day luggage reuse and day-to-day variety.

    Args:
        entry: Scored outfit candidate dictionary.
        packed_counts: Map of garment ID to how many prior days already packed it.
        packed_cats: Set of categories already represented in the suitcase.
        strategy: Packing strategy key (``"minimalist"``, ``"balanced"``, or ``"variety"``).
        prev_sig: Comma-joined sorted item IDs of the immediately preceding day's outfit.

    Returns:
        Adjusted floating-point ranking score for selecting this day's outfit.
    """
    bonus = 0.0
    sig = ",".join(sorted(entry.get("item_ids") or []))
    if prev_sig and sig == prev_sig:
        bonus -= 42.0

    for item in entry.get("items") or []:
        cat = item.get("category") or "tops"
        uses = packed_counts.get(item["id"], 0)
        already_packed = uses > 0
        has_packed_cat = cat in packed_cats

        if strategy == "minimalist":
            if cat == "shoes":
                bonus += 30.0 if already_packed else (-12.0 if has_packed_cat else 0.0)
            elif cat == "outerwear":
                bonus += 26.0 if already_packed else (-10.0 if has_packed_cat else 0.0)
            elif cat == "bottoms":
                bonus += 24.0 if already_packed else (-10.0 if has_packed_cat else 0.0)
            elif cat == "accessories":
                bonus += 14.0 if already_packed else (-4.0 if has_packed_cat else 0.0)
            else:
                bonus += -14.0 if already_packed else 4.0
        elif strategy == "balanced":
            if cat == "shoes":
                bonus += 20.0 if already_packed else (-6.0 if has_packed_cat else 0.0)
            elif cat == "outerwear":
                bonus += 18.0 if already_packed else (-5.0 if has_packed_cat else 0.0)
            elif cat == "bottoms":
                bonus += (12.0 if uses < 2 else -4.0) if already_packed else 0.0
            elif cat == "accessories":
                bonus += 8.0 if already_packed else 0.0
            else:
                bonus += -18.0 if already_packed else 4.0
        else:
            if cat in ("shoes", "outerwear"):
                bonus += 6.0 if already_packed else 2.0
            else:
                bonus += -22.0 if already_packed else 6.0

    return float(entry.get("score", 0.0)) + bonus


def plan_trip_packing(
    wardrobe: List[Dict[str, Any]],
    destination: str = "",
    days: int = 4,
    occasions: Optional[List[str]] = None,
    temp_f: int = 68,
    condition: str = "mild",
    strategy: str = "minimalist",
    trend: str = "balanced",
    gemini_api_key: str = "",
    ai_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
    about_me: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Generate a multi-day trip outfit itinerary and deduplicated capsule packing list.

    Args:
        wardrobe: List of wardrobe garment dictionaries.
        destination: Trip destination name.
        days: Number of trip days (clamped to 1..14).
        occasions: Optional list of planned trip occasions cycled across days.
        temp_f: Expected ambient temperature in degrees Fahrenheit.
        condition: Expected weather condition label.
        strategy: Packing reuse strategy (``"minimalist"``, ``"balanced"``, or ``"variety"``).
        trend: Target trend profile key.
        gemini_api_key: Optional Gemini API key.
        ai_provider: Optional preferred AI provider.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Anthropic Claude API key.
        about_me: Optional user About Me profile dictionary.

    Returns:
        Dictionary containing ``days_plan``, ``packing_list``, ``summary``, ``packing_tips``,
        and optional ``source``/``ai_warning``.
    """
    num_days = max(1, min(14, int(days or 4)))
    clean_strategy = strategy if strategy in PACKING_STRATEGIES else "minimalist"
    occ_list = [str(o or "").strip() for o in (occasions or []) if str(o or "").strip()]
    active_occasions = occ_list or ["Casual / Sightseeing"]

    if not wardrobe:
        return {
            "destination": destination or "Your Trip",
            "days": num_days,
            "strategy": clean_strategy,
            "strategy_info": PACKING_STRATEGIES[clean_strategy],
            "days_plan": [],
            "packing_list": [],
            "summary": {"total_days": num_days, "unique_pieces": 0, "total_outfit_slots": 0, "pieces_saved": 0, "reused_pieces": 0},
            "packing_tips": ["Add pieces to your wardrobe first so Tanuki can build your trip packing list."],
        }

    packed_counts: Dict[str, int] = {}
    packed_cats: set[str] = set()
    packed_days_by_id: Dict[str, List[int]] = {}
    item_by_id = {it["id"]: it for it in wardrobe if "id" in it}
    days_plan: List[Dict[str, Any]] = []
    prev_sig = ""
    candidates_by_occ: Dict[str, List[Dict[str, Any]]] = {}

    for d in range(num_days):
        day_occ = active_occasions[d % len(active_occasions)]
        if day_occ not in candidates_by_occ:
            scored, _ = _build_scored_outfit_candidates(
                wardrobe, occasion=day_occ, temp_f=temp_f, condition=condition, trend=trend
            )
            candidates_by_occ[day_occ] = scored
        pool = candidates_by_occ[day_occ]
        if not pool:
            continue

        best = pool[0]
        best_adj = float("-inf")
        for cand in pool[:220]:
            adj = _score_packing_candidate(cand, packed_counts, packed_cats, clean_strategy, prev_sig)
            if adj > best_adj:
                best_adj = adj
                best = cand

        prev_sig = ",".join(sorted(best.get("item_ids") or []))
        reused_today: List[str] = []
        for item in best["items"]:
            prev_uses = packed_counts.get(item["id"], 0)
            if prev_uses > 0:
                reused_today.append(item["name"])
            packed_counts[item["id"]] = prev_uses + 1
            packed_cats.add(item.get("category") or "tops")
            packed_days_by_id.setdefault(item["id"], []).append(d + 1)

        pieces_str = " + ".join(i["name"] for i in best["items"][:3])
        reuse_note = f" (reuses {', '.join(reused_today[:2])})" if reused_today else ""
        days_plan.append(
            {
                "day": d + 1,
                "occasion": day_occ,
                "items": best["items"],
                "item_ids": best["item_ids"],
                "score": best["score"],
                "harmony_type": best["harmony_type"],
                "color_palette": best["color_palette"],
                "reused_pieces": reused_today,
                "stylist_note": f"{best['harmony_type']}: {pieces_str} fits {day_occ} at {temp_f}°F{reuse_note}.",
            }
        )

    packing_list: List[Dict[str, Any]] = []
    total_slots = 0
    reused_count = 0
    for item_id, uses in packed_counts.items():
        it = item_by_id.get(item_id)
        if not it:
            continue
        total_slots += uses
        if uses > 1:
            reused_count += 1
        packing_list.append({**it, "pack_uses": uses, "pack_days": packed_days_by_id.get(item_id, [])})

    cat_order = {c: idx for idx, c in enumerate(CATEGORIES)}
    packing_list.sort(key=lambda x: (cat_order.get(x.get("category", "tops"), 99), -x["pack_uses"]))

    unique_pieces = len(packing_list)
    pieces_saved = max(0, total_slots - unique_pieces)
    packing_tips = [
        f"{PACKING_STRATEGIES[clean_strategy]['label']}: {unique_pieces} pieces cover {len(days_plan)} outfits ({pieces_saved} item slots saved through reuse).",
        (
            f"Wear your bulkiest outerwear and shoes on travel day to save luggage space for {temp_f}°F ({condition}) weather."
            if temp_f <= 58 or condition.lower() in ("rainy", "snowy", "windy")
            else f"Pack lightweight, breathable layers tailored for {temp_f}°F ({condition}) weather."
        ),
    ]

    ai_warning = None
    ai_source_used = None
    provider, api_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    if api_key and days_plan:
        about_me_text = _format_about_me_prompt_block(about_me)
        packed_summary = ", ".join(f"{p.get('name', '')} ({p.get('pack_uses', 1)}x)" for p in packing_list[:14])
        prompt = (
            f'You are a travel wardrobe stylist. Give 2 concise, practical packing tips for a {num_days}-day trip to "{destination or "the destination"}" '
            f"({temp_f}°F, {condition}, strategy: {PACKING_STRATEGIES[clean_strategy]['label']}). "
            f"Packed items: {packed_summary}.\n"
            + (f"{about_me_text}\n" if about_me_text else "")
            + 'Return ONLY JSON: {"tips": ["tip 1", "tip 2"]}'
        )
        ai_res, ai_err = _dispatch.call_ai_with_error(provider, api_key, prompt, timeout=14)
        if ai_res and isinstance(ai_res.get("tips"), list):
            ai_source_used = provider
            clean_ai = [str(t or "").strip() for t in ai_res["tips"] if str(t or "").strip()][:2]
            packing_tips.extend(clean_ai)
        elif ai_err:
            ai_warning = ai_err

    res: Dict[str, Any] = {
        "destination": destination or "Your Trip",
        "days": num_days,
        "temp_f": temp_f,
        "condition": condition,
        "strategy": clean_strategy,
        "strategy_info": PACKING_STRATEGIES[clean_strategy],
        "days_plan": days_plan,
        "packing_list": packing_list,
        "summary": {
            "total_days": len(days_plan),
            "unique_pieces": unique_pieces,
            "total_outfit_slots": total_slots,
            "pieces_saved": pieces_saved,
            "reused_pieces": reused_count,
        },
        "packing_tips": packing_tips,
    }
    if ai_source_used:
        res["source"] = ai_source_used
    if ai_warning:
        res["ai_warning"] = ai_warning
    return res


def _build_shop_links(query_text: str, wants_deals: bool = False) -> List[Dict[str, str]]:
    """Construct outbound Google Shopping search links for a suggested garment.

    Args:
        query_text: Search query describing the suggested garment.
        wants_deals: When ``True``, append the Google Shopping sales filter.

    Returns:
        List of ``{"label": ..., "url": ...}`` link dictionaries.
    """
    q = urllib.parse.quote((query_text or "").strip())
    return [
        {
            "label": "Google Shopping (Deals)" if wants_deals else "Google Shopping",
            "url": (
                f"https://www.google.com/search?tbm=shop&tbs=mr:1,sales:1&q={q}"
                if wants_deals
                else f"https://www.google.com/search?tbm=shop&q={q}"
            ),
        }
    ]


def suggest_wardrobe_additions(
    wardrobe: List[Dict[str, Any]],
    goal: str = "expand_style",
    trend: str = "balanced",
    category: str = "all",
    deal_pref: str = "any",
    max_budget: str = "",
    style_note: str = "",
    gemini_api_key: str = "",
    ai_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
    about_me: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Suggest high-impact new pieces to expand the user's wardrobe and unlock outfits.

    Args:
        wardrobe: List of existing wardrobe garment dictionaries.
        goal: Discovery goal (``"expand_style"``, ``"fill_gaps"``, or ``"unlock_outfits"``).
        trend: Target trend profile key.
        category: Optional category filter or ``"all"``.
        deal_pref: Deal preference (``"any"`` or ``"deals"``).
        max_budget: Optional user budget text.
        style_note: Optional free-text user styling request.
        gemini_api_key: Optional Gemini API key.
        ai_provider: Optional preferred AI provider.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Anthropic Claude API key.
        about_me: Optional user About Me profile dictionary.

    Returns:
        Dictionary containing ``source``, ``goal``, ``trend_label``, ``closet_snapshot``,
        ``suggestions``, and optional ``ai_warning``.
    """
    by_cat: Dict[str, List[Dict[str, Any]]] = {c: [] for c in CATEGORIES}
    subcat_set: set[str] = set()
    neutral_count = 0
    rain_ready = 0

    for it in wardrobe:
        c = it.get("category") or "tops"
        if c in by_cat:
            by_cat[c].append(it)
        if it.get("subcategory"):
            subcat_set.add(str(it["subcategory"]).lower())
        meta = nearest_fashion_color(str(it.get("primary_hex") or "#3F3F46"))
        if meta.get("is_neutral"):
            neutral_count += 1
        wtags = it.get("weather_tags") or []
        if "waterproof" in wtags or "water-resistant" in wtags:
            rain_ready += 1

    total = len(wardrobe)
    neutral_pct = round((neutral_count / total) * 100) if total else 0
    accent_pct = 100 - neutral_pct if total else 0

    def pick_pairings(cats: List[str]) -> List[str]:
        """Return up to 3 distinct wardrobe piece names from the requested categories."""
        names: List[str] = []
        for cat in cats:
            for item in by_cat.get(cat, []):
                nm = item.get("name")
                if nm and nm not in names:
                    names.append(nm)
                if len(names) >= 3:
                    return names
        return names

    trend_obj = TREND_PROFILES.get(trend, TREND_PROFILES["balanced"])
    low_note = (style_note or "").lower()
    wants_deals = deal_pref == "deals" or any(
        w in low_note for w in ("deal", "deals", "sale", "discount", "cheap", "budget", "affordable", "clearance", "outlet")
    )
    clean_cat = category if category in CATEGORIES else "all"
    provider, api_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    ai_warning = None

    if api_key:
        about_me_text = _format_about_me_prompt_block(about_me)
        closet_summary = {
            "total_pieces": total,
            "by_category": {c: len(by_cat[c]) for c in CATEGORIES},
            "neutral_pct": neutral_pct,
            "rain_ready_count": rain_ready,
            "sample_items": [
                f"{i.get('primary_color', '')} {i.get('name', '')} ({i.get('category', '')})".strip()
                for i in wardrobe[:18]
            ],
        }
        prompt = (
            "You are a personal fashion stylist helping a user discover new pieces to add to their wardrobe.\n"
            f"Goal: {goal} (expand_style = fresh silhouettes/colors/trends; fill_gaps = missing essentials/weather; unlock_outfits = maximize pairings).\n"
            f"Target trend: {trend_obj['label']} — {trend_obj['description']}\n"
            + (f"Requested category: {clean_cat}\n" if clean_cat != "all" else "")
            + f"Deal preference: {deal_pref}" + (f", Max budget: {max_budget}" if max_budget else "") + "\n"
            + (f'User request/context: "{style_note}"\n' if style_note else "")
            + (f"{about_me_text}\n" if about_me_text else "")
            + f"Current closet: {json.dumps(closet_summary)}\n"
            "Return ONLY valid JSON with 4 specific piece suggestions:\n"
            '{"suggestions":[{"name":"piece name","category":"tops|bottoms|outerwear|dresses|shoes|accessories","subcategory":"specific type","color_name":"Color","color_hex":"#HEX","est_price":"e.g. $65-$110","deal_tip":"short tip on finding deals or quality value","search_query":"concise shopping search query","why_it_fits":"2 sentences explaining why it looks great and fits their request","pairs_with":["exact item name from sample_items"],"outfits_unlocked":5,"trend_tag":"trend label"}]}'
        )
        ai_res, ai_err = _dispatch.call_ai_with_error(provider, api_key, prompt, timeout=18)
        if ai_res and isinstance(ai_res.get("suggestions"), list) and ai_res["suggestions"]:
            cleaned = []
            for idx, s in enumerate(ai_res["suggestions"][:5]):
                if not isinstance(s, dict):
                    continue
                name = str(s.get("name") or "Curated Piece")
                query = str(s.get("search_query") or name).strip()
                hex_val = str(s.get("color_hex") or "")
                cleaned.append(
                    {
                        "id": f"sug-ai-{int(time.time() * 1000)}-{idx}",
                        "name": name,
                        "category": s.get("category") if s.get("category") in CATEGORIES else "tops",
                        "subcategory": str(s.get("subcategory") or "Editorial Piece"),
                        "color_name": str(s.get("color_name") or "Olive"),
                        "color_hex": hex_val if re.match(r"^#[0-9a-fA-F]{6}$", hex_val) else "#556B2F",
                        "est_price": str(s.get("est_price") or (f"Within {max_budget}" if max_budget else "$60–$120")),
                        "deal_tip": str(s.get("deal_tip") or ("Check end-of-season sales, outlet stores, or price-drop alerts." if wants_deals else "Prioritize natural fibers and versatile tailoring.")),
                        "shop_links": _build_shop_links(query, wants_deals),
                        "why_it_fits": str(s.get("why_it_fits") or "Expands your wardrobe silhouette and pairs smoothly with your existing neutrals."),
                        "pairs_with": [str(x) for x in (s.get("pairs_with") or [])[:3]] or pick_pairings(["bottoms", "tops", "shoes"]),
                        "outfits_unlocked": max(2, min(20, int(s.get("outfits_unlocked") or 5))),
                        "trend_tag": str(s.get("trend_tag") or trend_obj["label"]),
                    }
                )
            if cleaned:
                return {
                    "source": provider,
                    "goal": goal,
                    "trend_label": trend_obj["label"],
                    "closet_snapshot": {"total": total, "neutral_pct": neutral_pct, "accent_pct": accent_pct, "rain_ready": rain_ready},
                    "suggestions": cleaned,
                }
        if ai_err:
            ai_warning = ai_err

    pool = [
        {
            "id": "sug-sage-overshirt",
            "name": "Washed Sage Relaxed Linen Overshirt",
            "category": "outerwear",
            "subcategory": "Field / Utility Jacket",
            "color_name": "Sage",
            "color_hex": "#6B7F6E",
            "why_it_fits": "Introduces a soft muted earth tone that flatters both warm and cool undertones without feeling loud—an easy way to step beyond basic black/grey.",
            "pairs_with": pick_pairings(["tops", "bottoms", "shoes"]),
            "outfits_unlocked": max(3, min(12, len(by_cat["bottoms"]) * 2 or 5)),
            "trend_tag": "Coastal / Relaxed Layering",
            "priority": 95 if neutral_pct >= 70 else 80,
        },
        {
            "id": "sug-espresso-loafers",
            "name": "Espresso Leather Penny Loafers",
            "category": "shoes",
            "subcategory": "Loafers",
            "color_name": "Espresso",
            "color_hex": "#3B2314",
            "why_it_fits": "Elevates casual tees and denim into smart-casual outfits in one step, giving you a polished alternative to sneakers.",
            "pairs_with": pick_pairings(["bottoms", "outerwear", "tops"]),
            "outfits_unlocked": max(4, min(14, (len(by_cat["tops"]) + len(by_cat["bottoms"])) or 6)),
            "trend_tag": "Quiet Luxury",
            "priority": 92 if "loafers" not in subcat_set else 60,
        },
        {
            "id": "sug-cobalt-knit",
            "name": "Cobalt Fine-Gauge Merino Crewneck",
            "category": "tops",
            "subcategory": "Crewneck Sweater",
            "color_name": "Cobalt",
            "color_hex": "#1D4ED8",
            "why_it_fits": "Adds an unexpected editorial pop of cool color that pairs effortlessly with charcoal, ivory, sand, and indigo denim.",
            "pairs_with": pick_pairings(["bottoms", "outerwear", "shoes"]),
            "outfits_unlocked": max(3, min(10, len(by_cat["bottoms"]) * 2 or 4)),
            "trend_tag": "Editorial Color Pop",
            "priority": 94 if goal == "expand_style" else 76,
        },
        {
            "id": "sug-stone-trench",
            "name": "Stone Water-Resistant Mac Trench",
            "category": "outerwear",
            "subcategory": "Trench Coat",
            "color_name": "Stone",
            "color_hex": "#D6D3D1",
            "why_it_fits": "Covers rainy commutes while brightening dark winter and fall looks with clean architectural drape.",
            "pairs_with": pick_pairings(["tops", "bottoms", "shoes"]),
            "outfits_unlocked": max(4, min(12, len(by_cat["tops"]) + 2 or 5)),
            "trend_tag": "All-Weather Tailoring",
            "priority": 96 if (rain_ready == 0 or goal == "fill_gaps") else 75,
        },
        {
            "id": "sug-pleated-wide",
            "name": "Oatmeal Pleated Wide-Leg Trousers",
            "category": "bottoms",
            "subcategory": "Tailored Trousers",
            "color_name": "Oatmeal",
            "color_hex": "#E7DFD3",
            "why_it_fits": "Shifts your silhouette toward relaxed modern tailoring—lighter and softer than dark trousers while pairing with every top you own.",
            "pairs_with": pick_pairings(["tops", "outerwear", "shoes"]),
            "outfits_unlocked": max(4, min(14, len(by_cat["tops"]) * 2 or 6)),
            "trend_tag": trend_obj["label"],
            "priority": 91 if goal in ("unlock_outfits", "expand_style") else 78,
        },
        {
            "id": "sug-burgundy-bag",
            "name": "Oxblood Structured Crossbody Bag",
            "category": "accessories",
            "subcategory": "Bag",
            "color_name": "Burgundy",
            "color_hex": "#6B1D2F",
            "why_it_fits": "A rich jewel-toned accessory lets you experiment with bold color in a low-risk 10% accent dose across neutral outfits.",
            "pairs_with": pick_pairings(["outerwear", "tops", "shoes"]),
            "outfits_unlocked": max(5, min(15, total or 6)),
            "trend_tag": "60-30-10 Accent",
            "priority": 89 if len(by_cat["accessories"]) <= 1 else 70,
        },
    ]

    budget_text = f"Target {max_budget}" if max_budget else ("$35–$85 (on sale)" if wants_deals else "$65–$140")
    words = [w for w in re.split(r"[^a-z0-9]+", low_note) if len(w) >= 3]
    for item in pool:
        score = int(item["priority"])
        if clean_cat != "all":
            score += 60 if item["category"] == clean_cat else -40
        text = f"{item['name']} {item['subcategory']} {item['color_name']} {item['why_it_fits']} {item['trend_tag']}".lower()
        for w in words:
            if w in text or w in item["category"]:
                score += 20
        item["est_price"] = budget_text
        item["deal_tip"] = (
            "Check seasonal sales, Nordstrom Rack, or Uniqlo promos for 25–40% off."
            if wants_deals
            else "Focus on breathable natural fibers and versatile cut."
        )
        item["shop_links"] = _build_shop_links(item["name"], wants_deals)
        item["_score"] = score

    pool.sort(key=lambda x: x["_score"], reverse=True)
    out: Dict[str, Any] = {
        "source": "smart-engine",
        "goal": goal,
        "trend_label": trend_obj["label"],
        "closet_snapshot": {"total": total, "neutral_pct": neutral_pct, "accent_pct": accent_pct, "rain_ready": rain_ready},
        "suggestions": pool[:4],
    }
    if ai_warning:
        out["ai_warning"] = ai_warning
    return out


def _normalize_hex_str(raw: Any) -> str:
    """Normalize a 3- or 6-digit hex color string to uppercase ``#RRGGBB`` format.

    Args:
        raw: Candidate hex string (with or without leading ``#``).

    Returns:
        Canonical ``#RRGGBB`` string, or ``""`` if invalid.
    """
    cleaned = str(raw or "").strip().upper()
    if not cleaned:
        return ""
    if not cleaned.startswith("#"):
        cleaned = f"#{cleaned}"
    if re.match(r"^#[0-9A-F]{3}$", cleaned):
        cleaned = "#" + "".join(ch * 2 for ch in cleaned[1:])
    return cleaned if re.match(r"^#[0-9A-F]{6}$", cleaned) else ""


def _rgb_distance(hex_a: str, hex_b: str) -> float:
    """Compute Euclidean distance in RGB space between two hex colors.

    Args:
        hex_a: First hex color string.
        hex_b: Second hex color string.

    Returns:
        Euclidean RGB distance (0.0 to ~441.67).
    """
    r1, g1, b1 = hex_to_rgb(hex_a)
    r2, g2, b2 = hex_to_rgb(hex_b)
    return math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2)


def _clamp_formality_label(raw: Any) -> str:
    """Normalize arbitrary formality strings to ``casual``, ``semi_formal``, or ``formal``.

    Args:
        raw: Raw formality label from AI output or client input.

    Returns:
        One of ``"casual"``, ``"semi_formal"``, or ``"formal"``.
    """
    val = str(raw or "").strip().lower().replace("-", "_").replace(" ", "_")
    if val in ("casual", "semi_formal", "formal"):
        return val
    if val in ("smart_casual", "business_casual", "elevated", "semiformal"):
        return "semi_formal"
    if val in ("dressy", "black_tie", "business_formal"):
        return "formal"
    return "casual"


def match_outfit_photo(
    image_data: str = "",
    wardrobe: Optional[List[Dict[str, Any]]] = None,
    color_bands: Optional[Dict[str, str]] = None,
    gemini_api_key: str = "",
    ai_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, Any]:
    """Match garments visible in an outfit photo against the user's wardrobe via vision AI or color fallback.

    Args:
        image_data: Outfit photo data URL or base64 payload.
        wardrobe: List of user wardrobe item dictionaries.
        color_bands: Optional local fallback hex map (``top_hex``, ``outerwear_hex``, ``bottom_hex``, ``shoes_hex``).
        gemini_api_key: Optional Gemini API key.
        ai_provider: Optional preferred AI provider.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Anthropic Claude API key.

    Returns:
        Match result dictionary containing ``source``, ``outfit_name``, ``formality_estimate``,
        ``detected_colors``, ``matched_items``, ``unmatched_items``, and optional ``ai_warning``.
    """
    items = [it for it in (wardrobe or []) if isinstance(it, dict) and str(it.get("id") or "").strip()]
    valid_ids = {str(it["id"]): it for it in items}

    catalog: List[Dict[str, Any]] = []
    for it in items[:80]:
        try:
            formality_val = int(it.get("formality") or 2)
        except (TypeError, ValueError):
            formality_val = 2
        catalog.append(
            {
                "id": str(it["id"]),
                "name": str(it.get("name") or "")[:60],
                "category": str(it.get("category") or ""),
                "subcategory": str(it.get("subcategory") or ""),
                "brand": str(it.get("brand") or "")[:40],
                "primary_color": str(it.get("primary_color") or ""),
                "colors": [c["name"] for c in extract_item_colors(it)[:3]],
                "formality": formality_val,
                "fabric": str(it.get("fabric") or "")[:30],
            }
        )

    image_b64, mime_type = _parse_data_url_parts(image_data)
    provider, api_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    ai_warning: Optional[str] = None

    if api_key and image_b64:
        prompt = (
            "Analyze the outfit worn in this photo and match visible garments to the user's wardrobe catalog JSON below.\n"
            f"Catalog: {json.dumps(catalog, separators=(',', ':'))}\n"
            "Return ONLY valid JSON:\n"
            '{"outfit_name":"short editorial look name","formality_estimate":"casual|semi_formal|formal",'
            '"detected_colors":[{"name":"Color","hex":"#RRGGBB"}],'
            '"matched_items":[{"item_id":"EXACT id from catalog","role":"top|outerwear|bottom|dress|shoes|accessory","confidence":0.85,"reason":"concise reason"}],'
            '"unmatched_items":[{"role":"top|outerwear|bottom|dress|shoes|accessory","description":"visible piece not in closet","color":"Color","category":"tops|bottoms|outerwear|dresses|shoes|accessories"}]}\n'
            "Only include item_id values that appear verbatim in Catalog. Do not repeat an item_id."
        )
        ai_res, ai_err = _dispatch.call_ai_with_error(
            provider,
            api_key,
            prompt,
            image_b64=image_b64,
            mime_type=mime_type,
            timeout=22,
            max_output_tokens=900,
        )
        if isinstance(ai_res, dict):
            detected_colors: List[Dict[str, str]] = []
            seen_hexes: set[str] = set()
            for entry in (ai_res.get("detected_colors") or [])[:8]:
                if not isinstance(entry, dict):
                    continue
                hx = _normalize_hex_str(entry.get("hex"))
                if not hx or hx in seen_hexes:
                    continue
                seen_hexes.add(hx)
                name = str(entry.get("name") or nearest_fashion_color(hx)["name"]).strip()[:40]
                detected_colors.append({"name": name, "hex": hx})

            matched_items: List[Dict[str, Any]] = []
            seen_item_ids: set[str] = set()
            for entry in ai_res.get("matched_items") or []:
                if not isinstance(entry, dict):
                    continue
                item_id = str(entry.get("item_id") or "").strip()
                if not item_id or item_id not in valid_ids or item_id in seen_item_ids:
                    continue
                seen_item_ids.add(item_id)
                try:
                    conf = float(entry.get("confidence", 0.7))
                except (TypeError, ValueError):
                    conf = 0.7
                conf = round(max(0.0, min(1.0, conf)), 2)
                matched_items.append(
                    {
                        "item_id": item_id,
                        "role": str(entry.get("role") or valid_ids[item_id].get("category") or "piece").strip()[:30],
                        "confidence": conf,
                        "reason": str(entry.get("reason") or "Visual match from photo.").strip()[:160],
                    }
                )

            unmatched_items: List[Dict[str, str]] = []
            for entry in (ai_res.get("unmatched_items") or [])[:8]:
                if not isinstance(entry, dict):
                    continue
                raw_cat = str(entry.get("category") or "").strip().lower()
                cat = raw_cat if raw_cat in CATEGORIES else "tops"
                unmatched_items.append(
                    {
                        "role": str(entry.get("role") or cat).strip()[:30],
                        "description": str(entry.get("description") or "Unmatched piece").strip()[:120],
                        "color": str(entry.get("color") or "").strip()[:40],
                        "category": cat,
                    }
                )

            return {
                "source": provider,
                "outfit_name": str(ai_res.get("outfit_name") or "Matched Outfit Look").strip()[:80],
                "formality_estimate": _clamp_formality_label(ai_res.get("formality_estimate")),
                "detected_colors": detected_colors,
                "matched_items": matched_items,
                "unmatched_items": unmatched_items,
            }
        if ai_err:
            ai_warning = ai_err

    bands = color_bands if isinstance(color_bands, dict) else {}
    slots = (
        ("top_hex", "top", ("tops", "dresses"), "tops"),
        ("outerwear_hex", "outerwear", ("outerwear",), "outerwear"),
        ("bottom_hex", "bottom", ("bottoms",), "bottoms"),
        ("shoes_hex", "shoes", ("shoes",), "shoes"),
    )

    detected_colors_fb: List[Dict[str, str]] = []
    seen_fb_hex: set[str] = set()
    matched_fb: List[Dict[str, Any]] = []
    unmatched_fb: List[Dict[str, str]] = []
    used_ids: set[str] = set()

    for band_key, role, slot_cats, default_cat in slots:
        band_hex = _normalize_hex_str(bands.get(band_key))
        if not band_hex:
            continue
        color_meta = nearest_fashion_color(band_hex)
        color_name = str(color_meta["name"])
        if band_hex not in seen_fb_hex:
            seen_fb_hex.add(band_hex)
            detected_colors_fb.append({"name": color_name, "hex": band_hex})

        best_item: Optional[Dict[str, Any]] = None
        best_dist = float("inf")
        for it in items:
            item_id = str(it["id"])
            if item_id in used_ids or str(it.get("category") or "") not in slot_cats:
                continue
            item_colors = extract_item_colors(it)
            min_dist = min((_rgb_distance(band_hex, c["hex"]) for c in item_colors), default=float("inf"))
            if min_dist < best_dist:
                best_dist = min_dist
                best_item = it

        if best_item is not None and best_dist <= 110.0:
            best_id = str(best_item["id"])
            used_ids.add(best_id)
            confidence = round(max(0.1, min(1.0, 1.0 - (best_dist / 160.0))), 2)
            matched_fb.append(
                {
                    "item_id": best_id,
                    "role": role,
                    "confidence": confidence,
                    "reason": f"Color match to {color_name} ({band_hex}) — RGB distance {round(best_dist)}.",
                }
            )
        else:
            unmatched_fb.append(
                {
                    "role": role,
                    "description": f"{color_name} {role}",
                    "color": color_name,
                    "category": default_cat,
                }
            )

    if matched_fb:
        form_vals: List[int] = []
        for m in matched_fb:
            try:
                form_vals.append(int(valid_ids[m["item_id"]].get("formality") or 2))
            except (TypeError, ValueError):
                form_vals.append(2)
        avg_form = sum(form_vals) / len(form_vals)
        formality_est = "formal" if avg_form >= 3.5 else ("semi_formal" if avg_form >= 2.5 else "casual")
    else:
        formality_est = "casual"

    outfit_name = (
        f"{detected_colors_fb[0]['name']} Inspo Look"
        if detected_colors_fb
        else "Photo Color-Match Look"
    )
    out_fb: Dict[str, Any] = {
        "source": "local-color-match",
        "outfit_name": outfit_name,
        "formality_estimate": formality_est,
        "detected_colors": detected_colors_fb,
        "matched_items": matched_fb,
        "unmatched_items": unmatched_fb,
    }
    if ai_warning:
        out_fb["ai_warning"] = ai_warning
    return out_fb
