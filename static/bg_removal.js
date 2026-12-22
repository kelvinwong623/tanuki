/**
 * On-device browser background removal for Tanuki Wardrobe ($0, zero server upload).
 *
 * Pure geometry helpers (`computeTrimBounds`, `computeCenteredDrawRect`) have zero DOM
 * dependencies so they can be imported and unit-tested directly in Node.js ESM.
 */

const TRANSFORMERS_CDN_URLS = [
  "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1",
  "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.3.3",
];

const MODEL_CANDIDATES = [
  {
    task: "background-removal",
    modelId: "briaai/RMBG-1.4",
    label: "free cutout model",
    sizeHint: "~44 MB, cached once",
  },
  {
    task: "image-segmentation",
    modelId: "Xenova/modnet",
    label: "fallback cutout model",
    sizeHint: "cached once",
  },
];

let transformersPromise = null;
let segmenterPromise = null;
let loadedModelName = null;
let activeStatusFn = null;
let cutoutQueue = Promise.resolve();

/**
 * Compute the tight bounding box of pixels whose alpha exceeds `threshold`.
 * Pure helper (no DOM dependencies).
 *
 * @param {Uint8Array|Uint8ClampedArray|number[]} alphaData Flat alpha array (length width * height, 0–255).
 * @param {number} width Image width in pixels.
 * @param {number} height Image height in pixels.
 * @param {number} [threshold=18] Exclusive alpha cutoff (pixels with alpha > threshold are kept).
 * @returns {{ minX: number, minY: number, maxX: number, maxY: number, width: number, height: number, isEmpty: boolean }}
 */
export function computeTrimBounds(alphaData, width, height, threshold = 18) {
  const w = Number.isFinite(width) ? Math.floor(width) : 0;
  const h = Number.isFinite(height) ? Math.floor(height) : 0;
  const emptyResult = {
    minX: 0,
    minY: 0,
    maxX: Math.max(0, w - 1),
    maxY: Math.max(0, h - 1),
    width: Math.max(0, w),
    height: Math.max(0, h),
    isEmpty: true,
  };

  if (w <= 0 || h <= 0 || !alphaData || alphaData.length === 0) {
    return emptyResult;
  }

  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  const total = Math.min(alphaData.length, w * h);

  for (let idx = 0; idx < total; idx += 1) {
    if (alphaData[idx] > threshold) {
      const y = Math.floor(idx / w);
      const x = idx - y * w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (maxX < minX || maxY < minY) {
    return emptyResult;
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    isEmpty: false,
  };
}

/**
 * Compute an aspect-preserving draw rect centered inside a target canvas with padding.
 * Pure helper (no DOM dependencies).
 *
 * @param {number} srcW Source bounding-box width.
 * @param {number} srcH Source bounding-box height.
 * @param {number} [dstW=600] Destination canvas width.
 * @param {number} [dstH=750] Destination canvas height.
 * @param {number} [paddingRatio=0.08] Relative padding per side (clamped to [0, 0.4]).
 * @returns {{ dx: number, dy: number, dw: number, dh: number }}
 */
export function computeCenteredDrawRect(
  srcW,
  srcH,
  dstW = 600,
  dstH = 750,
  paddingRatio = 0.08
) {
  if (
    !Number.isFinite(srcW) ||
    !Number.isFinite(srcH) ||
    !Number.isFinite(dstW) ||
    !Number.isFinite(dstH) ||
    srcW <= 0 ||
    srcH <= 0 ||
    dstW <= 0 ||
    dstH <= 0
  ) {
    return { dx: 0, dy: 0, dw: 0, dh: 0 };
  }

  const rawPad = Number.isFinite(paddingRatio) ? paddingRatio : 0.08;
  const pad = Math.min(0.4, Math.max(0, rawPad));
  const availW = dstW * (1 - 2 * pad);
  const availH = dstH * (1 - 2 * pad);
  const scale = Math.min(availW / srcW, availH / srcH);
  const dw = Math.round(srcW * scale);
  const dh = Math.round(srcH * scale);
  const dx = Math.round((dstW - dw) / 2);
  const dy = Math.round((dstH - dh) / 2);

  return { dx, dy, dw, dh };
}

function emitStatus(onStatus, message) {
  if (typeof onStatus === "function" && message) {
    try {
      onStatus(message);
    } catch {
      // Ignore UI status callback errors so cutout processing can continue.
    }
  }
}

function releaseCanvas(canvas) {
  if (canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function enqueueCutout(taskFn) {
  const run = cutoutQueue.then(taskFn, taskFn);
  cutoutQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function configureTransformersEnv(mod) {
  if (!mod || !mod.env) return;
  mod.env.allowLocalModels = false;
  if (mod.env.backends && mod.env.backends.onnx && mod.env.backends.onnx.wasm) {
    // Keep ONNX WASM single-threaded and unproxied so SharedArrayBuffer / COOP / COEP are not required.
    mod.env.backends.onnx.wasm.numThreads = 1;
    mod.env.backends.onnx.wasm.proxy = false;
  }
}

async function loadTransformers() {
  if (!transformersPromise) {
    transformersPromise = (async () => {
      let lastError = null;
      for (const cdnUrl of TRANSFORMERS_CDN_URLS) {
        try {
          const mod = await import(/* @vite-ignore */ cdnUrl);
          if (!mod || typeof mod.pipeline !== "function") {
            throw new Error(`Invalid transformers module loaded from ${cdnUrl}`);
          }
          configureTransformersEnv(mod);
          return mod;
        } catch (err) {
          lastError = err;
        }
      }
      transformersPromise = null;
      throw lastError || new Error("Failed to load @huggingface/transformers from CDN.");
    })();
  }
  return transformersPromise;
}

function createProgressReporter(candidate) {
  let lastPercent = -1;
  return (evt) => {
    if (!evt || typeof evt !== "object") return;
    if (evt.status === "ready") {
      emitStatus(activeStatusFn, "Removing background on device...");
      return;
    }
    let pct = null;
    if (typeof evt.progress === "number" && Number.isFinite(evt.progress)) {
      pct = Math.max(0, Math.min(100, Math.round(evt.progress)));
    } else if (
      typeof evt.loaded === "number" &&
      typeof evt.total === "number" &&
      evt.total > 0
    ) {
      pct = Math.max(0, Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
    }
    if (pct !== null && (pct === 100 || pct - lastPercent >= 5 || lastPercent < 0)) {
      lastPercent = pct;
      emitStatus(activeStatusFn, `Downloading ${candidate.label} (${pct}%)...`);
    }
  };
}

async function loadSegmenter() {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      const { pipeline } = await loadTransformers();
      let lastError = null;

      for (const candidate of MODEL_CANDIDATES) {
        try {
          emitStatus(
            activeStatusFn,
            `Downloading ${candidate.label} (${candidate.sizeHint})...`
          );
          const pipe = await pipeline(candidate.task, candidate.modelId, {
            dtype: "q8",
            progress_callback: createProgressReporter(candidate),
          });
          loadedModelName = candidate.modelId;
          return pipe;
        } catch (err) {
          lastError = err;
        }
      }

      segmenterPromise = null;
      loadedModelName = null;
      throw lastError || new Error("Failed to initialize browser background-removal model.");
    })();
  }
  return segmenterPromise;
}

function loadImage(sourceDataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    if (!/^data:|^blob:/i.test(sourceDataUrl)) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) {
        reject(new Error("Loaded image has invalid dimensions."));
        return;
      }
      resolve(img);
    };
    img.onerror = () => {
      reject(new Error("Failed to decode image for background removal."));
    };
    img.src = sourceDataUrl;
  });
}

