/**
 * Pure Wardrobe batch-delete impact calculator & applier.
 * Zero DOM/browser dependencies so both the SPA and Node unit tests share one source of truth.
 */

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
