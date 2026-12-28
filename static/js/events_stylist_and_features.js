/* Tanuki — DOM event wiring for Stats, Stylist, Trip Planner, Piece Suggester, Explore, Saved Looks, Calendar, Settings, and Shop Fit Check. */

import {
  computeOutfitWearInsights,
  formatReadableDate,
  parsePlainDate,
  shiftYearMonth,
  todayPlainDateStr,
} from "../calendar_utils.js";
import {
  CURRENT_SCHEMA_VERSION,
  DRIVE_DATA_FILENAME,
  DRIVE_FOLDER_NAME,
  GoogleDriveStore,
  LocalBrowserStore,
} from "../storage.js";
import { CURRENT_METADATA_VERSION } from "../wardrobe_utils.js";
import {
  $,
  $$,
  AI_PROVIDER_META,
  DEFAULT_ABOUT_ME,
  DEFAULT_COMFORT_TEMP_MAX_F,
  DEFAULT_COMFORT_TEMP_MIN_F,
  DRIVE_RENAME_DEFERRED_KEY,
  WARDROBE_PLACEHOLDER_IMG,
  actions,
  buildLightWardrobe,
  esc,
  fToInputTemp,
  getActiveKeyModalProvider,
  inputTempToF,
  isAdminOrDeveloper,
  normalizeModePref,
  normalizePalettePref,
  removePrefWithLegacy,
  renderSystemErrorLog,
  sessionErrorLog,
  showGlobalErrorToast,
  state,
  stripGarmentImages,
  toDisplayTemp,
  toast,
  uid,
  updateSystemErrorBadge,
} from "./state.js";
import {
  api,
  applyQuotaUpdate,
  getActiveImageProvider,
  getActiveTextProvider,
  getAiPayload,
  getProviderKey,
  hasEffectiveImageAi,
  hasEffectiveTextAi,
  hasPieceSuggesterAccess,
  hasTripPlannerAccess,
  lastCheckedKeys,
  lastFeatureResults,
  loadAdminUsage,
  loadUserQuota,
  renderQuotaMeters,
  resetAdminUserQuota,
  resetProviderFeatureCheck,
  runProviderFeatureCheck,
  runSystemHealthCheck,
  syncPhotoModeCards,
  syncStudioPhotoOptionUI,
  syncUserUI,
  verifyProviderKeyBeforeSave,
} from "./api_and_quota.js";
import {
  addShopCheckCandidateToWardrobe,
  clearShopCheckUrlError,
  getOutfitItemObjects,
  handleShopCheckFile,
  inferOutfitFormalityFromItems,
  logOutfitToDate,
  renderCalendarCustomComposer,
  renderCalendarDayPanel,
  renderCalendarMonthGrid,
  renderCalendarScanComposer,
  renderCalendarView,
  renderShopCheckBlockedNotice,
  resetShopCheckState,
  runOutfitPhotoMatch,
  runShopFitCheck,
  saveShopCheckCandidateToWishlist,
  setShopCheckMode,
} from "./calendar_and_shopcheck.js";
import {
  getAboutMeAiFields,
  getAboutMePayload,
  nearestFashionColor,
  normalizeAboutMe,
  normalizeComfortRange,
  renderStylistAboutMeBar,
  syncComfortRangeUI,
  syncOutdatedWardrobeItems,
  updateSkinDepthSwatch,
  upgradeWardrobeItem,
} from "./color_and_items.js";
import { applyAppearanceSettings, compressModelPhotoFile } from "./image_processing.js";
import { closeModal, openAiKeyModal, openItemModal } from "./item_modal.js";
import { renderStats } from "./stats_view.js";
import {
  addStarterBundle,
  flushBackgroundDriveSync,
  getStarterWardrobeItems,
  hasPendingBackgroundDriveSync,
  maybePromptDriveRename,
  persistAll,
  persistOutfit,
  persistSettingsOnly,
  removeCalendarLog,
  removeOutfit,
  removeStarterBundle,
  resetBackgroundDriveSync,
  showAuthScreen,
  updateStorageIndicators,
} from "./storage_sync.js";
import {
  applyExploreStyleToStylist,
  applySwap,
  clearActiveReferenceOutfit,
  generateMoreLikeOutfit,
  generateOutfits,
  generateSurpriseOutfit,
  getCurrentWeekInfo,
  getWeeklyTrendsPool,
  hideExploreAiNotice,
  isClientReferenceOutfitCompatible,
  loadMoreStylistOutfits,
  openSwapModal,
  renderExploreGrid,
  renderSavedOutfits,
  renderSavedPieceIdeas,
  renderStylistResults,
  resetStylistSession,
  showExploreAiNotice,
  updateTrendDesc,
} from "./stylist_and_explore.js";
import { getWardrobeItemLimit } from "./upload_scan.js";
import { renderWardrobe, setSettingsTab, switchView } from "./wardrobe_view.js";

const SETTINGS_DIRTY_FIELDS = [
  { id: "set-name", label: "Display Name", getSaved: () => (state.settings.name || "").trim(), isText: true },
  { id: "set-city", label: "Default City", getSaved: () => (state.settings.default_city || "").trim(), isText: true },
  { id: "set-unit", label: "Temperature Unit", getSaved: () => state.settings.preferred_unit || "F" },
  { id: "set-skin-depth", label: "Skin Depth", getSaved: () => normalizeAboutMe(state.settings.about_me).skin_depth },
  { id: "set-skin-undertone", label: "Skin Undertone", getSaved: () => normalizeAboutMe(state.settings.about_me).skin_undertone },
  { id: "set-face-shape", label: "Face Shape", getSaved: () => normalizeAboutMe(state.settings.about_me).face_shape },
  { id: "set-body-build", label: "Build", getSaved: () => normalizeAboutMe(state.settings.about_me).body_build },
  { id: "set-height", label: "Height", getSaved: () => normalizeAboutMe(state.settings.about_me).height, isText: true },
  { id: "set-weight", label: "Weight", getSaved: () => normalizeAboutMe(state.settings.about_me).weight, isText: true },
  { id: "set-silhouette-goal", label: "Silhouette Goal", getSaved: () => normalizeAboutMe(state.settings.about_me).silhouette_goal },
  {
    id: "comfort-range-field",
    label: "Temperature Comfort Range",
    getLive: () => {
      const minVal = $("#set-comfort-temp-min")?.value ?? DEFAULT_COMFORT_TEMP_MIN_F;
      const maxVal = $("#set-comfort-temp-max")?.value ?? DEFAULT_COMFORT_TEMP_MAX_F;
      return `${minVal}-${maxVal}`;
    },
    getSaved: () => {
      const am = normalizeAboutMe(state.settings.about_me);
      return `${am.comfort_temp_min_f ?? DEFAULT_COMFORT_TEMP_MIN_F}-${am.comfort_temp_max_f ?? DEFAULT_COMFORT_TEMP_MAX_F}`;
    },
  },
  { id: "set-style-notes", label: "Style Notes", getSaved: () => normalizeAboutMe(state.settings.about_me).style_notes, isText: true },
  { id: "set-ai-provider", label: "Text & Vision Provider", getSaved: () => state.settings.ai_provider || "auto" },
  { id: "set-image-provider", label: "Image Gen Provider", getSaved: () => state.settings.image_provider || "auto" },
];

let settingsSavedBarTimer = null;
const autoSavedFlashTimers = new WeakMap();

/**
 * Compares live manual-submit Settings form controls against `state.settings`, highlights changed fields,
 * and updates the sticky `#settings-save-bar` status, count, discard visibility, and save button labels.
 * @param {Object} [options] - Optional state flags.
 * @param {boolean} [options.justSaved=false] - When true and clean, briefly displays a saved confirmation state.
 * @returns {string[]} List of display labels for currently modified Settings fields.
 */
export function refreshSettingsDirtyState({ justSaved = false } = {}) {
  const dirtyLabels = [];

  for (const field of SETTINGS_DIRTY_FIELDS) {
    const el = document.getElementById(field.id);
    if (!el) continue;
    const liveVal = field.getLive
      ? String(field.getLive())
      : field.isText
      ? String(el.value ?? "").trim()
      : String(el.value ?? "");
    const savedVal = String(field.getSaved() ?? "");
    const isDirty = liveVal !== savedVal;
    if (isDirty) dirtyLabels.push(field.label);

    const fieldEl = el.closest(".field");
    if (!fieldEl) continue;
    fieldEl.classList.toggle("is-setting-dirty", isDirty);
    const labelSpan = fieldEl.querySelector(":scope > span");
    if (!labelSpan) continue;
    const existingBadge = labelSpan.querySelector(".setting-changed-badge");
    if (isDirty && !existingBadge) {
      const badge = document.createElement("span");
      badge.className = "setting-changed-badge";
      badge.textContent = "Changed";
      labelSpan.appendChild(badge);
    } else if (!isDirty && existingBadge) {
      existingBadge.remove();
    }
  }

  const isDirtyBar = dirtyLabels.length > 0;
  const saveBar = $("#settings-save-bar");
  const statusEl = $("#settings-dirty-status");
  const listEl = $("#settings-dirty-list");
  const discardBtn = $("#settings-discard-btn");
  const saveBtn = $("#settings-save-btn");
  const saveBottomBtn = $("#settings-save-bottom-btn");

  if (settingsSavedBarTimer && (isDirtyBar || justSaved)) {
    clearTimeout(settingsSavedBarTimer);
    settingsSavedBarTimer = null;
  }

  if (saveBar) {
    saveBar.classList.toggle("is-dirty", isDirtyBar);
    saveBar.classList.toggle("is-saved", Boolean(justSaved && !isDirtyBar));
  }
  if (statusEl) {
    if (isDirtyBar) {
      statusEl.textContent = `Unsaved changes · ${dirtyLabels.length} modified`;
    } else if (justSaved) {
      statusEl.textContent = "Preferences saved just now";
    } else {
      statusEl.textContent = "All preferences saved";
    }
  }
  if (listEl) {
    listEl.textContent = isDirtyBar
      ? dirtyLabels.join(", ")
      : "Changes to display, appearance, or profile will highlight clearly.";
  }
  discardBtn?.classList.toggle("hidden", !isDirtyBar);

  const btnLabel = isDirtyBar ? `Save Preferences (${dirtyLabels.length})` : "Save Preferences";
  if (saveBtn) saveBtn.textContent = btnLabel;
  if (saveBottomBtn) saveBottomBtn.textContent = btnLabel;

  if (justSaved && !isDirtyBar) {
    settingsSavedBarTimer = setTimeout(() => {
      settingsSavedBarTimer = null;
      const bar = $("#settings-save-bar");
      if (!bar || bar.classList.contains("is-dirty")) return;
      bar.classList.remove("is-saved");
      const status = $("#settings-dirty-status");
      if (status) status.textContent = "All preferences saved";
    }, 3000);
  }

  return dirtyLabels;
}

/**
 * Briefly flashes a "Saved" badge on an auto-saved Settings control's nearest `.field` or `.checkbox-row`
 * and updates `#settings-dirty-status` when no manual unsaved changes are pending.
 * @param {Element|null|undefined} targetEl - The control or card element that auto-saved.
 * @param {string} [label=""] - Human-readable setting label for the status bar message.
 * @returns {void}
 */
export function flashAutoSavedSetting(targetEl, label = "") {
  const container = targetEl?.closest?.(".checkbox-row, .field") || null;
  if (container) {
    const prevTimer = autoSavedFlashTimers.get(container);
    if (prevTimer) clearTimeout(prevTimer);

    container.classList.add("is-setting-saved-flash");
    const badgeHost = container.classList.contains("field")
      ? container.querySelector(":scope > span") || container
      : container.querySelector(":scope > span") || container;
    let badge = badgeHost.querySelector(".setting-saved-badge");
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "setting-saved-badge";
      badge.textContent = "Saved";
      badgeHost.appendChild(badge);
    }

    const timer = setTimeout(() => {
      autoSavedFlashTimers.delete(container);
      container.classList.remove("is-setting-saved-flash");
      badgeHost.querySelector(".setting-saved-badge")?.remove();
    }, 2400);
    autoSavedFlashTimers.set(container, timer);
  }

  const saveBar = $("#settings-save-bar");
  const statusEl = $("#settings-dirty-status");
  if (saveBar && !saveBar.classList.contains("is-dirty")) {
    if (settingsSavedBarTimer) {
      clearTimeout(settingsSavedBarTimer);
      settingsSavedBarTimer = null;
    }
    saveBar.classList.add("is-saved");
    if (statusEl) {
      statusEl.textContent = label ? `${label} saved` : "Preferences saved just now";
    }
    settingsSavedBarTimer = setTimeout(() => {
      settingsSavedBarTimer = null;
      const bar = $("#settings-save-bar");
      if (!bar || bar.classList.contains("is-dirty")) return;
      bar.classList.remove("is-saved");
      const status = $("#settings-dirty-status");
      if (status) status.textContent = "All preferences saved";
    }, 2400);
  }
}

/**
 * Attaches debounced `/api/cities` autocomplete dropdown behavior and keyboard navigation to a city input field.
 * @param {HTMLInputElement} inputEl - Text input element for city search.
 * @param {HTMLElement} listEl - Suggestion list container element.
 * @param {function(Object): void} [onSelected] - Optional callback invoked when a city suggestion is selected.
 * @returns {void}
 */
