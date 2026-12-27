"""Color science and fashion color-matching utilities."""

from __future__ import annotations

import colorsys
import math
import re
from typing import Any, Dict, List, Tuple

# Curated fashion color palette: (Name, Hex, undertone, is_neutral)
FASHION_COLORS: List[Tuple[str, str, str, bool]] = [
    ("Obsidian Black", "#18181B", "neutral", True),
    ("Charcoal", "#3F3F46", "cool", True),
    ("Heather Grey", "#9CA3AF", "cool", True),
    ("Silver Mist", "#D1D5DB", "cool", True),
    ("Crisp White", "#FAFAFA", "neutral", True),
    ("Ivory", "#F5F0E6", "warm", True),
    ("Butter Cream", "#F3E5AB", "warm", True),
    ("Sand", "#D6C5B3", "warm", True),
    ("Oatmeal", "#C8B8A6", "warm", True),
    ("Camel", "#C19A6B", "warm", True),
    ("Cognac", "#9A5B32", "warm", True),
    ("Espresso", "#3D2B1F", "warm", True),
    ("Chocolate", "#5C3A21", "warm", True),
    ("Taupe", "#8B7D70", "neutral", True),
    ("Midnight Navy", "#1E293B", "cool", True),
    ("Classic Navy", "#1E3A5F", "cool", True),
    ("Denim Blue", "#4A6FA5", "cool", False),
    ("Slate Blue", "#64748B", "cool", True),
    ("Powder Blue", "#93C5FD", "cool", False),
    ("Cobalt", "#2563EB", "cool", False),
    ("Teal", "#0F766E", "cool", False),
    ("Forest Green", "#1B4332", "cool", False),
    ("Olive", "#556B2F", "warm", True),
    ("Sage", "#8FA98F", "cool", False),
    ("Emerald", "#059669", "cool", False),
    ("Burgundy", "#6B1D2F", "warm", False),
    ("Oxblood", "#4A1525", "warm", False),
    ("Crimson", "#B91C1C", "warm", False),
    ("Terracotta", "#B45309", "warm", False),
    ("Rust", "#9A3412", "warm", False),
    ("Coral", "#E07A5F", "warm", False),
    ("Blush Pink", "#F4C2C2", "warm", False),
    ("Dusty Rose", "#C08497", "cool", False),
    ("Mauve", "#9D758C", "cool", False),
    ("Plum", "#581C87", "cool", False),
    ("Lavender", "#C4B5FD", "cool", False),
    ("Mustard", "#D97706", "warm", False),
    ("Khaki", "#C3B091", "warm", True),
    ("Stone", "#D6D3D1", "neutral", True),
]


def hex_to_rgb(hex_color: str) -> Tuple[int, int, int]:
    """Parse a #RRGGBB hex string into an (r, g, b) tuple."""
    cleaned = (hex_color or "#3F3F46").strip().lstrip("#")
    if len(cleaned) == 3:
        cleaned = "".join(ch * 2 for ch in cleaned)
    if len(cleaned) != 6:
        return (63, 63, 70)
    try:
        return (int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16))
    except ValueError:
        return (63, 63, 70)


def rgb_to_hsl(r: int, g: int, b: int) -> Tuple[float, float, float]:
    """Convert RGB (0-255) to (hue_deg, sat_pct, light_pct)."""
    h, l, s = colorsys.rgb_to_hls(r / 255.0, g / 255.0, b / 255.0)
    return (h * 360.0, s * 100.0, l * 100.0)


def nearest_fashion_color(hex_color: str) -> Dict[str, Any]:
    """Map an arbitrary hex color to the closest curated fashion color."""
    r1, g1, b1 = hex_to_rgb(hex_color)
    best = FASHION_COLORS[0]
    best_dist = float("inf")
    for entry in FASHION_COLORS:
        r2, g2, b2 = hex_to_rgb(entry[1])
        rmean = (r1 + r2) / 2.0
        dr, dg, db = r1 - r2, g1 - g2, b1 - b2
        dist = math.sqrt(
            (2 + rmean / 256.0) * dr * dr + 4 * dg * dg + (2 + (255 - rmean) / 256.0) * db * db
        )
        if dist < best_dist:
            best_dist = dist
            best = entry
    h, s, l = rgb_to_hsl(r1, g1, b1)
    return {
        "name": best[0],
        "canonical_hex": best[1],
        "undertone": best[2],
        "is_neutral": best[3] or s < 16 or l < 14 or l > 92,
        "hue": round(h, 1),
        "saturation": round(s, 1),
        "lightness": round(l, 1),
    }


