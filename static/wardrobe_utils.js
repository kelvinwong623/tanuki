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