function isRawImage(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      value.data &&
      typeof value.width === "number" &&
      typeof value.height === "number" &&
      value.width > 0 &&
      value.height > 0
  );
}

function readSingleChannelMask(maskImage) {
  const { data, width, height, channels } = maskImage;
  const pixelCount = width * height;
  const ch = Number.isFinite(channels) && channels > 0
    ? channels
    : Math.max(1, Math.floor(data.length / pixelCount));
  const alpha = new Uint8Array(pixelCount);

  if (ch === 1) {
    for (let i = 0; i < pixelCount; i += 1) {
      alpha[i] = data[i];
    }
    return alpha;
  }

  if (ch >= 4) {
    let alphaVaries = false;
    for (let i = 0; i < pixelCount; i += 1) {
      if (data[i * ch + 3] !== 255) {
        alphaVaries = true;
        break;
      }
    }
    const offset = alphaVaries ? 3 : 0;
    for (let i = 0; i < pixelCount; i += 1) {
      alpha[i] = data[i * ch + offset];
    }
    return alpha;
  }

  for (let i = 0; i < pixelCount; i += 1) {
    alpha[i] = data[i * ch];
  }
  return alpha;
}

function resizeAlphaMask(alpha, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) {
    return alpha;
  }
  const srcCanvas = document.createElement("canvas");
  const dstCanvas = document.createElement("canvas");
  try {
    srcCanvas.width = srcW;
    srcCanvas.height = srcH;
    const srcCtx = srcCanvas.getContext("2d");
    const rgba = new Uint8ClampedArray(srcW * srcH * 4);
    for (let i = 0; i < srcW * srcH; i += 1) {
      const a = alpha[i];
      const o = i * 4;
      rgba[o] = 255;
      rgba[o + 1] = 255;
      rgba[o + 2] = 255;
      rgba[o + 3] = a;
    }
    srcCtx.putImageData(new ImageData(rgba, srcW, srcH), 0, 0);

    dstCanvas.width = dstW;
    dstCanvas.height = dstH;
    const dstCtx = dstCanvas.getContext("2d");
    dstCtx.imageSmoothingEnabled = true;
    dstCtx.imageSmoothingQuality = "high";
    dstCtx.drawImage(srcCanvas, 0, 0, dstW, dstH);

    const scaledData = dstCtx.getImageData(0, 0, dstW, dstH).data;
    const out = new Uint8Array(dstW * dstH);
    for (let i = 0; i < dstW * dstH; i += 1) {
      out[i] = scaledData[i * 4 + 3];
    }
    return out;
  } finally {
    releaseCanvas(srcCanvas);
    releaseCanvas(dstCanvas);
  }
}

