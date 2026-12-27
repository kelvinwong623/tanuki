/* Tanuki — App view/tab navigation, wardrobe filtering/sorting, bulk selection bar, and wardrobe catalog rendering. */

import { CURRENT_SCHEMA_VERSION } from "../storage.js";
import { CURRENT_METADATA_VERSION, computeBatchDeleteImpact, summarizeStaleWardrobe } from "../wardrobe_utils.js";
import {
  $,
  $$,
  WARDROBE_PLACEHOLDER_IMG,
  actions,
  esc,
  getLegacyPref,
  isAdminOrDeveloper,
  renderSystemErrorLog,
  state,
} from "./state.js";
import {
  isGeminiAiActive,
  loadAdminUsage,
  loadUserQuota,
  renderQuotaMeters,
  runSystemHealthCheck,
  syncUploadCalmDefaults,
} from "./api_and_quota.js";
import { renderCalendarView, syncShopCheckScanStatus } from "./calendar_and_shopcheck.js";
import { categoryUsesFit, isItemOutdated, normalizeItemColors } from "./color_and_items.js";
import { renderStats } from "./stats_view.js";
import { loadSiteWeeklyTrends, populateAnchorSelect, renderExploreGrid } from "./stylist_and_explore.js";
import { getWardrobeItemLimit } from "./upload_scan.js";

export const EXPLORE_SUBVIEWS = new Set(["explore", "shopcheck", "suggester"]);

export const MOBILE_MORE_VIEWS = new Set(["upload", "saved", "trip", "stats", "account"]);

/**
 * Opens the mobile bottom navigation "More" overflow sheet and updates ARIA expanded state.
 * @returns {void}
 */
export function openMobileMoreSheet() {
  const sheet = $("#mobile-more-sheet");
  const backdrop = $("#mobile-more-backdrop");
  const btn = $("#mobile-more-btn");
  if (!sheet || !backdrop) return;
  backdrop.classList.remove("hidden");
  sheet.classList.remove("hidden");
  if (btn) btn.setAttribute("aria-expanded", "true");
}

/**
 * Closes the mobile bottom navigation "More" overflow sheet and resets ARIA expanded state.
 * @returns {void}
 */
export function closeMobileMoreSheet() {
  const sheet = $("#mobile-more-sheet");
  const backdrop = $("#mobile-more-backdrop");
  const btn = $("#mobile-more-btn");
  if (!sheet || !backdrop) return;
  backdrop.classList.add("hidden");
  sheet.classList.add("hidden");
  if (btn) btn.setAttribute("aria-expanded", "false");
}

/**
 * Switches the active Settings sub-tab (`general`, `ai`, `storage`, `advanced`, `system`) and triggers tab-specific loaders.
 * @param {string} tab - Target settings tab identifier.
 * @returns {void}
 */
export function setSettingsTab(tab) {
  const allowSystem = isAdminOrDeveloper();
  const next =
    tab === "system" && allowSystem
      ? "system"
      : tab === "advanced"
      ? "advanced"
      : "basic";
  state.activeSettingsTab = next;
  const basicTab = $("#settings-tab-basic");
  const advTab = $("#settings-tab-advanced");
  const sysTab = $("#settings-tab-system");
  const basicPanel = $("#settings-panel-basic");
  const advPanel = $("#settings-panel-advanced");
  const sysPanel = $("#settings-panel-system");
  const isBasic = next === "basic";
  const isAdv = next === "advanced";
  const isSys = next === "system";
  basicTab?.classList.toggle("active", isBasic);
  basicTab?.setAttribute("aria-selected", String(isBasic));
  advTab?.classList.toggle("active", isAdv);
  advTab?.setAttribute("aria-selected", String(isAdv));
  sysTab?.classList.toggle("active", isSys);
  sysTab?.setAttribute("aria-selected", String(isSys));
  basicPanel?.classList.toggle("hidden", !isBasic);
  advPanel?.classList.toggle("hidden", !isAdv);
  sysPanel?.classList.toggle("hidden", !isSys);
  $("#settings-save-bar")?.classList.toggle("hidden", isSys);
  if (isSys) {
    renderSystemErrorLog();
    runSystemHealthCheck();
  }
}

