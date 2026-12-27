/* Tanuki — DOM event wiring for Auth/Setup, Navigation, Wardrobe filters/grid/bulk-delete, Item PDP modal, and Upload/Scan queue. */

import { parsePlainDate, todayPlainDateStr } from "../calendar_utils.js";
import { CURRENT_SCHEMA_VERSION, LocalBrowserStore } from "../storage.js";
import {
  CURRENT_METADATA_VERSION,
  MAX_UPLOAD_BATCH_SIZE,
  METADATA_VERSION_SUMMARY,
  applyBatchDelete,
  assessItemMetadataFreshness,
  computeBatchDeleteImpact,
  inferTopLayerRole,
  summarizeStaleWardrobe,
} from "../wardrobe_utils.js";
import {
  $,
  $$,
  WARDROBE_PLACEHOLDER_IMG,
  actions,
  esc,
  fToInputTemp,
  getLegacyPref,
  inputTempToF,
  normalizeModePref,
  state,
  toast,
  uid,
} from "./state.js";
import {
  api,
  applyQuotaUpdate,
  getAiPayload,
  hasEffectiveImageAi,
  hasEffectiveTextAi,
  isGeminiAiActive,
  loadUserQuota,
  requestStudioPhoto,
  verifyGeminiKeyBeforeSave,
} from "./api_and_quota.js";
import { renderCalendarView } from "./calendar_and_shopcheck.js";
import {
  categoryUsesFit,
  getAllSubcategoriesMap,
  getDefaultMaterial,
  getSubcategoriesForCategory,
  nearestFashionColor,
  normalizeItemColors,
  pickNewColor,
  populateSubcategorySelect,
  registerCustomSubcategory,
  upgradeWardrobeItem,
} from "./color_and_items.js";
import { attachCityAutocomplete } from "./events_stylist_and_features.js";
import {
  applyAppearanceSettings,
  buildCombinedPhotoQuality,
  evaluateDataUrlPhotoQuality,
  processImageFile,
  runFreeCutoutOnDataUrl,
  shrinkDataUrlForScan,
  syncPhotoQualityFlags,
} from "./image_processing.js";
import {
  closeModal,
  getDraftEditItemFromForm,
  hidePdpPhotoRescanBanner,
  openItemModal,
  openModal,
  renderEditColorsList,
  renderPdpSummary,
  setItemModalDirty,
  showPdpPhotoRescanBanner,
  stepItemModal,
  syncEditCategoryMetadataFields,
  syncEditModalPhotoUI,
  syncEditNameTextareaHeight,
} from "./item_modal.js";
import { renderStats } from "./stats_view.js";
import {
  addStarterBundle,
  createDriveProgressReporter,
  enterApp,
  enterGoogleDriveStorage,
  enterGuestMode,
  enterLocalStorage,
  flushBackgroundDriveSync,
  hasPendingBackgroundDriveSync,
  hideBlockingSaveOverlay,
  persistAll,
  persistItem,
  removeItem,
  showAuthScreen,
  showBlockingSaveOverlay,
  updateBlockingSaveOverlay,
  updateStorageIndicators,
} from "./storage_sync.js";
import {
  generateOutfits,
  populateAnchorSelect,
  renderSavedOutfits,
  renderStylistResults,
} from "./stylist_and_explore.js";
import {
  handleSelectedFiles,
  refreshStagedDuplicates,
  renderScanQueue,
  renderStagedItems,
  runStagedBatchScan,
  saveAllQueueItems,
  saveQueueItem,
  syncQueueDomFieldsToState,
  updateStagedPairButton,
} from "./upload_scan.js";
import {
  closeMobileMoreSheet,
  getDefaultSortDir,
  getFilteredWardrobe,
  openMobileMoreSheet,
  renderWardrobe,
  switchView,
  syncWardrobeSortUI,
} from "./wardrobe_view.js";

/**
 * Wires DOM event listeners for auth/setup screens, navigation, sidebar, Wardrobe filters/grid/bulk-delete, Item PDP/Edit modal, and Upload/Scan queue.
 * @returns {void}
 */
