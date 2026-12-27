/* Tanuki — Blocking save overlay, IndexedDB/Google Drive persistence, onboarding bootstrap, and starter bundle. */

import { comparePlainDates } from "../calendar_utils.js";
import {
  CURRENT_SCHEMA_VERSION,
  DRIVE_DATA_FILENAME,
  DRIVE_FOLDER_NAME,
  GoogleDriveStore,
  LocalBrowserStore,
} from "../storage.js";
import { watchSystemTheme } from "../theme_system.js";
import {
  $,
  DEFAULT_ABOUT_ME,
  DRIVE_RENAME_DEFERRED_KEY,
  FALLBACK_FASHION_COLORS,
  FALLBACK_SUBCATEGORIES,
  esc,
  getLegacyPref,
  isAdminOrDeveloper,
  normalizeModePref,
  readInitialAppearancePrefs,
  removePrefWithLegacy,
  resolveSettingsAppearance,
  state,
  toast,
} from "./state.js";
import {
  api,
  loadAdminUsage,
  loadUserQuota,
  renderQuotaMeters,
  syncUserUI,
  verifyAccountAccess,
} from "./api_and_quota.js";
import { renderCalendarView } from "./calendar_and_shopcheck.js";
import {
  migrateSettings,
  normalizeAboutMe,
  upgradeOutfit,
  upgradeWardrobeItem,
} from "./color_and_items.js";
import { applyAppearanceSettings } from "./image_processing.js";
import { openModal } from "./item_modal.js";
import { renderStats } from "./stats_view.js";
import { loadTrends, renderSavedOutfits } from "./stylist_and_explore.js";
import { refreshSubcatFilterDropdown, renderWardrobe, switchView } from "./wardrobe_view.js";

/**
 * Formats a byte count into a compact human-readable size label (B, KB, or MB).
 * @param {number} bytes - Byte count.
 * @returns {string} Formatted byte size string.
 */
