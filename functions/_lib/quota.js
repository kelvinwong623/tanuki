/** Weekly per-user AI quota tracker (ISO-8601 Monday UTC week) with KV + memory fallback. */

const DEFAULT_WEEKLY_SCAN_LIMIT = 100;
const DEFAULT_WEEKLY_IMAGE_LIMIT = 100;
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

function quotaKey(weekKey, email) {
  return `quota:${weekKey}:${normalizeEmail(email)}`;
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

async function writeRecord(key, record, env) {
  if (hasKv(env)) {
    await env.USAGE_QUOTA_KV.put(key, JSON.stringify(record), { expirationTtl: KV_TTL_SECONDS });
    return;
  }
  MEMORY_QUOTA_STORE.set(key, { ...record });
}

async function deleteRecord(key, env) {
  if (hasKv(env)) {
    await env.USAGE_QUOTA_KV.delete(key);
    return;
  }
  MEMORY_QUOTA_STORE.delete(key);
}

function buildUsagePayload(email, access, record, window, limits, kvBacked) {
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
    kv_backed: kvBacked,
    updated_at: updatedAt,
  };
}

export async function getUserUsage(email, access = null, env = {}) {
  const window = getCurrentWeekWindow();
  const limits = getQuotaLimits(env);
  const cleanEmail = normalizeEmail(email || access?.email || "");
  const key = quotaKey(window.week_key, cleanEmail);
  const existing = await readRecord(key, env);
  return buildUsagePayload(cleanEmail, access, existing, window, limits, hasKv(env));
}

export async function recordUserUsage(
  email,
  access = null,
  { scansDelta = 0, imagesDelta = 0, freeTierHitsDelta = 0 } = {},
  env = {}
) {
  const window = getCurrentWeekWindow();
  const limits = getQuotaLimits(env);
  const cleanEmail = normalizeEmail(email || access?.email || "");
  const key = quotaKey(window.week_key, cleanEmail);
  const existing = (await readRecord(key, env)) || {};
  const record = {
    email: cleanEmail,
    tier: Number(access?.tier ?? 0),
    role: String(access?.role || "guest"),
    week_key: window.week_key,
    scans_used: Math.max(0, Number(existing.scans_used || 0) + Number(scansDelta || 0)),
    images_used: Math.max(0, Number(existing.images_used || 0) + Number(imagesDelta || 0)),
    free_tier_hits: Math.max(0, Number(existing.free_tier_hits || 0) + Number(freeTierHitsDelta || 0)),
    updated_at: utcNowIso(),
  };
  await writeRecord(key, record, env);
  return buildUsagePayload(cleanEmail, access, record, window, limits, hasKv(env));
}

export async function listAllWeeklyUsage(env = {}) {
  const window = getCurrentWeekWindow();
  const limits = getQuotaLimits(env);
  const prefix = `quota:${window.week_key}:`;
  const kvBacked = hasKv(env);
  const records = [];

  if (kvBacked) {
    let cursor = undefined;
    do {
      const page = await env.USAGE_QUOTA_KV.list(cursor ? { prefix, cursor } : { prefix });
      const keys = Array.isArray(page?.keys) ? page.keys : [];
      for (const entry of keys) {
        const val = await env.USAGE_QUOTA_KV.get(entry.name, "json");
        if (val && typeof val === "object") records.push(val);
      }
      cursor = page?.list_complete ? undefined : page?.cursor;
    } while (cursor);
  } else {
    for (const [k, val] of MEMORY_QUOTA_STORE.entries()) {
      if (k.startsWith(prefix) && val && typeof val === "object") {
        records.push({ ...val });
      }
    }
  }

  const users = records.sort((a, b) => {
    const totalDiff =
      Number(b.scans_used || 0) + Number(b.images_used || 0) -
      (Number(a.scans_used || 0) + Number(a.images_used || 0));
    if (totalDiff !== 0) return totalDiff;
    const hitDiff = Number(b.free_tier_hits || 0) - Number(a.free_tier_hits || 0);
    if (hitDiff !== 0) return hitDiff;
    return String(a.email || "").localeCompare(String(b.email || ""));
  });

  const totalScans = users.reduce((sum, u) => sum + Number(u.scans_used || 0), 0);
  const totalImages = users.reduce((sum, u) => sum + Number(u.images_used || 0), 0);
  const totalFreeTierHits = users.reduce((sum, u) => sum + Number(u.free_tier_hits || 0), 0);

  return {
    week_key: window.week_key,
    resets_at_utc: window.resets_at_utc,
    scan_limit: limits.scan_limit,
    image_limit: limits.image_limit,
    kv_backed: kvBacked,
    total_scans: totalScans,
    total_images: totalImages,
    total_free_tier_hits: totalFreeTierHits,
    users,
  };
}

export async function resetUserUsage(email, env = {}) {
  const window = getCurrentWeekWindow();
  const cleanEmail = normalizeEmail(email);
  const key = quotaKey(window.week_key, cleanEmail);
  await deleteRecord(key, env);
  return {
    reset: true,
    email: cleanEmail,
    week_key: window.week_key,
  };
}
