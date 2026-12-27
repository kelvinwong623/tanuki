"""Shared constants, model allowlists, fashion catalogs, and URL guards for the stylist engine."""

from __future__ import annotations

import ipaddress
import re
from typing import Any, Dict, List, Tuple

CATEGORIES = ("tops", "bottoms", "outerwear", "dresses", "shoes", "accessories")

GEMINI_TEXT_VISION_MODELS = (
    "gemini-3.5-flash-lite",
    "gemini-4-hydrogen",
    "gemini-3.1-flash-lite",
    "gemini-flash-latest",
    "gemini-2.5-flash-lite",
)

GEMINI_IMAGE_MODELS = (
    "gemini-3.1-flash-lite-image",
    "gemini-nano-banana-2.1",
    "gemini-3.1-flash-image",
    "gemini-2.5-flash-image",
)

SUPPORTED_AI_PROVIDERS = ("gemini", "openai", "claude")

OPENAI_TEXT_VISION_MODELS = (
    "gpt-5-mini",
    "gpt-4.1-mini",
    "gpt-4o-mini",
)

OPENAI_IMAGE_MODELS = (
    "gpt-image-1-mini",
    "gpt-image-1",
)

CLAUDE_TEXT_VISION_MODELS = (
    "claude-haiku-5-5",
    "claude-sonnet-5-6",
    "claude-haiku-4-5",
    "claude-sonnet-4-5",
)

ANTHROPIC_API_VERSION = "2023-06-01"

TEXT_VISION_FEATURES = (
    "Photo Scan",
    "Stylist",
    "Trip Planner",
    "Piece Suggester",
    "Look Concepts",
)
IMAGE_GEN_FEATURES = ("Studio Garment Photos", "AI Lookbook Images", "Virtual Try-On")
FEATURE_CHECK_SWATCH_PROMPT = "A plain minimalist off-white studio fabric swatch"
PAID_TIER_BILLING_ERROR = (
    "Nano Banana / Gemini image models require Google AI Studio Paid Tier billing. "
    "Photo Scan, Stylist, Trip Planner, Piece Suggester, and Look Concepts work on the Free Tier."
)
CLAUDE_NO_IMAGE_ERROR = (
    "Claude (Anthropic) does not offer native image generation. "
    "Pair it with a Paid Gemini or ChatGPT (OpenAI) API key for Studio Garment Photos, "
    "AI Lookbook Photos, and Virtual Try-On."
)

DEFAULT_SUBCATEGORIES: Dict[str, List[str]] = {
    "tops": [
        "T-Shirt",
        "Button-Up Shirt",
        "Crewneck Sweater",
        "Turtleneck",
        "Cardigan",
        "Hoodie / Sweatshirt",
        "Knit Top",
        "Polo",
        "Tank / Camisole",
        "Blouse",
    ],
    "bottoms": [
        "Straight Jeans",
        "Wide-Leg Jeans",
        "Slim Jeans",
        "Tailored Trousers",
        "Chinos",
        "Shorts",
        "Midi Skirt",
        "Mini Skirt",
        "Joggers / Sweatpants",
        "Cargo Pants",
    ],
    "outerwear": [
        "Overcoat",
        "Trench Coat",
        "Blazer",
        "Field / Utility Jacket",
        "Bomber Jacket",
        "Denim Jacket",
        "Leather Jacket",
        "Puffer / Parka",
        "Rain Shell",
    ],
    "dresses": [
        "Midi Dress",
        "Maxi Dress",
        "Mini Dress",
        "Slip Dress",
        "Shirt Dress",
        "Jumpsuit / Romper",
    ],
    "shoes": [
        "Low-Top Sneakers",
        "Running Sneakers",
        "Chelsea Boots",
        "Lace-Up Boots",
        "Loafers",
        "Dress Shoes / Oxfords",
        "Heels / Pumps",
        "Sandals / Slides",
        "Flats / Mules",
    ],
    "accessories": [
        "Tote Bag",
        "Crossbody Bag",
        "Backpack",
        "Belt",
        "Scarf",
        "Hat / Cap",
        "Beanie",
        "Watch / Jewelry",
        "Sunglasses",
    ],
}

