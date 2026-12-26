/* Tanuki — Photo upload staging, duplicate checks, batch AI/local scanning, and Scan Queue persistence. */

import { CURRENT_SCHEMA_VERSION } from "../storage.js";
import {
  CURRENT_METADATA_VERSION,
  MAX_UPLOAD_BATCH_SIZE,
  enforceUploadBatchCap,
  findPreScanExactDuplicate,
} from "../wardrobe_utils.js";
import {
  $,
  $$,
  esc,
  state,
  toast,
  uid,
} from "./state.js";
import {
  api,
  applyQuotaUpdate,
  getActiveImageProvider,
  getActiveTextProvider,
  getAiPayload,
  getScanPhotoMode,
  hasEffectiveImageAi,
  hasEffectiveTextAi,
  isGeminiAiActive,
  isUsingOwnerKeyForImage,
  isUsingOwnerKeyForText,
  loadUserQuota,
  renderQuotaMeters,
  requestStudioPhoto,
  syncStudioPhotoOptionUI,
} from "./api_and_quota.js";
import {
  categoryUsesFit,
  getAllSubcategoriesMap,
  getDefaultMaterial,
  getMaterialLabel,
  getSubcategoriesForCategory,
  normalizeItemColors,
  registerCustomSubcategory,
} from "./color_and_items.js";
import {
  buildCombinedPhotoQuality,
  findDuplicateMatch,
  formatPhotoQualityMeta,
  getImageFingerprint,
  isApparelCategory,
  photoQualityTierLabel,
  processImageFile,
  runFreeCutoutOnDataUrl,
  syncPhotoQualityFlags,
} from "./image_processing.js";
import { formatWeatherTagLabel } from "./item_modal.js";
import { renderStats } from "./stats_view.js";
import {
  createDriveProgressReporter,
  hideBlockingSaveOverlay,
  persistItem,
  persistItemsBatch,
  showBlockingSaveOverlay,
  updateBlockingSaveOverlay,
  updateStorageIndicators,
} from "./storage_sync.js";
import { renderWardrobe, switchView } from "./wardrobe_view.js";

/**
 * Returns the maximum number of wardrobe items allowed for the active account tier, or `null` if unlimited.
 * @returns {number|null} Maximum wardrobe item count, or `null` for unlimited accounts.
 */
export function getWardrobeItemLimit() {
  if (state.access?.is_developer || state.access?.role === "developer") return null;
  if (typeof state.access?.max_wardrobe_items === "number") return state.access.max_wardrobe_items;
  return state.access?.is_guest || state.access?.email === "guest@local.browser" ? 200 : 400;
}

/**
 * Re-evaluates duplicate matches for all staged upload photos against both the wardrobe and sibling staged items.
 * @returns {Promise<void>}
 */
export async function refreshStagedDuplicates() {
  const wardrobeEntries = [];
  for (const item of state.wardrobe) {
    if (!item) continue;
    const fp = item.image_data ? await getImageFingerprint(item.image_data) : null;
    wardrobeEntries.push({
      id: item.id,
      name: item.name,
      original_hash: item.original_hash || "",
      image_data: item.image_data || "",
      original_image_data: item.original_image_data || "",
      fingerprint: fp,
    });
  }
  const earlierStaged = [];
  for (const staged of state.stagedItems) {
    const cand = {
      originalHash: staged.front?.originalHash || "",
      dataUrl: staged.front?.dataUrl || "",
      fingerprint: staged.front?.fingerprint || null,
    };
    const match = findPreScanExactDuplicate(cand, wardrobeEntries, earlierStaged);
    staged.preScanDuplicate = match;
    if (!match) staged.duplicateKeepAnyway = false;
    earlierStaged.push({
      stagedId: staged.stagedId,
      filename: staged.front?.filename || "photo",
      originalHash: cand.originalHash,
      dataUrl: cand.dataUrl,
      fingerprint: cand.fingerprint,
    });
  }
}

/**
 * Processes newly dropped or selected garment photo files, enforces batch/closet caps, and adds them to `state.stagedItems`.
 * @param {FileList|File[]} fileList - Selected image files.
 * @param {Object} [opts={}] - Upload options (`replaceIndex`, etc.).
 * @returns {Promise<void>}
 */
