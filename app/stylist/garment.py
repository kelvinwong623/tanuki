"""Garment metadata normalization, Local Smart Scan, vision scanning, and studio photo generation."""

from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional

from app.color_utils import normalize_color_list
from app.stylist import _dispatch
from app.stylist.constants import CATEGORIES, CLAUDE_NO_IMAGE_ERROR, DEFAULT_SUBCATEGORIES
from app.stylist.outfits import _infer_top_layer_role
from app.stylist.providers import (
    _is_paid_tier_message,
    _resolve_image_provider,
    _resolve_text_provider,
)


def _normalize_subcategory(cat: str, raw_subcat: str) -> str:
    """Match a subcategory against canonical defaults or clean Title-Case custom labels.

    Args:
        cat: Canonical garment category key (e.g. ``"tops"``, ``"shoes"``).
        raw_subcat: Raw subcategory string from AI or user input.

    Returns:
        Normalized subcategory label.
    """
    cleaned = (raw_subcat or "").strip()[:50]
    defaults = DEFAULT_SUBCATEGORIES.get(cat, [])
    if not cleaned:
        return defaults[0] if defaults else "Everyday Piece"

    low = cleaned.lower()
    synonyms = {
        "boxy t-shirt": "T-Shirt",
        "t-shirt / top": "T-Shirt",
        "casual top": "T-Shirt",
        "tee": "T-Shirt",
        "crewneck knit": "Crewneck Sweater",
        "knitwear / sweater": "Crewneck Sweater",
        "sweater": "Crewneck Sweater",
        "jeans": "Straight Jeans",
        "trousers": "Tailored Trousers",
        "active / lounge pants": "Joggers / Sweatpants",
        "skirt": "Midi Skirt",
        "coat": "Overcoat",
        "field / shell jacket": "Field / Utility Jacket",
        "jacket": "Field / Utility Jacket",
        "dress": "Midi Dress",
        "sneakers": "Low-Top Sneakers",
        "boots": "Chelsea Boots",
        "dress shoes / loafers": "Loafers",
        "sandals": "Sandals / Slides",
        "accessory": "Tote Bag",
    }
    if low in synonyms:
        return synonyms[low]

    for opt in defaults:
        if opt.lower() == low:
            return opt

    return " ".join(w.capitalize() if w.islower() else w for w in cleaned.split())


def _infer_is_base_layer(
    category: str,
    subcategory: str = "",
    name: str = "",
    fabric: str = "",
    explicit: Any = None,
) -> Optional[bool]:
    """Infer whether a top garment is worn directly against the skin as a base layer.

    Returns ``None`` for non-``"tops"`` categories. Honors strict boolean ``explicit``
    values when provided; otherwise returns ``True`` only for base-keyword tops and
    ``False`` for midlayers, versatile button-ups, jackets/coats, or unknown tops.

    Args:
        category: Normalized garment category string.
        subcategory: Normalized subcategory label.
        name: Garment display title.
        fabric: Garment fabric description.
        explicit: Optional raw ``is_base_layer`` value from AI or user input.

    Returns:
        ``True`` for base-layer tops, ``False`` for all other tops, or ``None`` for non-tops.
    """
    if category != "tops":
        return None
    if isinstance(explicit, bool):
        return explicit
    return (
        _infer_top_layer_role(
            {
                "category": category,
                "subcategory": subcategory,
                "name": name,
                "fabric": fabric,
            }
        )
        == "base"
    )


