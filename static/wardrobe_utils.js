/**
 * Pure Wardrobe batch-delete and upload batch-cap helpers.
 * Zero DOM/browser dependencies so both the SPA and Node unit tests share one source of truth.
 */

export const MAX_UPLOAD_BATCH_SIZE = 30;
export const CURRENT_METADATA_VERSION = 2;
export const METADATA_VERSION_SUMMARY =
  "Photo quality clarity score, weather & style tags, temperature range, fabric & fit";
const UPLOAD_IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|avif|heic|heif)$/i;
const APPAREL_FIT_CATEGORIES = new Set(["tops", "bottoms", "outerwear", "dresses"]);

function hasFiniteMetadataNumber(value) {
  return (
    value !== null &&
    value !== undefined &&
    typeof value !== "boolean" &&
    String(value).trim() !== "" &&
    Number.isFinite(Number(value))
  );
}

/**
 * Assess whether a wardrobe item has stale or missing AI-extracted metadata.
 */
export function assessItemMetadataFreshness(
  item,
  { currentMetadataVersion = CURRENT_METADATA_VERSION, currentSchemaVersion = 4 } = {}
) {
  if (!item || typeof item !== "object") {
    return {
      isStale: false,
      reasons: [],
      missingFields: [],
      itemMetadataVersion: 0,
      currentMetadataVersion,
    };
  }

  const itemMetadataVersion = Number(item.metadata_version || 0);
  const itemSchemaVersion = Number(item.schema_version || 1);
  const reasons = [];
  const missingFields = [];

  if (itemMetadataVersion < currentMetadataVersion) {
    reasons.push("older_metadata_version");
  }
  if (itemSchemaVersion < currentSchemaVersion) {
    reasons.push("older_schema_version");
  }

  if (!Array.isArray(item.colors) || item.colors.length === 0) {
    missingFields.push("colors");
  }
  if (!String(item.fabric || "").trim()) {
    missingFields.push("fabric");
  }
  if (
    APPAREL_FIT_CATEGORIES.has(String(item.category || "").toLowerCase()) &&
    !String(item.fit || "").trim()
  ) {
    missingFields.push("fit");
  }
  if (!hasFiniteMetadataNumber(item.formality)) {
    missingFields.push("formality");
  }
  if (!hasFiniteMetadataNumber(item.temp_min_f) || !hasFiniteMetadataNumber(item.temp_max_f)) {
    missingFields.push("temperature_range");
  }
  if (!Array.isArray(item.weather_tags)) {
    missingFields.push("weather_tags");
  }
  if (!Array.isArray(item.style_tags)) {
    missingFields.push("style_tags");
  }

  if (missingFields.length > 0) {
    reasons.push("missing_metadata_fields");
  }

  return {
    isStale: reasons.length > 0,
    reasons,
    missingFields,
    itemMetadataVersion,
    currentMetadataVersion,
  };
}

/**
 * Summarize metadata freshness across a wardrobe array.
 */
export function summarizeStaleWardrobe(wardrobe = [], opts = {}) {
  const safeWardrobe = Array.isArray(wardrobe) ? wardrobe : [];
  const staleItems = [];
  const staleIds = [];
  const missingFieldCounts = {};

  for (const item of safeWardrobe) {
    const assessment = assessItemMetadataFreshness(item, opts);
    if (!assessment.isStale) continue;
    staleItems.push(item);
    if (item?.id !== undefined && item?.id !== null) {
      staleIds.push(String(item.id));
    }
    for (const field of assessment.missingFields) {
      missingFieldCounts[field] = (missingFieldCounts[field] || 0) + 1;
    }
  }

  return {
    staleItems,
    staleIds,
    staleCount: staleItems.length,
    freshCount: safeWardrobe.length - staleItems.length,
    totalCount: safeWardrobe.length,
    missingFieldCounts,
    currentMetadataVersion: opts.currentMetadataVersion ?? CURRENT_METADATA_VERSION,
  };
}

/**
 * Enforce the per-batch photo upload cap and filter out non-image or folder entries.
 */