TREND_PROFILES: Dict[str, Dict[str, Any]] = {
    "balanced": {
        "label": "Everyday Clean & Balanced (Default)",
        "description": "Your go-to mix: clean basics with an easy fit — e.g., a crisp tee or knit, straight pants, and clean sneakers or boots. Works almost anywhere.",
        "preferred_colors": ["ivory", "espresso", "navy", "charcoal", "camel", "burgundy", "olive", "cream", "denim"],
        "preferred_fits": ["relaxed", "tailored", "straight", "boxy", "regular"],
        "preferred_tags": ["minimal", "tailored", "classic", "casual", "elevated", "layered"],
        "tip": "Everyday Balance: Pair one clean fitted piece with one relaxed layer for an effortless modern look.",
    },
    "quiet-luxury": {
        "label": "Minimalist & Polished",
        "description": "Simple, neat, and logo-free: neutral colors (black, navy, beige, grey), nice fabrics (wool, cashmere, linen), and clean lines.",
        "preferred_colors": ["ivory", "cream", "oatmeal", "camel", "espresso", "charcoal", "navy", "black", "stone", "taupe"],
        "preferred_fits": ["tailored", "relaxed", "wide", "straight"],
        "preferred_tags": ["minimal", "tailored", "classic", "elevated", "smart", "knit", "linen", "wool"],
        "tip": "Minimalist Polish: Stick to calm neutral colors and let clean fit and fabric quality stand out.",
    },
    "90s-relaxed": {
        "label": "Relaxed Street & Denim",
        "description": "Laid-back and slightly loose: boxy tees, straight or wide jeans, hoodies or jackets, and classic sneakers.",
        "preferred_colors": ["denim", "white", "black", "grey", "navy", "espresso", "burgundy", "olive"],
        "preferred_fits": ["relaxed", "boxy", "wide", "straight", "oversized"],
        "preferred_tags": ["vintage", "90s", "denim", "casual", "street", "retro", "relaxed"],
        "tip": "Relaxed Street: Pair a looser or boxy top with straight/wide jeans and low-profile sneakers.",
    },
    "utility-earth": {
        "label": "Outdoor & Earth-Tone Layers",
        "description": "Practical and weather-ready: olive, khaki, brown, and charcoal tones with shells, overshirts, cargos, and sturdy boots or sneakers.",
        "preferred_colors": ["olive", "sage", "forest", "khaki", "sand", "camel", "brown", "espresso", "chocolate", "taupe", "rust", "terracotta", "charcoal"],
        "preferred_fits": ["relaxed", "oversized", "regular"],
        "preferred_tags": ["utility", "gorpcore", "outdoor", "technical", "cargo", "street", "layered"],
        "tip": "Outdoor Layers: Combine earth tones or technical jackets with simple neutral basics underneath.",
    },
    "espresso-burgundy": {
        "label": "Warm Rich Colors (Brown, Wine & Cream)",
        "description": "Warmer alternative to all-black: deep brown, burgundy/maroon, camel, and cream — great for evenings, fall/winter, or date nights.",
        "preferred_colors": ["espresso", "chocolate", "burgundy", "oxblood", "ivory", "butter", "cream", "camel", "sand"],
        "preferred_fits": ["tailored", "relaxed", "regular"],
        "preferred_tags": ["editorial", "elevated", "date", "autumn", "smart", "classic"],
        "tip": "Warm Rich Palette: Swap plain black for dark brown or burgundy, brightened with cream or off-white.",
    },
    "smart-athleisure": {
        "label": "Sporty & Comfortable",
        "description": "Easy comfort that still looks put together: joggers or relaxed pants, soft tees/hoodies, and sneakers topped with a neat jacket or overshirt.",
        "preferred_colors": ["grey", "black", "white", "navy", "sage", "stone", "charcoal"],
        "preferred_fits": ["relaxed", "slim", "regular", "boxy"],
        "preferred_tags": ["athleisure", "sporty", "minimal", "casual", "travel", "comfort"],
        "tip": "Sporty Comfort: Keep soft, comfortable basics looking sharp by adding a structured jacket or clean sneakers.",
    },
    "preppy-layered": {
        "label": "Classic Smart & Layered",
        "description": "Traditional neat layering: sweaters over tees or button-ups, chinos or tailored trousers, and loafers or clean leather shoes.",
        "preferred_colors": ["navy", "powder", "ivory", "camel", "burgundy", "forest", "khaki", "white"],
        "preferred_fits": ["regular", "tailored", "relaxed"],
        "preferred_tags": ["preppy", "ivy", "classic", "smart", "layered", "knit"],
        "tip": "Classic Layered: Layer a fine sweater or cardigan over a clean base with chinos or trousers.",
    },
}

