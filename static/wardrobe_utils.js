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