export function enforceUploadBatchCap(
  incomingFiles = [],
  currentStagedCount = 0,
  { maxBatchSize = MAX_UPLOAD_BATCH_SIZE } = {}
) {
  const files = Array.isArray(incomingFiles) ? incomingFiles : Array.from(incomingFiles || []);
  const validImages = [];
  let skippedNonImage = 0;

  for (const file of files) {
    const mime = String(file?.type || "").trim().toLowerCase();
    const name = String(file?.name || "");
    const isImage = mime.startsWith("image/") || (!mime && UPLOAD_IMAGE_EXT_RE.test(name));
    if (isImage) {
      validImages.push(file);
    } else {
      skippedNonImage += 1;
    }
  }

  const safeCurrent = Math.max(0, Number(currentStagedCount) || 0);
  const numericMax = Number(maxBatchSize);
  const safeMax = Number.isFinite(numericMax) ? Math.max(0, numericMax) : MAX_UPLOAD_BATCH_SIZE;
  const remainingBefore = Math.max(0, safeMax - safeCurrent);
  const accepted = validImages.slice(0, remainingBefore);
  const skippedForBatchCap = Math.max(0, validImages.length - accepted.length);
  const nextStagedCount = safeCurrent + accepted.length;
  const batchFull = nextStagedCount >= safeMax;
  const remainingBatchSlots = Math.max(0, safeMax - nextStagedCount);

  return {
    accepted,
    skippedForBatchCap,
    skippedNonImage,
    remainingBatchSlots,
    batchFull,
    nextStagedCount,
    maxBatchSize: safeMax,
  };
}

/**
 * Compute how deleting `selectedIds` impacts the wardrobe, saved outfits, and calendar logs.
 */
export function computeBatchDeleteImpact(
  selectedIds = [],
  wardrobe = [],
  outfits = [],
  calendarLogs = []
) {
  const rawSet = new Set(
    (Array.isArray(selectedIds) ? selectedIds : Array.from(selectedIds || []))
      .map((id) => String(id || "").trim())
      .filter(Boolean)
  );
  const safeWardrobe = Array.isArray(wardrobe) ? wardrobe : [];
  const selectedItems = safeWardrobe.filter((it) => it && rawSet.has(String(it.id || "")));
  const deleteIdSet = new Set(selectedItems.map((it) => String(it.id)));

  const affectedOutfits = [];
  let emptiedOutfitCount = 0;

  for (const outfit of Array.isArray(outfits) ? outfits : []) {
    if (!outfit || typeof outfit !== "object") continue;
    const itemIds = Array.isArray(outfit.item_ids) ? outfit.item_ids.map(String) : [];
    const removedCount = itemIds.filter((oid) => deleteIdSet.has(oid)).length;
    if (removedCount === 0) continue;
    const remainingCount = Math.max(0, itemIds.length - removedCount);
    const willBeEmpty = remainingCount === 0;
    if (willBeEmpty) emptiedOutfitCount += 1;
    affectedOutfits.push({
      id: String(outfit.id || ""),
      name: String(outfit.name || "Untitled Look").trim() || "Untitled Look",
      totalPieces: itemIds.length,
      removedCount,
      remainingCount,
      willBeEmpty,
    });
  }

  let affectedCalendarCount = 0;
  for (const log of Array.isArray(calendarLogs) ? calendarLogs : []) {
    if (!log || typeof log !== "object") continue;
    const logIds = Array.isArray(log.item_ids) ? log.item_ids.map(String) : [];
    if (logIds.some((lid) => deleteIdSet.has(lid))) {
      affectedCalendarCount += 1;
    }
  }

  return {
    deleteIds: Array.from(deleteIdSet),
    selectedItems,
    deleteCount: selectedItems.length,
    affectedOutfits,
    affectedOutfitCount: affectedOutfits.length,
    emptiedOutfitCount,
    updatedOutfitCount: affectedOutfits.length - emptiedOutfitCount,
    affectedCalendarCount,
  };
}

/**
 * Apply a confirmed batch deletion to `wardrobe` and `outfits`.
 * - `outfitMode: "delete_affected"` removes every saved outfit referencing any deleted piece.
 * - `outfitMode: "keep_updated"` strips deleted pieces from saved outfits and drops any left with 0 pieces.
 */
