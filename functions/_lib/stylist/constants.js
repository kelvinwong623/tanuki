/**
 * Shared AI stylist constants, model catalogs, trend profiles, and product-scraping configuration
 * for Cloudflare Pages Functions.
 */

export const CATEGORIES = ["tops", "bottoms", "outerwear", "dresses", "shoes", "accessories"];

export const GEMINI_TEXT_VISION_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
  "gemini-3.1-flash-lite",
  "gemini-flash-latest",
  "gemini-2.5-flash-lite",
];

export const GEMINI_IMAGE_MODELS = [
  "gemini-3.1-flash-lite-image",
  "gemini-nano-banana-2.1",
  "gemini-3.1-flash-image",
  "gemini-2.5-flash-image",
];

export const SUPPORTED_AI_PROVIDERS = ["gemini", "openai", "claude"];

export const OPENAI_TEXT_VISION_MODELS = [
  "gpt-5-mini",
  "gpt-4.1-mini",
  "gpt-4o-mini",
];

export const OPENAI_IMAGE_MODELS = [
  "gpt-image-1-mini",
  "gpt-image-1",
];

export const CLAUDE_TEXT_VISION_MODELS = [
  "claude-haiku-5-5",
  "claude-sonnet-5-6",
  "claude-haiku-4-5",
  "claude-sonnet-4-5",
];

export const ANTHROPIC_API_VERSION = "2023-06-01";

export const TEXT_VISION_FEATURES = [
  "Photo Scan",
  "Stylist",
  "Trip Planner",
  "Piece Suggester",
  "Look Concepts",
];

export const IMAGE_GEN_FEATURES = ["Studio Garment Photos", "AI Lookbook Images", "Virtual Try-On"];

export const FEATURE_CHECK_SWATCH_PROMPT = "A plain minimalist off-white studio fabric swatch";

export const PAID_TIER_BILLING_ERROR =
  "Nano Banana / Gemini image models require Google AI Studio Paid Tier billing. " +
  "Photo Scan, Stylist, Trip Planner, Piece Suggester, and Look Concepts work on the Free Tier.";

export const CLAUDE_NO_IMAGE_ERROR =
  "Claude (Anthropic) does not offer native image generation. " +
  "Pair it with a Paid Gemini or ChatGPT (OpenAI) API key for Studio Garment Photos, " +
  "AI Lookbook Photos, and Virtual Try-On.";

