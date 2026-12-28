/**
 * Public barrel module for the Cloudflare Pages AI Stylist engine.
 * Re-exports every constant and function from the modular `./stylist/*` submodules
 * to preserve 100% backward compatibility for routes and parity tests.
 */

export {
  CATEGORIES,
  CLAUDE_TEXT_VISION_MODELS,
  DEFAULT_SUBCATEGORIES,
  GEMINI_IMAGE_MODELS,
  GEMINI_TEXT_VISION_MODELS,
  OPENAI_IMAGE_MODELS,
  OPENAI_TEXT_VISION_MODELS,
  PACKING_STRATEGIES,
  SUPPORTED_AI_PROVIDERS,
  TREND_PROFILES,
} from "./stylist/constants.js";

export {
  buildGenerationConfig,
  checkAiFeatures,
  checkGeminiFeatures,
  classifyGeminiError,
  discoverGeminiFlashModel,
  discoverGeminiImageModel,
  pingGeminiApiKeyZeroCost,
  verifyAiApiKey,
  verifyGeminiApiKey,
} from "./stylist/providers.js";

export {
  analyzeGarment,
  generateStudioGarmentPhoto,
} from "./stylist/garment.js";

export {
  effectiveTempF,
  formatAboutMePromptBlock,
  generateExploreLook,
  generateOutfitTryOn,
  generateTrendTryOn,
  generateWeeklyExploreLooks,
  isReferenceOutfitCompatible,
  normalizeAboutMe,
  normalizeReferenceOutfit,
  recommendOutfits,
  scoreReferenceOutfitAffinity,
  shortlistOutfitItems,
  validatePersonPhoto,
} from "./stylist/outfits.js";

export {
  matchOutfitPhoto,
  planTripPacking,
  suggestWardrobeAdditions,
} from "./stylist/planning.js";

export {
  fetchProductFromUrl,
  inferColorHexFromProductText,
  shopFitCheck,
} from "./stylist/shop_fit.js";