ABOUT_ME_SKIN_DEPTH_LABELS: Dict[str, str] = {
    "fair": "Fair",
    "light": "Light",
    "medium": "Medium",
    "tan": "Tan",
    "deep": "Deep",
}
ABOUT_ME_UNDERTONE_LABELS: Dict[str, str] = {
    "warm": "Warm",
    "cool": "Cool",
    "neutral": "Neutral",
    "olive": "Olive",
}
ABOUT_ME_FACE_SHAPE_LABELS: Dict[str, str] = {
    "oval": "Oval",
    "round": "Round",
    "square": "Square",
    "heart": "Heart",
    "long": "Long",
}
ABOUT_ME_BODY_BUILD_LABELS: Dict[str, str] = {
    "slim": "Slim",
    "athletic": "Athletic",
    "average": "Average",
    "broad": "Broad",
    "fuller": "Fuller / Plus",
}
ABOUT_ME_SILHOUETTE_LABELS: Dict[str, str] = {
    "streamline": "Streamline / Slimming",
    "elongate": "Elongate / Look Taller",
    "structure": "Add Structure",
    "balanced": "Balanced",
    "relaxed": "Relaxed / Oversized",
}

PACKING_STRATEGIES: Dict[str, Dict[str, str]] = {
    "minimalist": {
        "label": "Minimalist Capsule (Max Reuse)",
        "description": "Packs as light as possible by reusing bottoms, outerwear, and shoes across multiple days.",
    },
    "balanced": {
        "label": "Balanced Mix",
        "description": "Reuses shoes and outerwear with 1-2 versatile bottoms and fresh tops each day.",
    },
    "variety": {
        "label": "Fresh Variety (Minimal Repeat)",
        "description": "Prioritizes distinct outfits each day with minimal piece repetition.",
    },
}

SHOP_CANDIDATE_ID = "__shop_candidate__"

INVALID_PRODUCT_URL_MSG = "Please enter a valid public https:// product URL."
BLOCKED_BY_STORE_MSG = (
    "This store blocks automated link previews. Take a quick screenshot or save the product image "
    "and upload it in the Photo tab instead."
)
UNREADABLE_PRODUCT_MSG = (
    "Could not read product details from that link. Try pasting a direct product page URL "
    "or upload a quick screenshot instead."
)
IMAGE_FETCH_FALLBACK_WARNING = (
    "Couldn't download the store's photo directly, so Tanuki matched using the listing title "
    "and details — upload a screenshot for visual color matching."
)

PRODUCT_FETCH_TIMEOUT_SEC = 8
PRODUCT_HTML_MAX_BYTES = 1_572_864  # 1.5 MB
PRODUCT_IMAGE_MAX_BYTES = 4_194_304  # 4 MB
PRODUCT_MAX_REDIRECTS = 3
PRODUCT_FETCH_USER_AGENT = "TanukiWardrobe/1.0 (+link-preview)"

BOT_GATE_RE = re.compile(
    r"cf-challenge|challenge-platform|captcha|px-captcha|access denied|verify you are human",
    re.I,
)
_CGNAT_NET = ipaddress.ip_network("100.64.0.0/10")

_RETAIL_COLOR_SYNONYMS: Tuple[Tuple[str, str], ...] = (
    ("off-white", "#F5F0E6"),
    ("ecru", "#F5F0E6"),
    ("cream", "#F5F0E6"),
    ("black", "#18181B"),
    ("white", "#FAFAFA"),
    ("navy", "#1E3A5F"),
    ("grey", "#9CA3AF"),
    ("gray", "#9CA3AF"),
    ("brown", "#5C3A21"),
    ("beige", "#D6C5B3"),
    ("tan", "#D6C5B3"),
    ("green", "#1B4332"),
    ("blue", "#4A6FA5"),
    ("indigo", "#4A6FA5"),
    ("maroon", "#6B1D2F"),
    ("wine", "#6B1D2F"),
    ("red", "#B91C1C"),
    ("pink", "#F4C2C2"),
    ("purple", "#581C87"),
    ("yellow", "#D97706"),
    ("gold", "#D97706"),
    ("orange", "#B45309"),
    ("silver", "#D1D5DB"),
)