export function applyBatchDelete(
  selectedIds = [],
  wardrobe = [],
  outfits = [],
  { outfitMode = "delete_affected" } = {}
) {
  const impact = computeBatchDeleteImpact(selectedIds, wardrobe, outfits, []);
  const deleteIdSet = new Set(impact.deleteIds);
  const safeWardrobe = Array.isArray(wardrobe) ? wardrobe : [];
  const safeOutfits = Array.isArray(outfits) ? outfits : [];

  if (deleteIdSet.size === 0) {
    return {
      wardrobe: safeWardrobe,
      outfits: safeOutfits,
      deletedItemCount: 0,
      deletedOutfitCount: 0,
      updatedOutfitCount: 0,
    };
  }

  const nextWardrobe = safeWardrobe.filter((it) => !it || !deleteIdSet.has(String(it.id || "")));
  const mode = outfitMode === "keep_updated" ? "keep_updated" : "delete_affected";

  const nextOutfits = [];
  let deletedOutfitCount = 0;
  let updatedOutfitCount = 0;

  for (const outfit of safeOutfits) {
    if (!outfit || typeof outfit !== "object") continue;
    const origIds = Array.isArray(outfit.item_ids) ? outfit.item_ids : [];
    const remainingIds = origIds.filter((oid) => !deleteIdSet.has(String(oid)));
    const wasAffected = remainingIds.length !== origIds.length;

    if (!wasAffected) {
      nextOutfits.push(outfit);
      continue;
    }

    if (mode === "delete_affected" || remainingIds.length === 0) {
      deletedOutfitCount += 1;
    } else {
      updatedOutfitCount += 1;
      nextOutfits.push({
        ...outfit,
        item_ids: remainingIds,
      });
    }
  }

  return {
    wardrobe: nextWardrobe,
    outfits: nextOutfits,
    deletedItemCount: impact.deleteCount,
    deletedOutfitCount,
    updatedOutfitCount,
  };
}

/**
 * Pure local photo-quality scorer (0-100%) with clean high-key white studio calibration.
 * Avoids falsely penalizing pure-white garments on uniform light studio backdrops while still
 * catching blurry or cluttered photos.
 */
export function scorePhotoQualityMetrics(metrics = {}) {
  const meanEdge = Number(metrics.meanEdge) || 0;
  const edgeP95 = Number(metrics.edgeP95) || 0;
  const meanLum = Number(metrics.meanLum) || 0;
  const dynRange = Math.max(0, Number(metrics.dynRange) || 0);
  const darkRatio = Math.max(0, Number(metrics.darkRatio) || 0);
  const brightRatio = Math.max(0, Number(metrics.brightRatio) || 0);
  const blownRatio = Math.max(0, Number(metrics.blownRatio) || 0);
  const meanBR = Number(metrics.meanBR) || 0;
  const meanBG = Number(metrics.meanBG) || 0;
  const meanBB = Number(metrics.meanBB) || 0;
  const meanBL = Number(metrics.meanBL) || 0;
  const borderLumStd = Number(metrics.borderLumStd) || 0;
  const meanFR = Number(metrics.meanFR) || 0;
  const meanFG = Number(metrics.meanFG) || 0;
  const meanFB = Number(metrics.meanFB) || 0;
  const meanFL = Number(metrics.meanFL) || 0;
  const maxDim = Math.max(0, Number(metrics.maxDim) || 0);
  const edgeBusyRatio = Math.max(0, Number(metrics.edgeBusyRatio) || 0);

  const borderChroma = Math.max(meanBR, meanBG, meanBB) - Math.min(meanBR, meanBG, meanBB);
  const centerChroma = Math.max(meanFR, meanFG, meanFB) - Math.min(meanFR, meanFG, meanFB);
  const isCleanLightStudioBg =
    meanBL >= 210 && borderLumStd <= 7 && borderChroma <= 14 && edgeBusyRatio <= 0.12;
  const isHighKeyStudioWhite = isCleanLightStudioBg && meanFL >= 195 && centerChroma <= 20;

  // 1. Sharpness (0-25)
  const sharpness = isHighKeyStudioWhite
    ? Math.max(0, Math.min(25, Math.round(Math.min(1, Math.max(meanEdge / 12, edgeP95 / 15)) * 25)))
    : Math.max(0, Math.min(25, Math.round(Math.min(1, meanEdge / 12) * 25)));

  // 2. Lighting (0-25)
  const blurDeduct = isHighKeyStudioWhite && edgeP95 < 9.5 ? Math.min(10, (9.5 - edgeP95) * 4) : 0;
  let lighting;
  if (isHighKeyStudioWhite) {
    const blownPenalty = blownRatio > 0.55 ? Math.min(14, (blownRatio - 0.55) * 35) : 0;
    lighting = Math.max(0, Math.min(25, Math.round(23 - blownPenalty - blurDeduct)));
  } else {
    let sweetScore = 15;
    if (meanLum < 55) {
      sweetScore = 15 * Math.max(0, (meanLum - 10) / 45);
    } else if (meanLum > 215) {
      sweetScore = 15 * Math.max(0, (250 - meanLum) / 35);
    }
    const dynScore = Math.min(10, (dynRange / 110) * 10);
    const darkPenalty = darkRatio > 0.2 ? Math.min(10, (darkRatio - 0.2) * 25) : 0;
    const brightPenalty = brightRatio > 0.18 ? Math.min(12, (brightRatio - 0.18) * 30) : 0;
    lighting = Math.max(
      0,
      Math.min(25, Math.round(sweetScore + dynScore - darkPenalty - brightPenalty))
    );
  }

  // 3. Contrast (0-25)
  const rgbDelta = Math.hypot(meanFR - meanBR, meanFG - meanBG, meanFB - meanBB);
  const lumDelta = Math.abs(meanFL - meanBL);
  const combinedDelta = rgbDelta * 0.65 + lumDelta * 0.35;
  const rawContrast = Math.max(0, Math.min(25, Math.round(Math.min(1, combinedDelta / 80) * 25)));
  const contrast = isHighKeyStudioWhite
    ? Math.max(
        rawContrast,
        Math.max(0, Math.round((borderLumStd <= 3 ? 22 : 19) - blurDeduct))
      )
    : rawContrast;

  // 4. Framing (0-25)
  let resScore = 12;
  if (maxDim < 400) {
    resScore = Math.max(0, (maxDim / 400) * 9);
  } else if (maxDim < 600) {
    resScore = 9 + ((maxDim - 400) / 200) * 3;
  }
  let marginScore = 13;
  if (edgeBusyRatio > 0.65) {
    marginScore = Math.max(0, 8 - ((edgeBusyRatio - 0.65) / 0.35) * 8);
  } else if (edgeBusyRatio > 0.25) {
    marginScore = 13 - ((edgeBusyRatio - 0.25) / 0.4) * 5;
  }
  const framing = Math.max(0, Math.min(25, Math.round(resScore + marginScore)));

  const breakdown = { sharpness, lighting, contrast, framing };
  const score = Math.max(0, Math.min(100, sharpness + lighting + contrast + framing));
  const tier = score >= 85 ? "great" : score >= 70 ? "good" : "low";
  const weakestFactor = Object.keys(breakdown).reduce(
    (best, key) => (breakdown[key] < breakdown[best] ? key : best),
    "sharpness"
  );
  return { score, tier, weakestFactor, breakdown, isHighKeyStudioWhite };
}