export function attachCityAutocomplete(inputEl, listEl, onSelected) {
  let timer = null;
  let currentItems = [];
  let activeIdx = -1;
  let reqSeq = 0;

  const spinnerEl = document.createElement("span");
  spinnerEl.className = "city-spinner hidden";
  spinnerEl.setAttribute("aria-hidden", "true");
  inputEl.parentElement?.appendChild(spinnerEl);

  const setLoading = (loading) => {
    spinnerEl.classList.toggle("hidden", !loading);
  };

  const closeList = () => {
    listEl.classList.add("hidden");
    listEl.innerHTML = "";
    currentItems = [];
    activeIdx = -1;
  };

  const renderList = (items) => {
    currentItems = items;
    activeIdx = -1;
    if (!items.length) {
      closeList();
      return;
    }
    listEl.innerHTML = items
      .map(
        (c, i) => `
        <button type="button" class="city-option" role="option" data-city-idx="${i}">
          <strong>${esc(c.name)}</strong>
          <span>${esc(c.subtitle || c.label)}</span>
        </button>
      `
      )
      .join("");
    listEl.classList.remove("hidden");
  };

  const pickItem = (idx) => {
    const chosen = currentItems[idx];
    if (!chosen) return;
    inputEl.value = chosen.label;
    reqSeq += 1;
    setLoading(false);
    closeList();
    if (onSelected) onSelected(chosen);
  };

  inputEl.addEventListener("input", () => {
    const q = inputEl.value.trim();
    clearTimeout(timer);
    reqSeq += 1;
    const mySeq = reqSeq;
    if (q.length < 2) {
      setLoading(false);
      closeList();
      return;
    }
    setLoading(true);
    timer = setTimeout(async () => {
      try {
        const data = await api(`/api/cities?q=${encodeURIComponent(q)}`);
        if (mySeq !== reqSeq) return;
        if (document.activeElement === inputEl) {
          renderList(data.cities || []);
        }
      } catch {
        if (mySeq === reqSeq) closeList();
      } finally {
        if (mySeq === reqSeq) setLoading(false);
      }
    }, 200);
  });

  inputEl.addEventListener("keydown", (e) => {
    if (listEl.classList.contains("hidden") || !currentItems.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % currentItems.length;
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeIdx = activeIdx <= 0 ? currentItems.length - 1 : activeIdx - 1;
    } else if (e.key === "Enter" && activeIdx >= 0) {
      e.preventDefault();
      pickItem(activeIdx);
      return;
    } else if (e.key === "Escape") {
      closeList();
      return;
    } else {
      return;
    }
    Array.from(listEl.querySelectorAll(".city-option")).forEach((el, idx) => {
      el.classList.toggle("active", idx === activeIdx);
    });
  });

  listEl.addEventListener("mousedown", (e) => {
    const opt = e.target.closest("[data-city-idx]");
    if (opt) {
      e.preventDefault();
      pickItem(Number(opt.dataset.cityIdx));
    }
  });

  document.addEventListener("click", (e) => {
    if (!inputEl.contains(e.target) && !listEl.contains(e.target)) {
      closeList();
    }
  });
}

/**
 * Serializes a generated trip packing plan for compact persistence in settings by stripping base64 item photos.
 * @param {Object} plan - Trip plan payload returned by `/api/trip-plan`.
 * @returns {Object} Lightweight serializable trip plan object.
 */
export function serializeTripPlan(plan) {
  const stripItem = stripGarmentImages;
  return {
    id: plan.savedTripId || uid(),
    created_at: plan.created_at || new Date().toISOString(),
    destination: plan.destination || "Upcoming Trip",
    days: plan.days || 4,
    temp_f: plan.temp_f ?? 68,
    condition: plan.condition || "mild",
    strategy: plan.strategy || "minimalist",
    strategy_info: plan.strategy_info || {},
    summary: plan.summary || {},
    packing_tips: Array.isArray(plan.packing_tips) ? plan.packing_tips : [],
    packing_list: (plan.packing_list || []).map(stripItem),
    days_plan: (plan.days_plan || []).map((d) => ({
      ...d,
      items: (d.items || []).map(stripItem),
    })),
  };
}

/**
 * Renders the user's saved trip packing plans list inside the Trip Planner view with open and delete controls.
 * @returns {void}
 */
export function renderSavedTrips() {
  const listEl = $("#saved-trips-list");
  const emptyEl = $("#saved-trips-empty");
  const countEl = $("#saved-trips-count");
  if (!listEl || !emptyEl || !countEl) return;
  const trips = Array.isArray(state.settings.saved_trips) ? state.settings.saved_trips : [];
  countEl.textContent = String(trips.length);
  emptyEl.classList.toggle("hidden", trips.length > 0);
  if (!trips.length) {
    listEl.innerHTML = "";
    return;
  }
  listEl.innerHTML = trips
    .map((t) => {
      const sum = t.summary || {};
      return `
        <article class="saved-trip-card">
          <div>
            <strong>${esc(t.destination || "Trip")} · ${Number(t.days || sum.total_days || 0)} Days</strong>
            <p class="muted" style="margin:2px 0 0;font-size:0.8rem;">
              ${esc(t.strategy_info?.label || t.strategy || "")} · ${toDisplayTemp(t.temp_f ?? 68)} (${esc(t.condition || "mild")})
            </p>
          </div>
          <div class="trip-summary-pills">
            <span class="stat-pill"><strong>${sum.unique_pieces ?? (t.packing_list || []).length}</strong> Pieces</span>
            <span class="stat-pill"><strong>${sum.pieces_saved ?? 0}</strong> Reuses Saved</span>
          </div>
          <div class="saved-trip-actions">
            <button type="button" class="btn btn-sm btn-primary" data-open-trip="${esc(t.id)}">Open Trip</button>
            <button type="button" class="btn btn-sm btn-danger" data-delete-trip="${esc(t.id)}">Delete</button>
          </div>
        </article>
      `;
    })
    .join("");

  listEl.querySelectorAll("[data-open-trip]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const trip = (state.settings.saved_trips || []).find((x) => x.id === btn.dataset.openTrip);
      if (!trip) return;
      renderTripPlanResults({ ...trip, savedTripId: trip.id });
      $("#trip-results")?.scrollIntoView({ behavior: "smooth", block: "start" });
      toast(`Opened saved trip "${trip.destination}".`);
    });
  });

  listEl.querySelectorAll("[data-delete-trip]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.deleteTrip;
      state.settings.saved_trips = (state.settings.saved_trips || []).filter((x) => x.id !== id);
      await persistSettingsOnly();
      renderSavedTrips();
      toast("Removed saved trip.");
    });
  });
}

/**
 * Renders a generated or reopened multi-day Trip Packing Plan with capsule packing list, daily outfits, and save actions.
 * @param {Object} plan - Trip plan payload to render.
 * @returns {void}
 */
export function renderTripPlanResults(plan) {
  const root = $("#trip-results");
  if (!root) return;
  const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
  const summary = plan.summary || {};
  const daysPlan = plan.days_plan || [];
  const packingList = plan.packing_list || [];

  if (!daysPlan.length) {
    root.innerHTML = `<div class="card empty-state"><h3>Not enough wardrobe pieces</h3><p>Add at least a top and bottom (or dress) plus shoes to generate a trip packing plan.</p></div>`;
    return;
  }

  const catLabels = {
    tops: "Tops",
    bottoms: "Bottoms",
    outerwear: "Outerwear",
    dresses: "Dresses",
    shoes: "Shoes",
    accessories: "Accessories",
  };
  const grouped = new Map();
  for (const item of packingList) {
    const cat = item.category || "tops";
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat).push(item);
  }

  const packingGroupsHtml = Array.from(grouped.entries())
    .map(([cat, list]) => {
      const rows = list
        .map((it) => {
          const full = byId.get(it.id) || it;
          const img = full.image_data || "";
          const daysText = (it.pack_days || []).map((d) => `D${d}`).join(", ");
          return `
            <div class="trip-pack-item">
              ${img ? `<img src="${esc(img)}" alt="${esc(full.name)}" />` : `<div class="trip-pack-swatch" style="background:${esc(full.primary_hex || "#3F3F46")}"></div>`}
              <div class="trip-pack-meta">
                <strong>${esc(full.name)}</strong>
                <small>${esc(full.primary_color || "")} · Worn <strong>${it.pack_uses}×</strong> (${esc(daysText)})</small>
              </div>
            </div>
          `;
        })
        .join("");
      return `
        <div class="trip-pack-group">
          <h4>${esc(catLabels[cat] || cat)} (${list.length})</h4>
          <div class="trip-pack-list">${rows}</div>
        </div>
      `;
    })
    .join("");

  const daysHtml = daysPlan
    .map((d) => {
      const piecesHtml = (d.items || [])
        .map((it) => {
          const full = byId.get(it.id) || it;
          const img = full.image_data || "";
          const isReused = (d.reused_pieces || []).includes(full.name);
          return `
            <div class="trip-day-piece">
              ${img ? `<img src="${esc(img)}" alt="${esc(full.name)}" />` : `<div class="trip-pack-swatch" style="background:${esc(full.primary_hex || "#3F3F46")}"></div>`}
              <span>${esc(full.name)}</span>
              ${isReused ? `<span class="trip-reuse-badge">Reused</span>` : ""}
            </div>
          `;
        })
        .join("");
      return `
        <article class="card trip-day-card">
          <div class="trip-day-head">
            <div>
              <span class="source-pill">Day ${d.day} · ${esc(d.occasion)}</span>
              <span class="muted" style="font-size:0.82rem;margin-left:8px;">${esc(d.harmony_type)} · Score ${d.score}</span>
            </div>
            <button type="button" class="btn btn-sm btn-secondary" data-save-trip-day="${d.day}">Save Look</button>
          </div>
          <div class="trip-day-pieces">${piecesHtml}</div>
          <p class="muted" style="margin:6px 0 0;font-size:0.86rem;">${esc(d.stylist_note || "")}</p>
        </article>
      `;
    })
    .join("");

  const isAlreadySaved = Boolean(
    plan.savedTripId && (state.settings.saved_trips || []).some((t) => t.id === plan.savedTripId)
  );
  const tipsHtml = (plan.packing_tips || []).map((t) => `<li>${esc(t)}</li>`).join("");

  root.innerHTML = `
    <div class="card trip-summary-card">
      <div class="trip-summary-top">
        <div>
          <h3>${esc(plan.destination || "Your Trip")} · ${summary.total_days} Days</h3>
          <p class="muted" style="margin:2px 0 0;">${esc(plan.strategy_info?.label || "")} · ${toDisplayTemp(plan.temp_f ?? 68)} (${esc(plan.condition || "mild")})</p>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <div class="trip-summary-pills">
            <span class="stat-pill"><strong>${summary.unique_pieces}</strong> Pieces Packed</span>
            <span class="stat-pill"><strong>${summary.pieces_saved}</strong> Reuses Saved</span>
            <span class="stat-pill"><strong>${summary.reused_pieces}</strong> Versatile Items</span>
          </div>
          <button type="button" id="save-current-trip-btn" class="btn btn-sm btn-primary" ${isAlreadySaved ? "disabled" : ""}>
            ${isAlreadySaved ? "Saved ✓" : "Save Trip"}
          </button>
        </div>
      </div>
      ${tipsHtml ? `<ul class="trip-tips-list">${tipsHtml}</ul>` : ""}
    </div>

    <div class="card stack-form">
      <h3 style="margin:0;">Packing Bag Checklist (${summary.unique_pieces} Pieces)</h3>
      <div class="trip-packing-grid">${packingGroupsHtml}</div>
    </div>

    <div class="stack-form">
      <h3 style="margin:0;">Day-by-Day Outfits</h3>
      ${daysHtml}
    </div>
  `;

  $("#save-current-trip-btn")?.addEventListener("click", async (e) => {
    const saveBtn = e.currentTarget;
    const savedObj = serializeTripPlan(plan);
    plan.savedTripId = savedObj.id;
    const existing = Array.isArray(state.settings.saved_trips) ? state.settings.saved_trips : [];
    state.settings.saved_trips = [savedObj, ...existing.filter((x) => x.id !== savedObj.id)];
    await persistSettingsOnly();
    renderSavedTrips();
    saveBtn.disabled = true;
    saveBtn.textContent = "Saved ✓";
    toast(`Saved "${savedObj.destination}" (${savedObj.days} days) to Saved Trips!`);
  });

  root.querySelectorAll("[data-save-trip-day]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const dayNum = Number(btn.dataset.saveTripDay);
      const dayObj = daysPlan.find((x) => x.day === dayNum);
      if (!dayObj) return;
      const outfit = {
        id: uid(),
        name: `${plan.destination || "Trip"} Day ${dayObj.day} (${dayObj.occasion})`,
        occasion: dayObj.occasion,
        weather_summary: `${toDisplayTemp(plan.temp_f ?? 68)} · ${plan.condition || "mild"}`,
        temperature_f: plan.temp_f ?? 68,
        trend_tag: "balanced",
        item_ids: dayObj.item_ids || [],
        styling_notes: dayObj.stylist_note || "",
        color_harmony: dayObj.harmony_type || "",
        tips_applied: [],
        is_favorite: false,
        wear_count: 0,
        created_at: new Date().toISOString(),
      };
      state.outfits = [outfit, ...state.outfits];
      await persistAll();
      renderSavedOutfits();
      updateStorageIndicators();
      btn.disabled = true;
      btn.textContent = "Saved ✓";
      toast(`Saved "${outfit.name}" to Saved Looks!`);
    });
  });
}

/**
 * Renders AI Closet Piece Suggester recommendations with matched existing wardrobe pieces and wishlist save buttons.
 * @param {Object} data - Response payload returned by `/api/suggest-pieces`.
 * @returns {void}
 */
export function renderSuggesterResults(data) {
  const root = $("#suggester-results");
  if (!root) return;
  const snap = data.closet_snapshot || {};
  const suggestions = data.suggestions || [];
  const savedIds = new Set((state.settings.saved_piece_ideas || []).map((x) => x.name));
  const findWardrobeMatch = (label) => {
    const low = String(label || "").trim().toLowerCase();
    if (!low) return null;
    return (
      state.wardrobe.find((i) => String(i.name || "").trim().toLowerCase() === low) ||
      state.wardrobe.find((i) => low.includes(String(i.name || "").trim().toLowerCase())) ||
      null
    );
  };

  const cardsHtml = suggestions
    .map((s) => {
      const isSaved = savedIds.has(s.name);
      const pairsHtml = (s.pairs_with || [])
        .map((p) => {
          const match = findWardrobeMatch(p);
          if (match) {
            return `<button type="button" class="stat-pill clickable" data-open-wardrobe-item="${esc(match.id)}" title="View ${esc(match.name)} details">${esc(p)}</button>`;
          }
          return `<span class="stat-pill">${esc(p)}</span>`;
        })
        .join("");
      const shopLinksHtml = (s.shop_links || [])
        .map(
          (lnk) =>
            `<a class="shop-link-pill" href="${esc(lnk.url)}" target="_blank" rel="noopener noreferrer">${esc(lnk.label)} ↗</a>`
        )
        .join("");
      return `
        <article class="card suggester-card">
          <div class="suggester-card-head">
            <div class="suggester-swatch-title">
              <div class="suggester-swatch" style="background:${esc(s.color_hex || "#556B2F")}"></div>
              <div>
                <h4 style="margin:0;">${esc(s.name)}</h4>
                <small class="muted">${esc(s.category || "")} · ${esc(s.subcategory || "")} · ${esc(s.color_name || "")}</small>
              </div>
            </div>
            <div class="suggester-card-badges">
              <span class="mini-tag">${esc(s.trend_tag || data.trend_label || "")}</span>
              ${s.est_price ? `<span class="stat-pill">Est. <strong>${esc(s.est_price)}</strong></span>` : ""}
              <span class="source-pill">+${Number(s.outfits_unlocked || 4)} Outfits</span>
            </div>
          </div>
          <p class="suggester-why">${esc(s.why_it_fits || "")}</p>
          ${s.deal_tip ? `<p class="suggester-deal-tip">💡 ${esc(s.deal_tip)}</p>` : ""}
          <div class="suggester-card-footer">
            <div class="suggester-pairs-wrap">
              ${
                pairsHtml
                  ? `<small class="muted">Pairs with in your closet:</small><div class="suggester-pairs">${pairsHtml}</div>`
                  : ""
              }
            </div>
            <div class="suggester-card-actions">
              ${shopLinksHtml}
              <button type="button" class="btn btn-sm btn-primary" data-save-idea-id="${esc(s.id)}" ${isSaved ? "disabled" : ""}>
                ${isSaved ? "Saved ✓" : "Save Idea"}
              </button>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  const aiSourceLabels = {
    gemini: "Gemini AI",
    openai: "OpenAI AI",
    claude: "Claude AI",
    owner: "Owner AI",
  };
  const isAiSource = Boolean(aiSourceLabels[data.source]);
  const showUpgradeCta = !isAiSource && !state.access?.is_guest && !hasEffectiveTextAi();
  root.innerHTML = `
    <div class="suggester-results-head">
      <div>
        <h3 style="margin:0;">Recommended Additions (${suggestions.length})</h3>
        <p class="muted" style="margin:2px 0 0;font-size:0.84rem;">
          ${isAiSource ? `Personalized with ${aiSourceLabels[data.source]}` : "Smart Wardrobe Gap & Trend Engine (Basic Rules)"} · Analyzed ${snap.total || 0} pieces (${snap.neutral_pct ?? 0}% Neutrals / ${snap.accent_pct ?? 0}% Accents)
        </p>
      </div>
      ${
        showUpgradeCta
          ? `<button type="button" class="btn btn-sm btn-secondary" data-jump-gemini-settings="true">Add AI Key in Settings →</button>`
          : ""
      }
    </div>
    <div class="suggester-grid">${cardsHtml}</div>
  `;

  root.querySelectorAll("[data-open-wardrobe-item]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openItemModal(btn.dataset.openWardrobeItem);
    });
  });

  root.querySelectorAll("[data-save-idea-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idea = suggestions.find((x) => x.id === btn.dataset.saveIdeaId);
      if (!idea) return;
      const cur = Array.isArray(state.settings.saved_piece_ideas) ? state.settings.saved_piece_ideas : [];
      if (!cur.some((x) => x.name === idea.name)) {
        state.settings.saved_piece_ideas = [idea, ...cur];
        await persistSettingsOnly();
        renderSavedPieceIdeas();
      }
      btn.disabled = true;
      btn.textContent = "Saved ✓";
      toast(`Saved "${idea.name}" to your Wishlist Ideas!`);
    });
  });
}