/**
 * Navigates between primary application views (`wardrobe`, `upload`, `stylist`, `explore`, `shopcheck`, `suggester`, `saved`, `calendar`, `trip`, `stats`, `account`).
 * @param {string} viewName - Target view identifier.
 * @returns {void}
 */
export function switchView(viewName) {
  if (state.blockingSaveActive) return;
  if (state.activeView === "wardrobe" && viewName !== "wardrobe" && state.wardrobeBackViewIds?.size) {
    state.wardrobeBackViewIds.clear();
  }
  closeMobileMoreSheet();
  state.activeView = viewName;
  const isExploreGroup = EXPLORE_SUBVIEWS.has(viewName);
  $$(".view").forEach((el) => {
    el.classList.toggle("hidden", el.id !== `view-${viewName}`);
    el.classList.toggle("active", el.id === `view-${viewName}`);
  });
  $$(".nav-btn, .mnav-btn").forEach((btn) => {
    if (btn.id === "mobile-more-btn") {
      btn.classList.toggle("active", MOBILE_MORE_VIEWS.has(viewName));
      return;
    }
    const target = btn.dataset.view;
    const isMatch = target === "explore" ? isExploreGroup : target === viewName;
    btn.classList.toggle("active", isMatch);
  });
  $$(".mobile-more-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });
  $$(".explore-subtab").forEach((btn) => {
    const active = btn.dataset.exploreSubview === viewName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });

  if (viewName === "wardrobe") {
    renderWardrobe();
  }
  if (viewName === "stylist") {
    populateAnchorSelect();
    actions.ensureStylistWeatherLoaded?.();
  } else if (viewName === "calendar") {
    renderCalendarView();
  } else if (viewName === "shopcheck") {
    syncShopCheckScanStatus();
  } else if (viewName === "explore") {
    renderExploreGrid();
    loadSiteWeeklyTrends();
  } else if (viewName === "stats") {
    renderStats();
  } else if (viewName === "upload") {
    syncUploadCalmDefaults();
    renderQuotaMeters();
  } else if (viewName === "account") {
    renderQuotaMeters();
    loadUserQuota();
    if (isAdminOrDeveloper()) {
      loadAdminUsage();
    }
  }
}

/**
 * Rebuilds the Wardrobe subcategory filter dropdown options based on the active category filter and wardrobe contents.
 * @returns {void}
 */
export function refreshSubcatFilterDropdown() {
  const sel = $("#wardrobe-subcat");
  const pool =
    state.catFilter === "all"
      ? state.wardrobe
      : state.wardrobe.filter((i) => i.category === state.catFilter);

  const subcats = Array.from(new Set(pool.map((i) => i.subcategory).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b)
  );
  if (state.subcatFilter !== "all" && !subcats.includes(state.subcatFilter)) {
    state.subcatFilter = "all";
  }

  sel.innerHTML =
    `<option value="all">All Subcategories</option>` +
    subcats
      .map((sc) => `<option value="${esc(sc)}" ${state.subcatFilter === sc ? "selected" : ""}>${esc(sc)}</option>`)
      .join("");
}

/**
 * Rebuilds the Wardrobe brand filter dropdown options from unique brands present in the user's closet.
 * @returns {void}
 */
export function refreshBrandFilterDropdown() {
  const brandCounts = new Map();
  for (const it of state.wardrobe) {
    const b = (it.brand || "").trim();
    if (b) brandCounts.set(b, (brandCounts.get(b) || 0) + 1);
  }
  const brands = Array.from(brandCounts.keys()).sort((a, b) => a.localeCompare(b));
  if (state.brandFilter !== "all" && !brandCounts.has(state.brandFilter)) {
    state.brandFilter = "all";
  }
  const html =
    `<option value="all">All Brands</option>` +
    brands
      .map((b) => `<option value="${esc(b)}" ${state.brandFilter === b ? "selected" : ""}>${esc(b)} (${brandCounts.get(b)})</option>`)
      .join("");
  const modalSel = $("#wardrobe-brand");
  if (modalSel) modalSel.innerHTML = html;
}

/**
 * Rebuilds the interactive Wardrobe color filter swatches from colors present across wardrobe items.
 * @returns {void}
 */
export function refreshColorFilterChips() {
  const container = $("#wardrobe-color-filters");
  const clearBtn = $("#clear-color-filters-btn");
  if (!container) return;

  const colorMap = new Map();
  for (const item of state.wardrobe) {
    const seenForItem = new Set();
    for (const c of normalizeItemColors(item)) {
      const name = String(c?.name || "").trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seenForItem.has(key)) continue;
      seenForItem.add(key);
      if (!colorMap.has(key)) {
        colorMap.set(key, { key, name, hex: c?.hex || "#3F3F46", count: 0 });
      }
      colorMap.get(key).count += 1;
    }
  }

  const activeFilters = Array.isArray(state.colorFilters)
    ? state.colorFilters.filter((k) => colorMap.has(String(k).toLowerCase()))
    : [];
  state.colorFilters = activeFilters;
  const activeSet = new Set(activeFilters.map((k) => String(k).toLowerCase()));

  if (clearBtn) {
    clearBtn.classList.toggle("hidden", activeSet.size === 0);
  }

  const sorted = Array.from(colorMap.values()).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name)
  );
  if (!sorted.length) {
    container.innerHTML = `<span class="muted" style="font-size:0.8rem;">Add pieces to filter by color.</span>`;
    return;
  }

  container.innerHTML = sorted
    .map((c) => {
      const isActive = activeSet.has(c.key);
      return `<button type="button" class="filter-color-chip${isActive ? " active" : ""}" data-filter-color="${esc(c.key)}" aria-pressed="${String(isActive)}" title="Filter by ${esc(c.name)}"><span class="filter-color-dot" style="background:${esc(c.hex)}"></span><span>${esc(c.name)}</span><span class="filter-color-count">${c.count}</span></button>`;
    })
    .join("");
}

