/* Tanuki — Outfit Calendar, outfit photo matcher, and Shop Fit Check ('Will This Match My Closet?'). */

import {
  buildMonthGrid,
  formatMonthLabel,
  formatReadableDate,
  parsePlainDate,
  todayPlainDateStr,
} from "../calendar_utils.js";
import {
  $,
  $$,
  WARDROBE_PLACEHOLDER_IMG,
  esc,
  state,
  toast,
  uid,
} from "./state.js";
import {
  api,
  applyQuotaUpdate,
  getActiveTextProvider,
  getAiPayload,
  hasUnlimitedAiAccess,
  isUsingOwnerKeyForText,
} from "./api_and_quota.js";
import {
  categoryUsesFit,
  getAboutMeAiFields,
  getDefaultMaterial,
  getSubcategoriesForCategory,
  nearestFashionColor,
  normalizeItemColors,
  upgradeWardrobeItem,
} from "./color_and_items.js";
import { processImageFile, rgbDist, rgbToHex } from "./image_processing.js";
import { renderStats } from "./stats_view.js";
import {
  persistCalendarLog,
  persistItem,
  persistSettingsOnly,
  updateStorageIndicators,
} from "./storage_sync.js";
import { renderSavedOutfits, renderSavedPieceIdeas } from "./stylist_and_explore.js";
import { getWardrobeItemLimit } from "./upload_scan.js";
import { renderWardrobe } from "./wardrobe_view.js";

/**
 * Infers an outfit's overall formality level (`"formal"`, `"semi_formal"`, or `"casual"`) from its constituent items.
 * @param {Object[]} [itemList=[]] - Array of wardrobe items in the outfit.
 * @returns {string} Inferred formality code.
 */
export function inferOutfitFormalityFromItems(itemList = []) {
  const vals = itemList
    .map((it) => Number(it?.formality))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!vals.length) return "casual";
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  if (avg >= 4.1) return "formal";
  if (avg >= 2.8) return "semi_formal";
  return "casual";
}

/**
 * Converts a formality code into a human-readable display label (`"Formal"`, `"Semi-Formal"`, or `"Casual"`).
 * @param {string} code - Formality code.
 * @returns {string} Display label.
 */
export function formalityDisplayLabel(code) {
  if (code === "formal") return "Formal";
  if (code === "semi_formal") return "Semi-Formal";
  return "Casual";
}

/**
 * Resolves an array of wardrobe item IDs into their corresponding wardrobe item objects, omitting missing IDs.
 * @param {string[]} [itemIds=[]] - Array of wardrobe item IDs.
 * @returns {Object[]} Resolved wardrobe item objects.
 */
export function getOutfitItemObjects(itemIds = []) {
  const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
  return (Array.isArray(itemIds) ? itemIds : []).map((id) => byId.get(id)).filter(Boolean);
}

/**
 * Samples the average RGB color within a normalized rectangular region of an RGBA pixel buffer.
 * @param {Uint8ClampedArray} pixels - Flat RGBA pixel buffer from `ImageData.data`.
 * @param {number} size - Square canvas width/height in pixels.
 * @param {number} x0f - Left fractional X bound (0–1).
 * @param {number} x1f - Right fractional X bound (0–1).
 * @param {number} y0f - Top fractional Y bound (0–1).
 * @param {number} y1f - Bottom fractional Y bound (0–1).
 * @returns {string} Uppercase `#RRGGBB` hex color string.
 */
export function sampleRegionHex(pixels, size, x0f, x1f, y0f, y1f) {
  const x0 = Math.max(0, Math.floor(size * x0f));
  const x1 = Math.min(size, Math.ceil(size * x1f));
  const y0 = Math.max(0, Math.floor(size * y0f));
  const y1 = Math.min(size, Math.ceil(size * y1f));
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * size + x) * 4;
      if (pixels[idx + 3] < 120) continue;
      rSum += pixels[idx];
      gSum += pixels[idx + 1];
      bSum += pixels[idx + 2];
      count += 1;
    }
  }
  return count ? rgbToHex(rSum / count, gSum / count, bSum / count) : "#3F3F46";
}

/**
 * Samples upper, lower, and footwear color bands from an outfit photo canvas for local wardrobe matching.
 * @param {HTMLCanvasElement} sourceCanvas - Canvas containing the outfit photo.
 * @returns {{topHex: string, bottomHex: string, shoeHex: string}} Extracted region hex colors.
 */
export function extractOutfitColorBands(sourceCanvas) {
  const size = 48;
  const mini = document.createElement("canvas");
  mini.width = size;
  mini.height = size;
  const mctx = mini.getContext("2d");
  mctx.drawImage(sourceCanvas, 0, 0, size, size);
  const pixels = mctx.getImageData(0, 0, size, size).data;

  // Approximate outfit regions on a portrait/mirror photo
  const topHex = sampleRegionHex(pixels, size, 0.28, 0.72, 0.16, 0.44);
  const bottomHex = sampleRegionHex(pixels, size, 0.28, 0.72, 0.46, 0.78);
  const shoesHex = sampleRegionHex(pixels, size, 0.24, 0.76, 0.80, 0.96);

  // Side edges averaged for potential outerwear layer
  let or = 0, og = 0, ob = 0, oc = 0;
  for (let y = Math.floor(size * 0.18); y < Math.ceil(size * 0.56); y++) {
    for (let x = 0; x < size; x++) {
      if (x >= Math.floor(size * 0.24) && x < Math.ceil(size * 0.76)) continue;
      const idx = (y * size + x) * 4;
      if (pixels[idx + 3] < 120) continue;
      or += pixels[idx];
      og += pixels[idx + 1];
      ob += pixels[idx + 2];
      oc += 1;
    }
  }
  const outerwearHex = oc ? rgbToHex(or / oc, og / oc, ob / oc) : topHex;
  return {
    top_hex: topHex,
    bottom_hex: bottomHex,
    shoes_hex: shoesHex,
    outerwear_hex: outerwearHex,
  };
}

/**
 * Resizes and extracts color bands from an uploaded full-outfit photo for Outfit Calendar matching.
 * @param {File} file - Outfit photo image file.
 * @returns {Promise<{dataUrl: string, bands: Object}>} Compressed data URL and extracted color bands.
 */