export function bindCoreAndWardrobeEvents() {
  $("#site-unlock-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = $("#site-password-error");
    errEl.classList.add("hidden");
    const btn = $("#site-unlock-btn");
    btn.disabled = true;
    try {
      const res = await fetch("/api/access/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: $("#site-password-input").value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.unlocked) {
        errEl.textContent = data.error || "Incorrect password. Please try again.";
        errEl.classList.remove("hidden");
        $("#site-password-input").select();
        return;
      }
      sessionStorage.setItem("tanuki_site_unlocked", "true");
      showAuthScreen();
      toast("Website unlocked! Choose how to sign in.");
    } catch (err) {
      errEl.textContent = err.message || "Could not verify password.";
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
    }
  });

  $("#dev-test-signin-btn").addEventListener("click", async () => {
    const ok = await enterLocalStorage("test@atelier.dev");
    if (ok && state.settings.setup_completed) {
      toast("Signed in to Admin Test Account (test@atelier.dev · Tier 3 Unlimited).");
    }
  });

  $("#guest-signin-btn").addEventListener("click", async () => {
    await enterGuestMode(false);
  });

  attachCityAutocomplete($("#setup-city"), $("#setup-city-suggestions"));

  $("#setup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const chosenStorage = document.querySelector('input[name="setup-storage"]:checked')?.value || "local";
    state.settings.name = $("#setup-name").value.trim() || state.access.email.split("@")[0];
    state.settings.preferred_unit = $("#setup-unit").value;
    state.settings.default_city = $("#setup-city").value.trim();
    const setupTheme = normalizeModePref($("#setup-theme").value);
    state.settings.theme = setupTheme;
    state.settings.theme_mode = setupTheme;
    const keyVal = $("#setup-gemini-key").value.trim();
    if (keyVal) {
      const submitBtn = $("#setup-form button[type='submit']");
      const ok = await verifyGeminiKeyBeforeSave(
        keyVal,
        $("#setup-gemini-error"),
        submitBtn,
        submitBtn?.textContent || "Enter My Wardrobe"
      );
      if (!ok) {
        $("#setup-gemini-key")?.focus();
        return;
      }
      state.settings.gemini_api_key = keyVal;
    }
    state.settings.setup_completed = true;

    if (chosenStorage === "local") {
      if (state.gdrive) {
        state.gdrive.disconnect();
        state.gdrive = null;
      }
      state.storageMode = "local";
      localStorage.setItem("tanuki_last_storage_mode", "local");
    } else {
      state.storageMode = "gdrive";
      localStorage.setItem("tanuki_last_storage_mode", "gdrive");
    }

    applyAppearanceSettings();
    if ($("#setup-starter").checked && state.wardrobe.length === 0) {
      await addStarterBundle();
    } else {
      await persistAll();
    }
    await enterApp();
    toast("Setup complete! Welcome to Tanuki Wardrobe.");
  });

  $("#connect-gdrive-btn").addEventListener("click", async () => {
    const errEl = $("#gdrive-error");
    errEl.classList.add("hidden");
    const btn = $("#connect-gdrive-btn");
    btn.disabled = true;
    btn.textContent = "Connecting to Google...";
    try {
      const cid = state.serverConfig.google_client_id || "";
      await enterGoogleDriveStorage(cid);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Sign In with Google (Gmail)";
    }
  });

  // Navigation (delegated for dynamic jump buttons & explore sub-tabs)
  document.body.addEventListener("click", (e) => {
    const jump = e.target.closest("[data-view-jump]");
    if (jump) {
      switchView(jump.dataset.viewJump);
      return;
    }
    const subtab = e.target.closest("[data-explore-subview]");
    if (subtab) {
      switchView(subtab.dataset.exploreSubview);
    }
  });
  $("#mobile-more-btn")?.addEventListener("click", () => {
    const sheet = $("#mobile-more-sheet");
    if (sheet && !sheet.classList.contains("hidden")) {
      closeMobileMoreSheet();
    } else {
      openMobileMoreSheet();
    }
  });
  $("#mobile-more-backdrop")?.addEventListener("click", closeMobileMoreSheet);
  $("#mobile-more-close-btn")?.addEventListener("click", closeMobileMoreSheet);
  $$(".side-nav .nav-btn").forEach((btn) => {
    const lbl = btn.querySelector("span")?.textContent?.trim();
    if (lbl && !btn.title) btn.title = lbl;
  });

  function applySidebarCollapsed(collapsed) {
    const shell = $("#app-shell");
    const toggleBtn = $("#sidebar-toggle-btn");
    if (!shell) return;
    shell.classList.toggle("sidebar-collapsed", Boolean(collapsed));
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
      toggleBtn.title = collapsed ? "Expand sidebar" : "Minimize sidebar";
      toggleBtn.setAttribute("aria-label", collapsed ? "Expand sidebar" : "Minimize sidebar");
    }
  }

  applySidebarCollapsed(getLegacyPref(localStorage, "tanuki_sidebar_collapsed") === "true");
  $("#sidebar-toggle-btn")?.addEventListener("click", () => {
    const next = !$("#app-shell")?.classList.contains("sidebar-collapsed");
    localStorage.setItem("tanuki_sidebar_collapsed", next ? "true" : "false");
    applySidebarCollapsed(next);
  });

  $$("[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // Wardrobe filters
  let searchTimer = null;
  $("#wardrobe-search").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderWardrobe, 140);
  });
  $("#open-filters-btn").addEventListener("click", () => {
    $("#filter-modal").classList.remove("hidden");
  });

  $("#reset-filters-btn").addEventListener("click", () => {
    state.catFilter = "all";
    state.subcatFilter = "all";
    state.brandFilter = "all";
    state.seasonFilter = "all";
    state.weatherFilter = "all";
    state.colorFilters = [];
    state.sortBy = "date";
    state.sortDir = "desc";
    $("#wardrobe-subcat").value = "all";
    if ($("#wardrobe-brand")) $("#wardrobe-brand").value = "all";
    $("#wardrobe-season").value = "all";
    $("#wardrobe-weather").value = "all";
    syncWardrobeSortUI();
    $$("#category-chips .chip").forEach((c) => c.classList.toggle("active", c.dataset.cat === "all"));
    renderWardrobe();
  });

  $("#wardrobe-subcat").addEventListener("change", (e) => {
    state.subcatFilter = e.target.value;
    renderWardrobe();
  });
  $("#wardrobe-brand")?.addEventListener("change", (e) => {
    state.brandFilter = e.target.value;
    renderWardrobe();
  });
  $("#wardrobe-season").addEventListener("change", (e) => {
    state.seasonFilter = e.target.value;
    renderWardrobe();
  });
  $("#wardrobe-weather").addEventListener("change", (e) => {
    state.weatherFilter = e.target.value;
    renderWardrobe();
  });
  $("#wardrobe-color-filters")?.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-filter-color]");
    if (!chip) return;
    const key = String(chip.dataset.filterColor || "").trim().toLowerCase();
    if (!key) return;
    const current = Array.isArray(state.colorFilters) ? [...state.colorFilters] : [];
    const existingIdx = current.findIndex((c) => String(c).toLowerCase() === key);
    if (existingIdx >= 0) {
      current.splice(existingIdx, 1);
    } else {
      current.push(key);
    }
    state.colorFilters = current;
    renderWardrobe();
  });
  $("#clear-color-filters-btn")?.addEventListener("click", () => {
    state.colorFilters = [];
    renderWardrobe();
  });
  $("#wardrobe-sort-bar")?.addEventListener("change", (e) => {
    state.sortBy = e.target.value;
    state.sortDir = getDefaultSortDir(state.sortBy);
    syncWardrobeSortUI();
    renderWardrobe();
  });
  const toggleSortDirection = () => {
    state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
    syncWardrobeSortUI();
    renderWardrobe();
  };
  $("#wardrobe-sort-dir-btn")?.addEventListener("click", toggleSortDirection);
  $("#wardrobe-view-toggle")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-wardrobe-view]");
    if (!btn) return;
    state.wardrobeViewMode = btn.dataset.wardrobeView === "list" ? "list" : "grid";
    localStorage.setItem("tanuki_wardrobe_view_mode", state.wardrobeViewMode);
    renderWardrobe();
  });
  $("#category-chips").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-cat]");
    if (!chip) return;
    state.catFilter = chip.dataset.cat;
    state.subcatFilter = "all";
    $$("#category-chips .chip").forEach((c) => c.classList.toggle("active", c === chip));
    renderWardrobe();
  });


  // Open garment modal, toggle front/back side, or toggle bulk selection
  $("#wardrobe-grid").addEventListener("click", (e) => {
    const sideBtn = e.target.closest("[data-toggle-side]");
    if (sideBtn) {
      e.stopPropagation();
      const id = sideBtn.dataset.toggleSide;
      const item = state.wardrobe.find((i) => i.id === id);
      if (!item || !item.back_image_data) return;
      if (!state.wardrobeBackViewIds) state.wardrobeBackViewIds = new Set();
      const showBack = !state.wardrobeBackViewIds.has(id);
      if (showBack) state.wardrobeBackViewIds.add(id);
      else state.wardrobeBackViewIds.delete(id);

      const card = sideBtn.closest(".garment-card");
      const img = card?.querySelector(".garment-media img");
      if (img) {
        img.src = showBack ? item.back_image_data : item.image_data;
        img.alt = `${item.name}${showBack ? " (Back)" : ""}`;
      }
      sideBtn.classList.toggle("is-back", showBack);
      sideBtn.setAttribute("aria-pressed", String(showBack));
      sideBtn.setAttribute("aria-label", `Show ${showBack ? "front" : "back"} photo of ${item.name}`);
      sideBtn.title = showBack ? "Showing back — click for front" : "Showing front — click for back";
      sideBtn.textContent = "F/B";
      return;
    }
    const card = e.target.closest("[data-item-id]");
    if (!card) return;
    const id = card.dataset.itemId;
    if (state.wardrobeSelectMode) {
      if (!state.selectedWardrobeIds) state.selectedWardrobeIds = new Set();
      if (state.selectedWardrobeIds.has(id)) {
        state.selectedWardrobeIds.delete(id);
      } else {
        state.selectedWardrobeIds.add(id);
      }
      renderWardrobe();
      return;
    }
    openItemModal(id, {
      navIds: getFilteredWardrobe().map((i) => i.id),
      navLabel: "Wardrobe",
    });
  });

  $("#wardrobe-grid").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest("button")) return;
    const card = e.target.closest("[data-item-id]");
    if (!card) return;
    e.preventDefault();
    card.click();
  });

  const closeWardrobeMoreMenu = () => {
    const menu = $("#wardrobe-more-menu");
    if (menu && menu.open) menu.open = false;
  };

  document.addEventListener("click", (e) => {
    const menu = $("#wardrobe-more-menu");
    if (menu && menu.open && !menu.contains(e.target)) {
      menu.open = false;
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeWardrobeMoreMenu();
  });

  $("#wardrobe-select-mode-btn")?.addEventListener("click", () => {
    closeWardrobeMoreMenu();
    state.wardrobeSelectMode = !state.wardrobeSelectMode;
    if (!state.wardrobeSelectMode) {
      state.selectedWardrobeIds = new Set();
    } else if (!state.selectedWardrobeIds) {
      state.selectedWardrobeIds = new Set();
    }
    renderWardrobe();
  });

  $("#wardrobe-select-all-btn")?.addEventListener("click", () => {
    if (!state.selectedWardrobeIds) state.selectedWardrobeIds = new Set();
    getFilteredWardrobe().forEach((it) => state.selectedWardrobeIds.add(it.id));
    renderWardrobe();
  });

  $("#wardrobe-clear-sel-btn")?.addEventListener("click", () => {
    state.selectedWardrobeIds = new Set();
    renderWardrobe();
  });

  async function rescanWardrobeItems(targetItems) {
    if (!state.wardrobe.length) {
      toast("Add at least one piece before rescanning.", true);
      return;
    }
    if (!targetItems.length) {
      toast("No pieces selected to rescan.", true);
      return;
    }
    const hadUserKey = isGeminiAiActive();
    const prog = $("#wardrobe-rescan-progress");
    const progText = $("#wardrobe-rescan-text");
    const progPct = $("#wardrobe-rescan-pct");
    const progFill = $("#wardrobe-rescan-fill");
    const rescanAllBtn = $("#wardrobe-rescan-all-btn");
    const rescanSelBtn = $("#wardrobe-bulk-rescan-btn");
    const rescanStaleBtn = $("#wardrobe-rescan-stale-btn");
    if (rescanAllBtn) rescanAllBtn.disabled = true;
    if (rescanSelBtn) rescanSelBtn.disabled = true;
    if (rescanStaleBtn) rescanStaleBtn.disabled = true;
    prog?.classList.remove("hidden");

    const total = targetItems.length;
    let done = 0;
    let updatedCount = 0;
    let quotaHit = false;
    const subcatMap = getAllSubcategoriesMap();
    const updateProg = () => {
      const pct = Math.round((done / total) * 100);
      if (progText) progText.textContent = `${hadUserKey ? "AI rescanning" : "Local rescanning"} ${done} of ${total} ${total === 1 ? "piece" : "pieces"}...`;
      if (progPct) progPct.textContent = `${pct}%`;
      if (progFill) progFill.style.width = `${pct}%`;
    };
    updateProg();

    let cursor = 0;
    const concurrency = Math.min(3, total);
    const byId = new Map(state.wardrobe.map((i) => [i.id, i]));

    const worker = async () => {
      while (cursor < total) {
        const item = targetItems[cursor++];
        try {
          const isRasterFront = (item.image_data || "").startsWith("data:image/") && !item.image_data.startsWith("data:image/svg");
          const isRasterBack = (item.back_image_data || "").startsWith("data:image/") && !item.back_image_data.startsWith("data:image/svg");
          const [scanFront, scanBack] = await Promise.all([
            isRasterFront ? shrinkDataUrlForScan(item.image_data) : Promise.resolve(""),
            isRasterBack ? shrinkDataUrlForScan(item.back_image_data) : Promise.resolve(""),
          ]);
          const colors = normalizeItemColors(item);
          const useKey = hadUserKey && !quotaHit;
          const res = await api("/api/analyze", {
            method: "POST",
            body: JSON.stringify({
              image_data: scanFront,
              back_image_data: scanBack,
              filename: item.name,
              hint: item.name,
              dominant_hex: colors[0]?.hex || item.primary_hex,
              extracted_hexes: colors.map((c) => c.hex),
              existing_subcategories: subcatMap,
              ...(useKey ? getAiPayload() : {}),
            }),
          });
          const a = res.analysis || {};
          if (res.quota) applyQuotaUpdate(res.quota);
          if (a.quota_exceeded || a.free_tier_exhausted || (a.ai_warning && /quota|rate limit|429|resource_exhausted/i.test(a.ai_warning))) {
            quotaHit = true;
          }
          if (a.quality_ok !== false) {
            const newColors = normalizeItemColors(a);
            const nextCat = a.category || item.category;
            const validRoles = new Set(["base", "midlayer", "both", "solo"]);
            const aiRole = String(a.layer_role || "").trim().toLowerCase();
            const existingRole = String(item.layer_role || "").trim().toLowerCase();
            let nextLayerRole = "";
            if (nextCat === "tops") {
              if (validRoles.has(aiRole)) {
                nextLayerRole = aiRole;
              } else if (typeof a.is_base_layer === "boolean") {
                nextLayerRole = a.is_base_layer ? "base" : "midlayer";
              } else if (validRoles.has(existingRole)) {
                nextLayerRole = existingRole;
              } else {
                nextLayerRole = inferTopLayerRole({ ...item, ...a, category: nextCat });
              }
            }
            const merged = upgradeWardrobeItem(
              {
                ...item,
                name: a.name || item.name,
                brand: a.brand || item.brand || "",
                category: nextCat,
                subcategory: a.subcategory || item.subcategory,
                colors: newColors,
                primary_hex: newColors[0]?.hex || item.primary_hex,
                primary_color: newColors[0]?.name || item.primary_color,
                pattern: a.pattern || item.pattern,
                fabric: a.fabric || item.fabric,
                fit: a.fit || item.fit,
                layer_role: nextLayerRole,
                formality: Number(a.formality) || item.formality,
                seasons: Array.isArray(a.seasons) && a.seasons.length ? a.seasons : item.seasons,
                temp_min_f: Number.isFinite(Number(a.temp_min_f)) ? Number(a.temp_min_f) : item.temp_min_f,
                temp_max_f: Number.isFinite(Number(a.temp_max_f)) ? Number(a.temp_max_f) : item.temp_max_f,
                weather_tags: Array.isArray(a.weather_tags) ? a.weather_tags : item.weather_tags,
                style_tags: Array.isArray(a.style_tags) ? a.style_tags : item.style_tags,
                notes: a.notes || item.notes,
                ai_source: a.ai_source || item.ai_source,
                manually_edited: false,
                updated_at: new Date().toISOString(),
              },
              true
            );
            if (nextLayerRole || nextCat !== "tops") {
              delete merged.is_base_layer;
            }
            byId.set(item.id, merged);
            updatedCount += 1;
          }
        } catch {
          // Keep existing item on failure
        } finally {
          done += 1;
          updateProg();
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, worker));
      state.wardrobe = state.wardrobe.map((i) => byId.get(i.id) || i);
      state.wardrobeSelectMode = false;
      state.selectedWardrobeIds = new Set();
      await persistAll();
      renderWardrobe();
      renderStats();
      toast(
        quotaHit
          ? `Rescanned ${updatedCount} pieces (Gemini quota reached mid-batch; remaining used Local Smart Scan).`
          : `Rescanned ${updatedCount} ${updatedCount === 1 ? "piece" : "pieces"} (${hadUserKey ? "AI" : "Basic Scan"})!`
      );
    } finally {
      prog?.classList.add("hidden");
      if (rescanAllBtn) rescanAllBtn.disabled = state.wardrobe.length === 0;
      if (rescanStaleBtn) {
        const remainingStale = summarizeStaleWardrobe(state.wardrobe, {
          currentMetadataVersion: CURRENT_METADATA_VERSION,
          currentSchemaVersion: CURRENT_SCHEMA_VERSION,
        }).staleCount;
        rescanStaleBtn.disabled = remainingStale === 0;
      }
    }
  }

  const TOP_ROLE_OPTIONS = [
    { value: "base", label: "Base" },
    { value: "midlayer", label: "Layer (Midlayer)" },
    { value: "both", label: "Both" },
    { value: "solo", label: "Solo Only" },
  ];
  const TOP_ROLE_LABEL_MAP = {
    base: "Base",
    midlayer: "Layer",
    both: "Both",
    solo: "Solo",
  };
  let updateModalState = null;

  /**
   * Formats metadata freshness reasons for a wardrobe item in the reusable update/rescan modal.
   * @param {Object} item - Wardrobe item to assess.
   * @returns {string} Concise human-readable reason string.
   */
  function describeItemRescanReason(item) {
    const assessment = assessItemMetadataFreshness(item, {
      currentMetadataVersion: CURRENT_METADATA_VERSION,
      currentSchemaVersion: CURRENT_SCHEMA_VERSION,
    });
    const parts = [];
    if (assessment.reasons.includes("older_metadata_version")) {
      parts.push(`Meta v${assessment.itemMetadataVersion || 1} → v${assessment.currentMetadataVersion}`);
    }
    if (assessment.reasons.includes("older_schema_version")) {
      parts.push("Older schema");
    }
    if (assessment.missingFields.length) {
      const fields = assessment.missingFields.map((f) => String(f || "").replace(/_/g, " "));
      parts.push(`Missing: ${fields.join(", ")}`);
    }
    if (item?.category === "tops" && !["base", "midlayer", "both", "solo"].includes(String(item.layer_role || "").toLowerCase())) {
      parts.push("Needs Top Role");
    }
    return parts.length ? parts.join(" · ") : "Refresh all metadata";
  }

  /**
   * Renders the summary banner, filter pills, item rows, and Apply button state inside `#wardrobe-update-modal`.
   * @returns {void}
   */
  function renderWardrobeUpdateModal() {
    if (!updateModalState) return;
    const summaryEl = $("#wardrobe-update-summary");
    const filtersEl = $("#wardrobe-update-filters");
    const listEl = $("#wardrobe-update-list");
    const confirmCheck = $("#wardrobe-update-confirm-check");
    const applyBtn = $("#wardrobe-update-apply-btn");
    const confirmed = Boolean(confirmCheck?.checked);

    if (updateModalState.mode === "base_tops") {
      const { items, roleById, initialRoleById, hasLegacyById, filter } = updateModalState;
      const counts = { base: 0, midlayer: 0, both: 0, solo: 0 };
      let changeCount = 0;
      for (const it of items) {
        const role = roleById.get(it.id) || inferTopLayerRole(it) || "solo";
        if (Object.prototype.hasOwnProperty.call(counts, role)) counts[role] += 1;
        if (initialRoleById.get(it.id) !== role || hasLegacyById.get(it.id)) {
          changeCount += 1;
        }
      }
      if (summaryEl) {
        summaryEl.innerHTML =
          `<strong>${counts.base}</strong> Base · <strong>${counts.midlayer}</strong> Layer · ` +
          `<strong>${counts.both}</strong> Both · <strong>${counts.solo}</strong> Solo · ` +
          `<strong>${changeCount}</strong> will update`;
      }
      if (filtersEl) {
        filtersEl.classList.remove("hidden");
        const pills = [
          { key: "all", label: `All (${items.length})` },
          { key: "base", label: `Base (${counts.base})` },
          { key: "midlayer", label: `Layer (${counts.midlayer})` },
          { key: "both", label: `Both (${counts.both})` },
          { key: "solo", label: `Solo (${counts.solo})` },
        ];
        filtersEl.innerHTML = pills
          .map(
            (p) =>
              `<button type="button" class="pill${filter === p.key ? " active" : ""}" data-update-filter="${p.key}" aria-pressed="${filter === p.key ? "true" : "false"}">${esc(p.label)}</button>`
          )
          .join("");
      }
      const visible = items.filter((it) => {
        if (filter === "all") return true;
        return (roleById.get(it.id) || inferTopLayerRole(it) || "solo") === filter;
      });
      if (listEl) {
        listEl.innerHTML = visible.length
          ? visible
              .map((it) => {
                const role = roleById.get(it.id) || inferTopLayerRole(it) || "solo";
                const prevExplicit = initialRoleById.get(it.id);
                const changed = prevExplicit !== role || hasLegacyById.get(it.id);
                const badgeText = changed
                  ? `Will set → ${TOP_ROLE_LABEL_MAP[role] || role}`
                  : "Unchanged";
                const roleCls = role === "base" ? "is-base" : "is-layer";
                const badgeCls = `wardrobe-update-badge ${roleCls}${changed ? " is-change" : ""}`;
                const subText = [it.subcategory || "Top", it.primary_color || ""].filter(Boolean).join(" · ");
                const optionsHtml = TOP_ROLE_OPTIONS.map(
                  (opt) => `<option value="${opt.value}"${opt.value === role ? " selected" : ""}>${esc(opt.label)}</option>`
                ).join("");
                return `
                  <div class="wardrobe-update-row" role="listitem">
                    <img class="wardrobe-update-thumb" src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="" loading="lazy" />
                    <div class="wardrobe-update-meta">
                      <strong>${esc(it.name || "Untitled Top")}</strong>
                      <small class="muted">${esc(subText)}</small>
                    </div>
                    <select class="wardrobe-update-role-select" data-update-role-id="${esc(it.id)}" aria-label="Top role for ${esc(it.name || "Untitled Top")}">
                      ${optionsHtml}
                    </select>
                    <span class="${badgeCls}">${esc(badgeText)}</span>
                  </div>
                `;
              })
              .join("")
          : `<p class="muted" style="padding:14px;margin:0;text-align:center;">No tops match this filter.</p>`;
      }
      if (applyBtn) {
        applyBtn.textContent = changeCount
          ? `Apply Top Roles (${changeCount} ${changeCount === 1 ? "Change" : "Changes"})`
          : `Save Review (${items.length} ${items.length === 1 ? "Top" : "Tops"})`;
        applyBtn.disabled = !confirmed;
      }
      return;
    }

    // mode === "rescan"
    const { items, checkedById } = updateModalState;
    const selectedCount = items.filter((it) => Boolean(checkedById.get(it.id))).length;
    if (summaryEl) {
      summaryEl.innerHTML = `<strong>Updates:</strong> ${esc(METADATA_VERSION_SUMMARY)}, and Tops layering roles (Base / Layer / Both / Solo). <strong>${selectedCount} of ${items.length}</strong> selected.`;
    }
    if (filtersEl) {
      filtersEl.classList.add("hidden");
      filtersEl.innerHTML = "";
    }
    if (listEl) {
      listEl.innerHTML = items.length
        ? items
            .map((it) => {
              const checked = Boolean(checkedById.get(it.id));
              const subText = [it.category || "", it.subcategory || ""].filter(Boolean).join(" · ");
              const reason = describeItemRescanReason(it);
              return `
                <label class="wardrobe-update-row" role="listitem">
                  <input type="checkbox" class="wardrobe-update-check" data-update-item-id="${esc(it.id)}"${checked ? " checked" : ""} />
                  <img class="wardrobe-update-thumb" src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="" loading="lazy" />
                  <div class="wardrobe-update-meta">
                    <strong>${esc(it.name || "Untitled Piece")}</strong>
                    <small class="muted">${esc(subText)}${reason ? ` — ${esc(reason)}` : ""}</small>
                  </div>
                  <span class="wardrobe-update-badge${checked ? " is-change" : ""}">${checked ? "Included" : "Skipped"}</span>
                </label>
              `;
            })
            .join("")
        : `<p class="muted" style="padding:14px;margin:0;text-align:center;">No pieces to rescan.</p>`;
    }
    if (applyBtn) {
      applyBtn.textContent = `Rescan ${selectedCount} ${selectedCount === 1 ? "Piece" : "Pieces"}`;
      applyBtn.disabled = !confirmed || selectedCount < 1;
    }
  }

  /**
   * Opens the reusable `#wardrobe-update-modal` for either manual Top Role review (`base_tops`) or rescan confirmation.
   * @param {Object} options - Modal configuration options.
   * @param {"base_tops"|"rescan"} options.mode - Review mode to display.
   * @param {Array<Object>} [options.items] - Candidate items for `rescan` mode.
   * @param {string} [options.title] - Optional custom dialog title.
   * @param {string} [options.subtitle] - Optional custom dialog subtitle.
   * @param {string} [options.confirmLabel] - Optional confirmation checkbox text.
   * @returns {void}
   */
  function openWardrobeUpdateModal(options = {}) {
    const mode = options.mode === "base_tops" ? "base_tops" : "rescan";
    const titleEl = $("#wardrobe-update-title");
    const subtitleEl = $("#wardrobe-update-subtitle");
    const confirmCheck = $("#wardrobe-update-confirm-check");
    const confirmLabel = $("#wardrobe-update-confirm-label");

    if (mode === "base_tops") {
      const tops = (state.wardrobe || []).filter((it) => it && it.category === "tops");
      if (!tops.length) {
        toast("Add at least one top first to review Top Roles.", true);
        return;
      }
      const validRoles = new Set(["base", "midlayer", "both", "solo"]);
      const roleById = new Map(tops.map((it) => [it.id, inferTopLayerRole(it) || "solo"]));
      const initialRoleById = new Map(
        tops.map((it) => {
          const r = String(it.layer_role || "").trim().toLowerCase();
          return [it.id, validRoles.has(r) ? r : ""];
        })
      );
      const hasLegacyById = new Map(tops.map((it) => [it.id, Object.prototype.hasOwnProperty.call(it, "is_base_layer")]));
      updateModalState = {
        mode: "base_tops",
        items: tops,
        roleById,
        initialRoleById,
        hasLegacyById,
        filter: "all",
      };
      if (titleEl) titleEl.textContent = options.title || "Review Top Roles (Base / Layer / Both / Solo)";
      if (subtitleEl) {
        subtitleEl.textContent =
          options.subtitle ||
          "Only Tops have a layering role. Base is worn against skin (tee, long sleeve, tank); Layer (Midlayer) goes over a base (sweater, hoodie, jacket); Both works either way (button-up, flannel, turtleneck); Solo Only is worn alone.";
      }
      if (confirmLabel) {
        confirmLabel.textContent =
          options.confirmLabel ||
          "I manually reviewed the Top Roles above and confirm saving them.";
      }
    } else {
      const candidates = Array.isArray(options.items) ? options.items.filter(Boolean) : [];
      if (!state.wardrobe.length) {
        toast("Add at least one piece before rescanning.", true);
        return;
      }
      if (!candidates.length) {
        toast("No pieces selected to rescan.", true);
        return;
      }
      const hadUserKey = isGeminiAiActive();
      updateModalState = {
        mode: "rescan",
        items: candidates,
        checkedById: new Map(candidates.map((it) => [it.id, true])),
        filter: "all",
      };
      if (titleEl) {
        titleEl.textContent =
          options.title || (hadUserKey ? "Review AI Wardrobe Rescan" : "Review Basic Scan Rescan");
      }
      if (subtitleEl) {
        subtitleEl.textContent =
          options.subtitle ||
          `Selected pieces will be re-analyzed using ${hadUserKey ? "AI" : "Basic Scan"} from their existing photos to refresh metadata fields.`;
      }
      if (confirmLabel) {
        confirmLabel.textContent =
          options.confirmLabel ||
          "I manually reviewed the items above and confirm rescanning them.";
      }
    }

    if (confirmCheck) confirmCheck.checked = false;
    renderWardrobeUpdateModal();
    openModal("wardrobe-update-modal");
  }

  $("#wardrobe-update-filters")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-update-filter]");
    if (!btn || !updateModalState) return;
    updateModalState.filter = btn.dataset.updateFilter || "all";
    renderWardrobeUpdateModal();
  });

  $("#wardrobe-update-list")?.addEventListener("change", (e) => {
    if (!updateModalState) return;
    const roleSel = e.target.closest("[data-update-role-id]");
    if (roleSel && updateModalState.mode === "base_tops") {
      const id = roleSel.dataset.updateRoleId;
      if (id) {
        updateModalState.roleById.set(id, roleSel.value);
        renderWardrobeUpdateModal();
      }
      return;
    }
    const cb = e.target.closest("[data-update-item-id]");
    if (cb && updateModalState.mode === "rescan") {
      const id = cb.dataset.updateItemId;
      if (id) {
        updateModalState.checkedById.set(id, Boolean(cb.checked));
        renderWardrobeUpdateModal();
      }
    }
  });

  $("#wardrobe-update-confirm-check")?.addEventListener("change", () => {
    renderWardrobeUpdateModal();
  });

  $("#wardrobe-update-apply-btn")?.addEventListener("click", async () => {
    if (!updateModalState) return;
    const confirmCheck = $("#wardrobe-update-confirm-check");
    if (!confirmCheck?.checked) return;

    if (updateModalState.mode === "base_tops") {
      const { items, roleById, initialRoleById, hasLegacyById } = updateModalState;
      const applyBtn = $("#wardrobe-update-apply-btn");
      if (applyBtn) applyBtn.disabled = true;
      const now = new Date().toISOString();
      let updatedCount = 0;
      const counts = { base: 0, midlayer: 0, both: 0, solo: 0 };
      const topIds = new Set(items.map((it) => it.id));
      state.wardrobe = state.wardrobe.map((it) => {
        if (!it || !topIds.has(it.id)) return it;
        const nextRole = roleById.get(it.id) || inferTopLayerRole(it) || "solo";
        if (Object.prototype.hasOwnProperty.call(counts, nextRole)) counts[nextRole] += 1;
        if (initialRoleById.get(it.id) !== nextRole || hasLegacyById.get(it.id)) {
          updatedCount += 1;
        }
        const nextItem = {
          ...it,
          layer_role: nextRole,
          updated_at: now,
        };
        delete nextItem.is_base_layer;
        return nextItem;
      });
      try {
        await persistAll();
        updateModalState = null;
        closeModal("wardrobe-update-modal");
        renderWardrobe();
        renderStats();
        toast(
          updatedCount > 0
            ? `Updated ${updatedCount} ${updatedCount === 1 ? "top" : "tops"} (${counts.base} Base, ${counts.midlayer} Layer, ${counts.both} Both, ${counts.solo} Solo).`
            : `Saved Top Role review for ${items.length} ${items.length === 1 ? "top" : "tops"}.`
        );
      } catch (err) {
        toast(err?.message || "Could not save Top Role settings.", true);
        if (applyBtn) applyBtn.disabled = false;
      }
      return;
    }

    const selectedItems = updateModalState.items.filter((it) =>
      Boolean(updateModalState.checkedById.get(it.id))
    );
    if (!selectedItems.length) {
      toast("Select at least one piece to rescan.", true);
      return;
    }
    updateModalState = null;
    closeModal("wardrobe-update-modal");
    await rescanWardrobeItems(selectedItems);
  });

  $("#wardrobe-review-base-tops-btn")?.addEventListener("click", () => {
    openWardrobeUpdateModal({ mode: "base_tops" });
  });

  $("#wardrobe-more-base-tops-btn")?.addEventListener("click", () => {
    closeWardrobeMoreMenu();
    openWardrobeUpdateModal({ mode: "base_tops" });
  });

  $("#wardrobe-base-tops-dismiss-btn")?.addEventListener("click", () => {
    try {
      sessionStorage.setItem("tanuki_base_tops_prompt_dismissed", "1");
    } catch {
      // ignore storage errors
    }
    $("#wardrobe-base-tops-banner")?.classList.add("hidden");
  });

  $("#wardrobe-rescan-all-btn")?.addEventListener("click", () => {
    closeWardrobeMoreMenu();
    openWardrobeUpdateModal({
      mode: "rescan",
      items: [...state.wardrobe],
      title: "Review Full Wardrobe Rescan",
    });
  });

  $("#wardrobe-rescan-stale-btn")?.addEventListener("click", () => {
    const staleItems = summarizeStaleWardrobe(state.wardrobe, {
      currentMetadataVersion: CURRENT_METADATA_VERSION,
      currentSchemaVersion: CURRENT_SCHEMA_VERSION,
    }).staleItems;
    openWardrobeUpdateModal({
      mode: "rescan",
      items: staleItems,
      title: "Review Stale Pieces Rescan",
    });
  });

  $("#wardrobe-select-stale-btn")?.addEventListener("click", () => {
    const { staleIds } = summarizeStaleWardrobe(state.wardrobe, {
      currentMetadataVersion: CURRENT_METADATA_VERSION,
      currentSchemaVersion: CURRENT_SCHEMA_VERSION,
    });
    const idSet = new Set(staleIds);
    if (!idSet.size) {
      renderWardrobe();
      return;
    }
    state.wardrobeSelectMode = true;
    state.selectedWardrobeIds = idSet;
    renderWardrobe();
    $("#wardrobe-bulk-bar")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  $("#wardrobe-bulk-rescan-btn")?.addEventListener("click", () => {
    const idSet = state.selectedWardrobeIds || new Set();
    const selected = state.wardrobe.filter((i) => idSet.has(i.id));
    openWardrobeUpdateModal({
      mode: "rescan",
      items: selected,
      title: "Review Selected Pieces Rescan",
    });
  });

  $("#wardrobe-bulk-cancel-btn")?.addEventListener("click", () => {
    state.wardrobeSelectMode = false;
    state.selectedWardrobeIds = new Set();
    renderWardrobe();
  });

  function syncBulkDeleteConfirmLabel(impact) {
    const btn = $("#bulk-delete-confirm-btn");
    if (!btn || !impact) return;
    const itemWord = impact.deleteCount === 1 ? "Piece" : "Pieces";
    if (impact.affectedOutfitCount === 0) {
      btn.textContent = `Delete ${impact.deleteCount} ${itemWord}`;
      return;
    }
    const mode = document.querySelector('input[name="bulk-delete-outfit-mode"]:checked')?.value || "delete_affected";
    if (mode === "keep_updated") {
      btn.textContent =
        impact.emptiedOutfitCount > 0
          ? `Delete ${impact.deleteCount} ${itemWord} & Remove ${impact.emptiedOutfitCount} Empty`
          : `Delete ${impact.deleteCount} ${itemWord} & Update Outfits`;
    } else {
      const outfitWord = impact.affectedOutfitCount === 1 ? "Outfit" : "Outfits";
      btn.textContent = `Delete ${impact.deleteCount} ${itemWord} & ${impact.affectedOutfitCount} ${outfitWord}`;
    }
  }

  function openBulkDeleteModal() {
    const ids = state.selectedWardrobeIds ? Array.from(state.selectedWardrobeIds) : [];
    const impact = computeBatchDeleteImpact(ids, state.wardrobe, state.outfits, state.calendarLogs);
    if (!impact.deleteCount) return;

    state.pendingBulkDeleteImpact = impact;

    if ($("#bulk-delete-item-count")) {
      $("#bulk-delete-item-count").textContent = String(impact.deleteCount);
    }
    const outfitCountEl = $("#bulk-delete-outfit-count");
    if (outfitCountEl) {
      outfitCountEl.textContent = String(impact.affectedOutfitCount);
      outfitCountEl.classList.toggle("has-impact", impact.affectedOutfitCount > 0);
    }

    const previewEl = $("#bulk-delete-items-preview");
    if (previewEl) {
      const shown = impact.selectedItems.slice(0, 6);
      const extra = impact.deleteCount - shown.length;
      previewEl.innerHTML =
        shown
          .map(
            (it) =>
              `<span class="bulk-delete-item-chip"><img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="" /><span>${esc(it.name || "Untitled Piece")}</span></span>`
          )
          .join("") + (extra > 0 ? `<span class="bulk-delete-item-more">+${extra} more</span>` : "");
    }

    const safeNote = $("#bulk-delete-safe-note");
    const outfitsSection = $("#bulk-delete-outfits-section");
    if (impact.affectedOutfitCount === 0) {
      safeNote?.classList.remove("hidden");
      outfitsSection?.classList.add("hidden");
    } else {
      safeNote?.classList.add("hidden");
      outfitsSection?.classList.remove("hidden");

      const subEl = $("#bulk-delete-outfits-sub");
      if (subEl) {
        const parts = [`${impact.affectedOutfitCount} saved ${impact.affectedOutfitCount === 1 ? "look" : "looks"}`];
        if (impact.emptiedOutfitCount > 0) {
          parts.push(`${impact.emptiedOutfitCount} would have 0 pieces left`);
        }
        subEl.textContent = parts.join(" · ");
      }

      const listEl = $("#bulk-delete-outfits-list");
      if (listEl) {
        listEl.innerHTML = impact.affectedOutfits
          .map(
            (o) =>
              `<li class="bulk-delete-outfit-row">` +
              `<span class="bulk-delete-outfit-name">${esc(o.name)}</span>` +
              `<span class="bulk-delete-outfit-meta${o.willBeEmpty ? " is-empty-warn" : ""}">${
                o.willBeEmpty
                  ? "All pieces removed"
                  : `${o.removedCount} of ${o.totalPieces} ${o.totalPieces === 1 ? "piece" : "pieces"} removed`
              }</span>` +
              `</li>`
          )
          .join("");
      }

      const delRadio = $("#bulk-delete-mode-delete");
      if (delRadio) delRadio.checked = true;

      const delLabel = $("#bulk-delete-mode-delete-label");
      if (delLabel) {
        delLabel.textContent = `Also delete ${impact.affectedOutfitCount === 1 ? "the 1 affected saved outfit" : `all ${impact.affectedOutfitCount} affected saved outfits`}`;
      }
      const updLabel = $("#bulk-delete-mode-update-label");
      if (updLabel) {
        updLabel.textContent =
          impact.updatedOutfitCount > 0
            ? `Keep ${impact.updatedOutfitCount} updated ${impact.updatedOutfitCount === 1 ? "outfit" : "outfits"} & remove only deleted pieces`
            : "Remove only deleted pieces (all affected outfits become empty)";
      }
      const updHint = $("#bulk-delete-mode-update-hint");
      if (updHint) {
        updHint.textContent =
          impact.emptiedOutfitCount > 0
            ? `${impact.emptiedOutfitCount} saved ${impact.emptiedOutfitCount === 1 ? "outfit" : "outfits"} left with 0 pieces will be removed automatically.`
            : "No affected saved outfit will be left empty.";
      }
    }

    const calNote = $("#bulk-delete-calendar-note");
    if (calNote) {
      if (impact.affectedCalendarCount > 0) {
        calNote.classList.remove("hidden");
        calNote.textContent = `${impact.affectedCalendarCount} past Outfit Calendar ${impact.affectedCalendarCount === 1 ? "entry mentions" : "entries mention"} these pieces — your calendar wear history will be kept intact.`;
      } else {
        calNote.classList.add("hidden");
        calNote.textContent = "";
      }
    }

    syncBulkDeleteConfirmLabel(impact);
    const confirmBtn = $("#bulk-delete-confirm-btn");
    if (confirmBtn) confirmBtn.disabled = false;
    $("#bulk-delete-modal")?.classList.remove("hidden");
  }

  $$('input[name="bulk-delete-outfit-mode"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      syncBulkDeleteConfirmLabel(state.pendingBulkDeleteImpact);
    });
  });

  $("#wardrobe-bulk-delete-btn")?.addEventListener("click", () => {
    openBulkDeleteModal();
  });

  $("#bulk-delete-confirm-btn")?.addEventListener("click", async () => {
    const btn = $("#bulk-delete-confirm-btn");
    const ids = state.pendingBulkDeleteImpact?.deleteIds?.length
      ? state.pendingBulkDeleteImpact.deleteIds
      : state.selectedWardrobeIds
      ? Array.from(state.selectedWardrobeIds)
      : [];
    if (!ids.length) {
      closeModal("bulk-delete-modal");
      return;
    }
    const outfitMode =
      document.querySelector('input[name="bulk-delete-outfit-mode"]:checked')?.value === "keep_updated"
        ? "keep_updated"
        : "delete_affected";

    if (btn) {
      btn.disabled = true;
      btn.textContent = "Deleting...";
    }
    const prevWardrobe = [...state.wardrobe];
    const prevOutfits = [...state.outfits];
    const prevRecommendations = Array.isArray(state.recommendations) ? [...state.recommendations] : state.recommendations;
    showBlockingSaveOverlay({
      title: `Deleting ${ids.length} ${ids.length === 1 ? "piece" : "pieces"}…`,
      status: state.storageMode === "gdrive"
        ? "Syncing deletion to Google Drive…"
        : "Updating browser storage…",
      note: "Please wait — don't close this tab or click anything until deletion finishes.",
      progress: 10,
    });
    try {
      const result = applyBatchDelete(ids, state.wardrobe, state.outfits, { outfitMode });
      const deletedSet = new Set(ids.map(String));
      state.wardrobe = result.wardrobe;
      state.outfits = result.outfits;
      if (state.wardrobeBackViewIds) {
        deletedSet.forEach((id) => state.wardrobeBackViewIds.delete(id));
      }
      if (Array.isArray(state.recommendations) && state.recommendations.length) {
        state.recommendations = state.recommendations.filter(
          (r) => !(r.item_ids || []).some((oid) => deletedSet.has(String(oid)))
        );
      }
      await persistAll({
        onUploadProgress: createDriveProgressReporter(10, 86, "Syncing deletion to Google Drive"),
      });
      state.wardrobeSelectMode = false;
      state.selectedWardrobeIds = new Set();
      state.pendingBulkDeleteImpact = null;
      updateBlockingSaveOverlay({ status: "Deletion synced!", progress: 100, confirming: false });
      closeModal("bulk-delete-modal");
      renderWardrobe();
      renderSavedOutfits();
      renderStats();
      renderCalendarView();
      populateAnchorSelect();
      renderStylistResults();
      updateStorageIndicators();

      const piecesPhrase = `${result.deletedItemCount} ${result.deletedItemCount === 1 ? "piece" : "pieces"}`;
      const parts = [];
      if (result.deletedOutfitCount > 0) {
        parts.push(`removed ${result.deletedOutfitCount} affected saved ${result.deletedOutfitCount === 1 ? "outfit" : "outfits"}`);
      }
      if (result.updatedOutfitCount > 0) {
        parts.push(`updated ${result.updatedOutfitCount} saved ${result.updatedOutfitCount === 1 ? "outfit" : "outfits"}`);
      }
      toast(parts.length ? `Deleted ${piecesPhrase} and ${parts.join(", ")}.` : `Deleted ${piecesPhrase}.`);
    } catch (err) {
      state.wardrobe = prevWardrobe;
      state.outfits = prevOutfits;
      state.recommendations = prevRecommendations;
      toast(err?.message || "Could not complete batch delete.", true);
    } finally {
      hideBlockingSaveOverlay();
      if (btn) btn.disabled = false;
    }
  });

  // Close modals
  $$("[data-close-modal]").forEach((el) => {
    el.addEventListener("click", () => closeModal(el.dataset.closeModal));
  });
  $("#pdp-prev-btn")?.addEventListener("click", () => stepItemModal(-1));
  $("#pdp-next-btn")?.addEventListener("click", () => stepItemModal(1));
  document.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const itemModal = $("#item-modal");
      const lightboxModal = $("#image-lightbox-modal");
      const target = e.target;
      const isEditable =
        target &&
        (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable);
      if (
        itemModal &&
        !itemModal.classList.contains("hidden") &&
        (!lightboxModal || lightboxModal.classList.contains("hidden")) &&
        !state.blockingSaveActive &&
        !isEditable
      ) {
        e.preventDefault();
        stepItemModal(e.key === "ArrowLeft" ? -1 : 1);
      }
      return;
    }
    if (e.key !== "Escape") return;
    if (state.blockingSaveActive) return;
    const moreSheet = $("#mobile-more-sheet");
    if (moreSheet && !moreSheet.classList.contains("hidden")) {
      closeMobileMoreSheet();
      return;
    }
    const openMetaInfo = document.querySelector(".meta-info-card");
    if (openMetaInfo) {
      closeActiveMetaInfoCard();
      return;
    }
    const openModals = $$(".modal:not(.hidden)");
    if (openModals.length) {
      const topId = openModals[openModals.length - 1].id;
      if (topId === "image-lightbox-modal") resetLightboxZoom();
      closeModal(topId);
    }
  });

  /**
   * Reference descriptions and AI/Stylist usage notes for all 15 garment metadata fields.
   * @type {Record<string, { title: string, meaning: string, aiUsage: string }>}
   */
  const METADATA_FIELD_INFO = {
    colors: {
      title: "Colors",
      meaning: "Main body color plus any secondary, accent, or trim shades detected on the piece.",
      aiUsage: "Used for color-harmony pairing, neutral balance, Shop Check overlap checks, and color filter chips.",
    },
    name: {
      title: "Piece Name",
      meaning: "Short descriptive label combining shade, material, and style (e.g. Navy Heavyweight Crewneck Tee).",
      aiUsage: "Used in search, outfit cards, duplicate warnings, and AI Stylist prompt descriptions.",
    },
    brand: {
      title: "Brand",
      meaning: "Optional manufacturer or label (e.g. Uniqlo, Nike, Patagonia).",
      aiUsage: "Powers brand filtering, wardrobe stats, and subtle brand/aesthetic context in AI styling.",
    },
    category: {
      title: "Category",
      meaning: "Top-level closet group: Tops, Bottoms, Outerwear, Dresses, Shoes, or Accessories.",
      aiUsage: "Assigns outfit slots, enables Top Role layering, and controls fit/material labels.",
    },
    subcategory: {
      title: "Subcategory",
      meaning: "Specific garment silhouette (e.g. T-Shirt, Chinos, Trench Coat, Loafers).",
      aiUsage: "Refines occasion matching, silhouette pairing, and automatic Top Role fallback.",
    },
    layer_role: {
      title: "Top Role (Base / Layer / Both / Solo)",
      meaning: "Tops only: Base (against skin: tee, tank), Layer / Midlayer (over a base: sweater, hoodie, jacket), Both (button-up, flannel, turtleneck), or Solo Only (worn alone).",
      aiUsage: "Controls 2-top layering so the Stylist pairs compatible inner + outer tops and avoids awkward doubles.",
    },
    pattern: {
      title: "Pattern",
      meaning: "Surface design such as Solid, Striped, Plaid, Check, Floral, Graphic, or Multi-Tone.",
      aiUsage: "Balances visual busyness by pairing patterned statements with calmer solid pieces.",
    },
    fabric: {
      title: "Fabric / Material",
      meaning: "Primary textile or build material (e.g. Cotton, Linen, Wool, Leather, Suede, Nylon).",
      aiUsage: "Guides texture contrast, breathability, warmth matching, and seasonal appropriateness.",
    },
    fit: {
      title: "Fit / Cut",
      meaning: "Garment silhouette: Slim, Regular, Relaxed, Oversized, Tailored, Boxy, Straight, or Wide.",
      aiUsage: "Balances top-to-bottom proportions and responds to Stylist restyle nudges like relaxed fit.",
    },
    formality: {
      title: "Formality (1–5)",
      meaning: "1 Lounge/Athletic · 2 Casual · 3 Smart Casual · 4 Business/Dressy · 5 Formal Event.",
      aiUsage: "Matches your occasion pick and the Stylist Formality slider while preventing formality clashes.",
    },
    temp_range: {
      title: "Temperature Range (°F / °C)",
      meaning: "Minimum and maximum comfortable outdoor temperatures for wearing this piece.",
      aiUsage: "Matches live city weather, future Calendar dates, and Trip Planner destination forecasts.",
    },
    seasons: {
      title: "Seasons",
      meaning: "Multi-select tags indicating Spring, Summer, Fall, and/or Winter suitability.",
      aiUsage: "Powers catalog filtering and boosts seasonally appropriate pieces in outfit generation.",
    },
    weather_tags: {
      title: "Weather Capabilities",
      meaning: "Functional attributes: Breathable, Waterproof, Water-Resistant, Windproof, and Insulated.",
      aiUsage: "Prioritizes protective pieces on rainy, windy, humid, or freezing days and packing lists.",
    },
    style_tags: {
      title: "Style Tags",
      meaning: "Comma-separated aesthetic keywords (e.g. minimal, 90s, tailored, streetwear, quiet-luxury).",
      aiUsage: "Connects garments to your chosen Style Vibe, Explore trends, and Piece Suggester ideas.",
    },
    notes: {
      title: "Notes",
      meaning: "Free-text care, tailoring, color-balance, or styling notes (e.g. runs cropped, tuck in).",
      aiUsage: "Included in AI Stylist prompts so personal wearing preferences are respected.",
    },
  };

  /**
   * Closes any currently expanded inline `.meta-info-card` and resets its trigger button ARIA state.
   * @returns {void}
   */
  function closeActiveMetaInfoCard() {
    $$(".meta-info-card").forEach((el) => el.remove());
    $$(".meta-info-btn[aria-expanded='true']").forEach((b) => b.setAttribute("aria-expanded", "false"));
  }

  /**
   * Toggles a flat inline metadata explanation card below the clicked `(i)` info button's field header.
   * @param {HTMLButtonElement} btn - Clicked `.meta-info-btn` element with `data-meta-info`.
   * @returns {void}
   */
  function toggleMetadataInfoCard(btn) {
    if (!btn) return;
    const key = btn.dataset.metaInfo || "";
    const info = METADATA_FIELD_INFO[key];
    if (!info) return;
    const wasOpen = btn.getAttribute("aria-expanded") === "true";
    closeActiveMetaInfoCard();
    if (wasOpen) return;

    const headerRow =
      btn.closest(".pdp-detail-row") ||
      btn.closest(".pdp-inline-field-row") ||
      btn.closest(".field-label-with-info") ||
      btn.closest(".field");
    if (!headerRow) return;
    const card = document.createElement("div");
    card.className = "meta-info-card";
    card.setAttribute("role", "note");
    card.innerHTML =
      `<strong>${esc(info.title)}</strong>` +
      `<p><span>What it means:</span> ${esc(info.meaning)}</p>` +
      `<p><span>How AI &amp; Stylist use it:</span> ${esc(info.aiUsage)}</p>`;
    headerRow.insertAdjacentElement("afterend", card);
    btn.setAttribute("aria-expanded", "true");
  }

  $("#edit-item-form")?.addEventListener("click", (e) => {
    const infoBtn = e.target.closest(".meta-info-btn[data-meta-info]");
    if (!infoBtn) return;
    e.preventDefault();
    e.stopPropagation();
    toggleMetadataInfoCard(infoBtn);
  });

  let inlineAutosaveTimer = null;

  /**
   * Builds an updated wardrobe item object from the inline Item Detail form controls.
   * Falls back to `existing.name` / `existing.subcategory` during transient editing states.
   * @param {Object} existing - Current saved wardrobe item object.
   * @returns {Object} Updated garment object ready for persistence.
   */
  function buildUpdatedItemFromEditForm(existing) {
    const cat = $("#edit-category").value || existing.category;
    const rawSubcat = $("#edit-subcategory").value;
    const subcat = rawSubcat && rawSubcat !== "__new__" ? rawSubcat : existing.subcategory;
    const colors = normalizeItemColors({ colors: state.editColors });
    const rawLayerRole = cat === "tops" ? String($("#edit-layer-role")?.value || "").trim().toLowerCase() : "";
    const typedName = $("#edit-name").value.trim();
    const updated = {
      ...existing,
      name: typedName || existing.name,
      brand: $("#edit-brand").value.trim(),
      category: cat,
      subcategory: subcat,
      colors,
      primary_hex: colors[0].hex,
      primary_color: colors[0].name,
      pattern: $("#edit-pattern").value.trim(),
      fabric: $("#edit-fabric").value.trim() || getDefaultMaterial(cat),
      fit: categoryUsesFit(cat) ? $("#edit-fit").value : "",
      layer_role: rawLayerRole,
      formality: Number($("#edit-formality").value),
      temp_min_f: inputTempToF($("#edit-tmin").value),
      temp_max_f: inputTempToF($("#edit-tmax").value),
      seasons: $$("#edit-seasons input:checked").map((c) => c.value),
      weather_tags: $$("#edit-weather-tags input:checked").map((c) => c.value),
      style_tags: $("#edit-style-tags").value.split(",").map((s) => s.trim()).filter(Boolean),
      notes: $("#edit-notes").value.trim(),
      front_photo_quality: existing.front_photo_quality
        ? syncPhotoQualityFlags(existing.front_photo_quality, {
            category: cat,
            hasBack: Boolean(existing.back_image_data),
          })
        : null,
      manually_edited: true,
      schema_version: CURRENT_SCHEMA_VERSION,
      metadata_version: CURRENT_METADATA_VERSION,
      updated_at: new Date().toISOString(),
    };
    if (rawLayerRole || cat !== "tops") {
      delete updated.is_base_layer;
    }
    return updated;
  }

  /**
   * Commits current inline Item Detail form edits into memory/local storage and schedules background Drive sync.
   * @param {Object} [options={}] - Save options (`forceApplyRescan`, `silentToast`).
   * @returns {Promise<void>}
   */
  async function commitInlineItemEdits({ forceApplyRescan = false, silentToast = true } = {}) {
    if (state.blockingSaveActive) return;
    const id = $("#edit-id")?.value;
    if (!id) return;
    const existing = state.wardrobe.find((i) => i.id === id);
    if (!existing) return;

    const saveRev = state.itemModalEditRev;
    const updated = buildUpdatedItemFromEditForm(existing);
    try {
      await persistItem(updated, { background: true });
      if (forceApplyRescan && state.editingItemId === id && state.itemModalEditRev === saveRev) {
        $$("#pdp-details-list .pdp-detail-row, #pdp-summary-header .pdp-inline-field-row").forEach((row) =>
          row.classList.remove("is-rescan-changed")
        );
        setItemModalDirty(false);
      }
      if (state.editingItemId === id) {
        renderPdpSummary(updated);
      }
      renderWardrobe();
      renderStats();
      updateStorageIndicators();
      if (!silentToast) {
        toast(
          forceApplyRescan
            ? state.storageMode === "gdrive"
              ? "Re-scan applied — syncing to Google Drive in 5s."
              : "Re-scan applied."
            : state.storageMode === "gdrive"
            ? "Saved — syncing to Google Drive in 5s."
            : "Piece details saved."
        );
      }
    } catch (err) {
      toast(err?.message || "Could not save piece details.", true);
    }
  }

  /**
   * Auto-saves inline Item Detail edits immediately (or after a short typing debounce), resetting the 5s Drive sync timer.
   * Keeps unapplied AI Re-scan previews staged until the user clicks Apply Re-scan or Discard.
   * @param {Object} [options={}] - Scheduling options (`immediate`).
   * @returns {void}
   */
  function scheduleInlineItemAutosave({ immediate = false } = {}) {
    if (state.itemModalDirtyReason === "rescan") {
      setItemModalDirty(true, "rescan");
      return;
    }
    if (inlineAutosaveTimer) {
      clearTimeout(inlineAutosaveTimer);
      inlineAutosaveTimer = null;
    }
    if (immediate) {
      commitInlineItemEdits({ silentToast: true });
      return;
    }
    inlineAutosaveTimer = setTimeout(() => {
      inlineAutosaveTimer = null;
      if (state.itemModalDirtyReason === "rescan") return;
      commitInlineItemEdits({ silentToast: true });
    }, 250);
  }

  actions.flushInlineItemAutosave = () => {
    if (!inlineAutosaveTimer) return;
    clearTimeout(inlineAutosaveTimer);
    inlineAutosaveTimer = null;
    if (state.itemModalDirtyReason !== "rescan") {
      commitInlineItemEdits({ silentToast: true });
    }
  };

  /**
   * Auto-saves inline Item Detail edits when fields change and keeps header metadata synced.
   * @param {Event} e - Input or change event from `#edit-item-form`.
   * @returns {void}
   */
  const handleInlineEditFormChange = (e) => {
    const target = e.target;
    if (!target || !(target instanceof HTMLElement)) return;
    if (target.matches("#rescan-item-hint, #edit-rebuild-context, #pdp-photo-rescan-hint, #edit-new-subcat-input")) {
      return;
    }
    if (target.tagName === "INPUT" && target.type === "file") return;
    if (target.id === "edit-subcategory" && target.value === "__new__") return;
    if (!state.editingItemId) return;
    if (target.id === "edit-name") {
      syncEditNameTextareaHeight();
    }
    if (target.matches("#edit-category, #edit-subcategory, #edit-name")) {
      const existing = state.wardrobe.find((i) => i.id === state.editingItemId);
      if (existing) {
        renderPdpSummary(getDraftEditItemFromForm(existing));
      }
    }
    if (state.itemModalDirtyReason === "rescan") {
      setItemModalDirty(true, "rescan");
      return;
    }
    scheduleInlineItemAutosave({ immediate: e.type === "change" });
  };
  $("#edit-item-form")?.addEventListener("input", handleInlineEditFormChange);
  $("#edit-item-form")?.addEventListener("change", handleInlineEditFormChange);
  $("#edit-name")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.currentTarget.blur();
    }
  });

  $("#pdp-discard-btn")?.addEventListener("click", () => {
    if (state.blockingSaveActive || !state.editingItemId) return;
    if (inlineAutosaveTimer) {
      clearTimeout(inlineAutosaveTimer);
      inlineAutosaveTimer = null;
    }
    openItemModal(state.editingItemId, { preserveNav: true });
    toast("Re-scan preview discarded.");
  });

  // Edit modal: Category -> Subcategory sync & Custom Subcategory creation
  $("#edit-category").addEventListener("change", (e) => {
    const newCat = e.target.value;
    $("#edit-new-subcat-wrap").classList.add("hidden");
    populateSubcategorySelect($("#edit-subcategory"), newCat, "");
    syncEditCategoryMetadataFields(newCat);
    if (newCat !== "tops" && $("#edit-layer-role")) {
      $("#edit-layer-role").value = "";
    }
    if (!categoryUsesFit(newCat) && $("#edit-fabric").value.trim() === "Cotton") {
      $("#edit-fabric").value = getDefaultMaterial(newCat);
    } else if (categoryUsesFit(newCat) && $("#edit-fabric").value.trim() === "Leather") {
      $("#edit-fabric").value = "Cotton";
    }
  });

  $("#edit-subcategory").addEventListener("change", (e) => {
    const isNew = e.target.value === "__new__";
    $("#edit-new-subcat-wrap").classList.toggle("hidden", !isNew);
    if (isNew) {
      $("#edit-new-subcat-input").focus();
    }
  });

  async function commitEditCustomSubcat() {
    const raw = $("#edit-new-subcat-input").value.trim();
    const cat = $("#edit-category").value;
    if (!raw) return;
    const created = await registerCustomSubcategory(cat, raw);
    if (created) {
      populateSubcategorySelect($("#edit-subcategory"), cat, created);
      $("#edit-new-subcat-input").value = "";
      $("#edit-new-subcat-wrap").classList.add("hidden");
      scheduleInlineItemAutosave({ immediate: true });
      toast(`Added subcategory "${created}".`);
    }
  }

  $("#edit-add-subcat-btn").addEventListener("click", commitEditCustomSubcat);
  $("#edit-new-subcat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitEditCustomSubcat();
    }
  });

  // Edit modal: Multi-color picker live updates, add, and remove (auto-saved immediately + 5s Drive sync)
  $("#edit-add-color-btn").addEventListener("click", (e) => {
    pickNewColor(e.currentTarget, (picked) => {
      if (!state.editColors.some((c) => c.hex === picked.hex)) {
        state.editColors.push(picked);
        renderEditColorsList();
        scheduleInlineItemAutosave({ immediate: true });
      }
    });
  });

  $("#edit-colors-list").addEventListener("input", (e) => {
    if (e.target.type !== "color") return;
    const chip = e.target.closest("[data-edit-color-idx]");
    if (!chip) return;
    const idx = Number(chip.dataset.editColorIdx);
    const hx = e.target.value.toUpperCase();
    const name = nearestFashionColor(hx).name;
    state.editColors[idx] = { hex: hx, name };
    const labelEl = chip.querySelector(".chip-color-label");
    if (labelEl) labelEl.textContent = name;
    scheduleInlineItemAutosave({ immediate: false });
  });

  $("#edit-colors-list").addEventListener("change", (e) => {
    if (e.target.type !== "color") return;
    scheduleInlineItemAutosave({ immediate: true });
  });

  $("#edit-colors-list").addEventListener("click", (e) => {
    const rm = e.target.closest("[data-remove-edit-color]");
    if (!rm) return;
    const idx = Number(rm.dataset.removeEditColor);
    if (idx >= 0 && state.editColors.length > 1) {
      state.editColors.splice(idx, 1);
      renderEditColorsList();
      scheduleInlineItemAutosave({ immediate: true });
    }
  });

  // PDP quick CTAs
  $("#pdp-style-with-btn")?.addEventListener("click", () => {
    const id = $("#edit-id")?.value;
    if (!id) return;
    closeModal("item-modal");
    switchView("stylist");
    const anchorSel = $("#anchor-select");
    if (anchorSel) anchorSel.value = id;
    generateOutfits();
  });

  $("#pdp-log-calendar-btn")?.addEventListener("click", () => {
    const id = $("#edit-id")?.value;
    if (!id) return;
    closeModal("item-modal");
    const todayStr = todayPlainDateStr();
    const p = parsePlainDate(todayStr);
    state.calendarSelectedDate = todayStr;
    if (p) {
      state.calendarYear = p.year;
      state.calendarMonth = p.month;
    }
    state.calendarMode = "custom";
    state.calendarCustomSelectedIds = [id];
    state.calendarCustomSearch = "";
    if ($("#calendar-piece-search")) $("#calendar-piece-search").value = "";
    switchView("calendar");
    $("#calendar-day-panel")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  const LIGHTBOX_ZOOM_STEPS = [1, 1.5, 2, 3, 4];
  const lightboxView = {
    scale: 1,
    tx: 0,
    ty: 0,
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
    origTx: 0,
    origTy: 0,
    pointerId: null,
  };

  /**
   * Applies clamped zoom scale and pan offsets to the full-screen lightbox image and updates zoom controls.
   * @returns {void}
   */
  function applyLightboxTransform() {
    const imgEl = $("#image-lightbox-img");
    const stageEl = document.querySelector("#image-lightbox-modal .image-lightbox-stage");
    const pctEl = $("#lightbox-zoom-pct");
    const outBtn = $("#lightbox-zoom-out-btn");
    const inBtn = $("#lightbox-zoom-in-btn");
    const hintEl = $("#lightbox-zoom-hint");

    lightboxView.scale = Math.max(1, Math.min(4, Math.round(lightboxView.scale * 100) / 100));
    if (lightboxView.scale <= 1) {
      lightboxView.tx = 0;
      lightboxView.ty = 0;
      lightboxView.dragging = false;
    } else if (stageEl && imgEl) {
      const maxPanX = Math.max(0, (imgEl.offsetWidth * lightboxView.scale - stageEl.clientWidth) / 2 + 40);
      const maxPanY = Math.max(0, (imgEl.offsetHeight * lightboxView.scale - stageEl.clientHeight) / 2 + 40);
      lightboxView.tx = Math.max(-maxPanX, Math.min(maxPanX, lightboxView.tx));
      lightboxView.ty = Math.max(-maxPanY, Math.min(maxPanY, lightboxView.ty));
    }

    if (imgEl) {
      imgEl.style.transform = `translate3d(${lightboxView.tx}px, ${lightboxView.ty}px, 0) scale(${lightboxView.scale})`;
      imgEl.classList.toggle("is-zoomed", lightboxView.scale > 1);
      imgEl.classList.toggle("is-dragging", lightboxView.dragging);
    }
    if (pctEl) pctEl.textContent = `${Math.round(lightboxView.scale * 100)}%`;
    if (outBtn) outBtn.disabled = lightboxView.scale <= 1;
    if (inBtn) inBtn.disabled = lightboxView.scale >= 4;
    if (hintEl) {
      if (lightboxView.scale > 1) {
        hintEl.classList.add("hidden");
      } else {
        hintEl.textContent = "Click image to zoom";
        hintEl.classList.remove("hidden");
      }
    }
  }

  /**
   * Resets full-screen lightbox zoom and pan offsets back to 1× centered.
   * @returns {void}
   */
  function resetLightboxZoom() {
    lightboxView.scale = 1;
    lightboxView.tx = 0;
    lightboxView.ty = 0;
    lightboxView.dragging = false;
    lightboxView.moved = false;
    lightboxView.pointerId = null;
    applyLightboxTransform();
  }

  /**
   * Steps lightbox zoom up or down along the discrete zoom presets (`1×`, `1.5×`, `2×`, `3×`, `4×`).
   * @param {number} direction - Positive to zoom in, negative to zoom out.
   * @returns {void}
   */
  function stepLightboxZoom(direction) {
    if (direction > 0) {
      const next = LIGHTBOX_ZOOM_STEPS.find((s) => s > lightboxView.scale + 0.01);
      lightboxView.scale = next ?? 4;
    } else if (direction < 0) {
      const prev = [...LIGHTBOX_ZOOM_STEPS].reverse().find((s) => s < lightboxView.scale - 0.01);
      lightboxView.scale = prev ?? 1;
    }
    applyLightboxTransform();
  }

  /**
   * Opens the full-screen garment photo lightbox for an item and resets zoom/pan to 1×.
   * @param {Object} item - Wardrobe item whose photo should be viewed.
   * @returns {void}
   */
  function openImageLightbox(item) {
    if (!item) return;
    const titleEl = $("#image-lightbox-title");
    const imgEl = $("#image-lightbox-img");
    const tabsEl = $("#image-lightbox-tabs");
    if (!imgEl) return;
    if (titleEl) titleEl.textContent = item.name || "Garment Photo";

    const views = [{ key: "front", label: "Front", src: item.image_data || "" }];
    if (item.back_image_data) views.push({ key: "back", label: "Back", src: item.back_image_data });
    const origUrl = state.editPhotoSide === "back" ? item.original_back_image_data : item.original_image_data;
    const curUrl = state.editPhotoSide === "back" ? item.back_image_data : item.image_data;
    if (origUrl && origUrl !== curUrl) {
      views.push({ key: "original", label: "Original", src: origUrl });
    }
    const startKey = state.editPhotoPreviewOriginal && views.some((v) => v.key === "original")
      ? "original"
      : state.editPhotoSide === "back" && views.some((v) => v.key === "back")
      ? "back"
      : "front";
    const startView = views.find((v) => v.key === startKey) || views[0];
    imgEl.src = startView.src || WARDROBE_PLACEHOLDER_IMG;
    imgEl.alt = `${item.name || "Garment"} (${startView.label})`;

    if (tabsEl) {
      tabsEl.classList.toggle("hidden", views.length <= 1);
      tabsEl.innerHTML = views
        .map(
          (v) =>
            `<button type="button" class="pill${v.key === startKey ? " active" : ""}" data-lightbox-src="${esc(v.src)}" data-lightbox-label="${esc(v.label)}">${esc(v.label)}</button>`
        )
        .join("");
    }
    openModal("image-lightbox-modal");
    resetLightboxZoom();
  }

  $("#pdp-photo-zoom-frame")?.addEventListener("click", (e) => {
    if (e.target.closest("#pdp-fb-corner-btn")) return;
    const item = state.wardrobe.find((i) => i.id === $("#edit-id")?.value);
    if (item) openImageLightbox(item);
  });

  $("#pdp-photo-zoom-frame")?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest("#pdp-fb-corner-btn")) return;
    e.preventDefault();
    const item = state.wardrobe.find((i) => i.id === $("#edit-id")?.value);
    if (item) openImageLightbox(item);
  });

  $("#image-lightbox-tabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-lightbox-src]");
    if (!btn) return;
    const imgEl = $("#image-lightbox-img");
    if (imgEl) {
      imgEl.src = btn.dataset.lightboxSrc || WARDROBE_PLACEHOLDER_IMG;
      imgEl.alt = `${$("#image-lightbox-title")?.textContent || "Garment"} (${btn.dataset.lightboxLabel || ""})`;
    }
    $$("#image-lightbox-tabs [data-lightbox-src]").forEach((b) => b.classList.toggle("active", b === btn));
    resetLightboxZoom();
  });

  $$('[data-close-modal="image-lightbox-modal"]').forEach((el) => {
    el.addEventListener("click", resetLightboxZoom);
  });

  $("#lightbox-zoom-in-btn")?.addEventListener("click", () => stepLightboxZoom(1));
  $("#lightbox-zoom-out-btn")?.addEventListener("click", () => stepLightboxZoom(-1));
  $("#lightbox-zoom-reset-btn")?.addEventListener("click", resetLightboxZoom);

  $("#image-lightbox-img")?.addEventListener("click", () => {
    if (lightboxView.moved) {
      lightboxView.moved = false;
      return;
    }
    if (lightboxView.scale === 1) {
      lightboxView.scale = 2;
    } else {
      lightboxView.scale = 1;
      lightboxView.tx = 0;
      lightboxView.ty = 0;
    }
    applyLightboxTransform();
  });

  const lightboxStageEl = document.querySelector("#image-lightbox-modal .image-lightbox-stage");
  lightboxStageEl?.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      lightboxView.scale = Math.max(1, Math.min(4, lightboxView.scale + delta));
      if (lightboxView.scale <= 1) {
        lightboxView.tx = 0;
        lightboxView.ty = 0;
      }
      applyLightboxTransform();
    },
    { passive: false }
  );

  const lightboxImgEl = $("#image-lightbox-img");
  lightboxImgEl?.addEventListener("pointerdown", (e) => {
    if (lightboxView.scale <= 1 || e.button !== 0) return;
    lightboxView.dragging = true;
    lightboxView.moved = false;
    lightboxView.pointerId = e.pointerId;
    lightboxView.startX = e.clientX;
    lightboxView.startY = e.clientY;
    lightboxView.origTx = lightboxView.tx;
    lightboxView.origTy = lightboxView.ty;
    try {
      lightboxImgEl.setPointerCapture(e.pointerId);
    } catch {
      // ignore pointer capture failures
    }
    applyLightboxTransform();
  });

  lightboxImgEl?.addEventListener("pointermove", (e) => {
    if (!lightboxView.dragging || e.pointerId !== lightboxView.pointerId) return;
    const dx = e.clientX - lightboxView.startX;
    const dy = e.clientY - lightboxView.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) lightboxView.moved = true;
    lightboxView.tx = lightboxView.origTx + dx;
    lightboxView.ty = lightboxView.origTy + dy;
    applyLightboxTransform();
  });

  /**
   * Ends an active lightbox pointer drag gesture and releases pointer capture.
   * @param {PointerEvent} e - Pointer up or cancel event.
   * @returns {void}
   */
  const endLightboxDrag = (e) => {
    if (!lightboxView.dragging || (e && lightboxView.pointerId !== null && e.pointerId !== lightboxView.pointerId)) {
      return;
    }
    lightboxView.dragging = false;
    if (e && lightboxView.pointerId !== null) {
      try {
        lightboxImgEl.releasePointerCapture(lightboxView.pointerId);
      } catch {
        // ignore pointer release failures
      }
    }
    lightboxView.pointerId = null;
    applyLightboxTransform();
  };

  lightboxImgEl?.addEventListener("pointerup", endLightboxDrag);
  lightboxImgEl?.addEventListener("pointercancel", endLightboxDrag);

  $("#pdp-fb-corner-btn")?.addEventListener("click", () => {
    const item = state.wardrobe.find((i) => i.id === $("#edit-id")?.value);
    if (!item || !item.back_image_data) return;
    const nextSide = state.editPhotoSide === "back" && !state.editPhotoPreviewOriginal ? "front" : "back";
    state.editPhotoSide = nextSide;
    state.editPhotoPreviewOriginal = false;
    syncEditModalPhotoUI(item);
  });

  // PDP thumbnail rail (Front / Back / + Back / Original preview)
  $("#pdp-thumb-rail")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pdp-thumb]");
    if (!btn) return;
    const action = btn.dataset.pdpThumb;
    if (action === "add-back") {
      $("#edit-back-photo-input")?.click();
      return;
    }
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    if (action === "front") {
      state.editPhotoSide = "front";
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(item);
    } else if (action === "back" && item.back_image_data) {
      state.editPhotoSide = "back";
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(item);
    } else if (action === "original") {
      state.editPhotoPreviewOriginal = true;
      syncEditModalPhotoUI(item);
    }
  });

  ["bg-sync-pill", "mobile-bg-sync-pill", "pdp-sync-pill"].forEach((pillId) => {
    $(`#${pillId}`)?.addEventListener("click", () => {
      if (hasPendingBackgroundDriveSync()) {
        flushBackgroundDriveSync();
      }
    });
  });

  window.addEventListener("beforeunload", (e) => {
    if (!hasPendingBackgroundDriveSync()) return;
    e.preventDefault();
    e.returnValue = "";
  });

  // Edit garment submit (used for Apply Re-scan or pressing Enter)
  $("#edit-item-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (state.blockingSaveActive) return;
    const saveBtn = $("#pdp-save-btn");
    const isRescanApply = state.itemModalDirtyReason === "rescan";
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "Applying…";
    }
    try {
      if (inlineAutosaveTimer) {
        clearTimeout(inlineAutosaveTimer);
        inlineAutosaveTimer = null;
      }
      await commitInlineItemEdits({ forceApplyRescan: isRescanApply, silentToast: false });
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = "Apply Re-scan";
      }
    }
  });

  /**
   * Snapshots current inline Item Detail form field values for before/after re-scan diff highlighting.
   * @returns {Record<string, string>} Normalized field values keyed by metadata field name.
   */
  function snapshotInlineEditValues() {
    return {
      name: $("#edit-name")?.value.trim() || "",
      brand: $("#edit-brand")?.value.trim() || "",
      category: $("#edit-category")?.value || "",
      subcategory: $("#edit-subcategory")?.value || "",
      pattern: $("#edit-pattern")?.value.trim() || "",
      fabric: $("#edit-fabric")?.value.trim() || "",
      fit: $("#edit-fit")?.value || "",
      layer_role: $("#edit-layer-role")?.value || "",
      formality: $("#edit-formality")?.value || "",
      temp_min_f: String($("#edit-tmin")?.value ?? ""),
      temp_max_f: String($("#edit-tmax")?.value ?? ""),
      seasons: $$("#edit-seasons input:checked").map((c) => c.value).sort().join(","),
      weather_tags: $$("#edit-weather-tags input:checked").map((c) => c.value).sort().join(","),
      style_tags: ($("#edit-style-tags")?.value || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .join(","),
      notes: $("#edit-notes")?.value.trim() || "",
    };
  }

  async function rescanOpenEditItem({ extraHint = "" } = {}) {
    const id = $("#edit-id").value;
    const item = state.wardrobe.find((i) => i.id === id);
    if (!item) return;
    const rescanBtn = $("#rescan-item-btn");
    const bannerBtn = $("#pdp-photo-rescan-btn");
    const bannerEl = $("#pdp-photo-rescan-banner");
    if (state.blockingSaveActive || rescanBtn?.disabled) return;
    if (rescanBtn) {
      rescanBtn.disabled = true;
      rescanBtn.textContent = "↻ Re-scanning...";
    }
    if (bannerBtn) {
      bannerBtn.disabled = true;
      bannerBtn.textContent = "↻ Re-scanning...";
    }
    showBlockingSaveOverlay({
      title: isGeminiAiActive() ? "Running AI re-scan…" : "Running Basic re-scan…",
      status: "Analyzing garment photo…",
      note: "Please wait — navigation is paused until the re-scan finishes.",
      progress: 15,
    });
    try {
      const isRasterFront = (item.image_data || "").startsWith("data:image/") && !item.image_data.startsWith("data:image/svg");
      const isRasterBack = (item.back_image_data || "").startsWith("data:image/") && !item.back_image_data.startsWith("data:image/svg");
      const [scanFront, scanBack, localQuality] = await Promise.all([
        isRasterFront ? shrinkDataUrlForScan(item.image_data) : Promise.resolve(""),
        isRasterBack ? shrinkDataUrlForScan(item.back_image_data) : Promise.resolve(""),
        evaluateDataUrlPhotoQuality(item.original_image_data || item.image_data),
      ]);
      const combinedHint = [$("#edit-name").value.trim(), String(extraHint || "").trim()]
        .filter(Boolean)
        .join(" — ");
      updateBlockingSaveOverlay({ status: "Waiting for scan results…", progress: 35, confirming: true });
      const res = await api("/api/analyze", {
        method: "POST",
        body: JSON.stringify({
          image_data: scanFront,
          back_image_data: scanBack,
          filename: item.name,
          hint: combinedHint,
          dominant_hex: state.editColors[0]?.hex || item.primary_hex,
          extracted_hexes: state.editColors.map((c) => c.hex),
          existing_subcategories: getAllSubcategoriesMap(),
          ...getAiPayload(),
        }),
      });
      if (state.editingItemId !== id) return;
      const a = res.analysis || {};
      if (res.quota) applyQuotaUpdate(res.quota);
      if (a.quality_ok === false) {
        toast(a.quality_reason || "Photo could not be re-scanned automatically; keeping existing details.", true);
        return;
      }
      const prevVals = snapshotInlineEditValues();
      if (a.name) {
        $("#edit-name").value = a.name;
        syncEditNameTextareaHeight();
      }
      $("#edit-brand").value = a.brand || $("#edit-brand").value;
      const nextCat = a.category || $("#edit-category").value;
      $("#edit-category").value = nextCat;
      populateSubcategorySelect($("#edit-subcategory"), nextCat, a.subcategory || $("#edit-subcategory").value);
      state.editColors = normalizeItemColors(a);
      renderEditColorsList();
      if (a.pattern) $("#edit-pattern").value = a.pattern;
      $("#edit-fabric").value = a.fabric || getDefaultMaterial(nextCat);
      $("#edit-fit").value = a.fit || "Regular";
      if ($("#edit-layer-role")) {
        if (nextCat === "tops") {
          const validRoles = new Set(["base", "midlayer", "both", "solo"]);
          const aiRole = String(a.layer_role || "").trim().toLowerCase();
          if (validRoles.has(aiRole)) {
            $("#edit-layer-role").value = aiRole;
          } else if (typeof a.is_base_layer === "boolean") {
            $("#edit-layer-role").value = a.is_base_layer ? "base" : "midlayer";
          } else {
            $("#edit-layer-role").value = inferTopLayerRole({ ...item, ...a, category: nextCat });
          }
        } else {
          $("#edit-layer-role").value = "";
        }
      }
      syncEditCategoryMetadataFields(nextCat);
      if (Number.isFinite(Number(a.formality))) {
        $("#edit-formality").value = String(Math.min(5, Math.max(1, Number(a.formality))));
      }
      if (Number.isFinite(Number(a.temp_min_f))) $("#edit-tmin").value = fToInputTemp(Number(a.temp_min_f));
      if (Number.isFinite(Number(a.temp_max_f))) $("#edit-tmax").value = fToInputTemp(Number(a.temp_max_f));
      if (Array.isArray(a.seasons) && a.seasons.length) {
        $$("#edit-seasons input[type='checkbox']").forEach((cb) => {
          cb.checked = a.seasons.includes(cb.value);
        });
      }
      if (Array.isArray(a.weather_tags)) {
        $$("#edit-weather-tags input[type='checkbox']").forEach((cb) => {
          cb.checked = a.weather_tags.includes(cb.value);
        });
      }
      $("#edit-style-tags").value = (a.style_tags || []).join(", ");
      $("#edit-notes").value = a.notes || "";

      const nextVals = snapshotInlineEditValues();
      $$("#pdp-details-list .pdp-detail-row, #pdp-summary-header .pdp-inline-field-row").forEach((row) =>
        row.classList.remove("is-rescan-changed")
      );
      for (const [fieldKey, nextVal] of Object.entries(nextVals)) {
        if (prevVals[fieldKey] === nextVal) continue;
        const rowField = fieldKey === "temp_min_f" || fieldKey === "temp_max_f" ? "temp_range" : fieldKey;
        const rowEl = document.querySelector(
          `#pdp-details-list [data-detail-field="${rowField}"], #pdp-summary-header [data-detail-field="${rowField}"]`
        );
        if (rowEl) rowEl.classList.add("is-rescan-changed");
      }

      const nextQuality = buildCombinedPhotoQuality({
        localQuality,
        aiScore: a.front_photo_quality_pct ?? res.front_photo_quality_pct ?? null,
        aiTip: a.photo_quality_tip ?? res.photo_quality_tip ?? "",
        aiRecommendBack: Boolean(a.recommend_back_photo ?? res.recommend_back_photo),
        category: nextCat,
        hasBack: Boolean(item.back_image_data),
      });
      const updatedQualityItem = {
        ...item,
        front_photo_quality: nextQuality,
        schema_version: CURRENT_SCHEMA_VERSION,
        metadata_version: CURRENT_METADATA_VERSION,
        updated_at: new Date().toISOString(),
      };
      updateBlockingSaveOverlay({
        status: state.storageMode === "gdrive" ? "Queued photo quality update…" : "Updating photo quality…",
        progress: 85,
        confirming: false,
      });
      await persistItem(updatedQualityItem, { background: true });
      updateBlockingSaveOverlay({ status: "Re-scan ready for review!", progress: 100, confirming: false });
      hidePdpPhotoRescanBanner();
      if (state.editingItemId === id) {
        setItemModalDirty(true, "rescan");
        renderPdpSummary(getDraftEditItemFromForm(updatedQualityItem));
        const sheet = document.querySelector(".pdp-modal-sheet");
        if (sheet) sheet.scrollTop = 0;
        const form = $("#edit-item-form");
        if (form) form.scrollTop = 0;
      }
      if (a.ai_warning) {
        toast(`${a.ai_warning} Used Basic Scan instead. Review and click Apply Re-scan.`, true);
      } else {
        toast(["gemini", "openai", "claude"].includes(a.ai_source) ? "AI re-scanned piece. Review and click Apply Re-scan." : "Basic Scan re-scanned piece. Review and click Apply Re-scan.");
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      hideBlockingSaveOverlay();
      if (rescanBtn) {
        rescanBtn.disabled = false;
        rescanBtn.textContent = isGeminiAiActive() ? "↻ Re-scan with AI" : "↻ Re-scan (Basic Scan)";
      }
      if (bannerBtn) {
        const bannerSide = bannerEl?.dataset?.rescanSide || "back";
        bannerBtn.disabled = false;
        bannerBtn.textContent = isGeminiAiActive()
          ? (bannerSide === "back" ? "↻ Rescan Front + Back with AI" : "↻ Rescan with AI")
          : (bannerSide === "back" ? "↻ Rescan Front + Back (Basic Scan)" : "↻ Rescan (Basic Scan)");
      }
    }
  }

  $("#rescan-item-btn")?.addEventListener("click", async () => {
    await rescanOpenEditItem({ extraHint: $("#rescan-item-hint")?.value || "" });
  });

  $("#pdp-photo-rescan-btn")?.addEventListener("click", async () => {
    await rescanOpenEditItem({
      extraHint: $("#pdp-photo-rescan-hint")?.value || "",
    });
  });

  $("#pdp-photo-rescan-dismiss-btn")?.addEventListener("click", () => {
    hidePdpPhotoRescanBanner();
  });

  async function adjustEditWearCount(delta) {
    if (state.blockingSaveActive) return;
    const id = $("#edit-id").value;
    const item = state.wardrobe.find((i) => i.id === id);
    if (!item) return;
    const prev = item.wear_count || 0;
    const next = Math.max(0, prev + delta);
    if (next === prev) return;
    const updated = { ...item, wear_count: next, updated_at: new Date().toISOString() };
    await persistItem(updated, { background: true });
    if (state.editingItemId === id) {
      $("#edit-wear-count").textContent = updated.wear_count;
      if ($("#wear-dec-btn")) $("#wear-dec-btn").disabled = updated.wear_count <= 0;
      renderPdpSummary(updated);
    }
    renderWardrobe();
    renderStats();
    toast(delta > 0 ? "Wear logged!" : "Wear removed.");
  }

  $("#wear-inc-btn")?.addEventListener("click", () => adjustEditWearCount(1));
  $("#wear-dec-btn")?.addEventListener("click", () => adjustEditWearCount(-1));

  $("#delete-item-btn").addEventListener("click", () => {
    const id = $("#edit-id").value;
    const affected = (state.outfits || []).filter(
      (o) => Array.isArray(o.item_ids) && o.item_ids.includes(id)
    );
    const msgEl = $("#delete-confirm-msg");
    if (msgEl) {
      if (affected.length === 0) {
        msgEl.textContent = "Remove this piece from your wardrobe?";
      } else {
        const preview = affected
          .slice(0, 3)
          .map((o) => `"${o.name}"`)
          .join(", ");
        const extra = affected.length > 3 ? ` and ${affected.length - 3} more` : "";
        msgEl.innerHTML =
          `This piece is used in <strong>${affected.length} saved look${affected.length === 1 ? "" : "s"}</strong> (${esc(preview)}${esc(extra)}). ` +
          `Deleting it will also permanently delete ${affected.length === 1 ? "that 1 saved look" : `all ${affected.length} affected saved looks`}. Continue?`;
      }
    }
    $("#delete-item-btn")?.classList.add("hidden");
    $("#delete-confirm-box")?.classList.remove("hidden");
  });

  $("#confirm-delete-cancel-btn")?.addEventListener("click", () => {
    $("#delete-confirm-box")?.classList.add("hidden");
    $("#delete-item-btn")?.classList.remove("hidden");
  });

  $("#confirm-delete-yes-btn")?.addEventListener("click", async () => {
    if (state.blockingSaveActive) return;
    const yesBtn = $("#confirm-delete-yes-btn");
    const id = $("#edit-id").value;
    const affected = (state.outfits || []).filter(
      (o) => Array.isArray(o.item_ids) && o.item_ids.includes(id)
    );
    const affectedIds = new Set(affected.map((o) => o.id));
    const prevWardrobe = [...state.wardrobe];
    const prevOutfits = [...state.outfits];
    if (yesBtn) yesBtn.disabled = true;
    showBlockingSaveOverlay({
      title: "Removing piece…",
      status: state.storageMode === "gdrive"
        ? "Syncing deletion to Google Drive…"
        : "Updating browser storage…",
      note: "Please wait — don't close this tab or click anything until deletion finishes.",
      progress: 10,
    });
    try {
      if (affectedIds.size > 0) {
        state.outfits = state.outfits.filter((o) => !affectedIds.has(o.id));
      }
      await removeItem(id, {
        onUploadProgress: createDriveProgressReporter(10, 86, "Syncing deletion to Google Drive"),
      });
      if (affectedIds.size > 0 && state.storageMode !== "gdrive") {
        await Promise.all(affected.map((o) => LocalBrowserStore.deleteOutfit(o.id)));
      }
      updateBlockingSaveOverlay({ status: "Piece removed!", progress: 100, confirming: false });
      closeModal("item-modal");
      renderWardrobe();
      renderSavedOutfits();
      renderStats();
      updateStorageIndicators();
      toast(
        affected.length > 0
          ? `Piece removed and ${affected.length} affected saved look${affected.length === 1 ? "" : "s"} deleted.`
          : "Piece removed."
      );
    } catch (err) {
      state.wardrobe = prevWardrobe;
      state.outfits = prevOutfits;
      toast(err?.message || "Could not remove piece.", true);
    } finally {
      hideBlockingSaveOverlay();
      if (yesBtn) yesBtn.disabled = false;
    }
  });

  $("#edit-photo-tabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-edit-photo-side]");
    if (!btn) return;
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    state.editPhotoSide = btn.dataset.editPhotoSide;
    state.editPhotoPreviewOriginal = false;
    syncEditModalPhotoUI(item);
  });

  $("#pdp-photo-quality-box")?.addEventListener("click", (e) => {
    const trigger = e.target.closest("[data-pdp-trigger]");
    if (!trigger) return;
    if (trigger.dataset.pdpTrigger === "replace-front") {
      $("#edit-front-photo-input")?.click();
    } else if (trigger.dataset.pdpTrigger === "add-back") {
      $("#edit-back-photo-btn")?.click();
    }
  });

  $("#pdp-stale-meta-box")?.addEventListener("click", (e) => {
    const trigger = e.target.closest("[data-pdp-trigger='rescan-item']");
    if (!trigger) return;
    const acc = $("#pdp-acc-rescan");
    if (acc) acc.open = true;
    $("#rescan-item-btn")?.click();
  });

  $("#edit-replace-front-photo-btn")?.addEventListener("click", () => $("#edit-front-photo-input")?.click());
  $("#edit-front-photo-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    try {
      const res = await processImageFile(file);
      const nextQuality = buildCombinedPhotoQuality({
        localQuality: res.photoQuality,
        aiScore: null,
        aiTip: "",
        aiRecommendBack: false,
        category: item.category,
        hasBack: Boolean(item.back_image_data),
      });
      const updated = {
        ...item,
        image_data: res.dataUrl,
        original_image_data: res.dataUrl,
        studio_generated_front: false,
        cutout_applied_front: false,
        photo_mode_front: "original",
        front_photo_quality: nextQuality,
        updated_at: new Date().toISOString(),
      };
      await persistItem(updated);
      state.editPhotoSide = "front";
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(updated);
      renderPdpSummary(updated);
      renderWardrobe();
      showPdpPhotoRescanBanner("front");
      toast(`Front photo updated — quality score: ${nextQuality.score}%.`);
    } catch (err) {
      toast(err.message || "Could not load front photo.", true);
    }
  });

  $("#edit-back-photo-btn")?.addEventListener("click", () => $("#edit-back-photo-input")?.click());
  $("#edit-back-photo-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    try {
      const processed = await processImageFile(file);
      const nextQuality = item.front_photo_quality
        ? syncPhotoQualityFlags(item.front_photo_quality, {
            category: item.category,
            hasBack: true,
          })
        : null;
      const updated = {
        ...item,
        back_image_data: processed.dataUrl,
        original_back_image_data: processed.dataUrl,
        studio_generated_back: false,
        photo_mode_back: "original",
        ...(nextQuality ? { front_photo_quality: nextQuality } : {}),
        updated_at: new Date().toISOString(),
      };
      await persistItem(updated);
      state.editPhotoSide = "back";
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(updated);
      renderPdpSummary(updated);
      renderWardrobe();
      showPdpPhotoRescanBanner("back");
      toast("Back photo added! Click Rescan below if you want AI to refresh details with Front + Back.");
    } catch (err) {
      toast(err.message || "Could not load back photo.", true);
    }
  });

  $("#edit-remove-back-btn")?.addEventListener("click", async () => {
    const rmBtn = $("#edit-remove-back-btn");
    if (rmBtn?.disabled) return;
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item || !item.back_image_data) return;
    const nextQuality = item.front_photo_quality
      ? syncPhotoQualityFlags(item.front_photo_quality, {
          category: item.category,
          hasBack: false,
        })
      : null;
    const updated = {
      ...item,
      back_image_data: "",
      original_back_image_data: "",
      studio_generated_back: false,
      ...(nextQuality ? { front_photo_quality: nextQuality } : {}),
      updated_at: new Date().toISOString(),
    };
    if (rmBtn) rmBtn.disabled = true;
    try {
      await persistItem(updated);
      state.editPhotoSide = "front";
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(updated);
      renderPdpSummary(updated);
      renderWardrobe();
      hidePdpPhotoRescanBanner();
      toast("Removed back photo.");
    } catch (err) {
      toast(err?.message || "Could not remove back photo.", true);
    } finally {
      if (rmBtn) rmBtn.disabled = false;
    }
  });

  $("#edit-cutout-photo-btn")?.addEventListener("click", async () => {
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    const side = state.editPhotoSide === "back" && item.back_image_data ? "back" : "front";
    const origKeep =
      side === "back"
        ? item.original_back_image_data || item.back_image_data
        : item.original_image_data || item.image_data;
    if (!origKeep) return;
    const btn = $("#edit-cutout-photo-btn");
    const idleLabel = side === "back" ? "✂ Free Cutout Back ($0)" : "✂ Free Cutout Front ($0)";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Loading cutout...";
    }
    try {
      const res = await runFreeCutoutOnDataUrl(origKeep, (statusMsg) => {
        if (btn && statusMsg) btn.textContent = statusMsg;
      });
      if (!res?.imageUrl || res.isEmpty) {
        toast("Free cutout looked empty — kept original photo.", true);
        return;
      }
      const updated = {
        ...item,
        ...(side === "back"
          ? {
              back_image_data: res.imageUrl,
              original_back_image_data: origKeep,
              studio_generated_back: false,
              photo_mode_back: "free-cutout",
            }
          : {
              image_data: res.imageUrl,
              original_image_data: origKeep,
              studio_generated_front: false,
              photo_mode_front: "free-cutout",
            }),
        updated_at: new Date().toISOString(),
      };
      await persistItem(updated);
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(updated);
      renderWardrobe();
      toast(`Created free ${side} blank-BG cutout ($0 on-device)!`);
    } catch (err) {
      toast(err?.message || "On-device cutout failed — kept original photo.", true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = idleLabel;
      }
    }
  });

  $("#edit-rebuild-photo-toggle-btn")?.addEventListener("click", () => {
    const box = $("#edit-rebuild-photo-box");
    if (!box) return;
    const opening = box.classList.contains("hidden");
    box.classList.toggle("hidden", !opening);
    if (opening) $("#edit-rebuild-context")?.focus();
  });

  $("#edit-rebuild-cancel-btn")?.addEventListener("click", () => {
    $("#edit-rebuild-photo-box")?.classList.add("hidden");
  });

  $("#edit-rebuild-context")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("#edit-rebuild-run-btn")?.click();
    }
  });

  $("#edit-rebuild-revert-btn")?.addEventListener("click", async () => {
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    const side = state.editPhotoSide === "back" && item.back_image_data ? "back" : "front";
    const orig = side === "back" ? item.original_back_image_data : item.original_image_data;
    if (!orig) return;
    const updated = {
      ...item,
      ...(side === "back"
        ? { back_image_data: orig, studio_generated_back: false, photo_mode_back: "original" }
        : { image_data: orig, studio_generated_front: false, photo_mode_front: "original" }),
      updated_at: new Date().toISOString(),
    };
    await persistItem(updated);
    state.editPhotoPreviewOriginal = false;
    syncEditModalPhotoUI(updated);
    renderWardrobe();
    toast(`Reverted ${side} photo to original.`);
  });

  $("#edit-rebuild-run-btn")?.addEventListener("click", async () => {
    const item = state.wardrobe.find((i) => i.id === $("#edit-id").value);
    if (!item) return;
    if (!hasEffectiveImageAi()) {
      toast("Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings (or use Free Cutout) to rebuild studio photos.", true);
      return;
    }
    const side = state.editPhotoSide === "back" && item.back_image_data ? "back" : "front";
    const sourceUrl =
      side === "back"
        ? item.original_back_image_data || item.back_image_data
        : item.original_image_data || item.image_data;
    const btn = $("#edit-rebuild-run-btn");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Generating...";
    }
    try {
      const res = await requestStudioPhoto({
        sourceDataUrl: sourceUrl,
        side,
        itemName: $("#edit-name")?.value.trim() || item.name,
        category: $("#edit-category")?.value || item.category,
        subcategory: $("#edit-subcategory")?.value || item.subcategory,
        primaryColor: state.editColors[0]?.name || item.primary_color || "",
        extraContext: $("#edit-rebuild-context")?.value.trim() || "",
      });
      if (!res?.imageUrl) {
        if (res?.spend_cap_exceeded) loadUserQuota();
        toast(res?.warning || "Could not generate studio photo.", true);
        return;
      }
      const origKeep =
        side === "back"
          ? item.original_back_image_data || item.back_image_data
          : item.original_image_data || item.image_data;
      const updated = {
        ...item,
        ...(side === "back"
          ? { back_image_data: res.imageUrl, original_back_image_data: origKeep, studio_generated_back: true, photo_mode_back: "ai-studio" }
          : { image_data: res.imageUrl, original_image_data: origKeep, studio_generated_front: true, photo_mode_front: "ai-studio" }),
        updated_at: new Date().toISOString(),
      };
      await persistItem(updated);
      state.editPhotoPreviewOriginal = false;
      syncEditModalPhotoUI(updated);
      renderWardrobe();
      $("#edit-rebuild-photo-box")?.classList.add("hidden");
      if ($("#edit-rebuild-context")) $("#edit-rebuild-context").value = "";
      toast(`Rebuilt ${side} studio photo with ${res.used_owner_key ? "Owner Paid Studio Image Key" : res.provider === "openai" ? "OpenAI" : "Gemini"}!`);
    } catch (err) {
      toast(err.message || "Could not generate studio photo.", true);
      if (/spend cap|\$10/i.test(String(err?.message || ""))) loadUserQuota();
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Generate Studio Photo";
      }
    }
  });

  // Upload & Dropzone -> Stage Photos
  const dropZone = $("#drop-zone");
  const photoInput = $("#photo-input");
  $("#pick-photos-btn").addEventListener("click", () => {
    if (state.stagedItems.length >= MAX_UPLOAD_BATCH_SIZE) {
      toast(
        `Batch limit reached (${MAX_UPLOAD_BATCH_SIZE}/${MAX_UPLOAD_BATCH_SIZE} staged). Scan or clear this batch before adding more photos.`,
        true
      );
      return;
    }
    photoInput.click();
  });
  photoInput.addEventListener("change", (e) => {
    handleSelectedFiles(e.target.files);
    e.target.value = "";
  });
  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("drag-over");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
    const dtItems = Array.from(e.dataTransfer?.items || []);
    const hasFolderDrop = dtItems.some((it) => {
      if (typeof it?.webkitGetAsEntry !== "function") return false;
      const entry = it.webkitGetAsEntry();
      return Boolean(entry && entry.isDirectory);
    });
    const droppedFiles = e.dataTransfer?.files || [];
    if (hasFolderDrop) {
      toast(
        `Whole-folder drops aren't supported — please batch-select up to ${MAX_UPLOAD_BATCH_SIZE} photos instead.`,
        true
      );
      const hasNonDirFile =
        Array.from(droppedFiles).some((f) => String(f?.type || "").startsWith("image/")) ||
        dtItems.some((it) => {
          if (it?.kind !== "file") return false;
          if (typeof it.webkitGetAsEntry === "function") {
            const entry = it.webkitGetAsEntry();
            return Boolean(entry && entry.isFile);
          }
          return false;
        });
      if (!hasNonDirFile) return;
      handleSelectedFiles(droppedFiles, { hadFolderDrop: true });
      return;
    }
    handleSelectedFiles(droppedFiles);
  });

  // Staged Photos Workspace (Type pre-tag & Front+Back pairing)
  $("#staged-grid")?.addEventListener("change", (e) => {
    const catSel = e.target.closest("[data-staged-cat]");
    if (catSel) {
      const item = state.stagedItems.find((s) => s.stagedId === catSel.dataset.stagedCat);
      if (item) {
        item.userCategory = catSel.value;
        if (["shoes", "accessories"].includes(item.userCategory)) {
          state.selectedStagedIds = state.selectedStagedIds.filter((id) => id !== item.stagedId);
          if (item.back) {
            state.stagedItems.push({ stagedId: uid(), front: item.back, back: null, userCategory: "" });
            item.back = null;
          }
        }
        renderStagedItems();
      }
      return;
    }
    const dupKeep = e.target.closest("[data-staged-dup-keep]");
    if (dupKeep) {
      const item = state.stagedItems.find((s) => s.stagedId === dupKeep.dataset.stagedDupKeep);
      if (item) {
        item.duplicateKeepAnyway = Boolean(dupKeep.checked);
        renderStagedItems();
      }
      return;
    }
    const cb = e.target.closest("[data-staged-select]");
    if (cb) {
      const id = cb.dataset.stagedSelect;
      if (cb.checked) {
        if (!state.selectedStagedIds.includes(id)) state.selectedStagedIds.push(id);
      } else {
        state.selectedStagedIds = state.selectedStagedIds.filter((x) => x !== id);
      }
      cb.closest(".staged-card")?.classList.toggle("is-selected", cb.checked);
      updateStagedPairButton();
    }
  });

  $("#staged-grid")?.addEventListener("click", (e) => {
    const rmBtn = e.target.closest("[data-staged-remove]");
    if (rmBtn) {
      const id = rmBtn.dataset.stagedRemove;
      state.stagedItems = state.stagedItems.filter((s) => s.stagedId !== id);
      state.selectedStagedIds = state.selectedStagedIds.filter((x) => x !== id);
      refreshStagedDuplicates().then(renderStagedItems);
      return;
    }
    const swapBtn = e.target.closest("[data-staged-swap]");
    if (swapBtn) {
      const item = state.stagedItems.find((s) => s.stagedId === swapBtn.dataset.stagedSwap);
      if (item && item.back) {
        const tmp = item.front;
        item.front = item.back;
        item.back = tmp;
        renderStagedItems();
      }
      return;
    }
    const unpairBtn = e.target.closest("[data-staged-unpair]");
    if (unpairBtn) {
      const idx = state.stagedItems.findIndex((s) => s.stagedId === unpairBtn.dataset.stagedUnpair);
      if (idx >= 0 && state.stagedItems[idx].back) {
        const backPhoto = state.stagedItems[idx].back;
        state.stagedItems[idx].back = null;
        state.stagedItems.splice(idx + 1, 0, {
          stagedId: uid(),
          front: backPhoto,
          back: null,
          userCategory: state.stagedItems[idx].userCategory || "",
        });
        renderStagedItems();
      }
    }
  });

  $("#pair-staged-btn")?.addEventListener("click", () => {
    if (state.selectedStagedIds.length !== 2) return;
    const [idA, idB] = state.selectedStagedIds;
    const idxA = state.stagedItems.findIndex((s) => s.stagedId === idA);
    const idxB = state.stagedItems.findIndex((s) => s.stagedId === idB);
    if (idxA < 0 || idxB < 0) return;
    const first = state.stagedItems[Math.min(idxA, idxB)];
    const second = state.stagedItems[Math.max(idxA, idxB)];
    first.back = second.front;
    if (!first.userCategory && second.userCategory) first.userCategory = second.userCategory;
    state.stagedItems.splice(Math.max(idxA, idxB), 1);
    state.selectedStagedIds = [];
    renderStagedItems();
    toast("Paired as Front + Back of the same piece!");
  });

  $("#remove-staged-dups-btn")?.addEventListener("click", async () => {
    const before = state.stagedItems.length;
    state.stagedItems = state.stagedItems.filter((s) => !s.preScanDuplicate || s.duplicateKeepAnyway);
    const removed = before - state.stagedItems.length;
    const validIds = new Set(state.stagedItems.map((s) => s.stagedId));
    state.selectedStagedIds = state.selectedStagedIds.filter((id) => validIds.has(id));
    await refreshStagedDuplicates();
    renderStagedItems();
    toast(`Removed ${removed} exact duplicate ${removed === 1 ? "photo" : "photos"}.`);
  });

  $("#clear-staged-btn")?.addEventListener("click", () => {
    state.stagedItems = [];
    state.selectedStagedIds = [];
    renderStagedItems();
  });

  $("#start-staged-scan-btn")?.addEventListener("click", runStagedBatchScan);

  // Scan Queue delegated interactions (category/subcat, custom subcat, multi-color, save/discard)
  $("#scan-queue").addEventListener("change", (e) => {
    const card = e.target.closest(".queue-card");
    if (!card) return;
    const idx = Number(card.dataset.qIdx);
    syncQueueDomFieldsToState(idx);

    if (e.target.dataset.qField === "category") {
      const cat = e.target.value;
      const q = state.scanQueue[idx];
      q.category = cat;
      q.subcategory = getSubcategoriesForCategory(cat)[0];
      if (!categoryUsesFit(cat)) {
        q.fit = "";
        if ((q.fabric || "").trim() === "Cotton") q.fabric = getDefaultMaterial(cat);
      } else {
        if (!q.fit) q.fit = "Regular";
        if ((q.fabric || "").trim() === "Leather") q.fabric = "Cotton";
      }
      if (q.front_photo_quality) {
        q.front_photo_quality = syncPhotoQualityFlags(q.front_photo_quality, {
          category: cat,
          hasBack: Boolean(q.back_image_data),
        });
      }
      renderScanQueue();
    } else if (e.target.dataset.qField === "subcategory") {
      const wrap = card.querySelector(`[data-q-new-subcat-wrap="${idx}"]`);
      if (e.target.value === "__new__") {
        wrap?.classList.remove("hidden");
        card.querySelector(`[data-q-new-subcat-input="${idx}"]`)?.focus();
      } else {
        wrap?.classList.add("hidden");
        state.scanQueue[idx].subcategory = e.target.value;
      }
    }
  });

  $("#scan-queue").addEventListener("input", (e) => {
    const pickerKey = e.target.dataset.qColorPicker;
    if (!pickerKey) return;
    const [qIdxStr, cIdxStr] = pickerKey.split(":");
    const qIdx = Number(qIdxStr);
    const cIdx = Number(cIdxStr);
    const q = state.scanQueue[qIdx];
    if (!q) return;
    q.colors = normalizeItemColors(q);
    const hx = e.target.value.toUpperCase();
    const name = nearestFashionColor(hx).name;
    q.colors[cIdx] = { hex: hx, name };
    const chip = e.target.closest(".color-picker-chip");
    const labelEl = chip?.querySelector(".chip-color-label");
    if (labelEl) labelEl.textContent = name;
  });

  $("#scan-queue").addEventListener("click", async (e) => {
    const rebuildToggleBtn = e.target.closest("[data-q-rebuild-toggle]");
    if (rebuildToggleBtn) {
      const [idxStr, side] = rebuildToggleBtn.dataset.qRebuildToggle.split(":");
      const idx = Number(idxStr);
      const q = state.scanQueue[idx];
      if (q) {
        syncQueueDomFieldsToState(idx);
        q.rebuildSide = q.rebuildSide === side ? "" : side;
        renderScanQueue();
        if (q.rebuildSide) {
          document.querySelector(`[data-q-rebuild-input="${idx}:${q.rebuildSide}"]`)?.focus();
        }
      }
      return;
    }
    const rebuildCancelBtn = e.target.closest("[data-q-rebuild-cancel]");
    if (rebuildCancelBtn) {
      const idx = Number(rebuildCancelBtn.dataset.qRebuildCancel);
      const q = state.scanQueue[idx];
      if (q) {
        syncQueueDomFieldsToState(idx);
        q.rebuildSide = "";
        renderScanQueue();
      }
      return;
    }
    const cutoutBtn = e.target.closest("[data-q-cutout]");
    if (cutoutBtn) {
      const [idxStr, side] = cutoutBtn.dataset.qCutout.split(":");
      const idx = Number(idxStr);
      const q = state.scanQueue[idx];
      if (!q) return;
      syncQueueDomFieldsToState(idx);
      const sourceUrl =
        side === "back"
          ? q.original_back_image_data || q.back_image_data
          : q.original_image_data || q.image_data;
      if (!sourceUrl) return;
      const idleText = side === "back" ? "✂ Cutout Back" : "✂ Cutout Front";
      cutoutBtn.disabled = true;
      cutoutBtn.textContent = "Loading...";
      try {
        const res = await runFreeCutoutOnDataUrl(sourceUrl, (statusMsg) => {
          if (statusMsg) cutoutBtn.textContent = statusMsg;
        });
        if (!res?.imageUrl || res.isEmpty) {
          toast("Free cutout looked empty — kept original photo.", true);
          return;
        }
        if (side === "back") {
          if (!q.original_back_image_data) q.original_back_image_data = q.back_image_data;
          q.back_image_data = res.imageUrl;
          q.studio_generated_back = false;
          q.photo_mode_back = "free-cutout";
        } else {
          if (!q.original_image_data) q.original_image_data = q.image_data;
          q.image_data = res.imageUrl;
          q.studio_generated_front = false;
          q.photo_mode_front = "free-cutout";
        }
        renderScanQueue();
        toast(`Created free ${side} blank-BG cutout ($0 on-device)!`);
      } catch (err) {
        toast(err?.message || "On-device cutout failed — kept original photo.", true);
      } finally {
        cutoutBtn.disabled = false;
        cutoutBtn.textContent = idleText;
      }
      return;
    }
    const revertPhotoBtn = e.target.closest("[data-q-revert-photo]");
    if (revertPhotoBtn) {
      const [idxStr, side] = revertPhotoBtn.dataset.qRevertPhoto.split(":");
      const idx = Number(idxStr);
      const q = state.scanQueue[idx];
      if (q) {
        syncQueueDomFieldsToState(idx);
        if (side === "back" && q.original_back_image_data) {
          q.back_image_data = q.original_back_image_data;
          q.studio_generated_back = false;
          q.photo_mode_back = "original";
        } else if (q.original_image_data) {
          q.image_data = q.original_image_data;
          q.studio_generated_front = false;
          q.photo_mode_front = "original";
        }
        renderScanQueue();
        toast(`Reverted ${side} photo to original.`);
      }
      return;
    }
    const rebuildRunBtn = e.target.closest("[data-q-rebuild-run]");
    if (rebuildRunBtn) {
      const [idxStr, side] = rebuildRunBtn.dataset.qRebuildRun.split(":");
      const idx = Number(idxStr);
      const q = state.scanQueue[idx];
      if (!q) return;
      if (!hasEffectiveImageAi()) {
        toast("Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings (or use Free Cutout) to rebuild studio photos.", true);
        return;
      }
      syncQueueDomFieldsToState(idx);
      const ctxInput = document.querySelector(`[data-q-rebuild-input="${idx}:${side}"]`);
      const extraContext = ctxInput?.value.trim() || "";
      const sourceUrl =
        side === "back"
          ? q.original_back_image_data || q.back_image_data
          : q.original_image_data || q.image_data;
      rebuildRunBtn.disabled = true;
      rebuildRunBtn.textContent = "Generating...";
      try {
        const res = await requestStudioPhoto({
          sourceDataUrl: sourceUrl,
          side,
          itemName: q.name || "",
          category: q.category || "",
          subcategory: q.subcategory || "",
          primaryColor: normalizeItemColors(q)[0]?.name || "",
          extraContext,
        });
        if (!res?.imageUrl) {
          if (res?.spend_cap_exceeded) loadUserQuota();
          toast(res?.warning || "Could not generate studio photo.", true);
          return;
        }
        if (side === "back") {
          if (!q.original_back_image_data) q.original_back_image_data = q.back_image_data;
          q.back_image_data = res.imageUrl;
          q.studio_generated_back = true;
          q.photo_mode_back = "ai-studio";
        } else {
          if (!q.original_image_data) q.original_image_data = q.image_data;
          q.image_data = res.imageUrl;
          q.studio_generated_front = true;
          q.photo_mode_front = "ai-studio";
        }
        q.rebuildSide = "";
        renderScanQueue();
        toast(`Rebuilt ${side} studio photo${res.used_owner_key ? " (Owner Paid Studio Image Key)" : ""}!`);
      } catch (err) {
        toast(err.message || "Could not generate studio photo.", true);
        if (/spend cap|\$10/i.test(String(err?.message || ""))) loadUserQuota();
      } finally {
        rebuildRunBtn.disabled = false;
        rebuildRunBtn.textContent = "Generate";
      }
      return;
    }
    const rmBtn = e.target.closest("[data-q-remove]");
    if (rmBtn) {
      state.scanQueue.splice(Number(rmBtn.dataset.qRemove), 1);
      renderScanQueue();
      return;
    }
    const addColorBtn = e.target.closest("[data-q-add-color]");
    if (addColorBtn) {
      const idx = Number(addColorBtn.dataset.qAddColor);
      syncQueueDomFieldsToState(idx);
      pickNewColor(addColorBtn, (picked) => {
        const q = state.scanQueue[idx];
        if (!q) return;
        q.colors = normalizeItemColors(q);
        if (!q.colors.some((c) => c.hex === picked.hex)) {
          q.colors.push(picked);
          renderScanQueue();
        }
      });
      return;
    }
    const rmColorBtn = e.target.closest("[data-q-remove-color]");
    if (rmColorBtn) {
      const [qIdxStr, cIdxStr] = rmColorBtn.dataset.qRemoveColor.split(":");
      const qIdx = Number(qIdxStr);
      const cIdx = Number(cIdxStr);
      syncQueueDomFieldsToState(qIdx);
      const q = state.scanQueue[qIdx];
      q.colors = normalizeItemColors(q);
      if (cIdx >= 0 && q.colors.length > 1) {
        q.colors.splice(cIdx, 1);
        renderScanQueue();
      }
      return;
    }
    const addSubBtn = e.target.closest("[data-q-add-subcat]");
    if (addSubBtn) {
      const idx = Number(addSubBtn.dataset.qAddSubcat);
      syncQueueDomFieldsToState(idx);
      const q = state.scanQueue[idx];
      const inputEl = document.querySelector(`[data-q-new-subcat-input="${idx}"]`);
      const created = await registerCustomSubcategory(q.category, inputEl?.value || "");
      if (created) {
        q.subcategory = created;
        renderScanQueue();
        toast(`Added subcategory "${created}".`);
      }
      return;
    }
    const rescanBtn = e.target.closest("[data-q-rescan]");
    if (rescanBtn) {
      const idx = Number(rescanBtn.dataset.qRescan);
      const q = state.scanQueue[idx];
      if (!q) return;
      const hintInput = document.querySelector(`[data-q-rescan-hint="${idx}"]`);
      const hint = String(hintInput?.value || "").trim();
      q.rescanHint = hint;
      const prevLabel = rescanBtn.textContent;
      rescanBtn.disabled = true;
      rescanBtn.textContent = "Rescanning…";
      try {
        const useKey = hasEffectiveTextAi();
        const isRasterFront = (q.image_data || "").startsWith("data:image/") && !q.image_data.startsWith("data:image/svg");
        const isRasterBack = (q.back_image_data || "").startsWith("data:image/") && !q.back_image_data.startsWith("data:image/svg");
        const [scanFront, scanBack] = await Promise.all([
          isRasterFront ? shrinkDataUrlForScan(q.original_image_data || q.image_data) : Promise.resolve(""),
          isRasterBack ? shrinkDataUrlForScan(q.original_back_image_data || q.back_image_data) : Promise.resolve(""),
        ]);
        const res = await api("/api/analyze", {
          method: "POST",
          body: JSON.stringify({
            image_data: scanFront,
            back_image_data: scanBack,
            filename: q.name,
            hint,
            user_category: q.qualityRejected ? "" : q.category || "",
            existing_subcategories: getAllSubcategoriesMap(),
            ...(useKey ? getAiPayload() : {}),
          }),
        });
        if (res.quota) applyQuotaUpdate(res.quota);
        const analysis = res.analysis || {};
        if (analysis.quality_ok === false) {
          q.qualityRejected = true;
          q.qualityReason = analysis.quality_reason || "Photo is still not clear enough — add more detail or enter manually.";
          toast(q.qualityReason, true);
        } else {
          state.scanQueue[idx] = {
            ...q,
            ...analysis,
            rescanHint: hint,
            qualityRejected: false,
            qualityReason: "",
            colors: normalizeItemColors(analysis),
            clarificationQuestion: analysis.clarification_question || "",
            clarificationField: analysis.clarification_field || "",
            clarificationOptions: Array.isArray(analysis.clarification_options) ? analysis.clarification_options : [],
            clarificationAnswered: !analysis.clarification_question,
          };
          toast(
            analysis.ai_warning
              ? `${analysis.ai_warning} Updated using Basic Scan.`
              : `Rescanned "${analysis.name || q.name}"${hint ? " with your extra info" : ""}!`
          );
        }
        renderScanQueue();
      } catch (err) {
        toast(`Rescan failed: ${err.message}`, true);
      } finally {
        if (rescanBtn.isConnected) {
          rescanBtn.disabled = false;
          rescanBtn.textContent = prevLabel || "↻ Rescan";
        }
      }
      return;
    }
    const manualBtn = e.target.closest("[data-q-manual]");
    if (manualBtn) {
      const idx = Number(manualBtn.dataset.qManual);
      if (state.scanQueue[idx]) {
        state.scanQueue[idx].qualityRejected = false;
        state.scanQueue[idx].manualBackup = true;
        renderScanQueue();
        document.querySelector(`.queue-card[data-q-idx="${idx}"] input[data-q-field="name"]`)?.focus();
        toast("Enter your item details manually and click Confirm & Add.");
      }
      return;
    }
    const answerBtn = e.target.closest("[data-q-answer]");
    if (answerBtn) {
      const rawVal = answerBtn.dataset.qAnswer;
      const colonIdx = rawVal.indexOf(":");
      const idx = Number(rawVal.slice(0, colonIdx));
      const answer = rawVal.slice(colonIdx + 1);
      const q = state.scanQueue[idx];
      if (q) {
        const field = q.clarificationField || "category";
        if (field === "category") {
          q.category = answer.toLowerCase();
          q.subcategory = getSubcategoriesForCategory(q.category)[0];
          q.name = `${q.colors?.[0]?.name || "Neutral"} ${q.subcategory}`;
          if (!categoryUsesFit(q.category)) {
            q.fit = "";
            if ((q.fabric || "").trim() === "Cotton") q.fabric = getDefaultMaterial(q.category);
          } else if (!q.fit) {
            q.fit = "Regular";
          }
          if (q.front_photo_quality) {
            q.front_photo_quality = syncPhotoQualityFlags(q.front_photo_quality, {
              category: q.category,
              hasBack: Boolean(q.back_image_data),
            });
          }
        } else {
          q[field] = answer;
        }
        q.clarificationAnswered = true;
        renderScanQueue();
        toast(`Updated ${field} to "${answer}".`);
      }
      return;
    }
    const attachBackBtn = e.target.closest("[data-q-attach-back]");
    if (attachBackBtn) {
      const idx = Number(attachBackBtn.dataset.qAttachBack);
      const q = state.scanQueue[idx];
      const existing = q?.duplicateMatch?.item;
      if (q && existing) {
        const nextQuality = existing.front_photo_quality
          ? syncPhotoQualityFlags(existing.front_photo_quality, {
              category: existing.category,
              hasBack: true,
            })
          : null;
        const updated = {
          ...existing,
          back_image_data: q.image_data,
          ...(nextQuality ? { front_photo_quality: nextQuality } : {}),
          updated_at: new Date().toISOString(),
        };
        await persistItem(updated);
        state.scanQueue.splice(idx, 1);
        renderScanQueue();
        renderWardrobe();
        toast(`Attached photo as Back view of "${existing.name}" — open the piece anytime to rescan with Front + Back.`);
      }
      return;
    }
    const keepDupBtn = e.target.closest("[data-q-keep-dup]");
    if (keepDupBtn) {
      const idx = Number(keepDupBtn.dataset.qKeepDup);
      if (state.scanQueue[idx]) {
        state.scanQueue[idx].duplicateConfirmed = true;
        renderScanQueue();
        toast("Marked to keep — you can save this piece to your wardrobe.");
      }
      return;
    }
    const saveBtn = e.target.closest("[data-q-save]");
    if (saveBtn) {
      await saveQueueItem(Number(saveBtn.dataset.qSave));
    }
  });

  /**
   * Prompts for confirmation and discards every item currently staged in the Scan Queue.
   * @returns {void}
   */
  const discardScanQueue = () => {
    if (!state.scanQueue.length || state.isSavingQueue) return;
    if (!confirm(`Discard all ${state.scanQueue.length} scanned pieces without saving?`)) return;
    state.scanQueue = [];
    renderScanQueue();
    toast("Cleared scan queue.");
  };

  $("#clear-queue-btn")?.addEventListener("click", discardScanQueue);
  $("#clear-queue-bottom-btn")?.addEventListener("click", discardScanQueue);

  $("#save-all-queue-btn")?.addEventListener("click", async () => {
    await saveAllQueueItems();
  });

  $("#save-all-queue-bottom-btn")?.addEventListener("click", async () => {
    await saveAllQueueItems();
  });

}
