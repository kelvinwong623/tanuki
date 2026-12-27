/* Tanuki — Modal lifecycle, AI API key modal, and Item Detail (PDP) / Edit modal rendering. */

import { CURRENT_SCHEMA_VERSION } from "../storage.js";
import { CURRENT_METADATA_VERSION, assessItemMetadataFreshness, inferTopLayerRole } from "../wardrobe_utils.js";
import {
  $,
  $$,
  AI_PROVIDER_META,
  WARDROBE_PLACEHOLDER_IMG,
  actions,
  esc,
  fToInputTemp,
  inputTempToF,
  setActiveKeyModalProvider,
  state,
  toDisplayTemp,
  toast,
} from "./state.js";
import { getProviderKey, isGeminiAiActive } from "./api_and_quota.js";
import {
  categoryUsesFit,
  getDefaultMaterial,
  getMaterialLabel,
  normalizeItemColors,
  populateSubcategorySelect,
} from "./color_and_items.js";
import {
  buildCombinedPhotoQuality,
  evaluateDataUrlPhotoQuality,
  formatPhotoQualityMeta,
  isApparelCategory,
  photoQualityTierLabel,
  syncPhotoQualityFlags,
} from "./image_processing.js";

/**
 * Displays a modal dialog element by ID and locks background scroll if needed.
 * @param {string} id - DOM element ID of the modal to open.
 * @returns {void}
 */
export function openModal(id) {
  const el = $(`#${id}`);
  if (el) el.classList.remove("hidden");
}

/**
 * Hides a modal dialog element by ID.
 * @param {string} id - DOM element ID of the modal to close.
 * @returns {void}
 */
export function closeModal(id) {
  if (state.blockingSaveActive) return;
  if (id === "gemini-key-modal" && state.verifyingGeminiKey) return;
  if (id === "item-modal") {
    actions.flushInlineItemAutosave?.();
    state.editingItemId = null;
    state.itemModalNavIds = [];
    state.itemModalDirty = false;
    state.itemModalDirtyReason = "";
  }
  $(`#${id}`).classList.add("hidden");
}

/**
 * Auto-sizes the inline Item Detail name textarea so long garment titles wrap and remain fully visible.
 * @returns {void}
 */
export function syncEditNameTextareaHeight() {
  const el = $("#edit-name");
  if (!el || el.tagName !== "TEXTAREA") return;
  el.style.height = "auto";
  if (el.scrollHeight > 0) {
    el.style.height = `${el.scrollHeight}px`;
  }
}

/**
 * Updates the Item Detail modal's Re-scan preview state and toggles the sticky Apply / Discard bar.
 * Normal manual edits auto-save immediately and do not display a confirmation bar.
 * @param {boolean} isDirty - Whether an unapplied re-scan preview is awaiting review.
 * @param {string} [reason="rescan"] - Dirty reason (`"rescan"` shows the Apply / Discard bar).
 * @returns {void}
 */
export function setItemModalDirty(isDirty, reason = "rescan") {
  const dirty = Boolean(isDirty);
  const resolvedReason = dirty ? reason : "";
  if (dirty) {
    state.itemModalEditRev = (state.itemModalEditRev || 0) + 1;
  }
  const showBar = dirty && resolvedReason === "rescan";
  state.itemModalDirty = showBar;
  state.itemModalDirtyReason = showBar ? "rescan" : "";
  const bar = $("#pdp-save-bar");
  const textEl = $("#pdp-save-bar-text");
  if (bar) {
    bar.classList.toggle("hidden", !showBar);
    bar.classList.toggle("is-rescan", showBar);
  }
  if (textEl) {
    textEl.textContent = "Re-scan preview ready — review highlighted fields & click Apply";
  }
}

/**
 * Synchronizes the Prev/Next navigation counter and breadcrumb back label inside the Item Detail modal.
 * @returns {void}
 */
export function syncItemModalNavUI() {
  const ids = Array.isArray(state.itemModalNavIds) ? state.itemModalNavIds : [];
  const controls = $("#pdp-nav-controls");
  const counter = $("#pdp-nav-counter");
  const backBtn = $("#pdp-breadcrumb-back");
  if (controls) controls.classList.toggle("hidden", ids.length <= 1);
  if (counter) {
    const idx = ids.indexOf(state.editingItemId);
    counter.textContent = `${idx >= 0 ? idx + 1 : 1} / ${ids.length}`;
  }
  if (backBtn) {
    backBtn.textContent = `← ${state.itemModalNavLabel || "Wardrobe"}`;
  }
}