export function processOutfitScanFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read outfit photo."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Unsupported image format."));
      img.onload = () => {
        const maxDim = 720;
        let w = img.naturalWidth || 600;
        let h = img.naturalHeight || 600;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        resolve({
          imageData: canvas.toDataURL("image/jpeg", 0.80),
          colorBands: extractOutfitColorBands(canvas),
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Creates a new Outfit Calendar log entry, increments wear counts on worn pieces, persists changes, and refreshes views.
 * @param {Object} [options={}] - Log details (`date`, `outfitId`, `outfitName`, `itemIds`, `formality`, `photoData`, `matchedSource`, `unmatchedItems`, `notes`).
 * @returns {Promise<Object>} Newly created calendar log entry.
 */
export async function logOutfitToDate({
  date = todayPlainDateStr(),
  outfitId = "",
  outfitName = "Logged Outfit",
  itemIds = [],
  formality = "casual",
  photoData = "",
  matchedSource = "",
  unmatchedItems = [],
  notes = "",
} = {}) {
  const cleanDate = parsePlainDate(date) ? date : todayPlainDateStr();
  const cleanName = String(outfitName || "Logged Outfit").trim() || "Logged Outfit";
  const cleanFormality = ["casual", "semi_formal", "formal"].includes(formality) ? formality : "casual";
  const entry = {
    id: uid(),
    date: cleanDate,
    outfit_id: outfitId || "",
    name: cleanName,
    item_ids: Array.isArray(itemIds) ? Array.from(new Set(itemIds.filter(Boolean))) : [],
    formality_estimate: cleanFormality,
    photo_data: photoData || "",
    matched_source: matchedSource || "",
    unmatched_items: Array.isArray(unmatchedItems) ? unmatchedItems : [],
    notes: String(notes || "").trim(),
    created_at: new Date().toISOString(),
  };
  await persistCalendarLog(entry);
  state.calendarSelectedDate = cleanDate;
  const parsed = parsePlainDate(cleanDate);
  if (parsed) {
    state.calendarYear = parsed.year;
    state.calendarMonth = parsed.month;
  }
  renderCalendarView();
  renderStats();
  renderSavedOutfits();
  return entry;
}

/**
 * Renders the complete Outfit Calendar view (month grid, selected-day detail panel, and active logging composer).
 * @returns {void}
 */
export function renderCalendarView() {
  const grid = $("#calendar-month-grid");
  if (!grid) return;
  const todayStr = todayPlainDateStr();
  if (!state.calendarSelectedDate || !parsePlainDate(state.calendarSelectedDate)) {
    state.calendarSelectedDate = todayStr;
  }
  if (!state.calendarYear || !state.calendarMonth) {
    const p = parsePlainDate(state.calendarSelectedDate) || parsePlainDate(todayStr);
    state.calendarYear = p.year;
    state.calendarMonth = p.month;
  }
  renderCalendarMonthGrid(todayStr);
  renderCalendarDayPanel();
}

/**
 * Renders the interactive monthly calendar grid with outfit count dots and selected-day highlight.
 * @param {string} [todayStr] - Today's `YYYY-MM-DD` date string.
 * @returns {void}
 */
export function renderCalendarMonthGrid(todayStr = todayPlainDateStr()) {
  const labelEl = $("#calendar-month-label");
  const gridEl = $("#calendar-month-grid");
  if (!labelEl || !gridEl) return;

  labelEl.textContent = formatMonthLabel(state.calendarYear, state.calendarMonth);

  const logsByDate = new Map();
  for (const log of state.calendarLogs || []) {
    if (!log?.date) continue;
    const list = logsByDate.get(log.date) || [];
    list.push(log);
    logsByDate.set(log.date, list);
  }
  const byItemId = new Map(state.wardrobe.map((i) => [i.id, i]));
  const cells = buildMonthGrid(state.calendarYear, state.calendarMonth, todayStr);

  gridEl.innerHTML = cells
    .map((cell) => {
      const dayLogs = logsByDate.get(cell.dateStr) || [];
      const isSelected = cell.dateStr === state.calendarSelectedDate;
      const cls = [
        "calendar-cell",
        cell.inMonth ? "" : "is-outside",
        cell.isToday ? "is-today" : "",
        isSelected ? "is-selected" : "",
      ]
        .filter(Boolean)
        .join(" ");

      const thumbs = [];
      for (const lg of dayLogs) {
        if (lg.photo_data && thumbs.length < 2) {
          thumbs.push({ src: lg.photo_data, alt: lg.name || lg.outfit_name || "Outfit photo" });
        }
        for (const id of lg.item_ids || []) {
          if (thumbs.length >= 2) break;
          const it = byItemId.get(id);
          if (it?.image_data) thumbs.push({ src: it.image_data, alt: it.name });
        }
        if (thumbs.length >= 2) break;
      }

      const firstLabel = dayLogs[0]?.name || dayLogs[0]?.outfit_name || "";
      return `
        <button type="button" class="${cls}" data-cal-date="${esc(cell.dateStr)}" role="gridcell" aria-selected="${isSelected ? "true" : "false"}" aria-label="${esc(formatReadableDate(cell.dateStr))}${dayLogs.length ? `, ${dayLogs.length} outfit${dayLogs.length === 1 ? "" : "s"} logged` : ""}">
          <div class="calendar-cell-top">
            <span class="calendar-day-num">${cell.day}</span>
            ${dayLogs.length ? `<span class="calendar-count-dot">${dayLogs.length}</span>` : ""}
          </div>
          ${
            thumbs.length
              ? `<div class="calendar-cell-thumbs">${thumbs
                  .map((t) => `<img src="${esc(t.src)}" alt="${esc(t.alt)}" />`)
                  .join("")}</div>`
              : firstLabel
              ? `<span class="calendar-cell-label">${esc(firstLabel)}</span>`
              : ""
          }
        </button>
      `;
    })
    .join("");
}

/**
 * Renders the selected day's logged outfits panel and switches the active log composer tab.
 * @returns {void}
 */
export function renderCalendarDayPanel() {
  const dateLabel = $("#calendar-selected-date-label");
  const dateSub = $("#calendar-selected-date-sub");
  const logsEl = $("#calendar-day-logs");
  if (!dateLabel || !dateSub || !logsEl) return;

  const selDate = state.calendarSelectedDate || todayPlainDateStr();
  const dayLogs = (state.calendarLogs || []).filter((l) => l.date === selDate);
  dateLabel.textContent = formatReadableDate(selDate);
  dateSub.textContent = `${dayLogs.length} outfit${dayLogs.length === 1 ? "" : "s"} logged`;

  const byItemId = new Map(state.wardrobe.map((i) => [i.id, i]));
  if (!dayLogs.length) {
    logsEl.innerHTML = `<div class="calendar-log-empty">Nothing logged for this date yet. Choose a mode below to add one!</div>`;
  } else {
    logsEl.innerHTML = dayLogs
      .map((lg) => {
        const matchedItems = (lg.item_ids || []).map((id) => byItemId.get(id)).filter(Boolean);
        const unmatchedCount = Array.isArray(lg.unmatched_items) ? lg.unmatched_items.length : 0;
        const formLbl = formalityDisplayLabel(lg.formality_estimate || lg.formality);
        const logTitle = lg.name || lg.outfit_name || "Logged Outfit";
        const thumbHtml = [
          lg.photo_data ? `<img src="${esc(lg.photo_data)}" alt="Scanned outfit photo" />` : "",
          ...matchedItems
            .slice(0, lg.photo_data ? 3 : 4)
            .map((it) => `<img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" title="${esc(it.name)}" />`),
        ]
          .filter(Boolean)
          .join("");
        return `
          <article class="calendar-log-card">
            <div class="calendar-log-head">
              <div>
                <strong>${esc(logTitle)}</strong>
                <div class="tag-row" style="margin-top:4px;">
                  <span class="mini-tag">${esc(formLbl)}</span>
                  ${matchedItems.length ? `<span class="mini-tag">${matchedItems.length} matched</span>` : ""}
                  ${unmatchedCount ? `<span class="mini-tag">${unmatchedCount} not in closet</span>` : ""}
                  ${lg.matched_source ? `<span class="mini-tag">${esc(lg.matched_source === "local" ? "Local Match" : lg.matched_source.toUpperCase())}</span>` : ""}
                </div>
              </div>
              <button type="button" class="btn btn-danger btn-sm" data-cal-delete-log="${esc(lg.id)}" aria-label="Delete logged outfit">Delete</button>
            </div>
            ${thumbHtml ? `<div class="calendar-log-thumbs">${thumbHtml}</div>` : ""}
            ${lg.notes ? `<p class="calendar-log-notes">${esc(lg.notes)}</p>` : ""}
          </article>
        `;
      })
      .join("");
  }

  // Sync mode tabs & visible composer panel
  const mode = ["saved", "custom", "scan"].includes(state.calendarMode) ? state.calendarMode : "saved";
  state.calendarMode = mode;
  $$("#calendar-mode-tabs .pill").forEach((pill) => {
    const active = pill.dataset.calMode === mode;
    pill.classList.toggle("active", active);
    pill.setAttribute("aria-selected", active ? "true" : "false");
  });
  $("#calendar-mode-saved")?.classList.toggle("hidden", mode !== "saved");
  $("#calendar-mode-custom")?.classList.toggle("hidden", mode !== "custom");
  $("#calendar-mode-scan")?.classList.toggle("hidden", mode !== "scan");

  renderCalendarSavedComposer();
  renderCalendarCustomComposer();
  renderCalendarScanComposer();
}

/**
 * Renders the "Log Saved Outfit" composer dropdown and preview inside the Outfit Calendar.
 * @returns {void}
 */
export function renderCalendarSavedComposer() {
  const emptyEl = $("#calendar-saved-empty");
  const formEl = $("#calendar-saved-form");
  const selEl = $("#calendar-saved-select");
  const previewEl = $("#calendar-saved-preview");
  if (!emptyEl || !formEl || !selEl || !previewEl) return;

  if (!state.outfits.length) {
    emptyEl.classList.remove("hidden");
    formEl.classList.add("hidden");
    return;
  }
  emptyEl.classList.add("hidden");
  formEl.classList.remove("hidden");

  const prevVal = selEl.value;
  selEl.innerHTML = state.outfits
    .map(
      (o) =>
        `<option value="${esc(o.id)}">${esc(o.name)}${o.occasion ? ` · ${esc(o.occasion)}` : ""}</option>`
    )
    .join("");
  if (prevVal && state.outfits.some((o) => o.id === prevVal)) {
    selEl.value = prevVal;
  }
  const chosen = state.outfits.find((o) => o.id === selEl.value) || state.outfits[0];
  const thumbs = getOutfitItemObjects(chosen?.item_ids || []).slice(0, 4);
  previewEl.innerHTML = thumbs
    .map((it) => `<img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" title="${esc(it.name)}" />`)
    .join("");
}

/**
 * Renders the "Build Custom Outfit" searchable wardrobe picker inside the Outfit Calendar.
 * @returns {void}
 */
export function renderCalendarCustomComposer() {
  const countEl = $("#calendar-custom-count");
  const pickerEl = $("#calendar-piece-picker");
  if (!countEl || !pickerEl) return;

  const selectedSet = new Set(state.calendarCustomSelectedIds || []);
  countEl.textContent = String(selectedSet.size);

  const q = String(state.calendarCustomSearch || "").trim().toLowerCase();
  const filtered = state.wardrobe.filter((it) => {
    if (!q) return true;
    const hay = `${it.name || ""} ${it.category || ""} ${it.subcategory || ""} ${it.primary_color || ""} ${it.brand || ""}`.toLowerCase();
    return hay.includes(q);
  });

  if (!filtered.length) {
    pickerEl.innerHTML = `<p class="muted" style="grid-column:1 / -1;margin:8px;font-size:0.8rem;text-align:center;">No wardrobe pieces match "${esc(q)}".</p>`;
    return;
  }

  pickerEl.innerHTML = filtered
    .map((it) => {
      const picked = selectedSet.has(it.id);
      return `
        <button type="button" class="calendar-piece-opt${picked ? " is-picked" : ""}" data-cal-toggle-piece="${esc(it.id)}" aria-pressed="${picked ? "true" : "false"}" title="${esc(it.name)}">
          <img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" />
          <span>${picked ? "✓ " : ""}${esc(it.name)}</span>
        </button>
      `;
    })
    .join("");
}

/**
 * Renders the "Match Outfit Photo" upload preview and editable matched-piece selectors inside the Outfit Calendar.
 * @returns {void}
 */
export function renderCalendarScanComposer() {
  const previewWrap = $("#calendar-scan-preview-wrap");
  const previewImg = $("#calendar-scan-preview-img");
  const sourcePill = $("#calendar-scan-source-pill");
  const statusEl = $("#calendar-scan-status");
  const warningEl = $("#calendar-scan-warning");
  const resultsEl = $("#calendar-scan-results");
  const matchedEl = $("#calendar-scan-matched");
  const matchedCountEl = $("#calendar-matched-count");
  const unmatchedSection = $("#calendar-unmatched-section");
  const unmatchedEl = $("#calendar-scan-unmatched");
  const unmatchedCountEl = $("#calendar-unmatched-count");
  if (!previewWrap || !resultsEl) return;

  const sc = state.calendarScanState;
  if (!sc) {
    previewWrap.classList.add("hidden");
    resultsEl.classList.add("hidden");
    return;
  }

  previewWrap.classList.remove("hidden");
  previewImg.src = sc.imageData || WARDROBE_PLACEHOLDER_IMG;
  const isScanError = sc.source === "error";
  sourcePill.textContent = sc.loading
    ? "Matching..."
    : isScanError
    ? "Scan Failed"
    : sc.source === "local"
    ? "Local Color-Band Match"
    : sc.source
    ? `${sc.source.toUpperCase()} Vision Match`
    : "Ready";
  sourcePill.classList.toggle("is-error", !sc.loading && isScanError);
  statusEl.textContent = sc.loading
    ? "Scanning outfit photo against your wardrobe..."
    : sc.matchedItems.length
    ? `Found ${sc.matchedItems.length} possible match${sc.matchedItems.length === 1 ? "" : "es"} in your closet.`
    : "No direct matches found — check items below or add new pieces.";

  if (sc.aiWarning) {
    warningEl.textContent = sc.aiWarning;
    warningEl.classList.remove("hidden");
  } else {
    warningEl.classList.add("hidden");
  }

  if (sc.loading) {
    resultsEl.classList.add("hidden");
    return;
  }

  resultsEl.classList.remove("hidden");
  const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
  const selectedSet = new Set(sc.selectedItemIds || []);
  matchedCountEl.textContent = String(selectedSet.size);

  if (!sc.matchedItems.length) {
    matchedEl.innerHTML = `<p class="muted" style="margin:0;font-size:0.82rem;">No matching pieces found in your wardrobe.</p>`;
  } else {
    matchedEl.innerHTML = sc.matchedItems
      .map((m) => {
        const it = byId.get(m.item_id);
        if (!it) return "";
        const checked = selectedSet.has(m.item_id);
        const pctConf = Number.isFinite(Number(m.confidence))
          ? ` · ${Math.round(Number(m.confidence) <= 1 ? Number(m.confidence) * 100 : Number(m.confidence))}%`
          : "";
        return `
          <label class="calendar-match-row">
            <input type="checkbox" data-cal-scan-toggle="${esc(m.item_id)}" ${checked ? "checked" : ""} />
            <img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" />
            <div class="calendar-match-meta">
              <strong>${esc(it.name)}</strong>
              <small>${esc(m.role || it.category || "Piece")}${esc(pctConf)}${m.reason ? ` — ${esc(m.reason)}` : ""}</small>
            </div>
          </label>
        `;
      })
      .join("");
  }

  const unmatched = Array.isArray(sc.unmatchedItems) ? sc.unmatchedItems : [];
  unmatchedCountEl.textContent = String(unmatched.length);
  unmatchedSection?.classList.toggle("hidden", unmatched.length === 0);
  unmatchedEl.innerHTML = unmatched
    .map((u) => {
      const swatchColor = /^#[0-9a-fA-F]{3,6}$/.test(String(u.color || ""))
        ? u.color
        : nearestFashionColor(u.color || "#9CA3AF")?.hex || "#9CA3AF";
      return `
        <div class="calendar-match-row">
          <span class="calendar-unmatched-swatch" style="background:${esc(swatchColor)}" title="${esc(u.color || "")}"></span>
          <div class="calendar-match-meta">
            <strong>${esc(u.description || u.role || "Unmatched piece")}</strong>
            <small>${esc([u.role, u.color, u.category].filter(Boolean).join(" · "))}</small>
          </div>
        </div>
      `;
    })
    .join("");
}

/**
 * Analyzes an outfit photo via AI or local color-band matching to identify matching pieces in the user's wardrobe.
 * @param {File} file - Full-outfit photo file to analyze.
 * @returns {Promise<void>}
 */
export async function runOutfitPhotoMatch(file) {
  if (!file) return;
  try {
    const { imageData, colorBands } = await processOutfitScanFile(file);
    state.calendarScanState = {
      imageData,
      colorBands,
      loading: true,
      source: "",
      aiWarning: "",
      outfitName: "Scanned Outfit",
      formality: "casual",
      matchedItems: [],
      unmatchedItems: [],
      selectedItemIds: [],
    };
    renderCalendarScanComposer();

    const compactWardrobe = state.wardrobe.map((it) => ({
      id: it.id,
      name: it.name,
      category: it.category,
      subcategory: it.subcategory || "",
      brand: it.brand || "",
      primary_color: it.primary_color || "",
      primary_hex: it.primary_hex || "#3F3F46",
      colors: normalizeItemColors(it),
      formality: it.formality || 2,
      fabric: it.fabric || "",
      style_tags: Array.isArray(it.style_tags) ? it.style_tags : [],
    }));

    const aiPayload = getAiPayload();
    const res = await api("/api/match-outfit-photo", {
      method: "POST",
      body: JSON.stringify({
        image_data: imageData,
        wardrobe: compactWardrobe,
        color_bands: colorBands,
        ...aiPayload,
      }),
    });
    if (res?.quota) applyQuotaUpdate(res.quota);

    const matchedItems = Array.isArray(res?.matched_items) ? res.matched_items : [];
    const validIds = new Set(state.wardrobe.map((i) => i.id));
    const filteredMatches = matchedItems.filter((m) => m && validIds.has(m.item_id));
    const unmatchedItems = Array.isArray(res?.unmatched_items) ? res.unmatched_items : [];
    const formality = ["casual", "semi_formal", "formal"].includes(res?.formality_estimate)
      ? res.formality_estimate
      : "casual";
    const outfitName = String(res?.outfit_name || "Scanned Outfit").trim() || "Scanned Outfit";

    state.calendarScanState = {
      imageData,
      colorBands,
      loading: false,
      source: res?.source || "local",
      aiWarning: res?.ai_warning || "",
      outfitName,
      formality,
      matchedItems: filteredMatches,
      unmatchedItems,
      selectedItemIds: filteredMatches.map((m) => m.item_id),
    };
    if ($("#calendar-scan-name")) $("#calendar-scan-name").value = outfitName;
    if ($("#calendar-scan-formality")) $("#calendar-scan-formality").value = formality;
    if ($("#calendar-scan-notes")) $("#calendar-scan-notes").value = "";
    renderCalendarScanComposer();

    if (res?.quota_exceeded) {
      toast("Weekly AI scan cap reached — used Local Color-Band Match.", true);
    } else if (res?.free_tier_exhausted) {
      toast("Free Vision AI exhausted — used Local Color-Band Match.", true);
    } else {
      toast(`Matched ${filteredMatches.length} piece${filteredMatches.length === 1 ? "" : "s"} from your wardrobe!`);
    }
  } catch (err) {
    if (state.calendarScanState) {
      state.calendarScanState.loading = false;
      state.calendarScanState.source = "error";
      state.calendarScanState.aiWarning = err?.message || "Outfit photo scan failed.";
      renderCalendarScanComposer();
    }
    toast(err?.message || "Could not match outfit photo.", true);
  }
}

/**
 * Creates a fresh default state object for the "Shop Fit Check" ("Will This Match My Closet?") workflow.
 * @param {string} [mode="photo"] - Initial input mode (`"photo"` or `"link"`).
 * @returns {Object} Initial `state.shopCheck` object.
 */
export function createInitialShopCheckState(mode = "photo") {
  return {
    mode: mode === "link" ? "link" : "photo",
    photo: null,
    productUrl: "",
    productMeta: null,
    urlWarning: "",
    blockedNotice: "",
    loading: false,
    result: null,
    candidate: null,
    addedToWardrobe: false,
    savedToWishlist: false,
  };
}

/**
 * Validates that a URL uses an `http:` or `https:` protocol and returns its sanitized `href`.
 * @param {string} raw - Candidate URL string.
 * @returns {string} Validated `http(s)` URL string, or empty string if invalid/unsafe.
 */
export function getSafeHttpUrl(raw) {
  const trimmed = String(raw || "").trim();
  if (!/^https?:\/\//i.test(trimmed)) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.href;
  } catch {
    return "";
  }
}

/**
 * Compresses and analyzes a fetched store product image data URL for Shop Fit Check preview and wardrobe import.
 * @param {string} rawDataUrl - Raw image data URL returned by the store scraper or reader.
 * @param {string} [filename="store-product.jpg"] - Synthetic filename for metadata.
 * @returns {Promise<Object>} Compressed image metadata (`dataUrl`, `colors`, `fingerprint`, `photoQuality`, etc.).
 */
export function compressStoreDataUrl(rawDataUrl, filename = "store-product.jpg") {
  if (!rawDataUrl || typeof rawDataUrl !== "string" || !rawDataUrl.startsWith("data:image/")) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(null);
    img.onload = () => {
      try {
        const maxDim = 720;
        let w = img.naturalWidth || 600;
        let h = img.naturalHeight || 600;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve({ dataUrl: rawDataUrl, scanDataUrl: rawDataUrl, dominantHex: "#3F3F46", secondaryHex: "", extractedHexes: ["#3F3F46"], filename });
          return;
        }
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.80);

        const sampleW = 64;
        const sampleH = 64;
        const mini = document.createElement("canvas");
        mini.width = sampleW;
        mini.height = sampleH;
        const mctx = mini.getContext("2d");
        mctx.drawImage(canvas, 0, 0, sampleW, sampleH);
        const pixels = mctx.getImageData(0, 0, sampleW, sampleH).data;
        const buckets = new Map();
        const x0 = Math.floor(sampleW * 0.22);
        const x1 = Math.floor(sampleW * 0.78);
        const y0 = Math.floor(sampleH * 0.18);
        const y1 = Math.floor(sampleH * 0.82);
        let totalSampled = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const idx = (y * sampleW + x) * 4;
            if (pixels[idx + 3] < 120) continue;
            totalSampled += 1;
            const r = pixels[idx];
            const g = pixels[idx + 1];
            const b = pixels[idx + 2];
            const key = `${Math.round(r / 28) * 28},${Math.round(g / 28) * 28},${Math.round(b / 28) * 28}`;
            const cur = buckets.get(key) || { count: 0, rSum: 0, gSum: 0, bSum: 0 };
            cur.count += 1;
            cur.rSum += r;
            cur.gSum += g;
            cur.bSum += b;
            buckets.set(key, cur);
          }
        }
        const sorted = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
        const extractedHexes = [];
        const minCount = Math.max(8, totalSampled * 0.11);
        for (const bucket of sorted) {
          const hx = rgbToHex(bucket.rSum / bucket.count, bucket.gSum / bucket.count, bucket.bSum / bucket.count);
          if (extractedHexes.length === 0) {
            extractedHexes.push(hx);
          } else if (
            bucket.count >= minCount &&
            extractedHexes.length < 4 &&
            extractedHexes.every((prev) => rgbDist(prev, hx) >= 52)
          ) {
            extractedHexes.push(hx);
          }
        }
        if (!extractedHexes.length) extractedHexes.push("#3F3F46");

        const scanMaxDim = 384;
        let sw = w;
        let sh = h;
        let scanDataUrl = dataUrl;
        if (sw > scanMaxDim || sh > scanMaxDim) {
          const scanScale = scanMaxDim / Math.max(sw, sh);
          sw = Math.max(1, Math.round(sw * scanScale));
          sh = Math.max(1, Math.round(sh * scanScale));
          const scanCanvas = document.createElement("canvas");
          scanCanvas.width = sw;
          scanCanvas.height = sh;
          const sctx = scanCanvas.getContext("2d");
          if (sctx) {
            sctx.drawImage(canvas, 0, 0, sw, sh);
            scanDataUrl = scanCanvas.toDataURL("image/jpeg", 0.78);
          }
        }

        resolve({
          dataUrl,
          scanDataUrl,
          dominantHex: extractedHexes[0],
          secondaryHex: extractedHexes[1] || "",
          extractedHexes,
          filename,
        });
      } catch {
        resolve({ dataUrl: rawDataUrl, scanDataUrl: rawDataUrl, dominantHex: "#3F3F46", secondaryHex: "", extractedHexes: ["#3F3F46"], filename });
      }
    };
    img.src = rawDataUrl;
  });
}