export function isExactFingerprintMatch(fpA, fpB) {
  if (!fpA || !fpB || fpA.length < 64 || fpA.length !== fpB.length) return false;
  let sumDiff = 0;
  let maxDiff = 0;
  let shiftedCount = 0;
  for (let i = 0; i < fpA.length; i++) {
    const d = Math.abs(Number(fpA[i]) - Number(fpB[i]));
    sumDiff += d;
    if (d > maxDiff) maxDiff = d;
    if (d > 4) shiftedCount += 1;
  }
  const meanDiff = sumDiff / fpA.length;
  const maxAllowedShifted = Math.max(2, Math.floor(fpA.length * 0.005));
  return meanDiff <= 1.2 && maxDiff <= 6 && shiftedCount <= maxAllowedShifted;
}

/**
 * Pure pre-scan exact-photo duplicate detector.
 * Flags ONLY exact same file/image matches so users who own multiple unique photos
 * of similar clothing (e.g. multiple white tees) are never falsely blocked before AI scan.
 */
export function findPreScanExactDuplicate(candidate, existingWardrobe = [], earlierStaged = []) {
  if (!candidate || typeof candidate !== "object") return null;
  const candHash = String(candidate.originalHash || "").trim().toLowerCase();
  const candData = String(candidate.dataUrl || "");
  const candFp = candidate.fingerprint || null;

  const checkEntry = (entry, source) => {
    if (!entry || typeof entry !== "object") return null;
    const entryName =
      source === "wardrobe"
        ? String(entry.name || "existing item")
        : String(entry.filename || "earlier staged photo");
    const entryId = String(entry.id || entry.stagedId || "");

    const exHash = String(entry.original_hash || entry.originalHash || "").trim().toLowerCase();
    if (candHash && exHash && candHash === exHash) {
      return {
        source,
        matchType: "exact_file",
        itemId: entryId,
        itemName: entryName,
        reason:
          source === "wardrobe"
            ? `Exact same photo file as "${entryName}" already in your wardrobe.`
            : `Exact same photo file as "${entryName}" already staged in this batch.`,
      };
    }

    const exImg = String(entry.image_data || entry.dataUrl || "");
    const exOrig = String(entry.original_image_data || "");
    if (candData && ((exImg && candData === exImg) || (exOrig && candData === exOrig))) {
      return {
        source,
        matchType: "exact_image",
        itemId: entryId,
        itemName: entryName,
        reason:
          source === "wardrobe"
            ? `Identical image already saved as "${entryName}" in your wardrobe.`
            : `Identical image already staged as "${entryName}" in this batch.`,
      };
    }

    const exFp = entry.fingerprint || null;
    if (candFp && exFp && isExactFingerprintMatch(candFp, exFp)) {
      return {
        source,
        matchType: "exact_visual",
        itemId: entryId,
        itemName: entryName,
        reason:
          source === "wardrobe"
            ? `Exact visual match (99%+) to "${entryName}" already in your wardrobe.`
            : `Exact visual match (99%+) to "${entryName}" already staged in this batch.`,
      };
    }

    return null;
  };

  for (const existing of Array.isArray(existingWardrobe) ? existingWardrobe : []) {
    const hit = checkEntry(existing, "wardrobe");
    if (hit) return hit;
  }
  for (const staged of Array.isArray(earlierStaged) ? earlierStaged : []) {
    const hit = checkEntry(staged, "staged");
    if (hit) return hit;
  }
  return null;
}