/**
 * Navigates to the previous or next item in the active modal navigation list, confirming if unsaved changes exist.
 * @param {number} delta - Navigation offset (`-1` for previous, `1` for next).
 * @returns {void}
 */
export function stepItemModal(delta) {
  if (state.blockingSaveActive) return;
  const ids = Array.isArray(state.itemModalNavIds) ? state.itemModalNavIds : [];
  if (ids.length <= 1) return;
  actions.flushInlineItemAutosave?.();
  if (
    state.itemModalDirty &&
    state.itemModalDirtyReason === "rescan" &&
    !confirm("You have an unapplied re-scan preview on this piece. Discard it and switch items?")
  ) {
    return;
  }
  const idx = ids.indexOf(state.editingItemId);
  const currentIdx = idx >= 0 ? idx : 0;
  const nextIdx = (currentIdx + delta + ids.length) % ids.length;
  openItemModal(ids[nextIdx], { preserveNav: true });
  const sheet = document.querySelector(".pdp-modal-sheet");
  if (sheet) sheet.scrollTop = 0;
  const form = $("#edit-item-form");
  if (form) form.scrollTop = 0;
}

/**
 * Opens and configures the AI API Key modal for a specific provider (`gemini`, `openai`, or `claude`).
 * @param {string} [provider="gemini"] - AI provider identifier.
 * @returns {void}
 */
export function openAiKeyModal(provider = "gemini") {
  if (state.access?.is_guest) {
    toast("Sign in with Google to connect personal AI API keys.", true);
    return;
  }
  const prov = AI_PROVIDER_META[provider] ? provider : "gemini";
  const meta = AI_PROVIDER_META[prov];
  setActiveKeyModalProvider(prov);
  const hasKey = Boolean(getProviderKey(prov));

  const titleEl = $("#gemini-key-modal-title");
  if (titleEl) titleEl.textContent = `${hasKey ? "Replace" : "Add"} ${meta.name} API Key`;
  const labelEl = $("#gemini-key-modal-label");
  if (labelEl) labelEl.textContent = `${meta.name} API Key`;
  const input = $("#modal-gemini-key");
  if (input) {
    input.value = "";
    input.placeholder = meta.placeholder;
  }
  const instr = $("#gemini-key-instructions");
  if (instr) instr.open = false;
  const summaryEl = $("#gemini-key-instructions-summary");
  if (summaryEl) summaryEl.textContent = meta.setupSummary;
  const listEl = $("#gemini-key-instructions-list");
  if (listEl) listEl.innerHTML = meta.setupStepsHtml;
  const capEl = $("#modal-provider-capabilities");
  if (capEl) capEl.innerHTML = meta.capabilitiesHtml;
  const quotaEl = $("#modal-gemini-quota-note");
  if (quotaEl) quotaEl.textContent = meta.quotaNote;
  const errEl = $("#modal-gemini-error");
  if (errEl) {
    errEl.textContent = "";
    errEl.classList.add("hidden");
  }
  $("#gemini-key-modal")?.classList.remove("hidden");
  input?.focus();
}

/**
 * Opens the AI API Key modal pre-selected to Google Gemini.
 * @returns {void}
 */
export function openGeminiKeyModal() {
  openAiKeyModal("gemini");
}

/**
 * Renders the editable multi-color swatch list inside the Item Detail / Edit modal.
 * @returns {void}
 */
export function renderEditColorsList() {
  const root = $("#edit-colors-list");
  root.innerHTML = state.editColors
    .map(
      (c, idx) => `
      <div class="color-picker-chip ${idx === 0 ? "is-main" : ""}" data-edit-color-idx="${idx}">
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" title="Click to change color">
          <input type="color" value="${esc(c.hex)}" aria-label="${idx === 0 ? "Main color picker" : `Additional color ${idx + 1} picker`}" />
          ${idx === 0 ? `<span class="chip-role-tag">Main</span>` : ""}
          <span class="chip-color-label">${esc(c.name)}</span>
        </label>
        ${
          state.editColors.length > 1
            ? `<button type="button" class="chip-remove-btn" data-remove-edit-color="${idx}" title="Remove color" aria-label="Remove color">✕</button>`
            : ""
        }
      </div>
    `
    )
    .join("");
}

export const PDP_FORMALITY_NAMES = {
  1: "Lounge / Athletic",
  2: "Casual Everyday",
  3: "Smart Casual",
  4: "Business / Dressy",
  5: "Formal Event",
};

/**
 * Human-readable PDP summary labels for canonical top layer roles.
 * @type {Record<string, string>}
 */