/**
 * Switches Shop Fit Check between `"photo"` upload mode and `"link"` product-URL mode.
 * @param {string} mode - Target input mode (`"photo"` or `"link"`).
 * @param {Object} [options={}] - Options (`focusControl`).
 * @returns {void}
 */
export function setShopCheckMode(mode, { focusControl = false } = {}) {
  const nextMode = mode === "link" ? "link" : "photo";
  state.shopCheck.mode = nextMode;
  const isLink = nextMode === "link";

  const photoTab = $("#shopcheck-tab-photo");
  const linkTab = $("#shopcheck-tab-link");
  photoTab?.classList.toggle("active", !isLink);
  photoTab?.setAttribute("aria-selected", String(!isLink));
  photoTab?.setAttribute("tabindex", isLink ? "-1" : "0");
  linkTab?.classList.toggle("active", isLink);
  linkTab?.setAttribute("aria-selected", String(isLink));
  linkTab?.setAttribute("tabindex", isLink ? "0" : "-1");

  $("#shopcheck-panel-photo")?.classList.toggle("hidden", isLink);
  $("#shopcheck-panel-link")?.classList.toggle("hidden", !isLink);
  $("#shopcheck-run-btn")?.classList.toggle("hidden", isLink);

  if (!isLink) {
    state.shopCheck.blockedNotice = "";
    renderShopCheckBlockedNotice();
    clearShopCheckUrlError();
  }
  renderShopCheckPreview();

  if (focusControl) {
    if (isLink) {
      $("#shopcheck-url-input")?.focus();
    } else {
      $("#shopcheck-pick-btn")?.focus();
    }
  }
}