function selectSegmentationMask(output) {
  const items = Array.isArray(output) ? output : [output];
  if (items.length === 0) return null;

  if (isRawImage(items[0])) {
    return { type: "raw", image: items[0] };
  }

  const withMask = items.filter((entry) => entry && isRawImage(entry.mask));
  if (withMask.length === 0) return null;

  const nonBg = withMask.filter(
    (entry) => typeof entry.label !== "string" || !/\b(background|bg)\b/i.test(entry.label)
  );
  const pool = nonBg.length > 0 ? nonBg : withMask;

  const preferred = pool.find(
    (entry) =>
      typeof entry.label === "string" &&
      /(person|foreground|subject|object|garment|cloth)/i.test(entry.label)
  );
  if (preferred) {
    return { type: "mask", image: preferred.mask };
  }

  let best = pool[0];
  for (let i = 1; i < pool.length; i += 1) {
    const score = typeof pool[i].score === "number" ? pool[i].score : -1;
    const bestScore = typeof best.score === "number" ? best.score : -1;
    if (score > bestScore) {
      best = pool[i];
    }
  }
  return { type: "mask", image: best.mask };
}

function buildForegroundCanvas(output, inputCanvas) {
  const selection = selectSegmentationMask(output);
  if (!selection) {
    throw new Error("Cutout model returned an unrecognized output format.");
  }

  const inputW = inputCanvas.width;
  const inputH = inputCanvas.height;
  const fgCanvas = document.createElement("canvas");

  if (selection.type === "raw") {
    const raw = selection.image;
    const pixelCount = raw.width * raw.height;
    const channels = Number.isFinite(raw.channels) && raw.channels > 0
      ? raw.channels
      : Math.max(1, Math.floor(raw.data.length / pixelCount));

    if (channels === 4) {
      const rgba = new Uint8ClampedArray(raw.data);
      const alphaData = new Uint8Array(pixelCount);
      for (let i = 0; i < pixelCount; i += 1) {
        alphaData[i] = rgba[i * 4 + 3];
      }
      fgCanvas.width = raw.width;
      fgCanvas.height = raw.height;
      fgCanvas.getContext("2d").putImageData(new ImageData(rgba, raw.width, raw.height), 0, 0);
      return { fgCanvas, alphaData, width: raw.width, height: raw.height };
    }

    if (channels === 3) {
      const rgba = new Uint8ClampedArray(pixelCount * 4);
      const alphaData = new Uint8Array(pixelCount);
      for (let i = 0; i < pixelCount; i += 1) {
        const s = i * 3;
        const d = i * 4;
        rgba[d] = raw.data[s];
        rgba[d + 1] = raw.data[s + 1];
        rgba[d + 2] = raw.data[s + 2];
        rgba[d + 3] = 255;
        alphaData[i] = 255;
      }
      fgCanvas.width = raw.width;
      fgCanvas.height = raw.height;
      fgCanvas.getContext("2d").putImageData(new ImageData(rgba, raw.width, raw.height), 0, 0);
      return { fgCanvas, alphaData, width: raw.width, height: raw.height };
    }
  }

  const rawAlpha = readSingleChannelMask(selection.image);
  const alphaData = resizeAlphaMask(
    rawAlpha,
    selection.image.width,
    selection.image.height,
    inputW,
    inputH
  );

  const inputCtx = inputCanvas.getContext("2d");
  const imgData = inputCtx.getImageData(0, 0, inputW, inputH);
  const rgba = imgData.data;
  const pixelCount = inputW * inputH;
  for (let i = 0; i < pixelCount; i += 1) {
    rgba[i * 4 + 3] = alphaData[i];
  }

  fgCanvas.width = inputW;
  fgCanvas.height = inputH;
  fgCanvas.getContext("2d").putImageData(imgData, 0, 0);
  return { fgCanvas, alphaData, width: inputW, height: inputH };
}