export const DEFAULT_SUBCATEGORIES = {
  tops: [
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
  bottoms: [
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
  outerwear: [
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
  dresses: [
    "Midi Dress",
    "Maxi Dress",
    "Mini Dress",
    "Slip Dress",
    "Shirt Dress",
    "Jumpsuit / Romper",
  ],
  shoes: [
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
  accessories: [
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
};

export const TREND_PROFILES = {
  balanced: {
    label: "Current Mix (2026 Editorial)",
    description: "Balanced modern styling blending clean tailoring, relaxed proportions, and tonal layers.",
    preferred_colors: ["ivory", "espresso", "navy", "charcoal", "camel", "burgundy", "olive", "cream", "denim"],
    preferred_fits: ["relaxed", "tailored", "straight", "boxy", "regular"],
    preferred_tags: ["minimal", "tailored", "classic", "casual", "elevated", "layered"],
    tip: "Modern Editorial Balance: Clean anchor pieces paired with one relaxed or tactile element.",
  },
  "quiet-luxury": {
    label: "Quiet Luxury & Tailoring",
    description: "Understated tonal neutrals, crisp tailoring, cashmere/wool textures, and zero loud logos.",
    preferred_colors: ["ivory", "cream", "oatmeal", "camel", "espresso", "charcoal", "navy", "black", "stone", "taupe"],
    preferred_fits: ["tailored", "relaxed", "wide", "straight"],
    preferred_tags: ["minimal", "tailored", "classic", "elevated", "smart", "knit", "linen", "wool"],
    tip: "Quiet Luxury: Stick to rich neutrals and let drape, texture, and tailoring do the talking.",
  },
  "90s-relaxed": {
    label: "90s Relaxed Heritage",
    description: "Straight or wide-leg denim, boxy tees, vintage leather or suede layers, and clean retro sneakers.",
    preferred_colors: ["denim", "white", "black", "grey", "navy", "espresso", "burgundy", "olive"],
    preferred_fits: ["relaxed", "boxy", "wide", "straight", "oversized"],
    preferred_tags: ["vintage", "90s", "denim", "casual", "street", "retro", "relaxed"],
    tip: "90s Heritage Proportion: Ground a boxy or relaxed top with straight-leg denim and clean low-profile shoes.",
  },
  "utility-earth": {
    label: "Utility & Gorpcore Edge",
    description: "Earth-toned layers, weatherproof technical shells, cargo/utility textures, and sturdy footwear.",
    preferred_colors: ["olive", "sage", "khaki", "sand", "charcoal", "black", "rust", "terracotta", "forest"],
    preferred_fits: ["relaxed", "oversized", "regular"],
    preferred_tags: ["utility", "gorpcore", "outdoor", "technical", "cargo", "street", "layered"],
    tip: "Utility Styling: Pair rugged earth tones or technical outerwear with clean neutral base layers.",
  },
  "espresso-burgundy": {
    label: "Espresso, Burgundy & Cream",
    description: "2026 standout palette: deep espresso and wine/burgundy tones softened with butter cream or ivory.",
    preferred_colors: ["espresso", "chocolate", "burgundy", "oxblood", "ivory", "butter", "cream", "camel", "sand"],
    preferred_fits: ["tailored", "relaxed", "regular"],
    preferred_tags: ["editorial", "elevated", "date", "autumn", "smart", "classic"],
    tip: "Espresso & Burgundy Trend: Swap stark black for rich espresso brown or oxblood, brightened with warm ivory.",
  },
  "smart-athleisure": {
    label: "Smart Athleisure",
    description: "Structured coats or crisp overshirts layered cleanly over relaxed knits, joggers, or sleek sneakers.",
    preferred_colors: ["grey", "black", "white", "navy", "sage", "stone", "charcoal"],
    preferred_fits: ["relaxed", "slim", "regular", "boxy"],
    preferred_tags: ["athleisure", "sporty", "minimal", "casual", "travel", "comfort"],
    tip: "High-Low Sport Chic: Elevate comfortable basics by topping them with a structured jacket or trench.",
  },
  "preppy-layered": {
    label: "Preppy Layered",
    description: "Crisp oxfords, fine knits draped or layered, tailored chinos/pleated bottoms, and loafers.",
    preferred_colors: ["navy", "powder", "ivory", "camel", "burgundy", "forest", "khaki", "white"],
    preferred_fits: ["regular", "tailored", "relaxed"],
    preferred_tags: ["preppy", "ivy", "classic", "smart", "layered", "knit"],
    tip: "Modern Prep: Contrast crisp shirting with textured knitwear and heritage loafers or clean sneakers.",
  },
};

export const ABOUT_ME_SKIN_DEPTH_LABELS = {
  fair: "Fair",
  light: "Light",
  medium: "Medium",
  tan: "Tan",
  deep: "Deep",
};

export const ABOUT_ME_UNDERTONE_LABELS = {
  warm: "Warm",
  cool: "Cool",
  neutral: "Neutral",
  olive: "Olive",
};

export const ABOUT_ME_FACE_SHAPE_LABELS = {
  oval: "Oval",
  round: "Round",
  square: "Square",
  heart: "Heart",
  long: "Long",
};

export const ABOUT_ME_BODY_BUILD_LABELS = {
  slim: "Slim",
  athletic: "Athletic",
  average: "Average",
  broad: "Broad",
  fuller: "Fuller / Plus",
};

export const ABOUT_ME_SILHOUETTE_LABELS = {
  streamline: "Streamline / Slimming",
  elongate: "Elongate / Look Taller",
  structure: "Add Structure",
  balanced: "Balanced",
  relaxed: "Relaxed / Oversized",
};

export const PACKING_STRATEGIES = {
  minimalist: {
    label: "Minimalist Capsule (Max Reuse)",
    description: "Packs as light as possible by reusing bottoms, outerwear, and shoes across multiple days.",
  },
  balanced: {
    label: "Balanced Mix",
    description: "Reuses shoes and outerwear with 1–2 versatile bottoms and fresh tops each day.",
  },
  variety: {
    label: "Fresh Variety (Minimal Repeat)",
    description: "Prioritizes distinct outfits each day with minimal piece repetition.",
  },
};

export const SHOP_CANDIDATE_ID = "__shop_candidate__";

export const INVALID_PRODUCT_URL_MSG = "Please enter a valid public https:// product URL.";

export const BLOCKED_BY_STORE_MSG =
  "This store blocks automated link previews. Take a quick screenshot or save the product image " +
  "and upload it in the Photo tab instead.";

export const UNREADABLE_PRODUCT_MSG =
  "Could not read product details from that link. Try pasting a direct product page URL " +
  "or upload a quick screenshot instead.";

export const IMAGE_FETCH_FALLBACK_WARNING =
  "Couldn't download the store's photo directly, so Tanuki matched using the listing title " +
  "and details — upload a screenshot for visual color matching.";

export const PRODUCT_FETCH_TIMEOUT_MS = 8000;
export const PRODUCT_HTML_MAX_BYTES = 1_572_864; // 1.5 MB
export const PRODUCT_IMAGE_MAX_BYTES = 4_194_304; // 4 MB
export const PRODUCT_MAX_REDIRECTS = 3;
export const PRODUCT_FETCH_USER_AGENT = "TanukiWardrobe/1.0 (+link-preview)";

export const BOT_GATE_RE =
  /cf-challenge|challenge-platform|captcha|px-captcha|access denied|verify you are human/i;

export const RETAIL_COLOR_SYNONYMS = [
  ["off-white", "#F5F0E6"],
  ["ecru", "#F5F0E6"],
  ["cream", "#F5F0E6"],
  ["black", "#18181B"],
  ["white", "#FAFAFA"],
  ["navy", "#1E3A5F"],
  ["grey", "#9CA3AF"],
  ["gray", "#9CA3AF"],
  ["brown", "#5C3A21"],
  ["beige", "#D6C5B3"],
  ["tan", "#D6C5B3"],
  ["green", "#1B4332"],
  ["blue", "#4A6FA5"],
  ["indigo", "#4A6FA5"],
  ["maroon", "#6B1D2F"],
  ["wine", "#6B1D2F"],
  ["red", "#B91C1C"],
  ["pink", "#F4C2C2"],
  ["purple", "#581C87"],
  ["yellow", "#D97706"],
  ["gold", "#D97706"],
  ["orange", "#B45309"],
  ["silver", "#D1D5DB"],
];