def normalize_color_list(
    raw_colors: Any,
    fallback_hex: str = "#3F3F46",
    legacy_secondary_hex: str = "",
) -> List[Dict[str, str]]:
    """
    Normalize garment colors into a non-empty list of {'hex': '#RRGGBB', 'name': '...'}.

    Index 0 is always the mandatory Main color; index 1..N are optional additional colors.
    Names are derived automatically from the hex value.
    """
    candidates: List[str] = []
    if isinstance(raw_colors, list):
        for entry in raw_colors:
            if isinstance(entry, dict) and entry.get("hex"):
                candidates.append(str(entry["hex"]).strip())
            elif isinstance(entry, str) and entry.strip():
                candidates.append(entry.strip())

    if not candidates:
        candidates.append(fallback_hex)
        if legacy_secondary_hex:
            candidates.append(legacy_secondary_hex)

    normalized: List[Dict[str, str]] = []
    seen_hexes = set()
    for hx in candidates:
        clean_hx = hx.upper()
        if not re.match(r"^#[0-9A-F]{6}$", clean_hx):
            continue
        if clean_hx in seen_hexes:
            continue
        seen_hexes.add(clean_hx)
        meta = nearest_fashion_color(clean_hx)
        normalized.append({"hex": clean_hx, "name": str(meta["name"])})

    if not normalized:
        fb = fallback_hex.upper() if re.match(r"^#[0-9a-fA-F]{6}$", fallback_hex) else "#3F3F46"
        meta = nearest_fashion_color(fb)
        normalized.append({"hex": fb, "name": str(meta["name"])})

    return normalized


def is_neutral_color(color_name: str, hex_color: str) -> bool:
    """Return True if a garment color acts as a wardrobe neutral."""
    low_name = (color_name or "").lower()
    neutral_words = (
        "black",
        "white",
        "ivory",
        "cream",
        "grey",
        "gray",
        "charcoal",
        "silver",
        "navy",
        "beige",
        "sand",
        "oatmeal",
        "camel",
        "tan",
        "khaki",
        "taupe",
        "espresso",
        "brown",
        "chocolate",
        "stone",
        "olive",
        "slate",
        "denim",
    )
    if any(w in low_name for w in neutral_words):
        return True
    info = nearest_fashion_color(hex_color)
    return bool(info["is_neutral"])


def hue_distance(h1: float, h2: float) -> float:
    """Shortest angular distance in degrees between two hues."""
    diff = abs(h1 - h2) % 360.0
    return 360.0 - diff if diff > 180.0 else diff


def extract_item_colors(item: Dict[str, Any]) -> List[Dict[str, str]]:
    """Return the normalized list of colors for an item (Main first, then additional)."""
    return normalize_color_list(
        item.get("colors"),
        fallback_hex=str(item.get("primary_hex") or "#3F3F46"),
        legacy_secondary_hex=str(item.get("secondary_hex") or ""),
    )