/**
 * Displays an inline validation or fetch error message under the Shop Fit Check URL input.
 * @param {string} message - Error text to display.
 * @returns {void}
 */
export function showShopCheckUrlError(message) {
  const errEl = $("#shopcheck-url-error");
  const input = $("#shopcheck-url-input");
  if (errEl) {
    errEl.textContent = message;
    errEl.classList.remove("hidden");
  }
  input?.setAttribute("aria-invalid", "true");
}

/**
 * Clears and hides the Shop Fit Check URL error message.
 * @returns {void}
 */
export function clearShopCheckUrlError() {
  const errEl = $("#shopcheck-url-error");
  const input = $("#shopcheck-url-input");
  if (errEl) {
    errEl.textContent = "";
    errEl.classList.add("hidden");
  }
  input?.removeAttribute("aria-invalid");
}

/**
 * Renders or hides the bot-blocked retailer fallback notice in Shop Fit Check.
 * @returns {void}
 */
export function renderShopCheckBlockedNotice() {
  const wrap = $("#shopcheck-blocked-notice");
  const msgEl = $("#shopcheck-blocked-msg");
  const msg = String(state.shopCheck.blockedNotice || "").trim();
  if (!wrap || !msgEl) return;
  if (!msg) {
    wrap.classList.add("hidden");
    msgEl.textContent = "";
    return;
  }
  msgEl.textContent = msg;
  wrap.classList.remove("hidden");
}

