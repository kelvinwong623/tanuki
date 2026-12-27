/** Color science and fashion color-matching utilities for Cloudflare Pages. */

export const FASHION_COLORS = [
  ["Obsidian Black", "#18181B", "neutral", true],
  ["Charcoal", "#3F3F46", "cool", true],
  ["Heather Grey", "#9CA3AF", "cool", true],
  ["Silver Mist", "#D1D5DB", "cool", true],
  ["Crisp White", "#FAFAFA", "neutral", true],
  ["Ivory", "#F5F0E6", "warm", true],
  ["Butter Cream", "#F3E5AB", "warm", true],
  ["Sand", "#D6C5B3", "warm", true],
  ["Oatmeal", "#C8B8A6", "warm", true],
  ["Camel", "#C19A6B", "warm", true],
  ["Cognac", "#9A5B32", "warm", true],
  ["Espresso", "#3D2B1F", "warm", true],
  ["Chocolate", "#5C3A21", "warm", true],
  ["Taupe", "#8B7D70", "neutral", true],
  ["Midnight Navy", "#1E293B", "cool", true],
  ["Classic Navy", "#1E3A5F", "cool", true],
  ["Denim Blue", "#4A6FA5", "cool", false],
  ["Slate Blue", "#64748B", "cool", true],
  ["Powder Blue", "#93C5FD", "cool", false],
  ["Cobalt", "#2563EB", "cool", false],
  ["Teal", "#0F766E", "cool", false],
  ["Forest Green", "#1B4332", "cool", false],
  ["Olive", "#556B2F", "warm", true],
  ["Sage", "#8FA98F", "cool", false],
  ["Emerald", "#059669", "cool", false],
  ["Burgundy", "#6B1D2F", "warm", false],
  ["Oxblood", "#4A1525", "warm", false],
  ["Crimson", "#B91C1C", "warm", false],
  ["Terracotta", "#B45309", "warm", false],
  ["Rust", "#9A3412", "warm", false],
  ["Coral", "#E07A5F", "warm", false],
  ["Blush Pink", "#F4C2C2", "warm", false],
  ["Dusty Rose", "#C08497", "cool", false],
  ["Mauve", "#9D758C", "cool", false],
  ["Plum", "#581C87", "cool", false],
  ["Lavender", "#C4B5FD", "cool", false],
  ["Mustard", "#D97706", "warm", false],
  ["Khaki", "#C3B091", "warm", true],
  ["Stone", "#D6D3D1", "neutral", true],
];

export function hexToRgb(hexColor) {
  let cleaned = String(hexColor || "#3F3F46").trim().replace(/^#/, "");
  if (cleaned.length === 3) {
    cleaned = cleaned.split("").map((c) => c + c).join("");
  }
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return [63, 63, 70];
  return [
    parseInt(cleaned.slice(0, 2), 16),
    parseInt(cleaned.slice(2, 4), 16),
    parseInt(cleaned.slice(4, 6), 16),
  ];
}

export function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  return [h * 360, s * 100, l * 100];
}

export function nearestFashionColor(hexColor) {
  const [r1, g1, b1] = hexToRgb(hexColor);
  let best = FASHION_COLORS[0];
  let bestDist = Infinity;
  for (const entry of FASHION_COLORS) {
    const [r2, g2, b2] = hexToRgb(entry[1]);
    const rmean = (r1 + r2) / 2;
    const dr = r1 - r2;
    const dg = g1 - g2;
    const db = b1 - b2;
    const dist = Math.sqrt(
      (2 + rmean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rmean) / 256) * db * db
    );
    if (dist < bestDist) {
      bestDist = dist;
      best = entry;
    }
  }
  const [h, s, l] = rgbToHsl(r1, g1, b1);
  return {
    name: best[0],
    canonical_hex: best[1],
    undertone: best[2],
    is_neutral: best[3] || s < 16 || l < 14 || l > 92,
    hue: Math.round(h * 10) / 10,
    saturation: Math.round(s * 10) / 10,
    lightness: Math.round(l * 10) / 10,
  };
}