def _normalize_garment_fields(raw: Dict[str, Any], fallback_hex: str = "#3F3F46") -> Dict[str, Any]:
    """Sanitize AI or user garment categorization fields into canonical wardrobe schema values.

    Args:
        raw: Unsanitized garment metadata dictionary.
        fallback_hex: Default hex color used when no valid color is present.

    Returns:
        Normalized garment dictionary ready for wardrobe storage or outfit scoring.
    """
    cat = str(raw.get("category", "tops")).lower().strip()
    if cat not in CATEGORIES:
        alias = {
            "top": "tops",
            "shirt": "tops",
            "shirts": "tops",
            "bottom": "bottoms",
            "pants": "bottoms",
            "jeans": "bottoms",
            "coat": "outerwear",
            "jacket": "outerwear",
            "dress": "dresses",
            "shoe": "shoes",
            "footwear": "shoes",
            "accessory": "accessories",
        }
        cat = alias.get(cat, "tops")

    raw_primary_hex = str(raw.get("primary_hex") or fallback_hex).strip()
    if not re.match(r"^#[0-9a-fA-F]{6}$", raw_primary_hex):
        raw_primary_hex = fallback_hex
    raw_secondary_hex = str(raw.get("secondary_hex") or "").strip()

    colors = normalize_color_list(
        raw.get("colors"),
        fallback_hex=raw_primary_hex,
        legacy_secondary_hex=raw_secondary_hex,
    )
    primary_hex = colors[0]["hex"]
    primary_color = colors[0]["name"]

    subcat = _normalize_subcategory(cat, str(raw.get("subcategory") or ""))

    formality = raw.get("formality", 2)
    try:
        formality = max(1, min(5, int(formality)))
    except (TypeError, ValueError):
        formality = 2

    seasons = raw.get("seasons") or ["spring", "summer", "fall"]
    if isinstance(seasons, str):
        seasons = [s.strip().lower() for s in seasons.split(",") if s.strip()]
    valid_seasons = [s for s in seasons if s in ("spring", "summer", "fall", "winter")]
    if not valid_seasons:
        valid_seasons = ["spring", "fall"]

    try:
        temp_min = int(raw.get("temp_min_f", 50))
        temp_max = int(raw.get("temp_max_f", 78))
    except (TypeError, ValueError):
        temp_min, temp_max = 50, 78
    if temp_min > temp_max:
        temp_min, temp_max = temp_max, temp_min

    weather_tags = raw.get("weather_tags") or []
    if isinstance(weather_tags, str):
        weather_tags = [w.strip().lower() for w in weather_tags.split(",") if w.strip()]

    style_tags = raw.get("style_tags") or []
    if isinstance(style_tags, str):
        style_tags = [t.strip().lower() for t in style_tags.split(",") if t.strip()]

    name = str(raw.get("name") or f"{primary_color} {subcat}").strip()[:80]
    fabric = str(raw.get("fabric") or ("Leather" if cat in ("shoes", "accessories") else "Cotton")).strip()[:40]
    raw_layer_role = str(raw.get("layer_role") or "").strip().lower()
    raw_is_base = raw.get("is_base_layer")
    if cat != "tops":
        layer_role = ""
        is_base_layer: Optional[bool] = None
    else:
        layer_role = _infer_top_layer_role(
            {
                "category": cat,
                "subcategory": subcat,
                "name": name,
                "fabric": fabric,
                "layer_role": raw_layer_role,
                "is_base_layer": raw_is_base,
            }
        )
        if isinstance(raw_is_base, bool):
            is_base_layer = raw_is_base
        else:
            is_base_layer = layer_role == "base"

    return {
        "name": name,
        "brand": str(raw.get("brand") or "").strip()[:50],
        "category": cat,
        "subcategory": subcat,
        "layer_role": layer_role,
        "is_base_layer": is_base_layer,
        "colors": colors,
        "primary_color": primary_color[:40],
        "primary_hex": primary_hex.upper(),
        "pattern": str(raw.get("pattern") or "Solid").strip()[:40],
        "fabric": fabric,
        "fit": "" if cat in ("shoes", "accessories") else str(raw.get("fit") or "Regular").strip()[:30],
        "formality": formality,
        "seasons": valid_seasons,
        "temp_min_f": max(-10, min(110, temp_min)),
        "temp_max_f": max(-10, min(115, temp_max)),
        "weather_tags": weather_tags[:6],
        "style_tags": style_tags[:8],
        "notes": str(raw.get("notes") or "").strip()[:300],
    }