/**
 * Updates the Shop Fit Check AI/local scan status badge and submit button availability.
 * @returns {void}
 */
export function syncShopCheckScanStatus() {
  const statusEl = $("#shopcheck-scan-status");
  const modePill = $("#shopcheck-mode-pill");
  const activeTxt = getActiveTextProvider();
  const hasPersonalText = Boolean(activeTxt.key);
  const usingOwnerText = isUsingOwnerKeyForText();
  const unlimitedAi = hasUnlimitedAiAccess();
  const scanLimitCfg = Number(state.serverConfig?.owner_weekly_scan_limit ?? 100);

  let pillText = "Local Smart Scan ($0)";
  let statusHtml = `<span class="shopcheck-status-dot" aria-hidden="true"></span><span><strong>Scan mode:</strong> Local Smart Scan ($0) · instant color &amp; category rules on-device.</span>`;

  if (hasPersonalText) {
    pillText = `AI Vision (${activeTxt.label} BYOK)`;
    statusHtml = `<span class="shopcheck-status-dot is-ai" aria-hidden="true"></span><span><strong>Scan mode:</strong> AI Vision (BYOK · ${esc(activeTxt.label)}, zero site throttling).</span>`;
  } else if (usingOwnerText) {
    pillText = "AI Vision ($0 Free Key)";
    const capNote = unlimitedAi ? "Admin Unlimited" : `${scanLimitCfg} scans/wk cap`;
    statusHtml = `<span class="shopcheck-status-dot is-ai" aria-hidden="true"></span><span><strong>Scan mode:</strong> AI Vision ($0 Free Vision Key · ${esc(capNote)}).</span>`;
  }

  if (modePill) {
    modePill.textContent = pillText;
  }
  if (statusEl) {
    statusEl.innerHTML = statusHtml;
  }
}

/**
 * Extracts the primary hex color from a Shop Fit Check candidate item with a safe fallback.
 * @param {Object|null} candidate - Candidate item object.
 * @param {string} [fallbackHex="#3F3F46"] - Fallback hex color when none is present.
 * @returns {string} Hex color string.
 */
