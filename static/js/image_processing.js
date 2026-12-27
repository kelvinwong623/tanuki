/* Tanuki — Image decoding/compression, free cutout loader, photo quality scoring, perceptual hashing, and theme/model photo helpers. */

import { PALETTE_CATALOG, VALID_PALETTES, applyAppearance } from "../theme_system.js";
import { isExactFingerprintMatch, scorePhotoQualityMetrics } from "../wardrobe_utils.js";
import {
  $,
  $$,
  FONT_SIZE_MAP,
  esc,
  normalizeModePref,
  resolveSettingsAppearance,
  state,
} from "./state.js";
import { hexToRgb, renderStylistAboutMeBar } from "./color_and_items.js";

/**
 * Converts numeric RGB channel values (0–255) into an uppercase `#RRGGBB` hex color string.
 * @param {number} r - Red channel (0–255).
 * @param {number} g - Green channel (0–255).
 * @param {number} b - Blue channel (0–255).
 * @returns {string} Uppercase 7-character hex color string.
 */
export function rgbToHex(r, g, b) {
  const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

/**
 * Computes the Euclidean RGB color distance between two hex color strings.
 * @param {string} hexA - First hex color string.
 * @param {string} hexB - Second hex color string.
 * @returns {number} Euclidean distance in RGB space.
 */
export function rgbDist(hexA, hexB) {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

/**
 * Computes a lowercase hexadecimal SHA-256 digest for a `File` or `Blob` using Web Crypto.
 * @param {File|Blob} file - Input file or blob to hash.
 * @returns {Promise<string>} Hex-encoded SHA-256 digest, or empty string if unavailable.
 */
export async function computeFileSha256(file) {
  try {
    if (!file || typeof file.arrayBuffer !== "function" || !crypto?.subtle) return "";
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return "";
  }
}

/**
 * Decodes, resizes, compresses, analyzes colors/quality, and fingerprints an uploaded garment image file.
 * @param {File} file - Image file selected by the user.
 * @returns {Promise<Object>} Processed image payload (`dataUrl`, `filename`, `colors`, `fingerprint`, `fileHash`, `photoQuality`, etc.).
 */
export function processImageFile(file) {
  return new Promise((resolve, reject) => {
    const hashPromise = computeFileSha256(file);
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Unsupported image format."));
      img.onload = async () => {
        const maxDim = 720;
        let w = img.naturalWidth || 600;
        let h = img.naturalHeight || 600;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);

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
        let lumSum = 0;

        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const idx = (y * sampleW + x) * 4;
            if (pixels[idx + 3] < 120) continue;
            totalSampled += 1;
            const r = pixels[idx];
            const g = pixels[idx + 1];
            const b = pixels[idx + 2];
            lumSum += 0.299 * r + 0.587 * g + 0.114 * b;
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

        const dataUrl = canvas.toDataURL("image/jpeg", 0.80);
        const scanMaxDim = 384;
        let sw = w;
        let sh = h;
        if (sw > scanMaxDim || sh > scanMaxDim) {
          const scanScale = scanMaxDim / Math.max(sw, sh);
          sw = Math.max(1, Math.round(sw * scanScale));
          sh = Math.max(1, Math.round(sh * scanScale));
        }
        let scanDataUrl;
        if (sw === w && sh === h) {
          scanDataUrl = canvas.toDataURL("image/jpeg", 0.78);
        } else {
          const scanCanvas = document.createElement("canvas");
          scanCanvas.width = sw;
          scanCanvas.height = sh;
          const sctx = scanCanvas.getContext("2d");
          sctx.drawImage(canvas, 0, 0, sw, sh);
          scanDataUrl = scanCanvas.toDataURL("image/jpeg", 0.78);
        }
        const fingerprint = computeCanvasFingerprint(canvas);
        imageFingerprintCache.set(dataUrl, fingerprint);
        const photoQuality = evaluateCanvasPhotoQuality(
          canvas,
          img.naturalWidth || w,
          img.naturalHeight || h
        );
        const originalHash = await hashPromise;
        resolve({
          dataUrl,
          scanDataUrl,
          originalHash,
          fingerprint,
          photoQuality,
          dominantHex: extractedHexes[0],
          secondaryHex: extractedHexes[1] || "",
          extractedHexes,
          filename: file.name,
          stats: {
            width: img.naturalWidth || w,
            height: img.naturalHeight || h,
            uniqueBuckets: buckets.size,
            meanBrightness: totalSampled ? Math.round(lumSum / totalSampled) : 128,
          },
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Resizes and JPEG-compresses a data URL image down to a target maximum dimension for lightweight AI scanning.
 * @param {string} dataUrl - Source image data URL.
 * @param {number} [maxDim=384] - Maximum width or height in pixels.
 * @param {number} [quality=0.78] - JPEG compression quality (0–1).
 * @returns {Promise<string>} Compact JPEG data URL.
 */
export function shrinkDataUrlForScan(dataUrl, maxDim = 384, quality = 0.78) {
  if (
    !dataUrl ||
    typeof dataUrl !== "string" ||
    !dataUrl.startsWith("data:image/") ||
    dataUrl.startsWith("data:image/svg")
  ) {
    return Promise.resolve(dataUrl || "");
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(dataUrl);
    img.onload = () => {
      try {
        const origW = img.naturalWidth || 0;
        const origH = img.naturalHeight || 0;
        if (!origW || !origH || (origW <= maxDim && origH <= maxDim)) {
          resolve(dataUrl);
          return;
        }
        const scale = maxDim / Math.max(origW, origH);
        const w = Math.max(1, Math.round(origW * scale));
        const h = Math.max(1, Math.round(origH * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      } catch {
        resolve(dataUrl);
      }
    };
    img.src = dataUrl;
  });
}

let bgRemovalModPromise = null;

/**
 * Lazily loads `bg_removal.js` and runs free on-device background removal on a garment image data URL.
 * @param {string} sourceDataUrl - Source garment image data URL.
 * @param {function(string): void} [onStatus] - Optional progress status callback.
 * @returns {Promise<Object>} Cutout result object containing the processed data URL and diagnostics.
 */
export async function runFreeCutoutOnDataUrl(sourceDataUrl, onStatus) {
  if (!bgRemovalModPromise) {
    bgRemovalModPromise = import("../bg_removal.js").catch((err) => {
      bgRemovalModPromise = null;
      throw err;
    });
  }
  const mod = await bgRemovalModPromise;
  return mod.createFreeStudioCutout(sourceDataUrl, { onStatus });
}

export const imageFingerprintCache = new Map();

export const photoQualityCache = new Map();

export const PHOTO_QUALITY_TIPS = {
  sharpness: "Tip: hold steady or tap to focus for a sharper shot.",
  lighting: "Tip: brighter, even daylight improves color and detail accuracy.",
  contrast: "Tip: shoot against a plain wall or floor that contrasts with the piece.",
  framing: "Tip: step back slightly so the whole item fits with margin.",
};

/**
 * Maps an internal photo quality tier code (`great`, `good`, `fair`, `poor`) to a display label.
 * @param {string} tier - Photo quality tier identifier.
 * @returns {string} Human-readable tier label.
 */
export function photoQualityTierLabel(tier) {
  if (tier === "great") return "Great";
  if (tier === "good") return "Good";
  return "Low";
}

/**
 * Formats a photo quality summary object into a compact metadata string (e.g., `"Great · 92/100"`).
 * @param {Object|null} q - Photo quality object containing `score` and `tier`.
 * @returns {string} Formatted summary string, or empty string if missing.
 */
export function formatPhotoQualityMeta(q) {
  if (!q) return "";
  const hasLocal = typeof q.local_score === "number" && Number.isFinite(q.local_score);
  const hasAi = typeof q.ai_score === "number" && Number.isFinite(q.ai_score);
  if (hasLocal && hasAi) return `Local ${q.local_score}% · AI ${q.ai_score}%`;
  if (hasLocal) return `Local ${q.local_score}%`;
  if (hasAi) return `AI ${q.ai_score}%`;
  return "";
}

/**
 * Checks whether a category represents worn apparel that benefits from front+back photography.
 * @param {string} category - Garment category identifier.
 * @returns {boolean} `true` for tops, bottoms, and outerwear.
 */
export function isApparelCategory(category) {
  return !["shoes", "accessories"].includes(String(category || "").toLowerCase());
}

/**
 * Recomputes category- and back-photo-dependent advisory flags on a photo quality object.
 * @param {Object|null} quality - Photo quality object to normalize.
 * @param {Object} [options={}] - Item context (`category`, `hasBack`).
 * @returns {Object|null} Updated photo quality object, or `null` if input was empty.
 */
export function syncPhotoQualityFlags(quality, { category, hasBack } = {}) {
  if (!quality || typeof quality !== "object") return null;
  const score =
    typeof quality.score === "number" && Number.isFinite(quality.score)
      ? Math.max(0, Math.min(100, Math.round(quality.score)))
      : null;
  const recommendRetake = score !== null && score < 70;
  const isApparel = isApparelCategory(category);
  const recommendBack =
    !hasBack && isApparel && (recommendRetake || Boolean(quality.recommend_back_photo));
  return {
    ...quality,
    score,
    tier: score === null ? null : score >= 85 ? "great" : score >= 70 ? "good" : "low",
    recommend_retake: recommendRetake,
    recommend_back_photo: recommendBack,
  };
}

/**
 * Evaluates sharpness, lighting, contrast, resolution, and framing metrics on a rendered garment canvas.
 * @param {HTMLCanvasElement} canvas - Canvas containing the resized garment photo.
 * @param {number} naturalW - Original image width in pixels.
 * @param {number} naturalH - Original image height in pixels.
 * @returns {Object} Scored photo quality breakdown (`score`, `tier`, `issues`, `tips`, `metrics`).
 */
export function evaluateCanvasPhotoQuality(canvas, naturalW, naturalH) {
  const S = 128;
  const off = document.createElement("canvas");
  off.width = S;
  off.height = S;
  const ctx = off.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#f4f4f4";
  ctx.fillRect(0, 0, S, S);
  ctx.drawImage(canvas, 0, 0, S, S);
  const data = ctx.getImageData(0, 0, S, S).data;

  const total = S * S;
  const lum = new Float32Array(total);
  const hist = new Uint32Array(256);
  let lumSum = 0;

  const cx0 = Math.floor(S * 0.2);
  const cx1 = Math.floor(S * 0.8);
  const cy0 = Math.floor(S * 0.2);
  const cy1 = Math.floor(S * 0.8);
  let centerClipCount = 0;
  let centerDarkCount = 0;
  let centerBrightCount = 0;
  let centerBlownCount = 0;

  const f0 = Math.floor(S * 0.25);
  const f1 = Math.floor(S * 0.75);
  let fR = 0;
  let fG = 0;
  let fB = 0;
  let fL = 0;
  let fCount = 0;

  const ringMargin = Math.floor(S * 0.1);
  let bR = 0;
  let bG = 0;
  let bB = 0;
  let bL = 0;
  let bL2 = 0;
  let bCount = 0;

  const rimR = [];
  const rimG = [];
  const rimB = [];

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const p = i * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      lum[i] = l;
      lumSum += l;
      hist[Math.min(255, Math.max(0, Math.round(l)))] += 1;

      if (x >= cx0 && x < cx1 && y >= cy0 && y < cy1) {
        centerClipCount += 1;
        if (l < 18) centerDarkCount += 1;
        else if (l > 244) centerBrightCount += 1;
        if (l >= 253) centerBlownCount += 1;
      }

      if (x >= f0 && x < f1 && y >= f0 && y < f1) {
        fR += r;
        fG += g;
        fB += b;
        fL += l;
        fCount += 1;
      }

      if (x < ringMargin || x >= S - ringMargin || y < ringMargin || y >= S - ringMargin) {
        bR += r;
        bG += g;
        bB += b;
        bL += l;
        bL2 += l * l;
        bCount += 1;
      }

      if (x < 2 || x >= S - 2 || y < 2 || y >= S - 2) {
        rimR.push(r);
        rimG.push(g);
        rimB.push(b);
      }
    }
  }

  // 1. Sharpness metrics (mean center edge + 95th-percentile silhouette/seam edge)
  const ex0 = Math.floor(S * 0.15);
  const ex1 = Math.floor(S * 0.85);
  const ey0 = Math.floor(S * 0.15);
  const ey1 = Math.floor(S * 0.85);
  let edgeSum = 0;
  let sharpCount = 0;
  const edgeSamples = [];
  for (let y = ey0; y < ey1; y++) {
    for (let x = ex0; x < ex1; x++) {
      const i = y * S + x;
      const c = lum[i];
      const left = lum[i - 1];
      const right = lum[i + 1];
      const up = lum[i - S];
      const down = lum[i + S];
      const lap = Math.abs(4 * c - left - right - up - down);
      const grad = Math.abs(right - left) + Math.abs(down - up);
      const e = lap * 0.6 + grad * 0.4;
      edgeSamples.push(e);
      if (x >= cx0 && x < cx1 && y >= cy0 && y < cy1) {
        edgeSum += e;
        sharpCount += 1;
      }
    }
  }
  edgeSamples.sort((a, b) => a - b);
  const edgeP95 = edgeSamples.length ? edgeSamples[Math.floor(edgeSamples.length * 0.95)] : 0;
  const meanEdge = sharpCount ? edgeSum / sharpCount : 0;

  // 2. Lighting metrics
  const meanLum = lumSum / total;
  const p05Target = total * 0.05;
  const p95Target = total * 0.95;
  let cum = 0;
  let p05 = 0;
  let p95 = 255;
  let gotP05 = false;
  for (let v = 0; v < 256; v++) {
    cum += hist[v];
    if (!gotP05 && cum >= p05Target) {
      p05 = v;
      gotP05 = true;
    }
    if (cum >= p95Target) {
      p95 = v;
      break;
    }
  }
  const dynRange = Math.max(0, p95 - p05);
  const darkRatio = centerClipCount ? centerDarkCount / centerClipCount : 0;
  const brightRatio = centerClipCount ? centerBrightCount / centerClipCount : 0;
  const blownRatio = centerClipCount ? centerBlownCount / centerClipCount : 0;

  // 3. Contrast & studio-background uniformity metrics
  const meanBR = bCount ? bR / bCount : 0;
  const meanBG = bCount ? bG / bCount : 0;
  const meanBB = bCount ? bB / bCount : 0;
  const meanBL = bCount ? bL / bCount : 0;
  const borderLumStd = bCount ? Math.sqrt(Math.max(0, bL2 / bCount - meanBL * meanBL)) : 0;
  const meanFR = fCount ? fR / fCount : 0;
  const meanFG = fCount ? fG / fCount : 0;
  const meanFB = fCount ? fB / fCount : 0;
  const meanFL = fCount ? fL / fCount : 0;

  // 4. Framing metrics
  const maxDim = Math.max(Number(naturalW) || 0, Number(naturalH) || 0);
  const sortNum = (a, b) => a - b;
  rimR.sort(sortNum);
  rimG.sort(sortNum);
  rimB.sort(sortNum);
  const midIdx = Math.floor(rimR.length / 2);
  const medR = rimR[midIdx] ?? 128;
  const medG = rimG[midIdx] ?? 128;
  const medB = rimB[midIdx] ?? 128;
  let perimCount = 0;
  let busyCount = 0;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      if (x !== 0 && x !== S - 1 && y !== 0 && y !== S - 1) continue;
      const p = (y * S + x) * 4;
      perimCount += 1;
      if (Math.hypot(data[p] - medR, data[p + 1] - medG, data[p + 2] - medB) > 42) {
        busyCount += 1;
      }
    }
  }
  const edgeBusyRatio = perimCount ? busyCount / perimCount : 0;
  const scored = scorePhotoQualityMetrics({
    meanEdge,
    edgeP95,
    meanLum,
    dynRange,
    darkRatio,
    brightRatio,
    blownRatio,
    meanBR,
    meanBG,
    meanBB,
    meanBL,
    borderLumStd,
    meanFR,
    meanFG,
    meanFB,
    meanFL,
    maxDim,
    edgeBusyRatio,
  });
  const tip = scored.tier === "great" ? "" : PHOTO_QUALITY_TIPS[scored.weakestFactor] || "";
  return { ...scored, tip };
}

/**
 * Loads an image data URL into an offscreen canvas and evaluates its photo quality (with caching).
 * @param {string} dataUrl - Image data URL to evaluate.
 * @returns {Promise<Object|null>} Photo quality report, or `null` on decode failure.
 */
export function evaluateDataUrlPhotoQuality(dataUrl) {
  if (
    !dataUrl ||
    typeof dataUrl !== "string" ||
    !dataUrl.startsWith("data:image/") ||
    dataUrl.startsWith("data:image/svg")
  ) {
    return Promise.resolve(null);
  }
  const cacheKey = `${dataUrl.length}:${dataUrl.slice(0, 64)}:${dataUrl.slice(-32)}`;
  if (photoQualityCache.has(cacheKey)) {
    return Promise.resolve(photoQualityCache.get(cacheKey));
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const result = evaluateCanvasPhotoQuality(
          img,
          img.naturalWidth || img.width || 0,
          img.naturalHeight || img.height || 0
        );
        if (result) photoQualityCache.set(cacheKey, result);
        resolve(result);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/**
 * Blends local canvas photo quality metrics with optional AI vision score and tip feedback.
 * @param {Object} [options={}] - Inputs (`localQuality`, `aiScore`, `aiTip`, `aiRecommendBack`, `category`, `hasBack`).
 * @returns {Object|null} Combined photo quality object, or `null` if no quality signals exist.
 */
export function buildCombinedPhotoQuality({
  localQuality,
  aiScore,
  aiTip,
  aiRecommendBack,
  category,
  hasBack,
} = {}) {
  const localRaw = localQuality?.score;
  const localScore =
    typeof localRaw === "number" && Number.isFinite(localRaw)
      ? Math.max(0, Math.min(100, Math.round(localRaw)))
      : null;
  const aiNorm =
    typeof aiScore === "number" && Number.isFinite(aiScore)
      ? Math.max(0, Math.min(100, Math.round(aiScore)))
      : null;
  let score = null;
  if (localScore !== null && aiNorm !== null) {
    score = Math.round(localScore * 0.45 + aiNorm * 0.55);
  } else if (aiNorm !== null) {
    score = aiNorm;
  } else if (localScore !== null) {
    score = localScore;
  }
  const tier = score === null ? null : score >= 85 ? "great" : score >= 70 ? "good" : "low";
  const trimmedAiTip = typeof aiTip === "string" ? aiTip.trim() : "";
  const tip = trimmedAiTip || (tier === "great" ? "" : localQuality?.tip || "");
  const isApparel = isApparelCategory(category);
  const recommendRetake = score !== null && score < 70;
  const recommendBack = !hasBack && isApparel && (recommendRetake || Boolean(aiRecommendBack));
  return {
    score,
    local_score: localScore,
    ai_score: aiNorm,
    tier,
    tip,
    recommend_retake: recommendRetake,
    recommend_back_photo: recommendBack,
    breakdown: localQuality?.breakdown || null,
  };
}

/**
 * Computes a compact 64-bit perceptual difference-hash (dHash) and color signature from an image or canvas.
 * @param {HTMLImageElement|HTMLCanvasElement} sourceEl - Loaded image or canvas element.
 * @returns {{dhash: string, avgHex: string}|null} Perceptual fingerprint object, or `null` on error.
 */
export function computeCanvasFingerprint(sourceEl) {
  const size = 32;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(sourceEl, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size).data;
  const fp = new Uint8Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const p = i * 4;
    fp[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
  }
  return fp;
}

/**
 * Computes and caches the perceptual fingerprint for an image data URL.
 * @param {string} imageDataUrl - Source image data URL.
 * @returns {Promise<{dhash: string, avgHex: string}|null>} Cached or newly computed fingerprint.
 */
export function getImageFingerprint(imageDataUrl) {
  if (!imageDataUrl) return Promise.resolve(null);
  if (imageFingerprintCache.has(imageDataUrl)) {
    return Promise.resolve(imageFingerprintCache.get(imageDataUrl));
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const fp = computeCanvasFingerprint(img);
        imageFingerprintCache.set(imageDataUrl, fp);
        resolve(fp);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = imageDataUrl;
  });
}

/**
 * Calculates the percentage similarity (0–100) between two perceptual dHash fingerprints.
 * @param {Object|null} fpA - First fingerprint object.
 * @param {Object|null} fpB - Second fingerprint object.
 * @returns {number} Similarity percentage from `0` to `100`.
 */
export function fingerprintSimilarityPct(fpA, fpB) {
  if (!fpA || !fpB || fpA.length !== fpB.length) return 0;
  let totalDiff = 0;
  for (let i = 0; i < fpA.length; i++) {
    totalDiff += Math.abs(fpA[i] - fpB[i]);
  }
  const meanDiff = totalDiff / fpA.length;
  return Math.max(0, Math.round((1 - meanDiff / 255) * 100));
}

/**
 * Searches an existing item pool for exact SHA-256 or high-similarity perceptual duplicates of a candidate image.
 * @param {Object} candidate - Candidate upload object with `fileHash`, `fingerprint`, and `dataUrl`.
 * @param {Object[]} existingPool - Existing wardrobe or staged items to compare against.
 * @returns {Promise<{item: Object, similarity: number, reason: string}|null>} Best duplicate match, or `null`.
 */
export async function findDuplicateMatch(candidate, existingPool) {
  const candFp = candidate.fingerprint || (await getImageFingerprint(candidate.image_data));
  const candName = String(candidate.name || "").trim().toLowerCase();
  const candCat = String(candidate.category || "").toLowerCase();
  const candSub = String(candidate.subcategory || "").toLowerCase();
  const candColor = String(candidate.primary_color || "").toLowerCase();

  let bestVisual = null;

  for (const existing of existingPool) {
    if (!existing) continue;
    if (
      (candidate.original_hash && existing.original_hash && candidate.original_hash === existing.original_hash) ||
      (existing.image_data && candidate.image_data && existing.image_data === candidate.image_data) ||
      (existing.original_image_data && candidate.original_image_data && existing.original_image_data === candidate.original_image_data)
    ) {
      return {
        item: existing,
        type: "exact",
        similarity: 100,
        reason: "Identical photo to an existing piece in your wardrobe.",
      };
    }

    if (candFp && existing.image_data) {
      const exFp = await getImageFingerprint(existing.image_data);
      // Guard against localized differences (buttons, chest logos, collars, prints) on same-color garments:
      // meanDiff alone rounds ~99% even when distinct details differ sharply.
      if (isExactFingerprintMatch(candFp, exFp)) {
        const sim = fingerprintSimilarityPct(candFp, exFp);
        if (!bestVisual || sim > bestVisual.similarity) {
          bestVisual = {
            item: existing,
            type: "visual",
            similarity: sim,
            reason: `Photo is ${sim}% identical to an existing wardrobe piece.`,
          };
        }
      }
    }
  }

  return bestVisual || null;
}

/**
 * Renders the visual color palette selector grid in Settings and highlights the active theme palette.
 * @param {Object} resolved - Effective resolved theme object from `resolveEffectiveTheme()`.
 * @returns {void}
 */
export function renderThemePaletteGrid(resolved) {
  const grid = $("#theme-palette-grid");
  if (!grid) return;
  const activeMode = resolved?.theme === "dark" ? "dark" : "light";
  const splitActive = resolved.lightPalette !== resolved.darkPalette;

  const statusEl = $("#theme-split-status");
  if (statusEl) {
    if (splitActive) {
      const lightName = PALETTE_CATALOG[resolved.lightPalette]?.name || resolved.lightPalette;
      const darkName = PALETTE_CATALOG[resolved.darkPalette]?.name || resolved.darkPalette;
      statusEl.textContent = `Split: ${lightName} (Light) · ${darkName} (Dark)`;
      statusEl.classList.remove("hidden");
    } else {
      statusEl.textContent = "";
      statusEl.classList.add("hidden");
    }
  }

  grid.innerHTML = VALID_PALETTES.map((key) => {
    const entry = PALETTE_CATALOG[key];
    if (!entry) return "";
    const tok = entry[activeMode] || entry.light;
    const isActive = resolved.palette === key;
    const lt = entry.light;
    const dk = entry.dark;
    return `
      <button type="button" class="theme-palette-card${isActive ? " active" : ""}" data-palette-choice="${esc(key)}" role="radio" aria-checked="${String(isActive)}" aria-label="${esc(entry.name)} palette — ${esc(entry.subtitle)}">
        <div class="theme-preview-window" style="background:${esc(tok.bg)};border-color:${esc(tok.border)};color:${esc(tok.ink)};" aria-hidden="true">
          <div class="theme-preview-sidebar" style="background:${esc(tok.surface)};border-right-color:${esc(tok.border)};">
            <span class="theme-preview-nav-line is-active" style="background:${esc(tok.accent)};opacity:1;"></span>
            <span class="theme-preview-nav-line"></span>
            <span class="theme-preview-nav-line"></span>
          </div>
          <div class="theme-preview-main">
            <span class="theme-preview-bar" style="background:${esc(tok.ink)};"></span>
            <div class="theme-preview-tiles">
              <span class="theme-preview-tile" style="background:${esc(tok.well)};border-color:${esc(tok.border)};"></span>
              <span class="theme-preview-tile" style="background:${esc(tok.well)};border-color:${esc(tok.border)};"></span>
              <span class="theme-preview-tile" style="background:${esc(tok.well)};border-color:${esc(tok.border)};"></span>
            </div>
          </div>
        </div>
        <div class="theme-palette-card-head">
          <span class="theme-palette-name">${esc(entry.name)}</span>
          <span class="theme-active-badge${isActive ? "" : " hidden"}">ACTIVE ✓</span>
        </div>
        <span class="theme-palette-sub">${esc(entry.subtitle)}</span>
        <div class="theme-palette-dots" aria-hidden="true">
          <span class="theme-palette-dot" title="Light background" style="background:${esc(lt.bg)};"></span>
          <span class="theme-palette-dot" title="Light accent" style="background:${esc(lt.accent)};"></span>
          <span class="theme-palette-dot" title="Dark background" style="background:${esc(dk.bg)};"></span>
          <span class="theme-palette-dot" title="Dark accent" style="background:${esc(dk.accent)};"></span>
        </div>
      </button>
    `;
  }).join("");
}

/**
 * Applies the active theme mode, palette, light wells, font size, and compact grid preferences to the DOM.
 * @returns {void}
 */
export function applyAppearanceSettings() {
  const ap = resolveSettingsAppearance(state.settings, true);
  state.settings.theme = ap.mode;
  state.settings.theme_mode = ap.mode;
  state.settings.theme_palette = ap.palette;
  state.settings.theme_light_palette = ap.lightPalette;
  state.settings.theme_dark_palette = ap.darkPalette;
  state.settings.theme_light_wells = ap.lightWells;

  const fontSize = state.settings.font_size || "md";
  const compact = Boolean(state.settings.compact_grid);
  const exploreGender = state.settings.explore_model_gender === "male" ? "male" : "female";

  const resolved = applyAppearance(ap);
  document.documentElement.style.setProperty("--base-font-size", FONT_SIZE_MAP[fontSize] || "15px");
  document.documentElement.dataset.compact = compact ? "true" : "false";

  localStorage.setItem("tanuki_theme", resolved.mode);
  localStorage.setItem("tanuki_font_size", fontSize);
  localStorage.setItem("tanuki_compact_grid", compact ? "true" : "false");
  localStorage.setItem("tanuki_explore_gender", exploreGender);

  $$("#theme-pills [data-theme-choice], #auth-theme-pills [data-theme-choice], #gate-theme-pills [data-theme-choice], #setup-theme-pills [data-theme-choice]").forEach((btn) => {
    const btnMode = normalizeModePref(btn.dataset.themeChoice);
    const active = btnMode === resolved.mode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  if ($("#theme-light-palette")) $("#theme-light-palette").value = resolved.lightPalette;
  if ($("#theme-dark-palette")) $("#theme-dark-palette").value = resolved.darkPalette;
  if ($("#theme-light-wells-toggle")) $("#theme-light-wells-toggle").checked = Boolean(resolved.lightWells);
  if ($("#setup-theme")) $("#setup-theme").value = resolved.mode;
  renderThemePaletteGrid(resolved);

  $$("#explore-gender-pills [data-explore-gender], #setting-explore-gender-pills [data-explore-gender]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.exploreGender === exploreGender);
  });
  updateCustomModelPhotoUI();
  if ($("#set-font-size")) $("#set-font-size").value = fontSize;
  if ($("#set-default-view")) $("#set-default-view").value = state.settings.default_view || "wardrobe";
  if ($("#set-compact-grid")) $("#set-compact-grid").checked = compact;
}

/**
 * Updates the custom personal/model reference photo preview and action buttons across Explore and Settings.
 * @returns {void}
 */
export function updateCustomModelPhotoUI() {
  const photo = String(state.settings.explore_model_photo || "");
  const hasPhoto = Boolean(photo);

  const chip = $("#explore-custom-model-chip");
  const chipThumb = $("#explore-custom-model-thumb");
  const exploreUploadBtn = $("#explore-upload-photo-btn");
  if (chip && chipThumb && exploreUploadBtn) {
    chip.classList.toggle("hidden", !hasPhoto);
    if (hasPhoto) chipThumb.src = photo;
    else chipThumb.removeAttribute("src");
    exploreUploadBtn.textContent = hasPhoto ? "Change Photo" : "+ My Model Photo";
  }

  const setThumb = $("#setting-model-photo-thumb");
  const setRemoveBtn = $("#setting-remove-model-btn");
  const setUploadBtn = $("#setting-upload-model-btn");
  if (setThumb && setRemoveBtn && setUploadBtn) {
    setThumb.classList.toggle("hidden", !hasPhoto);
    setRemoveBtn.classList.toggle("hidden", !hasPhoto);
    if (hasPhoto) setThumb.src = photo;
    else setThumb.removeAttribute("src");
    setUploadBtn.textContent = hasPhoto ? "Replace Person Photo" : "Upload Person Photo";
  }
  const photoToggle = $("#set-use-photo-for-stylist");
  if (photoToggle) photoToggle.disabled = !hasPhoto;
  renderStylistAboutMeBar();
}

/**
 * Resizes and JPEG-compresses a user-uploaded personal reference photo for Explore virtual try-on.
 * @param {File} file - Image file selected by the user.
 * @returns {Promise<string>} Compressed JPEG data URL.
 */
export function compressModelPhotoFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read photo file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Unsupported image format."));
      img.onload = () => {
        const maxDim = 512;
        let w = img.naturalWidth || 400;
        let h = img.naturalHeight || 400;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);

        // Compute lightweight local person/complexity stats for validation
        const sw = 64;
        const sh = 64;
        const mini = document.createElement("canvas");
        mini.width = sw;
        mini.height = sh;
        const mctx = mini.getContext("2d");
        mctx.drawImage(canvas, 0, 0, sw, sh);
        const px = mctx.getImageData(0, 0, sw, sh).data;
        const buckets = new Set();
        let skinCount = 0;
        let total = 0;
        for (let i = 0; i < px.length; i += 4) {
          if (px[i + 3] < 120) continue;
          total += 1;
          const r = px[i], g = px[i + 1], b = px[i + 2];
          buckets.add(`${Math.round(r / 24)},${Math.round(g / 24)},${Math.round(b / 24)}`);
          if (r > 85 && g > 38 && b > 20 && r > g && r > b && Math.abs(r - g) > 12 && Math.max(r, g, b) - Math.min(r, g, b) > 12) {
            skinCount += 1;
          }
        }
        resolve({
          dataUrl: canvas.toDataURL("image/jpeg", 0.78),
          stats: {
            width: img.naturalWidth || w,
            height: img.naturalHeight || h,
            uniqueBuckets: buckets.size,
            skinRatio: total ? skinCount / total : 0,
          },
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Computes a deterministic multi-sheet grid layout for labeled garment contact sheets.
 * Filters to items with a valid `id` and non-empty `image_data`, caps at `maxPerSheet * maxSheets`,
 * and assigns sequential `#01`..`#NN` tile tags aligned with canvas coordinates.
 * @param {Array<Record<string, any>>} items - Shortlisted garment items.
 * @param {object} [options={}] - Grid layout dimensions and sheet limits.
 * @param {number} [options.maxPerSheet=9] - Maximum tiles per contact sheet image.
 * @param {number} [options.maxSheets=4] - Maximum number of contact sheets to produce.
 * @param {number} [options.cols=3] - Number of columns per sheet.
 * @param {number} [options.tileSize=240] - Square garment image well width/height in pixels.
 * @param {number} [options.labelHeight=28] - Height of the dark tag header strip above each tile.
 * @param {number} [options.padding=10] - Outer and inter-tile gap in pixels.
 * @returns {{ sheets: Array<{ sheetIndex: number, width: number, height: number, cols: number, rows: number, tiles: Array<Record<string, any>> }>, itemMap: Array<{ tag: string, id: string }> }} Computed sheet layouts and item tag map.
 */
export function planGarmentContactSheetLayout(
  items,
  {
    maxPerSheet = 9,
    maxSheets = 4,
    cols = 3,
    tileSize = 240,
    labelHeight = 28,
    padding = 10,
  } = {}
) {
  const safeMaxPerSheet = Math.max(1, Math.floor(Number(maxPerSheet) || 9));
  const safeMaxSheets = Math.max(1, Math.floor(Number(maxSheets) || 4));
  const safeCols = Math.max(1, Math.floor(Number(cols) || 3));
  const safeTileSize = Math.max(64, Math.floor(Number(tileSize) || 240));
  const safeLabelHeight = Math.max(16, Math.floor(Number(labelHeight) || 28));
  const safePadding = Math.max(0, Math.floor(Number(padding) || 10));
  const maxTotal = safeMaxPerSheet * safeMaxSheets;

  const isRenderableSrc = (val) => {
    const s = String(val || "").trim();
    return Boolean(
      s && (s.startsWith("data:image/") || s.startsWith("http://") || s.startsWith("https://") || s.startsWith("/"))
    );
  };

  const eligible = (Array.isArray(items) ? items : [])
    .filter((it) => it && typeof it === "object" && String(it.id || "").trim() && isRenderableSrc(it.image_data))
    .slice(0, maxTotal);

  const sheets = [];
  const itemMap = [];
  let globalIdx = 0;

  for (let start = 0; start < eligible.length; start += safeMaxPerSheet) {
    const chunk = eligible.slice(start, start + safeMaxPerSheet);
    const sheetCols = Math.min(safeCols, chunk.length);
    const rows = Math.ceil(chunk.length / safeCols);
    const width = safePadding + sheetCols * (safeTileSize + safePadding);
    const height = safePadding + rows * (safeTileSize + safeLabelHeight + safePadding);
    const tiles = chunk.map((it, idx) => {
      globalIdx += 1;
      const tag = `#${String(globalIdx).padStart(2, "0")}`;
      const id = String(it.id).trim();
      const rawName = String(it.name || it.subcategory || it.category || "Piece").trim();
      const label = rawName.length > 22 ? rawName.slice(0, 22).trim() : rawName;
      const col = idx % safeCols;
      const row = Math.floor(idx / safeCols);
      const x = safePadding + col * (safeTileSize + safePadding);
      const y = safePadding + row * (safeTileSize + safeLabelHeight + safePadding);
      itemMap.push({ tag, id });
      return {
        tag,
        id,
        label,
        image_data: String(it.image_data).trim(),
        x,
        y,
        tileSize: safeTileSize,
        labelHeight: safeLabelHeight,
      };
    });
    sheets.push({
      sheetIndex: sheets.length,
      width,
      height,
      cols: sheetCols,
      rows,
      tiles,
    });
  }

  return { sheets, itemMap };
}

/**
 * Loads a garment image source into an `HTMLImageElement` with timeout and error guards.
 * @param {string} src - Image data URL or path.
 * @param {number} [timeoutMs=4500] - Per-image load timeout in milliseconds.
 * @returns {Promise<HTMLImageElement|null>} Loaded image element, or `null` if unavailable.
 */
function loadContactSheetImage(src, timeoutMs = 4500) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (img) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(img);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const img = new Image();
    if (src.startsWith("http://") || src.startsWith("https://")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

/**
 * Renders shortlisted wardrobe items into compressed labeled JPEG contact sheets on offscreen canvases.
 * Fits every garment with `contain` scaling inside `#F4F4F4` wells (preventing collar/hood cropping)
 * and stamps a `#111111` tag header bar (`#01 · Short Name`) above each tile.
 * @param {Array<Record<string, any>>} items - Shortlisted garment items containing `id`, `name`, and `image_data`.
 * @param {object} [options={}] - Optional layout and JPEG quality overrides.
 * @returns {Promise<{ sheets: string[], itemMap: Array<{ tag: string, id: string }>, renderedCount: number }>} Encoded JPEG data URLs and tag map.
 */
export async function buildGarmentContactSheets(items, options = {}) {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    return { sheets: [], itemMap: [], renderedCount: 0 };
  }
  const plan = planGarmentContactSheetLayout(items, options);
  if (!plan.sheets.length) {
    return { sheets: [], itemMap: [], renderedCount: 0 };
  }

  const candidateById = new Map();
  for (const sheet of plan.sheets) {
    for (const tile of sheet.tiles) {
      if (!candidateById.has(tile.id)) candidateById.set(tile.id, tile);
    }
  }
  const itemById = new Map(
    (Array.isArray(items) ? items : [])
      .filter((it) => it && it.id)
      .map((it) => [String(it.id).trim(), it])
  );
  const loadedEntries = await Promise.all(
    [...candidateById.values()].map(async (tile) => {
      const img = await loadContactSheetImage(tile.image_data);
      return img ? { item: itemById.get(tile.id) || tile, img } : null;
    })
  );
  const okEntries = loadedEntries.filter(Boolean);
  if (!okEntries.length) {
    return { sheets: [], itemMap: [], renderedCount: 0 };
  }

  const imgById = new Map(okEntries.map((entry) => [String(entry.item.id).trim(), entry.img]));
  const finalPlan = planGarmentContactSheetLayout(
    okEntries.map((entry) => entry.item),
    options
  );
  const jpegQuality =
    typeof options.quality === "number" && options.quality > 0.2 && options.quality <= 1
      ? options.quality
      : 0.76;
  const sheetDataUrls = [];
  const emittedMap = [];

  for (const sheet of finalPlan.sheets) {
    const canvas = document.createElement("canvas");
    canvas.width = sheet.width;
    canvas.height = sheet.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) continue;

    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, sheet.width, sheet.height);

    let drewAny = false;
    for (const tile of sheet.tiles) {
      const img = imgById.get(tile.id);
      if (!img) continue;
      drewAny = true;

      // Label header bar
      ctx.fillStyle = "#111111";
      ctx.fillRect(tile.x, tile.y, tile.tileSize, tile.labelHeight);
      ctx.fillStyle = "#FFFFFF";
      ctx.font = "bold 13px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
      ctx.textBaseline = "middle";
      const headerText = `${tile.tag} · ${tile.label}`;
      ctx.fillText(headerText, tile.x + 8, tile.y + tile.labelHeight / 2, tile.tileSize - 16);

      // Neutral garment well with contain scaling so collars, hoods, and silhouettes stay uncropped
      const wellY = tile.y + tile.labelHeight;
      ctx.fillStyle = "#F4F4F4";
      ctx.fillRect(tile.x, wellY, tile.tileSize, tile.tileSize);
      ctx.strokeStyle = "#D4D4D8";
      ctx.lineWidth = 1;
      ctx.strokeRect(tile.x + 0.5, wellY + 0.5, tile.tileSize - 1, tile.tileSize - 1);

      const pad = 6;
      const avail = tile.tileSize - pad * 2;
      const iw = img.naturalWidth || img.width || avail;
      const ih = img.naturalHeight || img.height || avail;
      const scale = Math.min(avail / Math.max(1, iw), avail / Math.max(1, ih));
      const dw = Math.max(1, Math.round(iw * scale));
      const dh = Math.max(1, Math.round(ih * scale));
      const dx = tile.x + pad + Math.round((avail - dw) / 2);
      const dy = wellY + pad + Math.round((avail - dh) / 2);
      ctx.drawImage(img, dx, dy, dw, dh);

      emittedMap.push({ tag: tile.tag, id: tile.id });
    }

    if (drewAny) {
      try {
        sheetDataUrls.push(canvas.toDataURL("image/jpeg", jpegQuality));
      } catch {
        // Ignore tainted canvas export errors gracefully
      }
    }
  }

  return {
    sheets: sheetDataUrls,
    itemMap: sheetDataUrls.length ? emittedMap : [],
    renderedCount: sheetDataUrls.length ? emittedMap.length : 0,
  };
}