export function normalizeColorList(rawColors, fallbackHex = "#3F3F46", legacySecondaryHex = "") {
  const candidates = [];
  if (Array.isArray(rawColors)) {
    for (const entry of rawColors) {
      if (entry && typeof entry === "object" && entry.hex) {
        candidates.push(String(entry.hex).trim());
      } else if (typeof entry === "string" && entry.trim()) {
        candidates.push(entry.trim());
      }
    }
  }
  if (!candidates.length) {
    candidates.push(fallbackHex);
    if (legacySecondaryHex) candidates.push(legacySecondaryHex);
  }

  const normalized = [];
  const seen = new Set();
  for (const hx of candidates) {
    const clean = hx.toUpperCase();
    if (!/^#[0-9A-F]{6}$/.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    normalized.push({ hex: clean, name: nearestFashionColor(clean).name });
  }
  if (!normalized.length) {
    const fb = /^#[0-9a-fA-F]{6}$/.test(fallbackHex) ? fallbackHex.toUpperCase() : "#3F3F46";
    normalized.push({ hex: fb, name: nearestFashionColor(fb).name });
  }
  return normalized;
}

export function isNeutralColor(colorName, hexColor) {
  const low = String(colorName || "").toLowerCase();
  const neutralWords = [
    "black", "white", "ivory", "cream", "grey", "gray", "charcoal", "silver",
    "navy", "beige", "sand", "oatmeal", "camel", "tan", "khaki", "taupe",
    "espresso", "brown", "chocolate", "stone", "olive", "slate", "denim",
  ];
  if (neutralWords.some((w) => low.includes(w))) return true;
  return Boolean(nearestFashionColor(hexColor).is_neutral);
}

export function hueDistance(h1, h2) {
  const diff = Math.abs(h1 - h2) % 360;
  return diff > 180 ? 360 - diff : diff;
}

export function extractItemColors(item) {
  return normalizeColorList(
    item?.colors,
    String(item?.primary_hex || "#3F3F46"),
    String(item?.secondary_hex || "")
  );
}

/**
 * Evaluate the color harmony, value contrast, undertones, and palette tips for an outfit.
 * @param {Array<Record<string, any>>} items - Garments included in the outfit.
 * @returns {{score: number, harmony_type: string, tips: string[], colors: Array<{name: string, hex: string, neutral: boolean}>}} Palette harmony score and metadata.
 */
export function evaluatePaletteHarmony(items) {
  if (!items || !items.length) {
    return { score: 0, harmony_type: "None", colors: [], tips: [] };
  }

  const infos = [];
  const extraColorsByItem = [];
  const allSwatches = [];
  const seenHex = new Set();

  for (const it of items) {
    const cList = extractItemColors(it);
    const mainC = cList[0];
    const meta = nearestFashionColor(mainC.hex);
    meta.item_id = it.id || "";
    meta.item_name = it.name || "Piece";
    meta.color_name = mainC.name;
    meta.hex = mainC.hex;
    meta.is_neutral = isNeutralColor(mainC.name, mainC.hex);
    infos.push(meta);

    const extras = cList.slice(1).map((c) => {
      const em = nearestFashionColor(c.hex);
      em.color_name = c.name;
      em.hex = c.hex;
      em.is_neutral = isNeutralColor(c.name, c.hex);
      return em;
    });
    extraColorsByItem.push([meta, extras]);

    for (const c of cList) {
      if (!seenHex.has(c.hex)) {
        seenHex.add(c.hex);
        allSwatches.push({
          name: c.name,
          hex: c.hex,
          neutral: isNeutralColor(c.name, c.hex),
        });
      }
    }
  }

  const accents = infos.filter((x) => !x.is_neutral);
  const lightnesses = infos.map((x) => x.lightness);
  const contrastSpan = lightnesses.length ? Math.max(...lightnesses) - Math.min(...lightnesses) : 0;

  const tips = [];
  let score = 18;
  let harmonyType = "Balanced Neutrals";

  if (accents.length === 0) {
    const earthWords = ["olive", "khaki", "sand", "camel", "cognac", "espresso", "chocolate", "brown", "taupe", "oatmeal", "tan", "butter"];
    const strongEarthWords = ["olive", "khaki", "camel", "espresso", "brown", "chocolate", "cognac"];
    const blueWords = ["navy", "denim", "slate"];
    const achromaticWords = ["black", "white", "grey", "gray", "charcoal", "silver"];
    const warmNeutralWords = [...earthWords, "ivory", "cream"];

    let earthCount = 0;
    let hasStrongEarth = false;
    let blueCount = 0;
    let warmNeutralCount = 0;
    let achromaticCount = 0;
    for (const x of infos) {
      const cname = String(x.color_name || "").toLowerCase();
      if (earthWords.some((w) => cname.includes(w))) earthCount += 1;
      if (strongEarthWords.some((w) => cname.includes(w))) hasStrongEarth = true;
      if (blueWords.some((w) => cname.includes(w))) blueCount += 1;
      if (warmNeutralWords.some((w) => cname.includes(w))) warmNeutralCount += 1;
      if (achromaticWords.some((w) => cname.includes(w))) achromaticCount += 1;
    }

    score = contrastSpan >= 22 ? 32 : 29;
    if (earthCount >= 2 || (earthCount >= 1 && blueCount === 0 && hasStrongEarth)) {
      if (contrastSpan >= 22) {
        harmonyType = "Warm Earth-Tone Palette";
        tips.push("Earth-Tone Balance: Layered earth neutrals with crisp value contrast feel grounded and natural.");
      } else {
        harmonyType = "Soft Earth-Tone Neutrals";
        tips.push("Soft Earth Tones: Close-value earth neutrals create an effortless, outdoorsy palette.");
      }
    } else if (blueCount >= 1 && warmNeutralCount >= 1) {
      harmonyType = "Classic Navy & Warm Neutrals";
      tips.push("Warm-Cool Balance: Deep navy or denim paired with warm neutrals feels crisp and timeless.");
    } else if (achromaticCount === infos.length) {
      if (contrastSpan >= 35) {
        harmonyType = "Crisp Monochrome Contrast";
        tips.push("Monochrome Contrast: Sharp black, white, and charcoal values create clean graphic definition.");
      } else {
        harmonyType = "Monochromatic Minimalist";
        tips.push("Monochromatic Palette: Uniform tones feel intentional and elevated—let fabric texture add interest.");
      }
    } else if (blueCount >= 1 && contrastSpan >= 22) {
      harmonyType = "Cool Architectural Neutrals";
      tips.push("Cool Neutral Contrast: Navy, slate, and cool greys build a sharp, modern palette.");
    } else if (contrastSpan >= 22) {
      harmonyType = "High-Contrast Tonal Neutrals";
      tips.push("Neutral Value Contrast: Light and dark neutrals create crisp architectural depth.");
    } else {
      harmonyType = "Monochromatic Minimalist";
      tips.push("Monochromatic Palette: Uniform tones feel intentional and elevated—let fabric texture add interest.");
    }
  } else if (accents.length === 1) {
    harmonyType = "60-30-10 Neutral Anchoring";
    score = 34;
    tips.push(`60-30-10 Rule: Grounded neutrals let ${accents[0].color_name} act as a deliberate focal accent.`);
  } else if (accents.length === 2) {
    const hDiff = hueDistance(accents[0].hue, accents[1].hue);
    if (hDiff <= 25) {
      harmonyType = "Tonal / Monochromatic Accent";
      score = 31;
      tips.push("Tonal Harmony: Two shades in the same color family read cohesive and editorial.");
    } else if (hDiff <= 65) {
      harmonyType = "Analogous Color Harmony";
      score = 32;
      tips.push("Analogous Pairing: Adjacent hues on the color wheel transition smoothly.");
    } else if (hDiff >= 145 && hDiff <= 180) {
      harmonyType = "Complementary Contrast";
      score = 33;
      tips.push("Complementary Balance: Opposite color temperatures energize the look when anchored by neutrals.");
    } else if (hDiff >= 110 && hDiff < 145) {
      harmonyType = "Triadic / Editorial Pop";
      score = 26;
      tips.push("Editorial Contrast: Distinct hues kept wearable by neutral grounding pieces.");
    } else {
      harmonyType = "Mixed Hue Tension";
      score = 20;
    }
  } else {
    const uniqueHues = accents.map((a) => a.hue);
    const spread = Math.max(...uniqueHues.slice(1).map((h) => hueDistance(uniqueHues[0], h)));
    if (spread < 40) {
      harmonyType = "Layered Analogous Palette";
      score = 28;
      tips.push("Tonal Layering: Multiple pieces stay within one cohesive hue slice.");
    } else {
      harmonyType = "Busy Multi-Color";
      score = 12;
    }
  }

  // Multi-color pattern bridging
  const multiColorCount = extraColorsByItem.filter(([, ex]) => ex.length >= 1).length;
  let echoFound = false;
  for (const [mainMeta, extras] of extraColorsByItem) {
    for (const ex of extras) {
      for (const otherMain of infos) {
        if (otherMain.item_id === mainMeta.item_id && otherMain.item_name === mainMeta.item_name) continue;
        if (
          ex.color_name === otherMain.color_name ||
          (!ex.is_neutral && !otherMain.is_neutral && hueDistance(ex.hue, otherMain.hue) <= 22)
        ) {
          echoFound = true;
          score += 2;
          tips.push(
            `Color Echoing: Secondary ${ex.color_name} on ${mainMeta.item_name} bridges directly with ${otherMain.item_name}.`
          );
          break;
        }
      }
      if (echoFound) break;
    }
    if (echoFound) break;
  }

  if (multiColorCount === 1 && accents.length <= 1) {
    score += 1.5;
    if (!echoFound) {
      tips.push("Multi-Color Anchor: Solid companion pieces let your multi-color piece stand out cleanly.");
    }
  } else if (multiColorCount >= 2 && !echoFound) {
    score -= 2.5;
  }

  const undertones = new Set(infos.map((x) => x.undertone).filter((u) => u !== "neutral"));
  if (undertones.size === 1) {
    const [ut] = undertones;
    score += 2;
    tips.push(`Undertone Cohesion: Consistent ${ut} undertones unify the pieces.`);
  }

  const byCat = Object.fromEntries(items.map((it) => [it.category, it]));
  const topOrOuter = byCat.outerwear || byCat.tops || byCat.dresses;
  const shoes = byCat.shoes;
  if (topOrOuter && shoes) {
    const tInfo = nearestFashionColor(String(topOrOuter.primary_hex || "#3F3F46"));
    const sInfo = nearestFashionColor(String(shoes.primary_hex || "#3F3F46"));
    if (Math.abs(tInfo.lightness - sInfo.lightness) < 18 || tInfo.name === sInfo.name) {
      score += 2.5;
      tips.push("Sandwich Method: Top/outerwear echoes shoe tone, framing the outfit top-to-bottom.");
    }
  }

  if (contrastSpan >= 25 && items.length >= 2) score += 1.5;

  return {
    score: Math.round(Math.min(36, Math.max(0, score)) * 10) / 10,
    harmony_type: harmonyType,
    tips,
    colors: allSwatches.slice(0, 8),
  };
}