def evaluate_palette_harmony(items: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Evaluate color harmony across a list of garment dicts, supporting multi-color pieces.

    Returns a dict with score (0-36), harmony_type, colors, and tips.
    """
    if not items:
        return {"score": 0, "harmony_type": "None", "colors": [], "tips": []}

    infos = []
    extra_colors_by_item: List[Tuple[Dict[str, Any], List[Dict[str, Any]]]] = []
    all_palette_swatches: List[Dict[str, Any]] = []
    seen_swatch_hex = set()

    for it in items:
        c_list = extract_item_colors(it)
        main_c = c_list[0]
        meta = nearest_fashion_color(main_c["hex"])
        meta["item_id"] = it.get("id", "")
        meta["item_name"] = it.get("name", "Piece")
        meta["color_name"] = main_c["name"]
        meta["hex"] = main_c["hex"]
        meta["is_neutral"] = is_neutral_color(main_c["name"], main_c["hex"])
        infos.append(meta)

        extras = []
        for c in c_list[1:]:
            em = nearest_fashion_color(c["hex"])
            em["color_name"] = c["name"]
            em["hex"] = c["hex"]
            em["is_neutral"] = is_neutral_color(c["name"], c["hex"])
            extras.append(em)
        extra_colors_by_item.append((meta, extras))

        for c in c_list:
            if c["hex"] not in seen_swatch_hex:
                seen_swatch_hex.add(c["hex"])
                all_palette_swatches.append(
                    {
                        "name": c["name"],
                        "hex": c["hex"],
                        "neutral": is_neutral_color(c["name"], c["hex"]),
                    }
                )

    accents = [x for x in infos if not x["is_neutral"]]
    lightnesses = [float(x["lightness"]) for x in infos]
    contrast_span = max(lightnesses) - min(lightnesses) if lightnesses else 0.0

    tips: List[str] = []
    score = 18.0
    harmony_type = "Balanced Neutrals"

    # Rule 1: 60-30-10 / Neutral Anchoring across main garment colors
    if len(accents) == 0:
        score = 32.0 if contrast_span >= 22 else 29.0
        earth_words = ("olive", "khaki", "sand", "camel", "cognac", "espresso", "chocolate", "brown", "taupe", "oatmeal", "tan", "butter")
        strong_earth_words = ("olive", "khaki", "camel", "espresso", "brown", "chocolate", "cognac")
        blue_words = ("navy", "denim", "slate")
        achromatic_words = ("black", "white", "grey", "gray", "charcoal", "silver")
        warm_neutral_words = earth_words + ("ivory", "cream")
        earth_count = sum(1 for x in infos if any(w in x["color_name"].lower() for w in earth_words))
        has_strong_earth = any(any(w in x["color_name"].lower() for w in strong_earth_words) for x in infos)
        blue_count = sum(1 for x in infos if any(w in x["color_name"].lower() for w in blue_words))
        warm_neutral_count = sum(1 for x in infos if any(w in x["color_name"].lower() for w in warm_neutral_words))
        achromatic_count = sum(1 for x in infos if any(w in x["color_name"].lower() for w in achromatic_words))
        if earth_count >= 2 or (earth_count >= 1 and blue_count == 0 and has_strong_earth):
            if contrast_span >= 22:
                harmony_type = "Warm Earth-Tone Palette"
                tips.append("Earth-Tone Balance: Layered earth neutrals with crisp value contrast feel grounded and natural.")
            else:
                harmony_type = "Soft Earth-Tone Neutrals"
                tips.append("Soft Earth Tones: Close-value earth neutrals create an effortless, outdoorsy palette.")
        elif blue_count >= 1 and warm_neutral_count >= 1:
            harmony_type = "Classic Navy & Warm Neutrals"
            tips.append("Warm-Cool Balance: Deep navy or denim paired with warm neutrals feels crisp and timeless.")
        elif achromatic_count == len(infos):
            if contrast_span >= 35:
                harmony_type = "Crisp Monochrome Contrast"
                tips.append("Monochrome Contrast: Sharp black, white, and charcoal values create clean graphic definition.")
            else:
                harmony_type = "Monochromatic Minimalist"
                tips.append("Monochromatic Palette: Uniform tones feel intentional and elevated—let fabric texture add interest.")
        elif blue_count >= 1 and contrast_span >= 22:
            harmony_type = "Cool Architectural Neutrals"
            tips.append("Cool Neutral Contrast: Navy, slate, and cool greys build a sharp, modern palette.")
        elif contrast_span >= 22:
            harmony_type = "High-Contrast Tonal Neutrals"
            tips.append("Neutral Value Contrast: Light and dark neutrals create crisp architectural depth.")
        else:
            harmony_type = "Monochromatic Minimalist"
            tips.append("Monochromatic Palette: Uniform tones feel intentional and elevated—let fabric texture add interest.")
    elif len(accents) == 1:
        harmony_type = "60-30-10 Neutral Anchoring"
        score = 34.0
        accent_name = accents[0]["color_name"]
        tips.append(f"60-30-10 Rule: Grounded neutrals let {accent_name} act as a deliberate focal accent.")
    elif len(accents) == 2:
        h_diff = hue_distance(float(accents[0]["hue"]), float(accents[1]["hue"]))
        if h_diff <= 25:
            harmony_type = "Tonal / Monochromatic Accent"
            score = 31.0
            tips.append("Tonal Harmony: Two shades in the same color family read cohesive and editorial.")
        elif 25 < h_diff <= 65:
            harmony_type = "Analogous Color Harmony"
            score = 32.0
            tips.append("Analogous Pairing: Adjacent hues on the color wheel transition smoothly.")
        elif 145 <= h_diff <= 180:
            harmony_type = "Complementary Contrast"
            score = 33.0
            tips.append("Complementary Balance: Opposite color temperatures energize the look when anchored by neutrals.")
        elif 110 <= h_diff < 145:
            harmony_type = "Triadic / Editorial Pop"
            score = 26.0
            tips.append("Editorial Contrast: Distinct hues kept wearable by neutral grounding pieces.")
        else:
            harmony_type = "Mixed Hue Tension"
            score = 20.0
    else:
        unique_hues = [float(a["hue"]) for a in accents]
        spread = max(hue_distance(unique_hues[0], h) for h in unique_hues[1:])
        if spread < 40:
            harmony_type = "Layered Analogous Palette"
            score = 28.0
            tips.append("Tonal Layering: Multiple pieces stay within one cohesive hue slice.")
        else:
            harmony_type = "Busy Multi-Color"
            score = 12.0

    # Rule 2: Multi-color Pattern Bridging & Statement Grounding
    multi_color_count = sum(1 for _, extras in extra_colors_by_item if len(extras) >= 1)
    echo_found = False
    for main_meta, extras in extra_colors_by_item:
        for ex in extras:
            for other_main in infos:
                if other_main["item_id"] == main_meta["item_id"] and other_main["item_name"] == main_meta["item_name"]:
                    continue
                if ex["color_name"] == other_main["color_name"] or (
                    not ex["is_neutral"]
                    and not other_main["is_neutral"]
                    and hue_distance(float(ex["hue"]), float(other_main["hue"])) <= 22
                ):
                    echo_found = True
                    score += 2.0
                    tips.append(
                        f"Color Echoing: Secondary {ex['color_name']} on {main_meta['item_name']} bridges directly with {other_main['item_name']}."
                    )
                    break
            if echo_found:
                break
        if echo_found:
            break

    if multi_color_count == 1 and len(accents) <= 1:
        score += 1.5
        if not echo_found:
            tips.append("Multi-Color Anchor: Solid companion pieces let your multi-color piece stand out cleanly.")
    elif multi_color_count >= 2 and not echo_found:
        score -= 2.5

    # Rule 3: Undertone harmony (warm vs cool)
    undertones = {x["undertone"] for x in infos if x["undertone"] != "neutral"}
    if len(undertones) == 1:
        ut = next(iter(undertones))
        score += 2.0
        tips.append(f"Undertone Cohesion: Consistent {ut} undertones unify the pieces.")

    # Rule 4: Sandwich Method check (outerwear/top vs shoes lightness or color family)
    by_cat = {str(it.get("category")): it for it in items}
    top_or_outer = by_cat.get("outerwear") or by_cat.get("tops") or by_cat.get("dresses")
    shoes = by_cat.get("shoes")
    if top_or_outer and shoes:
        t_info = nearest_fashion_color(str(top_or_outer.get("primary_hex", "#3F3F46")))
        s_info = nearest_fashion_color(str(shoes.get("primary_hex", "#3F3F46")))
        if abs(float(t_info["lightness"]) - float(s_info["lightness"])) < 18 or (
            t_info["name"] == s_info["name"]
        ):
            score += 2.5
            tips.append("Sandwich Method: Top/outerwear echoes shoe tone, framing the outfit top-to-bottom.")

    if contrast_span >= 25 and len(items) >= 2:
        score += 1.5

    return {
        "score": round(min(36.0, max(0.0, score)), 1),
        "harmony_type": harmony_type,
        "tips": tips,
        "colors": all_palette_swatches[:8],
    }