def _local_smart_scan(
    filename: str = "",
    hint: str = "",
    dominant_hex: str = "#3F3F46",
    secondary_hex: str = "",
    extracted_hexes: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Classify a garment using local keyword heuristics and color science without AI calls.

    Args:
        filename: Original uploaded image filename.
        hint: Optional user or store listing hint text.
        dominant_hex: Dominant hex color sampled from the image.
        secondary_hex: Optional secondary hex color sampled from the image.
        extracted_hexes: Optional ordered list of extracted hex color strings.

    Returns:
        Normalized garment metadata dictionary tagged with ``ai_source="local-smart-scan"``.
    """
    text = f"{filename} {hint}".lower()
    raw_hex_list = extracted_hexes if extracted_hexes else [dominant_hex] + ([secondary_hex] if secondary_hex else [])
    colors = normalize_color_list(raw_hex_list, fallback_hex=dominant_hex, legacy_secondary_hex=secondary_hex)
    color_name = colors[0]["name"]

    rules = [
        (("trench",), "outerwear", "Trench Coat", "Cotton Gabardine", 3, ["spring", "fall"], 42, 66, ["water-resistant", "windproof"], ["classic", "layered", "tailored"]),
        (("puffer", "parka"), "outerwear", "Puffer / Parka", "Technical Nylon", 2, ["winter", "fall"], 5, 45, ["insulated", "windproof", "water-resistant"], ["utility", "winter", "layered"]),
        (("overcoat", "coat"), "outerwear", "Overcoat", "Wool Blend", 4, ["fall", "winter"], 18, 58, ["windproof", "insulated"], ["classic", "layered", "tailored"]),
        (("blazer", "suit jacket", "sport coat"), "outerwear", "Blazer", "Wool", 4, ["spring", "fall", "winter"], 45, 72, [], ["tailored", "smart", "minimal"]),
        (("bomber",), "outerwear", "Bomber Jacket", "Nylon / Twill", 2, ["spring", "fall"], 45, 68, ["windproof"], ["casual", "street", "layered"]),
        (("denim jacket",), "outerwear", "Denim Jacket", "Denim", 2, ["spring", "fall"], 48, 72, [], ["90s", "casual", "denim"]),
        (("leather jacket", "moto jacket", "biker jacket"), "outerwear", "Leather Jacket", "Leather", 3, ["spring", "fall", "winter"], 40, 66, ["windproof"], ["classic", "street", "elevated"]),
        (("rain", "shell", "windbreaker", "anorak"), "outerwear", "Rain Shell", "Technical Shell", 2, ["spring", "fall"], 42, 70, ["waterproof", "windproof"], ["utility", "gorpcore"]),
        (("jacket",), "outerwear", "Field / Utility Jacket", "Cotton Twill", 2, ["spring", "fall"], 42, 68, ["windproof"], ["casual", "layered", "utility"]),
        (("oxford shoe", "dress shoe"), "shoes", "Dress Shoes / Oxfords", "Leather", 4, ["spring", "summer", "fall"], 42, 85, [], ["tailored", "smart", "quiet-luxury"]),
        (("hoodie", "sweatshirt"), "tops", "Hoodie / Sweatshirt", "Cotton Fleece", 1, ["fall", "winter", "spring"], 38, 68, ["insulated"], ["casual", "athleisure", "relaxed"]),
        (("cardigan",), "tops", "Cardigan", "Knit Wool / Cotton", 3, ["fall", "winter", "spring"], 42, 70, ["insulated"], ["layered", "preppy", "cozy"]),
        (("turtleneck",), "tops", "Turtleneck", "Merino Knit", 3, ["fall", "winter"], 25, 60, ["insulated"], ["quiet-luxury", "minimal", "tailored"]),
        (("pullover", "sweater", "knit", "crewneck"), "tops", "Crewneck Sweater", "Knit Cotton", 2, ["fall", "winter", "spring"], 38, 66, ["insulated"], ["cozy", "layered", "casual"]),
        (("polo",), "tops", "Polo", "Pique Cotton", 3, ["spring", "summer", "fall"], 58, 88, ["breathable"], ["preppy", "smart", "classic"]),
        (("blouse",), "tops", "Blouse", "Silk / Viscose", 3, ["spring", "summer", "fall"], 55, 85, ["breathable"], ["elevated", "smart"]),
        (("oxford", "button", "dress shirt"), "tops", "Button-Up Shirt", "Cotton", 3, ["spring", "summer", "fall"], 52, 82, ["breathable"], ["smart", "classic", "tailored"]),
        (("tank", "camisole"), "tops", "Tank / Camisole", "Ribbed Cotton", 1, ["summer", "spring"], 68, 100, ["breathable"], ["summer", "minimal", "layered"]),
        (("tee", "t-shirt", "tshirt", "top", "shirt"), "tops", "T-Shirt", "Cotton", 1, ["spring", "summer", "fall"], 60, 95, ["breathable"], ["casual", "minimal", "everyday"]),
        (("wide",), "bottoms", "Wide-Leg Jeans", "Denim", 2, ["spring", "fall", "winter"], 32, 78, [], ["90s", "relaxed", "denim"]),
        (("jean", "denim"), "bottoms", "Straight Jeans", "Denim", 2, ["spring", "fall", "winter"], 30, 78, [], ["casual", "denim", "90s", "everyday"]),
        (("cargo",), "bottoms", "Cargo Pants", "Cotton Ripstop", 2, ["spring", "fall"], 45, 78, [], ["utility", "gorpcore", "street"]),
        (("chino",), "bottoms", "Chinos", "Cotton Twill", 3, ["spring", "summer", "fall"], 48, 84, [], ["preppy", "smart", "classic"]),
        (("trouser", "slack", "pleated", "pant"), "bottoms", "Tailored Trousers", "Wool / Twill", 4, ["spring", "summer", "fall", "winter"], 40, 82, [], ["tailored", "smart", "minimal"]),
        (("short", "bermuda"), "bottoms", "Shorts", "Cotton / Linen", 1, ["summer", "spring"], 70, 105, ["breathable"], ["casual", "summer"]),
        (("skirt", "midi", "maxi"), "bottoms", "Midi Skirt", "Viscose / Cotton", 3, ["spring", "summer", "fall"], 55, 88, ["breathable"], ["elevated", "chic"]),
        (("jogger", "sweatpant", "legging", "track"), "bottoms", "Joggers / Sweatpants", "Fleece / Tech", 1, ["fall", "winter", "spring"], 35, 72, [], ["athleisure", "comfort", "sporty"]),
        (("jumpsuit", "romper"), "dresses", "Jumpsuit / Romper", "Cotton / Linen", 3, ["spring", "summer", "fall"], 58, 88, ["breathable"], ["elevated", "chic"]),
        (("slip",), "dresses", "Slip Dress", "Silk Blend", 4, ["spring", "summer", "fall"], 58, 90, ["breathable"], ["elevated", "date", "quiet-luxury"]),
        (("dress", "gown"), "dresses", "Midi Dress", "Cotton / Silk Blend", 3, ["spring", "summer", "fall"], 58, 90, ["breathable"], ["elevated", "chic"]),
        (("runner", "running"), "shoes", "Running Sneakers", "Mesh", 1, ["spring", "summer", "fall"], 40, 95, ["breathable"], ["athleisure", "sporty"]),
        (("sneaker", "trainer"), "shoes", "Low-Top Sneakers", "Leather / Mesh", 2, ["spring", "summer", "fall", "winter"], 30, 95, [], ["casual", "minimal", "everyday"]),
        (("chelsea", "boot", "combat"), "shoes", "Chelsea Boots", "Leather", 3, ["fall", "winter", "spring"], 15, 65, ["water-resistant"], ["classic", "utility", "layered"]),
        (("loafer", "oxford shoe", "derby"), "shoes", "Loafers", "Leather", 4, ["spring", "summer", "fall"], 42, 85, [], ["tailored", "smart", "quiet-luxury"]),
        (("heel", "pump"), "shoes", "Heels / Pumps", "Leather", 4, ["spring", "summer", "fall"], 50, 88, [], ["elevated", "date", "formal"]),
        (("flat", "mule"), "shoes", "Flats / Mules", "Leather", 3, ["spring", "summer", "fall"], 52, 88, [], ["minimal", "chic"]),
        (("sandal", "slide", "flip"), "shoes", "Sandals / Slides", "Leather / Rubber", 1, ["summer"], 72, 105, ["breathable"], ["summer", "casual"]),
        (("shoe",), "shoes", "Low-Top Sneakers", "Leather", 2, ["spring", "summer", "fall", "winter"], 30, 95, [], ["casual", "minimal", "everyday"]),
        (("scarf",), "accessories", "Scarf", "Wool / Silk", 3, ["fall", "winter", "spring"], 15, 65, ["insulated"], ["layered", "classic"]),
        (("beanie",), "accessories", "Beanie", "Knit Wool", 1, ["winter", "fall"], 10, 50, ["insulated"], ["casual", "winter"]),
        (("hat", "cap"), "accessories", "Hat / Cap", "Cotton Twill", 1, ["spring", "summer", "fall"], 45, 98, [], ["casual", "sporty"]),
        (("belt",), "accessories", "Belt", "Leather", 3, ["spring", "summer", "fall", "winter"], 10, 100, [], ["classic", "tailored"]),
        (("watch", "ring", "necklace", "jewelry"), "accessories", "Watch / Jewelry", "Metal / Leather", 3, ["spring", "summer", "fall", "winter"], 10, 100, [], ["minimal", "elevated"]),
        (("sunglass",), "accessories", "Sunglasses", "Acetate", 2, ["spring", "summer", "fall"], 40, 105, [], ["summer", "classic"]),
        (("bag", "tote", "crossbody", "backpack"), "accessories", "Tote Bag", "Leather / Canvas", 2, ["spring", "summer", "fall", "winter"], 15, 100, [], ["everyday", "minimal"]),
        (("leather",), "outerwear", "Leather Jacket", "Leather", 3, ["spring", "fall", "winter"], 40, 66, ["windproof"], ["classic", "street", "elevated"]),
    ]

    matched = None
    for rule in rules:
        if any(kw in text for kw in rule[0]):
            matched = rule
            break

    if matched:
        _, cat, subcat, fabric, formality, seasons, tmin, tmax, wtags, stags = matched
        if "linen" in text:
            fabric = "Linen"
            wtags = list(set(wtags + ["breathable"]))
        elif "wool" in text or "cashmere" in text:
            fabric = "Wool / Cashmere"
            wtags = list(set(wtags + ["insulated"]))
        elif "rain" in text or "gore" in text or "shell" in text:
            wtags = list(set(wtags + ["waterproof", "windproof"]))
        if "oversized" in text or "boxy" in text:
            fit = "Oversized"
        elif "relaxed" in text or "wide" in text:
            fit = "Relaxed"
        elif "slim" in text or "fitted" in text:
            fit = "Slim"
        elif "tailored" in text:
            fit = "Tailored"
        else:
            fit = "Regular"
        name = f"{color_name} {subcat}"
    else:
        cat = "tops"
        subcat = "T-Shirt"
        fabric = "Cotton"
        formality = 2
        seasons = ["spring", "summer", "fall"]
        tmin, tmax = 52, 82
        wtags = ["breathable"]
        stags = ["everyday", "minimal"]
        fit = "Regular"
        name = f"{color_name} {subcat}"

    pattern = "Striped" if len(colors) >= 2 and "stripe" in text else ("Multi-Tone" if len(colors) >= 3 else "Solid")
    for p_kw, p_name in (
        ("stripe", "Striped"),
        ("plaid", "Plaid"),
        ("check", "Checked"),
        ("floral", "Floral"),
        ("polka", "Polka Dot"),
        ("knit", "Textured Knit"),
        ("rib", "Ribbed"),
        ("camo", "Camo"),
        ("colorblock", "Colorblock"),
    ):
        if p_kw in text:
            pattern = p_name
            break

    normalized = _normalize_garment_fields(
        {
            "name": name,
            "category": cat,
            "subcategory": subcat,
            "colors": colors,
            "pattern": pattern,
            "fabric": fabric,
            "fit": fit,
            "formality": formality,
            "seasons": seasons,
            "temp_min_f": tmin,
            "temp_max_f": tmax,
            "weather_tags": wtags,
            "style_tags": stags,
            "notes": "Auto-categorized via Local Color & Smart Scan. Adjust any field manually if needed.",
        },
        fallback_hex=dominant_hex,
    )
    normalized["ai_source"] = "local-smart-scan"
    normalized["ai_confidence"] = 0.75 if matched else 0.58
    return normalized


def _build_garment_scan_prompt(
    has_back: bool = False,
    clean_user_cat: str = "",
    hint: str = "",
    existing_subcategories: Optional[Dict[str, List[str]]] = None,
) -> str:
    """Build a token-compact vision prompt for structured garment metadata extraction.

    Args:
        has_back: Whether both front and back garment images are attached.
        clean_user_cat: Optional validated user-selected category filter.
        hint: Optional user or store listing text hint.
        existing_subcategories: Optional mapping of category to custom user subcategories.

    Returns:
        Prompt string requesting strictly structured garment JSON.
    """
    target_cats = (clean_user_cat,) if clean_user_cat else CATEGORIES
    subcats_parts: List[str] = []
    for c in target_cats:
        base = list(DEFAULT_SUBCATEGORIES.get(c, []))
        extra = (existing_subcategories or {}).get(c, []) if isinstance(existing_subcategories, dict) else []
        for item_sc in extra:
            if isinstance(item_sc, str) and item_sc.strip() and item_sc.strip() not in base:
                base.append(item_sc.strip())
        subcats_parts.append(f"{c}:{','.join(base)}")
    subcats_line = "|".join(subcats_parts)
    cat_spec = f'"{clean_user_cat}"' if clean_user_cat else '"tops|bottoms|outerwear|dresses|shoes|accessories"'

    return (
        ("2 photos of SAME item (1=Front,2=Back); inspect both. " if has_back else "Analyze item photo. ")
        + "Reject unclear/non-wearable photos (quality_ok=false). Return ONLY JSON:\n"
        "{"
        '"quality_ok":bool,'
        '"quality_reason":"reason if false else \\"\\"",'
        '"name":"2-6 word title; include brand/model if logo/signature silhouette clear",'
        '"brand":"brand if logo/label/signature model clear else \\"\\"",'
        f'"category":{cat_spec},'
        '"subcategory":"prefer exact Subcategories match else 1-3 word Title-Case",'
        '"colors":["#RRGGBB main","#RRGGBB optional 2nd/3rd"],'
        '"pattern":"Solid|Striped|Plaid|Floral|Textured Knit|Colorblock|Graphic|etc",'
        '"fabric":"e.g. Cotton,Denim,Wool,Linen,Leather,Nylon",'
        '"fit":"Slim|Regular|Relaxed|Oversized|Tailored|Boxy|Straight|Wide; \\"\\" for shoes/accessories",'
        '"formality":1-5 (1=lounge,3=smart-casual,5=formal),'
        '"layer_role":"base|midlayer|both|solo (for tops only: base=worn against skin like T-shirt/tank/polo/blouse/thermal, midlayer=sweater/hoodie/cardigan/overshirt/jacket/coat, both=button-up/flannel/turtleneck, solo=standalone; \\"\\" for non-tops)",'
        '"seasons":["subset:spring,summer,fall,winter"],'
        '"temp_min_f":min F int,'
        '"temp_max_f":max F int,'
        '"weather_tags":["subset:waterproof,water-resistant,windproof,insulated,breathable"],'
        '"style_tags":["3-5 tags e.g. minimal,tailored,casual,90s,utility,preppy"],'
        '"notes":"1 short styling tip",'
        '"clarification_question":"optional short question if uncertain else \\"\\"",'
        '"clarification_field":"category|fabric|fit|pattern|\\"\\"",'
        '"clarification_options":["2-4 options if question else []"],'
        '"front_photo_quality_pct":0-100 int (clarity, lighting, unbunched flat/hung silhouette & detail visibility),'
        '"photo_quality_tip":"short 1-line tip if front_photo_quality_pct<85 else \\"\\"",'
        '"recommend_back_photo":bool (true if front clarity<70 or back view helps capture fit/back details; always false for shoes/accessories)'
        "}\n"
        f"Subcategories:{subcats_line}\n"
        + (f"User category:{clean_user_cat}\n" if clean_user_cat else "")
        + (f"Hint:{hint}\n" if hint else "")
    )


def analyze_garment(
    image_b64: Optional[str],
    mime_type: str = "image/jpeg",
    back_image_b64: Optional[str] = None,
    back_mime_type: str = "image/jpeg",
    user_category: str = "",
    image_stats: Optional[Dict[str, Any]] = None,
    filename: str = "",
    hint: str = "",
    dominant_hex: str = "#3F3F46",
    secondary_hex: str = "",
    extracted_hexes: Optional[List[str]] = None,
    existing_subcategories: Optional[Dict[str, List[str]]] = None,
    gemini_api_key: str = "",
    ai_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, Any]:
    """Scan a clothing image (with optional back view) and return structured garment metadata.

    Rejects unusable, blank, or low-resolution photos early and falls back to
    Local Smart Scan when no vision AI key is active or the upstream request fails.

    Args:
        image_b64: Base64-encoded front garment photo.
        mime_type: MIME type for ``image_b64``.
        back_image_b64: Optional base64-encoded back garment photo.
        back_mime_type: MIME type for ``back_image_b64``.
        user_category: Optional category selected by the user.
        image_stats: Optional client-computed image quality statistics dictionary.
        filename: Original filename used for local heuristic fallback.
        hint: Optional user or store description hint.
        dominant_hex: Primary extracted hex color fallback.
        secondary_hex: Optional secondary extracted hex color.
        extracted_hexes: Optional list of extracted hex colors.
        existing_subcategories: Optional mapping of category to existing custom subcategories.
        gemini_api_key: Optional Gemini API key.
        ai_provider: Optional preferred AI provider.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Anthropic Claude API key.

    Returns:
        Structured garment analysis dictionary including ``quality_ok``, ``ai_source``,
        normalized garment attributes, and photo quality tips.
    """
    if isinstance(image_stats, dict):
        w = int(image_stats.get("width") or 0)
        h = int(image_stats.get("height") or 0)
        buckets = int(image_stats.get("uniqueBuckets") or 0)
        bright = float(image_stats.get("meanBrightness") if image_stats.get("meanBrightness") is not None else 128)
        if w > 0 and h > 0 and (w < 120 or h < 120):
            return {
                "quality_ok": False,
                "quality_reason": "Photo resolution is too low (under 120×120). Upload a clearer photo or enter details manually.",
                "ai_source": "quality-check",
            }
        if buckets > 0 and buckets < 2:
            return {
                "quality_ok": False,
                "quality_reason": "Photo looks blank or flat-colored with no visible clothing details. Retake or enter details manually.",
                "ai_source": "quality-check",
            }
        if bright < 16 or bright > 248:
            return {
                "quality_ok": False,
                "quality_reason": "Photo is too dark or overexposed for AI scanning. Retake in even lighting or enter details manually.",
                "ai_source": "quality-check",
            }

    clean_user_cat = user_category.strip().lower() if user_category and user_category.strip().lower() in CATEGORIES else ""
    provider, api_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    ai_warning: Optional[str] = None
    if api_key and image_b64:
        prompt = _build_garment_scan_prompt(
            has_back=bool(back_image_b64),
            clean_user_cat=clean_user_cat,
            hint=hint,
            existing_subcategories=existing_subcategories,
        )
        extra_imgs = [(back_image_b64, back_mime_type or "image/jpeg")] if back_image_b64 else None
        ai_raw, ai_err = _dispatch.call_ai_with_error(
            provider,
            api_key,
            prompt,
            image_b64=image_b64,
            mime_type=mime_type,
            timeout=22,
            max_output_tokens=450,
            extra_images=extra_imgs,
        )
        if ai_raw:
            if ai_raw.get("quality_ok") is False:
                return {
                    "quality_ok": False,
                    "quality_reason": str(
                        ai_raw.get("quality_reason")
                        or "Photo is not clear enough for AI scan. Please retake or enter details manually."
                    ),
                    "ai_source": provider,
                }
            if clean_user_cat and not ai_raw.get("category"):
                ai_raw["category"] = clean_user_cat
            normalized = _normalize_garment_fields(ai_raw, fallback_hex=dominant_hex)
            if clean_user_cat and normalized.get("category") != clean_user_cat:
                normalized["category"] = clean_user_cat
                normalized["layer_role"] = (
                    _infer_top_layer_role(
                        {
                            "category": clean_user_cat,
                            "subcategory": normalized["subcategory"],
                            "name": normalized["name"],
                            "fabric": normalized["fabric"],
                            "layer_role": ai_raw.get("layer_role"),
                            "is_base_layer": ai_raw.get("is_base_layer"),
                        }
                    )
                    if clean_user_cat == "tops"
                    else ""
                )
                normalized["is_base_layer"] = (
                    _infer_is_base_layer(
                        clean_user_cat,
                        subcategory=normalized["subcategory"],
                        name=normalized["name"],
                        fabric=normalized["fabric"],
                        explicit=ai_raw.get("is_base_layer"),
                    )
                    if clean_user_cat == "tops"
                    else None
                )
            normalized["quality_ok"] = True
            normalized["ai_source"] = provider
            normalized["ai_confidence"] = 0.94
            normalized["clarification_question"] = str(ai_raw.get("clarification_question") or "").strip()
            normalized["clarification_field"] = str(ai_raw.get("clarification_field") or "").strip()
            opts = ai_raw.get("clarification_options")
            normalized["clarification_options"] = [str(o) for o in opts[:4]] if isinstance(opts, list) else []
            raw_pct = ai_raw.get("front_photo_quality_pct")
            if isinstance(raw_pct, (int, float)) and not isinstance(raw_pct, bool) and math.isfinite(raw_pct):
                front_quality_pct: Optional[int] = max(0, min(100, int(round(raw_pct))))
            else:
                front_quality_pct = None
            raw_tip = ai_raw.get("photo_quality_tip")
            photo_quality_tip = "" if raw_tip is None else str(raw_tip).strip()[:140]
            recommend_back = (
                bool(ai_raw.get("recommend_back_photo"))
                and not bool(back_image_b64)
                and normalized.get("category") not in ("shoes", "accessories")
            )
            normalized["front_photo_quality_pct"] = front_quality_pct
            normalized["photo_quality_tip"] = photo_quality_tip
            normalized["recommend_back_photo"] = recommend_back
            return normalized
        if ai_err:
            ai_warning = ai_err

    local_res = _local_smart_scan(
        filename=filename,
        hint=f"{hint} {clean_user_cat}".strip() if clean_user_cat else hint,
        dominant_hex=dominant_hex,
        secondary_hex=secondary_hex,
        extracted_hexes=extracted_hexes,
    )
    if ai_warning:
        local_res["ai_warning"] = ai_warning
    if clean_user_cat:
        if local_res.get("category") != clean_user_cat:
            local_res["category"] = clean_user_cat
            local_res["subcategory"] = DEFAULT_SUBCATEGORIES.get(clean_user_cat, ["Item"])[0]
            local_res["name"] = f"{local_res['primary_color']} {local_res['subcategory']}"
            local_res["layer_role"] = (
                _infer_top_layer_role(
                    {
                        "category": clean_user_cat,
                        "subcategory": local_res["subcategory"],
                        "name": local_res["name"],
                        "fabric": local_res["fabric"],
                    }
                )
                if clean_user_cat == "tops"
                else ""
            )
            local_res["is_base_layer"] = _infer_is_base_layer(
                clean_user_cat,
                subcategory=local_res["subcategory"],
                name=local_res["name"],
                fabric=local_res["fabric"],
            )
        if clean_user_cat in ("shoes", "accessories"):
            local_res["fit"] = ""
            if local_res.get("fabric") == "Cotton":
                local_res["fabric"] = "Leather"
    else:
        combined_text = f"{filename} {hint}".lower()
        if not any(k in combined_text for k in ("shirt", "tee", "sweater", "hoodie", "jean", "pant", "trouser", "short", "skirt", "coat", "jacket", "blazer", "dress", "shoe", "sneaker", "boot", "loafer", "bag", "hat", "scarf")):
            local_res["clarification_question"] = "Which category fits this piece best?"
            local_res["clarification_field"] = "category"
            local_res["clarification_options"] = ["tops", "bottoms", "outerwear", "dresses", "shoes", "accessories"]
    local_res["quality_ok"] = True
    local_res["front_photo_quality_pct"] = None
    local_res["photo_quality_tip"] = ""
    local_res["recommend_back_photo"] = False
    return local_res


def _build_studio_garment_prompt(
    side: str = "front",
    item_name: str = "",
    category: str = "",
    subcategory: str = "",
    primary_color: str = "",
    extra_context: str = "",
) -> str:
    """Build an image-editing prompt for clean seamless off-white studio garment photos.

    Args:
        side: ``"front"`` or ``"back"`` view indicator.
        item_name: Optional garment title.
        category: Optional garment category.
        subcategory: Optional garment subcategory.
        primary_color: Optional primary color name.
        extra_context: Optional user correction instructions.

    Returns:
        Detailed studio product photography prompt string.
    """
    clean_side = "back view" if str(side or "").strip().lower() == "back" else "front view"
    details = ", ".join(
        part for part in (primary_color.strip(), subcategory.strip() or category.strip(), item_name.strip()) if part
    )
    prompt = (
        f"Create a clean e-commerce studio product photograph showing ONLY the exact clothing/footwear/accessory item "
        f"from the reference photo ({clean_side}"
        + (f"; item: {details}" if details else "")
        + "). "
        "Preserve its exact color, fabric texture, stitching, logos, graphics, buttons, zippers, shape, and proportions faithfully. "
        "Completely remove any person, skin, hands, hanger, mannequin, bed, floor, shadows from clutter, and original background. "
        "Present the item neatly centered as a flat-lay or invisible ghost-mannequin product shot on a completely plain seamless solid off-white studio background (#F7F7F5) with soft, even studio lighting. "
        "No props, no text, no watermarks."
    )
    ctx = (extra_context or "").strip()
    if ctx:
        prompt += f" User correction / extra context (follow closely): {ctx}."
    return prompt


def generate_studio_garment_photo(
    image_data: str = "",
    side: str = "front",
    item_name: str = "",
    category: str = "",
    subcategory: str = "",
    primary_color: str = "",
    extra_context: str = "",
    ai_provider: str = "",
    image_provider: str = "",
    gemini_api_key: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, Any]:
    """Regenerate a garment photo on a seamless off-white studio background via Paid Gemini or OpenAI.

    Args:
        image_data: Reference garment photo data URL or base64 payload.
        side: ``"front"`` or ``"back"`` view label.
        item_name: Optional garment name.
        category: Optional garment category.
        subcategory: Optional garment subcategory.
        primary_color: Optional garment primary color name.
        extra_context: Optional user guidance for studio regeneration.
        ai_provider: Optional general AI provider preference.
        image_provider: Optional explicit image provider preference.
        gemini_api_key: Optional Paid Gemini API key.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Claude API key (used to detect unsupported-provider warning).

    Returns:
        Dictionary containing ``imageUrl``, ``provider``, ``model``, ``paid_tier_required``,
        ``unsupported_by_provider``, and ``warning``.
    """
    if not (image_data or "").strip():
        return {
            "imageUrl": None,
            "provider": None,
            "model": None,
            "paid_tier_required": False,
            "unsupported_by_provider": False,
            "warning": "No reference photo was provided to rebuild.",
        }

    img_provider, img_key = _resolve_image_provider(
        image_provider=image_provider,
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
    )
    if not img_key:
        has_claude = bool((claude_api_key or "").strip())
        return {
            "imageUrl": None,
            "provider": None,
            "model": None,
            "paid_tier_required": False,
            "unsupported_by_provider": has_claude,
            "warning": (
                CLAUDE_NO_IMAGE_ERROR
                if has_claude
                else "Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate clean blank-background studio photos."
            ),
        }

    prompt = _build_studio_garment_prompt(
        side=side,
        item_name=item_name,
        category=category,
        subcategory=subcategory,
        primary_color=primary_color,
        extra_context=extra_context,
    )
    img_url, model, err = _dispatch.call_ai_image_detailed(
        img_provider,
        img_key,
        prompt,
        ref_image_data_url=image_data,
        timeout=45,
    )
    paid_req = bool(not img_url and img_provider == "gemini" and err and _is_paid_tier_message(err))
    return {
        "imageUrl": img_url,
        "provider": img_provider,
        "model": model if img_url else None,
        "paid_tier_required": paid_req,
        "unsupported_by_provider": False,
        "warning": None if img_url else (err or "Could not generate studio photo."),
    }