export function formatBytesLabel(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${Math.round(n)} B`;
}

/**
 * Creates a progress callback that maps Google Drive upload transfer progress into the blocking save overlay bar.
 * @param {number} basePct - Starting progress percentage (0–100).
 * @param {number} spanPct - Percentage span allocated to this upload step.
 * @param {string} [labelPrefix="Uploading to Google Drive"] - Status text prefix displayed during upload.
 * @returns {function(Object): void} Progress callback accepting `{ phase, loaded, total, percent }`.
 */
export function createDriveProgressReporter(basePct, spanPct, labelPrefix = "Uploading to Google Drive") {
  return ({ phase, loaded = 0, total = 0, percent = 0, attempt = 0 } = {}) => {
    if (phase === "retrying") {
      updateBlockingSaveOverlay({
        status: `Connection hiccup — retrying Google Drive (${attempt})…`,
        progress: basePct,
        confirming: true,
      });
      return;
    }
    if (phase === "confirming") {
      const sizeText = total > 0 ? ` (${formatBytesLabel(total)})` : "";
      updateBlockingSaveOverlay({
        status: `Uploaded${sizeText} — waiting for Google Drive to confirm…`,
        progress: Math.min(97, Math.round(basePct + spanPct)),
        confirming: true,
      });
      return;
    }
    const ratio = total > 0 ? Math.min(1, loaded / total) : Math.min(1, percent / 100);
    const mapped = Math.min(95, Math.round(basePct + ratio * spanPct));
    const detail = total > 0
      ? `${formatBytesLabel(loaded)} / ${formatBytesLabel(total)}`
      : `${Math.round(ratio * 100)}%`;
    updateBlockingSaveOverlay({
      status: `${labelPrefix}… ${detail}`,
      progress: mapped,
      confirming: false,
    });
  };
}

/**
 * Displays the full-screen blocking save overlay while writing wardrobe data to storage.
 * @param {Object} [options={}] - Overlay copy and state (`title`, `status`, `note`, `progress`, `confirming`).
 * @returns {void}
 */
export function showBlockingSaveOverlay({
  title = "Saving to your wardrobe now…",
  status = "Preparing pieces…",
  note = "Please wait — don't close this tab or click anything until saving finishes.",
  progress = 0,
  confirming = false,
} = {}) {
  state.blockingSaveActive = true;
  document.body?.setAttribute("aria-busy", "true");
  const overlay = $("#blocking-save-overlay");
  const titleEl = $("#blocking-save-title");
  const statusEl = $("#blocking-save-status");
  const noteEl = $("#blocking-save-note");
  const pctEl = $("#blocking-save-pct");
  const barEl = $("#blocking-save-bar-fill");
  const pct = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
  if (titleEl) titleEl.textContent = title;
  if (statusEl) statusEl.textContent = status;
  if (noteEl) noteEl.textContent = note;
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (barEl) {
    barEl.style.width = `${pct}%`;
    barEl.classList.toggle("is-confirming", Boolean(confirming));
  }
  overlay?.classList.remove("hidden");
}

/**
 * Updates the text, progress bar percentage, and confirmation state of the active blocking save overlay.
 * @param {Object} [options={}] - Fields to update (`title`, `status`, `note`, `progress`, `confirming`).
 * @returns {void}
 */
export function updateBlockingSaveOverlay({ title, status, note, progress, confirming } = {}) {
  if (title !== undefined) {
    const titleEl = $("#blocking-save-title");
    if (titleEl) titleEl.textContent = title;
  }
  if (status !== undefined) {
    const statusEl = $("#blocking-save-status");
    if (statusEl) statusEl.textContent = status;
  }
  if (note !== undefined) {
    const noteEl = $("#blocking-save-note");
    if (noteEl) noteEl.textContent = note;
  }
  if (progress !== undefined) {
    const pct = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
    const pctEl = $("#blocking-save-pct");
    if (pctEl) pctEl.textContent = `${pct}%`;
    const barEl = $("#blocking-save-bar-fill");
    if (barEl) barEl.style.width = `${pct}%`;
  }
  if (confirming !== undefined) {
    const barEl = $("#blocking-save-bar-fill");
    if (barEl) barEl.classList.toggle("is-confirming", Boolean(confirming));
  }
}

/**
 * Dismisses the blocking save overlay and clears `aria-busy` on the document body.
 * @returns {void}
 */
export function hideBlockingSaveOverlay() {
  state.blockingSaveActive = false;
  document.body?.removeAttribute("aria-busy");
  const barEl = $("#blocking-save-bar-fill");
  if (barEl) barEl.classList.remove("is-confirming");
  $("#blocking-save-overlay")?.classList.add("hidden");
}

export const BG_DRIVE_SYNC_DEBOUNCE_MS = 5000;

const bgSync = {
  debounceTimer: null,
  countdownTimer: null,
  syncedHideTimer: null,
  inFlightPromise: null,
  queuedAfterInFlight: false,
  syncRevision: 0,
  lastSyncedRevision: 0,
  lastEditAt: 0,
  nextSyncAt: 0,
  pendingCount: 0,
  queuedDuringUploadCount: 0,
  progressPct: 0,
  status: "idle",
  lastError: "",
};

/**
 * Updates the desktop, mobile, and Item Detail sync status pills with the current background Drive queue state.
 * @returns {void}
 */
export function renderBackgroundSyncStatus() {
  const pills = [
    { el: $("#bg-sync-pill"), compact: false },
    { el: $("#mobile-bg-sync-pill"), compact: true },
    { el: $("#pdp-sync-pill"), compact: true },
  ];
  const active = state.storageMode === "gdrive" && bgSync.status !== "idle";
  for (const { el, compact } of pills) {
    if (!el) continue;
    el.classList.remove("is-pending", "is-syncing", "is-synced", "is-error");
    if (!active) {
      el.classList.add("hidden");
      el.textContent = "";
      el.disabled = false;
      continue;
    }
    el.classList.remove("hidden");
    if (bgSync.status === "pending") {
      const secs = Math.max(1, Math.ceil((bgSync.nextSyncAt - Date.now()) / 1000));
      el.classList.add("is-pending");
      el.textContent = compact
        ? `Sync in ${secs}s`
        : `Pending sync (${bgSync.pendingCount}) · ${secs}s · Sync now`;
      el.title = "Changes saved locally — click to sync to Google Drive now";
      el.disabled = false;
    } else if (bgSync.status === "syncing") {
      el.classList.add("is-syncing");
      if (bgSync.queuedAfterInFlight) {
        el.textContent = compact
          ? `Syncing (+${bgSync.queuedDuringUploadCount})`
          : `Syncing… (+${bgSync.queuedDuringUploadCount} queued)`;
        el.title = "Uploading current snapshot to Google Drive; newer edits are buffered for the next sync";
      } else {
        el.textContent = compact
          ? "Syncing…"
          : `Syncing… ${bgSync.progressPct > 0 ? `${bgSync.progressPct}%` : ""}`.trim();
        el.title = "Uploading latest changes to Google Drive";
      }
      el.disabled = true;
    } else if (bgSync.status === "synced") {
      el.classList.add("is-synced");
      el.textContent = compact ? "Synced" : "Synced to Drive";
      el.title = "All changes are synced to Google Drive";
      el.disabled = false;
    } else if (bgSync.status === "error") {
      el.classList.add("is-error");
      el.textContent = compact ? "Retry Sync" : "Sync failed · Retry";
      el.title = bgSync.lastError || "Google Drive sync failed — click to retry";
      el.disabled = false;
    }
  }
}

/**
 * Returns whether Google Drive has pending, in-flight, or failed background edits not yet confirmed.
 * @returns {boolean} True when leaving the page could lose unconfirmed Google Drive updates.
 */
export function hasPendingBackgroundDriveSync() {
  return Boolean(
    state.storageMode === "gdrive" &&
      (bgSync.status === "pending" ||
        bgSync.status === "syncing" ||
        bgSync.status === "error" ||
        bgSync.syncRevision > bgSync.lastSyncedRevision)
  );
}

/**
 * Clears all background Drive sync timers and resets queue state to idle (used on sign-out).
 * @returns {void}
 */
export function resetBackgroundDriveSync() {
  if (bgSync.debounceTimer) clearTimeout(bgSync.debounceTimer);
  if (bgSync.countdownTimer) clearInterval(bgSync.countdownTimer);
  if (bgSync.syncedHideTimer) clearTimeout(bgSync.syncedHideTimer);
  bgSync.debounceTimer = null;
  bgSync.countdownTimer = null;
  bgSync.syncedHideTimer = null;
  bgSync.inFlightPromise = null;
  bgSync.queuedAfterInFlight = false;
  bgSync.syncRevision = 0;
  bgSync.lastSyncedRevision = 0;
  bgSync.lastEditAt = 0;
  bgSync.nextSyncAt = 0;
  bgSync.pendingCount = 0;
  bgSync.queuedDuringUploadCount = 0;
  bgSync.progressPct = 0;
  bgSync.status = "idle";
  bgSync.lastError = "";
  renderBackgroundSyncStatus();
}

/**
 * Starts the 1-second countdown UI ticker for a scheduled background Drive sync.
 * @returns {void}
 */
function startBgSyncCountdown() {
  if (bgSync.countdownTimer) clearInterval(bgSync.countdownTimer);
  bgSync.countdownTimer = setInterval(() => {
    if (bgSync.status !== "pending") {
      clearInterval(bgSync.countdownTimer);
      bgSync.countdownTimer = null;
      return;
    }
    renderBackgroundSyncStatus();
  }, 1000);
}

/**
 * Executes a single-writer background Google Drive upload and coalesces any edits made while in flight.
 * @returns {Promise<void>} Resolves when the active upload attempt settles.
 */
async function runBackgroundDriveUpload() {
  if (bgSync.debounceTimer) {
    clearTimeout(bgSync.debounceTimer);
    bgSync.debounceTimer = null;
  }
  if (bgSync.countdownTimer) {
    clearInterval(bgSync.countdownTimer);
    bgSync.countdownTimer = null;
  }
  if (bgSync.inFlightPromise) return bgSync.inFlightPromise;
  if (state.storageMode !== "gdrive" || !state.gdrive) return;

  const snapshotRev = bgSync.syncRevision;
  bgSync.status = "syncing";
  bgSync.lastError = "";
  bgSync.progressPct = 0;
  bgSync.queuedAfterInFlight = false;
  bgSync.queuedDuringUploadCount = 0;
  renderBackgroundSyncStatus();

  const task = state.gdrive.saveAll(
    {
      items: state.wardrobe,
      outfits: state.outfits,
      calendar_logs: state.calendarLogs,
      settings: state.settings,
    },
    {
      onProgress: ({ percent = 0, loaded = 0, total = 0 } = {}) => {
        const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : Math.min(99, Math.round(percent));
        bgSync.progressPct = Math.max(0, pct);
        renderBackgroundSyncStatus();
      },
    }
  );
  bgSync.inFlightPromise = task;

  try {
    await task;
  } catch (err) {
    bgSync.inFlightPromise = null;
    bgSync.status = "error";
    bgSync.lastError = err?.message || "Google Drive sync failed.";
    renderBackgroundSyncStatus();
    toast(`Google Drive sync paused: ${bgSync.lastError} Click "Retry" in the header to try again.`, true);
    return;
  }
  bgSync.lastSyncedRevision = Math.max(bgSync.lastSyncedRevision, snapshotRev);
  try {
    updateStorageIndicators();
  } catch {
    // Non-fatal UI badge refresh error after successful Drive write
  }
  if (bgSync.syncRevision > snapshotRev || bgSync.queuedAfterInFlight) {
    bgSync.inFlightPromise = null;
    bgSync.queuedAfterInFlight = false;
    bgSync.queuedDuringUploadCount = 0;
    const remainingMs = Math.max(0, BG_DRIVE_SYNC_DEBOUNCE_MS - (Date.now() - bgSync.lastEditAt));
    bgSync.status = "pending";
    bgSync.nextSyncAt = Date.now() + remainingMs;
    if (remainingMs > 0) {
      startBgSyncCountdown();
      bgSync.debounceTimer = setTimeout(() => {
        runBackgroundDriveUpload();
      }, remainingMs);
    } else {
      bgSync.debounceTimer = setTimeout(() => {
        runBackgroundDriveUpload();
      }, 0);
    }
    renderBackgroundSyncStatus();
  } else {
    bgSync.inFlightPromise = null;
    bgSync.pendingCount = 0;
    bgSync.queuedDuringUploadCount = 0;
    bgSync.progressPct = 100;
    bgSync.status = "synced";
    renderBackgroundSyncStatus();
    if (bgSync.syncedHideTimer) clearTimeout(bgSync.syncedHideTimer);
    bgSync.syncedHideTimer = setTimeout(() => {
      if (bgSync.status === "synced") {
        bgSync.status = "idle";
        renderBackgroundSyncStatus();
      }
    }, 4000);
  }
}

/**
 * Schedules a trailing debounced background Google Drive sync without disrupting any in-flight upload.
 * @param {number} [delayMs=BG_DRIVE_SYNC_DEBOUNCE_MS] - Idle wait time in milliseconds before syncing.
 * @returns {void}
 */
export function scheduleBackgroundDriveSync(delayMs = BG_DRIVE_SYNC_DEBOUNCE_MS) {
  if (state.storageMode !== "gdrive" || !state.gdrive) return;
  if (bgSync.syncedHideTimer) {
    clearTimeout(bgSync.syncedHideTimer);
    bgSync.syncedHideTimer = null;
  }
  bgSync.syncRevision += 1;
  bgSync.lastEditAt = Date.now();

  if (bgSync.inFlightPromise) {
    bgSync.queuedAfterInFlight = true;
    bgSync.queuedDuringUploadCount += 1;
    bgSync.pendingCount += 1;
    renderBackgroundSyncStatus();
    return;
  }

  bgSync.status = "pending";
  bgSync.lastError = "";
  bgSync.pendingCount += 1;
  if (bgSync.debounceTimer) clearTimeout(bgSync.debounceTimer);
  const wait = Math.max(0, Number(delayMs) || 0);
  bgSync.nextSyncAt = Date.now() + wait;
  startBgSyncCountdown();
  bgSync.debounceTimer = setTimeout(() => {
    runBackgroundDriveUpload();
  }, wait);
  renderBackgroundSyncStatus();
}

/**
 * Immediately flushes all pending or failed background Google Drive edits until synced or errored.
 * @returns {Promise<boolean>} True when Drive is fully caught up, false if an error occurred.
 */
export async function flushBackgroundDriveSync() {
  if (state.storageMode !== "gdrive" || !state.gdrive) return true;
  if (bgSync.debounceTimer) {
    clearTimeout(bgSync.debounceTimer);
    bgSync.debounceTimer = null;
  }
  if (bgSync.countdownTimer) {
    clearInterval(bgSync.countdownTimer);
    bgSync.countdownTimer = null;
  }
  while (
    bgSync.inFlightPromise ||
    bgSync.syncRevision > bgSync.lastSyncedRevision ||
    bgSync.status === "error" ||
    bgSync.status === "pending"
  ) {
    if (bgSync.inFlightPromise) {
      await bgSync.inFlightPromise.catch(() => {});
      continue;
    }
    await runBackgroundDriveUpload();
    if (bgSync.status === "error") return false;
    if (bgSync.syncRevision <= bgSync.lastSyncedRevision) break;
  }
  return bgSync.status !== "error";
}

/**
 * Persists the entire application dataset (settings, wardrobe, outfits, calendar logs) to the active storage backend.
 * @param {Object} [options={}] - Optional sync options (e.g., `onUploadProgress` for Google Drive).
 * @returns {Promise<void>}
 */
export async function persistAll(options = {}) {
  if (state.storageMode === "gdrive" && state.gdrive) {
    if (bgSync.debounceTimer) {
      clearTimeout(bgSync.debounceTimer);
      bgSync.debounceTimer = null;
    }
    if (bgSync.countdownTimer) {
      clearInterval(bgSync.countdownTimer);
      bgSync.countdownTimer = null;
    }
    const revAtStart = bgSync.syncRevision;
    await state.gdrive.saveAll(
      {
        items: state.wardrobe,
        outfits: state.outfits,
        calendar_logs: state.calendarLogs,
        settings: state.settings,
      },
      {
        onProgress: typeof options?.onUploadProgress === "function" ? options.onUploadProgress : null,
      }
    );
    bgSync.lastSyncedRevision = Math.max(bgSync.lastSyncedRevision, revAtStart);
    if (bgSync.syncRevision <= bgSync.lastSyncedRevision && !bgSync.inFlightPromise) {
      bgSync.pendingCount = 0;
      bgSync.queuedDuringUploadCount = 0;
      bgSync.status = "synced";
      renderBackgroundSyncStatus();
    }
    updateStorageIndicators();
  } else {
    await LocalBrowserStore.replaceAll({
      items: state.wardrobe,
      outfits: state.outfits,
      calendar_logs: state.calendarLogs,
      settings: state.settings,
    });
  }
}

/**
 * Saves a single outfit calendar log entry to IndexedDB or triggers a Google Drive sync.
 * @param {Object} entry - Calendar log entry to persist.
 * @returns {Promise<void>}
 */
export async function persistCalendarLog(entry) {
  const idx = state.calendarLogs.findIndex((c) => c.id === entry.id);
  if (idx >= 0) {
    state.calendarLogs[idx] = entry;
  } else {
    state.calendarLogs.unshift(entry);
  }
  state.calendarLogs.sort((a, b) => comparePlainDates(b.date || "", a.date || "") || (b.created_at || "").localeCompare(a.created_at || ""));
  if (state.storageMode === "gdrive") {
    await persistAll();
  } else {
    await LocalBrowserStore.saveCalendarLog(entry);
  }
}

/**
 * Deletes an outfit calendar log entry from the active storage backend.
 * @param {string} entryId - ID of the calendar log entry to remove.
 * @returns {Promise<void>}
 */
export async function removeCalendarLog(entryId) {
  state.calendarLogs = state.calendarLogs.filter((c) => c.id !== entryId);
  if (state.storageMode === "gdrive") {
    await persistAll();
  } else {
    await LocalBrowserStore.deleteCalendarLog(entryId);
  }
}

/**
 * Persists user settings to IndexedDB or syncs the full Drive archive when in Google Drive mode.
 * @returns {Promise<void>}
 */
export async function persistSettingsOnly() {
  if (state.storageMode === "gdrive") {
    await persistAll();
  } else {
    await LocalBrowserStore.saveSettings(state.settings);
  }
}

/**
 * Saves or updates a single wardrobe item in local IndexedDB or Google Drive storage.
 * @param {Object} item - Wardrobe item to persist.
 * @param {Object} [options={}] - Optional storage sync options (`onProgress`).
 * @returns {Promise<void>}
 */
export async function persistItem(item, options = {}) {
  const normalized = upgradeWardrobeItem(item);
  const prevWardrobe = [...state.wardrobe];
  const idx = state.wardrobe.findIndex((i) => i.id === normalized.id);
  if (idx >= 0) {
    state.wardrobe[idx] = normalized;
  } else {
    state.wardrobe.unshift(normalized);
  }
  if (options?.background && state.storageMode === "gdrive" && state.gdrive) {
    scheduleBackgroundDriveSync();
    return;
  }
  try {
    if (state.storageMode === "gdrive") {
      await persistAll({ onUploadProgress: options?.onUploadProgress });
    } else {
      await LocalBrowserStore.saveItem(normalized);
    }
  } catch (err) {
    state.wardrobe = prevWardrobe;
    throw err;
  }
}

/**
 * Persists a batch of wardrobe items efficiently, showing progress updates for local or Google Drive writes.
 * @param {Object[]} items - Array of wardrobe items to save.
 * @param {Object} [options={}] - Optional progress callbacks (`onItemSaved`, `onDriveProgress`).
 * @returns {Promise<number>} Number of items persisted.
 */
export async function persistItemsBatch(items, options = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const normalizedList = list.map((item) => upgradeWardrobeItem(item));
  const prevWardrobe = [...state.wardrobe];
  const existingIds = new Set(state.wardrobe.map((i) => String(i.id)));
  const additions = [];
  const seenBatchIds = new Set();

  for (const normalized of normalizedList) {
    const idKey = String(normalized.id);
    if (seenBatchIds.has(idKey)) continue;
    seenBatchIds.add(idKey);
    if (existingIds.has(idKey)) {
      const existingIdx = state.wardrobe.findIndex((i) => String(i.id) === idKey);
      if (existingIdx >= 0) state.wardrobe[existingIdx] = normalized;
    } else {
      additions.push(normalized);
      existingIds.add(idKey);
    }
  }
  if (additions.length) {
    state.wardrobe = [...additions, ...state.wardrobe];
  }

  try {
    if (state.storageMode === "gdrive" && state.gdrive) {
      await persistAll({ onUploadProgress: options?.onUploadProgress });
    } else {
      for (let i = 0; i < normalizedList.length; i += 1) {
        const normalized = normalizedList[i];
        await LocalBrowserStore.saveItem(normalized);
        if (typeof options?.onLocalProgress === "function") {
          options.onLocalProgress(i + 1, normalizedList.length, normalized);
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    return normalizedList;
  } catch (err) {
    state.wardrobe = prevWardrobe;
    throw err;
  }
}

/**
 * Removes a wardrobe item by ID from the active storage backend.
 * @param {string} itemId - ID of the item to delete.
 * @param {Object} [options={}] - Optional storage sync options (`onProgress`).
 * @returns {Promise<void>}
 */
export async function removeItem(itemId, options = {}) {
  const prevWardrobe = [...state.wardrobe];
  state.wardrobe = state.wardrobe.filter((i) => i.id !== itemId);
  try {
    if (state.storageMode === "gdrive") {
      await persistAll({ onUploadProgress: options?.onUploadProgress });
    } else {
      await LocalBrowserStore.deleteItem(itemId);
    }
  } catch (err) {
    state.wardrobe = prevWardrobe;
    throw err;
  }
}

/**
 * Saves or updates a saved outfit record in the active storage backend.
 * @param {Object} outfit - Outfit object to persist.
 * @returns {Promise<void>}
 */
export async function persistOutfit(outfit) {
  const idx = state.outfits.findIndex((o) => o.id === outfit.id);
  if (idx >= 0) {
    state.outfits[idx] = outfit;
  } else {
    state.outfits.unshift(outfit);
  }
  if (state.storageMode === "gdrive") {
    await persistAll();
  } else {
    await LocalBrowserStore.saveOutfit(outfit);
  }
}

/**
 * Deletes a saved outfit record by ID from the active storage backend.
 * @param {string} outfitId - ID of the outfit to remove.
 * @returns {Promise<void>}
 */
export async function removeOutfit(outfitId) {
  state.outfits = state.outfits.filter((o) => o.id !== outfitId);
  if (state.storageMode === "gdrive") {
    await persistAll();
  } else {
    await LocalBrowserStore.deleteOutfit(outfitId);
  }
}

/**
 * Bootstraps the Tanuki frontend: applies theme, loads `/api/config`, checks access, and restores storage session.
 * @returns {Promise<void>}
 */
export async function bootstrap() {
  applyAppearanceSettings();
  watchSystemTheme(() => {
    if (normalizeModePref(state.settings.theme_mode || state.settings.theme) === "auto") {
      applyAppearanceSettings();
    }
  });
  try {
    const cfg = await api("/api/config");
    state.serverConfig = {
      ...state.serverConfig,
      ...cfg,
      default_subcategories: cfg.default_subcategories || FALLBACK_SUBCATEGORIES,
      fashion_colors: cfg.fashion_colors || FALLBACK_FASHION_COLORS,
    };
  } catch {
    // Keep embedded fallback config
  }

  // Show local-only Dev Test Sign-In shortcut only on localhost
  const isLocalHost = ["localhost", "127.0.0.1"].includes(window.location.hostname);
  $("#dev-test-signin-wrap").classList.toggle("hidden", !isLocalHost);

  // Every visitor starts on the Blocked / Password Gate page until unlocked
  const unlocked = getLegacyPref(sessionStorage, "tanuki_site_unlocked") === "true";
  if (!unlocked) {
    showBlockedScreen();
    return;
  }

  // If already unlocked in this session, auto-resume local/guest session or show Sign-In page
  const lastMode = getLegacyPref(localStorage, "tanuki_last_storage_mode");
  if (lastMode === "local") {
    const existing = await LocalBrowserStore.loadAll().catch(() => ({ settings: null }));
    const storedEmail = existing?.settings?.email || getLegacyPref(localStorage, "tanuki_last_email") || "";
    if (storedEmail === "guest@local.browser") {
      await enterGuestMode(true);
      return;
    }
    if (storedEmail) {
      await enterLocalStorage(storedEmail);
      return;
    }
  }

  showAuthScreen();
}

/**
 * Shows the site password-lock screen and hides the auth, setup, and main application views.
 * @returns {void}
 */
export function showBlockedScreen() {
  state.access = { allowed: false, email: "", is_guest: false, is_developer: false, role: "blocked", features: {} };
  state.quota = null;
  state.adminUsage = null;
  renderQuotaMeters();
  $("#auth-screen").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  $("#app-shell").classList.add("hidden");
  $("#blocked-screen").classList.remove("hidden");
  $("#site-password-error").classList.add("hidden");
  $("#site-password-input").value = "";
}

/**
 * Shows the sign-in screen and optionally displays an access-denied message for a blocked email.
 * @param {string} [blockedEmail=""] - Blocked email address to report.
 * @param {string} [blockedReason=""] - Reason text explaining why access was denied.
 * @returns {void}
 */
export function showAuthScreen(blockedEmail = "", blockedReason = "") {
  state.access = { allowed: false, email: blockedEmail || "", is_guest: false, is_developer: false, role: "blocked", features: {} };
  $("#blocked-screen").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  $("#app-shell").classList.add("hidden");
  $("#auth-screen").classList.remove("hidden");

  const statusEl = $("#auth-status-msg");
  const pill = $("#blocked-email-pill");
  const errEl = $("#gdrive-error");

  if (blockedEmail) {
    statusEl.textContent = "Sign in with an allowlisted Gmail account, or continue as a Guest locally.";
    pill.textContent = blockedEmail;
    pill.classList.remove("hidden");
    errEl.textContent = blockedReason || `'${blockedEmail}' is not on the Tanuki Wardrobe allowlist.`;
    errEl.classList.remove("hidden");
  } else {
    statusEl.textContent = "Sign in with an allowlisted Gmail account, or continue as a Guest locally.";
    pill.classList.add("hidden");
    errEl.classList.add("hidden");
  }
}

/**
 * Displays the initial storage/profile setup wizard for newly signed-in users.
 * @param {boolean} [allowDriveChoice=true] - Whether to offer the Google Drive storage option.
 * @returns {void}
 */
export function showSetupScreen(allowDriveChoice = true) {
  $("#blocked-screen").classList.add("hidden");
  $("#auth-screen").classList.add("hidden");
  $("#app-shell").classList.add("hidden");
  $("#setup-screen").classList.remove("hidden");

  $("#setup-email-label").textContent = state.access.email;
  $("#setup-name").value = state.settings.name && state.settings.name !== "My Wardrobe"
    ? state.settings.name
    : state.access.email.split("@")[0];
  $("#setup-unit").value = state.settings.preferred_unit || "F";
  $("#setup-city").value = state.settings.default_city || "";
  $("#setup-theme").value = normalizeModePref(state.settings.theme_mode || state.settings.theme);
  $("#setup-gemini-key").value = state.settings.gemini_api_key || "";
  $("#setup-starter").checked = state.wardrobe.length === 0;

  const driveRadio = document.querySelector('input[name="setup-storage"][value="gdrive"]');
  const localRadio = document.querySelector('input[name="setup-storage"][value="local"]');
  if (driveRadio && localRadio) {
    driveRadio.disabled = !allowDriveChoice;
    if (!allowDriveChoice) {
      localRadio.checked = true;
    } else {
      driveRadio.checked = true;
    }
  }
}

/**
 * Opens local IndexedDB storage, verifies account access, upgrades persisted data, and enters the app.
 * @param {string} [overrideEmail=""] - Optional email address overriding stored settings email.
 * @returns {Promise<boolean>} `true` if local storage loaded and app entry succeeded.
 */
export async function enterLocalStorage(overrideEmail = "") {
  const emailInput = String(overrideEmail || "").trim().toLowerCase();
  if (!emailInput || !emailInput.includes("@")) {
    showAuthScreen();
    return false;
  }

  const access = await verifyAccountAccess(emailInput);
  if (!access.allowed) {
    removePrefWithLegacy(localStorage, "tanuki_last_storage_mode");
    removePrefWithLegacy(localStorage, "tanuki_last_email");
    showAuthScreen(emailInput, access.error);
    return false;
  }

  state.access = access;
  localStorage.setItem("tanuki_last_email", access.email);

  const existing = await LocalBrowserStore.loadAll();
  state.storageMode = "local";
  state.gdrive = null;
  localStorage.setItem("tanuki_last_storage_mode", "local");

  const sameAccount = (existing.settings?.email || "").toLowerCase() === access.email;
  const isExistingAccount = Boolean(
    sameAccount && (existing.settings?.setup_completed || existing.items?.length > 0)
  );

  const localAppearance = resolveSettingsAppearance(sameAccount ? existing.settings || {} : {}, true);
  state.settings = {
    name: (sameAccount && existing.settings?.name) || access.email.split("@")[0],
    email: access.email,
    preferred_unit: (sameAccount && existing.settings?.preferred_unit) || "F",
    default_city: (sameAccount && existing.settings?.default_city) || "",
    gemini_api_key: (sameAccount && existing.settings?.gemini_api_key) || "",
    openai_api_key: (sameAccount && existing.settings?.openai_api_key) || "",
    claude_api_key: (sameAccount && existing.settings?.claude_api_key) || "",
    ai_provider: (sameAccount && existing.settings?.ai_provider) || "auto",
    image_provider: (sameAccount && existing.settings?.image_provider) || "auto",
    auto_studio_photos: sameAccount ? existing.settings?.auto_studio_photos !== false : true,
    scan_photo_mode:
      sameAccount && ["free-cutout", "ai-studio", "original"].includes(existing.settings?.scan_photo_mode)
        ? existing.settings.scan_photo_mode
        : "free-cutout",
    custom_subcategories: (sameAccount && existing.settings?.custom_subcategories) || {},
    theme: localAppearance.mode,
    theme_mode: localAppearance.mode,
    theme_palette: localAppearance.palette,
    theme_light_palette: localAppearance.lightPalette,
    theme_dark_palette: localAppearance.darkPalette,
    theme_light_wells: localAppearance.lightWells,
    font_size: (sameAccount && existing.settings?.font_size) || getLegacyPref(localStorage, "tanuki_font_size") || "md",
    compact_grid: sameAccount ? Boolean(existing.settings?.compact_grid) : (getLegacyPref(localStorage, "tanuki_compact_grid") === "true"),
    default_view: (sameAccount && existing.settings?.default_view) || "wardrobe",
    explore_model_gender: (sameAccount && existing.settings?.explore_model_gender) || getLegacyPref(localStorage, "tanuki_explore_gender") || "female",
    explore_model_photo: (sameAccount && existing.settings?.explore_model_photo) || "",
    about_me: normalizeAboutMe(sameAccount ? existing.settings?.about_me : null),
    saved_trends: (sameAccount && Array.isArray(existing.settings?.saved_trends) && existing.settings.saved_trends) || [],
    weekly_trends: (sameAccount && existing.settings?.weekly_trends) || null,
    setup_completed: isExistingAccount,
  };
  state.wardrobe = sameAccount ? (existing.items || []).map(upgradeWardrobeItem) : [];
  state.outfits = sameAccount ? (existing.outfits || []) : [];
  state.calendarLogs = sameAccount && Array.isArray(existing.calendar_logs) ? existing.calendar_logs : [];

  if (!isExistingAccount) {
    showSetupScreen(false);
    return true;
  }

  await enterApp();
  return true;
}

/**
 * Starts or silently resumes a read/write browser-only Guest Preview session without Google sign-in.
 * @param {boolean} [silentResume=false] - Whether to skip the welcome toast on automatic session resume.
 * @returns {Promise<void>}
 */
export async function enterGuestMode(silentResume = false) {
  const access = await verifyAccountAccess("guest@local.browser");
  state.access = access;
  state.storageMode = "local";
  state.gdrive = null;
  localStorage.setItem("tanuki_last_storage_mode", "local");
  localStorage.setItem("tanuki_last_email", access.email);

  const existing = await LocalBrowserStore.loadAll();
  const isGuestData = !existing.settings?.email || existing.settings.email === "guest@local.browser";

  const guestAppearance = resolveSettingsAppearance(isGuestData ? existing.settings || {} : {}, true);
  state.settings = {
    name: (isGuestData && existing.settings?.name) || "Guest Closet",
    email: "guest@local.browser",
    preferred_unit: (isGuestData && existing.settings?.preferred_unit) || "F",
    default_city: (isGuestData && existing.settings?.default_city) || "",
    gemini_api_key: (isGuestData && existing.settings?.gemini_api_key) || "",
    openai_api_key: (isGuestData && existing.settings?.openai_api_key) || "",
    claude_api_key: (isGuestData && existing.settings?.claude_api_key) || "",
    ai_provider: (isGuestData && existing.settings?.ai_provider) || "auto",
    image_provider: (isGuestData && existing.settings?.image_provider) || "auto",
    auto_studio_photos: isGuestData ? existing.settings?.auto_studio_photos !== false : true,
    scan_photo_mode:
      isGuestData && ["free-cutout", "ai-studio", "original"].includes(existing.settings?.scan_photo_mode)
        ? existing.settings.scan_photo_mode
        : "free-cutout",
    custom_subcategories: (isGuestData && existing.settings?.custom_subcategories) || {},
    theme: guestAppearance.mode,
    theme_mode: guestAppearance.mode,
    theme_palette: guestAppearance.palette,
    theme_light_palette: guestAppearance.lightPalette,
    theme_dark_palette: guestAppearance.darkPalette,
    theme_light_wells: guestAppearance.lightWells,
    font_size: (isGuestData && existing.settings?.font_size) || getLegacyPref(localStorage, "tanuki_font_size") || "md",
    compact_grid: isGuestData ? Boolean(existing.settings?.compact_grid) : false,
    default_view: (isGuestData && existing.settings?.default_view) || "wardrobe",
    explore_model_gender: (isGuestData && existing.settings?.explore_model_gender) || getLegacyPref(localStorage, "tanuki_explore_gender") || "female",
    explore_model_photo: (isGuestData && existing.settings?.explore_model_photo) || "",
    about_me: normalizeAboutMe(isGuestData ? existing.settings?.about_me : null),
    saved_trends: (isGuestData && Array.isArray(existing.settings?.saved_trends) && existing.settings.saved_trends) || [],
    weekly_trends: (isGuestData && existing.settings?.weekly_trends) || null,
    setup_completed: true,
  };
  state.wardrobe = isGuestData ? (existing.items || []).map(upgradeWardrobeItem) : [];
  state.outfits = isGuestData ? (existing.outfits || []) : [];
  state.calendarLogs = isGuestData && Array.isArray(existing.calendar_logs) ? existing.calendar_logs : [];

  if (state.wardrobe.length === 0) {
    await addStarterBundle();
  } else {
    await LocalBrowserStore.saveSettings(state.settings);
  }

  await enterApp();
  if (!silentResume) {
    toast("Guest Mode: Local browser storage only — sign in with Google for cloud storage.");
  }
}

/**
 * Authenticates via Google OAuth, connects the `Tanuki` Google Drive archive, loads data, and enters the app.
 * @param {string} clientId - Google OAuth 2.0 Web Client ID.
 * @returns {Promise<void>}
 */
export async function enterGoogleDriveStorage(clientId) {
  const cleanId = (clientId || "").trim();
  if (!cleanId) {
    throw new Error("Google Sign-In is not configured on this host yet. You can use Continue as Guest for local storage.");
  }
  localStorage.setItem("tanuki_google_client_id", cleanId);
  const drive = new GoogleDriveStore(cleanId);
  const profile = await drive.connect("consent");

  const access = await verifyAccountAccess(profile.email || "");
  if (!access.allowed) {
    drive.disconnect();
    removePrefWithLegacy(localStorage, "tanuki_last_storage_mode");
    removePrefWithLegacy(localStorage, "tanuki_last_email");
    showAuthScreen(profile.email || "", access.error);
    return;
  }

  state.access = access;
  localStorage.setItem("tanuki_last_email", access.email);

  const [driveLoaded, localLoaded] = await Promise.all([
    drive.loadAll(),
    LocalBrowserStore.loadAll().catch(() => ({ items: [], outfits: [], calendar_logs: [], settings: null })),
  ]);

  const hasDriveAccount = Boolean(
    driveLoaded.settings?.setup_completed || (driveLoaded.items && driveLoaded.items.length > 0)
  );
  const hasLocalAccount = Boolean(
    (localLoaded.settings?.email || "").toLowerCase() === access.email &&
      (localLoaded.settings?.setup_completed || (localLoaded.items && localLoaded.items.length > 0))
  );

  // Prefer Google Drive if existing Drive data is found; otherwise resume local if user chose local earlier
  if (hasDriveAccount) {
    state.storageMode = "gdrive";
    state.gdrive = drive;
    localStorage.setItem("tanuki_last_storage_mode", "gdrive");
    state.settings = migrateSettings(driveLoaded.settings, {
      name: profile.name || access.email.split("@")[0],
      email: access.email,
    });
    state.wardrobe = (driveLoaded.items || []).map(upgradeWardrobeItem);
    state.outfits = (driveLoaded.outfits || []).map(upgradeOutfit);
    state.calendarLogs = Array.isArray(driveLoaded.calendar_logs) ? driveLoaded.calendar_logs : [];
    const needsSchemaUpgrade =
      Number(driveLoaded.version || 1) < CURRENT_SCHEMA_VERSION ||
      Number(driveLoaded.settings?.schema_version || 1) < CURRENT_SCHEMA_VERSION;
    if (needsSchemaUpgrade) {
      await persistAll().catch(() => {});
    }
    await enterApp();
    toast(
      needsSchemaUpgrade
        ? `Signed in with Google Drive — updated cloud storage to v${CURRENT_SCHEMA_VERSION} (${state.wardrobe.length} items preserved).`
        : `Signed in with Google Drive (${access.email}).`
    );
    maybePromptDriveRename();
    return;
  }

  if (hasLocalAccount) {
    drive.disconnect();
    await enterLocalStorage(access.email);
    toast(`Signed in to Local Browser storage (${access.email}).`);
    return;
  }

  // New signed-in Gmail user -> open First-Time Setup where they choose Google Drive or Local Browser
  state.gdrive = drive;
  state.storageMode = "gdrive";
  state.settings = {
    name: profile.name || access.email.split("@")[0],
    email: access.email,
    preferred_unit: "F",
    default_city: "",
    gemini_api_key: "",
    openai_api_key: "",
    claude_api_key: "",
    ai_provider: "auto",
    image_provider: "auto",
    auto_studio_photos: true,
    custom_subcategories: {},
    ...readInitialAppearancePrefs(),
    font_size: getLegacyPref(localStorage, "tanuki_font_size") || "md",
    compact_grid: getLegacyPref(localStorage, "tanuki_compact_grid") === "true",
    default_view: "wardrobe",
    explore_model_gender: getLegacyPref(localStorage, "tanuki_explore_gender") || "female",
    about_me: { ...DEFAULT_ABOUT_ME },
    scan_photo_mode: "free-cutout",
    setup_completed: false,
  };
  state.wardrobe = [];
  state.outfits = [];
  state.calendarLogs = [];
  showSetupScreen(true);
}

/**
 * Transitions from onboarding screens into the main application shell and renders all primary views.
 * @returns {Promise<void>}
 */
export async function enterApp() {
  $("#blocked-screen").classList.add("hidden");
  $("#auth-screen").classList.add("hidden");
  $("#setup-screen").classList.add("hidden");
  $("#app-shell").classList.remove("hidden");
  await loadTrends();
  syncUserUI();
  refreshSubcatFilterDropdown();
  renderWardrobe();
  renderSavedOutfits();
  renderCalendarView();
  renderStats();
  switchView(state.settings.default_view || state.activeView || "wardrobe");
  loadUserQuota();
  if (isAdminOrDeveloper()) {
    loadAdminUsage();
  }
}

/**
 * Updates sidebar and settings storage badges, Drive folder indicators, and local/Drive action button states.
 * @returns {void}
 */
export function updateStorageIndicators() {
  const isDrive = state.storageMode === "gdrive";
  const isGuest = Boolean(state.access?.is_guest);
  const sidePill = $("#sidebar-storage-pill");
  const mobileBadge = $("#mobile-storage-badge");

  if (isDrive) {
    if (sidePill) {
      sidePill.textContent = "Google Drive · Cloud";
      sidePill.classList.remove("is-guest");
    }
    if (mobileBadge) mobileBadge.textContent = "Cloud";
  } else if (isGuest) {
    if (sidePill) {
      sidePill.textContent = "Guest · Local Only (No Cloud)";
      sidePill.classList.add("is-guest");
    }
    if (mobileBadge) mobileBadge.textContent = "Guest Local";
  } else {
    if (sidePill) {
      sidePill.textContent = "Local Browser · 0B on server";
      sidePill.classList.remove("is-guest");
    }
    if (mobileBadge) mobileBadge.textContent = "Local";
  }

  const labelEl = $("#wardrobe-storage-label");
  if (labelEl) {
    labelEl.textContent = isDrive
      ? `your Google Drive (${state.settings.email || "synced"})`
      : isGuest
      ? "this browser only (Guest — sign in for cloud storage)"
      : "this browser's IndexedDB";
  }

  $("#gdrive-upgrade-box")?.classList.toggle("hidden", isDrive || isGuest);
  $("#gdrive-connected-box")?.classList.toggle("hidden", !isDrive);
  const renameDriveBtn = $("#rename-gdrive-to-tanuki-btn");
  if (renameDriveBtn) {
    renameDriveBtn.classList.toggle("hidden", !(isDrive && state.gdrive?.hasLegacyNames));
  }
  updateStarterSeedButton();

  const drivePath =
    state.gdrive?.getStorageDisplayPath?.() || `${DRIVE_FOLDER_NAME}/${DRIVE_DATA_FILENAME}`;
  const syncedNote = state.gdrive?.lastSyncedAt
    ? ` Last synced: ${new Date(state.gdrive.lastSyncedAt).toLocaleTimeString()}.`
    : "";
  const detailBox = $("#storage-detail-box");
  if (detailBox) {
    detailBox.innerHTML = isDrive
      ? `<strong>Google Drive Sync Active</strong> (${esc(state.settings.email || state.settings.name)}). Your closet lives in <code>${esc(drivePath)}</code> on your Drive.${esc(syncedNote)} <strong>Zero photos or wardrobe data are stored on our website server.</strong>`
      : isGuest
      ? `<strong>⚠️ Guest Mode (Local Browser Only):</strong> Your ${state.wardrobe.length} pieces and ${state.outfits.length} saved looks are stored <strong>only in this browser</strong>. Clearing browser data or switching devices will lose access — click <strong>Switch Storage / Sign Out</strong> below to sign in with an allowlisted account for Google Drive cloud storage.`
      : `<strong>Local Browser Storage (IndexedDB) Active.</strong> All ${state.wardrobe.length} pieces and ${state.outfits.length} saved looks are stored only on this device. <strong>Zero photos or wardrobe data are stored on our website server.</strong>`;
  }
}

/**
 * Prompts users who have a legacy `Atelier` Google Drive folder to migrate/rename it to `Tanuki`.
 * @param {Object} [options={}] - Prompt options (`force` to bypass prior deferral).
 * @returns {void}
 */
export function maybePromptDriveRename({ force = false } = {}) {
  if (state.storageMode !== "gdrive" || !state.gdrive) {
    if (force) toast("Connect Google Drive first to rename your Drive folder.", true);
    return;
  }
  if (!state.gdrive.hasLegacyNames) {
    updateStorageIndicators();
    if (force) {
      toast(`Your Google Drive storage is already using ${DRIVE_FOLDER_NAME}/${DRIVE_DATA_FILENAME}.`);
    }
    return;
  }
  if (!force && localStorage.getItem(DRIVE_RENAME_DEFERRED_KEY) === "1") return;
  const currentEl = $("#drive-rename-current-path");
  const targetEl = $("#drive-rename-target-path");
  if (currentEl) currentEl.textContent = state.gdrive.getStorageDisplayPath();
  if (targetEl) targetEl.textContent = `${DRIVE_FOLDER_NAME}/${DRIVE_DATA_FILENAME}`;
  openModal("drive-rename-modal");
}

/**
 * Returns all currently loaded wardrobe items flagged as part of the starter bundle.
 * @returns {Object[]} Array of starter wardrobe item objects.
 */
export function getStarterWardrobeItems() {
  return (state.wardrobe || []).filter((item) => item?.ai_source === "starter-pack");
}

/**
 * Updates the Add/Remove Starter Wardrobe button label and styling based on whether starter pieces exist.
 * @returns {void}
 */
export function updateStarterSeedButton() {
  const btn = $("#account-seed-btn");
  if (!btn) return;
  const starterCount = getStarterWardrobeItems().length;
  if (starterCount > 0) {
    btn.textContent = `Remove Starter Pieces (${starterCount})`;
    btn.classList.remove("btn-secondary");
    btn.classList.add("btn-danger");
  } else {
    btn.textContent = "Load 13 Starter Pieces";
    btn.classList.remove("btn-danger");
    btn.classList.add("btn-secondary");
  }
}

/**
 * Fetches `/api/starter-wardrobe`, imports starter pieces into state and storage, and refreshes views.
 * @returns {Promise<number>} Number of starter items added.
 */
export async function addStarterBundle() {
  const bundle = await api("/api/starter-wardrobe");
  const now = new Date().toISOString();
  const newItems = (bundle.items || []).map((it) => upgradeWardrobeItem({ ...it, created_at: now, updated_at: now }, true));
  state.wardrobe = [...newItems, ...state.wardrobe];
  if (state.outfits.length === 0 && bundle.outfits?.length) {
    state.outfits = [...bundle.outfits];
  }
  await persistAll();
  renderWardrobe();
  renderSavedOutfits();
  renderStats();
  updateStorageIndicators();
  return newItems.length;
}

/**
 * Removes all starter-flagged pieces from wardrobe state and storage and refreshes views.
 * @returns {Promise<number>} Number of starter items removed.
 */
export async function removeStarterBundle() {
  const starterItems = getStarterWardrobeItems();
  if (starterItems.length === 0) return 0;
  const removedIds = new Set(starterItems.map((it) => it.id));
  state.wardrobe = state.wardrobe.filter((it) => !removedIds.has(it.id));
  state.outfits = (state.outfits || []).filter(
    (o) => !Array.isArray(o.item_ids) || o.item_ids.length === 0 || !o.item_ids.every((id) => removedIds.has(id))
  );
  await persistAll();
  renderWardrobe();
  renderSavedOutfits();
  renderStats();
  updateStorageIndicators();
  return starterItems.length;
}
