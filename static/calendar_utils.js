/* Pure location-agnostic calendar dates & outfit wear insights (zero DOM/window dependencies) */

const PLAIN_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const YEAR_MONTH_RE = /^(\d{4})-(\d{2})$/;
const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const FORMALITY_LABELS = {
  casual: "Casual",
  semi_formal: "Semi-Formal",
  formal: "Formal",
};

function getTemporal() {
  return globalThis.Temporal || null;
}

function makeLocalDate(year, month, day) {
  const d = new Date(0);
  d.setHours(0, 0, 0, 0);
  d.setFullYear(year, month - 1, day);
  return d;
}

function getWeekdaySundayZero(year, month, day) {
  const Temporal = getTemporal();
  if (typeof Temporal?.PlainDate?.from === "function") {
    const pd = Temporal.PlainDate.from(
      { year, month, day, calendar: "iso8601" },
      { overflow: "reject" }
    );
    return pd.dayOfWeek % 7;
  }
  return makeLocalDate(year, month, day).getDay();
}

export function formatPlainDate(year, month, day) {
  const y = Math.trunc(Number(year));
  const m = Math.trunc(Number(month));
  const d = Math.trunc(Number(day));
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function todayPlainDateStr(nowDate) {
  if (nowDate === undefined) {
    const Temporal = getTemporal();
    if (typeof Temporal?.Now?.plainDateISO === "function") {
      return Temporal.Now.plainDateISO().toString();
    }
    const localNow = new Date();
    return formatPlainDate(localNow.getFullYear(), localNow.getMonth() + 1, localNow.getDate());
  }
  const d = nowDate instanceof Date ? nowDate : new Date(nowDate);
  if (Number.isNaN(d.getTime())) {
    const fallback = new Date();
    return formatPlainDate(fallback.getFullYear(), fallback.getMonth() + 1, fallback.getDate());
  }
  return formatPlainDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

export function parsePlainDate(dateStr) {
  if (typeof dateStr !== "string") return null;
  const match = PLAIN_DATE_RE.exec(dateStr.trim());
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const Temporal = getTemporal();
  if (typeof Temporal?.PlainDate?.from === "function") {
    try {
      const pd = Temporal.PlainDate.from(
        { year, month, day, calendar: "iso8601" },
        { overflow: "reject" }
      );
      return { year: pd.year, month: pd.month, day: pd.day };
    } catch {
      return null;
    }
  }

  const d = makeLocalDate(year, month, day);
  if (d.getFullYear() !== year || d.getMonth() + 1 !== month || d.getDate() !== day) {
    return null;
  }
  return { year, month, day };
}

export function comparePlainDates(a, b) {
  const pa = parsePlainDate(a);
  const pb = parsePlainDate(b);
  if (pa && pb) {
    const Temporal = getTemporal();
    if (typeof Temporal?.PlainDate?.compare === "function") {
      const ta = Temporal.PlainDate.from({ ...pa, calendar: "iso8601" }, { overflow: "reject" });
      const tb = Temporal.PlainDate.from({ ...pb, calendar: "iso8601" }, { overflow: "reject" });
      return Math.sign(Temporal.PlainDate.compare(ta, tb));
    }
    if (pa.year !== pb.year) return pa.year < pb.year ? -1 : 1;
    if (pa.month !== pb.month) return pa.month < pb.month ? -1 : 1;
    if (pa.day !== pb.day) return pa.day < pb.day ? -1 : 1;
    return 0;
  }
  const sa = String(a ?? "").trim();
  const sb = String(b ?? "").trim();
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

export function shiftYearMonth(year, month, deltaMonths) {
  const y = Math.trunc(Number(year));
  const m = Math.trunc(Number(month));
  const delta = Math.trunc(Number(deltaMonths) || 0);

  const Temporal = getTemporal();
  if (typeof Temporal?.PlainYearMonth?.from === "function") {
    try {
      const ym = Temporal.PlainYearMonth.from(
        { year: y, month: m, calendar: "iso8601" },
        { overflow: "reject" }
      );
      const shifted = delta >= 0 ? ym.add({ months: delta }) : ym.subtract({ months: -delta });
      return { year: shifted.year, month: shifted.month };
    } catch {
      // Fall back to integer arithmetic if inputs require normalization.
    }
  }

  const totalMonths = y * 12 + (m - 1) + delta;
  return {
    year: Math.floor(totalMonths / 12),
    month: (((totalMonths % 12) + 12) % 12) + 1,
  };
}

export function daysInYearMonth(year, month) {
  const y = Math.trunc(Number(year));
  const m = Math.trunc(Number(month));
  const Temporal = getTemporal();
  if (typeof Temporal?.PlainYearMonth?.from === "function") {
    try {
      return Temporal.PlainYearMonth.from(
        { year: y, month: m, calendar: "iso8601" },
        { overflow: "reject" }
      ).daysInMonth;
    } catch {
      // Fall back to local Date calculation.
    }
  }
  return makeLocalDate(y, m + 1, 0).getDate();
}

export function formatMonthLabel(year, month) {
  const y = Math.trunc(Number(year));
  const m = Math.trunc(Number(month));
  const name = MONTH_NAMES[m - 1];
  if (!name || !Number.isFinite(y)) return "";
  return `${name} ${y}`;
}

export function formatReadableDate(dateStr) {
  const parsed = parsePlainDate(dateStr);
  if (!parsed) return dateStr;
  const weekday = WEEKDAYS_SHORT[getWeekdaySundayZero(parsed.year, parsed.month, parsed.day)];
  const monthShort = MONTHS_SHORT[parsed.month - 1];
  return `${weekday}, ${monthShort} ${parsed.day}, ${parsed.year}`;
}

export function buildMonthGrid(year, month, todayStr = todayPlainDateStr()) {
  const y = Math.trunc(Number(year));
  const m = Math.trunc(Number(month));
  const startWeekday = getWeekdaySundayZero(y, m, 1);
  const daysInMonth = daysInYearMonth(y, m);
  const totalCells = startWeekday + daysInMonth <= 35 ? 35 : 42;

  const prevYM = shiftYearMonth(y, m, -1);
  const prevDays = daysInYearMonth(prevYM.year, prevYM.month);
  const nextYM = shiftYearMonth(y, m, 1);

  const cells = [];

  for (let i = 0; i < startWeekday; i += 1) {
    const day = prevDays - startWeekday + 1 + i;
    const dateStr = formatPlainDate(prevYM.year, prevYM.month, day);
    cells.push({ dateStr, day, inMonth: false, isToday: dateStr === todayStr });
  }

  for (let day = 1; day <= daysInMonth; day += 1) {
    const dateStr = formatPlainDate(y, m, day);
    cells.push({ dateStr, day, inMonth: true, isToday: dateStr === todayStr });
  }

  const trailingCount = totalCells - cells.length;
  for (let day = 1; day <= trailingCount; day += 1) {
    const dateStr = formatPlainDate(nextYM.year, nextYM.month, day);
    cells.push({ dateStr, day, inMonth: false, isToday: dateStr === todayStr });
  }

  return cells;
}

/* ---------- OUTFIT WEAR INSIGHTS ---------- */

function uniqueStringIds(values) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const out = [];
  for (const val of values) {
    if (val === null || val === undefined) continue;
    const s = String(val).trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function itemIdsSignature(itemIds) {
  if (!itemIds.length) return "";
  return [...itemIds].sort().join("|");
}

function normalizeHex(hex) {
  if (typeof hex !== "string") return "";
  const trimmed = hex.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return "";
  if (trimmed.length === 4) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return trimmed.toUpperCase();
}

function extractItemColors(item) {
  if (!item || typeof item !== "object") return [];
  const results = [];
  const seen = new Set();

  const pushColor = (nameRaw, hexRaw) => {
    const hex = normalizeHex(hexRaw);
    const name = String(nameRaw || "").trim() || hex;
    if (!name) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ name, hex });
  };

  if (Array.isArray(item.colors) && item.colors.length) {
    for (const c of item.colors) {
      if (typeof c === "string") {
        const hex = normalizeHex(c);
        pushColor(hex ? hex : c, hex);
      } else if (c && typeof c === "object") {
        pushColor(c.name, c.hex);
      }
    }
  } else {
    if (item.primary_color || item.primary_hex) {
      pushColor(item.primary_color, item.primary_hex);
    }
    if (item.secondary_color || item.secondary_hex) {
      pushColor(item.secondary_color, item.secondary_hex);
    }
  }

  return results;
}

function bucketFromEstimate(rawEstimate) {
  if (typeof rawEstimate !== "string") return null;
  const norm = rawEstimate.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (norm === "casual") return "casual";
  if (norm === "semi_formal" || norm === "semiformal" || norm === "smart_casual" || norm === "business_casual") {
    return "semi_formal";
  }
  if (norm === "formal") return "formal";
  return null;
}

function bucketFromScore(rawScore) {
  if (rawScore === null || rawScore === undefined || rawScore === "" || typeof rawScore === "boolean") {
    return null;
  }
  const score = Number(rawScore);
  if (!Number.isFinite(score)) return null;
  if (score <= 2.2) return "casual";
  if (score <= 3.6) return "semi_formal";
  return "formal";
}

function resolveFormalityBucket(record, linkedOutfit, resolvedItems) {
  const estimateBucket =
    bucketFromEstimate(record?.formality_estimate) ||
    bucketFromEstimate(linkedOutfit?.formality_estimate);
  if (estimateBucket) return estimateBucket;

  const directScoreBucket =
    bucketFromScore(record?.formality) ||
    bucketFromScore(linkedOutfit?.formality);
  if (directScoreBucket) return directScoreBucket;

  let sum = 0;
  let count = 0;
  for (const item of resolvedItems) {
    const raw = item?.formality;
    if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") continue;
    const score = Number(raw);
    if (Number.isFinite(score)) {
      sum += score;
      count += 1;
    }
  }
  if (count > 0) {
    return bucketFromScore(sum / count);
  }
  return null;
}

function deriveOutfitName(record, linkedOutfit, resolvedItems, fallback) {
  const recName = typeof record?.name === "string" ? record.name.trim() : "";
  if (recName) return recName;
  const outfitName = typeof linkedOutfit?.name === "string" ? linkedOutfit.name.trim() : "";
  if (outfitName) return outfitName;
  const itemNames = resolvedItems
    .map((it) => (typeof it?.name === "string" ? it.name.trim() : ""))
    .filter(Boolean)
    .slice(0, 3);
  if (itemNames.length) return itemNames.join(" + ");
  return fallback;
}

function countUnmatchedInLog(log) {
  if (!log || typeof log !== "object") return 0;
  if (Array.isArray(log.unmatched_items)) return log.unmatched_items.length;
  if (Array.isArray(log.unmatched_detected)) return log.unmatched_detected.length;
  if (
    log.unmatched_detected !== null &&
    log.unmatched_detected !== undefined &&
    log.unmatched_detected !== "" &&
    typeof log.unmatched_detected !== "boolean" &&
    Number.isFinite(Number(log.unmatched_detected))
  ) {
    return Math.max(0, Number(log.unmatched_detected));
  }
  if (
    log.unmatched_count !== null &&
    log.unmatched_count !== undefined &&
    log.unmatched_count !== "" &&
    typeof log.unmatched_count !== "boolean" &&
    Number.isFinite(Number(log.unmatched_count))
  ) {
    return Math.max(0, Number(log.unmatched_count));
  }
  if (Array.isArray(log.detected_items)) {
    return log.detected_items.filter(
      (d) => d && typeof d === "object" && !d.matched && !d.item_id && !d.matched_item_id
    ).length;
  }
  return 0;
}

function finalizeFormalityProfile(buckets, basis) {
  const total = buckets.casual + buckets.semi_formal + buckets.formal;
  const pct = (n) => (total > 0 ? Math.round((n / total) * 100) : 0);

  let dominant = "balanced";
  if (total > 0) {
    const entries = [
      ["casual", buckets.casual],
      ["semi_formal", buckets.semi_formal],
      ["formal", buckets.formal],
    ];
    const maxCount = Math.max(buckets.casual, buckets.semi_formal, buckets.formal);
    const winners = entries.filter(([, count]) => count === maxCount);
    dominant = winners.length === 1 ? winners[0][0] : "balanced";
  }

  return {
    casual: { count: buckets.casual, pct: pct(buckets.casual) },
    semi_formal: { count: buckets.semi_formal, pct: pct(buckets.semi_formal) },
    formal: { count: buckets.formal, pct: pct(buckets.formal) },
    dominant,
    basis,
  };
}

export function computeOutfitWearInsights(
  calendarLogs = [],
  outfits = [],
  wardrobe = [],
  activeYearMonth = ""
) {
  const logs = Array.isArray(calendarLogs) ? calendarLogs : [];
  const savedOutfits = Array.isArray(outfits) ? outfits : [];
  const items = Array.isArray(wardrobe) ? wardrobe : [];

  const targetYM =
    typeof activeYearMonth === "string" && YEAR_MONTH_RE.test(activeYearMonth.trim())
      ? activeYearMonth.trim()
      : todayPlainDateStr().slice(0, 7);

  const itemMap = new Map();
  for (const item of items) {
    if (item?.id !== null && item?.id !== undefined) {
      itemMap.set(String(item.id).trim(), item);
    }
  }

  const outfitMap = new Map();
  for (const outfit of savedOutfits) {
    if (outfit?.id !== null && outfit?.id !== undefined) {
      outfitMap.set(String(outfit.id).trim(), outfit);
    }
  }

  const groupsFromLogs = new Map();
  const loggedItemSignatures = new Set();
  const loggedDaysInActiveMonth = new Set();
  const colorCountsFromLogs = new Map();
  const activityFormality = { casual: 0, semi_formal: 0, formal: 0 };

  let activeMonthLogs = 0;
  let unmatchedDetectedCount = 0;
  let hasLogWithResolvedItems = false;

  const addColorMention = (map, color, weight) => {
    const key = color.name.toLowerCase();
    const prev = map.get(key) || { name: color.name, hex: color.hex || "", count: 0 };
    if (!prev.hex && color.hex) prev.hex = color.hex;
    prev.count += weight;
    map.set(key, prev);
  };

  for (const log of logs) {
    if (!log || typeof log !== "object") continue;

    unmatchedDetectedCount += countUnmatchedInLog(log);

    const logDate = typeof log.date === "string" ? log.date.trim() : "";
    const parsedDate = parsePlainDate(logDate);
    if (logDate.startsWith(`${targetYM}-`) && parsedDate) {
      activeMonthLogs += 1;
      loggedDaysInActiveMonth.add(logDate);
    }

    const outfitId =
      log.outfit_id !== null && log.outfit_id !== undefined ? String(log.outfit_id).trim() : "";
    const linkedOutfit = outfitId ? outfitMap.get(outfitId) || null : null;

    const rawLogItemIds = uniqueStringIds(log.item_ids);
    const effectiveItemIds = rawLogItemIds.length
      ? rawLogItemIds
      : uniqueStringIds(linkedOutfit?.item_ids);
    const resolvedItems = effectiveItemIds.map((id) => itemMap.get(id)).filter(Boolean);

    const sig = itemIdsSignature(effectiveItemIds);
    if (sig) loggedItemSignatures.add(sig);

    let key = "";
    if (outfitId) {
      key = outfitId;
    } else if (sig) {
      key = sig;
    } else if (typeof log.name === "string" && log.name.trim()) {
      key = log.name.trim().toLowerCase();
    } else {
      key = String(log.id || "").trim() || "photo-entry";
    }

    const bucket = resolveFormalityBucket(log, linkedOutfit, resolvedItems);
    if (bucket) {
      activityFormality[bucket] += 1;
    }

    if (resolvedItems.length) {
      hasLogWithResolvedItems = true;
      for (const item of resolvedItems) {
        for (const color of extractItemColors(item)) {
          addColorMention(colorCountsFromLogs, color, 1);
        }
      }
    }

    const existing = groupsFromLogs.get(key);
    const dateForSort = parsedDate ? logDate : "";
    if (existing) {
      existing.count += 1;
      if (dateForSort && (!existing.lastDate || comparePlainDates(dateForSort, existing.lastDate) > 0)) {
        existing.lastDate = dateForSort;
      }
      if (!existing.formalityLabel && bucket) {
        existing.formalityLabel = FORMALITY_LABELS[bucket];
      }
      if (!existing.itemIds.length && effectiveItemIds.length) {
        existing.itemIds = effectiveItemIds;
      }
      if (existing.name === "Logged Outfit") {
        existing.name = deriveOutfitName(log, linkedOutfit, resolvedItems, "Logged Outfit");
      }
    } else {
      groupsFromLogs.set(key, {
        key,
        name: deriveOutfitName(log, linkedOutfit, resolvedItems, "Logged Outfit"),
        count: 1,
        itemIds: effectiveItemIds,
        source: "calendar",
        formalityLabel: bucket ? FORMALITY_LABELS[bucket] : "",
        lastDate: dateForSort,
      });
    }
  }

  const combinedOutfits = Array.from(groupsFromLogs.values());
  const colorCountsFromOutfits = new Map();
  let hasWornOutfit = false;

  for (const outfit of savedOutfits) {
    if (!outfit || typeof outfit !== "object") continue;
    const wearCount = Number(outfit.wear_count);
    if (!Number.isFinite(wearCount) || wearCount <= 0) continue;
    hasWornOutfit = true;

    const outfitId =
      outfit.id !== null && outfit.id !== undefined ? String(outfit.id).trim() : "";
    const itemIds = uniqueStringIds(outfit.item_ids);
    const sig = itemIdsSignature(itemIds);
    const resolvedItems = itemIds.map((id) => itemMap.get(id)).filter(Boolean);

    if (resolvedItems.length) {
      for (const item of resolvedItems) {
        for (const color of extractItemColors(item)) {
          addColorMention(colorCountsFromOutfits, color, wearCount);
        }
      }
    }

    const alreadyLogged =
      (outfitId && groupsFromLogs.has(outfitId)) ||
      (sig && (groupsFromLogs.has(sig) || loggedItemSignatures.has(sig)));
    if (alreadyLogged) continue;

    const bucket = resolveFormalityBucket(outfit, null, resolvedItems);
    if (bucket) {
      activityFormality[bucket] += wearCount;
    }

    const lastWorn =
      typeof outfit.last_worn_date === "string" && parsePlainDate(outfit.last_worn_date)
        ? outfit.last_worn_date.trim()
        : "";

    combinedOutfits.push({
      key: outfitId || sig || String(outfit.name || "").trim().toLowerCase() || "saved-outfit",
      name: deriveOutfitName(outfit, null, resolvedItems, "Saved Outfit"),
      count: wearCount,
      itemIds,
      source: "saved_outfit",
      formalityLabel: bucket ? FORMALITY_LABELS[bucket] : "",
      lastDate: lastWorn,
    });
  }

  combinedOutfits.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    const dateDiff = comparePlainDates(b.lastDate, a.lastDate);
    if (dateDiff !== 0) return dateDiff;
    return a.name.localeCompare(b.name);
  });

  const favoriteOutfits = combinedOutfits.slice(0, 5);
  const mostRepeatedOutfit = favoriteOutfits[0] || null;

  let activeColorMap = null;
  if (hasLogWithResolvedItems && colorCountsFromLogs.size > 0) {
    activeColorMap = colorCountsFromLogs;
  } else if (colorCountsFromOutfits.size > 0) {
    activeColorMap = colorCountsFromOutfits;
  } else {
    activeColorMap = new Map();
    for (const item of items) {
      const wears = Number(item?.wear_count);
      const weight = Number.isFinite(wears) && wears > 0 ? wears : 1;
      for (const color of extractItemColors(item)) {
        addColorMention(activeColorMap, color, weight);
      }
    }
  }

  const totalColorMentions = Array.from(activeColorMap.values()).reduce(
    (sum, entry) => sum + entry.count,
    0
  );
  const goToColors = Array.from(activeColorMap.values())
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.name.localeCompare(b.name)))
    .slice(0, 6)
    .map((entry) => ({
      name: entry.name,
      hex: entry.hex,
      count: entry.count,
      pct: totalColorMentions > 0 ? Math.round((entry.count / totalColorMentions) * 100) : 0,
    }));

  const activityTotal =
    activityFormality.casual + activityFormality.semi_formal + activityFormality.formal;
  let formalityProfile;
  if ((logs.length > 0 || hasWornOutfit) && activityTotal > 0) {
    formalityProfile = finalizeFormalityProfile(activityFormality, "calendar_and_outfits");
  } else {
    const baseline = { casual: 0, semi_formal: 0, formal: 0 };
    for (const item of items) {
      const bucket = resolveFormalityBucket(item, null, []);
      if (bucket) baseline[bucket] += 1;
    }
    formalityProfile = finalizeFormalityProfile(baseline, "wardrobe_baseline");
  }

  const [ymYear, ymMonth] = targetYM.split("-").map(Number);
  const daysInActiveMonth = daysInYearMonth(ymYear, ymMonth);
  const calendarCoveragePct =
    daysInActiveMonth > 0
      ? Math.min(100, Math.round((loggedDaysInActiveMonth.size / daysInActiveMonth) * 100))
      : 0;

  return {
    totalLogs: logs.length,
    activeMonthLogs,
    uniqueOutfitsLogged: groupsFromLogs.size,
    mostRepeatedOutfit,
    favoriteOutfits,
    goToColors,
    formalityProfile,
    unmatchedDetectedCount,
    calendarCoveragePct,
  };
}