async function runStudioCutout(sourceDataUrl, options) {
  const {
    maxInputPx = 768,
    outputWidth = 600,
    outputHeight = 750,
    backgroundHex = "#F7F7F5",
    jpegQuality = 0.86,
    paddingRatio = 0.08,
    threshold = 18,
    onStatus = null,
  } = options;

  activeStatusFn = onStatus;
  let inputCanvas = null;
  let fgCanvas = null;
  let cropCanvas = null;
  let outCanvas = null;

  try {
    const segmenter = await loadSegmenter();
    emitStatus(onStatus, "Removing background on device...");

    const img = await loadImage(sourceDataUrl);
    const scale = Math.min(1, maxInputPx / Math.max(img.naturalWidth, img.naturalHeight));
    const inW = Math.max(1, Math.round(img.naturalWidth * scale));
    const inH = Math.max(1, Math.round(img.naturalHeight * scale));

    inputCanvas = document.createElement("canvas");
    inputCanvas.width = inW;
    inputCanvas.height = inH;
    const inputCtx = inputCanvas.getContext("2d");
    inputCtx.imageSmoothingEnabled = true;
    inputCtx.imageSmoothingQuality = "high";
    inputCtx.drawImage(img, 0, 0, inW, inH);

    const inputDataUrl = inputCanvas.toDataURL("image/png");
    const output = await segmenter(inputDataUrl);

    const fg = buildForegroundCanvas(output, inputCanvas);
    fgCanvas = fg.fgCanvas;

    const bounds = computeTrimBounds(fg.alphaData, fg.width, fg.height, threshold);

    outCanvas = document.createElement("canvas");
    outCanvas.width = outputWidth;
    outCanvas.height = outputHeight;
    const outCtx = outCanvas.getContext("2d");
    outCtx.fillStyle = backgroundHex;
    outCtx.fillRect(0, 0, outputWidth, outputHeight);
    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = "high";

    if (bounds.isEmpty) {
      const fallbackRect = computeCenteredDrawRect(
        inW,
        inH,
        outputWidth,
        outputHeight,
        paddingRatio
      );
      outCtx.drawImage(
        inputCanvas,
        fallbackRect.dx,
        fallbackRect.dy,
        fallbackRect.dw,
        fallbackRect.dh
      );
    } else {
      cropCanvas = document.createElement("canvas");
      cropCanvas.width = bounds.width;
      cropCanvas.height = bounds.height;
      cropCanvas
        .getContext("2d")
        .drawImage(
          fgCanvas,
          bounds.minX,
          bounds.minY,
          bounds.width,
          bounds.height,
          0,
          0,
          bounds.width,
          bounds.height
        );

      const drawRect = computeCenteredDrawRect(
        bounds.width,
        bounds.height,
        outputWidth,
        outputHeight,
        paddingRatio
      );
      outCtx.drawImage(
        cropCanvas,
        drawRect.dx,
        drawRect.dy,
        drawRect.dw,
        drawRect.dh
      );
    }

    const imageUrl = outCanvas.toDataURL("image/jpeg", jpegQuality);
    return {
      imageUrl,
      provider: "browser-cutout",
      width: outputWidth,
      height: outputHeight,
      model: loadedModelName,
      isEmpty: bounds.isEmpty,
    };
  } finally {
    if (activeStatusFn === onStatus) {
      activeStatusFn = null;
    }
    releaseCanvas(cropCanvas);
    releaseCanvas(fgCanvas);
    releaseCanvas(inputCanvas);
    releaseCanvas(outCanvas);
  }
}

/**
 * Create a centered blank-background garment cutout privately in the browser.
 * Calls are queued sequentially to avoid memory spikes during batch uploads.
 *
 * @param {string} sourceDataUrl Source image data URL.
 * @param {object} [options] Optional cutout settings.
 * @returns {Promise<{ imageUrl: string, provider: "browser-cutout", width: number, height: number, model: string|null, isEmpty: boolean }>}
 */
export async function createFreeStudioCutout(sourceDataUrl, options = {}) {
  if (typeof sourceDataUrl !== "string" || sourceDataUrl.trim().length === 0) {
    throw new Error("sourceDataUrl must be a non-empty string.");
  }
  if (typeof document === "undefined" || typeof Image === "undefined") {
    throw new Error("createFreeStudioCutout requires a browser environment.");
  }

  return enqueueCutout(() => runStudioCutout(sourceDataUrl, options));
}