const VALID_LAYER_ROLES = new Set(["base", "midlayer", "both", "solo"]);
const MIDLAYER_KEYWORDS = [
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
];
const BOTH_LAYER_KEYWORDS = [
  "flannel",
  "button-up",
  "button down",
  "oxford",
  "turtleneck",
  "mock neck",
];
const BASE_LAYER_KEYWORDS = [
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
];
const KNOWN_GARMENT_PHOTO_FIELDS = [
  "image_data",
  "back_image_data",
  "original_image_data",
  "original_back_image_data",
  "studio_image_data",
  "cutout_image_data",
];
const KNOWN_GARMENT_PHOTO_FIELD_SET = new Set(KNOWN_GARMENT_PHOTO_FIELDS);
const UTF8_ENCODER = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

/**
 * Infer the layering role for a top garment.
 * Checks canonical `item.layer_role` first, then legacy boolean `item.is_base_layer`, then keyword heuristics.
 * Returns `"base"`, `"midlayer"`, `"both"`, or safe fallback `"solo"` for tops, and `""` for non-tops.
 * @param {Object|null|undefined} item - Wardrobe garment object.
 * @returns {""|"base"|"midlayer"|"both"|"solo"} Inferred layering role.
 */
export function inferTopLayerRole(item) {
  if (!item || typeof item !== "object") return "";
  if (String(item.category || "").trim().toLowerCase() !== "tops") return "";

  const explicitRole = String(item.layer_role || "").trim().toLowerCase();
  if (VALID_LAYER_ROLES.has(explicitRole)) {
    return explicitRole;
  }

  if (typeof item.is_base_layer === "boolean") {
    return item.is_base_layer ? "base" : "midlayer";
  }

  const text = `${item.subcategory || ""} ${item.name || ""} ${item.fabric || ""}`.toLowerCase();

  if (MIDLAYER_KEYWORDS.some((kw) => text.includes(kw)) || /\bvests?\b/.test(text)) {
    return "midlayer";
  }

  const hasNonTeeShirt =
    /\bshirt\b/.test(text) &&
    !text.includes("t-shirt") &&
    !/\btees?\b/.test(text) &&
    !text.includes("sweatshirt") &&
    !text.includes("overshirt");
  if (BOTH_LAYER_KEYWORDS.some((kw) => text.includes(kw)) || hasNonTeeShirt) {
    return "both";
  }

  if (BASE_LAYER_KEYWORDS.some((kw) => text.includes(kw)) || /\btees?\b/.test(text)) {
    return "base";
  }

  return "solo";
}

/**
 * Determine whether a wardrobe item's resolved layering role is strictly `"base"`.
 * Resolves via `inferTopLayerRole(item)`, so canonical `layer_role` takes precedence over legacy `is_base_layer`.
 * @param {Object|null|undefined} item - Wardrobe garment object.
 * @returns {boolean} True when the item is a top whose resolved role is `"base"`.
 */
export function isTopBaseLayer(item) {
  return inferTopLayerRole(item) === "base";
}

/**
 * Determine whether a wardrobe item can be worn as a base layer (`"base"` or `"both"`).
 * Always returns `false` for non-tops.
 * @param {Object|null|undefined} item - Wardrobe garment object.
 * @returns {boolean} True when the item is a top with resolved role `"base"` or `"both"`.
 */
export function canActAsBaseLayer(item) {
  const role = inferTopLayerRole(item);
  return role === "base" || role === "both";
}

