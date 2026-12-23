"""Stateless starter wardrobe generator (returns inline SVG data URLs, stores nothing on server)."""

from __future__ import annotations

import base64
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List

_SILHOUETTES: Dict[str, str] = {
    "tee": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M98 76 L130 62 Q160 76 190 62 L222 76 L264 114 L236 150 L214 134 L214 294 L106 294 L106 134 L84 150 L56 114 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.16" stroke-width="2.5" stroke-linejoin="round"/>
      <path d="M130 62 Q160 88 190 62" fill="none" stroke="#18181B" stroke-opacity="0.22" stroke-width="2.5"/>
    </svg>""",
    "shirt": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M104 72 L134 58 L160 74 L186 58 L216 72 L258 122 L242 214 L216 208 L214 296 L106 296 L104 208 L78 214 L62 122 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.16" stroke-width="2.5" stroke-linejoin="round"/>
      <line x1="160" y1="74" x2="160" y2="296" stroke="#18181B" stroke-opacity="0.18" stroke-width="2"/>
      <path d="M134 58 L146 92 L160 74 L174 92 L186 58" fill="none" stroke="#18181B" stroke-opacity="0.22" stroke-width="2"/>
    </svg>""",
    "sweater": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M98 76 Q160 62 222 76 L262 132 L242 232 L214 226 L212 292 L108 292 L106 226 L78 232 L58 132 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.18" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="108" y="276" width="104" height="16" fill="#18181B" fill-opacity="0.12"/>
      <path d="M126 70 Q160 92 194 70" fill="none" stroke="#18181B" stroke-opacity="0.24" stroke-width="4"/>
    </svg>""",
    "jacket": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M94 68 L134 56 L160 94 L186 56 L226 68 L266 126 L246 246 L216 242 L214 306 L106 306 L104 242 L74 246 L54 126 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.18" stroke-width="2.5" stroke-linejoin="round"/>
      <path d="M134 56 L146 124 L160 94 L174 124 L186 56" fill="#18181B" fill-opacity="0.12"/>
      <line x1="160" y1="94" x2="160" y2="306" stroke="#18181B" stroke-opacity="0.22" stroke-width="2"/>
    </svg>""",
    "pants": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M102 60 L218 60 L226 306 L172 306 L160 154 L148 306 L94 306 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.18" stroke-width="2.5" stroke-linejoin="round"/>
      <line x1="102" y1="78" x2="218" y2="78" stroke="#18181B" stroke-opacity="0.2" stroke-width="2"/>
      <line x1="160" y1="62" x2="160" y2="112" stroke="#18181B" stroke-opacity="0.2" stroke-width="2"/>
    </svg>""",
    "dress": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M122 56 L140 56 Q160 80 180 56 L198 56 L208 138 L244 304 L76 304 L112 138 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.18" stroke-width="2.5" stroke-linejoin="round"/>
      <line x1="112" y1="138" x2="208" y2="138" stroke="#18181B" stroke-opacity="0.2" stroke-width="2"/>
    </svg>""",
    "sneaker": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M58 214 L92 146 L138 150 L194 186 L256 196 Q274 202 272 228 L56 228 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.2" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="54" y="226" width="218" height="22" rx="6" fill="#FFFFFF" stroke="#18181B" stroke-opacity="0.22" stroke-width="2"/>
    </svg>""",
    "boot": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M96 102 L166 102 L176 184 L246 202 Q264 208 262 238 L92 238 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.2" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="90" y="236" width="174" height="18" rx="4" fill="#18181B" fill-opacity="0.82"/>
    </svg>""",
    "accessory": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <rect x="76" y="130" width="168" height="128" rx="16" fill="{color}" stroke="#18181B" stroke-opacity="0.2" stroke-width="2.5"/>
      <path d="M118 130 Q160 76 202 130" fill="none" stroke="{color}" stroke-width="10" stroke-linecap="round"/>
      <path d="M118 130 Q160 76 202 130" fill="none" stroke="#18181B" stroke-opacity="0.22" stroke-width="2"/>
    </svg>""",
}

_BACK_SILHOUETTES: Dict[str, str] = {
    "tee": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M98 76 L130 62 Q160 68 190 62 L222 76 L264 114 L236 150 L214 134 L214 294 L106 294 L106 134 L84 150 L56 114 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.16" stroke-width="2.5" stroke-linejoin="round"/>
      <path d="M130 62 Q160 72 190 62" fill="none" stroke="#18181B" stroke-opacity="0.2" stroke-width="2"/>
      <circle cx="160" cy="146" r="24" fill="none" stroke="#18181B" stroke-opacity="0.28" stroke-width="2"/>
      <path d="M142 154 L156 136 L166 148 L173 140 L180 154 Z" fill="none" stroke="#18181B" stroke-opacity="0.32" stroke-width="2" stroke-linejoin="round"/>
      <line x1="138" y1="184" x2="182" y2="184" stroke="#18181B" stroke-opacity="0.24" stroke-width="2" stroke-linecap="round"/>
    </svg>""",
    "shirt": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M104 72 L134 58 Q160 66 186 58 L216 72 L258 122 L242 214 L216 208 L214 296 L106 296 L104 208 L78 214 L62 122 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.16" stroke-width="2.5" stroke-linejoin="round"/>
      <line x1="94" y1="108" x2="226" y2="108" stroke="#18181B" stroke-opacity="0.2" stroke-width="2"/>
      <line x1="160" y1="108" x2="160" y2="148" stroke="#18181B" stroke-opacity="0.18" stroke-width="2"/>
    </svg>""",
    "sweater": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M98 76 Q160 64 222 76 L262 132 L242 232 L214 226 L212 292 L108 292 L106 226 L78 232 L58 132 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.18" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="108" y="276" width="104" height="16" fill="#18181B" fill-opacity="0.12"/>
      <path d="M126 70 Q160 78 194 70" fill="none" stroke="#18181B" stroke-opacity="0.22" stroke-width="3"/>
      <line x1="126" y1="74" x2="106" y2="140" stroke="#18181B" stroke-opacity="0.2" stroke-width="2" stroke-dasharray="4 3"/>
      <line x1="194" y1="74" x2="214" y2="140" stroke="#18181B" stroke-opacity="0.2" stroke-width="2" stroke-dasharray="4 3"/>
    </svg>""",
    "jacket": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M94 68 L134 56 Q160 64 186 56 L226 68 L266 126 L246 246 L216 242 L214 306 L106 306 L104 242 L74 246 L54 126 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.18" stroke-width="2.5" stroke-linejoin="round"/>
      <line x1="88" y1="114" x2="232" y2="114" stroke="#18181B" stroke-opacity="0.22" stroke-width="2"/>
      <line x1="160" y1="114" x2="160" y2="306" stroke="#18181B" stroke-opacity="0.16" stroke-width="2"/>
      <path d="M160 250 L160 306" stroke="#18181B" stroke-opacity="0.32" stroke-width="3"/>
    </svg>""",
    "pants": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M102 60 L218 60 L226 306 L172 306 L160 154 L148 306 L94 306 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.18" stroke-width="2.5" stroke-linejoin="round"/>
      <line x1="102" y1="78" x2="218" y2="78" stroke="#18181B" stroke-opacity="0.2" stroke-width="2"/>
      <rect x="114" y="92" width="32" height="34" rx="4" fill="none" stroke="#18181B" stroke-opacity="0.24" stroke-width="2"/>
      <rect x="174" y="92" width="32" height="34" rx="4" fill="none" stroke="#18181B" stroke-opacity="0.24" stroke-width="2"/>
    </svg>""",
    "sneaker": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 360">
      <rect width="320" height="360" fill="#F6F3EE"/>
      <path d="M98 136 Q130 124 152 136 L156 228 L94 228 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.2" stroke-width="2.5" stroke-linejoin="round"/>
      <path d="M168 136 Q190 124 222 136 L226 228 L164 228 Z"
            fill="{color}" stroke="#18181B" stroke-opacity="0.2" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="112" y="142" width="26" height="16" rx="4" fill="#D6C5B3" stroke="#18181B" stroke-opacity="0.22" stroke-width="1.5"/>
      <rect x="182" y="142" width="26" height="16" rx="4" fill="#D6C5B3" stroke="#18181B" stroke-opacity="0.22" stroke-width="1.5"/>
      <rect x="92" y="226" width="66" height="20" rx="6" fill="#FFFFFF" stroke="#18181B" stroke-opacity="0.22" stroke-width="2"/>
      <rect x="162" y="226" width="66" height="20" rx="6" fill="#FFFFFF" stroke="#18181B" stroke-opacity="0.22" stroke-width="2"/>
    </svg>""",
}

STARTER_PIECES: List[Dict[str, Any]] = [
    {
        "shape": "shirt",
        "name": "Ivory Crisp Oxford Shirt",
        "brand": "Uniqlo",
        "category": "tops",
        "subcategory": "Button-Up Shirt",
        "primary_color": "Ivory",
        "primary_hex": "#F5F0E6",
        "pattern": "Solid",
        "fabric": "Organic Cotton",
        "fit": "Relaxed",
        "formality": 3,
        "seasons": ["spring", "summer", "fall", "winter"],
        "temp_min_f": 48,
        "temp_max_f": 84,
        "weather_tags": ["breathable"],
        "style_tags": ["quiet-luxury", "classic", "minimal", "preppy", "tailored"],
        "notes": "Easy half-tuck into high-rise denim or tailored trousers.",
    },
    {
        "shape": "sweater",
        "name": "Espresso Merino Knit Sweater",
        "brand": "COS",
        "category": "tops",
        "subcategory": "Crewneck Sweater",
        "primary_color": "Espresso",
        "primary_hex": "#3D2B1F",
        "pattern": "Textured Knit",
        "fabric": "Merino Wool",
        "fit": "Regular",
        "formality": 3,
        "seasons": ["fall", "winter", "spring"],
        "temp_min_f": 32,
        "temp_max_f": 64,
        "weather_tags": ["insulated"],
        "style_tags": ["quiet-luxury", "editorial", "layered", "elevated"],
        "notes": "Rich espresso brown pairs effortlessly with ivory, camel, or denim.",
    },
    {
        "shape": "tee",
        "name": "Heavyweight Crisp White Tee",
        "brand": "Uniqlo",
        "category": "tops",
        "subcategory": "T-Shirt",
        "primary_color": "Crisp White",
        "primary_hex": "#FAFAFA",
        "pattern": "Solid",
        "fabric": "Heavy Cotton",
        "fit": "Boxy",
        "formality": 1,
        "seasons": ["spring", "summer", "fall"],
        "temp_min_f": 58,
        "temp_max_f": 96,
        "weather_tags": ["breathable"],
        "style_tags": ["90s", "minimal", "casual", "everyday", "athleisure"],
        "notes": "Clean base layer under coats or worn solo with straight denim.",
    },
    {
        "shape": "sweater",
        "name": "Burgundy Fine Ribbed Knit",
        "brand": "COS",
        "category": "tops",
        "subcategory": "Knit Top",
        "primary_color": "Burgundy",
        "primary_hex": "#6B1D2F",
        "pattern": "Ribbed",
        "fabric": "Cotton Cashmere",
        "fit": "Slim",
        "formality": 3,
        "seasons": ["fall", "winter", "spring"],
        "temp_min_f": 38,
        "temp_max_f": 68,
        "weather_tags": ["insulated"],
        "style_tags": ["editorial", "date", "elevated", "classic"],
        "notes": "Statement autumn-winter accent; anchor with camel, charcoal, or denim.",
    },
    {
        "shape": "pants",
        "name": "90s Straight Indigo Jeans",
        "brand": "Levi's",
        "category": "bottoms",
        "subcategory": "Straight Jeans",
        "primary_color": "Denim Blue",
        "primary_hex": "#4A6FA5",
        "pattern": "Solid",
        "fabric": "Selvedge Denim",
        "fit": "Straight",
        "formality": 2,
        "seasons": ["spring", "summer", "fall", "winter"],
        "temp_min_f": 28,
        "temp_max_f": 78,
        "weather_tags": [],
        "style_tags": ["90s", "casual", "denim", "everyday", "street"],
        "notes": "Versatile mid-blue wash balances boxy tees and structured blazers.",
    },
    {
        "shape": "pants",
        "name": "Charcoal Pleated Wide Trousers",
        "brand": "COS",
        "category": "bottoms",
        "subcategory": "Tailored Trousers",
        "primary_color": "Charcoal",
        "primary_hex": "#3F3F46",
        "pattern": "Solid",
        "fabric": "Wool Gabardine",
        "fit": "Wide",
        "formality": 4,
        "seasons": ["spring", "fall", "winter"],
        "temp_min_f": 35,
        "temp_max_f": 76,
        "weather_tags": [],
        "style_tags": ["quiet-luxury", "tailored", "smart", "minimal"],
        "notes": "Fluid drape elevates simple tees or crisp button-ups.",
    },
    {
        "shape": "pants",
        "name": "Sand Tailored Linen Chinos",
        "brand": "J.Crew",
        "category": "bottoms",
        "subcategory": "Chinos",
        "primary_color": "Sand",
        "primary_hex": "#D6C5B3",
        "pattern": "Solid",
        "fabric": "Linen Cotton",
        "fit": "Relaxed",
        "formality": 2,
        "seasons": ["spring", "summer", "fall"],
        "temp_min_f": 62,
        "temp_max_f": 95,
        "weather_tags": ["breathable"],
        "style_tags": ["quiet-luxury", "summer", "preppy", "minimal"],
        "notes": "Warm neutral bottom ideal for hot days and navy or espresso tops.",
    },
    {
        "shape": "jacket",
        "name": "Olive Weatherproof Utility Jacket",
        "brand": "Patagonia",
        "category": "outerwear",
        "subcategory": "Field / Utility Jacket",
        "primary_color": "Olive",
        "primary_hex": "#556B2F",
        "pattern": "Solid",
        "fabric": "Waxed Technical Cotton",
        "fit": "Relaxed",
        "formality": 2,
        "seasons": ["spring", "fall", "winter"],
        "temp_min_f": 34,
        "temp_max_f": 66,
        "weather_tags": ["waterproof", "windproof"],
        "style_tags": ["utility", "gorpcore", "layered", "casual", "travel"],
        "notes": "Go-to layer for rainy or windy commutes over knits or tees.",
    },
    {
        "shape": "jacket",
        "name": "Camel Tailored Wool Overcoat",
        "brand": "Theory",
        "category": "outerwear",
        "subcategory": "Overcoat",
        "primary_color": "Camel",
        "primary_hex": "#C19A6B",
        "pattern": "Solid",
        "fabric": "Double-Faced Wool",
        "fit": "Tailored",
        "formality": 4,
        "seasons": ["fall", "winter"],
        "temp_min_f": 18,
        "temp_max_f": 58,
        "weather_tags": ["insulated", "windproof"],
        "style_tags": ["quiet-luxury", "tailored", "elevated", "classic", "date"],
        "notes": "Instantly sharpens denim and hoodies or completes office tailoring.",
    },
    {
        "shape": "dress",
        "name": "Midnight Navy Midi Slip Dress",
        "brand": "Reformation",
        "category": "dresses",
        "subcategory": "Slip Dress",
        "primary_color": "Midnight Navy",
        "primary_hex": "#1E293B",
        "pattern": "Solid",
        "fabric": "Matte Silk Blend",
        "fit": "Regular",
        "formality": 4,
        "seasons": ["spring", "summer", "fall"],
        "temp_min_f": 56,
        "temp_max_f": 88,
        "weather_tags": ["breathable"],
        "style_tags": ["elevated", "date", "quiet-luxury", "minimal"],
        "notes": "Layer with a camel coat for evening or crisp sneakers for daytime.",
    },
    {
        "shape": "sneaker",
        "name": "Ivory Minimal Leather Sneakers",
        "brand": "Nike",
        "category": "shoes",
        "subcategory": "Low-Top Sneakers",
        "primary_color": "Ivory",
        "primary_hex": "#F5F0E6",
        "extra_colors": [{"hex": "#D6C5B3", "name": "Sand"}],
        "pattern": "Colorblock",
        "fabric": "Calfskin Leather",
        "fit": "Regular",
        "formality": 2,
        "seasons": ["spring", "summer", "fall", "winter"],
        "temp_min_f": 32,
        "temp_max_f": 95,
        "weather_tags": ["water-resistant"],
        "style_tags": ["minimal", "90s", "athleisure", "everyday", "travel"],
        "notes": "Clean profile with subtle sand trim links nicely with white/ivory tops (Sandwich Method).",
    },
    {
        "shape": "boot",
        "name": "Espresso Leather Chelsea Boots",
        "brand": "Thursday Boot Co.",
        "category": "shoes",
        "subcategory": "Chelsea Boots",
        "primary_color": "Espresso",
        "primary_hex": "#3D2B1F",
        "pattern": "Solid",
        "fabric": "Full-Grain Leather",
        "fit": "Regular",
        "formality": 3,
        "seasons": ["fall", "winter", "spring"],
        "temp_min_f": 15,
        "temp_max_f": 68,
        "weather_tags": ["water-resistant", "windproof"],
        "style_tags": ["classic", "smart", "quiet-luxury", "utility"],
        "notes": "Weather-ready staple that grounds trousers, jeans, and coats.",
    },
    {
        "shape": "accessory",
        "name": "Cognac Structured Leather Tote",
        "brand": "Coach",
        "category": "accessories",
        "subcategory": "Tote Bag",
        "primary_color": "Cognac",
        "primary_hex": "#9A5B32",
        "pattern": "Solid",
        "fabric": "Pebbled Leather",
        "fit": "Regular",
        "formality": 3,
        "seasons": ["spring", "summer", "fall", "winter"],
        "temp_min_f": 10,
        "temp_max_f": 100,
        "weather_tags": ["water-resistant"],
        "style_tags": ["quiet-luxury", "smart", "classic", "travel"],
        "notes": "Warm cognac leather adds depth to monochrome black, charcoal, or navy looks.",
    },
]


def build_starter_bundle() -> Dict[str, Any]:
    """Generate starter items and one sample outfit with inline SVG data URLs."""
    now = datetime.now(timezone.utc).isoformat()
    items: List[Dict[str, Any]] = []

    for piece in STARTER_PIECES:
        item_id = str(uuid.uuid4())
        svg = _SILHOUETTES[str(piece["shape"])].format(color=piece["primary_hex"])
        b64_svg = base64.b64encode(svg.encode("utf-8")).decode("ascii")
        data_url = f"data:image/svg+xml;base64,{b64_svg}"
        back_url = ""
        if piece["shape"] in _BACK_SILHOUETTES and piece["name"] in (
            "Ivory Crisp Oxford Shirt",
            "Espresso Merino Knit Sweater",
            "Heavyweight Crisp White Tee",
            "90s Straight Indigo Jeans",
            "Olive Weatherproof Utility Jacket",
            "Camel Tailored Wool Overcoat",
            "Ivory Minimal Leather Sneakers",
        ):
            back_svg = _BACK_SILHOUETTES[str(piece["shape"])].format(color=piece["primary_hex"])
            back_b64 = base64.b64encode(back_svg.encode("utf-8")).decode("ascii")
            back_url = f"data:image/svg+xml;base64,{back_b64}"

        colors = [{"hex": piece["primary_hex"], "name": piece["primary_color"]}] + list(
            piece.get("extra_colors", [])
        )
        items.append(
            {
                "id": item_id,
                "name": piece["name"],
                "brand": piece.get("brand", ""),
                "category": piece["category"],
                "subcategory": piece["subcategory"],
                "colors": colors,
                "primary_color": piece["primary_color"],
                "primary_hex": piece["primary_hex"],
                "pattern": piece["pattern"],
                "fabric": piece["fabric"],
                "fit": "" if piece["category"] in ("shoes", "accessories") else piece["fit"],
                "formality": piece["formality"],
                "seasons": piece["seasons"],
                "temp_min_f": piece["temp_min_f"],
                "temp_max_f": piece["temp_max_f"],
                "weather_tags": piece["weather_tags"],
                "style_tags": piece["style_tags"],
                "notes": piece["notes"],
                "image_data": data_url,
                "back_image_data": back_url,
                "ai_source": "starter-pack",
                "ai_confidence": 0.95,
                "manually_edited": False,
                "wear_count": 0,
                "created_at": now,
                "updated_at": now,
            }
        )

    sample_ids = [items[0]["id"], items[5]["id"], items[8]["id"], items[11]["id"]]
    outfits = [
        {
            "id": str(uuid.uuid4()),
            "name": "Gallery & Dinner Tailoring",
            "occasion": "Date / Dinner Out",
            "weather_summary": "52°F · Crisp & Cloudy",
            "temperature_f": 52,
            "trend_tag": "quiet-luxury",
            "item_ids": sample_ids,
            "styling_notes": "High-contrast ivory and charcoal anchored by a camel overcoat and espresso boots.",
            "color_harmony": "High-Contrast Tonal Neutrals",
            "tips_applied": [
                "60-30-10 Rule: Charcoal and ivory anchor warm camel.",
                "Texture Contrast: Crisp cotton shirting against double-faced wool.",
                "Thermal Layering: Overcoat tailored for crisp 52°F evenings.",
            ],
            "is_favorite": True,
            "wear_count": 0,
            "created_at": now,
        }
    ]
    return {"items": items, "outfits": outfits}