export const LAYER_ROLE_LABELS = {
  base: "Base",
  midlayer: "Layer (Midlayer)",
  both: "Both (Base or Layer)",
  solo: "Solo Only",
};

/**
 * Capitalizes the first character of a string.
 * @param {string} str - Input text.
 * @returns {string} String with its first letter uppercased.
 */
export function capFirst(str) {
  const s = String(str || "").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

/**
 * Formats a raw weather tag slug (e.g., `"light_rain"`) into a readable title label.
 * @param {string} tag - Weather tag identifier.
 * @returns {string} Human-readable weather tag label.
 */
export function formatWeatherTagLabel(tag) {
  return String(tag || "")
    .split("-")
    .map(capFirst)
    .join("-");
}

/**
 * Renders the read-only Product Detail Page (PDP) metadata summary, chips, wear stats, and notes for an item.
 * @param {Object} item - Wardrobe item being viewed.
 * @returns {void}
 */
export function renderPdpSummary(item) {
  if (!item) return;
  const breadcrumbEl = $("#pdp-breadcrumb");
  const brandEl = $("#pdp-brand");
  const titleEl = $("#pdp-title");
  const subEl = $("#pdp-sub");
  const fbBadge = $("#pdp-fb-badge");
  const fbCornerBtn = $("#pdp-fb-corner-btn");
  const tminLabelEl = $("#edit-tmin-label");
  const tmaxLabelEl = $("#edit-tmax-label");
  const tableEl = $("#pdp-specs-table");

  const catLabel = capFirst(item.category || "");
  const subLabel = String(item.subcategory || "").trim();

  const breadcrumbTrailEl = $("#pdp-breadcrumb-trail");
  if (breadcrumbTrailEl) {
    const trail = [catLabel, item.name || "Untitled Piece"].filter(Boolean).join(" / ");
    breadcrumbTrailEl.textContent = trail ? ` / ${trail}` : "";
  } else if (breadcrumbEl) {
    breadcrumbEl.textContent = ["← Wardrobe", catLabel, item.name || "Untitled Piece"].filter(Boolean).join(" / ");
  }
  if (brandEl) {
    const brandText = String(item.brand || "").trim();
    brandEl.textContent = brandText;
    brandEl.classList.toggle("hidden", !brandText);
  }
  if (titleEl) {
    titleEl.textContent = item.name || "Untitled Piece";
  }
  if (subEl) {
    subEl.textContent = [catLabel, subLabel].filter(Boolean).join(" / ");
  }
  syncEditNameTextareaHeight();
  const autoSaveNote = $("#pdp-autosave-note");
  if (autoSaveNote) {
    autoSaveNote.textContent =
      state.storageMode === "gdrive"
        ? "Edits save automatically · Syncs to Google Drive 5s after your last change."
        : state.access?.is_guest
        ? "Edits save automatically in this browser (Guest mode)."
        : "Edits save automatically in this browser.";
  }
  const hasBack = Boolean(item.back_image_data);
  if (fbBadge) {
    fbBadge.classList.toggle("hidden", !hasBack);
  }
  if (fbCornerBtn) {
    const showBack = hasBack && state.editPhotoSide === "back" && !state.editPhotoPreviewOriginal;
    fbCornerBtn.classList.toggle("hidden", !hasBack);
    fbCornerBtn.classList.toggle("is-back", showBack);
    fbCornerBtn.setAttribute("aria-pressed", String(showBack));
    fbCornerBtn.title = showBack ? "Showing back — click for front" : "Showing front — click for back";
  }
  const isCelsius = state.settings?.preferred_unit === "C";
  if (tminLabelEl) tminLabelEl.textContent = isCelsius ? "Min °C" : "Min °F";
  if (tmaxLabelEl) tmaxLabelEl.textContent = isCelsius ? "Max °C" : "Max °F";
  const tminInput = $("#edit-tmin");
  const tmaxInput = $("#edit-tmax");
  if (tminInput) {
    tminInput.min = isCelsius ? "-30" : "-20";
    tminInput.max = isCelsius ? "50" : "120";
  }
  if (tmaxInput) {
    tmaxInput.min = isCelsius ? "-30" : "-20";
    tmaxInput.max = isCelsius ? "50" : "120";
  }

  if (tableEl) {
    const tbody = tableEl.querySelector("tbody") || tableEl;
    const rows = [];
    rows.push(["Category", [catLabel, subLabel].filter(Boolean).join(" · ") || "—"]);
    rows.push(["Pattern", String(item.pattern || "").trim() || "—"]);
    rows.push([getMaterialLabel(item.category), String(item.fabric || "").trim() || "—"]);
    if (categoryUsesFit(item.category)) {
      rows.push(["Fit / Cut", String(item.fit || "").trim() || "—"]);
    }
    if (item.category === "tops") {
      const resolvedRole = inferTopLayerRole(item);
      rows.push(["Top Role", LAYER_ROLE_LABELS[resolvedRole] || "Auto"]);
    }
    const formLvl = Math.min(5, Math.max(1, Number(item.formality) || 2));
    rows.push(["Formality", `${formLvl} / 5 — ${PDP_FORMALITY_NAMES[formLvl] || "Casual"}`]);
    const tmin = Number.isFinite(Number(item.temp_min_f)) ? Number(item.temp_min_f) : 55;
    const tmax = Number.isFinite(Number(item.temp_max_f)) ? Number(item.temp_max_f) : 75;
    rows.push(["Temp Range", `${toDisplayTemp(tmin)} – ${toDisplayTemp(tmax)}`]);
    const seasons = Array.isArray(item.seasons) && item.seasons.length
      ? item.seasons.map(capFirst).join(", ")
      : "—";
    rows.push(["Seasons", seasons]);
    const weather = Array.isArray(item.weather_tags) && item.weather_tags.length
      ? item.weather_tags.map(formatWeatherTagLabel).join(", ")
      : "—";
    rows.push(["Weather", weather]);
    const styles = Array.isArray(item.style_tags) && item.style_tags.length
      ? item.style_tags.join(", ")
      : "—";
    rows.push(["Style Tags", styles]);
    const notesText = String(item.notes || "").trim();
    if (notesText) {
      rows.push(["Notes", notesText]);
    }
    tbody.innerHTML = rows
      .map(
        ([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`
      )
      .join("");
  }

  const activeId = item.id;
  if (item.front_photo_quality && item.front_photo_quality.score !== null) {
    const syncedQ = syncPhotoQualityFlags(item.front_photo_quality, {
      category: item.category,
      hasBack,
    });
    renderPdpPhotoQualityBox(item, syncedQ);
  } else {
    renderPdpPhotoQualityBox(item, null);
    const srcUrl = item.original_image_data || item.image_data;
    if (
      srcUrl &&
      typeof srcUrl === "string" &&
      srcUrl.startsWith("data:image/") &&
      !srcUrl.startsWith("data:image/svg")
    ) {
      evaluateDataUrlPhotoQuality(srcUrl).then((localQ) => {
        if (!localQ) return;
        const modal = $("#item-modal");
        if (!modal || modal.classList.contains("hidden")) return;
        if (state.editingItemId !== activeId) return;
        const liveItem = state.wardrobe.find((i) => i.id === activeId) || item;
        if (liveItem.front_photo_quality && liveItem.front_photo_quality.score !== null) return;
        const combined = buildCombinedPhotoQuality({
          localQuality: localQ,
          aiScore: null,
          aiTip: "",
          aiRecommendBack: false,
          category: liveItem.category,
          hasBack: Boolean(liveItem.back_image_data),
        });
        renderPdpPhotoQualityBox(liveItem, combined);
      });
    }
  }
  renderPdpStaleMetaBox(item);
}

/**
 * Renders the stale-metadata freshness notice inside the Item PDP modal when an item can be re-scanned.
 * @param {Object} item - Wardrobe item being viewed.
 * @returns {void}
 */
export function renderPdpStaleMetaBox(item) {
  const box = $("#pdp-stale-meta-box");
  if (!box) return;
  const freshness = assessItemMetadataFreshness(item, {
    currentMetadataVersion: CURRENT_METADATA_VERSION,
    currentSchemaVersion: CURRENT_SCHEMA_VERSION,
  });
  if (!freshness.isStale) {
    box.className = "pdp-stale-meta-box hidden";
    box.innerHTML = "";
    return;
  }
  const missingLabels = Array.isArray(freshness.missingFields)
    ? freshness.missingFields.map((f) => String(f || "").replace(/_/g, " ").trim()).filter(Boolean)
    : [];
  const missingHtml = missingLabels.length
    ? ` Missing: ${esc(missingLabels.join(", "))}.`
    : "";
  const fromVer = freshness.itemMetadataVersion || 1;
  box.className = "pdp-stale-meta-box";
  box.innerHTML = [
    `<div class="pdp-stale-meta-head">
      <span class="pdp-stale-meta-label">Older Scan Metadata</span>
      <span class="pdp-stale-meta-pill">v${esc(fromVer)} → v${esc(freshness.currentMetadataVersion)}</span>
    </div>`,
    `<p class="pdp-stale-meta-copy">Your photo is still valid and works across Tanuki, but this piece was scanned before newer metadata fields were added. Re-scan to refresh tags without replacing your photo.${missingHtml}</p>`,
    `<div class="pdp-stale-meta-actions">
      <button type="button" class="btn btn-secondary btn-sm" data-pdp-trigger="rescan-item">↻ Re-scan This Piece</button>
    </div>`,
  ].join("");
}

/**
 * Renders the photo quality score badge and actionable photography tips inside the Item PDP modal.
 * @param {Object} item - Wardrobe item being viewed.
 * @param {Object|null} qualityObj - Evaluated photo quality object.
 * @returns {void}
 */
export function renderPdpPhotoQualityBox(item, qualityObj) {
  const box = $("#pdp-photo-quality-box");
  if (!box) return;
  if (!qualityObj || qualityObj.score === null || !qualityObj.tier) {
    box.className = "pdp-photo-quality-box hidden";
    box.innerHTML = "";
    return;
  }
  const { score, tier } = qualityObj;
  const tierLabel = photoQualityTierLabel(tier);
  const meta = formatPhotoQualityMeta(qualityObj);
  const hasBack = Boolean(item?.back_image_data);
  const isApparel = isApparelCategory(item?.category);
  const canSuggestBack = !hasBack && isApparel;
  const recommendBack = canSuggestBack && (score < 70 || Boolean(qualityObj.recommend_back_photo));
  const tip = String(qualityObj.tip || "").trim();

  box.className = `pdp-photo-quality-box is-${tier}`;
  const parts = [
    `<div class="pdp-photo-quality-head">
      <span class="pdp-photo-quality-label">Photo Quality</span>
      <span class="photo-quality-pill is-${tier}">${score}% · ${tierLabel}</span>
      ${meta ? `<span class="pdp-photo-quality-meta">${esc(meta)}</span>` : ""}
    </div>`,
  ];
  if (score >= 70 && score < 85 && tip && !recommendBack) {
    parts.push(`<p class="photo-quality-tip">${esc(tip)}</p>`);
  }
  if (score < 70 || recommendBack) {
    const promptMsg =
      score < 70
        ? `Low photo clarity (${score}%) — taking a brighter, clearer front photo${canSuggestBack ? " or adding a Back Photo" : ""} can improve outfit matching.${tip ? ` ${tip}` : ""}`
        : `Adding a Back Photo can help capture back details for outfit matching.${tip ? ` ${tip}` : ""}`;
    parts.push(`<p class="photo-quality-tip">${esc(promptMsg)}</p>`);
    parts.push(
      `<div class="pdp-photo-quality-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-pdp-trigger="replace-front">↻ Replace Front Photo</button>
        ${canSuggestBack ? `<button type="button" class="btn btn-secondary btn-sm" data-pdp-trigger="add-back">+ Add Back Photo</button>` : ""}
      </div>`
    );
  }
  box.innerHTML = parts.join("");
}

/**
 * Collects current input values from the Edit Item form and merges them onto a base wardrobe item.
 * @param {Object} baseItem - Original wardrobe item object.
 * @returns {Object} Draft merged wardrobe item object.
 */
export function getDraftEditItemFromForm(baseItem) {
  const cat = $("#edit-category")?.value || baseItem?.category || "tops";
  const subRaw = $("#edit-subcategory")?.value || "";
  const subcat = subRaw && subRaw !== "__new__" ? subRaw : baseItem?.subcategory || "";
  const rawLayerRole = cat === "tops" ? String($("#edit-layer-role")?.value || "").trim().toLowerCase() : "";
  const draft = {
    ...(baseItem || {}),
    name: $("#edit-name")?.value.trim() || baseItem?.name || "",
    brand: $("#edit-brand")?.value.trim() || "",
    category: cat,
    subcategory: subcat,
    pattern: $("#edit-pattern")?.value.trim() || "",
    fabric: $("#edit-fabric")?.value.trim() || "",
    fit: categoryUsesFit(cat) ? ($("#edit-fit")?.value || "") : "",
    layer_role: rawLayerRole,
    formality: Number($("#edit-formality")?.value || baseItem?.formality || 2),
    temp_min_f:
      $("#edit-tmin")?.value !== "" && $("#edit-tmin")?.value !== undefined
        ? inputTempToF($("#edit-tmin").value)
        : Number(baseItem?.temp_min_f ?? 55),
    temp_max_f:
      $("#edit-tmax")?.value !== "" && $("#edit-tmax")?.value !== undefined
        ? inputTempToF($("#edit-tmax").value)
        : Number(baseItem?.temp_max_f ?? 75),
    seasons: $$("#edit-seasons input:checked").map((c) => c.value),
    weather_tags: $$("#edit-weather-tags input:checked").map((c) => c.value),
    style_tags: ($("#edit-style-tags")?.value || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    notes: $("#edit-notes")?.value.trim() || "",
  };
  if (rawLayerRole || cat !== "tops") {
    delete draft.is_base_layer;
  }
  return draft;
}

/**
 * Synchronizes the Item PDP modal's front/back/original photo preview, thumbnail rail, and action buttons.
 * @param {Object} item - Active wardrobe item in the modal.
 * @returns {void}
 */
export function syncEditModalPhotoUI(item) {
  const hasBack = Boolean(item?.back_image_data);
  const tabs = $("#edit-photo-tabs");
  const backBtn = $("#edit-back-photo-btn");
  const rmBackBtn = $("#edit-remove-back-btn");
  if (tabs) tabs.classList.add("hidden");
  if (backBtn) backBtn.textContent = hasBack ? "↻ Replace Back Photo" : "+ Add Back Photo";
  if (rmBackBtn) rmBackBtn.classList.toggle("hidden", !hasBack);
  if (!hasBack) state.editPhotoSide = "front";
  const side = state.editPhotoSide === "back" && hasBack ? "back" : "front";
  $$("#edit-photo-tabs [data-edit-photo-side]").forEach((btn) => {
    const active = btn.dataset.editPhotoSide === side && !state.editPhotoPreviewOriginal;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });

  const activeUrl = side === "back" ? item?.back_image_data : item?.image_data;
  const origUrl = side === "back" ? item?.original_back_image_data : item?.original_image_data;
  const hasDistinctOrig = Boolean(origUrl && origUrl !== activeUrl);
  if (!hasDistinctOrig) state.editPhotoPreviewOriginal = false;
  const isViewingOrig = Boolean(state.editPhotoPreviewOriginal && hasDistinctOrig);

  const imgEl = $("#edit-img");
  if (imgEl) {
    imgEl.src = (isViewingOrig ? origUrl : activeUrl) || WARDROBE_PLACEHOLDER_IMG;
    const labelSide = isViewingOrig ? "Original" : side === "back" ? "Back" : "Front";
    imgEl.alt = `${item?.name || "Garment"} (${labelSide})`;
  }

  const badgeEl = $("#pdp-photo-badge");
  if (badgeEl) {
    const isStudio = side === "back" ? Boolean(item?.studio_generated_back) : Boolean(item?.studio_generated_front);
    const photoMode = side === "back" ? item?.photo_mode_back : item?.photo_mode_front;
    let badgeText = "";
    if (isViewingOrig) {
      badgeText = "Original";
    } else if (isStudio || photoMode === "ai-studio") {
      badgeText = "Studio Photo";
    } else if (photoMode === "free-cutout") {
      badgeText = "Free Cutout · $0";
    } else if (hasDistinctOrig) {
      badgeText = "Original";
    }
    badgeEl.textContent = badgeText;
    badgeEl.classList.toggle("hidden", !badgeText);
  }

  const rail = $("#pdp-thumb-rail");
  if (rail && item) {
    const parts = [];
    const frontActive = side === "front" && !isViewingOrig;
    parts.push(
      `<button type="button" class="pdp-thumb-btn${frontActive ? " is-active" : ""}" data-pdp-thumb="front" role="tab" aria-selected="${frontActive ? "true" : "false"}" aria-label="Front photo" title="Front"><img src="${esc(item.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="Front" /></button>`
    );
    if (hasBack) {
      const backActive = side === "back" && !isViewingOrig;
      parts.push(
        `<button type="button" class="pdp-thumb-btn${backActive ? " is-active" : ""}" data-pdp-thumb="back" role="tab" aria-selected="${backActive ? "true" : "false"}" aria-label="Back photo" title="Back"><img src="${esc(item.back_image_data)}" alt="Back" /></button>`
      );
    } else {
      parts.push(
        `<button type="button" class="pdp-thumb-btn pdp-thumb-add" data-pdp-thumb="add-back" aria-label="Add back photo" title="Add back photo"><span>+ Back</span></button>`
      );
    }
    if (hasDistinctOrig) {
      parts.push(
        `<button type="button" class="pdp-thumb-btn${isViewingOrig ? " is-active" : ""}" data-pdp-thumb="original" role="tab" aria-selected="${isViewingOrig ? "true" : "false"}" aria-label="Preview original photo" title="Original"><img src="${esc(origUrl)}" alt="Original" /></button>`
      );
    }
    rail.innerHTML = parts.join("");
  }

  const cutoutBtn = $("#edit-cutout-photo-btn");
  if (cutoutBtn) {
    cutoutBtn.textContent = side === "back" ? "✂ Free Cutout Back ($0)" : "✂ Free Cutout Front ($0)";
  }
  const rebuildBtn = $("#edit-rebuild-photo-toggle-btn");
  if (rebuildBtn) {
    rebuildBtn.textContent = side === "back" ? "✨ Rebuild Back Photo" : "✨ Rebuild Front Photo";
  }
  $("#edit-rebuild-revert-btn")?.classList.toggle("hidden", !hasDistinctOrig);
  const fbBadge = $("#pdp-fb-badge");
  if (fbBadge) fbBadge.classList.toggle("hidden", !hasBack);
  const fbCornerBtn = $("#pdp-fb-corner-btn");
  if (fbCornerBtn) {
    const showBack = hasBack && side === "back" && !isViewingOrig;
    fbCornerBtn.classList.toggle("hidden", !hasBack);
    fbCornerBtn.classList.toggle("is-back", showBack);
    fbCornerBtn.setAttribute("aria-pressed", String(showBack));
    fbCornerBtn.title = showBack ? "Showing back — click for front" : "Showing front — click for back";
  }
}

/**
 * Shows/hides fit and top layer role fields and updates material labels in the Edit Item form when the category changes.
 * @param {string} category - Selected garment category identifier.
 * @returns {void}
 */
export function syncEditCategoryMetadataFields(category) {
  const usesFit = categoryUsesFit(category);
  const fitField = $("#edit-fit-field");
  const metaRow = $("#edit-meta-three-col");
  const fabricLabel = $("#edit-fabric-label");
  if (fitField) fitField.classList.toggle("hidden", !usesFit);
  $("#edit-layer-role-field")?.classList.toggle("hidden", category !== "tops");
  if (metaRow) {
    metaRow.classList.remove("three-col");
    metaRow.classList.add("two-col");
  }
  if (fabricLabel) fabricLabel.textContent = getMaterialLabel(category);
}

/**
 * Shows the post-photo-upload prompt banner offering to re-scan item metadata with AI.
 * @param {string} [side="back"] - Photo side that was just added or replaced (`"front"` or `"back"`).
 * @returns {void}
 */
export function showPdpPhotoRescanBanner(side = "back") {
  const banner = $("#pdp-photo-rescan-banner");
  const textEl = $("#pdp-photo-rescan-text");
  const btn = $("#pdp-photo-rescan-btn");
  const hintEl = $("#pdp-photo-rescan-hint");
  if (!banner) return;
  if (textEl) {
    textEl.textContent =
      side === "back"
        ? "Back photo added — rescan with Front + Back to refresh details?"
        : "Front photo updated — rescan to refresh details?";
  }
  if (btn) {
    btn.disabled = false;
    btn.textContent = isGeminiAiActive()
      ? (side === "back" ? "↻ Rescan Front + Back with AI" : "↻ Rescan with AI")
      : (side === "back" ? "↻ Rescan Front + Back (Basic Scan)" : "↻ Rescan (Basic Scan)");
  }
  if (hintEl) hintEl.value = "";
  banner.dataset.rescanSide = side;
  banner.classList.remove("hidden");
}

/**
 * Hides the post-photo-upload re-scan prompt banner inside the Item PDP modal.
 * @returns {void}
 */
export function hidePdpPhotoRescanBanner() {
  const banner = $("#pdp-photo-rescan-banner");
  const hintEl = $("#pdp-photo-rescan-hint");
  if (banner) {
    banner.classList.add("hidden");
    delete banner.dataset.rescanSide;
  }
  if (hintEl) hintEl.value = "";
}

/**
 * Opens the Item Detail (PDP) & Edit modal for a specific wardrobe item ID and hydrates all form/photo controls.
 * @param {string} itemId - ID of the wardrobe item to display.
 * @param {Object} [options={}] - Optional navigation context (`navIds`, `navLabel`, `preserveNav`).
 * @returns {void}
 */
export function openItemModal(itemId, options = {}) {
  if (state.blockingSaveActive) return;
  const item = state.wardrobe.find((i) => i.id === itemId);
  if (!item) return;

  const validWardrobeIds = new Set(state.wardrobe.map((i) => i.id));
  if (Array.isArray(options.navIds) && options.navIds.length) {
    const deduped = [];
    const seen = new Set();
    for (const rawId of options.navIds) {
      if (!rawId || seen.has(rawId) || !validWardrobeIds.has(rawId)) continue;
      seen.add(rawId);
      deduped.push(rawId);
    }
    if (!seen.has(item.id)) deduped.unshift(item.id);
    state.itemModalNavIds = deduped;
  } else if (options.preserveNav && Array.isArray(state.itemModalNavIds) && state.itemModalNavIds.length) {
    state.itemModalNavIds = state.itemModalNavIds.filter((navId) => validWardrobeIds.has(navId));
    if (!state.itemModalNavIds.includes(item.id)) state.itemModalNavIds.unshift(item.id);
  } else {
    state.itemModalNavIds = state.wardrobe.map((i) => i.id);
  }
  state.itemModalNavLabel = options.navLabel || (options.preserveNav ? state.itemModalNavLabel : "Wardrobe");

  state.editingItemId = item.id;
  state.itemModalEditRev = (state.itemModalEditRev || 0) + 1;
  $("#edit-id").value = item.id;
  $("#delete-confirm-box")?.classList.add("hidden");
  $("#delete-item-btn")?.classList.remove("hidden");
  $("#edit-rebuild-photo-box")?.classList.add("hidden");
  if ($("#edit-rebuild-context")) $("#edit-rebuild-context").value = "";
  if ($("#rescan-item-hint")) $("#rescan-item-hint").value = "";
  hidePdpPhotoRescanBanner();
  $$(".meta-info-card").forEach((el) => el.remove());
  $$(".meta-info-btn[aria-expanded='true']").forEach((b) => b.setAttribute("aria-expanded", "false"));
  $$("#pdp-details-list .pdp-detail-row, #pdp-summary-header .pdp-inline-field-row").forEach((row) =>
    row.classList.remove("is-rescan-changed")
  );
  ["pdp-acc-studio", "pdp-acc-rescan", "pdp-acc-danger"].forEach((accId) => {
    const el = $(`#${accId}`);
    if (el) el.open = false;
  });
  const rescanBtn = $("#rescan-item-btn");
  if (rescanBtn) {
    rescanBtn.disabled = false;
    rescanBtn.textContent = isGeminiAiActive() ? "↻ Re-scan with AI" : "↻ Re-scan (Basic Scan)";
  }

  state.editPhotoSide = "front";
  state.editPhotoPreviewOriginal = false;
  syncEditModalPhotoUI(item);
  renderPdpSummary(item);
  $("#edit-wear-count").textContent = item.wear_count || 0;
  if ($("#wear-dec-btn")) $("#wear-dec-btn").disabled = (item.wear_count || 0) <= 0;
  $("#edit-name").value = item.name;
  syncEditNameTextareaHeight();
  $("#edit-brand").value = item.brand || "";
  $("#edit-category").value = item.category;

  $("#edit-new-subcat-wrap").classList.add("hidden");
  $("#edit-new-subcat-input").value = "";
  populateSubcategorySelect($("#edit-subcategory"), item.category, item.subcategory);

  state.editColors = normalizeItemColors(item).map((c) => ({ ...c }));
  renderEditColorsList();

  $("#edit-pattern").value = item.pattern || "Solid";
  $("#edit-fabric").value = item.fabric || getDefaultMaterial(item.category);
  $("#edit-fit").value = item.fit || "Regular";
  if ($("#edit-layer-role")) {
    if (item.category === "tops") {
      const explicitRole = String(item.layer_role || "").trim().toLowerCase();
      if (Object.prototype.hasOwnProperty.call(LAYER_ROLE_LABELS, explicitRole)) {
        $("#edit-layer-role").value = explicitRole;
      } else if (typeof item.is_base_layer === "boolean") {
        $("#edit-layer-role").value = item.is_base_layer ? "base" : "midlayer";
      } else {
        $("#edit-layer-role").value = "";
      }
    } else {
      $("#edit-layer-role").value = "";
    }
  }
  syncEditCategoryMetadataFields(item.category);
  $("#edit-formality").value = String(item.formality || 2);
  $("#edit-tmin").value = fToInputTemp(item.temp_min_f);
  $("#edit-tmax").value = fToInputTemp(item.temp_max_f);
  $("#edit-style-tags").value = (item.style_tags || []).join(", ");
  $("#edit-notes").value = item.notes || "";

  $$("#edit-seasons input[type='checkbox']").forEach((cb) => {
    cb.checked = (item.seasons || []).includes(cb.value);
  });
  $$("#edit-weather-tags input[type='checkbox']").forEach((cb) => {
    cb.checked = (item.weather_tags || []).includes(cb.value);
  });

  setItemModalDirty(false);
  syncItemModalNavUI();
  $("#item-modal").classList.remove("hidden");
  syncEditNameTextareaHeight();
}
