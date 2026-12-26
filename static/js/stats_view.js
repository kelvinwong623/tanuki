/* Tanuki — Wardrobe analytics dashboard and wear-habits insights rendering. */

import {
  computeOutfitWearInsights,
  formatMonthLabel,
  formatReadableDate,
  todayPlainDateStr,
} from "../calendar_utils.js";
import {
  $,
  WARDROBE_PLACEHOLDER_IMG,
  esc,
  state,
  toDisplayTemp,
} from "./state.js";
import { nearestFashionColor, normalizeItemColors } from "./color_and_items.js";

/**
 * Computes and renders the full Wardrobe Analytics & Insights dashboard (counts, category mix, colors, brands, seasons, habits).
 * @returns {void}
 */
export function renderStats() {
  const root = $("#stats-content");
  if (!root) return;

  const items = state.wardrobe;
  const total = items.length;
  const activeYearMonth = todayPlainDateStr().slice(0, 7);
  const insights = computeOutfitWearInsights(
    state.calendarLogs,
    state.outfits,
    state.wardrobe,
    activeYearMonth
  );
  if (total === 0) {
    const habitsHtml = renderStatsHabitsHtml(activeYearMonth);
    root.innerHTML = `
      <div class="empty-state">
        <h3>No wardrobe data yet</h3>
        <p>Add clothing pieces or load the 13 starter pieces to unlock full closet analytics.</p>
        <div class="empty-actions">
          <button type="button" class="btn btn-primary" data-view-jump="upload">Scan Clothing Photos</button>
        </div>
      </div>
      ${state.calendarLogs.length ? habitsHtml : ""}
    `;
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
  const catCounts = { tops: 0, bottoms: 0, outerwear: 0, dresses: 0, shoes: 0, accessories: 0 };
  const subcatCounts = new Map();
  const seasonCounts = { spring: 0, summer: 0, fall: 0, winter: 0 };
  const weatherCounts = { waterproof: 0, "water-resistant": 0, insulated: 0, windproof: 0, breathable: 0 };
  const colorMap = new Map(); // name -> { count, hex, is_neutral }
  const undertoneCounts = { warm: 0, cool: 0, neutral: 0 };
  const formalityCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const fabricCounts = new Map();
  const brandCounts = new Map();
  let unbrandedCount = 0;

  let neutralMainCount = 0;
  let multiColorCount = 0;
  let totalWears = 0;
  let wornAtLeastOnce = 0;
  let minTempF = Infinity;
  let maxTempF = -Infinity;
  let formalitySum = 0;

  for (const item of items) {
    if (catCounts[item.category] !== undefined) catCounts[item.category] += 1;
    if (item.subcategory) {
      subcatCounts.set(item.subcategory, (subcatCounts.get(item.subcategory) || 0) + 1);
    }
    (item.seasons || []).forEach((s) => {
      if (seasonCounts[s] !== undefined) seasonCounts[s] += 1;
    });
    (item.weather_tags || []).forEach((w) => {
      if (weatherCounts[w] !== undefined) weatherCounts[w] += 1;
    });

    const colors = normalizeItemColors(item);
    if (colors.length > 1) multiColorCount += 1;
    const mainMeta = nearestFashionColor(colors[0].hex);
    if (mainMeta.is_neutral) neutralMainCount += 1;
    undertoneCounts[mainMeta.undertone || "neutral"] =
      (undertoneCounts[mainMeta.undertone || "neutral"] || 0) + 1;

    colors.forEach((c) => {
      const m = nearestFashionColor(c.hex);
      const prev = colorMap.get(c.name) || { name: c.name, hex: m.hex, count: 0, is_neutral: m.is_neutral };
      prev.count += 1;
      colorMap.set(c.name, prev);
    });

    const form = Math.max(1, Math.min(5, Number(item.formality) || 2));
    formalityCounts[form] += 1;
    formalitySum += form;

    const fab = (item.fabric || "Cotton").trim();
    if (fab) fabricCounts.set(fab, (fabricCounts.get(fab) || 0) + 1);

    const br = (item.brand || "").trim();
    if (br) brandCounts.set(br, (brandCounts.get(br) || 0) + 1);
    else unbrandedCount += 1;

    const wears = Number(item.wear_count) || 0;
    totalWears += wears;
    if (wears > 0) wornAtLeastOnce += 1;

    if (typeof item.temp_min_f === "number") minTempF = Math.min(minTempF, item.temp_min_f);
    if (typeof item.temp_max_f === "number") maxTempF = Math.max(maxTempF, item.temp_max_f);
  }

  const pct = (n) => Math.round((n / total) * 100);
  const neutralPct = pct(neutralMainCount);
  const accentPct = 100 - neutralPct;
  const utilizationPct = pct(wornAtLeastOnce);
  const avgFormality = (formalitySum / total).toFixed(1);
  const favOutfits = state.outfits.filter((o) => o.is_favorite).length;

  const topSubcats = Array.from(subcatCounts.entries()).sort((a, b) => b[1] - a[1]);
  const topColors = Array.from(colorMap.values()).sort((a, b) => b.count - a.count).slice(0, 8);
  const topFabrics = Array.from(fabricCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const topBrands = Array.from(brandCounts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const mostWorn = [...items].filter((i) => (i.wear_count || 0) > 0).sort((a, b) => b.wear_count - a.wear_count).slice(0, 3);
  const unworn = items.filter((i) => !(i.wear_count > 0)).slice(0, 4);

  // Automated Stylist Closet Audit & Gap Insights
  const auditNotes = [];
  const rainReady = weatherCounts.waterproof + weatherCounts["water-resistant"];
  if (rainReady === 0) {
    auditNotes.push({ good: false, text: "Rain Gap: You have 0 waterproof or water-resistant pieces tagged for wet weather." });
  } else {
    auditNotes.push({ good: true, text: `All-Weather Ready: ${rainReady} water-resistant/waterproof ${rainReady === 1 ? "piece" : "pieces"} and ${weatherCounts.insulated} insulated ${weatherCounts.insulated === 1 ? "layer" : "layers"}.` });
  }

  if (catCounts.shoes === 0) {
    auditNotes.push({ good: false, text: "Footwear Gap: Add at least 1–2 pairs of shoes so the Outfit Stylist can build head-to-toe looks." });
  }
  if (catCounts.tops > 0 && catCounts.bottoms > 0) {
    const possibleCombos = catCounts.tops * catCounts.bottoms * Math.max(1, catCounts.shoes);
    auditNotes.push({ good: true, text: `Outfit Multiplier: Your current separates unlock ${possibleCombos}+ core outfit combinations.` });
  }
  if (seasonCounts.winter === 0) {
    auditNotes.push({ good: false, text: "Winter Gap: 0 winter pieces cataloged — consider scanning coats, knitwear, or boots." });
  } else if (seasonCounts.summer === 0) {
    auditNotes.push({ good: false, text: "Summer Gap: 0 summer pieces cataloged — consider scanning breathable tees, linen, or shorts." });
  }
  if (neutralPct >= 60 && neutralPct <= 85) {
    auditNotes.push({ good: true, text: `Capsule Balance (${neutralPct}% Neutrals / ${accentPct}% Accents): Right in the sweet spot for effortless 60-30-10 color matching.` });
  } else if (neutralPct > 85) {
    auditNotes.push({ good: false, text: `Heavy Neutral Closet (${neutralPct}% Neutrals): Adding 1–2 accent pieces (e.g. burgundy, sage, cobalt) will create focal-point contrast.` });
  } else {
    auditNotes.push({ good: false, text: `Statement-Heavy Closet (${accentPct}% Accents): Adding crisp neutral anchors (ivory, charcoal, navy, denim) will make bold pieces easier to pair.` });
  }

  const formalityLabels = {
    1: "Lounge",
    2: "Casual",
    3: "Smart",
    4: "Business",
    5: "Formal",
  };
  const catColors = {
    tops: "#EA580C",
    bottoms: "#3B82F6",
    outerwear: "#15803D",
    dresses: "#A855F7",
    shoes: "#D97706",
    accessories: "#0D9488",
  };

  function buildDonutSvg(segments, centerValue, centerLabel) {
    const r = 56;
    const c = 2 * Math.PI * r;
    const sum = segments.reduce((acc, s) => acc + s.value, 0) || 1;
    let offset = 0;
    const circles = segments
      .filter((s) => s.value > 0)
      .map((s) => {
        const len = (s.value / sum) * c;
        const dash = `${len.toFixed(2)} ${(c - len).toFixed(2)}`;
        const seg = `<circle cx="90" cy="90" r="${r}" fill="none" stroke="${esc(s.color)}" stroke-width="22" stroke-dasharray="${dash}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 90 90)" />`;
        offset += len;
        return seg;
      })
      .join("");
    return `
      <svg class="stats-donut-svg" viewBox="0 0 180 180" role="img" aria-label="${esc(centerLabel)}">
        <circle cx="90" cy="90" r="${r}" fill="none" stroke="var(--surface-alt)" stroke-width="22" />
        ${circles}
        <text x="90" y="88" text-anchor="middle" class="stats-donut-center-num">${esc(String(centerValue))}</text>
        <text x="90" y="106" text-anchor="middle" class="stats-donut-center-lbl">${esc(centerLabel)}</text>
      </svg>
    `;
  }

  const catSegments = Object.entries(catLabels).map(([key, label]) => ({
    key,
    label,
    value: catCounts[key],
    color: catColors[key] || "#71717A",
  }));
  const maxSeasonCount = Math.max(1, ...Object.values(seasonCounts));
  const maxFormalityCount = Math.max(1, ...Object.values(formalityCounts));
  const utilSegments = [
    { label: "Worn", value: wornAtLeastOnce, color: "var(--sage)" },
    { label: "Unworn", value: Math.max(0, total - wornAtLeastOnce), color: "var(--border)" },
  ];

  const fp = insights.formalityProfile || {
    casual: { count: 0, pct: 0 },
    semi_formal: { count: 0, pct: 0 },
    formal: { count: 0, pct: 0 },
    dominant: "balanced",
    basis: "wardrobe",
  };
  const casualPct = Number(fp.casual?.pct || 0);
  const semiPct = Number(fp.semi_formal?.pct || 0);
  const formalPct = Number(fp.formal?.pct || 0);
  const dominantLabel =
    fp.dominant === "casual"
      ? "CASUAL"
      : fp.dominant === "semi_formal"
      ? "SMART CASUAL"
      : fp.dominant === "formal"
      ? "FORMAL"
      : "BALANCED";
  const basisLabel =
    fp.basis === "calendar_and_outfits"
      ? "Based on logged outfits"
      : "Based on wardrobe baseline";

  let styleTakeaway = "Log a few daily outfits to reveal your true style lean.";
  const totalFormCount = (fp.casual?.count || 0) + (fp.semi_formal?.count || 0) + (fp.formal?.count || 0);
  if (totalFormCount > 0) {
    const domMap = {
      casual: { label: "Casual", pct: casualPct },
      semi_formal: { label: "Semi-Formal", pct: semiPct },
      formal: { label: "Formal", pct: formalPct },
    };
    const dom = domMap[fp.dominant];
    const basisPhrase = fp.basis === "calendar_and_outfits" ? "of logged looks" : "of your wardrobe";
    if (dom) {
      styleTakeaway = `You lean ${dom.label} (${dom.pct}% ${basisPhrase}).`;
    } else {
      styleTakeaway = `Your style is balanced across formality levels (${casualPct}% Casual, ${semiPct}% Semi-Formal, ${formalPct}% Formal).`;
    }
  }

  const casualCount = Number(fp.casual?.count || 0);
  const semiCount = Number(fp.semi_formal?.count || 0);
  const formalCount = Number(fp.formal?.count || 0);
  const leanSegments = [
    { key: "casual", cls: "is-casual", label: "Casual", pct: casualPct, count: casualCount },
    { key: "semi_formal", cls: "is-semi", label: "Semi-Formal", pct: semiPct, count: semiCount },
    { key: "formal", cls: "is-formal", label: "Formal", pct: formalPct, count: formalCount },
  ];
  const activeLeanSegments = leanSegments.filter((seg) => seg.pct > 0);
  const leanBarInnerHtml = activeLeanSegments.length
    ? activeLeanSegments
        .map(
          (seg) =>
            `<div class="stats-lean-seg ${seg.cls}" style="flex:${seg.pct} 0 0" title="${esc(seg.label)}: ${seg.pct}% (${seg.count})"></div>`
        )
        .join("")
    : `<div class="stats-lean-empty">No formality data yet</div>`;

  const wardrobeById = new Map(state.wardrobe.map((i) => [i.id, i]));
  const allFavorites = Array.isArray(insights.favoriteOutfits) ? insights.favoriteOutfits : [];
  const topFavorites = allFavorites.slice(0, 6);
  const rawGoToColors = Array.isArray(insights.goToColors) ? insights.goToColors : [];
  const heroColorBlocks = (
    rawGoToColors.length
      ? rawGoToColors.slice(0, 6).map((c) => ({
          name: c.name || "Color",
          hex: c.hex || "#3F3F46",
          pct: Number(c.pct || 0),
        }))
      : topColors.slice(0, 6).map((c) => ({
          name: c.name || "Color",
          hex: c.hex || "#3F3F46",
          pct: Math.round((c.count / total) * 100),
        }))
  );

  const favGridHtml = topFavorites.length
    ? `<div class="stats-fav-grid">
        ${topFavorites
          .map((fav) => {
            const thumbs = (fav.itemIds || [])
              .map((id) => wardrobeById.get(id))
              .filter(Boolean)
              .slice(0, 3);
            const lastStr = fav.lastDate ? formatReadableDate(fav.lastDate) : "";
            return `
              <article class="stats-fav-card">
                <div class="stats-fav-trio">
                  ${
                    thumbs.length
                      ? thumbs
                          .map(
                            (it) =>
                              `<div class="stats-fav-tile"><img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" /></div>`
                          )
                          .join("")
                      : `<div class="stats-fav-tile is-empty"></div>`
                  }
                </div>
                <strong class="stats-fav-name">${esc(fav.name || "Outfit")}</strong>
                <span class="stats-fav-sub">Logged ${Number(fav.count || 0)}×${fav.formalityLabel ? ` · ${esc(fav.formalityLabel)}` : ""}${lastStr ? ` · Last: ${esc(lastStr)}` : ""}</span>
                <button type="button" class="stats-link-btn" data-stat-log-favorite-key="${esc(fav.key || "")}">Log Again</button>
              </article>
            `;
          })
          .join("")}
      </div>`
    : `<p class="stats-empty-inline">No repeated outfits logged yet. Click <strong>Log</strong> on any outfit or open the Outfit Calendar to track your rotation.</p>`;

  const top3Brands = topBrands.slice(0, 3);
  const otherBrandsCount = topBrands.slice(3).reduce((acc, [, cnt]) => acc + cnt, 0) + unbrandedCount;
  const brandSegPalette = [
    "var(--brand-seg-0, #18181B)",
    "var(--brand-seg-1, #4B5563)",
    "var(--brand-seg-2, #8B939E)",
    "var(--brand-seg-3, #D4D4D8)",
  ];
  const brandStripSegments = [
    ...top3Brands.map(([brand, cnt], idx) => ({
      brand,
      label: brand,
      cnt,
      pct: Math.round((cnt / total) * 100),
      color: brandSegPalette[idx] || "var(--brand-seg-1, #4B5563)",
      clickable: true,
    })),
    ...(otherBrandsCount > 0
      ? [
          {
            brand: "",
            label: "Other / Unbranded",
            cnt: otherBrandsCount,
            pct: Math.round((otherBrandsCount / total) * 100),
            color: brandSegPalette[3],
            clickable: false,
          },
        ]
      : []),
  ].filter((seg) => seg.cnt > 0);

  const activeCapsuleSegs = [
    { cls: "capsule-seg-neutral", label: "Neutrals", pct: neutralPct },
    { cls: "capsule-seg-accent", label: "Accents", pct: accentPct },
  ].filter((seg) => seg.pct > 0);

  const activeMonthLabel = formatMonthLabel(
    Number(activeYearMonth.slice(0, 4)),
    Number(activeYearMonth.slice(5, 7))
  );

  root.innerHTML = `
    <div class="stats-overview-group">
      <div class="stats-kpi-strip">
        <div class="stats-kpi-cell">
          <strong class="stats-kpi-value">${total}</strong>
          <span class="stats-kpi-label">TOTAL PIECES</span>
        </div>
        <div class="stats-kpi-cell">
          <strong class="stats-kpi-value">${totalWears}</strong>
          <span class="stats-kpi-label">TOTAL WEARS</span>
        </div>
        <div class="stats-kpi-cell">
          <strong class="stats-kpi-value">${utilizationPct}%</strong>
          <span class="stats-kpi-label">CLOSET UTILIZED</span>
        </div>
        <div class="stats-kpi-cell">
          <strong class="stats-kpi-value is-label">${esc(dominantLabel)}</strong>
          <span class="stats-kpi-label">STYLE LEAN</span>
        </div>
      </div>

      <div class="stats-activity-strip" aria-label="Calendar activity summary">
        <div class="stats-activity-cell">
          <span class="stats-activity-label">LOGGED OUTFITS</span>
          <strong class="stats-activity-value">${Number(insights.totalLogs || 0)}</strong>
          <span class="stats-activity-sub">${insights.mostRepeatedOutfit ? `Top: ${esc(insights.mostRepeatedOutfit.name)} (${insights.mostRepeatedOutfit.count}×)` : "Start logging daily looks"}</span>
        </div>
        <div class="stats-activity-cell">
          <span class="stats-activity-label">THIS MONTH</span>
          <strong class="stats-activity-value">${Number(insights.activeMonthLogs || 0)}</strong>
          <span class="stats-activity-sub">${Number(insights.calendarCoveragePct || 0)}% of ${esc(activeMonthLabel)} logged</span>
        </div>
        <div class="stats-activity-cell">
          <span class="stats-activity-label">UNIQUE OUTFITS</span>
          <strong class="stats-activity-value">${Number(insights.uniqueOutfitsLogged || 0)}</strong>
          <span class="stats-activity-sub">${insights.unmatchedDetectedCount ? `${insights.unmatchedDetectedCount} unmatched item${insights.unmatchedDetectedCount === 1 ? "" : "s"} spotted` : "All matched pieces tracked"}</span>
        </div>
      </div>
    </div>

    <div class="stats-spotlight-grid">
      <div class="stats-spotlight-col">
        <div class="stats-spotlight-head">
          <h3 class="stats-eyebrow">STYLE LEAN</h3>
          <span class="stats-basis-note">${esc(basisLabel)}</span>
        </div>
        <div class="stats-lean-bar" role="img" aria-label="Casual ${casualPct}%, Semi-Formal ${semiPct}%, Formal ${formalPct}%">
          ${leanBarInnerHtml}
        </div>
        <div class="stats-lean-legend">
          ${leanSegments
            .map(
              (seg) =>
                `<span class="stats-lean-legend-item"><span class="stats-lean-dot ${seg.cls}" aria-hidden="true"></span>${esc(seg.label)} <strong>${seg.pct}%</strong> <span class="stats-lean-count">(${seg.count})</span></span>`
            )
            .join("")}
        </div>
        <p class="stats-lean-takeaway">${esc(styleTakeaway)}</p>
      </div>

      <div class="stats-spotlight-col">
        <h3 class="stats-eyebrow">GO-TO COLORS</h3>
        <div class="stats-color-blocks">
          ${heroColorBlocks
            .map(
              (c) => `
                <div class="stats-color-block">
                  <span class="stats-color-swatch" style="background:${esc(c.hex)}"></span>
                  <div class="stats-color-label">
                    <strong>${esc(c.name)}</strong>
                    <span>${Number(c.pct || 0)}%</span>
                  </div>
                </div>
              `
            )
            .join("")}
        </div>
      </div>
    </div>

    <section class="stats-section stats-fav-section" aria-label="Favorite outfits">
      <div class="stats-section-head">
        <h3 class="stats-eyebrow">FAVORITE OUTFITS</h3>
        <button type="button" class="stats-link-btn" data-view-jump="calendar">Open Outfit Calendar →</button>
      </div>
      ${favGridHtml}
    </section>

    <section class="stats-section" aria-label="Closet breakdown">
      <div class="stats-section-head">
        <h3 class="stats-eyebrow">CLOSET BREAKDOWN</h3>
        <span class="stats-section-meta">${total} ${total === 1 ? "piece" : "pieces"} · ${state.outfits.length} saved (${favOutfits} ★)</span>
      </div>
      <div class="stats-grid-2">
        <!-- Category Donut Chart & Subcategories -->
        <div class="stats-card">
          <div class="stats-card-head">
            <h3>By Category &amp; Subcategory</h3>
            <p class="stats-card-sub">Click any category or subcategory to filter your closet.</p>
          </div>
          <div class="stats-donut-wrap">
            ${buildDonutSvg(catSegments, total, "Pieces")}
            <div class="stats-legend-list">
              ${catSegments
                .map((seg) => {
                  const wPct = pct(seg.value);
                  return `
                    <div class="stats-legend-row clickable" data-stat-jump-cat="${seg.key}">
                      <span><span class="stats-legend-dot" style="background:${seg.color}"></span>${esc(seg.label)}</span>
                      <strong>${seg.value} <span class="muted">(${wPct}%)</span></strong>
                    </div>
                  `;
                })
                .join("")}
            </div>
          </div>
          <div class="stat-pill-grid">
            ${topSubcats
              .slice(0, 10)
              .map(
                ([sc, cnt]) =>
                  `<button type="button" class="stat-pill clickable" data-stat-jump-subcat="${esc(sc)}">${esc(sc)} · <strong>${cnt}</strong></button>`
              )
              .join("")}
          </div>
        </div>

        <!-- Seasonal Column Graph & Weather Readiness -->
        <div class="stats-card">
          <div class="stats-card-head">
            <h3>Seasonal &amp; Weather Coverage</h3>
            <p class="stats-card-sub">
              Temp span: <strong>${minTempF <= maxTempF ? `${toDisplayTemp(minTempF)} to ${toDisplayTemp(maxTempF)}` : "N/A"}</strong>. Click a season bar to filter.
            </p>
          </div>
          <div class="stats-col-chart">
            ${[
              ["spring", "Spring"],
              ["summer", "Summer"],
              ["fall", "Fall"],
              ["winter", "Winter"],
            ]
              .map(([sKey, sLabel]) => {
                const c = seasonCounts[sKey];
                const hPct = Math.round((c / maxSeasonCount) * 100);
                return `
                  <div class="stats-col-item clickable" data-stat-jump-season="${sKey}">
                    <span class="stats-col-val">${c}</span>
                    <div class="stats-col-track">
                      <div class="stats-col-bar sage-fill" style="height:${c > 0 ? Math.max(8, hPct) : 0}%"></div>
                    </div>
                    <span class="stats-col-lbl">${sLabel}</span>
                  </div>
                `;
              })
              .join("")}
          </div>
          <div class="stat-pill-grid">
            <span class="stat-pill">Breathable: <strong>${weatherCounts.breathable}</strong></span>
            <span class="stat-pill">Insulated: <strong>${weatherCounts.insulated}</strong></span>
            <span class="stat-pill">Windproof: <strong>${weatherCounts.windproof}</strong></span>
            <span class="stat-pill">Waterproof / Resistant: <strong>${rainReady}</strong></span>
          </div>
        </div>

        <!-- Color Palette & Capsule Ratio -->
        <div class="stats-card">
          <div class="stats-card-head">
            <h3>Color Palette &amp; Capsule Ratio</h3>
            <p class="stats-card-sub">
              Undertones: ${undertoneCounts.warm} Warm, ${undertoneCounts.cool} Cool, ${undertoneCounts.neutral} Pure Neutral · ${multiColorCount} multi-color
            </p>
          </div>
          <div class="capsule-stacked-bar" role="img" aria-label="Neutrals ${neutralPct}%, Accents ${accentPct}%">
            ${activeCapsuleSegs
              .map(
                (seg) =>
                  `<div class="${seg.cls}" style="flex:${seg.pct} 0 0" title="${esc(seg.label)}: ${seg.pct}%"></div>`
              )
              .join("")}
          </div>
          <div class="stats-capsule-legend">
            <span class="stats-capsule-legend-item"><span class="stats-capsule-dot is-neutral" aria-hidden="true"></span>Neutrals <strong>${neutralPct}%</strong></span>
            <span class="stats-capsule-legend-item"><span class="stats-capsule-dot is-accent" aria-hidden="true"></span>Accents <strong>${accentPct}%</strong></span>
          </div>
          <div class="stat-bar-list">
            ${topColors
              .map((c) => {
                const wPct = Math.min(100, Math.round((c.count / total) * 100));
                return `
                  <div class="stat-bar-row">
                    <div class="stat-bar-top">
                      <span class="stat-bar-label">
                        <span class="swatch-mini" style="background:${esc(c.hex)}"></span>
                        ${esc(c.name)}
                      </span>
                      <span class="stat-bar-count">${c.count} ${c.count === 1 ? "piece" : "pieces"}</span>
                    </div>
                    <div class="stat-bar-track">
                      <div class="stat-bar-fill neutral-fill" style="width:${wPct}%;background:${esc(c.hex === "#FAFAFA" || c.hex === "#F5F0E6" ? "#A8A29E" : c.hex)}"></div>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>

        <!-- Formality Column Graph & Materials -->
        <div class="stats-card">
          <div class="stats-card-head">
            <h3>Formality Spectrum &amp; Materials</h3>
            <p class="stats-card-sub">Average closet formality: <strong>${avgFormality} / 5</strong></p>
          </div>
          <div class="stats-col-chart">
            ${[1, 2, 3, 4, 5]
              .map((lvl) => {
                const c = formalityCounts[lvl];
                const hPct = Math.round((c / maxFormalityCount) * 100);
                const tierCls = lvl <= 2 ? "is-casual" : lvl === 3 ? "is-semi" : "is-formal";
                return `
                  <div class="stats-col-item">
                    <span class="stats-col-val">${c}</span>
                    <div class="stats-col-track">
                      <div class="stats-col-bar ${tierCls}" style="height:${c > 0 ? Math.max(8, hPct) : 0}%"></div>
                    </div>
                    <span class="stats-col-lbl">${lvl}·${formalityLabels[lvl]}</span>
                  </div>
                `;
              })
              .join("")}
          </div>
          <div class="stat-pill-grid">
            ${topFabrics.map(([fab, cnt]) => `<span class="stat-pill">${esc(fab)} · <strong>${cnt}</strong></span>`).join("")}
          </div>
        </div>
      </div>
    </section>

    <section class="stats-section stats-brand-strip-section" aria-label="Brand breakdown">
      <div class="stats-section-head">
        <h3 class="stats-eyebrow">BRAND BREAKDOWN</h3>
        <span class="stats-section-meta">
          ${topBrands.length ? `${topBrands.length} ${topBrands.length === 1 ? "brand" : "brands"} tagged${unbrandedCount ? ` · ${unbrandedCount} unbranded` : ""} · Click any brand to filter` : "No brands tagged yet"}
        </span>
      </div>
      <div class="stats-brand-card">
        <div class="stats-brand-bar" role="img" aria-label="Top brands distribution">
          ${brandStripSegments
            .map(
              (seg) =>
                `<div class="stats-brand-seg" style="flex:${seg.cnt} 0 0;background:${seg.color}" title="${esc(seg.label)}: ${seg.cnt} (${seg.pct}%)"></div>`
            )
            .join("")}
        </div>
        <div class="stats-brand-legend">
          ${brandStripSegments
            .map((seg) =>
              seg.clickable
                ? `<button type="button" class="stats-brand-legend-item clickable" data-stat-jump-brand="${esc(seg.brand)}"><span class="stats-legend-dot" style="background:${seg.color}"></span>${esc(seg.label)} <strong>${seg.cnt}</strong> (${seg.pct}%)</button>`
                : `<span class="stats-brand-legend-item"><span class="stats-legend-dot" style="background:${seg.color}"></span>${esc(seg.label)} <strong>${seg.cnt}</strong> (${seg.pct}%)</span>`
            )
            .join("")}
        </div>
        ${
          topBrands.length
            ? `<div class="stats-brand-list">
                ${topBrands
                  .map(([brand, cnt]) => {
                    const wPct = Math.min(100, Math.round((cnt / total) * 100));
                    return `
                      <div class="stat-bar-row clickable" data-stat-jump-brand="${esc(brand)}" title="View ${esc(brand)} pieces in Wardrobe">
                        <div class="stat-bar-top">
                          <span class="stat-bar-label"><strong>${esc(brand)}</strong></span>
                          <span class="stat-bar-count">${cnt} ${cnt === 1 ? "piece" : "pieces"} (${wPct}%)</span>
                        </div>
                        <div class="stat-bar-track">
                          <div class="stat-bar-fill" style="width:${wPct}%"></div>
                        </div>
                      </div>
                    `;
                  })
                  .join("")}
              </div>`
            : `<p class="stats-empty-inline" style="margin-top:14px;">Add a Brand when scanning or editing pieces to unlock full brand distribution.</p>`
        }
      </div>
    </section>

    <section class="stats-section stats-bottom-section" aria-label="Wear rotation and closet audit">
      <div class="stats-section-head">
        <h3 class="stats-eyebrow">ROTATION &amp; CLOSET AUDIT</h3>
        <span class="stats-section-meta">${wornAtLeastOnce} of ${total} pieces worn</span>
      </div>
      <div class="stats-grid-2">
        <!-- Wear Rotation Donut + Most/Unworn -->
        <div class="stats-card">
          <div class="stats-card-head">
            <h3>Wear Rotation</h3>
            <p class="stats-card-sub">${wornAtLeastOnce} of ${total} pieces logged worn at least once.</p>
          </div>
          <div class="stats-donut-wrap">
            ${buildDonutSvg(utilSegments, `${utilizationPct}%`, "Utilized")}
            <div class="stats-legend-list">
              <div class="stats-legend-row">
                <span><span class="stats-legend-dot" style="background:var(--sage)"></span>Worn (1+ times)</span>
                <strong>${wornAtLeastOnce}</strong>
              </div>
              <div class="stats-legend-row">
                <span><span class="stats-legend-dot" style="background:var(--border)"></span>Unworn yet</span>
                <strong>${Math.max(0, total - wornAtLeastOnce)}</strong>
              </div>
            </div>
          </div>
          ${
            mostWorn.length
              ? `<div class="stats-wear-group">
                  <span class="stats-wear-group-label">MOST WORN</span>
                  <div class="wear-mini-list">
                    ${mostWorn
                      .map(
                        (it) => `
                      <div class="wear-mini-item" data-stat-open-item="${esc(it.id)}">
                        <img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" />
                        <div class="wear-mini-meta">
                          <strong>${esc(it.name)}</strong>
                          <span>${it.wear_count}× worn</span>
                        </div>
                      </div>`
                      )
                      .join("")}
                  </div>
                </div>`
              : ""
          }
          ${
            unworn.length
              ? `<div class="stats-wear-group">
                  <span class="stats-wear-group-label">UNWORN (0×)</span>
                  <div class="wear-mini-list">
                    ${unworn
                      .map(
                        (it) => `
                      <div class="wear-mini-item" data-stat-open-item="${esc(it.id)}">
                        <img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" />
                        <div class="wear-mini-meta">
                          <strong>${esc(it.name)}</strong>
                          <span>Try anchoring an outfit around this piece</span>
                        </div>
                      </div>`
                      )
                      .join("")}
                  </div>
                </div>`
              : `<p class="stats-empty-inline">Every piece in your closet has been worn at least once!</p>`
          }
        </div>

        <!-- Stylist Closet Audit -->
        <div class="stats-card">
          <div class="stats-card-head">
            <h3>Stylist Closet Audit</h3>
            <p class="stats-card-sub">Automated checks on versatility, weather readiness, and color balance.</p>
          </div>
          <ul class="audit-list">
            ${auditNotes
              .map(
                (n) =>
                  `<li class="audit-item ${n.good ? "good" : "is-gap"}"><span class="audit-badge" aria-hidden="true">${n.good ? "✓" : "!"}</span><span>${esc(n.text)}</span></li>`
              )
              .join("")}
          </ul>
        </div>
      </div>
    </section>
  `;
}

/**
 * Builds the HTML markup for the Outfit Calendar wear-habits, streaks, formality split, and favorite outfits insights block.
 * @param {string} activeYearMonth - Active `YYYY-MM` month key used for monthly wear statistics.
 * @returns {string} HTML markup for the wear-habits analytics section.
 */
export function renderStatsHabitsHtml(activeYearMonth) {
  const insights = computeOutfitWearInsights(
    state.calendarLogs,
    state.outfits,
    state.wardrobe,
    activeYearMonth
  );
  const fp = insights.formalityProfile || {
    casual: { count: 0, pct: 0 },
    semi_formal: { count: 0, pct: 0 },
    formal: { count: 0, pct: 0 },
    dominant: "balanced",
    basis: "wardrobe",
  };
  const casualPct = Number(fp.casual?.pct || 0);
  const semiPct = Number(fp.semi_formal?.pct || 0);
  const formalPct = Number(fp.formal?.pct || 0);
  const basisLabel =
    fp.basis === "calendar_and_outfits"
      ? "Based on logged outfits"
      : "Based on wardrobe baseline";

  let styleTakeaway = "Log a few daily outfits to reveal your true style lean.";
  const totalFormCount = (fp.casual?.count || 0) + (fp.semi_formal?.count || 0) + (fp.formal?.count || 0);
  if (totalFormCount > 0) {
    const domMap = {
      casual: { label: "Casual", pct: casualPct },
      semi_formal: { label: "Semi-Formal", pct: semiPct },
      formal: { label: "Formal", pct: formalPct },
    };
    const dom = domMap[fp.dominant];
    const basisPhrase = fp.basis === "calendar_and_outfits" ? "of logged looks" : "of your wardrobe";
    if (dom) {
      styleTakeaway = `You lean ${dom.label} (${dom.pct}% ${basisPhrase}).`;
    } else {
      styleTakeaway = `Your style is balanced across formality levels (${casualPct}% Casual, ${semiPct}% Semi-Formal, ${formalPct}% Formal).`;
    }
  }

  const byId = new Map(state.wardrobe.map((i) => [i.id, i]));
  const favorites = Array.isArray(insights.favoriteOutfits) ? insights.favoriteOutfits.slice(0, 5) : [];
  const goToColors = Array.isArray(insights.goToColors) ? insights.goToColors.slice(0, 6) : [];
  const maxColorPct = Math.max(1, ...goToColors.map((c) => Number(c.pct || 0)));

  const favRowsHtml = favorites.length
    ? favorites
        .map((fav) => {
          const thumbs = (fav.itemIds || [])
            .map((id) => byId.get(id))
            .filter(Boolean)
            .slice(0, 4);
          const lastStr = fav.lastDate ? formatReadableDate(fav.lastDate) : "";
          return `
            <div class="stats-fav-row">
              <div class="stats-fav-main">
                ${
                  thumbs.length
                    ? `<div class="stats-fav-thumbs">${thumbs
                        .map((it) => `<img src="${esc(it.image_data || WARDROBE_PLACEHOLDER_IMG)}" alt="${esc(it.name)}" />`)
                        .join("")}</div>`
                    : ""
                }
                <div class="stats-fav-meta">
                  <strong>${esc(fav.name || "Outfit")}</strong>
                  <span>${Number(fav.count || 0)}× logged${fav.formalityLabel ? ` · ${esc(fav.formalityLabel)}` : ""}${lastStr ? ` · Last: ${esc(lastStr)}` : ""}</span>
                </div>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" data-stat-log-favorite-key="${esc(fav.key || "")}">Log Again</button>
            </div>
          `;
        })
        .join("")
    : `<p class="muted" style="margin:0;font-size:0.86rem;">No repeated outfits logged yet. Click <strong>📅 Log</strong> on any outfit or open the Outfit Calendar to track your rotation.</p>`;

  const colorRowsHtml = goToColors.length
    ? goToColors
        .map((c) => {
          const wPct = Math.min(100, Math.round((Number(c.pct || 0) / maxColorPct) * 100));
          const safeHex = c.hex === "#FAFAFA" || c.hex === "#F5F0E6" ? "#A8A29E" : c.hex || "#3F3F46";
          return `
            <div class="stat-bar-row">
              <div class="stat-bar-top">
                <span class="stat-bar-label">
                  <span class="swatch-mini" style="background:${esc(c.hex || "#3F3F46")}"></span>
                  ${esc(c.name || "Color")}
                </span>
                <span class="stat-bar-count">${Number(c.count || 0)}× · ${Number(c.pct || 0)}%</span>
              </div>
              <div class="stat-bar-track">
                <div class="stat-bar-fill neutral-fill" style="width:${wPct}%;background:${esc(safeHex)}"></div>
              </div>
            </div>
          `;
        })
        .join("")
    : `<p class="muted" style="margin:0;font-size:0.86rem;">Log outfits to see your most-worn outfit color palette.</p>`;

  return `
    <section class="stats-habits-section" aria-label="Outfit and style habits">
      <div class="stats-habits-head">
        <div>
          <h3>Outfit &amp; Style Habits</h3>
          <p>Patterns from your Outfit Calendar and favorite repeats.</p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-view-jump="calendar">Open Outfit Calendar →</button>
      </div>

      <div class="stats-habits-kpi-grid">
        <div class="kpi-card">
          <span class="kpi-label">Logged Outfits</span>
          <strong class="kpi-value">${Number(insights.totalLogs || 0)}</strong>
          <span class="kpi-sub">${insights.mostRepeatedOutfit ? `Top: ${esc(insights.mostRepeatedOutfit.name)} (${insights.mostRepeatedOutfit.count}×)` : "Start logging daily looks"}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">This Month</span>
          <strong class="kpi-value">${Number(insights.activeMonthLogs || 0)}</strong>
          <span class="kpi-sub">${Number(insights.calendarCoveragePct || 0)}% of ${esc(formatMonthLabel(Number(activeYearMonth.slice(0, 4)), Number(activeYearMonth.slice(5, 7))))} logged</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Unique Outfits</span>
          <strong class="kpi-value">${Number(insights.uniqueOutfitsLogged || 0)}</strong>
          <span class="kpi-sub">${insights.unmatchedDetectedCount ? `${insights.unmatchedDetectedCount} unmatched item${insights.unmatchedDetectedCount === 1 ? "" : "s"} spotted` : "All matched pieces tracked"}</span>
        </div>
      </div>

      <div class="stats-grid-2">
        <div class="card stats-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <h3>Style Lean (Formality Preference)</h3>
            <span class="source-pill">${esc(basisLabel)}</span>
          </div>
          <div class="stats-habits-bar" role="img" aria-label="Casual ${casualPct}%, Semi-Formal ${semiPct}%, Formal ${formalPct}%">
            <div class="stats-habits-seg is-casual" style="width:${casualPct}%"></div>
            <div class="stats-habits-seg is-semi" style="width:${semiPct}%"></div>
            <div class="stats-habits-seg is-formal" style="width:${formalPct}%"></div>
          </div>
          <div class="stats-habits-legend">
            <div class="stats-habits-legend-item">
              <span class="stats-habits-legend-label"><span class="stats-habits-legend-dot is-casual"></span>Casual</span>
              <strong>${casualPct}% <span class="muted">(${fp.casual?.count || 0})</span></strong>
            </div>
            <div class="stats-habits-legend-item">
              <span class="stats-habits-legend-label"><span class="stats-habits-legend-dot is-semi"></span>Semi-Formal</span>
              <strong>${semiPct}% <span class="muted">(${fp.semi_formal?.count || 0})</span></strong>
            </div>
            <div class="stats-habits-legend-item">
              <span class="stats-habits-legend-label"><span class="stats-habits-legend-dot is-formal"></span>Formal</span>
              <strong>${formalPct}% <span class="muted">(${fp.formal?.count || 0})</span></strong>
            </div>
          </div>
          <p class="stats-habits-takeaway">${esc(styleTakeaway)}</p>
        </div>

        <div class="card stats-card">
          <h3>Go-To Outfit Colors</h3>
          <p class="stats-card-sub">Top colors appearing across your logged outfits.</p>
          <div class="stats-goto-colors">${colorRowsHtml}</div>
        </div>
      </div>

      <div class="card stats-card">
        <h3>Favorite / Most-Repeated Outfits</h3>
        <p class="stats-card-sub">Your most frequently worn combinations from the calendar.</p>
        <div class="stats-favorites-list">${favRowsHtml}</div>
      </div>
    </section>
  `;
}
