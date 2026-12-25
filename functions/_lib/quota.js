/** Weekly per-user AI quota tracker (ISO-8601 Monday UTC week) with KV + memory fallback. */

const DEFAULT_WEEKLY_SCAN_LIMIT = 100;
const DEFAULT_WEEKLY_IMAGE_LIMIT = 100;
const DEFAULT_PAID_SPEND_LIMIT_CENTS = 1000;
const KV_TTL_SECONDS = 1814400; // 21 days

const MEMORY_QUOTA_STORE = new Map();

export function resetQuotaStore() {
  MEMORY_QUOTA_STORE.clear();
}

function parsePositiveInt(raw, fallback) {
  const n = Number.parseInt(String(raw ?? "").trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function utcNowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function hasKv(env) {
  return Boolean(env && env.USAGE_QUOTA_KV);
}

function formatUsd(cents) {
  return (Math.max(0, Number(cents || 0)) / 100).toFixed(2);
}

export function estimatePaidImageCostCents(provider = "", quality = "") {
  const prov = String(provider || "").trim().toLowerCase();
  const qual = String(quality || "").trim().toLowerCase();
  if (prov === "gemini") return 4;
  if (prov === "openai") return qual.includes("low") || qual.includes("mini") ? 2 : 5;
  return 0;
}

function quotaKey(weekKey, email) {
  return `quota:${weekKey}:${normalizeEmail(email)}`;
}

function spendKey(email) {
  return `spend:total:${normalizeEmail(email)}`;
}

export function getCurrentWeekWindow(now = new Date()) {
  const d = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  const utcDay = d.getUTCDay() || 7; // Mon=1 .. Sun=7
  const thu = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 4 - utcDay));
  const yearStart = new Date(Date.UTC(thu.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((thu - yearStart) / 86400000 + 1) / 7);
  const weekKey = `${thu.getUTCFullYear()}-W${String(weekNum).padStart(2, "0")}`;
  const nextMonday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + (8 - utcDay)));
  const resetsAtUtc = `${nextMonday.toISOString().slice(0, 10)}T00:00:00Z`;
  return {
    week_key: weekKey,
    resets_at_utc: resetsAtUtc,
  };
}

export function getQuotaLimits(env = {}) {
  const src = env || {};
  return {
    scan_limit: parsePositiveInt(src.OWNER_WEEKLY_SCAN_LIMIT, DEFAULT_WEEKLY_SCAN_LIMIT),
    image_limit: parsePositiveInt(src.OWNER_WEEKLY_IMAGE_LIMIT, DEFAULT_WEEKLY_IMAGE_LIMIT),
    paid_spend_limit_cents: parsePositiveInt(
      src.OWNER_PAID_SPEND_LIMIT_CENTS,
      DEFAULT_PAID_SPEND_LIMIT_CENTS
    ),
  };
}

async function readRecord(key, env) {
  if (hasKv(env)) {
    const val = await env.USAGE_QUOTA_KV.get(key, "json");
    return val && typeof val === "object" ? val : null;
  }
  const existing = MEMORY_QUOTA_STORE.get(key);
  return existing ? { ...existing } : null;
}

function isKvRateLimitError(err) {
  const msg = String(err?.message || err || "");
  return /429|too many requests|rate limit|kv put failed|limit exceeded/i.test(msg);
}

async function sleepMs(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeRecord(key, record, env, { persistent = false } = {}) {
  MEMORY_QUOTA_STORE.set(key, { ...record });
  if (!hasKv(env)) return;

  const opts = persistent ? undefined : { expirationTtl: KV_TTL_SECONDS };
  const payload = JSON.stringify(record);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (opts) {
        await env.USAGE_QUOTA_KV.put(key, payload, opts);
      } else {
        await env.USAGE_QUOTA_KV.put(key, payload);
      }
      return;
    } catch (err) {
      if (attempt === 0 && isKvRateLimitError(err)) {
        // Cloudflare KV enforces 1 write/sec per key; brief backoff resolves concurrent batch scans.
        await sleepMs(1100);
        continue;
      }
      // Keep the user's completed AI scan rather than failing HTTP 500 on telemetry write throttling.
      console.warn("[quota] Non-fatal KV write failure:", err?.message || err);
      return;
    }
  }
}