/**
 * Filters and sorts `state.wardrobe` according to active category, subcategory, brand, season, weather, color, search, and sort controls.
 * @returns {Object[]} Filtered and sorted array of wardrobe items.
 */
export function getFilteredWardrobe() {
  let items = [...state.wardrobe];
  if (state.catFilter !== "all") {
    items = items.filter((i) => i.category === state.catFilter);
  }
  if (state.subcatFilter !== "all") {
    items = items.filter((i) => i.subcategory === state.subcatFilter);
  }
  if (state.brandFilter !== "all") {
    items = items.filter((i) => (i.brand || "").trim().toLowerCase() === state.brandFilter.toLowerCase());
  }
  if (state.seasonFilter !== "all") {
    items = items.filter((i) => (i.seasons || []).includes(state.seasonFilter));
  }
  if (state.weatherFilter !== "all") {
    items = items.filter((i) => (i.weather_tags || []).includes(state.weatherFilter));
  }
  if (Array.isArray(state.colorFilters) && state.colorFilters.length > 0) {
    const wanted = new Set(state.colorFilters.map((k) => String(k || "").trim().toLowerCase()).filter(Boolean));
    if (wanted.size > 0) {
      items = items.filter((i) =>
        normalizeItemColors(i).some((c) => wanted.has(String(c?.name || "").trim().toLowerCase()))
      );
    }
  }
  const q = state.searchQuery.toLowerCase().trim();
  if (q) {
    items = items.filter((i) => {
      const colors = normalizeItemColors(i);
      return (
        (i.name || "").toLowerCase().includes(q) ||
        (i.brand || "").toLowerCase().includes(q) ||
        (i.category || "").toLowerCase().includes(q) ||
        (i.subcategory || "").toLowerCase().includes(q) ||
        colors.some((c) => c.name.toLowerCase().includes(q)) ||
        (i.fabric || "").toLowerCase().includes(q) ||
        (i.pattern || "").toLowerCase().includes(q) ||
        (i.notes || "").toLowerCase().includes(q) ||
        (i.style_tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }
  const dir = state.sortDir === "asc" ? 1 : -1;
  if (state.sortBy === "worn") {
    items.sort((a, b) => dir * ((a.wear_count || 0) - (b.wear_count || 0)));
  } else if (state.sortBy === "color") {
    items.sort((a, b) => dir * (a.primary_color || "").localeCompare(b.primary_color || ""));
  } else if (state.sortBy === "category") {
    items.sort(
      (a, b) =>
        dir * ((a.category || "").localeCompare(b.category || "") || (a.name || "").localeCompare(b.name || ""))
    );
  } else if (state.sortBy === "name") {
    items.sort((a, b) => dir * (a.name || "").localeCompare(b.name || ""));
  } else {
    items.sort((a, b) => dir * (a.created_at || "").localeCompare(b.created_at || ""));
  }
  return items;
}

/**
 * Renders compact color dot swatches and color name labels as HTML for a garment card.
 * @param {Object} item - Wardrobe item object.
 * @returns {string} HTML markup for the item's color badge.
 */
export function renderColorBadgeHTML(item) {
  const colors = normalizeItemColors(item);
  const main = colors[0];
  const extraCount = colors.length - 1;
  return `
    <span class="color-badge">
      <span class="swatch-stack">
        ${colors
          .slice(0, 4)
          .map((c) => `<span class="swatch-mini" title="${esc(c.name)}" style="background:${esc(c.hex)}"></span>`)
          .join("")}
      </span>
      ${esc(main.name)}${extraCount > 0 ? ` +${extraCount}` : ""}
    </span>
  `;
}

/**
 * Updates the active filter count badge on the Wardrobe Filters button.
 * @returns {void}
 */
export function updateFilterBadge() {
  const count =
    (state.subcatFilter !== "all" ? 1 : 0) +
    (state.brandFilter !== "all" ? 1 : 0) +
    (state.seasonFilter !== "all" ? 1 : 0) +
    (state.weatherFilter !== "all" ? 1 : 0) +
    (Array.isArray(state.colorFilters) ? state.colorFilters.length : 0);
  const badge = $("#active-filter-badge");
  if (!badge) return;
  badge.textContent = String(count);
  badge.classList.toggle("hidden", count === 0);
}

/**
 * Returns the natural default sort direction (`"asc"` or `"desc"`) for a given wardrobe sort key.
 * @param {string} sortBy - Sort field (`date`, `name`, `wears`, `brand`, `category`, `color`).
 * @returns {string} Default sort direction (`"asc"` or `"desc"`).
 */
export function getDefaultSortDir(sortBy) {
  return sortBy === "date" || sortBy === "worn" ? "desc" : "asc";
}

/**
 * Returns a human-readable tooltip/label describing the active sort order direction.
 * @param {string} sortBy - Active sort key.
 * @param {string} sortDir - Active sort direction (`"asc"` or `"desc"`).
 * @returns {string} Descriptive sort direction label.
 */
export function getSortDirLabel(sortBy, sortDir) {
  const isAsc = sortDir === "asc";
  if (sortBy === "date") return isAsc ? "↑ Oldest" : "↓ Newest";
  if (sortBy === "worn") return isAsc ? "↑ Least Worn" : "↓ Most Worn";
  return isAsc ? "↑ A–Z" : "↓ Z–A";
}

/**
 * Synchronizes the Wardrobe sort dropdown and ascending/descending direction toggle button with state.
 * @returns {void}
 */
export function syncWardrobeSortUI() {
  const sortVal = state.sortBy || "date";
  if ($("#wardrobe-sort-bar")) $("#wardrobe-sort-bar").value = sortVal;
  const label = getSortDirLabel(sortVal, state.sortDir || "desc");
  if ($("#wardrobe-sort-dir-btn")) $("#wardrobe-sort-dir-btn").textContent = label;
}

/**
 * Synchronizes the Wardrobe bulk-selection toolbar, stale-metadata banner, and select-mode counts with state.
 * @returns {void}
 */
export function syncWardrobeBulkBar() {
  const bar = $("#wardrobe-bulk-bar");
  const countEl = $("#wardrobe-bulk-count");
  const impactEl = $("#wardrobe-bulk-impact");
  const delBtn = $("#wardrobe-bulk-delete-btn");
  const rescanSelBtn = $("#wardrobe-bulk-rescan-btn");
  const rescanAllBtn = $("#wardrobe-rescan-all-btn");
  const modeBtn = $("#wardrobe-select-mode-btn");
  const validIds = new Set(state.wardrobe.map((i) => String(i.id)));
  if (state.selectedWardrobeIds) {
    for (const id of Array.from(state.selectedWardrobeIds)) {
      if (!validIds.has(String(id))) state.selectedWardrobeIds.delete(id);
    }
  }
  const hasItems = state.wardrobe.length > 0;
  if (!hasItems) {
    state.wardrobeSelectMode = false;
    state.selectedWardrobeIds = new Set();
  }
  const count = state.selectedWardrobeIds ? state.selectedWardrobeIds.size : 0;
  if (rescanAllBtn) rescanAllBtn.disabled = !hasItems;
  if (modeBtn) {
    modeBtn.disabled = !hasItems;
    modeBtn.classList.toggle("is-active", Boolean(state.wardrobeSelectMode));
    modeBtn.setAttribute("aria-pressed", String(Boolean(state.wardrobeSelectMode)));
    const labelSpan = modeBtn.querySelector("span");
    const modeLabel = state.wardrobeSelectMode ? (count > 0 ? `Done (${count})` : "Done") : "Select";
    if (labelSpan) labelSpan.textContent = modeLabel;
    else modeBtn.textContent = modeLabel;
  }
  if (bar) bar.classList.toggle("hidden", !state.wardrobeSelectMode);
  if (countEl) countEl.textContent = `${count} selected`;
  if (impactEl) {
    if (count > 0) {
      const impact = computeBatchDeleteImpact(
        state.selectedWardrobeIds,
        state.wardrobe,
        state.outfits,
        state.calendarLogs
      );
      impactEl.classList.remove("hidden");
      impactEl.classList.toggle("has-impact", impact.affectedOutfitCount > 0);
      impactEl.textContent =
        impact.affectedOutfitCount > 0
          ? `Affects ${impact.affectedOutfitCount} saved ${impact.affectedOutfitCount === 1 ? "outfit" : "outfits"}`
          : "No saved outfits affected";
    } else {
      impactEl.classList.add("hidden");
      impactEl.classList.remove("has-impact");
      impactEl.textContent = "";
    }
  }
  if (rescanSelBtn) {
    const baseLabel = isGeminiAiActive() ? "↻ Rescan Selected with AI" : "↻ Rescan Selected (Basic Scan)";
    rescanSelBtn.disabled = count === 0;
    rescanSelBtn.textContent = count > 0 ? `${baseLabel} (${count})` : baseLabel;
  }
  if (delBtn) {
    delBtn.disabled = count === 0;
    delBtn.textContent = count > 0 ? `Delete Selected (${count})` : "Delete Selected";
  }
}

/**
 * Renders the Wardrobe view grid, empty state, filter controls, bulk toolbar, and summary stats.
 * @returns {void}
 */
export function renderWardrobe() {
  refreshSubcatFilterDropdown();
  refreshBrandFilterDropdown();
  refreshColorFilterChips();
  updateFilterBadge();
  $$("#category-chips .chip").forEach((c) => {
    const isActive = c.dataset.cat === state.catFilter;
    c.classList.toggle("active", isActive);
    c.setAttribute("aria-selected", String(isActive));
    if (c.dataset.cat === "all") {
      c.textContent = `All (${state.wardrobe.length})`;
    }
  });

  if (!state.wardrobeViewMode) {
    state.wardrobeViewMode = getLegacyPref(localStorage, "tanuki_wardrobe_view_mode") || "grid";
  }
  const isListMode = state.wardrobeViewMode === "list";
  const grid = $("#wardrobe-grid");
  const empty = $("#wardrobe-empty");
  const summary = $("#wardrobe-summary");
  grid.classList.toggle("is-list", isListMode);
  $$("#wardrobe-view-toggle [data-wardrobe-view]").forEach((btn) => {
    const active = btn.dataset.wardrobeView === state.wardrobeViewMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  syncWardrobeSortUI();
  syncWardrobeBulkBar();

  const syncBanner = $("#wardrobe-sync-banner");
  const syncText = $("#wardrobe-sync-text");
  const syncBtn = $("#wardrobe-sync-btn");
  const rescanStaleBtn = $("#wardrobe-rescan-stale-btn");
  const selectStaleBtn = $("#wardrobe-select-stale-btn");
  if (syncBanner && syncText) {
    const staleSummary = summarizeStaleWardrobe(state.wardrobe, {
      currentMetadataVersion: CURRENT_METADATA_VERSION,
      currentSchemaVersion: CURRENT_SCHEMA_VERSION,
    });
    syncBanner.classList.toggle("hidden", staleSummary.staleCount === 0);
    if (staleSummary.staleCount > 0) {
      syncText.innerHTML = `<strong>${staleSummary.staleCount} ${staleSummary.staleCount === 1 ? "piece uses" : "pieces use"} older scan metadata (v${CURRENT_METADATA_VERSION} available):</strong> Your photos are still valid — rescan these pieces to fill in newer metadata tags, or keep using them as-is.`;
      if (rescanStaleBtn) {
        rescanStaleBtn.textContent = `${isGeminiAiActive() ? "↻ Rescan Stale with AI" : "↻ Rescan Stale (Basic Scan)"} (${staleSummary.staleCount})`;
      }
      if (selectStaleBtn) {
        selectStaleBtn.textContent = `Select Stale (${staleSummary.staleCount})`;
      }
      if (syncBtn) {
        syncBtn.textContent = "Fill Defaults (No Scan)";
      }
    }
  }

  const baseTopsBanner = $("#wardrobe-base-tops-banner");
  const baseTopsText = $("#wardrobe-base-tops-text");
  if (baseTopsBanner) {
    const unreviewedCount = state.wardrobe.filter(
      (i) =>
        i.category === "tops" &&
        !["base", "midlayer", "both", "solo"].includes(String(i.layer_role || "").toLowerCase()) &&
        typeof i.is_base_layer !== "boolean"
    ).length;
    let dismissed = false;
    try {
      dismissed = sessionStorage.getItem("tanuki_base_tops_prompt_dismissed") === "1";
    } catch {
      dismissed = false;
    }
    const showBanner = unreviewedCount > 0 && !dismissed;
    baseTopsBanner.classList.toggle("hidden", !showBanner);
    if (showBanner && baseTopsText) {
      baseTopsText.textContent = `${unreviewedCount} top${unreviewedCount === 1 ? "" : "s"} need a Top Role review (Base, Layer, Both, or Solo) for accurate layering.`;
    }
  }

  const items = getFilteredWardrobe();

  $("#nav-wardrobe-count").textContent = state.wardrobe.length;

  const limit = getWardrobeItemLimit();
  if (!items.length) {
    grid.innerHTML = "";
    summary.innerHTML = `<span><strong>${state.wardrobe.length}${limit ? ` / ${limit}` : ""}</strong> total pieces${limit === null ? " · Unlimited" : ""}</span>`;
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  summary.innerHTML = `
    <span><strong>${items.length}</strong> ${items.length === 1 ? "piece" : "pieces"} shown · <strong>${state.wardrobe.length}${limit ? ` / ${limit}` : ""}</strong> total${limit === null ? " (Unlimited)" : ""}</span>
  `;

  const top20RankCount = Math.max(1, Math.ceil(state.wardrobe.length * 0.2));
  const mostWornIds = new Set(
    [...state.wardrobe]
      .filter((i) => (Number(i.wear_count) || 0) >= 5)
      .sort((a, b) => (Number(b.wear_count) || 0) - (Number(a.wear_count) || 0))
      .slice(0, top20RankCount)
      .map((i) => i.id)
  );

  grid.innerHTML = items
    .map((item) => {
      const isSelected = Boolean(state.wardrobeSelectMode && state.selectedWardrobeIds?.has(item.id));
      const hasBack = Boolean(item.back_image_data);
      const showBack = hasBack && Boolean(state.wardrobeBackViewIds?.has(item.id));
      const rawImgSrc = String((showBack ? item.back_image_data : item.image_data) || "").trim();
      const imgSrc = rawImgSrc || WARDROBE_PLACEHOLDER_IMG;
      const colors = normalizeItemColors(item);
      const visibleColors = colors.slice(0, 4);
      const extraColors = colors.length - visibleColors.length;
      const wearCount = Math.max(0, Number(item.wear_count) || 0);
      const isMostWorn = mostWornIds.has(item.id);
      const itemStale = isItemOutdated(item);
      const wearNotes = [];
      if (itemStale) wearNotes.push("Older metadata");
      if (item.manually_edited) wearNotes.push("Edited");
      const wearText = wearCount > 0 ? `${wearCount} ${wearCount === 1 ? "wear" : "wears"}` : "Unworn";
      const wearLine = wearNotes.length ? `${wearText} · ${wearNotes.join(" · ")}` : wearText;
      const listMetaHtml = isListMode
        ? `
          <div class="garment-list-meta">
            <div class="garment-meta">${esc(item.subcategory || item.category)} · ${esc(item.fabric)}${categoryUsesFit(item.category) && item.fit ? ` · ${esc(item.fit)}` : ""}</div>
            <div class="tag-row">
              ${colors.slice(0, 3).map((c) => `<span class="mini-tag">${esc(c.name)}</span>`).join("")}
              ${hasBack ? `<span class="mini-tag">Front + Back</span>` : ""}
              ${(item.seasons || []).slice(0, 4).map((s) => `<span class="mini-tag">${esc(s)}</span>`).join("")}
              ${itemStale ? `<span class="mini-tag is-sync-tag" title="Scanned before newer metadata fields were added — rescan to refresh tags">Older Metadata</span>` : ""}
            </div>
          </div>
        `
        : "";
      return `
      <article class="garment-card${state.wardrobeSelectMode ? " is-selectable" : ""}${isSelected ? " is-selected" : ""}" data-item-id="${esc(item.id)}" tabindex="0" aria-label="${esc(item.name)}${state.wardrobeSelectMode ? (isSelected ? " (selected)" : " (not selected)") : ""}">
        <div class="garment-media">
          ${state.wardrobeSelectMode ? `<span class="garment-select-check${isSelected ? " is-checked" : ""}" aria-hidden="true">${isSelected ? "✓" : ""}</span>` : ""}
          <img src="${esc(imgSrc)}" alt="${esc(item.name)}${showBack ? " (Back)" : ""}" loading="lazy" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${WARDROBE_PLACEHOLDER_IMG}';}" />
          ${
            hasBack
              ? `<button type="button" class="garment-fb-btn${showBack ? " is-back" : ""}" data-toggle-side="${esc(item.id)}" aria-pressed="${showBack}" aria-label="Show ${showBack ? "front" : "back"} photo of ${esc(item.name)}" title="${showBack ? "Showing back — click for front" : "Showing front — click for back"}">F/B</button>`
              : ""
          }
        </div>
        <div class="garment-body">
          <div class="garment-swatches" aria-label="Colors: ${esc(colors.map((c) => c.name).join(", "))}">
            ${visibleColors.map((c) => `<span class="garment-swatch" title="${esc(c.name)}" style="background:${esc(c.hex)}"></span>`).join("")}
            ${extraColors > 0 ? `<span class="garment-swatch-more">+${extraColors}</span>` : ""}
          </div>
          <div class="garment-brand">${item.brand ? esc(item.brand) : "&nbsp;"}</div>
          <h3 class="garment-title">${esc(item.name)}</h3>
          <div class="garment-meta-wears">${esc(wearLine)}</div>
          ${isMostWorn ? `<div class="garment-most-worn-tag">MOST WORN</div>` : ""}
          ${itemStale ? '<div class="garment-stale-tag" title="Scanned before newer metadata fields were added — rescan to refresh tags">OLDER METADATA</div>' : ""}
          ${listMetaHtml}
        </div>
      </article>
    `;
    })
    .join("");
}