/**
 * Measure the exact UTF-8 byte length of a string value.
 * Uses `TextEncoder` when available, with a pure JS surrogate-aware UTF-8 fallback.
 * @param {string|null|undefined} value - Input string to measure.
 * @returns {number} UTF-8 byte count (0 for null, undefined, or empty string).
 */
export function measureUtf8Bytes(value) {
  if (value === null || value === undefined) return 0;
  const str = typeof value === "string" ? value : String(value);
  if (!str) return 0;
  if (UTF8_ENCODER) {
    return UTF8_ENCODER.encode(str).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Format a byte count into a human-readable storage string.
 * @param {number} bytes - Byte count to format.
 * @returns {string} Formatted byte size (e.g. `"512 B"`, `"4.2 KB"`, `"1.35 MB"`).
 */
export function formatStorageBytes(bytes) {
  const n = Number.isFinite(Number(bytes)) ? Math.max(0, Number(bytes)) : 0;
  const KB = 1024;
  const MB = 1024 * 1024;
  const GB = 1024 * 1024 * 1024;
  if (n < KB) return `${Math.round(n)} B`;
  if (n < 10 * KB) return `${(n / KB).toFixed(1)} KB`;
  if (n < MB) return `${Math.round(n / KB)} KB`;
  if (n < 10 * MB) return `${(n / MB).toFixed(2)} MB`;
  if (n < GB) return `${(n / MB).toFixed(1)} MB`;
  return `${(n / GB).toFixed(2)} GB`;
}

/**
 * Measure serialized JSON UTF-8 bytes safely.
 * @param {*} value - Serializable value.
 * @returns {number} UTF-8 byte count of `JSON.stringify(value)`, or 0 on failure.
 */
function measureJsonBytes(value) {
  try {
    const serialized = JSON.stringify(value);
    return serialized ? measureUtf8Bytes(serialized) : 0;
  } catch {
    return 0;
  }
}

/**
 * Check whether a value is a `data:` URI string exceeding a minimum length threshold.
 * @param {*} value - Candidate property value.
 * @param {number} [minLength=0] - Strict minimum string length threshold (0 allows any non-empty `data:` string).
 * @returns {boolean} True when `value` is a qualifying `data:` string.
 */
function isDataUrlString(value, minLength = 0) {
  return (
    typeof value === "string" &&
    value.startsWith("data:") &&
    (minLength > 0 ? value.length > minLength : value.length > 0)
  );
}

/**
 * Recursively scan a value for `data:` strings exceeding `minLength`, returning byte totals and a stripped clone.
 * @param {*} value - Value to scan.
 * @param {number} minLength - Strict minimum string length for matched `data:` URIs.
 * @param {WeakSet<object>} [seen] - Cycle guard for nested objects.
 * @returns {{ bytes: number, count: number, stripped: * }} Extracted media metrics and stripped clone.
 */
function stripNestedDataUrls(value, minLength, seen = new WeakSet()) {
  if (isDataUrlString(value, minLength)) {
    return { bytes: measureUtf8Bytes(value), count: 1, stripped: "" };
  }
  if (!value || typeof value !== "object") {
    return { bytes: 0, count: 0, stripped: value };
  }
  if (seen.has(value)) {
    return { bytes: 0, count: 0, stripped: null };
  }
  seen.add(value);

  if (Array.isArray(value)) {
    let bytes = 0;
    let count = 0;
    const stripped = value.map((entry) => {
      const res = stripNestedDataUrls(entry, minLength, seen);
      bytes += res.bytes;
      count += res.count;
      return res.stripped;
    });
    return { bytes, count, stripped };
  }

  let bytes = 0;
  let count = 0;
  const stripped = {};
  for (const [k, v] of Object.entries(value)) {
    const res = stripNestedDataUrls(v, minLength, seen);
    bytes += res.bytes;
    count += res.count;
    stripped[k] = res.stripped;
  }
  return { bytes, count, stripped };
}

/**
 * Distribute integer percentages across 3 byte buckets so they sum to 100 when total > 0.
 * @param {number[]} values - Non-negative bucket byte counts.
 * @param {number} total - Sum of `values`.
 * @returns {number[]} Three integer percentages summing to 100 (or `[0, 0, 0]` if `total <= 0`).
 */
function allocatePercentages(values, total) {
  if (!(total > 0)) return values.map(() => 0);
  const raw = values.map((v) => (Math.max(0, v) / total) * 100);
  const floored = raw.map((x) => Math.floor(x));
  let remainder = 100 - floored.reduce((acc, x) => acc + x, 0);
  const order = raw
    .map((x, idx) => ({ idx, frac: x - floored[idx], val: values[idx] }))
    .sort((a, b) => {
      if (b.frac !== a.frac) return b.frac - a.frac;
      return b.val - a.val;
    });
  for (let i = 0; i < order.length && remainder > 0; i += 1) {
    if (order[i].val > 0) {
      floored[order[i].idx] += 1;
      remainder -= 1;
    }
  }
  return floored;
}

/**
 * Compute detailed account storage and memory footprint across wardrobe photos, feature media, JSON metadata, and local preferences.
 * @param {Object} [params] - Account data snapshot.
 * @param {Array<Object>} [params.wardrobe=[]] - Wardrobe garment records.
 * @param {Array<Object>} [params.outfits=[]] - Saved outfit records.
 * @param {Array<Object>} [params.calendarLogs=[]] - Outfit calendar log entries.
 * @param {Object} [params.settings={}] - Account settings object.
 * @param {string} [params.storageMode="local"] - Active storage backend (`"local"` or `"gdrive"`).
 * @param {string} [params.storagePath=""] - Human-readable storage destination path.
 * @param {Storage|null} [params.localStorageRef=null] - Optional `localStorage`-compatible interface.
 * @returns {{
 *   totalBytes: number,
 *   cloudPayloadBytes: number,
 *   garmentPhotosBytes: number,
 *   otherMediaBytes: number,
 *   userDataBytes: number,
 *   localPrefsBytes: number,
 *   localPrefKeyCount: number,
 *   frontPhotos: number,
 *   backPhotos: number,
 *   originalPhotos: number,
 *   totalPhotoBlobs: number,
 *   otherMediaCount: number,
 *   avgBytesPerItem: number,
 *   avgPhotoBytesPerItem: number,
 *   garmentPhotosPct: number,
 *   otherMediaPct: number,
 *   userDataPct: number,
 *   heaviestPiece: { id: string, name: string, totalBytes: number, photoBytes: number, photoCount: number }|null,
 *   storageMode: string,
 *   storageLabel: string,
 *   storagePath: string
 * }} Account storage breakdown.
 */
export function computeAccountStorageStats({
  wardrobe = [],
  outfits = [],
  calendarLogs = [],
  settings = {},
  storageMode = "local",
  storagePath = "",
  localStorageRef = null,
} = {}) {
  const safeWardrobe = Array.isArray(wardrobe) ? wardrobe : [];
  const safeOutfits = Array.isArray(outfits) ? outfits : [];
  const safeLogs = Array.isArray(calendarLogs) ? calendarLogs : [];
  const safeSettings = settings && typeof settings === "object" ? settings : {};

  let garmentPhotosBytes = 0;
  let otherMediaBytes = 0;
  let userDataBytes = 0;
  let frontPhotos = 0;
  let backPhotos = 0;
  let originalPhotos = 0;
  let totalPhotoBlobs = 0;
  let otherMediaCount = 0;
  let itemCount = 0;
  let heaviestPiece = null;

  for (const item of safeWardrobe) {
    if (!item || typeof item !== "object") continue;
    itemCount += 1;
    let itemPhotoBytes = 0;
    let itemPhotoCount = 0;
    const metaClone = {};

    for (const field of KNOWN_GARMENT_PHOTO_FIELDS) {
      const val = item[field];
      if (isDataUrlString(val, 0)) {
        const byteLen = measureUtf8Bytes(val);
        itemPhotoBytes += byteLen;
        itemPhotoCount += 1;
        totalPhotoBlobs += 1;
        if (field === "image_data") {
          frontPhotos += 1;
        } else if (field === "back_image_data") {
          backPhotos += 1;
        } else if (field === "original_image_data" || field === "original_back_image_data") {
          originalPhotos += 1;
        }
      }
    }

    for (const [key, val] of Object.entries(item)) {
      if (KNOWN_GARMENT_PHOTO_FIELD_SET.has(key)) {
        if (!isDataUrlString(val, 0) && val !== undefined) {
          metaClone[key] = val;
        }
        continue;
      }
      if (isDataUrlString(val, 256)) {
        itemPhotoBytes += measureUtf8Bytes(val);
        itemPhotoCount += 1;
        totalPhotoBlobs += 1;
      } else {
        metaClone[key] = val;
      }
    }

    const itemMetaBytes = measureJsonBytes(metaClone);
    garmentPhotosBytes += itemPhotoBytes;
    userDataBytes += itemMetaBytes;

    const itemTotalBytes = itemPhotoBytes + itemMetaBytes;
    if (!heaviestPiece || itemTotalBytes > heaviestPiece.totalBytes) {
      heaviestPiece = {
        id: String(item.id || ""),
        name: String(item.name || "Untitled Piece").trim() || "Untitled Piece",
        totalBytes: itemTotalBytes,
        photoBytes: itemPhotoBytes,
        photoCount: itemPhotoCount,
      };
    }
  }

  // Non-garment media in settings
  const strippedSettings = {};
  for (const [key, val] of Object.entries(safeSettings)) {
    if (key === "explore_model_photo") {
      if (isDataUrlString(val, 0)) {
        otherMediaBytes += measureUtf8Bytes(val);
        otherMediaCount += 1;
        strippedSettings[key] = "";
      } else {
        strippedSettings[key] = val;
      }
    } else if (key === "weekly_trends" || key === "saved_trends") {
      const scanned = stripNestedDataUrls(val, 256);
      otherMediaBytes += scanned.bytes;
      otherMediaCount += scanned.count;
      strippedSettings[key] = scanned.stripped;
    } else {
      strippedSettings[key] = val;
    }
  }
  userDataBytes += measureJsonBytes(strippedSettings);

  // Non-garment media & JSON metadata in outfits
  const strippedOutfits = safeOutfits.map((outfit) => {
    if (!outfit || typeof outfit !== "object") return outfit;
    const clone = { ...outfit };
    if (isDataUrlString(clone.tryOnImageUrl, 0)) {
      otherMediaBytes += measureUtf8Bytes(clone.tryOnImageUrl);
      otherMediaCount += 1;
      clone.tryOnImageUrl = "";
    }
    if (isDataUrlString(clone.image_data, 0)) {
      otherMediaBytes += measureUtf8Bytes(clone.image_data);
      otherMediaCount += 1;
      clone.image_data = "";
    }
    return clone;
  });
  userDataBytes += measureJsonBytes(strippedOutfits);

  // Non-garment media & JSON metadata in calendarLogs
  const strippedLogs = safeLogs.map((log) => {
    if (!log || typeof log !== "object") return log;
    const clone = { ...log };
    if (isDataUrlString(clone.photo_data, 0)) {
      otherMediaBytes += measureUtf8Bytes(clone.photo_data);
      otherMediaCount += 1;
      clone.photo_data = "";
    }
    return clone;
  });
  userDataBytes += measureJsonBytes(strippedLogs);

  // Browser localStorage preferences
  let localPrefsBytes = 0;
  let localPrefKeyCount = 0;
  if (
    localStorageRef &&
    typeof localStorageRef.length === "number" &&
    typeof localStorageRef.key === "function" &&
    typeof localStorageRef.getItem === "function"
  ) {
    try {
      const len = localStorageRef.length;
      for (let i = 0; i < len; i += 1) {
        const key = localStorageRef.key(i);
        if (typeof key === "string" && (key.startsWith("tanuki_") || key.startsWith("atelier_"))) {
          const val = localStorageRef.getItem(key);
          localPrefKeyCount += 1;
          localPrefsBytes += measureUtf8Bytes(key) + measureUtf8Bytes(val == null ? "" : String(val));
        }
      }
    } catch {
      // Ignore storage access errors (e.g. restricted sandbox/privacy modes)
    }
  }

  const cloudPayloadBytes = garmentPhotosBytes + otherMediaBytes + userDataBytes;
  const totalBytes = cloudPayloadBytes + localPrefsBytes;
  const avgBytesPerItem = itemCount > 0 ? Math.round(totalBytes / itemCount) : 0;
  const avgPhotoBytesPerItem = itemCount > 0 ? Math.round(garmentPhotosBytes / itemCount) : 0;
  const [garmentPhotosPct, otherMediaPct, userDataPct] = allocatePercentages(
    [garmentPhotosBytes, otherMediaBytes, userDataBytes + localPrefsBytes],
    totalBytes
  );
  const resolvedMode = String(storageMode || "local");
  const storageLabel = resolvedMode === "gdrive" ? "Google Drive" : "Browser IndexedDB";

  return {
    totalBytes,
    cloudPayloadBytes,
    garmentPhotosBytes,
    otherMediaBytes,
    userDataBytes,
    localPrefsBytes,
    localPrefKeyCount,
    frontPhotos,
    backPhotos,
    originalPhotos,
    totalPhotoBlobs,
    otherMediaCount,
    avgBytesPerItem,
    avgPhotoBytesPerItem,
    garmentPhotosPct,
    otherMediaPct,
    userDataPct,
    heaviestPiece,
    storageMode: resolvedMode,
    storageLabel,
    storagePath: String(storagePath || ""),
  };
}