async function listPrefixEntries(prefix, env) {
  const entries = [];
  if (hasKv(env)) {
    let cursor = undefined;
    do {
      const page = await env.USAGE_QUOTA_KV.list(cursor ? { prefix, cursor } : { prefix });
      const keys = Array.isArray(page?.keys) ? page.keys : [];
      for (const entry of keys) {
        const val = await env.USAGE_QUOTA_KV.get(entry.name, "json");
        if (val && typeof val === "object") entries.push([entry.name, val]);
      }
      cursor = page?.list_complete ? undefined : page?.cursor;
    } while (cursor);
  } else {
    for (const [k, val] of MEMORY_QUOTA_STORE.entries()) {
      if (k.startsWith(prefix) && val && typeof val === "object") {
        entries.push([k, { ...val }]);
      }
    }
  }
  return entries;
}

async function deleteRecord(key, env) {
  if (hasKv(env)) {
    await env.USAGE_QUOTA_KV.delete(key);
    return;
  }
  MEMORY_QUOTA_STORE.delete(key);
}

function buildUsagePayload(email, access, record, spendRecord, window, limits, kvBacked) {
  const cleanEmail = normalizeEmail(email || access?.email || "");
  const features = access?.features || {};
  const unlimitedAi = Boolean(features.unlimited_ai);
  const ownerAiKey = Boolean(features.owner_ai_key);
  const tier = Number(access?.tier ?? 0);
  const role = String(access?.role || "guest");

  const scansUsed = Number(record?.scans_used || 0);
  const imagesUsed = Number(record?.images_used || 0);
  const freeTierHits = Number(record?.free_tier_hits || 0);
  const updatedAt = record?.updated_at || null;

  const paidSpendCents = Math.max(0, Number(spendRecord?.total_spend_cents || 0));
  const paidSpendLimitCents = limits.paid_spend_limit_cents;

  return {
    email: cleanEmail,
    tier,
    role,
    unlimited_ai: unlimitedAi,
    owner_ai_key: ownerAiKey,
    week_key: window.week_key,
    resets_at_utc: window.resets_at_utc,
    scans_used: scansUsed,
    scan_limit: limits.scan_limit,
    scans_remaining: unlimitedAi ? null : Math.max(0, limits.scan_limit - scansUsed),
    images_used: imagesUsed,
    image_limit: limits.image_limit,
    images_remaining: unlimitedAi ? null : Math.max(0, limits.image_limit - imagesUsed),
    free_tier_hits: freeTierHits,
    paid_spend_cents: paidSpendCents,
    paid_spend_usd: formatUsd(paidSpendCents),
    paid_spend_limit_cents: paidSpendLimitCents,
    paid_spend_limit_usd: formatUsd(paidSpendLimitCents),
    paid_spend_remaining_cents: unlimitedAi ? null : Math.max(0, paidSpendLimitCents - paidSpendCents),
    paid_spend_cap_reached: unlimitedAi ? false : paidSpendCents >= paidSpendLimitCents,
    kv_backed: kvBacked,
    updated_at: updatedAt,
  };
}

export async function getUserUsage(email, access = null, env = {}) {
  const window = getCurrentWeekWindow();
  const limits = getQuotaLimits(env);
  const cleanEmail = normalizeEmail(email || access?.email || "");
  const key = quotaKey(window.week_key, cleanEmail);
  const sKey = spendKey(cleanEmail);
  const [existing, existingSpend] = await Promise.all([
    readRecord(key, env),
    readRecord(sKey, env),
  ]);
  return buildUsagePayload(cleanEmail, access, existing, existingSpend, window, limits, hasKv(env));
}

export async function recordUserUsage(
  email,
  access = null,
  { scansDelta = 0, imagesDelta = 0, freeTierHitsDelta = 0, spendCentsDelta = 0 } = {},
  env = {}
) {
  const window = getCurrentWeekWindow();
  const limits = getQuotaLimits(env);
  const cleanEmail = normalizeEmail(email || access?.email || "");
  const key = quotaKey(window.week_key, cleanEmail);
  const sKey = spendKey(cleanEmail);
  const nowIso = utcNowIso();
  const spendDelta = Number(spendCentsDelta || 0);

  const [existingRaw, existingSpend] = await Promise.all([
    readRecord(key, env),
    readRecord(sKey, env),
  ]);
  const existing = existingRaw || {};
  const record = {
    email: cleanEmail,
    tier: Number(access?.tier ?? 0),
    role: String(access?.role || "guest"),
    week_key: window.week_key,
    scans_used: Math.max(0, Number(existing.scans_used || 0) + Number(scansDelta || 0)),
    images_used: Math.max(0, Number(existing.images_used || 0) + Number(imagesDelta || 0)),
    free_tier_hits: Math.max(0, Number(existing.free_tier_hits || 0) + Number(freeTierHitsDelta || 0)),
    updated_at: nowIso,
  };
  await writeRecord(key, record, env);

  let spendSnapshot = existingSpend;
  if (spendDelta > 0) {
    spendSnapshot = {
      email: cleanEmail,
      total_spend_cents: Math.max(0, Number(existingSpend?.total_spend_cents || 0) + spendDelta),
      updated_at: nowIso,
    };
    await writeRecord(sKey, spendSnapshot, env, { persistent: true });
  }

  return buildUsagePayload(cleanEmail, access, record, spendSnapshot, window, limits, hasKv(env));
}