export async function handleSelectedFiles(fileList, opts = {}) {
  const cap = enforceUploadBatchCap(fileList, state.stagedItems.length, {
    maxBatchSize: MAX_UPLOAD_BATCH_SIZE,
  });
  if (cap.accepted.length === 0) {
    if (cap.batchFull && cap.skippedForBatchCap > 0) {
      toast(
        `Batch limit reached (${MAX_UPLOAD_BATCH_SIZE}/${MAX_UPLOAD_BATCH_SIZE} staged). Scan or clear this batch before adding more photos.`,
        true
      );
    } else if (!opts.hadFolderDrop && cap.skippedNonImage > 0) {
      toast(
        `Only image files (JPG, PNG, WebP) can be staged — batch-select up to ${MAX_UPLOAD_BATCH_SIZE} photos.`,
        true
      );
    }
    return;
  }

  const limit = getWardrobeItemLimit();
  if (limit !== null) {
    const remaining = limit - (state.wardrobe.length + state.stagedItems.length);
    if (remaining <= 0) {
      toast(
        state.stagedItems.length > 0
          ? `Wardrobe limit reached (${state.wardrobe.length} saved + ${state.stagedItems.length} staged / ${limit} items). Scan, pair Front+Back, or delete existing pieces before adding more.`
          : `Wardrobe limit reached (${state.wardrobe.length}/${limit} items). Delete an existing piece before adding more.`,
        true
      );
      return;
    }
    if (cap.accepted.length > remaining) {
      toast(
        `You have ${remaining} slot${remaining === 1 ? "" : "s"} left under your ${limit}-item limit. Pair Front+Back photos or remove extras before scanning.`,
        true
      );
    }
  }

  let stagedAdded = 0;
  for (const file of cap.accepted) {
    try {
      const processed = await processImageFile(file);
      state.stagedItems.push({
        stagedId: uid(),
        front: processed,
        back: null,
        userCategory: "",
      });
      stagedAdded += 1;
    } catch (err) {
      toast(`Could not load ${file.name}: ${err.message}`, true);
    }
  }

  await refreshStagedDuplicates();
  renderStagedItems();
  if (!stagedAdded) return;
  const dupCount = state.stagedItems.filter((s) => s.preScanDuplicate && !s.duplicateKeepAnyway).length;
  $("#staged-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
  if (cap.skippedForBatchCap > 0) {
    toast(
      `Staged ${stagedAdded} ${stagedAdded === 1 ? "photo" : "photos"} (${MAX_UPLOAD_BATCH_SIZE}-photo batch limit reached). ${cap.skippedForBatchCap} extra photo${cap.skippedForBatchCap === 1 ? "" : "s"} skipped — add them in your next batch.`,
      true
    );
  } else if (dupCount > 0) {
    toast(
      `Staged ${stagedAdded} ${stagedAdded === 1 ? "photo" : "photos"} — ${dupCount} exact duplicate${dupCount === 1 ? "" : "s"} flagged before AI scanning.`,
      true
    );
  } else if (cap.skippedNonImage > 0 && !opts.hadFolderDrop) {
    toast(
      `Staged ${stagedAdded} ${stagedAdded === 1 ? "photo" : "photos"} (${cap.skippedNonImage} non-image skipped) — set types or pair Front + Back, then click Scan.`
    );
  } else {
    toast(
      `Staged ${stagedAdded} ${stagedAdded === 1 ? "photo" : "photos"} — set types or pair Front + Back, then click Scan.`
    );
  }
}

/**
 * Updates the "Pair as Front + Back" button label and enabled state based on selected staged photos.
 * @returns {void}
 */
export function updateStagedPairButton() {
  const btn = $("#pair-staged-btn");
  if (!btn) return;
  const selected = state.selectedStagedIds
    .map((id) => state.stagedItems.find((s) => s.stagedId === id))
    .filter(Boolean);
  const canPair =
    selected.length === 2 &&
    !selected[0].back &&
    !selected[1].back &&
    !["shoes", "accessories"].includes(selected[0].userCategory) &&
    !["shoes", "accessories"].includes(selected[1].userCategory);
  btn.disabled = !canPair;
}

/**
 * Renders the staged upload cards workspace with category pre-tags, duplicate warnings, and Front+Back pairing controls.
 * @returns {void}
 */
export function renderStagedItems() {
  const sec = $("#staged-section");
  const grid = $("#staged-grid");
  const countEl = $("#staged-count");
  const limitEl = $("#staged-limit");
  const noticeEl = $("#staged-batch-notice");
  const dropZone = $("#drop-zone");
  const pickBtn = $("#pick-photos-btn");
  const scanBtn = $("#start-staged-scan-btn");
  if (!sec || !grid) return;

  const hasGemini = isGeminiAiActive();
  const isBatchFull = state.stagedItems.length >= MAX_UPLOAD_BATCH_SIZE;
  if (countEl) countEl.textContent = state.stagedItems.length;
  if (limitEl) limitEl.textContent = String(MAX_UPLOAD_BATCH_SIZE);
  if (noticeEl) noticeEl.classList.toggle("hidden", !isBatchFull);
  if (dropZone) dropZone.classList.toggle("is-batch-full", isBatchFull);
  if (pickBtn) {
    pickBtn.textContent = isBatchFull
      ? `Batch Full (${MAX_UPLOAD_BATCH_SIZE} / ${MAX_UPLOAD_BATCH_SIZE})`
      : "Choose Photos / Camera";
  }
  const dupCount = state.stagedItems.filter((s) => s.preScanDuplicate && !s.duplicateKeepAnyway).length;
  const scanCount = state.stagedItems.length - dupCount;
  const dupBanner = $("#staged-dup-banner");
  const dupText = $("#staged-dup-text");
  if (dupBanner) dupBanner.classList.toggle("hidden", dupCount === 0);
  if (dupText && dupCount > 0) {
    dupText.textContent = `${dupCount} exact duplicate ${dupCount === 1 ? "photo already exists" : "photos already exist"} — will be skipped before AI scanning unless you check "Keep Anyway".`;
  }
  if (scanBtn) {
    const noun = scanCount === 1 ? "Piece" : "Pieces";
    scanBtn.textContent = hasGemini ? `Scan ${scanCount} ${noun} with AI` : `Scan ${scanCount} ${noun} (Basic Scan)`;
    scanBtn.disabled = Boolean(state.isScanningBatch) || scanCount === 0;
  }

  if (!state.stagedItems.length) {
    sec.classList.add("hidden");
    grid.innerHTML = "";
    state.selectedStagedIds = [];
    updateStagedPairButton();
    return;
  }

  sec.classList.remove("hidden");
  grid.innerHTML = state.stagedItems
    .map((item) => {
      const isSelected = state.selectedStagedIds.includes(item.stagedId);
      const canPair = !item.back && !["shoes", "accessories"].includes(item.userCategory);
      const q = item.front?.photoQuality;
      const qualityHtml =
        q && typeof q.score === "number"
          ? `<div class="photo-quality-row">
              <span class="photo-quality-pill is-${q.tier}">Front ${q.score}% · ${photoQualityTierLabel(q.tier)}</span>
              ${q.score >= 70 && q.score < 85 && q.tip ? `<span class="photo-quality-tip">${esc(q.tip)}</span>` : ""}
              ${
                q.score < 70
                  ? `<div class="photo-quality-alert">Low front photo clarity (${q.score}%). ${canPair ? "Retake a clearer shot or pair a Back Photo to improve matching." : "Consider retaking in brighter, even light."}${q.tip ? ` ${esc(q.tip)}` : ""}</div>`
                  : ""
              }
            </div>`
          : "";
      const isDup = Boolean(item.preScanDuplicate && !item.duplicateKeepAnyway);
      const dupHtml = item.preScanDuplicate
        ? `<div class="staged-dup-alert">
            <span>${esc(item.preScanDuplicate.reason)}</span>
            <label class="checkbox-row staged-dup-keep-row">
              <input type="checkbox" data-staged-dup-keep="${esc(item.stagedId)}" ${item.duplicateKeepAnyway ? "checked" : ""} />
              <span>Keep Anyway</span>
            </label>
          </div>`
        : "";
      return `
      <article class="staged-card ${isSelected ? "is-selected" : ""} ${isDup ? "is-duplicate" : ""}" data-staged-id="${esc(item.stagedId)}">
        <div class="staged-photos-row ${item.back ? "has-pair" : ""}">
          <div class="staged-photo-box">
            <img src="${esc(item.front.dataUrl)}" alt="Front photo" />
            <span class="staged-side-tag">Front</span>
          </div>
          ${
            item.back
              ? `
            <div class="staged-photo-box">
              <img src="${esc(item.back.dataUrl)}" alt="Back photo" />
              <span class="staged-side-tag">Back</span>
            </div>`
              : ""
          }
        </div>
        ${dupHtml}
        ${qualityHtml}
        <label class="field">
          <span>Type / Category (Optional)</span>
          <select data-staged-cat="${esc(item.stagedId)}">
            <option value="" ${!item.userCategory ? "selected" : ""}>${hasGemini ? "Auto (Let AI decide)" : "Auto (Basic Scan)"}</option>
            ${["tops", "bottoms", "outerwear", "dresses", "shoes", "accessories"]
              .map((c) => `<option value="${c}" ${item.userCategory === c ? "selected" : ""}>${c[0].toUpperCase() + c.slice(1)}</option>`)
              .join("")}
          </select>
        </label>
        <div class="staged-actions-row">
          ${
            item.back
              ? `
            <button type="button" class="btn btn-sm btn-secondary" data-staged-swap="${esc(item.stagedId)}" title="Swap Front and Back photos" aria-label="Swap Front and Back photos">⇄ Swap F/B</button>
            <button type="button" class="btn btn-sm btn-secondary" data-staged-unpair="${esc(item.stagedId)}">Unpair</button>
          `
              : `
            <label class="checkbox-row" style="font-size:0.8rem;" title="${canPair ? "Select 2 pieces to pair as Front + Back" : "Only available for clothing items"}">
              <input type="checkbox" data-staged-select="${esc(item.stagedId)}" aria-label="Select photo to pair as Front or Back" ${isSelected ? "checked" : ""} ${canPair ? "" : "disabled"} />
              <span>${canPair ? "Pair F/B" : "Single photo"}</span>
            </label>
          `
          }
          <button type="button" class="btn btn-sm btn-danger" data-staged-remove="${esc(item.stagedId)}">Remove</button>
        </div>
      </article>
    `;
    })
    .join("");
  updateStagedPairButton();
  syncStudioPhotoOptionUI();
}

/**
 * Scans all staged garment photos using AI or Local Smart Scan, optionally applying free cutout or studio photo generation.
 * @returns {Promise<void>}
 */
export async function runStagedBatchScan() {
  if (state.isScanningBatch || !state.stagedItems.length) return;
  const limit = getWardrobeItemLimit();
  if (limit !== null && state.wardrobe.length >= limit) {
    toast(`Wardrobe limit reached (${state.wardrobe.length}/${limit} items).`, true);
    return;
  }

  const hint = "";
  const progBanner = $("#batch-progress-banner");
  const progText = $("#batch-progress-text");
  const progPct = $("#batch-progress-pct");
  const progFill = $("#batch-progress-fill");
  const scanBtn = $("#start-staged-scan-btn");
  const pickBtn = $("#pick-photos-btn");
  const skippedDupCount = state.stagedItems.filter((s) => s.preScanDuplicate && !s.duplicateKeepAnyway).length;
  const itemsToScan = state.stagedItems.filter((s) => !s.preScanDuplicate || s.duplicateKeepAnyway);
  if (!itemsToScan.length) {
    progBanner.classList.add("hidden");
    toast("All staged photos are exact duplicates — remove them or check 'Keep Anyway' before scanning.", true);
    return;
  }
  if (skippedDupCount > 0) {
    toast(`Skipping ${skippedDupCount} exact duplicate ${skippedDupCount === 1 ? "photo" : "photos"} before AI scanning.`);
  }
  const total = itemsToScan.length;
  const activeTxt = getActiveTextProvider();
  const activeImg = getActiveImageProvider();
  const hadUserKey = hasEffectiveTextAi();
  const textScanLabel = activeTxt.key ? activeTxt.label : isUsingOwnerKeyForText() ? "Owner Free Vision ($0)" : "";
  const photoMode = getScanPhotoMode();
  const wantAiStudio = photoMode === "ai-studio" && hasEffectiveImageAi();
  const wantFreeCutout = photoMode === "free-cutout";
  let completed = 0;
  let cutoutStatusText = "";
  const buildStatusText = () => {
    const modeTag = wantAiStudio ? " + AI studio photos" : wantFreeCutout ? " + free cutouts" : "";
    const statusSuffix = cutoutStatusText ? ` (${cutoutStatusText})` : "";
    return `${hadUserKey ? `${textScanLabel} scanning` : "Local scanning"}${modeTag} ${completed} of ${total} ${total === 1 ? "piece" : "pieces"}...${statusSuffix}`;
  };
  const updateProgress = () => {
    const pct = Math.round((completed / total) * 100);
    const msg = buildStatusText();
    progText.textContent = msg;
    progPct.textContent = `${pct}%`;
    progFill.style.width = `${pct}%`;
    updateBlockingSaveOverlay({ status: msg, progress: pct });
  };

  state.isScanningBatch = true;
  if (scanBtn) scanBtn.disabled = true;
  if (pickBtn) pickBtn.disabled = true;
  progBanner.classList.remove("hidden");
  showBlockingSaveOverlay({
    title: hadUserKey ? "Running AI scan now…" : "Running Basic Scan now…",
    status: buildStatusText(),
    note: "Please wait — don't close this tab or click anything until scanning finishes.",
    progress: 0,
  });
  updateProgress();

  try {

  const results = new Array(total).fill(null);
  const subcatMap = getAllSubcategoriesMap();
  let cursor = 0;
  let batchAiWarning = null;
  let quotaHit = false;
  let ownerWeeklyQuotaHit = false;
  let ownerFreeTierHit = false;
  let byokQuotaHit = false;
  let studioImageBlocked = false;
  let studioWeeklyQuotaHit = false;
  let studioSpendCapHit = false;
  let studioWarning = null;
  let studioGeneratedCount = 0;
  let usedOwnerKeyForStudio = false;
  let cutoutWarning = null;
  let cutoutGeneratedCount = 0;
  const concurrency = Math.min(3, total);

  const worker = async () => {
    while (cursor < total) {
      const idx = cursor++;
      const staged = itemsToScan[idx];
      const usedKeyThisItem = hadUserKey && !quotaHit;
      const aiPayload = usedKeyThisItem ? getAiPayload() : {};
      try {
        const res = await api("/api/analyze", {
          method: "POST",
          body: JSON.stringify({
            image_data: staged.front.scanDataUrl || staged.front.dataUrl,
            back_image_data: staged.back?.scanDataUrl || staged.back?.dataUrl || "",
            user_category: staged.userCategory || "",
            image_stats: staged.front.stats || null,
            filename: staged.front.filename,
            hint,
            dominant_hex: staged.front.dominantHex,
            secondary_hex: staged.front.secondaryHex,
            extracted_hexes: staged.front.extractedHexes,
            existing_subcategories: subcatMap,
            ...aiPayload,
          }),
        });
        if (res.quota) {
          applyQuotaUpdate(res.quota);
        }
        const analysis = res.analysis || {};
        const frontPhotoQuality = buildCombinedPhotoQuality({
          localQuality: staged.front.photoQuality || null,
          aiScore: analysis.front_photo_quality_pct ?? res.front_photo_quality_pct ?? null,
          aiTip: analysis.photo_quality_tip ?? res.photo_quality_tip ?? "",
          aiRecommendBack: Boolean(analysis.recommend_back_photo ?? res.recommend_back_photo),
          category: analysis.category || staged.userCategory || "tops",
          hasBack: Boolean(staged.back?.dataUrl),
        });
        if (analysis.quota_exceeded) {
          ownerWeeklyQuotaHit = true;
          quotaHit = true;
          if (!batchAiWarning && analysis.ai_warning) batchAiWarning = analysis.ai_warning;
        } else if (analysis.free_tier_exhausted) {
          ownerFreeTierHit = true;
          quotaHit = true;
          if (!batchAiWarning && analysis.ai_warning) batchAiWarning = analysis.ai_warning;
        } else if (analysis.ai_warning) {
          if (!batchAiWarning) batchAiWarning = analysis.ai_warning;
          if (/quota|rate limit|429|resource_exhausted|insufficient/i.test(analysis.ai_warning)) {
            quotaHit = true;
            if (activeTxt.key) byokQuotaHit = true;
          }
        }
        const fellBackFromAi =
          hadUserKey &&
          !["gemini", "openai", "claude"].includes(analysis.ai_source) &&
          analysis.quality_ok !== false &&
          (quotaHit || Boolean(analysis.ai_warning));
        if (analysis.quality_ok === false) {
          results[idx] = {
            tempId: uid(),
            image_data: staged.front.dataUrl,
            back_image_data: staged.back?.dataUrl || "",
            original_image_data: staged.front.scanDataUrl || staged.front.dataUrl,
            original_back_image_data: staged.back ? (staged.back.scanDataUrl || staged.back.dataUrl) : "",
            studio_generated_front: false,
            studio_generated_back: false,
            photo_mode_front: "original",
            photo_mode_back: "original",
            front_photo_quality: frontPhotoQuality,
            original_hash: staged.front.originalHash || "",
            fingerprint: staged.front.fingerprint,
            qualityRejected: true,
            qualityReason:
              analysis.quality_reason ||
              (hadUserKey
                ? "Photo is not clear enough for AI scan. Enter details manually or discard."
                : "Photo is not clear enough for Local Smart Scan. Enter details manually or discard."),
            name: staged.front.filename.replace(/\.[^.]+$/, "") || "Custom Piece",
            category: staged.userCategory || "tops",
            subcategory: getSubcategoriesForCategory(staged.userCategory || "tops")[0],
            colors: [{ name: "Charcoal", hex: staged.front.dominantHex || "#3F3F46" }],
            pattern: "Solid",
            fabric: "Cotton",
            fit: "Regular",
            formality: 2,
            seasons: ["spring", "fall"],
            temp_min_f: 50,
            temp_max_f: 80,
            weather_tags: [],
            style_tags: [],
            ai_source: analysis.ai_source || "quality-check",
          };
        } else {
          let frontImgUrl = staged.front.dataUrl;
          let backImgUrl = staged.back?.dataUrl || "";
          let studioFrontDone = false;
          let studioBackDone = false;
          let photoModeFront = "original";
          let photoModeBack = "original";
          const origFront = staged.front.scanDataUrl || staged.front.dataUrl;
          const origBack = staged.back ? (staged.back.scanDataUrl || staged.back.dataUrl) : "";

          if (wantFreeCutout) {
            const onCutoutStatus = (msg) => {
              cutoutStatusText = String(msg || "").trim();
              updateProgress();
            };
            try {
              const frontCut = await runFreeCutoutOnDataUrl(origFront, onCutoutStatus);
              if (frontCut?.imageUrl && !frontCut.isEmpty) {
                frontImgUrl = frontCut.imageUrl;
                photoModeFront = "free-cutout";
                cutoutGeneratedCount += 1;
              } else if (frontCut?.isEmpty && !cutoutWarning) {
                cutoutWarning = "Detected an empty cutout — kept original photo.";
              }
              if (origBack) {
                const backCut = await runFreeCutoutOnDataUrl(origBack, onCutoutStatus);
                if (backCut?.imageUrl && !backCut.isEmpty) {
                  backImgUrl = backCut.imageUrl;
                  photoModeBack = "free-cutout";
                  cutoutGeneratedCount += 1;
                } else if (backCut?.isEmpty && !cutoutWarning) {
                  cutoutWarning = "Detected an empty back cutout — kept original photo.";
                }
              }
            } catch (cutErr) {
              if (!cutoutWarning) cutoutWarning = cutErr?.message || "On-device cutout failed.";
            } finally {
              cutoutStatusText = "";
            }
          } else if (wantAiStudio && !studioImageBlocked) {
            const normColors = normalizeItemColors(analysis);
            const commonMeta = {
              itemName: analysis.name || "",
              category: analysis.category || staged.userCategory || "",
              subcategory: analysis.subcategory || "",
              primaryColor: normColors[0]?.name || "",
            };
            try {
              const jobs = [
                requestStudioPhoto({ sourceDataUrl: origFront, side: "front", ...commonMeta }),
              ];
              if (origBack) {
                jobs.push(requestStudioPhoto({ sourceDataUrl: origBack, side: "back", ...commonMeta }));
              }
              const [frontStudio, backStudio] = await Promise.all(jobs);
              if (frontStudio?.quota) applyQuotaUpdate(frontStudio.quota);
              if (backStudio?.quota) applyQuotaUpdate(backStudio.quota);
              if (frontStudio?.spend_cap_exceeded || backStudio?.spend_cap_exceeded) {
                studioSpendCapHit = true;
                studioImageBlocked = true;
                loadUserQuota();
              }
              if (frontStudio?.quota_exceeded || backStudio?.quota_exceeded) {
                studioWeeklyQuotaHit = true;
                studioImageBlocked = true;
              }
              if (frontStudio?.imageUrl) {
                frontImgUrl = frontStudio.imageUrl;
                studioFrontDone = true;
                photoModeFront = "ai-studio";
                studioGeneratedCount += 1;
                if (frontStudio.used_owner_key || isUsingOwnerKeyForImage()) usedOwnerKeyForStudio = true;
              } else if (frontStudio?.warning) {
                if (!studioWarning) studioWarning = frontStudio.warning;
                if (frontStudio.spend_cap_exceeded || frontStudio.quota_exceeded || frontStudio.paid_tier_required || frontStudio.unsupported_by_provider || /quota|credit|billing|429|spend cap/i.test(frontStudio.warning)) {
                  studioImageBlocked = true;
                }
              }
              if (backStudio?.imageUrl) {
                backImgUrl = backStudio.imageUrl;
                studioBackDone = true;
                photoModeBack = "ai-studio";
                studioGeneratedCount += 1;
                if (backStudio.used_owner_key || isUsingOwnerKeyForImage()) usedOwnerKeyForStudio = true;
              } else if (backStudio?.warning && !studioWarning) {
                studioWarning = backStudio.warning;
              }
            } catch (studioErr) {
              if (!studioWarning) studioWarning = studioErr?.message || "Studio photo generation failed.";
            }
          }

          results[idx] = {
            tempId: uid(),
            image_data: frontImgUrl,
            back_image_data: backImgUrl,
            original_image_data: origFront,
            original_back_image_data: origBack,
            studio_generated_front: studioFrontDone,
            studio_generated_back: studioBackDone,
            photo_mode_front: photoModeFront,
            photo_mode_back: photoModeBack,
            front_photo_quality: frontPhotoQuality,
            original_hash: staged.front.originalHash || "",
            fingerprint: staged.front.fingerprint,
            ...analysis,
            layer_role: resolveCanonicalTopLayerRole(
              analysis.category || staged.userCategory || "tops",
              analysis.layer_role,
              analysis.is_base_layer
            ),
            usedQuotaFallback: fellBackFromAi,
            colors: normalizeItemColors(analysis),
            clarificationQuestion: analysis.clarification_question || "",
            clarificationField: analysis.clarification_field || "",
            clarificationOptions: Array.isArray(analysis.clarification_options) ? analysis.clarification_options : [],
            clarificationAnswered: false,
          };
        }
      } catch (err) {
        results[idx] = {
          tempId: uid(),
          image_data: staged.front.dataUrl,
          back_image_data: staged.back?.dataUrl || "",
          front_photo_quality: buildCombinedPhotoQuality({
            localQuality: staged.front.photoQuality || null,
            aiScore: null,
            aiTip: "",
            aiRecommendBack: false,
            category: staged.userCategory || "tops",
            hasBack: Boolean(staged.back?.dataUrl),
          }),
          fingerprint: staged.front.fingerprint,
          qualityRejected: true,
          qualityReason: `${hadUserKey ? "AI scan" : "Local scan"} failed (${err.message}). You can enter the item details manually below.`,
          name: staged.front.filename.replace(/\.[^.]+$/, "") || "Custom Piece",
          category: staged.userCategory || "tops",
          subcategory: getSubcategoriesForCategory(staged.userCategory || "tops")[0],
          colors: [{ name: "Charcoal", hex: staged.front.dominantHex || "#3F3F46" }],
          pattern: "Solid",
          fabric: "Cotton",
          fit: "Regular",
          formality: 2,
          seasons: ["spring", "fall"],
          temp_min_f: 50,
          temp_max_f: 80,
          weather_tags: [],
          style_tags: [],
          ai_source: "manual-backup",
        };
      } finally {
        completed += 1;
        updateProgress();
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  const quotaBanner = $("#scan-quota-banner");
  const validResults = results.filter(Boolean);
  const geminiScannedCount = validResults.filter((r) => ["gemini", "openai", "claude"].includes(r.ai_source)).length;
  const fallbackScannedCount = validResults.filter((r) => r.usedQuotaFallback).length;

  if (quotaBanner) {
    const notes = [];
    const keptPart = geminiScannedCount
      ? `${geminiScannedCount} ${geminiScannedCount === 1 ? "piece was" : "pieces were"} scanned by AI and kept.`
      : "";
    const scanCap = Number(state.quota?.scan_limit ?? state.serverConfig?.owner_weekly_scan_limit ?? 100);
    const imgCap = Number(state.quota?.image_limit ?? state.serverConfig?.owner_weekly_image_limit ?? 100);
    if (ownerWeeklyQuotaHit) {
      notes.push(`<strong>Weekly Paid Tier Limit Reached (${scanCap}/wk):</strong> ${keptPart} Remaining piece(s) fell back to <strong>Local Smart Scan</strong> — resets Mon 00:00 UTC. Add a personal BYOK API key for unthrottled scans.`);
    }
    if (ownerFreeTierHit) {
      notes.push(`<strong>Shared Free Tier Vision AI Exhausted ($0 paid credits spent):</strong> ${keptPart} Fell back to <strong>Local Smart Scan</strong> until Google Free Tier resets.`);
    }
    if (byokQuotaHit && fallbackScannedCount > 0 && !ownerWeeklyQuotaHit && !ownerFreeTierHit) {
      notes.push(`<strong>Personal AI Key Quota Reached Mid-Batch:</strong> ${keptPart} ${fallbackScannedCount} ${fallbackScannedCount === 1 ? "piece" : "pieces"} fell back to <strong>Local Smart Scan</strong> so nothing was lost.`);
    } else if (fallbackScannedCount > 0 && !ownerWeeklyQuotaHit && !ownerFreeTierHit && !byokQuotaHit) {
      notes.push(`<strong>AI Fallback Used Mid-Batch:</strong> ${keptPart} ${fallbackScannedCount} ${fallbackScannedCount === 1 ? "piece" : "pieces"} fell back to <strong>Local Smart Scan</strong> so nothing was lost.`);
    }
    if (cutoutWarning) {
      notes.push(`<strong>Free Cutout Notice:</strong> Kept original photo(s) — ${esc(cutoutWarning)}`);
    }
    if (cutoutGeneratedCount > 0) {
      notes.push(`<strong>✓ Created ${cutoutGeneratedCount} free blank-BG ${cutoutGeneratedCount === 1 ? "cutout" : "cutouts"} ($0 on-device)</strong>. Use <strong>Cutout</strong>, <strong>Rebuild</strong>, or <strong>Revert</strong> on any card to adjust.`);
    }
    if (studioSpendCapHit) {
      const capUsd = state.quota?.paid_spend_limit_usd || state.serverConfig?.owner_paid_spend_limit_usd || "10.00";
      notes.push(`<strong>Paid Studio Budget Cap Reached ($${esc(capUsd)}):</strong> Kept original photo(s) — <strong>$0 Free Blank-BG Cutout</strong> &amp; $0 Free Vision scans keep working after the cap.`);
    } else if (studioWeeklyQuotaHit) {
      notes.push(`<strong>Studio Photo Weekly Limit Reached (${imgCap}/wk):</strong> Kept original photo(s) — <strong>$0 Free Blank-BG Cutout</strong> is still available. Weekly cap resets Mon 00:00 UTC.`);
    } else if (studioWarning) {
      notes.push(`<strong>Studio Photo Notice:</strong> Kept original photo(s) — ${esc(studioWarning)}`);
    }
    if (studioGeneratedCount > 0) {
      notes.push(`<strong>✓ Generated ${studioGeneratedCount} clean studio ${studioGeneratedCount === 1 ? "photo" : "photos"}</strong>${usedOwnerKeyForStudio ? " (via Owner Paid Studio Image Key)" : ""} on a blank background. Use <strong>Rebuild</strong> on any card to adjust with extra context or revert.`);
    }
    if (notes.length) {
      quotaBanner.innerHTML = `<span>${notes.join("<br />")}</span>`;
      quotaBanner.classList.remove("hidden");
    } else {
      quotaBanner.classList.add("hidden");
      quotaBanner.innerHTML = "";
    }
  }
  renderQuotaMeters();
  if (ownerWeeklyQuotaHit) {
    toast("Weekly Paid Tier scan limit reached — fell back to Local Smart Scan (resets Mon 00:00 UTC).", true);
  } else if (ownerFreeTierHit) {
    toast("Shared Free Tier Vision AI exhausted ($0 spent) — fell back to Local Smart Scan.", true);
  } else if (batchAiWarning) {
    toast(`AI fallback: ${batchAiWarning} Used Local Smart Scan for remaining pieces.`, true);
  }
  if (validResults.length) {
    updateBlockingSaveOverlay({ status: "Checking for duplicates…", progress: 96 });
    let dupCount = 0;
    let rejectedCount = 0;
    const pool = [...state.wardrobe, ...state.scanQueue];
    for (const item of validResults) {
      if (item.qualityRejected) {
        rejectedCount += 1;
        continue;
      }
      const match = await findDuplicateMatch(item, pool);
      if (match) {
        item.duplicateMatch = match;
        item.duplicateConfirmed = false;
        dupCount += 1;
      }
      pool.push(item);
    }

    state.stagedItems = [];
    state.selectedStagedIds = [];
    renderStagedItems();
    state.scanQueue.push(...validResults);
    renderScanQueue();
    updateBlockingSaveOverlay({ status: "Scan complete!", progress: 100 });
    $("#scan-queue-section").scrollIntoView({ behavior: "smooth", block: "start" });

    if (rejectedCount > 0 || dupCount > 0) {
      toast(
        `Scanned ${validResults.length} piece(s) — ${rejectedCount} need manual entry/retake, ${dupCount} possible duplicate(s) flagged.`,
        true
      );
    } else {
      toast(`Scanned ${validResults.length} ${validResults.length === 1 ? "piece" : "pieces"} — review & confirm below to add to wardrobe.`);
    }
  }
  } finally {
    state.isScanningBatch = false;
    hideBlockingSaveOverlay();
    if (pickBtn) pickBtn.disabled = false;
    if (scanBtn) {
      const remDup = state.stagedItems.filter((s) => s.preScanDuplicate && !s.duplicateKeepAnyway).length;
      scanBtn.disabled = state.stagedItems.length - remDup <= 0;
    }
    setTimeout(() => progBanner.classList.add("hidden"), 800);
  }
}

/**
 * Synchronizes both top and bottom Scan Queue action bars ("Confirm & Add All" / "Discard All") and footer summary with queue state and saving status.
 * @returns {void}
 */
export function syncQueueHeaderButtons() {
  const saveAllBtns = [$("#save-all-queue-btn"), $("#save-all-queue-bottom-btn")].filter(Boolean);
  const clearBtns = [$("#clear-queue-btn"), $("#clear-queue-bottom-btn")].filter(Boolean);
  const footer = $("#scan-queue-footer");
  const footerSummary = $("#queue-footer-summary");
  const eligibleCount = state.scanQueue.filter((q) => !q?.qualityRejected).length;
  const saveLabel =
    eligibleCount > 0
      ? `Confirm & Add All (${eligibleCount})`
      : "Confirm & Add All to Wardrobe";
  const saveDisabled = Boolean(state.isSavingQueue) || eligibleCount === 0;
  const clearDisabled = Boolean(state.isSavingQueue) || state.scanQueue.length === 0;

  for (const btn of saveAllBtns) {
    btn.disabled = saveDisabled;
    btn.textContent = saveLabel;
  }
  for (const btn of clearBtns) {
    btn.disabled = clearDisabled;
  }
  if (footer) {
    footer.classList.toggle("hidden", state.scanQueue.length === 0);
  }
  if (footerSummary) {
    footerSummary.textContent =
      eligibleCount > 0
        ? `${eligibleCount} ${eligibleCount === 1 ? "piece" : "pieces"} ready to add to your wardrobe.`
        : "Resolve flagged items above before adding.";
  }
}

/**
 * Renders editable review cards for all scanned garments awaiting confirmation in `state.scanQueue`.
 * @returns {void}
 */
export function renderScanQueue() {
  const sec = $("#scan-queue-section");
  const container = $("#scan-queue");
  $("#queue-count").textContent = state.scanQueue.length;
  if (!state.scanQueue.length) {
    sec.classList.add("hidden");
    $("#scan-quota-banner")?.classList.add("hidden");
    container.innerHTML = "";
    syncQueueHeaderButtons();
    return;
  }
  sec.classList.remove("hidden");
  syncQueueHeaderButtons();

  const renderQueueCard = (q, idx) => {
    const colors = normalizeItemColors(q);
    const subcatOptions = getSubcategoriesForCategory(q.category || "tops");
    if (q.subcategory && !subcatOptions.some((s) => s.toLowerCase() === q.subcategory.toLowerCase())) {
      subcatOptions.push(q.subcategory);
    }
    const dup = q.duplicateMatch;
    const showDupWarning = dup && !q.duplicateConfirmed;
    const showQuestion = q.clarificationQuestion && !q.clarificationAnswered && !q.qualityRejected;
    const pq = q.front_photo_quality
      ? syncPhotoQualityFlags(q.front_photo_quality, {
          category: q.category,
          hasBack: Boolean(q.back_image_data),
        })
      : null;
    const pqCanSuggestBack = !q.back_image_data && isApparelCategory(q.category);
    const pqMeta = formatPhotoQualityMeta(pq);
    const pqHtml =
      pq && pq.score !== null
        ? `<div class="photo-quality-row">
            <span class="photo-quality-pill is-${pq.tier}">${pq.score}% · ${photoQualityTierLabel(pq.tier)}</span>
            ${pqMeta ? `<span class="photo-quality-meta">${esc(pqMeta)}</span>` : ""}
            ${pq.score >= 70 && pq.score < 85 && pq.tip && !(pq.recommend_back_photo && pqCanSuggestBack) ? `<span class="photo-quality-tip">${esc(pq.tip)}</span>` : ""}
            ${
              pq.score < 70
                ? `<div class="photo-quality-alert">Low front photo clarity (${pq.score}%). ${pqCanSuggestBack ? "Retake a clearer shot or add a Back Photo." : "Consider retaking in brighter, even light."}${pq.tip ? ` ${esc(pq.tip)}` : ""}</div>`
                : pq.recommend_back_photo && pqCanSuggestBack
                ? `<div class="photo-quality-alert is-suggest">Adding a Back Photo can help capture back details for outfit matching.${pq.tip ? ` ${esc(pq.tip)}` : ""}</div>`
                : ""
            }
          </div>`
        : "";
    return `
      <div class="queue-card ${showDupWarning ? "is-duplicate" : ""}" data-q-idx="${idx}">
        <div class="queue-media-col">
          <div class="queue-thumb">
            <div class="queue-thumb-stack">
              <img src="${esc(q.image_data)}" alt="${esc(q.name)} (Front)" />
              ${
                q.back_image_data
                  ? `<div class="queue-back-thumb"><img src="${esc(q.back_image_data)}" alt="${esc(q.name)} (Back)" /><span class="staged-side-tag">Back</span></div>`
                  : ""
              }
            </div>
          </div>
          ${
            q.studio_generated_front || q.studio_generated_back || q.photo_mode_front === "free-cutout" || q.photo_mode_back === "free-cutout"
              ? `<div class="queue-badges" style="margin-top:6px;display:flex;gap:4px;flex-wrap:wrap;">
                  ${q.photo_mode_front === "free-cutout" || q.photo_mode_back === "free-cutout" ? `<span class="cutout-badge">✂ Free Cutout ($0)</span>` : ""}
                  ${q.studio_generated_front || q.studio_generated_back ? `<span class="studio-badge">✓ Studio Clean</span>` : ""}
                </div>`
              : ""
          }
          ${pqHtml}
          <div class="queue-photo-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-q-cutout="${idx}:front" title="Create a $0 blank-background cutout in your browser">✂ Cutout Front</button>
            ${
              q.back_image_data
                ? `<button type="button" class="btn btn-secondary btn-sm" data-q-cutout="${idx}:back" title="Create a $0 blank-background cutout in your browser">✂ Cutout Back</button>`
                : ""
            }
            <button type="button" class="btn btn-secondary btn-sm" data-q-rebuild-toggle="${idx}:front" title="Regenerate front photo on a clean blank studio background">✨ Rebuild Front</button>
            ${
              q.back_image_data
                ? `<button type="button" class="btn btn-secondary btn-sm" data-q-rebuild-toggle="${idx}:back" title="Regenerate back photo on a clean blank studio background">✨ Rebuild Back</button>`
                : ""
            }
            ${
              q.original_image_data && q.image_data !== q.original_image_data
                ? `<button type="button" class="btn btn-secondary btn-sm" data-q-revert-photo="${idx}:front">Revert Front</button>`
                : ""
            }
            ${
              q.original_back_image_data && q.back_image_data && q.back_image_data !== q.original_back_image_data
                ? `<button type="button" class="btn btn-secondary btn-sm" data-q-revert-photo="${idx}:back">Revert Back</button>`
                : ""
            }
          </div>
          ${
            q.rebuildSide
              ? `<div class="queue-rebuild-panel">
                  <label class="field">
                    <span style="font-size:0.76rem;">Extra Context for ${q.rebuildSide === "back" ? "Back" : "Front"} (Optional)</span>
                    <input type="text" data-q-rebuild-input="${idx}:${q.rebuildSide}" placeholder="e.g. navy hoodie, keep logo..." />
                  </label>
                  <div class="rebuild-photo-actions">
                    <button type="button" class="btn btn-primary btn-sm" data-q-rebuild-run="${idx}:${q.rebuildSide}">Generate</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-q-rebuild-cancel="${idx}">Cancel</button>
                  </div>
                  <small class="rebuild-cost-note">Uses 1 image gen (~$0.034–$0.04 Paid Gemini · ~$0.01–$0.05 OpenAI).</small>
                </div>`
              : ""
          }
        </div>
        <div class="queue-fields">
          ${
            q.qualityRejected
              ? `
            <div class="queue-rejected-banner" role="alert">
              <strong>${q.ai_source === "gemini" || (isGeminiAiActive() && !q.usedQuotaFallback) ? "Photo Rejected by AI Scan" : "Photo Rejected by Local Scan"}</strong>
              <p style="margin:0;font-size:0.84rem;">${esc(q.qualityReason || "Photo is not clear enough to scan.")}</p>
              <div class="queue-rescan-row">
                <input type="text" class="queue-rescan-hint" data-q-rescan-hint="${idx}" value="${esc(q.rescanHint || "")}" placeholder="Optional context (e.g. white boxy tee, dark navy shirt, brand, fabric)..." aria-label="Additional context for AI rescan" />
                <button type="button" class="btn btn-sm btn-primary" data-q-rescan="${idx}">↻ Rescan</button>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn-sm btn-secondary" data-q-manual="${idx}">Enter Details Manually</button>
                <button type="button" class="btn btn-sm btn-danger" data-q-remove="${idx}">Discard Photo</button>
              </div>
            </div>
          `
              : `
          ${
            showQuestion
              ? `
            <div class="queue-question-banner">
              <strong>AI Quick Question</strong>
              <p style="margin:0;font-size:0.84rem;">${esc(q.clarificationQuestion)}</p>
              <div class="quick-pills">
                ${(q.clarificationOptions || [])
                  .map(
                    (opt) =>
                      `<button type="button" class="pill" data-q-answer="${idx}:${esc(opt)}">${esc(opt)}</button>`
                  )
                  .join("")}
              </div>
              <div class="queue-rescan-row">
                <input type="text" class="queue-rescan-hint" data-q-rescan-hint="${idx}" value="${esc(q.rescanHint || "")}" placeholder="Optional extra info for AI rescan (e.g. color, brand, cut)..." aria-label="Additional context for AI rescan" />
                <button type="button" class="btn btn-sm btn-primary" data-q-rescan="${idx}">↻ Rescan</button>
              </div>
            </div>
          `
              : ""
          }
          ${
            showDupWarning
              ? `
            <div class="queue-duplicate-banner" role="alert">
              <div class="queue-dup-content">
                ${
                  dup.item.image_data
                    ? `<img class="queue-dup-existing-thumb" src="${esc(dup.item.image_data)}" alt="${esc(dup.item.name)}" />`
                    : ""
                }
                <div class="queue-dup-text">
                  <strong>${dup.type === "metadata" ? "Possible Duplicate Item" : "Duplicate Photo Detected"}</strong>
                  <p>${esc(dup.reason)} Matches existing: <strong>${esc(dup.item.name)}</strong> (${esc(dup.item.category)} · ${esc(dup.item.primary_color || "Neutral")}).</p>
                </div>
              </div>
              <div class="queue-dup-actions">
                <button type="button" class="btn btn-sm btn-danger" data-q-remove="${idx}">Remove Duplicate</button>
                <button type="button" class="btn btn-sm btn-secondary" data-q-keep-dup="${idx}">Keep &amp; Add Anyway</button>
                ${
                  !dup.item.back_image_data && !["shoes", "accessories"].includes(dup.item.category)
                    ? `<button type="button" class="btn btn-sm btn-secondary" data-q-attach-back="${idx}">Attach as Back Photo</button>`
                    : ""
                }
              </div>
            </div>
          `
              : ""
          }
          <div class="queue-top-row">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="source-pill">${q.manualBackup ? "Manual Entry" : q.usedQuotaFallback ? "Basic Scan (Quota Reached)" : q.ai_source === "gemini" ? "Gemini Vision Scan" : q.ai_source === "openai" ? "OpenAI Vision Scan" : q.ai_source === "claude" ? "Claude Vision Scan" : "Color + Smart Scan"}</span>
              ${q.back_image_data ? `<span class="source-pill">Front + Back</span>` : ""}
              ${
                dup && q.duplicateConfirmed
                  ? `<span class="source-pill is-kept-dup">Confirmed Keep</span>`
                  : ""
              }
            </div>
            <button type="button" class="btn btn-sm btn-danger" data-q-remove="${idx}">Discard</button>
          </div>
          <div class="two-col">
            <label class="field">
              <span>Name</span>
              <input type="text" data-q-field="name" value="${esc(q.name)}" />
            </label>
            <label class="field">
              <span>Brand (Optional)</span>
              <input type="text" data-q-field="brand" value="${esc(q.brand || "")}" placeholder="e.g. Nike, Uniqlo" />
            </label>
          </div>
          <div class="two-col">
            <label class="field">
              <span>Category</span>
              <select data-q-field="category">
                ${["tops", "bottoms", "outerwear", "dresses", "shoes", "accessories"]
                  .map((c) => `<option value="${c}" ${q.category === c ? "selected" : ""}>${c[0].toUpperCase() + c.slice(1)}</option>`)
                  .join("")}
              </select>
            </label>
            <div class="field">
              <span>Subcategory</span>
              <select data-q-field="subcategory">
                ${subcatOptions
                  .map(
                    (sc) =>
                      `<option value="${esc(sc)}" ${
                        (q.subcategory || "").toLowerCase() === sc.toLowerCase() ? "selected" : ""
                      }>${esc(sc)}</option>`
                  )
                  .join("")}
                <option value="__new__">+ Create New Subcategory...</option>
              </select>
              <div class="inline-input-group hidden" data-q-new-subcat-wrap="${idx}">
                <input type="text" data-q-new-subcat-input="${idx}" placeholder="New subcategory..." />
                <button type="button" class="btn btn-secondary btn-sm" data-q-add-subcat="${idx}">Add</button>
              </div>
            </div>
          </div>

          <div class="field">
            <div class="field-label-row">
              <span>Colors (Main + Optional Extra)</span>
              <button type="button" class="btn btn-secondary btn-sm" data-q-add-color="${idx}">+ Add Color</button>
            </div>
            <div class="color-chips-editor">
              ${colors
                .map(
                  (c, cIdx) => `
                  <div class="color-picker-chip ${cIdx === 0 ? "is-main" : ""}" data-q-color-chip="${idx}:${cIdx}">
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" title="Click to change color">
                      <input type="color" data-q-color-picker="${idx}:${cIdx}" value="${esc(c.hex)}" aria-label="${cIdx === 0 ? "Main color picker" : `Additional color ${cIdx + 1} picker`}" />
                      ${cIdx === 0 ? `<span class="chip-role-tag">Main</span>` : ""}
                      <span class="chip-color-label">${esc(c.name)}</span>
                    </label>
                    ${
                      colors.length > 1
                        ? `<button type="button" class="chip-remove-btn" data-q-remove-color="${idx}:${cIdx}" title="Remove color" aria-label="Remove color">✕</button>`
                        : ""
                    }
                  </div>
                `
                )
                .join("")}
            </div>
          </div>

          <div class="${categoryUsesFit(q.category) ? "three-col" : "two-col"}">
            <label class="field">
              <span>${getMaterialLabel(q.category)}</span>
              <input type="text" data-q-field="fabric" value="${esc(q.fabric || getDefaultMaterial(q.category))}" />
            </label>
            ${
              categoryUsesFit(q.category)
                ? `<label class="field">
              <span>Fit / Cut</span>
              <select data-q-field="fit">
                ${["Slim", "Regular", "Relaxed", "Oversized", "Tailored", "Boxy", "Straight", "Wide"]
                  .map((f) => `<option value="${f}" ${(q.fit || "Regular") === f ? "selected" : ""}>${f}</option>`)
                  .join("")}
              </select>
            </label>`
                : ""
            }
            <label class="field">
              <span>Formality (1–5)</span>
              <select data-q-field="formality">
                ${[1, 2, 3, 4, 5]
                  .map((n) => `<option value="${n}" ${Number(q.formality) === n ? "selected" : ""}>${n}</option>`)
                  .join("")}
              </select>
            </label>
          </div>
          <div class="two-col">
            <div class="field">
              <span>Seasons</span>
              <div class="toggle-group" data-q-seasons="${idx}">
                ${["spring", "summer", "fall", "winter"]
                  .map(
                    (s) =>
                      `<label class="toggle-pill"><input type="checkbox" value="${s}" ${(q.seasons || []).includes(s) ? "checked" : ""} /><span>${s[0].toUpperCase() + s.slice(1)}</span></label>`
                  )
                  .join("")}
              </div>
            </div>
            <div class="field">
              <span>Weather Tags</span>
              <div class="toggle-group" data-q-weather="${idx}">
                ${["breathable", "waterproof", "water-resistant", "windproof", "insulated"]
                  .map(
                    (w) =>
                      `<label class="toggle-pill"><input type="checkbox" value="${w}" ${(q.weather_tags || []).includes(w) ? "checked" : ""} /><span>${formatWeatherTagLabel(w)}</span></label>`
                  )
                  .join("")}
              </div>
            </div>
          </div>
          <label class="field">
            <span>Style Tags</span>
            <input type="text" data-q-field="style_tags" value="${esc((q.style_tags || []).join(", "))}" />
          </label>
          <div style="display:flex;justify-content:flex-end;">
            <button type="button" class="btn btn-primary" data-q-save="${idx}">Save Piece to Closet</button>
          </div>
          `
          }
        </div>
      </div>
    `;
  };

  const indexed = state.scanQueue.map((q, idx) => ({ q, idx }));
  const needsAttention = indexed.filter(
    ({ q }) =>
      q.qualityRejected ||
      (q.clarificationQuestion && !q.clarificationAnswered) ||
      (q.duplicateMatch && !q.duplicateConfirmed)
  );
  const readyItems = indexed.filter((entry) => !needsAttention.includes(entry));

  const sectionsHtml = [];
  if (needsAttention.length) {
    const active = needsAttention[0];
    const stackClass =
      needsAttention.length >= 3
        ? " has-stack has-stack-2"
        : needsAttention.length === 2
        ? " has-stack"
        : "";
    sectionsHtml.push(`
      <div class="scan-group-section">
        <div class="scan-group-head">
          <h3>Needs Your Attention <span class="nav-badge">Card 1 of ${needsAttention.length}</span></h3>
          <span class="muted" style="font-size:0.82rem;">Answer or resolve this card to move it to Ready to Save and reveal the next one.</span>
        </div>
        <div class="scan-flashcard-deck${stackClass}">
          ${renderQueueCard(active.q, active.idx)}
        </div>
      </div>
    `);
  }
  if (readyItems.length) {
    const openAttr = needsAttention.length === 0 ? " open" : "";
    sectionsHtml.push(`
      <details class="scan-ready-group"${openAttr}>
        <summary class="scan-ready-summary">
          <span>Ready to Save <span class="nav-badge">${readyItems.length}</span></span>
          <small class="muted">Tap to collapse/expand</small>
        </summary>
        <div class="stack-form">
          ${readyItems.map(({ q, idx }) => renderQueueCard(q, idx)).join("")}
        </div>
      </details>
    `);
  }
  container.innerHTML = sectionsHtml.join("");
}

/**
 * Reads live DOM input values from a Scan Queue card back into `state.scanQueue[idx]`.
 * @param {number} idx - Zero-based index in `state.scanQueue`.
 * @returns {Object|null} Updated queue entry, or `null` if out of bounds.
 */
export function syncQueueDomFieldsToState(idx) {
  const card = document.querySelector(`.queue-card[data-q-idx="${idx}"]`);
  const item = state.scanQueue[idx];
  if (!card || !item) return item;
  card.querySelectorAll("[data-q-field]").forEach((el) => {
    const key = el.dataset.qField;
    if (key === "style_tags") {
      item[key] = el.value.split(",").map((s) => s.trim()).filter(Boolean);
    } else if (key === "formality") {
      item[key] = Number(el.value);
    } else if (key === "subcategory" && el.value === "__new__") {
      // Keep previous subcategory until custom one is submitted
    } else {
      item[key] = el.value;
    }
  });
  const seasonCbs = card.querySelectorAll(`[data-q-seasons="${idx}"] input:checked`);
  if (seasonCbs.length) {
    item.seasons = Array.from(seasonCbs).map((c) => c.value);
  }
  const wxCbs = card.querySelectorAll(`[data-q-weather="${idx}"] input`);
  if (wxCbs.length) {
    item.weather_tags = Array.from(wxCbs).filter((c) => c.checked).map((c) => c.value);
  }
  return item;
}

const CANONICAL_TOP_LAYER_ROLES = new Set(["base", "midlayer", "both", "solo"]);

/**
 * Resolves a canonical `layer_role` string for a top item (`"base"`, `"midlayer"`, `"both"`, `"solo"`, or `""`).
 * Derives from legacy boolean `is_base_layer` only when `layer_role` is missing or unrecognized.
 * @param {string} category - Garment category identifier.
 * @param {string|null|undefined} rawLayerRole - Explicit `layer_role` value from analysis or queue state.
 * @param {boolean|null|undefined} rawIsBaseLayer - Optional legacy `is_base_layer` flag.
 * @returns {string} Canonical `layer_role` for tops, or `""` for non-tops.
 */
function resolveCanonicalTopLayerRole(category, rawLayerRole, rawIsBaseLayer) {
  if (String(category || "").trim().toLowerCase() !== "tops") return "";
  const normalized = String(rawLayerRole || "").trim().toLowerCase();
  if (CANONICAL_TOP_LAYER_ROLES.has(normalized)) return normalized;
  if (typeof rawIsBaseLayer === "boolean") return rawIsBaseLayer ? "base" : "midlayer";
  return "";
}

/**
 * Builds a complete, schema-upgraded wardrobe item object from a Scan Queue entry and registers any custom subcategory.
 * @param {number} idx - Zero-based index in `state.scanQueue`.
 * @param {Object} [options={}] - Build options (`skipSubcatPersist`).
 * @returns {Promise<Object|null>} Ready-to-save wardrobe item, or `null` if invalid.
 */
export async function buildWardrobeItemFromQueueEntry(idx, { skipSubcatPersist = false } = {}) {
  const edited = syncQueueDomFieldsToState(idx);
  const newSubInput = document.querySelector(`[data-q-new-subcat-input="${idx}"]`);
  if (newSubInput && newSubInput.value.trim()) {
    const created = await registerCustomSubcategory(edited.category, newSubInput.value, {
      skipPersist: skipSubcatPersist,
    });
    if (created) edited.subcategory = created;
  }

  const colors = normalizeItemColors(edited);
  const now = new Date().toISOString();
  return {
    id: uid(),
    name: edited.name,
    brand: (edited.brand || "").trim(),
    category: edited.category,
    subcategory: edited.subcategory || getSubcategoriesForCategory(edited.category)[0],
    colors,
    primary_color: colors[0].name,
    primary_hex: colors[0].hex,
    pattern: edited.pattern || (colors.length > 1 ? "Multi-Tone" : "Solid"),
    fabric: edited.fabric || getDefaultMaterial(edited.category),
    fit: categoryUsesFit(edited.category) ? (edited.fit || "Regular") : "",
    layer_role: resolveCanonicalTopLayerRole(
      edited.category,
      edited.layer_role,
      edited.is_base_layer
    ),
    formality: Number(edited.formality) || 2,
    seasons: edited.seasons || ["spring", "fall"],
    temp_min_f: Number(edited.temp_min_f) || 50,
    temp_max_f: Number(edited.temp_max_f) || 80,
    weather_tags: edited.weather_tags || [],
    style_tags: edited.style_tags || [],
    notes: edited.notes || "",
    image_data: edited.image_data,
    back_image_data: edited.back_image_data || "",
    original_image_data: edited.original_image_data || "",
    original_back_image_data: edited.original_back_image_data || "",
    original_hash: edited.original_hash || "",
    studio_generated_front: Boolean(edited.studio_generated_front),
    studio_generated_back: Boolean(edited.studio_generated_back),
    photo_mode_front: edited.photo_mode_front || (edited.studio_generated_front ? "ai-studio" : "original"),
    photo_mode_back: edited.photo_mode_back || (edited.studio_generated_back ? "ai-studio" : "original"),
    front_photo_quality: edited.front_photo_quality
      ? syncPhotoQualityFlags(edited.front_photo_quality, {
          category: edited.category,
          hasBack: Boolean(edited.back_image_data),
        })
      : null,
    ai_source: edited.ai_source || "local-smart-scan",
    ai_confidence: edited.ai_confidence || 0.8,
    manually_edited: true,
    schema_version: CURRENT_SCHEMA_VERSION,
    metadata_version: CURRENT_METADATA_VERSION,
    wear_count: 0,
    created_at: now,
    updated_at: now,
  };
}

/**
 * Saves a single scanned garment from `state.scanQueue` into the wardrobe and persists it to storage.
 * @param {number} idx - Zero-based index in `state.scanQueue`.
 * @returns {Promise<boolean>} `true` if the item was saved successfully.
 */
export async function saveQueueItem(idx) {
  if (state.isSavingQueue) return false;
  const limit = getWardrobeItemLimit();
  if (limit !== null && state.wardrobe.length >= limit) {
    toast(
      `Wardrobe limit reached (${limit}/${limit} items). Delete an existing piece before adding more.`,
      true
    );
    return false;
  }
  const currentQ = state.scanQueue[idx];
  if (!currentQ) return false;
  if (currentQ.qualityRejected) {
    toast(`"${currentQ.name}" was rejected by AI. Click 'Enter Details Manually' to fill it in or Discard it.`, true);
    return false;
  }

  state.isSavingQueue = true;
  syncQueueHeaderButtons();
  $$("[data-q-save]").forEach((btn) => { btn.disabled = true; });
  showBlockingSaveOverlay({
    title: "Saving to your wardrobe now…",
    status: `Preparing "${currentQ.name || "piece"}"…`,
    note: state.storageMode === "gdrive"
      ? "Syncing to Google Drive — please don't click anything until saving finishes."
      : "Saving to browser storage — please wait.",
    progress: 10,
  });

  try {
    const newItem = await buildWardrobeItemFromQueueEntry(idx);
    updateBlockingSaveOverlay({
      status: state.storageMode === "gdrive"
        ? `Uploading "${newItem.name}" to Google Drive…`
        : `Saving "${newItem.name}" to browser storage…`,
      progress: 20,
    });
    await persistItem(newItem, {
      onUploadProgress: createDriveProgressReporter(20, 76, `Uploading "${newItem.name}"`),
    });
    state.scanQueue.splice(idx, 1);
    updateBlockingSaveOverlay({ status: `Saved "${newItem.name}"!`, progress: 100, confirming: false });
    renderScanQueue();
    renderWardrobe();
    renderStats();
    updateStorageIndicators();
    toast(`Saved "${newItem.name}".`);
    return true;
  } catch (err) {
    toast(err?.message || "Could not save piece to wardrobe.", true);
    return false;
  } finally {
    state.isSavingQueue = false;
    hideBlockingSaveOverlay();
    syncQueueHeaderButtons();
    $$("[data-q-save]").forEach((btn) => { btn.disabled = false; });
  }
}

/**
 * Batch-saves every garment currently in `state.scanQueue` with blocking progress feedback and refreshes views.
 * @returns {Promise<void>}
 */
export async function saveAllQueueItems() {
  if (state.isSavingQueue || !state.scanQueue.length) return;
  const unresolvedDups = state.scanQueue.filter((q) => q.duplicateMatch && !q.duplicateConfirmed);
  if (
    unresolvedDups.length > 0 &&
    !confirm(
      `${unresolvedDups.length} scanned photo(s) look like duplicates of existing wardrobe items. Keep and add them anyway? (Click Cancel to review or remove them first.)`
    )
  ) {
    return;
  }

  const allEligibleIndices = [];
  for (let i = 0; i < state.scanQueue.length; i += 1) {
    if (!state.scanQueue[i]?.qualityRejected) {
      allEligibleIndices.push(i);
    }
  }
  if (!allEligibleIndices.length) {
    toast("No ready pieces to add. Resolve or discard rejected items first.", true);
    return;
  }

  const limit = getWardrobeItemLimit();
  const remainingSlots = limit !== null ? Math.max(0, limit - state.wardrobe.length) : allEligibleIndices.length;
  if (remainingSlots <= 0) {
    toast(
      `Wardrobe limit reached (${limit}/${limit} items). Delete an existing piece before adding more.`,
      true
    );
    return;
  }
  const targetIndices = allEligibleIndices.slice(0, remainingSlots);
  const skippedForLimit = allEligibleIndices.length - targetIndices.length;
  const rejectedCount = state.scanQueue.length - allEligibleIndices.length;

  state.isSavingQueue = true;
  syncQueueHeaderButtons();
  $$("[data-q-save]").forEach((btn) => { btn.disabled = true; });
  const isDriveMode = state.storageMode === "gdrive" && Boolean(state.gdrive);
  const prepCapPct = isDriveMode ? 15 : 25;
  showBlockingSaveOverlay({
    title: "Saving to your wardrobe now…",
    status: `Preparing 1 of ${targetIndices.length}…`,
    note: isDriveMode
      ? "Uploading all pieces in one Google Drive sync — please don't close this tab or click anything."
      : "Saving all pieces to browser storage — please wait.",
    progress: 2,
  });

  try {
    const newItems = [];
    for (let k = 0; k < targetIndices.length; k += 1) {
      const qIdx = targetIndices[k];
      const previewName = state.scanQueue[qIdx]?.name || `piece ${k + 1}`;
      const prepPct = Math.round(((k + 1) / targetIndices.length) * prepCapPct);
      updateBlockingSaveOverlay({
        status: `Preparing ${k + 1} of ${targetIndices.length}: ${previewName}…`,
        progress: prepPct,
        confirming: false,
      });
      const built = await buildWardrobeItemFromQueueEntry(qIdx, { skipSubcatPersist: true });
      newItems.push(built);
      if ((k + 1) % 3 === 0 || k === targetIndices.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    const pieceWord = newItems.length === 1 ? "piece" : "pieces";
    updateBlockingSaveOverlay({
      status: isDriveMode
        ? `Uploading ${newItems.length} ${pieceWord} to Google Drive…`
        : `Saving 1 of ${newItems.length} ${pieceWord}…`,
      progress: prepCapPct,
      confirming: false,
    });

    await persistItemsBatch(newItems, {
      onUploadProgress: createDriveProgressReporter(
        prepCapPct,
        81,
        `Uploading ${newItems.length} ${pieceWord} to Google Drive`
      ),
      onLocalProgress: (done, total, savedItem) => {
        const localPct = Math.round(prepCapPct + (done / total) * (98 - prepCapPct));
        updateBlockingSaveOverlay({
          status: `Saving ${done} of ${total}: ${savedItem?.name || "piece"}…`,
          progress: localPct,
          confirming: false,
        });
      },
    });

    updateBlockingSaveOverlay({
      status: `Saved ${newItems.length} ${pieceWord}!`,
      progress: 100,
      confirming: false,
    });

    const savedSet = new Set(targetIndices);
    state.scanQueue = state.scanQueue.filter((_, idx) => !savedSet.has(idx));
    renderScanQueue();
    renderWardrobe();
    renderStats();
    updateStorageIndicators();

    const extras = [];
    if (rejectedCount > 0) extras.push(`${rejectedCount} rejected left in queue`);
    if (skippedForLimit > 0) extras.push(`${skippedForLimit} skipped due to wardrobe limit (${limit})`);
    toast(
      extras.length
        ? `Added ${newItems.length} ${pieceWord} (${extras.join(", ")}).`
        : `Added ${newItems.length} ${pieceWord} to your wardrobe.`
    );
    if (state.scanQueue.length === 0) {
      switchView("wardrobe");
    }
  } catch (err) {
    toast(err?.message || "Could not save items to wardrobe. Please try again.", true);
  } finally {
    state.isSavingQueue = false;
    hideBlockingSaveOverlay();
    syncQueueHeaderButtons();
    $$("[data-q-save]").forEach((btn) => { btn.disabled = false; });
  }
}