export function getCandidatePrimaryHex(candidate, fallbackHex = "#3F3F46") {
  const rawList = [
    candidate?.color_hex,
    candidate?.primary_hex,
    Array.isArray(candidate?.colors) && candidate.colors.length
      ? typeof candidate.colors[0] === "string"
        ? candidate.colors[0]
        : candidate.colors[0]?.hex
      : "",
    fallbackHex,
  ];
  for (const val of rawList) {
    const clean = String(val || "").trim().toUpperCase();
    if (/^#[0-9A-F]{6}$/.test(clean)) return clean;
  }
  return "#3F3F46";
}

/**
 * Formats the Shop Fit Check metadata extraction source into a user-friendly label.
 * @param {string} source - Source code (e.g., `"ai_vision"`, `"url_scrape"`, `"manual"`).
 * @returns {string} Display label.
 */
export function formatShopCheckSourceLabel(source) {
  const s = String(source || "").toLowerCase();
  if (s.includes("gemini")) return "Gemini AI Vision";
  if (s.includes("openai")) return "OpenAI AI Vision";
  if (s.includes("claude")) return "Claude AI Vision";
  if (s === "override") return "Manual Edit ($0)";
  if (s.includes("url") || s.includes("link")) return "Store Link Scan ($0)";
  return "Local Smart Scan ($0)";
}

/**
 * Renders the uploaded photo or scraped product preview card inside Shop Fit Check.
 * @returns {void}
 */
export function renderShopCheckPreview() {
  const sc = state.shopCheck;
  const dropzone = $("#shopcheck-dropzone");
  const emptyWrap = $("#shopcheck-dropzone-empty");
  const previewWrap = $("#shopcheck-preview-wrap");
  const previewImg = $("#shopcheck-preview-img");
  const filenameEl = $("#shopcheck-preview-filename");
  const colorsEl = $("#shopcheck-preview-colors");
  const runBtn = $("#shopcheck-run-btn");

  const hasPhoto = Boolean(sc?.photo?.dataUrl);
  dropzone?.classList.toggle("has-photo", hasPhoto);
  emptyWrap?.classList.toggle("hidden", hasPhoto);
  previewWrap?.classList.toggle("hidden", !hasPhoto);

  if (hasPhoto) {
    if (previewImg) previewImg.src = sc.photo.dataUrl;
    if (filenameEl) filenameEl.textContent = sc.photo.filename || "Store Photo Ready";
    if (colorsEl) {
      const hexes = Array.isArray(sc.photo.extractedHexes) && sc.photo.extractedHexes.length
        ? sc.photo.extractedHexes.slice(0, 3)
        : [sc.photo.dominantHex || "#3F3F46"];
      colorsEl.innerHTML = hexes
        .map((hx) => {
          const nearest = nearestFashionColor(hx);
          return `<span class="shopcheck-color-chip"><span class="swatch-mini" style="background:${esc(hx)}"></span>${esc(nearest.name)}</span>`;
        })
        .join("");
    }
  } else {
    if (previewImg) previewImg.removeAttribute("src");
    if (colorsEl) colorsEl.innerHTML = "";
  }

  if (runBtn) {
    runBtn.disabled = !hasPhoto || Boolean(sc.loading);
    runBtn.textContent = sc.loading ? "Checking Closet Match..." : "Check Closet Match";
  }

  const urlBtn = $("#shopcheck-url-btn");
  if (urlBtn) {
    urlBtn.disabled = Boolean(sc.loading);
    urlBtn.textContent = sc.loading ? "Checking Store Link..." : "Check Store Link";
  }
}

/**
 * Processes an uploaded prospective-purchase photo file and updates the Shop Fit Check preview state.
 * @param {File} file - Selected garment image file.
 * @returns {Promise<void>}
 */
export async function handleShopCheckFile(file) {
  if (!file) return;
  if (!file.type || !file.type.startsWith("image/")) {
    toast("Please choose an image file (JPG, PNG, WebP, or HEIC).", true);
    return;
  }
  try {
    const processed = await processImageFile(file);
    state.shopCheck = {
      ...createInitialShopCheckState("photo"),
      photo: processed,
    };
    setShopCheckMode("photo");
    renderShopCheckPreview();
    $("#shopcheck-results")?.classList.add("hidden");
    $("#shopcheck-empty-placeholder")?.classList.remove("hidden");
  } catch (err) {
    toast(err?.message || "Could not load store photo.", true);
  }
}

/**
 * Builds a stripped-down wardrobe metadata array (excluding heavy base64 images) for API payloads.
 * @returns {Object[]} Lightweight wardrobe item metadata objects.
 */
export function buildLightWardrobePayload() {
  return state.wardrobe.map(
    ({ image_data, back_image_data, original_image_data, original_back_image_data, ...meta }) => meta
  );
}

/**
 * Reads user-edited candidate garment overrides from the Shop Fit Check refinement form.
 * @returns {Object} Candidate garment override object.
 */
export function buildCandidateOverrideFromForm() {
  const sc = state.shopCheck;
  const base = sc.candidate || {};
  const name = ($("#shopcheck-edit-name")?.value || "").trim() || base.name || "Store Piece";
  const category = $("#shopcheck-edit-category")?.value || base.category || "tops";
  const hexRaw = ($("#shopcheck-edit-color")?.value || getCandidatePrimaryHex(base, sc.photo?.dominantHex)).toUpperCase();
  const colorHex = /^#[0-9A-F]{6}$/.test(hexRaw) ? hexRaw : "#3F3F46";
  const primaryColor = nearestFashionColor(colorHex).name;
  const categoryChanged = Boolean(base.category && base.category !== category);
  const subcategory = categoryChanged
    ? getSubcategoriesForCategory(category)[0] || "Everyday Piece"
    : base.subcategory || getSubcategoriesForCategory(category)[0] || "Everyday Piece";
  const prevColors = normalizeItemColors({ ...base, primary_hex: colorHex });
  const secondaryColors = prevColors.filter((c) => c.hex.toUpperCase() !== colorHex).slice(0, 2);
  const colors = [{ hex: colorHex, name: primaryColor }, ...secondaryColors];

  return {
    ...base,
    id: "__shop_candidate__",
    name,
    category,
    subcategory,
    primary_color: primaryColor,
    color_hex: colorHex,
    primary_hex: colorHex,
    colors,
    fabric: base.fabric || getDefaultMaterial(category),
    fit: categoryUsesFit(category) ? (base.fit || "Regular") : "",
  };
}

/**
 * Runs `/api/shop-check` (by photo, URL, or manual override) to score how well a prospective purchase matches the closet.
 * @param {Object} [options={}] - Options (`useOverride` to re-run using edited form details).
 * @returns {Promise<void>}
 */
export async function runShopFitCheck({ useOverride = false } = {}) {
  const sc = state.shopCheck;
  const isLinkMode = !useOverride && sc.mode === "link";
  const rawUrl = ($("#shopcheck-url-input")?.value || "").trim();

  clearShopCheckUrlError();
  sc.blockedNotice = "";
  renderShopCheckBlockedNotice();

  if (useOverride) {
    if (!sc.photo?.dataUrl && !sc.candidate && !sc.result) {
      toast("Scan a store photo or store link first.", true);
      return;
    }
  } else if (isLinkMode) {
    const safeUrl = getSafeHttpUrl(rawUrl);
    if (!safeUrl) {
      showShopCheckUrlError("Please enter a valid public https:// product URL.");
      $("#shopcheck-url-input")?.focus();
      return;
    }
  } else if (!sc.photo?.dataUrl) {
    toast("Take or choose a store photo first.", true);
    $("#shopcheck-pick-btn")?.focus();
    return;
  }

  sc.loading = true;
  renderShopCheckPreview();
  const recheckBtn = $("#shopcheck-recheck-btn");
  if (recheckBtn) {
    recheckBtn.disabled = true;
    if (useOverride) recheckBtn.textContent = "Re-checking...";
  }

  try {
    const occasion = ($("#shopcheck-occasion")?.value || "").trim();
    const hint = ($("#shopcheck-hint")?.value || "").trim();
    const userCategory = ($("#shopcheck-category")?.value || "").trim();
    const trend = $("#trend-select")?.value || "balanced";

    const payload = {
      wardrobe: buildLightWardrobePayload(),
      user_category: userCategory || undefined,
      hint: hint || undefined,
      occasion: occasion || undefined,
      trend,
    };

    if (useOverride) {
      if (sc.photo?.scanDataUrl || sc.photo?.dataUrl) {
        payload.image_data = sc.photo.scanDataUrl || sc.photo.dataUrl;
      }
      if (sc.productMeta?.url) {
        payload.product_url = sc.productMeta.url;
      }
      payload.candidate_override = buildCandidateOverrideFromForm();
    } else if (isLinkMode) {
      payload.product_url = rawUrl;
      Object.assign(payload, getAiPayload(), getAboutMeAiFields({ includePhoto: false }));
    } else {
      payload.image_data = sc.photo.scanDataUrl || sc.photo.dataUrl;
      payload.filename = sc.photo.filename || undefined;
      payload.dominant_hex = sc.photo.dominantHex || undefined;
      payload.secondary_hex = sc.photo.secondaryHex || undefined;
      payload.extracted_hexes = sc.photo.extractedHexes || undefined;
      Object.assign(payload, getAiPayload(), getAboutMeAiFields({ includePhoto: false }));
    }

    const res = await api("/api/shop-fit-check", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    if (res?.quota) {
      applyQuotaUpdate(res.quota);
    }

    if (res?.blocked_by_store) {
      sc.result = null;
      sc.candidate = null;
      sc.productMeta = null;
      sc.urlWarning = "";
      sc.blockedNotice =
        res.error ||
        "This store blocks automated link previews. Take a quick screenshot or save the product image and upload it in the Photo tab instead.";
      $("#shopcheck-results")?.classList.add("hidden");
      $("#shopcheck-empty-placeholder")?.classList.remove("hidden");
      renderShopCheckBlockedNotice();
      $("#shopcheck-switch-photo-btn")?.focus();
      return;
    }

    if (isLinkMode) {
      sc.productUrl = rawUrl;
      sc.productMeta = res?.product_meta && typeof res.product_meta === "object" ? res.product_meta : { url: rawUrl };
      sc.urlWarning = String(res?.url_warning || "").trim();
      if (res?.product_meta?.image_data) {
        const compressed = await compressStoreDataUrl(
          res.product_meta.image_data,
          res.product_meta.title || "store-product.jpg"
        );
        sc.photo = compressed;
      } else {
        sc.photo = null;
      }
    } else if (!useOverride) {
      sc.productUrl = "";
      sc.productMeta = null;
      sc.urlWarning = "";
    }

    sc.result = res;
    sc.candidate = res?.candidate || (useOverride ? payload.candidate_override : null);
    sc.addedToWardrobe = false;
    sc.savedToWishlist = false;

    renderShopCheckPreview();
    renderShopCheckResults();
    $("#shopcheck-results")?.scrollIntoView({ behavior: "smooth", block: "start" });

    if (res?.quota_exceeded) {
      toast("Weekly AI scan cap reached — used Local Smart Scan.", true);
    } else if (res?.free_tier_exhausted) {
      toast("Free Vision AI exhausted — used Local Smart Scan.", true);
    } else if (useOverride) {
      toast("Updated matching outfits ($0 — no AI tokens used).");
    }
  } catch (err) {
    const errMsg = err?.message || "Could not check closet match.";
    if (isLinkMode) {
      showShopCheckUrlError(errMsg);
      $("#shopcheck-url-input")?.focus();
    }
    toast(errMsg, true);
  } finally {
    sc.loading = false;
    renderShopCheckPreview();
    if (recheckBtn) {
      recheckBtn.disabled = false;
      recheckBtn.textContent = "Re-check Outfits ($0)";
    }
  }
}

/**
 * Renders the Shop Fit Check compatibility score, verdict, matching closet outfits, pros/cons, and action buttons.
 * @returns {void}
 */
export function renderShopCheckResults() {
  const sc = state.shopCheck;
  const resultsEl = $("#shopcheck-results");
  const placeholderEl = $("#shopcheck-empty-placeholder");
  if (!resultsEl) return;
  const res = sc.result;
  if (!res) {
    resultsEl.classList.add("hidden");
    placeholderEl?.classList.remove("hidden");
    return;
  }

  resultsEl.classList.remove("hidden");
  placeholderEl?.classList.add("hidden");
  const wardrobeById = new Map(state.wardrobe.map((item) => [item.id, item]));
  const candidate = sc.candidate || res.candidate || {};
  const candHex = getCandidatePrimaryHex(candidate, sc.photo?.dominantHex);
  const candColorName = candidate.primary_color || nearestFashionColor(candHex).name;
  const verdict = res.verdict || {};
  const validLevels = new Set(["strong", "good", "mixed", "low", "empty"]);
  const level = validLevels.has(verdict.level) ? verdict.level : "mixed";
  const levelMeta = {
    strong: { icon: "★", fallbackTitle: "Strong Closet Match" },
    good: { icon: "✓", fallbackTitle: "Good Match" },
    mixed: { icon: "◐", fallbackTitle: "Selective Match" },
    low: { icon: "!", fallbackTitle: "Hard to Pair" },
    empty: { icon: "+", fallbackTitle: "Add Pieces First" },
  }[level];

  const verdictTitle = verdict.title || levelMeta.fallbackTitle;
  const verdictScore = Number.isFinite(Number(verdict.score)) ? Math.round(Number(verdict.score)) : null;
  const outfits = Array.isArray(res.outfits) ? res.outfits : [];
  const outfitCount = Number.isFinite(Number(verdict.outfit_count)) ? Number(verdict.outfit_count) : outfits.length;
  const compatCount = Number.isFinite(Number(verdict.compatible_piece_count))
    ? Number(verdict.compatible_piece_count)
    : 0;
  const similarItems = Array.isArray(res.similar_owned_items) ? res.similar_owned_items : [];
  const aiSource = res.ai_source || candidate.ai_source || "local-smart-scan";
  const productMeta = sc.productMeta || res.product_meta || null;
  const safeProductUrl = getSafeHttpUrl(productMeta?.url);
  const productPrice = String(productMeta?.price || "").trim();
  const productBrand = String(productMeta?.brand || candidate.brand || "").trim();
  const urlWarning = String(sc.urlWarning || res.url_warning || "").trim();

  const overlapHtml =
    similarItems.length > 0 || verdict.overlap_warning
      ? `
        <div class="shopcheck-overlap-box" role="note">
          <div class="shopcheck-overlap-head">
            <span aria-hidden="true">⚠</span>
            <strong>Closet Overlap Alert (${similarItems.length} similar ${similarItems.length === 1 ? "piece" : "pieces"} already owned)</strong>
          </div>
          ${verdict.overlap_warning ? `<p class="shopcheck-overlap-note">${esc(verdict.overlap_warning)}</p>` : ""}
          ${
            similarItems.length
              ? `<div class="shopcheck-overlap-list">
                  ${similarItems
                    .map((sim) => {
                      const owned = wardrobeById.get(sim.id);
                      const imgSrc = owned?.image_data || WARDROBE_PLACEHOLDER_IMG;
                      const swatchHex = sim.color_hex || owned?.primary_hex || "#3F3F46";
                      const colorLabel = sim.primary_color || owned?.primary_color || nearestFashionColor(swatchHex).name;
                      const brandPart = sim.brand || owned?.brand ? ` · ${sim.brand || owned?.brand}` : "";
                      return `
                        <button type="button" class="shopcheck-overlap-item" data-shopcheck-open-item="${esc(sim.id)}">
                          <img src="${esc(imgSrc)}" alt="${esc(sim.name || owned?.name || "Owned piece")}" />
                          <div class="shopcheck-overlap-meta">
                            <strong>${esc(sim.name || owned?.name || "Owned Piece")}</strong>
                            <span class="shopcheck-overlap-color">
                              <span class="swatch-mini" style="background:${esc(swatchHex)}"></span>
                              <span>${esc(colorLabel)}${esc(brandPart)}</span>
                            </span>
                            ${sim.similarity_reason ? `<span class="shopcheck-overlap-reason">${esc(sim.similarity_reason)}</span>` : ""}
                          </div>
                        </button>
                      `;
                    })
                    .join("")}
                </div>`
              : ""
          }
        </div>
      `
      : "";

  const verdictCard = $("#shopcheck-verdict-card");
  if (verdictCard) {
    verdictCard.className = `shopcheck-verdict-strip level-${level}`;
    verdictCard.innerHTML = `
      <div class="shopcheck-verdict-top">
        ${
          verdictScore !== null && level !== "empty"
            ? `<div class="shopcheck-score-pill" aria-label="Closet match score ${verdictScore} out of 100">${verdictScore}<small>/ 100</small></div>`
            : ""
        }
        <div class="shopcheck-verdict-title-wrap">
          <div class="shopcheck-verdict-badges">
            <span class="shopcheck-verdict-badge level-${level}">
              <span class="shopcheck-status-dot" aria-hidden="true"></span>
              <span>${esc(verdictTitle.toUpperCase())}</span>
            </span>
            <span class="source-pill">${esc(formatShopCheckSourceLabel(aiSource))}</span>
            ${productPrice ? `<span class="shopcheck-price-badge">${esc(productPrice)}</span>` : ""}
            ${safeProductUrl ? `<a class="shopcheck-product-link" href="${esc(safeProductUrl)}" target="_blank" rel="noopener noreferrer">View Product ↗</a>` : ""}
          </div>
          <h3 class="shopcheck-verdict-heading">${esc(candidate.name || productMeta?.title || "Store Piece")}${productBrand ? ` <span class="muted" style="font-family:var(--font-sans);font-size:0.86rem;font-weight:500;">· ${esc(productBrand)}</span>` : ""}</h3>
          ${verdict.summary ? `<p class="shopcheck-verdict-summary">${esc(verdict.summary)}</p>` : ""}
          <div class="shopcheck-verdict-stats">
            <span class="stat-pill"><strong>${outfitCount}</strong> ${outfitCount === 1 ? "Outfit" : "Outfits"}</span>
            <span class="stat-pill"><strong>${compatCount}</strong> Compatible ${compatCount === 1 ? "Piece" : "Pieces"}</span>
            <span class="stat-pill">
              <span class="swatch-mini" style="background:${esc(candHex)}"></span>
              <span>${esc(candColorName)}</span>
            </span>
          </div>
        </div>
      </div>
      ${urlWarning ? `<div class="shopcheck-info-note" role="note">${esc(urlWarning)}</div>` : ""}
      ${res.ai_warning ? `<div class="shopcheck-warning-banner" role="alert"><strong>Note:</strong> ${esc(res.ai_warning)}</div>` : ""}
      ${overlapHtml}
    `;
  }

  // Populate Quick-Edit Strip
  const editImg = $("#shopcheck-edit-img");
  if (editImg) editImg.src = sc.photo?.dataUrl || WARDROBE_PLACEHOLDER_IMG;
  const editName = $("#shopcheck-edit-name");
  if (editName) editName.value = candidate.name || "Store Piece";
  const editCat = $("#shopcheck-edit-category");
  if (editCat) editCat.value = candidate.category || "tops";
  const editColor = $("#shopcheck-edit-color");
  if (editColor) editColor.value = candHex;
  const editColorLabel = $("#shopcheck-edit-color-label");
  if (editColorLabel) editColorLabel.textContent = candColorName;

  // Populate Matching Outfits Grid
  const outfitsHeading = $("#shopcheck-outfits-heading");
  const outfitsSub = $("#shopcheck-outfits-sub");
  const outfitsGrid = $("#shopcheck-outfits-grid");

  if (outfitsHeading) {
    outfitsHeading.textContent = `Matching Outfits With Your Closet (${outfits.length})`;
  }
  if (outfitsSub) {
    outfitsSub.textContent = outfits.length
      ? "The store piece is marked IN STORE alongside real pieces from your wardrobe. Tap any owned piece to inspect it."
      : state.wardrobe.length === 0
      ? "Add a few items to your wardrobe first so Tanuki can pair this piece with what you own."
      : "No strong full outfits matched yet. Try adjusting the category or color above and tap Re-check Outfits ($0).";
  }

  if (outfitsGrid) {
    if (!outfits.length) {
      outfitsGrid.innerHTML = `
        <div class="empty-state">
          <h3>${state.wardrobe.length === 0 ? "Your closet is empty" : "No complete outfits matched yet"}</h3>
          <p>${
            state.wardrobe.length === 0
              ? "Add a few tops, bottoms, and shoes in Add & Scan (or load starter pieces) to test store purchases."
              : "Check if the detected category or color above needs a quick correction, then hit Re-check Outfits ($0)."
          }</p>
          ${
            state.wardrobe.length === 0
              ? `<div class="empty-actions"><button type="button" class="btn btn-primary" data-view-jump="upload">+ Add &amp; Scan Pieces</button></div>`
              : ""
          }
        </div>
      `;
    } else {
      outfitsGrid.innerHTML = outfits
        .map((outfit, oIdx) => {
          const items = Array.isArray(outfit.items) ? outfit.items : [];
          const palette = Array.isArray(outfit.color_palette) ? outfit.color_palette : [];
          const tips = Array.isArray(outfit.tips_applied) ? outfit.tips_applied : [];
          const score = Math.round(Number(outfit.score || 0));
          const orderedItems = [...items].sort((a, b) => {
            const aStore = a.id === "__shop_candidate__" || Boolean(a.is_shop_candidate);
            const bStore = b.id === "__shop_candidate__" || Boolean(b.is_shop_candidate);
            return Number(bStore) - Number(aStore);
          });
          const displayItems = orderedItems.slice(0, 3);
          const pieceNames = items.map((p) => String(p.name || "").trim()).filter(Boolean);
          const rowTitle = pieceNames.length ? pieceNames.slice(0, 2).join(" + ") : `Pairing #${oIdx + 1}`;
          const tilesHtml = displayItems
            .map((rawPiece) => {
              const isStore = rawPiece.id === "__shop_candidate__" || Boolean(rawPiece.is_shop_candidate);
              const owned = isStore ? null : wardrobeById.get(rawPiece.id);
              const piece = isStore ? { ...candidate, ...rawPiece } : owned || rawPiece;
              const imgSrc = isStore
                ? sc.photo?.dataUrl || WARDROBE_PLACEHOLDER_IMG
                : owned?.image_data || rawPiece.image_data || WARDROBE_PLACEHOLDER_IMG;

              if (isStore) {
                return `
                  <div class="shopcheck-outfit-tile is-store-piece">
                    <img src="${esc(imgSrc)}" alt="${esc(piece.name || "Store piece")}" />
                    <span class="shopcheck-instore-badge">IN STORE</span>
                  </div>
                `;
              }

              const clickableAttr = owned ? `data-shopcheck-open-item="${esc(owned.id)}"` : "";
              return owned
                ? `<button type="button" class="shopcheck-outfit-tile is-closet-piece" ${clickableAttr} title="Inspect ${esc(piece.name || "wardrobe piece")}" aria-label="Inspect ${esc(piece.name || "wardrobe piece")} in your closet"><img src="${esc(imgSrc)}" alt="${esc(piece.name || "Wardrobe piece")}" /></button>`
                : `<div class="shopcheck-outfit-tile"><img src="${esc(imgSrc)}" alt="${esc(piece.name || "Wardrobe piece")}" /></div>`;
            })
            .join("");

          return `
            <article class="shopcheck-outfit-row">
              <div class="shopcheck-outfit-tiles">${tilesHtml}</div>
              <div class="shopcheck-outfit-meta">
                <div class="shopcheck-outfit-meta-top">
                  <h4 class="shopcheck-outfit-title">${esc(rowTitle)}</h4>
                  <div class="shopcheck-outfit-score-meta">
                    <span>${score}/100</span>
                    ${outfit.harmony_type ? `<span class="harmony-pill">${esc(outfit.harmony_type)}</span>` : ""}
                    <span class="palette-dots">
                      ${palette
                        .map((c) => `<span class="palette-dot" title="${esc(c.name || "")}" style="background:${esc(c.hex || "#3F3F46")}"></span>`)
                        .join("")}
                    </span>
                  </div>
                </div>
                ${outfit.stylist_note ? `<p class="shopcheck-outfit-note">${esc(outfit.stylist_note)}</p>` : ""}
                ${
                  tips.length
                    ? `<details class="tips-details"><summary>Styling details (${tips.length})</summary><ul class="tips-list">${tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></details>`
                    : ""
                }
              </div>
            </article>
          `;
        })
        .join("");
    }
  }

  // Update Decision Action Bar buttons
  const buyBtn = $("#shopcheck-buy-btn");
  if (buyBtn) {
    buyBtn.disabled = sc.addedToWardrobe;
    buyBtn.textContent = sc.addedToWardrobe ? "Added to Wardrobe ✓" : "Bought It → Add to Wardrobe";
  }

  const wishBtn = $("#shopcheck-wishlist-btn");
  if (wishBtn) {
    const existingWish = (state.settings.saved_piece_ideas || []).some(
      (x) => String(x.name || "").trim().toLowerCase() === String(candidate.name || "").trim().toLowerCase()
    );
    const isSaved = sc.savedToWishlist || existingWish;
    wishBtn.disabled = isSaved;
    wishBtn.textContent = isSaved ? "Saved to Wishlist ✓" : "Save to Wishlist";
  }
}

/**
 * Imports the evaluated Shop Fit Check candidate directly into the user's wardrobe and persists it.
 * @returns {Promise<void>}
 */
export async function addShopCheckCandidateToWardrobe() {
  const sc = state.shopCheck;
  if (!sc.result || sc.addedToWardrobe) return;

  const limit = getWardrobeItemLimit();
  if (limit !== null && state.wardrobe.length >= limit) {
    toast(
      `Wardrobe limit reached (${limit}/${limit} items). Delete an existing piece before adding more.`,
      true
    );
    return;
  }

  const buyBtn = $("#shopcheck-buy-btn");
  if (buyBtn) {
    buyBtn.disabled = true;
    buyBtn.textContent = "Adding...";
  }

  try {
    const edited = buildCandidateOverrideFromForm();
    const productMeta = sc.productMeta || sc.result?.product_meta || null;
    const now = new Date().toISOString();
    const userHint = ($("#shopcheck-hint")?.value || "").trim();
    const noteParts = ["Added from Shop Fit Check"];
    if (userHint) noteParts.push(userHint);
    if (productMeta?.price) noteParts.push(String(productMeta.price).trim());
    const newItem = upgradeWardrobeItem(
      {
        ...edited,
        brand: (edited.brand || productMeta?.brand || "").trim(),
        id: uid(),
        image_data: sc.photo?.dataUrl || WARDROBE_PLACEHOLDER_IMG,
        back_image_data: "",
        original_image_data: sc.photo ? (sc.photo.scanDataUrl || sc.photo.dataUrl) : "",
        original_back_image_data: "",
        studio_generated_front: false,
        studio_generated_back: false,
        photo_mode_front: "original",
        photo_mode_back: "original",
        ai_source: sc.result?.ai_source || edited.ai_source || "local-smart-scan",
        notes: noteParts.join(" · "),
        wear_count: 0,
        manually_edited: true,
        created_at: now,
        updated_at: now,
      },
      true
    );

    await persistItem(newItem);
    sc.addedToWardrobe = true;
    renderWardrobe();
    renderStats();
    updateStorageIndicators();
    renderShopCheckResults();
    toast(`Added "${newItem.name}" to your wardrobe!`);
  } catch (err) {
    toast(err?.message || "Could not add piece to wardrobe.", true);
    if (buyBtn) {
      buyBtn.disabled = false;
      buyBtn.textContent = "Bought It → Add to Wardrobe";
    }
  }
}

/**
 * Saves the evaluated Shop Fit Check candidate to the user's Piece Ideas wishlist and persists settings.
 * @returns {Promise<void>}
 */
export async function saveShopCheckCandidateToWishlist() {
  const sc = state.shopCheck;
  if (!sc.result || sc.savedToWishlist) return;

  const edited = buildCandidateOverrideFromForm();
  const productMeta = sc.productMeta || sc.result?.product_meta || null;
  const safeProductUrl = getSafeHttpUrl(productMeta?.url);
  const brandLabel = String(productMeta?.brand || edited.brand || "").trim();
  const estPrice = String(productMeta?.price || "").trim();
  const verdict = sc.result?.verdict || {};
  const outfitsCount = Number.isFinite(Number(verdict.outfit_count))
    ? Number(verdict.outfit_count)
    : Array.isArray(sc.result?.outfits)
    ? sc.result.outfits.length
    : 0;
  const score = Number.isFinite(Number(verdict.score)) ? Math.round(Number(verdict.score)) : null;

  const idea = {
    id: `shop-${uid()}`,
    name: edited.name,
    category: edited.category,
    subcategory: edited.subcategory,
    color_name: edited.primary_color,
    color_hex: edited.color_hex,
    est_price: estPrice,
    trend_tag: "Shop Fit Check",
    why_it_fits:
      verdict.summary ||
      (score !== null
        ? `Scored ${score}/100 with ${outfitsCount} matching closet ${outfitsCount === 1 ? "outfit" : "outfits"}.`
        : "Saved from Shop Fit Check."),
    outfits_unlocked: outfitsCount,
    shop_links: safeProductUrl ? [{ label: brandLabel || "Store Link", url: safeProductUrl }] : [],
    saved_at: new Date().toISOString(),
  };

  const cur = Array.isArray(state.settings.saved_piece_ideas) ? state.settings.saved_piece_ideas : [];
  const exists = cur.some(
    (x) => String(x.name || "").trim().toLowerCase() === String(idea.name || "").trim().toLowerCase()
  );

  try {
    if (!exists) {
      state.settings.saved_piece_ideas = [idea, ...cur];
      await persistSettingsOnly();
      renderSavedPieceIdeas();
    }
    sc.savedToWishlist = true;
    renderShopCheckResults();
    toast(`Saved "${idea.name}" to your Wishlist!`);
  } catch (err) {
    toast(err?.message || "Could not save to wishlist.", true);
  }
}

/**
 * Resets the Shop Fit Check workflow state, form inputs, and results back to a clean slate.
 * @param {Object} [options={}] - Reset options (`focusPicker`, `preserveMode`).
 * @returns {void}
 */
export function resetShopCheckState({ focusPicker = false, preserveMode = true } = {}) {
  const nextMode = preserveMode ? (state.shopCheck?.mode || "photo") : "photo";
  state.shopCheck = createInitialShopCheckState(nextMode);
  const fileInput = $("#shopcheck-photo-input");
  if (fileInput) fileInput.value = "";
  const urlInput = $("#shopcheck-url-input");
  if (urlInput) urlInput.value = "";
  const catSel = $("#shopcheck-category");
  if (catSel) catSel.value = "";
  const occSel = $("#shopcheck-occasion");
  if (occSel) occSel.value = "";
  const hintInput = $("#shopcheck-hint");
  if (hintInput) hintInput.value = "";
  clearShopCheckUrlError();
  renderShopCheckBlockedNotice();
  $("#shopcheck-results")?.classList.add("hidden");
  $("#shopcheck-empty-placeholder")?.classList.remove("hidden");
  setShopCheckMode(nextMode, { focusControl: false });
  if (focusPicker) {
    $("#view-shopcheck")?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (nextMode === "link") {
      $("#shopcheck-url-input")?.focus();
    } else {
      $("#shopcheck-pick-btn")?.focus();
    }
  }
}