export async function listAllWeeklyUsage(env = {}) {
  const window = getCurrentWeekWindow();
  const limits = getQuotaLimits(env);
  const prefix = `quota:${window.week_key}:`;
  const spendPrefix = "spend:total:";
  const kvBacked = hasKv(env);

  const [quotaEntries, spendEntries] = await Promise.all([
    listPrefixEntries(prefix, env),
    listPrefixEntries(spendPrefix, env),
  ]);

  const byEmail = new Map();
  for (const [k, val] of quotaEntries) {
    const em = normalizeEmail(val.email || k.slice(prefix.length));
    byEmail.set(em, { ...val });
  }

  const spendByEmail = new Map();
  for (const [k, val] of spendEntries) {
    const em = normalizeEmail(val.email || k.slice(spendPrefix.length));
    spendByEmail.set(em, val);
  }

  for (const [em, row] of byEmail.entries()) {
    const spendCents = Math.max(0, Number(spendByEmail.get(em)?.total_spend_cents || 0));
    row.paid_spend_cents = spendCents;
    row.paid_spend_usd = formatUsd(spendCents);
  }

  for (const [em, spendVal] of spendByEmail.entries()) {
    const spendCents = Math.max(0, Number(spendVal?.total_spend_cents || 0));
    if (spendCents > 0 && !byEmail.has(em)) {
      byEmail.set(em, {
        email: em,
        tier: 0,
        role: "historical",
        week_key: window.week_key,
        scans_used: 0,
        images_used: 0,
        free_tier_hits: 0,
        paid_spend_cents: spendCents,
        paid_spend_usd: formatUsd(spendCents),
        updated_at: spendVal?.updated_at || null,
      });
    }
  }

  const users = Array.from(byEmail.values()).sort((a, b) => {
    const totalDiff =
      Number(b.scans_used || 0) + Number(b.images_used || 0) -
      (Number(a.scans_used || 0) + Number(a.images_used || 0));
    if (totalDiff !== 0) return totalDiff;
    const spendDiff = Number(b.paid_spend_cents || 0) - Number(a.paid_spend_cents || 0);
    if (spendDiff !== 0) return spendDiff;
    const hitDiff = Number(b.free_tier_hits || 0) - Number(a.free_tier_hits || 0);
    if (hitDiff !== 0) return hitDiff;
    return String(a.email || "").localeCompare(String(b.email || ""));
  });

  const totalScans = users.reduce((sum, u) => sum + Number(u.scans_used || 0), 0);
  const totalImages = users.reduce((sum, u) => sum + Number(u.images_used || 0), 0);
  const totalFreeTierHits = users.reduce((sum, u) => sum + Number(u.free_tier_hits || 0), 0);
  const totalSpendCents = users.reduce((sum, u) => sum + Number(u.paid_spend_cents || 0), 0);

  return {
    week_key: window.week_key,
    resets_at_utc: window.resets_at_utc,
    scan_limit: limits.scan_limit,
    image_limit: limits.image_limit,
    paid_spend_limit_cents: limits.paid_spend_limit_cents,
    paid_spend_limit_usd: formatUsd(limits.paid_spend_limit_cents),
    kv_backed: kvBacked,
    total_scans: totalScans,
    total_images: totalImages,
    total_free_tier_hits: totalFreeTierHits,
    total_spend_cents: totalSpendCents,
    total_spend_usd: formatUsd(totalSpendCents),
    users,
  };
}

export async function resetUserUsage(email, env = {}, { resetSpend = false } = {}) {
  const window = getCurrentWeekWindow();
  const cleanEmail = normalizeEmail(email);
  const key = quotaKey(window.week_key, cleanEmail);
  const doResetSpend = Boolean(resetSpend);
  await deleteRecord(key, env);
  if (doResetSpend) {
    await deleteRecord(spendKey(cleanEmail), env);
  }
  return {
    reset: true,
    reset_spend: doResetSpend,
    email: cleanEmail,
    week_key: window.week_key,
  };
}