/**
 * Toggles the sample starter wardrobe bundle (adds starter pieces when absent, or removes them when already loaded).
 * @returns {Promise<void>}
 */
export async function seedStarter() {
  if (getStarterWardrobeItems().length > 0) {
    const removed = await removeStarterBundle();
    toast(`Removed ${removed} starter pieces from your wardrobe.`);
    return;
  }
  const limit = getWardrobeItemLimit();
  if (limit !== null && state.wardrobe.length >= limit) {
    toast(`Wardrobe limit reached (${limit}/${limit} items).`, true);
    return;
  }
  const count = await addStarterBundle();
  toast(`Added ${count} starter pieces (7 with Front + Back views) to your storage.`);
}

/**
 * Wires DOM event listeners for Stats drill-downs, Stylist controls/weather/calendar, Trip Planner, Piece Suggester, Explore, Saved Outfits, Outfit Calendar, Settings/Admin, and Shop Fit Check.
 * @returns {void}
 */
export function bindStylistAndFeatureEvents() {
  actions.renderSavedTrips = renderSavedTrips;
  actions.refreshSettingsDirtyState = refreshSettingsDirtyState;

  // Stats interactive drill-downs
  $("#stats-content").addEventListener("click", (e) => {
    const catRow = e.target.closest("[data-stat-jump-cat]");
    if (catRow) {
      state.catFilter = catRow.dataset.statJumpCat;
      state.subcatFilter = "all";
      $$("#category-chips .chip").forEach((c) => c.classList.toggle("active", c.dataset.cat === state.catFilter));
      renderWardrobe();
      switchView("wardrobe");
      return;
    }
    const subPill = e.target.closest("[data-stat-jump-subcat]");
    if (subPill) {
      state.catFilter = "all";
      state.subcatFilter = subPill.dataset.statJumpSubcat;
      $$("#category-chips .chip").forEach((c) => c.classList.toggle("active", c.dataset.cat === "all"));
      renderWardrobe();
      switchView("wardrobe");
      return;
    }
    const brandRow = e.target.closest("[data-stat-jump-brand]");
    if (brandRow) {
      state.catFilter = "all";
      state.brandFilter = brandRow.dataset.statJumpBrand;
      $$("#category-chips .chip").forEach((c) => c.classList.toggle("active", c.dataset.cat === "all"));
      renderWardrobe();
      switchView("wardrobe");
      return;
    }
    const seasonRow = e.target.closest("[data-stat-jump-season]");
    if (seasonRow) {
      state.seasonFilter = seasonRow.dataset.statJumpSeason;
      $("#wardrobe-season").value = state.seasonFilter;
      renderWardrobe();
      switchView("wardrobe");
      return;
    }
    const openItem = e.target.closest("[data-stat-open-item]");
    if (openItem) {
      openItemModal(openItem.dataset.statOpenItem);
      return;
    }
    const logFavBtn = e.target.closest("[data-stat-log-favorite-key]");
    if (logFavBtn) {
      const key = logFavBtn.dataset.statLogFavoriteKey;
      const activeYm = todayPlainDateStr().slice(0, 7);
      const insights = computeOutfitWearInsights(state.calendarLogs, state.outfits, state.wardrobe, activeYm);
      const fav = (insights.favoriteOutfits || []).find((f) => f.key === key);
      if (!fav) return;
      const validItemIds = (fav.itemIds || []).filter((id) => state.wardrobe.some((it) => it.id === id));
      const matchedOutfit = state.outfits.find((o) => o.id === key || o.name === fav.name);
      const formCode =
        fav.formalityLabel === "Formal"
          ? "formal"
          : fav.formalityLabel === "Semi-Formal"
          ? "semi_formal"
          : inferOutfitFormalityFromItems(getOutfitItemObjects(validItemIds));
      logOutfitToDate({
        date: todayPlainDateStr(),
        outfitId: matchedOutfit?.id || "",
        outfitName: fav.name || "Favorite Outfit",
        itemIds: validItemIds,
        formality: formCode,
      }).then(() => toast(`Logged "${fav.name}" to today on Outfit Calendar!`));
    }
  });


  /**
   * Re-checks the pinned vibe reference against current Stylist occasion/formality controls
   * and clears it automatically if the user switched to an incompatible experience.
   * @returns {void}
   */
  const recheckReferenceOutfitCompatibility = () => {
    if (!state.activeReferenceOutfit) return;
    const occasion = ($("#occ-input")?.value || "").trim();
    const rawForm = Number($("#stylist-formality-slider")?.value || 0);
    const targetForm = rawForm >= 1 && rawForm <= 5 ? rawForm : null;
    const compat = isClientReferenceOutfitCompatible(state.activeReferenceOutfit, occasion, targetForm);
    if (!compat.compatible) {
      clearActiveReferenceOutfit({ reason: compat.reason });
    }
  };

  // Stylist controls
  $("#occasion-pills").addEventListener("click", (e) => {
    const pill = e.target.closest("[data-occ]");
    if (!pill) return;
    $("#occ-input").value = pill.dataset.occ;
    $$("#occasion-pills .pill").forEach((p) => p.classList.toggle("active", p === pill));
    recheckReferenceOutfitCompatibility();
  });
  $("#occ-input")?.addEventListener("change", recheckReferenceOutfitCompatibility);

  $("#time-of-day-pills")?.addEventListener("click", (e) => {
    const pill = e.target.closest("[data-tod]");
    if (!pill) return;
    state.timeOfDay = pill.dataset.tod;
    if ($("#stylist-specific-time")) $("#stylist-specific-time").value = "";
    $$("#time-of-day-pills .pill").forEach((p) => p.classList.toggle("active", p === pill));
  });

  $("#stylist-specific-time")?.addEventListener("change", (e) => {
    const val = e.target.value;
    if (val) {
      $$("#time-of-day-pills .pill").forEach((p) => p.classList.remove("active"));
    } else {
      const target = state.timeOfDay || "all_day";
      $$("#time-of-day-pills .pill").forEach((p) => p.classList.toggle("active", p.dataset.tod === target));
    }
  });

  const WX_ICONS = {
    sunny: "☀️",
    cloudy: "⛅",
    rainy: "🌧️",
    windy: "💨",
    snowy: "❄️",
    hot: "🔥",
  };
  const WX_LABELS = {
    sunny: "Sunny",
    cloudy: "Mild / Cloudy",
    rainy: "Rainy",
    windy: "Windy",
    snowy: "Snowy",
    hot: "Hot / Humid",
  };

const STYLIST_FORMALITY_LABELS = {
  0: "Auto (Match Occasion)",
  1: "1 · Lounge / Relaxed",
  2: "2 · Casual (Tees & knits)",
  3: "3 · Smart Casual",
  4: "4 · Business / Dressy",
  5: "5 · Formal Event",
};

/**
 * Updates the Stylist formality slider label text to reflect the selected value (`0` = Auto, `1..5` = explicit formality level).
 * @returns {void}
 */
function syncStylistFormalitySliderUI() {
  const slider = $("#stylist-formality-slider");
  const labelEl = $("#stylist-formality-value");
  if (!slider || !labelEl) return;
  const val = Math.max(0, Math.min(5, Math.round(Number(slider.value || 0))));
  labelEl.textContent = STYLIST_FORMALITY_LABELS[val] || STYLIST_FORMALITY_LABELS[0];
}

function renderStylistWeatherWidget() {
    const root = $("#stylist-weather-widget");
    if (!root) return;
    if (state.stylistWeatherLoading) {
      root.innerHTML = `
        <div class="weather-widget-loading" role="status" aria-live="polite">
          <span class="weather-widget-spinner" aria-hidden="true"></span>
          <span>Updating weather for ${esc(state.stylistWeatherLoadingCity || "your location")}…</span>
        </div>
      `;
      return;
    }
    const wx = state.stylistWeather;
    const tempF = wx ? wx.temp_f : inputTempToF($("#wx-temp")?.value || 65);
    const cond = wx ? wx.condition : state.weatherCondition || "sunny";
    const icon = WX_ICONS[cond] || "☀️";
    const label = WX_LABELS[cond] || "Sunny";

    if (!wx) {
      const rawWind = ($("#wx-wind")?.value || "").trim();
      const windNum = rawWind !== "" ? Number(rawWind) : NaN;
      const manualWindText = Number.isFinite(windNum) && windNum > 0 ? ` · Wind ${Math.round(windNum)} mph` : "";
      root.innerHTML = `
        <div class="weather-widget-top">
          <div class="weather-widget-main">
            <span class="weather-widget-icon" aria-hidden="true">${icon}</span>
            <div>
              <div class="weather-widget-temp">${esc(toDisplayTemp(tempF))}</div>
              <div class="weather-widget-meta">${esc(label)}${esc(manualWindText)} · Select a city above for live full-day forecast</div>
            </div>
          </div>
        </div>
      `;
      return;
    }

    const highLow =
      wx.temp_max_f != null && wx.temp_min_f != null
        ? ` · H: ${toDisplayTemp(wx.temp_max_f)} / L: ${toDisplayTemp(wx.temp_min_f)}`
        : "";
    const windCue = wx.wind_mph >= 18 ? " (Windy)" : wx.wind_mph >= 12 ? " (Breezy)" : "";
    const windText = wx.wind_mph != null ? ` · Wind ${wx.wind_mph} mph${windCue}` : "";
    const slotsHtml = (wx.slots || [])
      .map(
        (s) => `
          <div class="weather-slot-chip" title="${esc(s.label)}: ${esc(WX_LABELS[s.condition] || s.condition)}${s.wind_mph != null ? ` · Wind ${s.wind_mph} mph` : ""}">
            <span class="muted">${esc(s.label)}</span>
            <span>${WX_ICONS[s.condition] || "⛅"} <strong>${esc(toDisplayTemp(s.temp_f))}</strong></span>
          </div>
        `
      )
      .join("");
    const alertsHtml = (wx.day_alerts || [])
      .map((a) => `<span class="weather-alert-pill">⚠️ ${esc(a)}</span>`)
      .join("");

    root.innerHTML = `
      <div class="weather-widget-top">
        <div class="weather-widget-main">
          <span class="weather-widget-icon" aria-hidden="true">${icon}</span>
          <div>
            <div class="weather-widget-temp">${esc(toDisplayTemp(tempF))}</div>
            <div class="weather-widget-meta"><strong>${esc(wx.city)}</strong> · ${esc(label)}${esc(highLow)}${esc(windText)}</div>
          </div>
        </div>
        ${slotsHtml ? `<div class="weather-widget-slots">${slotsHtml}</div>` : ""}
      </div>
      ${alertsHtml ? `<div class="weather-widget-alerts">${alertsHtml}</div>` : ""}
    `;
  }

  $("#wx-condition")?.addEventListener("change", (e) => {
    state.weatherCondition = e.target.value || "sunny";
    state.stylistWeather = null;
    renderStylistWeatherWidget();
  });

  $("#wx-temp")?.addEventListener("input", () => {
    state.stylistWeather = null;
    renderStylistWeatherWidget();
  });

  $("#wx-wind")?.addEventListener("input", () => {
    state.stylistWeather = null;
    renderStylistWeatherWidget();
  });

  renderStylistWeatherWidget();

  function toLocalIsoDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function getStylistDateInfo() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayIso = toLocalIsoDate(today);
    const raw = ($("#stylist-date")?.value || todayIso).trim();
    const parsed = new Date(`${raw}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) {
      return { iso: todayIso, offsetDays: 0, shortLabel: "Today" };
    }
    const diffDays = Math.round((parsed.getTime() - today.getTime()) / 86400000);
    const shortLabel =
      diffDays === 0
        ? "Today"
        : diffDays === 1
        ? "Tomorrow"
        : parsed.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    return { iso: raw, offsetDays: diffDays, shortLabel };
  }

  function setStylistDateByOffset(offsetDays) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + Number(offsetDays || 0));
    const iso = toLocalIsoDate(d);
    if ($("#stylist-date")) $("#stylist-date").value = iso;
    syncStylistDateUI();
    if ($("#wx-city")?.value.trim()) {
      fetchWeatherForCityInput(null, true);
    }
  }

  function syncStylistDateUI() {
    const info = getStylistDateInfo();
    $$("#stylist-date-pills .pill").forEach((p) => {
      p.classList.toggle("active", Number(p.dataset.dayOffset) === info.offsetDays);
    });
    const btnLabel = $("#stylist-date-btn-label");
    if (btnLabel) {
      const parsed = new Date(`${info.iso}T00:00:00`);
      const formatted = Number.isNaN(parsed.getTime())
        ? info.shortLabel
        : parsed.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
      btnLabel.textContent = info.offsetDays === 0 ? `📅 Today · ${formatted}` : `📅 ${formatted}`;
    }
    const hint = $("#stylist-date-hint");
    if (hint) {
      hint.textContent =
        info.offsetDays === 0
          ? "Planning for Today. Pick a future date to style with that day's forecast."
          : info.offsetDays > 0
          ? `Planning for ${info.shortLabel} (+${info.offsetDays} day${info.offsetDays === 1 ? "" : "s"}).`
          : `Planning for ${info.shortLabel}.`;
    }
  }

  let calViewYear = null;
  let calViewMonth = null;

  function closeStylistCalendar() {
    const popup = $("#stylist-calendar-popup");
    const btn = $("#stylist-date-btn");
    popup?.classList.add("hidden");
    btn?.setAttribute("aria-expanded", "false");
  }

  function renderStylistCalendar() {
    const popup = $("#stylist-calendar-popup");
    if (!popup) return;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const maxD = new Date(today);
    maxD.setDate(maxD.getDate() + 14);
    const todayIso = toLocalIsoDate(today);
    const maxIso = toLocalIsoDate(maxD);
    const selectedIso = $("#stylist-date")?.value || todayIso;

    if (calViewYear === null || calViewMonth === null) {
      const selDate = new Date(`${selectedIso}T00:00:00`);
      const base = Number.isNaN(selDate.getTime()) ? today : selDate;
      calViewYear = base.getFullYear();
      calViewMonth = base.getMonth();
    }

    const firstOfMonth = new Date(calViewYear, calViewMonth, 1);
    const monthTitle = firstOfMonth.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    const startWeekday = firstOfMonth.getDay();
    const daysInMonth = new Date(calViewYear, calViewMonth + 1, 0).getDate();

    let cellsHtml = "";
    for (let i = 0; i < startWeekday; i += 1) {
      cellsHtml += `<span></span>`;
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const d = new Date(calViewYear, calViewMonth, day);
      const iso = toLocalIsoDate(d);
      const disabled = iso < todayIso || iso > maxIso;
      const isSelected = iso === selectedIso;
      const isToday = iso === todayIso;
      cellsHtml += `<button type="button" class="cal-day-btn${isSelected ? " is-selected" : ""}${isToday ? " is-today" : ""}" data-cal-iso="${iso}" ${disabled ? "disabled" : ""}>${day}</button>`;
    }

    popup.innerHTML = `
      <div class="cal-head">
        <button type="button" class="cal-nav-btn" data-cal-nav="-1" aria-label="Previous month">‹</button>
        <span>${esc(monthTitle)}</span>
        <button type="button" class="cal-nav-btn" data-cal-nav="1" aria-label="Next month">›</button>
      </div>
      <div class="cal-weekdays">
        <span>Su</span><span>Mo</span><span>Tu</span><span>We</span><span>Th</span><span>Fr</span><span>Sa</span>
      </div>
      <div class="cal-days">${cellsHtml}</div>
    `;

    popup.querySelectorAll("[data-cal-nav]").forEach((navBtn) => {
      navBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const delta = Number(navBtn.dataset.calNav);
        const next = new Date(calViewYear, calViewMonth + delta, 1);
        calViewYear = next.getFullYear();
        calViewMonth = next.getMonth();
        renderStylistCalendar();
      });
    });

    popup.querySelectorAll("[data-cal-iso]").forEach((dayBtn) => {
      dayBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const iso = dayBtn.dataset.calIso;
        if ($("#stylist-date")) $("#stylist-date").value = iso;
        closeStylistCalendar();
        syncStylistDateUI();
        if ($("#wx-city")?.value.trim()) {
          fetchWeatherForCityInput(null, true);
        }
      });
    });
  }

  $("#stylist-date-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const popup = $("#stylist-calendar-popup");
    const btn = $("#stylist-date-btn");
    if (!popup || !btn) return;
    const isHidden = popup.classList.contains("hidden");
    if (isHidden) {
      const sel = new Date(`${($("#stylist-date")?.value || toLocalIsoDate(new Date()))}T00:00:00`);
      if (!Number.isNaN(sel.getTime())) {
        calViewYear = sel.getFullYear();
        calViewMonth = sel.getMonth();
      }
      renderStylistCalendar();
      popup.classList.remove("hidden");
      btn.setAttribute("aria-expanded", "true");
    } else {
      closeStylistCalendar();
    }
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".date-picker-wrap")) {
      closeStylistCalendar();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeStylistCalendar();
  });

  if ($("#stylist-date")) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    $("#stylist-date").value = toLocalIsoDate(today);
    syncStylistDateUI();
  }

  $("#stylist-date-pills")?.addEventListener("click", (e) => {
    const pill = e.target.closest(".pill[data-day-offset]");
    if (!pill) return;
    setStylistDateByOffset(Number(pill.dataset.dayOffset));
  });

  $("#stylist-date")?.addEventListener("change", () => {
    syncStylistDateUI();
    if ($("#wx-city")?.value.trim()) {
      fetchWeatherForCityInput(null, true);
    }
  });

  async function fetchWeatherForCityInput(coords = null, quietOnEmpty = false, { silentToast = false } = {}) {
    const city = $("#wx-city")?.value.trim() || "";
    if (!city && !coords) {
      if (!quietOnEmpty) toast("Enter a city name first.", true);
      return;
    }
    const dateInfo = getStylistDateInfo();
    const reqCityLabel = coords?.label || city;
    const reqKey = `${reqCityLabel.toLowerCase()}|${dateInfo.iso}`;
    const btn = $("#fetch-wx-btn");

    state.stylistWeatherLoading = true;
    state.stylistWeatherLoadingCity = reqCityLabel;
    state.stylistWeatherLoadingKey = reqKey;
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Updating...";
    }
    renderStylistWeatherWidget();

    try {
      const baseQs = coords
        ? `lat=${encodeURIComponent(coords.latitude)}&lon=${encodeURIComponent(coords.longitude)}&label=${encodeURIComponent(coords.label)}`
        : `city=${encodeURIComponent(city)}`;
      const qs = `${baseQs}&date=${encodeURIComponent(dateInfo.iso)}`;
      const wx = await api(`/api/weather?${qs}`);
      state.stylistWeather = wx;
      state.stylistWeatherFetchedAt = Date.now();
      state.stylistWeatherFetchedKey = `${String(wx.city || reqCityLabel).toLowerCase()}|${dateInfo.iso}`;
      if ($("#wx-city")) $("#wx-city").value = wx.city;
      if ($("#wx-temp")) $("#wx-temp").value = fToInputTemp(wx.temp_f);
      if ($("#wx-wind")) $("#wx-wind").value = wx.wind_mph != null ? String(wx.wind_mph) : "";
      state.weatherCondition = wx.outfit_condition || wx.condition;
      if ($("#wx-condition")) $("#wx-condition").value = state.weatherCondition;
      if (!silentToast) toast(`Weather updated: ${wx.summary}`);
    } catch (err) {
      if (!silentToast) toast(err.message, true);
    } finally {
      state.stylistWeatherLoading = false;
      state.stylistWeatherLoadingCity = "";
      state.stylistWeatherLoadingKey = "";
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Update";
      }
      renderStylistWeatherWidget();
    }
  }

  /**
   * Automatically fetches live weather when entering the Stylist view if a city is available
   * and cached weather is missing, stale (>15 min), or for a different city/date key.
   * @returns {void}
   */
  function ensureStylistWeatherLoaded() {
    const cityInput = $("#wx-city");
    if (cityInput && !cityInput.value.trim() && state.settings?.default_city) {
      cityInput.value = state.settings.default_city;
    }
    const city = (cityInput?.value || "").trim();
    if (!city || state.stylistWeatherLoading) return;
    const dateInfo = getStylistDateInfo();
    const key = `${city.toLowerCase()}|${dateInfo.iso}`;
    if (state.stylistWeatherLoadingKey === key) return;
    const isStale = Date.now() - (state.stylistWeatherFetchedAt || 0) > 15 * 60 * 1000;
    if (!state.stylistWeather || state.stylistWeatherFetchedKey !== key || isStale) {
      fetchWeatherForCityInput(null, true, { silentToast: true });
    }
  }
  actions.ensureStylistWeatherLoaded = ensureStylistWeatherLoaded;


  attachCityAutocomplete($("#wx-city"), $("#wx-city-suggestions"), (chosen) => {
    fetchWeatherForCityInput(chosen);
  });
  attachCityAutocomplete($("#set-city"), $("#set-city-suggestions"), () => {
    refreshSettingsDirtyState();
  });

  async function fetchTripWeather(coords = null) {
    const city = $("#trip-city").value.trim();
    if (!city && !coords) return toast("Enter a destination city first.", true);
    try {
      const qs = coords
        ? `lat=${encodeURIComponent(coords.latitude)}&lon=${encodeURIComponent(coords.longitude)}&label=${encodeURIComponent(coords.label)}`
        : `city=${encodeURIComponent(city)}`;
      const wx = await api(`/api/weather?${qs}`);
      $("#trip-city").value = wx.city;
      $("#trip-temp").value = fToInputTemp(wx.temp_f);
      if ($("#trip-condition")) $("#trip-condition").value = wx.condition || "mild";
      toast(`Destination weather updated: ${wx.summary}`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  attachCityAutocomplete($("#trip-city"), $("#trip-city-suggestions"), (chosen) => {
    fetchTripWeather(chosen);
  });
  $("#trip-fetch-wx-btn")?.addEventListener("click", () => fetchTripWeather());

  $("#trip-occasion-pills")?.addEventListener("click", (e) => {
    const pill = e.target.closest(".pill[data-trip-occ]");
    if (!pill) return;
    pill.classList.toggle("active");
  });




  $("#dev-tier-pills")?.addEventListener("click", async (e) => {
    const pill = e.target.closest(".pill[data-dev-tier]");
    if (!pill || !isAdminOrDeveloper()) return;
    const chosen = ["0", "1", "2", "3"].includes(pill.dataset.devTier) ? pill.dataset.devTier : "3";
    localStorage.setItem("tanuki_dev_tier_override", chosen);
    syncUserUI();
    await loadUserQuota();
    if (isAdminOrDeveloper()) {
      await loadAdminUsage();
    }
    toast(
      chosen === "0"
        ? "Admin preview switched to Tier 0 (Guest)."
        : chosen === "1"
        ? "Admin preview switched to Tier 1 (Free · Owner AI keys locked)."
        : chosen === "2"
        ? "Admin preview switched to Tier 2 (Paid · 100/wk throttle preview active)."
        : "Admin preview switched to Tier 3 (Admin · Unlimited, zero throttling)."
    );
  });

  $("#admin-refresh-usage-btn")?.addEventListener("click", async () => {
    const btn = $("#admin-refresh-usage-btn");
    if (btn) btn.disabled = true;
    try {
      await Promise.all([loadUserQuota(), loadAdminUsage()]);
      toast("Refreshed weekly AI usage stats.");
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("#admin-reset-my-quota-btn")?.addEventListener("click", async () => {
    const email = state.access?.email;
    if (!email) return;
    const btn = $("#admin-reset-my-quota-btn");
    if (btn) btn.disabled = true;
    try {
      await resetAdminUserQuota(email);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("#admin-usage-table-wrap")?.addEventListener("click", async (e) => {
    const resetSpendBtn = e.target.closest("[data-admin-reset-spend-email]");
    if (resetSpendBtn) {
      const email = resetSpendBtn.dataset.adminResetSpendEmail;
      if (!email) return;
      if (!confirm(`Reset lifetime estimated spend AND weekly AI counter for ${email}?`)) return;
      resetSpendBtn.disabled = true;
      try {
        await resetAdminUserQuota(email, true);
      } finally {
        resetSpendBtn.disabled = false;
      }
      return;
    }
    const btn = e.target.closest("[data-admin-reset-email]");
    if (!btn) return;
    const email = btn.dataset.adminResetEmail;
    if (!email) return;
    btn.disabled = true;
    try {
      await resetAdminUserQuota(email, false);
    } finally {
      btn.disabled = false;
    }
  });


  $("#suggester-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!hasPieceSuggesterAccess()) {
      toast("Piece Suggester requires a Tier 2 (Paid) or Tier 3 (Admin) account.", true);
      return;
    }
    const btn = $("#suggester-btn");
    btn.disabled = true;
    btn.textContent = "Finding New Pieces...";
    try {
      const lightWardrobe = buildLightWardrobe(state.wardrobe);
      const data = await api("/api/suggest-pieces", {
        method: "POST",
        body: JSON.stringify({
          wardrobe: lightWardrobe,
          goal: $("#suggester-goal").value || "expand_style",
          trend: $("#suggester-trend").value || "balanced",
          category: $("#suggester-category")?.value || "all",
          deal_pref: $("#suggester-deals")?.value || "any",
          max_budget: $("#suggester-budget")?.value || "",
          style_note: $("#suggester-note").value.trim(),
          ...getAiPayload(),
          ...getAboutMeAiFields({ includePhoto: false }),
        }),
      });
      renderSuggesterResults(data);
      if (data.ai_warning) {
        toast(`AI Suggester fallback: ${data.ai_warning} Used Smart Gap Engine instead.`, true);
      } else {
        toast(`Found ${data.suggestions?.length || 0} new piece ideas for your wardrobe!`);
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "Suggest Pieces for My Closet";
    }
  });

  $("#trip-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!hasTripPlannerAccess()) {
      toast("Trip Planner requires a Tier 2 (Paid) or Tier 3 (Admin) account.", true);
      return;
    }
    if (!state.wardrobe.length) {
      toast("Add pieces to your wardrobe first (or load starter pieces in Settings).", true);
      return;
    }
    const btn = $("#trip-plan-btn");
    btn.disabled = true;
    btn.textContent = "Building Packing Plan...";
    try {
      const selectedOccs = $$("#trip-occasion-pills .pill.active").map((p) => p.dataset.tripOcc).filter(Boolean);
      const lightWardrobe = buildLightWardrobe(state.wardrobe);
      const plan = await api("/api/trip-plan", {
        method: "POST",
        body: JSON.stringify({
          wardrobe: lightWardrobe,
          destination: $("#trip-city").value.trim() || "Upcoming Trip",
          days: Number($("#trip-days").value || 4),
          occasions: selectedOccs.length ? selectedOccs : ["Casual / Sightseeing"],
          temp_f: inputTempToF($("#trip-temp").value),
          condition: $("#trip-condition").value || "mild",
          strategy: $("#trip-strategy").value || "minimalist",
          ...getAiPayload(),
          ...getAboutMeAiFields({ includePhoto: false }),
        }),
      });
      renderTripPlanResults(plan);
      if (plan.ai_warning) {
        toast(`AI Packing Tips fallback: ${plan.ai_warning}`, true);
      } else {
        toast(`Built ${plan.summary?.total_days || 0}-day trip plan with ${plan.summary?.unique_pieces || 0} pieces!`);
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "Build Trip Packing Plan";
    }
  });

  $("#fetch-wx-btn").addEventListener("click", () => fetchWeatherForCityInput());

  $("#trend-select").addEventListener("change", updateTrendDesc);
  $("#wardrobe-sync-btn")?.addEventListener("click", syncOutdatedWardrobeItems);
  $("#generate-outfits-btn").addEventListener("click", () => generateOutfits());
  $("#surprise-me-btn")?.addEventListener("click", generateSurpriseOutfit);
  $("#stylist-clear-session-btn")?.addEventListener("click", resetStylistSession);

  syncStylistFormalitySliderUI();
  $("#stylist-formality-slider")?.addEventListener("input", syncStylistFormalitySliderUI);
  $("#stylist-formality-slider")?.addEventListener("change", () => {
    syncStylistFormalitySliderUI();
    recheckReferenceOutfitCompatibility();
  });

  $("#stylist-restyle-btn")?.addEventListener("click", () => generateOutfits({ isRestyle: true }));
  $("#stylist-refine-input")?.addEventListener("input", (e) => {
    const clearBtn = $("#stylist-refine-clear-btn");
    if (!clearBtn) return;
    const hasText = Boolean(String(e.target?.value || "").trim());
    const hasActive = Boolean(String(state.activeRefinementFeedback || "").trim());
    clearBtn.classList.toggle("hidden", !hasText && !hasActive);
  });
  $("#stylist-refine-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      generateOutfits({ isRestyle: true });
    }
  });
  $("#stylist-refine-clear-btn")?.addEventListener("click", () => {
    const input = $("#stylist-refine-input");
    if (input) input.value = "";
    state.activeRefinementFeedback = "";
    const activePill = $("#stylist-refine-active-pill");
    if (activePill) {
      activePill.textContent = "";
      activePill.classList.add("hidden");
    }
    $("#stylist-refine-clear-btn")?.classList.add("hidden");
  });
  $("#stylist-refine-chips")?.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-refine-nudge]");
    if (!chip) return;
    const nudge = chip.dataset.refineNudge || "";
    const input = $("#stylist-refine-input");
    if (input) input.value = nudge;
    generateOutfits({ isRestyle: true });
  });
  $("#stylist-about-me-toggle-btn")?.addEventListener("click", () => {
    const panel = $("#stylist-about-me-bar");
    const btn = $("#stylist-about-me-toggle-btn");
    if (!panel || !btn) return;
    const isHidden = panel.classList.toggle("hidden");
    const expanded = !isHidden;
    btn.setAttribute("aria-expanded", String(expanded));
    btn.textContent = expanded ? "About Me ▴" : "About Me ▾";
  });
  $("#stylist-advanced-btn")?.addEventListener("click", () => {
    const panel = $("#stylist-advanced-panel");
    const btn = $("#stylist-advanced-btn");
    if (!panel || !btn) return;
    const isHidden = panel.classList.toggle("hidden");
    const expanded = !isHidden;
    btn.setAttribute("aria-expanded", String(expanded));
    btn.textContent = expanded ? "Advanced ▴" : "Advanced ▾";
  });
  $("#clear-inspiration-btn")?.addEventListener("click", () => {
    state.activeInspiration = null;
    $("#stylist-inspiration-banner")?.classList.add("hidden");
  });
  $("#clear-ref-outfit-btn")?.addEventListener("click", () => {
    clearActiveReferenceOutfit();
  });

  // Explore Styles controls
  const setExploreGender = async (gender) => {
    state.settings.explore_model_gender = gender === "male" ? "male" : "female";
    applyAppearanceSettings();
    renderExploreGrid();
    await persistSettingsOnly();
    toast(`Explore lookbook set to ${state.settings.explore_model_gender === "male" ? "Male" : "Female"} models.`);
  };

  $("#explore-gender-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-explore-gender]");
    if (btn) setExploreGender(btn.dataset.exploreGender);
  });

  $("#setting-explore-gender-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-explore-gender]");
    if (!btn) return;
    setExploreGender(btn.dataset.exploreGender);
    flashAutoSavedSetting(btn, "Explore Lookbook Models");
  });

  const triggerModelPhotoPicker = () => $("#explore-model-photo-input")?.click();
  $("#explore-upload-photo-btn")?.addEventListener("click", triggerModelPhotoPicker);
  $("#setting-upload-model-btn")?.addEventListener("click", triggerModelPhotoPicker);

  $("#explore-model-photo-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      toast("Checking that your photo shows a person...");
      const { dataUrl, stats } = await compressModelPhotoFile(file);
      const check = await api("/api/validate-person-photo", {
        method: "POST",
        body: JSON.stringify({
          image_data: dataUrl,
          stats,
          ...getAiPayload(),
        }),
      });
      if (!check.valid) {
        toast(check.reason || "Please upload a clear photo of a person.", true);
        return;
      }
      state.settings.explore_model_photo = dataUrl;
      state.tryOnImages = {};
      (state.recommendations || []).forEach((o) => {
        if (o) {
          o.tryOnImageUrl = "";
          o.showTryOn = false;
        }
      });
      applyAppearanceSettings();
      renderStylistAboutMeBar();
      if (state.recommendations.length) renderStylistResults();
      await persistSettingsOnly();
      toast("Person photo verified! Enabled for Free Vision AI Stylist context & Paid Virtual Try-On in Explore and Outfit Stylist.");
    } catch (err) {
      toast(err.message || "Could not verify person photo.", true);
    }
  });

  const removeCustomModelPhoto = async () => {
    if (!state.settings.explore_model_photo) return;
    state.settings.explore_model_photo = "";
    state.tryOnImages = {};
    (state.recommendations || []).forEach((o) => {
      if (o) {
        o.tryOnImageUrl = "";
        o.showTryOn = false;
      }
    });
    applyAppearanceSettings();
    renderStylistAboutMeBar();
    renderExploreGrid();
    if (state.recommendations.length) renderStylistResults();
    await persistSettingsOnly();
    toast("Removed custom model photo.");
  };
  $("#explore-remove-photo-btn")?.addEventListener("click", removeCustomModelPhoto);
  $("#setting-remove-model-btn")?.addEventListener("click", removeCustomModelPhoto);

  $("#explore-category-tabs")?.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-explore-cat]");
    if (!tab) return;
    state.exploreCategory = tab.dataset.exploreCat;
    $$("#explore-category-tabs .pill").forEach((t) =>
      t.classList.toggle("active", t === tab)
    );
    renderExploreGrid();
  });

  $("#explore-weekly-ai-btn")?.addEventListener("click", async () => {
    const btn = $("#explore-weekly-ai-btn");
    btn.disabled = true;
    btn.textContent = "Generating 10 Weekly Trends...";
    try {
      const { weekKey } = getCurrentWeekInfo();
      const data = await api("/api/explore-weekly", {
        method: "POST",
        body: JSON.stringify({
          week_key: weekKey,
          gender: state.settings.explore_model_gender || "female",
        }),
      });
      if (Array.isArray(data.looks) && data.looks.length) {
        state.siteWeeklyTrends = { week_key: weekKey, looks: data.looks };
        state.settings.weekly_trends = null;
        await persistSettingsOnly();
        renderExploreGrid();
        toast(`Updated shared website Weekly 10 trends for ${weekKey}!`);
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "Refresh Weekly 10 (Site AI)";
    }
  });

  $("#explore-ai-notice")?.addEventListener("click", (e) => {
    if (e.target.closest("[data-dismiss-explore-notice]")) {
      hideExploreAiNotice({ restoreFocusTo: $("#explore-generate-btn") });
    }
  });

  $("#explore-generate-btn")?.addEventListener("click", async () => {
    const activeTxt = getActiveTextProvider();
    if (!hasEffectiveTextAi()) {
      toast("Add a Gemini, ChatGPT (OpenAI), or Claude API key in Settings to generate AI Fashion Trends looks.", true);
      switchView("account");
      setSettingsTab("advanced");
      openAiKeyModal("gemini");
      return;
    }
    const activeTxtLabel = activeTxt.key ? activeTxt.label : "Owner Free Vision Key ($0)";
    const btn = $("#explore-generate-btn");
    btn.disabled = true;
    btn.textContent = "Generating...";
    hideExploreAiNotice();
    try {
      const data = await api("/api/explore-generate", {
        method: "POST",
        body: JSON.stringify({
          gender: state.settings.explore_model_gender || "female",
          category: state.exploreCategory || "all",
          model_photo_data: state.settings.explore_model_photo || "",
          ...getAiPayload(),
          ...getAboutMeAiFields({ includePhoto: false }),
        }),
      });
      if (data?.quota) applyQuotaUpdate(data.quota);
      if (data.look) {
        const { weekKey } = getCurrentWeekInfo();
        const currentPool = getWeeklyTrendsPool();
        const updated = [data.look, ...currentPool].slice(0, 10);
        state.settings.weekly_trends = { week_key: weekKey, looks: updated };
        await persistSettingsOnly();
        renderExploreGrid();
        if (data.spend_cap_exceeded || data.look.image_spend_cap_exceeded) {
          loadUserQuota();
          const warnText = data.look.image_warning || "Paid Studio Budget cap ($10.00) reached — showing stock preview.";
          showExploreAiNotice({
            title: `Paid Studio Budget Cap Reached`,
            detail: `${warnText} Free Vision concepts & local tools keep working.`,
            kind: "warn",
          });
          toast(warnText, true);
        } else if (data.look.image_warning) {
          showExploreAiNotice({
            title: `Look concept generated with ${activeTxtLabel}`,
            detail: `Showing stock preview image for "${data.look.title}": ${data.look.image_warning}`,
            kind: "warn",
          });
          toast(`Generated "${data.look.title}" concept, but AI image failed: ${data.look.image_warning}`, true);
        } else {
          hideExploreAiNotice();
          toast(
            data.look.imageGeneratedByUserKey
              ? `Generated "${data.look.title}" using your ${data.look.imageProvider === "openai" ? "OpenAI" : "Gemini"} API key!`
              : `Generated "${data.look.title}" concept using ${activeTxtLabel}!`
          );
        }
      }
    } catch (err) {
      toast(err.message, true);
      if (/spend cap|\$10/i.test(String(err?.message || ""))) loadUserQuota();
    } finally {
      btn.disabled = false;
      btn.textContent = "+ Generate AI Look (My Key)";
    }
  });

  const handleTrendsGridClick = async (e) => {
    const createBtn = e.target.closest("[data-create-from-explore]");
    if (createBtn) {
      applyExploreStyleToStylist(createBtn.dataset.createFromExplore);
      return;
    }
    const tryOnBtn = e.target.closest("[data-tryon-trend]");
    if (tryOnBtn) {
      const id = tryOnBtn.dataset.tryonTrend;
      const customPhoto = String(state.settings.explore_model_photo || "").trim();
      if (!customPhoto) {
        toast("Upload a photo of a person first using '+ My Model Photo' above.", true);
        return;
      }
      if (!hasEffectiveImageAi()) {
        toast("Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate Virtual Try-On images.", true);
        switchView("account");
        setSettingsTab("advanced");
        openAiKeyModal("openai");
        return;
      }
      const found = getWeeklyTrendsPool().find((t) => t.id === id);
      if (!found) return;
      tryOnBtn.disabled = true;
      tryOnBtn.textContent = "Generating...";
      hideExploreAiNotice();
      try {
        const res = await api("/api/explore-tryon", {
          method: "POST",
          body: JSON.stringify({
            title: found.title,
            pieces: found.pieces || [],
            model_photo_data: customPhoto,
            ...getAiPayload(),
          }),
        });
        if (res?.quota) applyQuotaUpdate(res.quota);
        if (res.imageUrl) {
          state.tryOnImages[id] = res.imageUrl;
          renderExploreGrid();
          hideExploreAiNotice();
          toast(`Generated "${found.title}" on your photo using ${res.provider === "openai" ? "OpenAI" : "Gemini"}!`);
        } else {
          if (res?.spend_cap_exceeded) loadUserQuota();
          const msg = res.image_warning || res.error || "Could not generate try-on image with your API key.";
          showExploreAiNotice({
            title: res?.spend_cap_exceeded
              ? `Paid Studio Budget Cap Reached`
              : `Try-on image failed for "${found.title}"`,
            detail: msg,
            kind: res?.spend_cap_exceeded ? "warn" : "fail",
          });
          toast(msg, true);
        }
      } catch (err) {
        if (/spend cap|\$10/i.test(String(err?.message || ""))) loadUserQuota();
        const msg = err?.message || "Could not generate try-on image. Check your Owner Paid Image Key or personal Gemini / OpenAI key in Settings.";
        showExploreAiNotice({
          title: `Try-on image failed for "${found.title}"`,
          detail: msg,
          kind: "fail",
        });
        toast(msg, true);
      } finally {
        tryOnBtn.disabled = false;
        tryOnBtn.textContent = "Try On (My Photo · Paid AI)";
      }
      return;
    }
    const saveBtn = e.target.closest("[data-toggle-save-trend]");
    if (saveBtn) {
      const id = saveBtn.dataset.toggleSaveTrend;
      const saved = Array.isArray(state.settings.saved_trends) ? [...state.settings.saved_trends] : [];
      const existingIdx = saved.findIndex((t) => t.id === id);
      if (existingIdx >= 0) {
        saved.splice(existingIdx, 1);
        state.settings.saved_trends = saved;
        await persistSettingsOnly();
        renderExploreGrid();
        toast("Removed from Saved Trends.");
      } else {
        const found = getWeeklyTrendsPool().find((t) => t.id === id);
        if (found) {
          // Do not save photos into Saved Trends — keep only the style formula metadata
          const { imageUrl, image_data, model_photo_data, imageGeneratedByUserKey, ...trendWithoutPhoto } = found;
          saved.unshift({ ...trendWithoutPhoto, saved_at: new Date().toISOString() });
          state.settings.saved_trends = saved;
          await persistSettingsOnly();
          renderExploreGrid();
          toast(`Saved "${found.title}" to Saved Trends (without photo).`);
        }
      }
      return;
    }
    const rmBtn = e.target.closest("[data-remove-saved-trend]");
    if (rmBtn) {
      const id = rmBtn.dataset.removeSavedTrend;
      state.settings.saved_trends = (state.settings.saved_trends || []).filter((t) => t.id !== id);
      await persistSettingsOnly();
      renderExploreGrid();
      toast("Removed from Saved Trends.");
    }
  };

  $("#explore-grid")?.addEventListener("click", handleTrendsGridClick);
  $("#saved-trends-grid")?.addEventListener("click", handleTrendsGridClick);

  $("#stylist-results").addEventListener("click", async (e) => {
    const viewBtn = e.target.closest("[data-outfit-view]");
    if (viewBtn) {
      const outfit = state.recommendations[Number(viewBtn.dataset.outfitIdx)];
      if (!outfit || !outfit.tryOnImageUrl) return;
      outfit.showTryOn = viewBtn.dataset.outfitView === "tryon";
      renderStylistResults();
      return;
    }
    const tryOnBtn = e.target.closest("[data-tryon-outfit]");
    if (tryOnBtn) {
      const idx = Number(tryOnBtn.dataset.tryonOutfit);
      const outfit = state.recommendations[idx];
      if (!outfit || outfit.tryOnLoading) return;
      const customPhoto = String(state.settings.explore_model_photo || "").trim();
      if (!customPhoto) {
        toast("Upload a profile photo first in Settings → About Me (Paid feature for Virtual Try-On).", true);
        switchView("account");
        setSettingsTab("basic");
        $("#about-me-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      if (!hasEffectiveImageAi()) {
        toast("Virtual Try-On is a Paid feature. Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings (or sign in with a Paid/Admin account).", true);
        switchView("account");
        setSettingsTab("advanced");
        openAiKeyModal("openai");
        return;
      }
      const itemsList = Array.isArray(outfit.items) ? outfit.items : [];
      const pieceNames = itemsList.map((p) => String(p.name || "").trim()).filter(Boolean);
      const cardTitle = pieceNames.length ? pieceNames.slice(0, 2).join(" & ") : `Look #${idx + 1}`;
      const aboutMe = getAboutMePayload();
      outfit.tryOnLoading = true;
      renderStylistResults();
      try {
        const res = await api("/api/outfit-tryon", {
          method: "POST",
          body: JSON.stringify({
            title: cardTitle,
            pieces: itemsList.map((p) => ({
              name: p.name || "",
              category: p.category || "",
              subcategory: p.subcategory || "",
              primary_color: p.primary_color || "",
              fabric: p.fabric || "",
              fit: p.fit || "",
            })),
            model_photo_data: customPhoto,
            ...(aboutMe ? { about_me: aboutMe } : {}),
            ...getAiPayload(),
          }),
        });
        if (res?.quota) applyQuotaUpdate(res.quota);
        if (res.imageUrl) {
          outfit.tryOnImageUrl = res.imageUrl;
          outfit.showTryOn = true;
          toast(`Generated virtual try-on for "${cardTitle}" using ${res.provider === "openai" ? "OpenAI" : "Gemini"}!`);
        } else {
          if (res?.spend_cap_exceeded) loadUserQuota();
          toast(res.image_warning || res.error || "Could not generate virtual try-on image.", true);
        }
      } catch (err) {
        if (/spend cap|\$10/i.test(String(err?.message || ""))) loadUserQuota();
        toast(err?.message || "Could not generate virtual try-on image.", true);
      } finally {
        outfit.tryOnLoading = false;
        if (state.recommendations.includes(outfit)) renderStylistResults();
      }
      return;
    }
    const loadMoreBtn = e.target.closest("#stylist-load-more-btn");
    if (loadMoreBtn) {
      await loadMoreStylistOutfits();
      return;
    }
    const moreLikeBtn = e.target.closest("[data-more-like-outfit]");
    if (moreLikeBtn) {
      await generateMoreLikeOutfit(Number(moreLikeBtn.dataset.moreLikeOutfit));
      return;
    }
    const swapBtn = e.target.closest("[data-swap-outfit]");
    if (swapBtn) {
      openSwapModal(
        Number(swapBtn.dataset.swapOutfit),
        swapBtn.dataset.swapCat,
        swapBtn.dataset.swapItemId || null,
        swapBtn.dataset.swapRole || ""
      );
      return;
    }
    const inspectBtn = e.target.closest("[data-stylist-inspect-item]");
    if (inspectBtn) {
      const pieceId = inspectBtn.dataset.stylistInspectItem;
      const outfitIdx = Number(inspectBtn.dataset.stylistInspectOutfit);
      const outfit = Number.isInteger(outfitIdx) ? state.recommendations[outfitIdx] : null;
      const validWardrobeIds = new Set(state.wardrobe.map((i) => i.id));
      const navIds = Array.isArray(outfit?.items)
        ? outfit.items.map((p) => p.id).filter((id) => validWardrobeIds.has(id))
        : [];
      if (pieceId && validWardrobeIds.has(pieceId)) {
        openItemModal(pieceId, {
          navIds: navIds.length ? navIds : [pieceId],
          navLabel: "Stylist",
        });
      }
      return;
    }
    const logBtn = e.target.closest("[data-log-stylist-outfit]");
    if (logBtn) {
      const idx = Number(logBtn.dataset.logStylistOutfit);
      const outfit = state.recommendations[idx];
      if (!outfit) return;
      const occ = $("#occ-input").value.trim() || "Styled Look";
      const itemsList = Array.isArray(outfit.items) ? outfit.items : getOutfitItemObjects(outfit.item_ids || []);
      await logOutfitToDate({
        date: todayPlainDateStr(),
        outfitName: `${occ} — ${outfit.harmony_type}`,
        itemIds: outfit.item_ids || itemsList.map((i) => i.id),
        formality: inferOutfitFormalityFromItems(itemsList),
        notes: outfit.stylist_note || "",
      });
      toast("Logged to today on Outfit Calendar!");
      return;
    }
    const saveBtn = e.target.closest("[data-open-save-outfit]");
    if (saveBtn) {
      const idx = Number(saveBtn.dataset.openSaveOutfit);
      const outfit = state.recommendations[idx];
      if (!outfit) return;
      state.pendingSaveOutfitIndex = idx;
      const occ = $("#occ-input").value.trim() || "Everyday Look";
      $("#save-outfit-name").value = `${occ} — ${outfit.harmony_type}`;
      $("#save-outfit-occasion").value = occ;
      $("#save-outfit-notes").value = outfit.stylist_note || "";
      $("#save-outfit-modal").classList.remove("hidden");
    }
  });

  $("#swap-options-list").addEventListener("click", (e) => {
    const opt = e.target.closest("[data-pick-swap-id]");
    if (opt) applySwap(opt.dataset.pickSwapId);
  });

  $("#save-outfit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const outfit = state.recommendations[state.pendingSaveOutfitIndex];
    if (!outfit) return;
    const tempF = inputTempToF($("#wx-temp").value);
    const dateInfo = getStylistDateInfo();
    const wxSummary =
      dateInfo.offsetDays > 0
        ? `${dateInfo.shortLabel} · ${toDisplayTemp(tempF)} · ${state.weatherCondition}`
        : `${toDisplayTemp(tempF)} · ${state.weatherCondition}`;
    const saved = {
      id: uid(),
      name: $("#save-outfit-name").value.trim(),
      occasion: $("#save-outfit-occasion").value.trim(),
      planned_date: dateInfo.offsetDays > 0 ? dateInfo.iso : "",
      weather_summary: wxSummary,
      temperature_f: tempF,
      trend_tag: $("#trend-select").value,
      item_ids: outfit.item_ids,
      styling_notes: $("#save-outfit-notes").value.trim(),
      color_harmony: outfit.harmony_type,
      tips_applied: outfit.tips_applied,
      is_favorite: $("#save-outfit-fav").checked,
      wear_count: 0,
      created_at: new Date().toISOString(),
    };
    await persistOutfit(saved);
    closeModal("save-outfit-modal");
    renderSavedOutfits();
    renderStats();
    updateStorageIndicators();
    toast("Outfit saved to Saved Looks!");
  });

  // Saved Looks
  $("#fav-filter-btn").addEventListener("click", (e) => {
    state.favOnly = !state.favOnly;
    e.currentTarget.classList.toggle("btn-primary", state.favOnly);
    e.currentTarget.classList.toggle("btn-secondary", !state.favOnly);
    renderSavedOutfits();
  });

  $("#saved-grid").addEventListener("click", async (e) => {
    const logBtn = e.target.closest("[data-log-saved-outfit]");
    if (logBtn) {
      const o = state.outfits.find((x) => x.id === logBtn.dataset.logSavedOutfit);
      if (!o) return;
      await logOutfitToDate({
        date: todayPlainDateStr(),
        outfitId: o.id,
        outfitName: o.name,
        itemIds: o.item_ids || [],
        formality: inferOutfitFormalityFromItems(getOutfitItemObjects(o.item_ids || [])),
        notes: o.styling_notes || "",
      });
      toast(`Logged "${o.name}" to today on Outfit Calendar!`);
      return;
    }
    const favBtn = e.target.closest("[data-toggle-fav]");
    if (favBtn) {
      const o = state.outfits.find((x) => x.id === favBtn.dataset.toggleFav);
      if (!o) return;
      await persistOutfit({ ...o, is_favorite: !o.is_favorite });
      renderSavedOutfits();
      renderStats();
      return;
    }
    const wearBtn = e.target.closest("[data-wear-outfit], [data-unwear-outfit]");
    if (wearBtn) {
      const isDec = Boolean(wearBtn.dataset.unwearOutfit);
      const outfitId = wearBtn.dataset.unwearOutfit || wearBtn.dataset.wearOutfit;
      const o = state.outfits.find((x) => x.id === outfitId);
      if (!o) return;
      const delta = isDec ? -1 : 1;
      const updatedOutfit = { ...o, wear_count: Math.max(0, (o.wear_count || 0) + delta) };
      for (const iid of o.item_ids || []) {
        const it = state.wardrobe.find((x) => x.id === iid);
        if (it) {
          it.wear_count = Math.max(0, (it.wear_count || 0) + delta);
        }
      }
      const idx = state.outfits.findIndex((x) => x.id === o.id);
      if (idx >= 0) state.outfits[idx] = updatedOutfit;
      await persistAll();
      renderSavedOutfits();
      renderWardrobe();
      renderStats();
      toast(isDec ? "Outfit wear removed." : "Outfit wear logged!");
      return;
    }
    const delBtn = e.target.closest("[data-delete-outfit]");
    if (delBtn) {
      if (!confirm("Delete this saved outfit?")) return;
      await removeOutfit(delBtn.dataset.deleteOutfit);
      renderSavedOutfits();
      renderStats();
      updateStorageIndicators();
      toast("Saved outfit deleted.");
    }
  });

  // Outfit Calendar & Outfit Photo Wardrobe Matcher
  $("#calendar-prev-month")?.addEventListener("click", () => {
    const next = shiftYearMonth(state.calendarYear, state.calendarMonth, -1);
    state.calendarYear = next.year;
    state.calendarMonth = next.month;
    renderCalendarMonthGrid();
  });
  $("#calendar-next-month")?.addEventListener("click", () => {
    const next = shiftYearMonth(state.calendarYear, state.calendarMonth, 1);
    state.calendarYear = next.year;
    state.calendarMonth = next.month;
    renderCalendarMonthGrid();
  });
  const jumpCalendarToToday = () => {
    const todayStr = todayPlainDateStr();
    const p = parsePlainDate(todayStr);
    state.calendarSelectedDate = todayStr;
    if (p) {
      state.calendarYear = p.year;
      state.calendarMonth = p.month;
    }
    renderCalendarView();
  };
  $("#calendar-today-btn")?.addEventListener("click", jumpCalendarToToday);
  $("#calendar-log-today-btn")?.addEventListener("click", () => {
    jumpCalendarToToday();
    $("#calendar-day-panel")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
  $("#calendar-month-grid")?.addEventListener("click", (e) => {
    const cell = e.target.closest("[data-cal-date]");
    if (!cell) return;
    const dateStr = cell.dataset.calDate;
    const p = parsePlainDate(dateStr);
    if (!p) return;
    state.calendarSelectedDate = dateStr;
    state.calendarYear = p.year;
    state.calendarMonth = p.month;
    renderCalendarView();
  });
  $("#calendar-day-logs")?.addEventListener("click", async (e) => {
    const delBtn = e.target.closest("[data-cal-delete-log]");
    if (!delBtn) return;
    if (!confirm("Remove this logged outfit from the calendar?")) return;
    await removeCalendarLog(delBtn.dataset.calDeleteLog);
    renderCalendarView();
    renderStats();
    toast("Removed calendar entry.");
  });
  $("#calendar-mode-tabs")?.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-cal-mode]");
    if (!tab) return;
    state.calendarMode = tab.dataset.calMode;
    renderCalendarDayPanel();
  });
  $("#calendar-saved-select")?.addEventListener("change", () => {
    const chosen = state.outfits.find((o) => o.id === $("#calendar-saved-select").value);
    const previewEl = $("#calendar-saved-preview");
    if (previewEl) {
      previewEl.innerHTML = getOutfitItemObjects(chosen?.item_ids || [])
        .slice(0, 4)
        .map((it) => `<img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" title="${esc(it.name)}" />`)
        .join("");
    }
  });
  $("#calendar-save-saved-btn")?.addEventListener("click", async () => {
    const selId = $("#calendar-saved-select")?.value;
    const o = state.outfits.find((x) => x.id === selId);
    if (!o) {
      toast("Choose a saved look first.", true);
      return;
    }
    const notes = $("#calendar-saved-notes")?.value.trim() || "";
    await logOutfitToDate({
      date: state.calendarSelectedDate || todayPlainDateStr(),
      outfitId: o.id,
      outfitName: o.name,
      itemIds: o.item_ids || [],
      formality: inferOutfitFormalityFromItems(getOutfitItemObjects(o.item_ids || [])),
      notes,
    });
    if ($("#calendar-saved-notes")) $("#calendar-saved-notes").value = "";
    toast(`Logged "${o.name}" for ${formatReadableDate(state.calendarSelectedDate)}.`);
  });
  $("#calendar-piece-search")?.addEventListener("input", (e) => {
    state.calendarCustomSearch = e.target.value;
    renderCalendarCustomComposer();
  });
  $("#calendar-piece-picker")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cal-toggle-piece]");
    if (!btn) return;
    const id = btn.dataset.calTogglePiece;
    const set = new Set(state.calendarCustomSelectedIds || []);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    state.calendarCustomSelectedIds = Array.from(set);
    renderCalendarCustomComposer();
  });
  $("#calendar-custom-clear-btn")?.addEventListener("click", () => {
    state.calendarCustomSelectedIds = [];
    renderCalendarCustomComposer();
  });
  $("#calendar-save-custom-btn")?.addEventListener("click", async () => {
    const ids = state.calendarCustomSelectedIds || [];
    if (!ids.length) {
      toast("Pick at least one wardrobe piece first.", true);
      return;
    }
    const nameInput = $("#calendar-custom-name")?.value.trim() || "";
    const formality = $("#calendar-custom-formality")?.value || "casual";
    const notes = $("#calendar-custom-notes")?.value.trim() || "";
    await logOutfitToDate({
      date: state.calendarSelectedDate || todayPlainDateStr(),
      outfitName: nameInput || `Custom Outfit (${ids.length} piece${ids.length === 1 ? "" : "s"})`,
      itemIds: ids,
      formality,
      notes,
    });
    state.calendarCustomSelectedIds = [];
    if ($("#calendar-custom-name")) $("#calendar-custom-name").value = "";
    if ($("#calendar-custom-notes")) $("#calendar-custom-notes").value = "";
    renderCalendarCustomComposer();
    toast(`Logged custom outfit for ${formatReadableDate(state.calendarSelectedDate)}.`);
  });
  $("#calendar-scan-pick-btn")?.addEventListener("click", () => {
    $("#calendar-scan-input")?.click();
  });
  $("#calendar-scan-input")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) runOutfitPhotoMatch(file);
    e.target.value = "";
  });
  $("#calendar-scan-matched")?.addEventListener("change", (e) => {
    const box = e.target.closest("[data-cal-scan-toggle]");
    if (!box || !state.calendarScanState) return;
    const id = box.dataset.calScanToggle;
    const set = new Set(state.calendarScanState.selectedItemIds || []);
    if (box.checked) set.add(id);
    else set.delete(id);
    state.calendarScanState.selectedItemIds = Array.from(set);
    if ($("#calendar-matched-count")) $("#calendar-matched-count").textContent = String(set.size);
  });
  $("#calendar-scan-clear-btn")?.addEventListener("click", () => {
    state.calendarScanState = null;
    renderCalendarScanComposer();
  });
  $("#calendar-save-scan-btn")?.addEventListener("click", async () => {
    const sc = state.calendarScanState;
    if (!sc) return;
    const outfitName = $("#calendar-scan-name")?.value.trim() || sc.outfitName || "Scanned Outfit";
    const formality = $("#calendar-scan-formality")?.value || sc.formality || "casual";
    const notes = $("#calendar-scan-notes")?.value.trim() || "";
    await logOutfitToDate({
      date: state.calendarSelectedDate || todayPlainDateStr(),
      outfitName,
      itemIds: sc.selectedItemIds || [],
      formality,
      photoData: sc.imageData || "",
      matchedSource: sc.source || "local",
      unmatchedItems: sc.unmatchedItems || [],
      notes,
    });
    state.calendarScanState = null;
    renderCalendarScanComposer();
    toast(`Saved scanned outfit for ${formatReadableDate(state.calendarSelectedDate)}.`);
  });

  // Appearance & General Settings (instant live apply + persist)
  document.addEventListener("click", (e) => {
    const settingsTabBtn = e.target.closest("[data-settings-tab]");
    if (settingsTabBtn) {
      setSettingsTab(settingsTabBtn.dataset.settingsTab);
      return;
    }
    const jumpGeminiBtn = e.target.closest("[data-jump-gemini-settings]");
    if (jumpGeminiBtn) {
      switchView("account");
      setSettingsTab("advanced");
      const wrap = $("#gemini-key-field-wrap");
      wrap?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const checkGeminiBtn = e.target.closest("[data-check-gemini-features]");
    if (checkGeminiBtn) {
      switchView("account");
      setSettingsTab("advanced");
      const wrap = $("#gemini-key-field-wrap");
      wrap?.scrollIntoView({ behavior: "smooth", block: "center" });
      const activeImg = getActiveImageProvider();
      const targetProv = activeImg.provider || getActiveTextProvider().provider || "gemini";
      if (getProviderKey(targetProv) && (lastCheckedKeys[targetProv] !== getProviderKey(targetProv) || !lastFeatureResults[targetProv])) {
        runProviderFeatureCheck(targetProv, { silentToast: false });
      }
    }
  });

  $("#gate-theme-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-theme-choice]");
    if (!btn) return;
    const nextMode = normalizeModePref(btn.dataset.themeChoice);
    state.settings.theme = nextMode;
    state.settings.theme_mode = nextMode;
    applyAppearanceSettings();
  });

  $("#setup-theme-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-theme-choice]");
    if (!btn) return;
    const nextMode = normalizeModePref(btn.dataset.themeChoice);
    state.settings.theme = nextMode;
    state.settings.theme_mode = nextMode;
    applyAppearanceSettings();
  });

  $("#auth-theme-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-theme-choice]");
    if (!btn) return;
    const nextMode = normalizeModePref(btn.dataset.themeChoice);
    state.settings.theme = nextMode;
    state.settings.theme_mode = nextMode;
    applyAppearanceSettings();
  });

  $("#theme-pills")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-theme-choice]");
    if (!btn) return;
    const nextMode = normalizeModePref(btn.dataset.themeChoice);
    state.settings.theme = nextMode;
    state.settings.theme_mode = nextMode;
    applyAppearanceSettings();
    await persistSettingsOnly();
    flashAutoSavedSetting(btn, "Theme Mode");
  });

  $("#theme-palette-grid")?.addEventListener("click", async (e) => {
    const card = e.target.closest("[data-palette-choice]");
    if (!card) return;
    const nextPalette = normalizePalettePref(card.dataset.paletteChoice, "classic");
    state.settings.theme_palette = nextPalette;
    state.settings.theme_light_palette = nextPalette;
    state.settings.theme_dark_palette = nextPalette;
    applyAppearanceSettings();
    await persistSettingsOnly();
    flashAutoSavedSetting(card, "Color Palette");
  });

  $("#theme-light-palette")?.addEventListener("change", async (e) => {
    const nextLight = normalizePalettePref(e.target.value, "classic");
    state.settings.theme_light_palette = nextLight;
    if (state.settings.theme_dark_palette === nextLight) {
      state.settings.theme_palette = nextLight;
    }
    applyAppearanceSettings();
    await persistSettingsOnly();
    flashAutoSavedSetting(e.target, "Light Palette");
  });

  $("#theme-dark-palette")?.addEventListener("change", async (e) => {
    const nextDark = normalizePalettePref(e.target.value, "classic");
    state.settings.theme_dark_palette = nextDark;
    if (state.settings.theme_light_palette === nextDark) {
      state.settings.theme_palette = nextDark;
    }
    applyAppearanceSettings();
    await persistSettingsOnly();
    flashAutoSavedSetting(e.target, "Dark Palette");
  });

  $("#theme-light-wells-toggle")?.addEventListener("change", async (e) => {
    state.settings.theme_light_wells = Boolean(e.target.checked);
    applyAppearanceSettings();
    await persistSettingsOnly();
    flashAutoSavedSetting(e.target, "Soft Neutral Garment Tiles");
  });

  $("#set-font-size").addEventListener("change", async (e) => {
    state.settings.font_size = e.target.value;
    applyAppearanceSettings();
    await persistSettingsOnly();
    flashAutoSavedSetting(e.target, "Font Size");
  });

  $("#set-default-view").addEventListener("change", async (e) => {
    state.settings.default_view = e.target.value;
    await persistSettingsOnly();
    toast("Default starting tab updated.");
    flashAutoSavedSetting(e.target, "Default Starting Tab");
  });

  $("#set-compact-grid").addEventListener("change", async (e) => {
    state.settings.compact_grid = e.target.checked;
    applyAppearanceSettings();
    await persistSettingsOnly();
    flashAutoSavedSetting(e.target, "Compact Grid");
  });

  // Preferences & Storage Management
  $("#modal-gemini-key")?.addEventListener("input", () => {
    $("#modal-gemini-error")?.classList.add("hidden");
  });
  $("#setup-gemini-key")?.addEventListener("input", () => {
    $("#setup-gemini-error")?.classList.add("hidden");
  });

  for (const prov of ["gemini", "openai", "claude"]) {
    $(`#${prov}-open-modal-btn`)?.addEventListener("click", () => openAiKeyModal(prov));
    $(`#${prov}-replace-key-btn`)?.addEventListener("click", () => openAiKeyModal(prov));
    $(`#${prov}-test-features-btn`)?.addEventListener("click", () => {
      runProviderFeatureCheck(prov, { silentToast: false });
    });
    $(`#${prov}-remove-key-btn`)?.addEventListener("click", async () => {
      const meta = AI_PROVIDER_META[prov];
      state.settings[meta.keyField] = "";
      resetProviderFeatureCheck(prov);
      await persistAll();
      syncUserUI();
      toast(`${meta.name} API key removed.`);
    });
  }

  $("#set-ai-provider")?.addEventListener("change", async (e) => {
    state.settings.ai_provider = e.target.value;
    await persistSettingsOnly();
    syncUserUI();
    toast("Updated active text & scan AI provider.");
    flashAutoSavedSetting(e.target, "Text & Vision Provider");
  });
  $("#set-image-provider")?.addEventListener("change", async (e) => {
    state.settings.image_provider = e.target.value;
    await persistSettingsOnly();
    syncUserUI();
    toast("Updated active image generation AI provider.");
    flashAutoSavedSetting(e.target, "Image Gen Provider");
  });
  $("#scan-photo-mode")?.addEventListener("change", async (e) => {
    const val = ["free-cutout", "ai-studio", "original"].includes(e.target.value) ? e.target.value : "free-cutout";
    state.settings.scan_photo_mode = val;
    syncStudioPhotoOptionUI();
    await persistSettingsOnly();
    flashAutoSavedSetting(e.target, "Scan Photo Mode");
  });

  $("#studio-photo-option-bar")?.addEventListener("click", (e) => {
    const card = e.target.closest("[data-photo-mode-card]");
    if (!card) return;
    const mode = card.dataset.photoModeCard;
    if (!["free-cutout", "ai-studio", "original"].includes(mode)) return;
    const selectEl = $("#scan-photo-mode");
    if (selectEl) {
      selectEl.value = mode;
      selectEl.dispatchEvent(new Event("change", { bubbles: true }));
    }
    syncPhotoModeCards();
    flashAutoSavedSetting(card, "Scan Photo Mode");
  });
  syncPhotoModeCards();

  $("#gemini-key-modal-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (state.verifyingGeminiKey) return;
    const prov = getActiveKeyModalProvider();
    const meta = AI_PROVIDER_META[prov] || AI_PROVIDER_META.gemini;
    const keyVal = $("#modal-gemini-key").value.trim();
    const errEl = $("#modal-gemini-error");
    if (!keyVal) {
      if (errEl) {
        errEl.textContent = `Please paste a valid ${meta.name} API key.`;
        errEl.classList.remove("hidden");
      }
      $("#modal-gemini-key")?.focus();
      return;
    }
    const submitBtn = $("#gemini-modal-submit-btn");
    const cancelBtn = $("#gemini-modal-cancel-btn");
    const closeBtn = $("#gemini-modal-close-btn");
    const inputEl = $("#modal-gemini-key");

    state.verifyingGeminiKey = true;
    if (inputEl) inputEl.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    if (closeBtn) closeBtn.disabled = true;

    let ok = false;
    try {
      ok = await verifyProviderKeyBeforeSave(
        prov,
        keyVal,
        $("#modal-gemini-error"),
        submitBtn,
        "Verify & Save Key"
      );
      if (ok) {
        state.settings[meta.keyField] = keyVal;
        resetProviderFeatureCheck(prov);
        await persistAll();
        syncUserUI();
        state.verifyingGeminiKey = false;
        closeModal("gemini-key-modal");
        toast(`${meta.name} API key verified and saved! Checking supported features...`);
        runProviderFeatureCheck(prov, { silentToast: true });
      }
    } finally {
      state.verifyingGeminiKey = false;
      if (inputEl) inputEl.disabled = false;
      if (cancelBtn) cancelBtn.disabled = false;
      if (closeBtn) closeBtn.disabled = false;
      if (!ok) inputEl?.focus();
    }
  });

  $("#set-skin-depth")?.addEventListener("change", (e) => {
    updateSkinDepthSwatch(e.target.value);
  });

  $("#set-comfort-temp-min")?.addEventListener("input", () => {
    syncComfortRangeUI("min");
    refreshSettingsDirtyState();
  });
  $("#set-comfort-temp-max")?.addEventListener("input", () => {
    syncComfortRangeUI("max");
    refreshSettingsDirtyState();
  });
  $("#set-unit")?.addEventListener("change", () => {
    syncComfortRangeUI();
  });
  $("#comfort-temp-presets")?.addEventListener("click", (e) => {
    const pill = e.target.closest(".pill[data-min][data-max]");
    if (!pill) return;
    const minEl = $("#set-comfort-temp-min");
    const maxEl = $("#set-comfort-temp-max");
    if (minEl) minEl.value = String(pill.dataset.min);
    if (maxEl) maxEl.value = String(pill.dataset.max);
    syncComfortRangeUI();
    refreshSettingsDirtyState();
  });

  $("#set-use-photo-for-stylist")?.addEventListener("change", async (e) => {
    state.settings.about_me = normalizeAboutMe({
      ...(state.settings.about_me || {}),
      use_photo_for_stylist: Boolean(e.target.checked),
    });
    renderStylistAboutMeBar();
    await persistSettingsOnly();
    flashAutoSavedSetting(e.target, "Profile Photo Context");
  });

  $("#clear-about-me-btn")?.addEventListener("click", async () => {
    state.settings.about_me = {
      ...DEFAULT_ABOUT_ME,
      use_photo_for_stylist: state.settings.about_me?.use_photo_for_stylist !== false,
    };
    syncUserUI();
    await persistSettingsOnly();
    toast("Cleared About Me profile fields.");
  });

  $("#stylist-edit-about-me-btn")?.addEventListener("click", () => {
    switchView("account");
    setSettingsTab("basic");
    $("#about-me-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    setTimeout(() => $("#set-skin-depth")?.focus({ preventScroll: true }), 120);
  });

  $("#settings-form")?.addEventListener("input", () => refreshSettingsDirtyState());
  $("#settings-form")?.addEventListener("change", () => refreshSettingsDirtyState());

  $("#settings-discard-btn")?.addEventListener("click", () => {
    syncUserUI();
    refreshSettingsDirtyState();
    toast("Discarded unsaved preference changes.");
  });

  $("#settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    state.settings.name = $("#set-name").value.trim() || "My Wardrobe";
    state.settings.preferred_unit = $("#set-unit").value;
    state.settings.default_city = $("#set-city").value.trim();
    if ($("#set-ai-provider")) state.settings.ai_provider = $("#set-ai-provider").value;
    if ($("#set-image-provider")) state.settings.image_provider = $("#set-image-provider").value;
    const rawMin = $("#set-comfort-temp-min")?.value;
    const rawMax = $("#set-comfort-temp-max")?.value;
    const comfortBounds = normalizeComfortRange(rawMin, rawMax);
    const isDefaultComfort =
      comfortBounds.comfort_temp_min_f === DEFAULT_COMFORT_TEMP_MIN_F &&
      comfortBounds.comfort_temp_max_f === DEFAULT_COMFORT_TEMP_MAX_F;
    state.settings.about_me = normalizeAboutMe({
      skin_depth: $("#set-skin-depth")?.value || "",
      skin_undertone: $("#set-skin-undertone")?.value || "",
      face_shape: $("#set-face-shape")?.value || "",
      body_build: $("#set-body-build")?.value || "",
      height: $("#set-height")?.value || "",
      weight: $("#set-weight")?.value || "",
      silhouette_goal: $("#set-silhouette-goal")?.value || "",
      comfort_temp_min_f: isDefaultComfort ? null : comfortBounds.comfort_temp_min_f,
      comfort_temp_max_f: isDefaultComfort ? null : comfortBounds.comfort_temp_max_f,
      style_notes: $("#set-style-notes")?.value || "",
      use_photo_for_stylist: $("#set-use-photo-for-stylist")
        ? Boolean($("#set-use-photo-for-stylist").checked)
        : state.settings.about_me?.use_photo_for_stylist !== false,
    });

    await persistAll();
    syncUserUI();
    renderStylistAboutMeBar();
    renderWardrobe();
    renderSavedOutfits();
    renderStats();
    refreshSettingsDirtyState({ justSaved: true });
    toast("Preferences saved to your storage.");
  });

  $("#migrate-to-gdrive-btn").addEventListener("click", async () => {
    const clientId = (state.serverConfig.google_client_id || "").trim();
    if (!clientId) {
      toast("Google Sign-In is not configured on this host yet.", true);
      return;
    }
    const localItems = [...state.wardrobe];
    const localOutfits = [...state.outfits];
    const localLogs = [...state.calendarLogs];
    const localSettings = { ...state.settings };

    try {
      const drive = new GoogleDriveStore(clientId);
      const profile = await drive.connect("consent");
      const remote = await drive.loadAll();

      const itemMap = new Map((remote.items || []).map((i) => [i.id, upgradeWardrobeItem(i)]));
      localItems.forEach((i) => itemMap.set(i.id, upgradeWardrobeItem(i)));
      const outfitMap = new Map((remote.outfits || []).map((o) => [o.id, o]));
      localOutfits.forEach((o) => outfitMap.set(o.id, o));
      const logMap = new Map((Array.isArray(remote.calendar_logs) ? remote.calendar_logs : []).map((c) => [c.id, c]));
      localLogs.forEach((c) => logMap.set(c.id, c));

      state.storageMode = "gdrive";
      state.gdrive = drive;
      localStorage.setItem("tanuki_last_storage_mode", "gdrive");
      state.wardrobe = Array.from(itemMap.values());
      state.outfits = Array.from(outfitMap.values());
      state.calendarLogs = Array.from(logMap.values());
      state.settings = {
        ...localSettings,
        email: profile.email || localSettings.email,
      };
      await persistAll();
      syncUserUI();
      renderWardrobe();
      renderSavedOutfits();
      renderCalendarView();
      renderStats();
      toast(`Synced ${state.wardrobe.length} pieces to Google Drive!`);
      maybePromptDriveRename();
    } catch (err) {
      toast(err.message, true);
    }
  });

  $("#rename-gdrive-to-tanuki-btn")?.addEventListener("click", () => {
    maybePromptDriveRename({ force: true });
  });

  $("#system-health-refresh-btn")?.addEventListener("click", () => {
    runSystemHealthCheck();
  });

  $("#system-errors-filter")?.addEventListener("change", () => {
    renderSystemErrorLog();
  });

  $("#system-errors-clear-btn")?.addEventListener("click", () => {
    sessionErrorLog.length = 0;
    updateSystemErrorBadge();
    renderSystemErrorLog();
    runSystemHealthCheck();
    toast("Cleared session error log.");
  });

  $("#system-errors-test-btn")?.addEventListener("click", () => {
    showGlobalErrorToast(new Error("Test diagnostic error from Admin System tab."), {
      label: "Diagnostic Test",
      kind: "runtime",
    });
    runSystemHealthCheck();
  });

  $("#system-errors-copy-btn")?.addEventListener("click", async () => {
    const report = {
      exported_at: new Date().toISOString(),
      schema_version: CURRENT_SCHEMA_VERSION,
      metadata_version: CURRENT_METADATA_VERSION,
      storage_mode: state.storageMode,
      wardrobe_count: state.wardrobe.length,
      error_count: sessionErrorLog.length,
      errors: sessionErrorLog,
    };
    const jsonText = JSON.stringify(report, null, 2);
    try {
      await navigator.clipboard.writeText(jsonText);
      toast(`Copied diagnostic report (${sessionErrorLog.length} error${sessionErrorLog.length === 1 ? "" : "s"}).`);
    } catch {
      toast("Could not access clipboard — check browser permissions.", true);
    }
  });

  $("#drive-rename-keep-btn")?.addEventListener("click", () => {
    localStorage.setItem(DRIVE_RENAME_DEFERRED_KEY, "1");
    closeModal("drive-rename-modal");
    toast("Kept your current Google Drive folder name. You can rename it anytime in Settings.");
  });

  $("#drive-rename-confirm-btn")?.addEventListener("click", async () => {
    if (state.storageMode !== "gdrive" || !state.gdrive) {
      closeModal("drive-rename-modal");
      return;
    }
    const confirmBtn = $("#drive-rename-confirm-btn");
    const keepBtn = $("#drive-rename-keep-btn");
    const prevLabel = confirmBtn ? confirmBtn.textContent : "";
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.textContent = "Renaming…";
    }
    if (keepBtn) keepBtn.disabled = true;
    try {
      await state.gdrive.renameLegacyToTanuki();
      localStorage.removeItem(DRIVE_RENAME_DEFERRED_KEY);
      updateStorageIndicators();
      closeModal("drive-rename-modal");
      toast(`Renamed Google Drive storage to ${DRIVE_FOLDER_NAME}/${DRIVE_DATA_FILENAME}.`);
    } catch (err) {
      toast(err.message || "Could not rename Google Drive folder.", true);
    } finally {
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = prevLabel || "Approve & Rename to Tanuki";
      }
      if (keepBtn) keepBtn.disabled = false;
    }
  });

  $("#force-gdrive-sync-btn").addEventListener("click", async () => {
    try {
      await persistAll();
      toast("Synced with Google Drive.");
    } catch (err) {
      toast(err.message, true);
    }
  });

  $("#copy-gdrive-to-local-btn").addEventListener("click", async () => {
    await LocalBrowserStore.replaceAll({
      items: state.wardrobe,
      outfits: state.outfits,
      calendar_logs: state.calendarLogs,
      settings: state.settings,
    });
    toast("Saved backup copy to this browser's IndexedDB.");
  });

  $("#empty-seed-btn").addEventListener("click", seedStarter);
  $("#account-seed-btn").addEventListener("click", seedStarter);

  $("#export-btn").addEventListener("click", () => {
    const payload = {
      exported_at: new Date().toISOString(),
      storage_mode: state.storageMode,
      settings: { ...state.settings, gemini_api_key: "", openai_api_key: "", claude_api_key: "" },
      items: state.wardrobe,
      outfits: state.outfits,
      calendar_logs: state.calendarLogs,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "tanuki-wardrobe-backup.json";
    a.click();
    URL.revokeObjectURL(url);
  });

  $("#import-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const incomingItems = Array.isArray(parsed.items) ? parsed.items : [];
      const incomingOutfits = Array.isArray(parsed.outfits) ? parsed.outfits : [];
      const incomingLogs = Array.isArray(parsed.calendar_logs) ? parsed.calendar_logs : [];
      const itemMap = new Map(state.wardrobe.map((i) => [i.id, i]));
      incomingItems.forEach((i) => {
        const id = i.id || uid();
        itemMap.set(id, upgradeWardrobeItem({ ...i, id }));
      });
      const limit = getWardrobeItemLimit();
      if (limit !== null && itemMap.size > limit) {
        toast(
          `Import cancelled: ${itemMap.size} items exceeds your ${limit}-item wardrobe limit.`,
          true
        );
        return;
      }
      const outfitMap = new Map(state.outfits.map((o) => [o.id, o]));
      incomingOutfits.forEach((o) => outfitMap.set(o.id || uid(), { ...o, id: o.id || uid() }));
      const logMap = new Map(state.calendarLogs.map((c) => [c.id, c]));
      incomingLogs.forEach((c) => {
        const id = c.id || uid();
        logMap.set(id, { ...c, id });
      });
      state.wardrobe = Array.from(itemMap.values());
      state.outfits = Array.from(outfitMap.values());
      state.calendarLogs = Array.from(logMap.values());
      await persistAll();
      renderWardrobe();
      renderSavedOutfits();
      renderCalendarView();
      renderStats();
      updateStorageIndicators();
      toast(`Imported ${incomingItems.length} pieces${incomingLogs.length ? ` and ${incomingLogs.length} calendar log${incomingLogs.length === 1 ? "" : "s"}` : ""}.`);
    } catch (err) {
      toast(`Import failed: ${err.message}`, true);
    } finally {
      e.target.value = "";
    }
  });

  // Shop Fit Check ("Will This Match My Closet?")
  const shopModeTabs = $("#shopcheck-mode-tabs");
  shopModeTabs?.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-shopcheck-mode]");
    if (!tab) return;
    setShopCheckMode(tab.dataset.shopcheckMode, { focusControl: false });
  });
  shopModeTabs?.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const nextMode = state.shopCheck.mode === "photo" ? "link" : "photo";
    setShopCheckMode(nextMode, { focusControl: false });
    $(nextMode === "link" ? "#shopcheck-tab-link" : "#shopcheck-tab-photo")?.focus();
  });
  $("#shopcheck-url-input")?.addEventListener("input", () => {
    clearShopCheckUrlError();
    if (state.shopCheck.blockedNotice) {
      state.shopCheck.blockedNotice = "";
      renderShopCheckBlockedNotice();
    }
  });
  $("#shopcheck-switch-photo-btn")?.addEventListener("click", () => {
    setShopCheckMode("photo", { focusControl: true });
  });

  const shopDropzone = $("#shopcheck-dropzone");
  const shopPhotoInput = $("#shopcheck-photo-input");
  const triggerShopPhotoPicker = () => shopPhotoInput?.click();
  $("#shopcheck-pick-btn")?.addEventListener("click", triggerShopPhotoPicker);
  $("#shopcheck-change-photo-btn")?.addEventListener("click", triggerShopPhotoPicker);
  shopPhotoInput?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleShopCheckFile(file);
    e.target.value = "";
  });
  shopDropzone?.addEventListener("dragover", (e) => {
    e.preventDefault();
    shopDropzone.classList.add("drag-over");
  });
  shopDropzone?.addEventListener("dragleave", () => shopDropzone.classList.remove("drag-over"));
  shopDropzone?.addEventListener("drop", (e) => {
    e.preventDefault();
    shopDropzone.classList.remove("drag-over");
    const file = e.dataTransfer?.files?.[0];
    if (file) handleShopCheckFile(file);
  });
  $("#shopcheck-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    runShopFitCheck({ useOverride: false });
  });
  $("#shopcheck-clear-btn")?.addEventListener("click", () => {
    resetShopCheckState({ focusPicker: false, preserveMode: true });
  });
  $("#shopcheck-edit-color")?.addEventListener("input", (e) => {
    const hx = String(e.target.value || "#3F3F46").toUpperCase();
    const labelEl = $("#shopcheck-edit-color-label");
    if (labelEl) labelEl.textContent = nearestFashionColor(hx).name;
  });
  $("#shopcheck-edit-card")?.addEventListener("submit", (e) => {
    e.preventDefault();
    runShopFitCheck({ useOverride: true });
  });
  $("#shopcheck-buy-btn")?.addEventListener("click", () => {
    addShopCheckCandidateToWardrobe();
  });
  $("#shopcheck-wishlist-btn")?.addEventListener("click", () => {
    saveShopCheckCandidateToWishlist();
  });
  $("#shopcheck-reset-btn")?.addEventListener("click", () => {
    resetShopCheckState({ focusPicker: true, preserveMode: true });
  });
  $("#shopcheck-results")?.addEventListener("click", (e) => {
    const openBtn = e.target.closest("[data-shopcheck-open-item]");
    if (openBtn) {
      const id = openBtn.dataset.shopcheckOpenItem;
      if (id && state.wardrobe.some((i) => i.id === id)) {
        openItemModal(id);
      }
    }
  });

  const signOutAndReturnToAuth = async () => {
    if (state.storageMode === "gdrive" && hasPendingBackgroundDriveSync()) {
      const ok = await flushBackgroundDriveSync();
      if (!ok && !confirm("Some recent edits have not finished syncing to Google Drive yet. Sign out anyway?")) {
        return;
      }
    }
    resetBackgroundDriveSync();
    if (state.gdrive) {
      state.gdrive.disconnect();
      state.gdrive = null;
    }
    removePrefWithLegacy(localStorage, "tanuki_last_storage_mode");
    removePrefWithLegacy(localStorage, "tanuki_last_email");
    state.wardrobe = [];
    state.outfits = [];
    state.calendarLogs = [];
    state.calendarScanState = null;
    state.calendarCustomSelectedIds = [];
    resetShopCheckState({ preserveMode: false });
    state.quota = null;
    state.adminUsage = null;
    renderQuotaMeters();
    showAuthScreen();
  };

  $("#setup-signout-btn")?.addEventListener("click", signOutAndReturnToAuth);
  $("#switch-storage-btn").addEventListener("click", signOutAndReturnToAuth);

  $("#wipe-local-btn").addEventListener("click", async () => {
    if (!confirm("Erase all wardrobe items, photos, calendar logs, and outfits stored in this browser's IndexedDB?")) return;
    await LocalBrowserStore.clearAll();
    if (state.storageMode === "local") {
      state.wardrobe = [];
      state.outfits = [];
      state.calendarLogs = [];
      state.calendarScanState = null;
      state.calendarCustomSelectedIds = [];
      resetShopCheckState({ preserveMode: false });
      renderWardrobe();
      renderSavedOutfits();
      renderCalendarView();
      renderStats();
      updateStorageIndicators();
    }
    toast("Local browser wardrobe data wiped.");
  });
}
