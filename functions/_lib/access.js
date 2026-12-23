/** Allowlist, site password gate, guest mode, and 4-tier role-based access control. */

export const DEFAULT_SITE_PASSWORD = "kelvinwong";
export const GUEST_EMAIL = "guest@local.browser";

export function verifySitePassword(password, env = {}) {
  const expected = String(env.SITE_PASSWORD || env.ATELIER_SITE_PASSWORD || DEFAULT_SITE_PASSWORD);
  const actual = String(password || "");
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i += 1) {
    diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

export const DEFAULT_WHITELIST = new Set();

export const DEFAULT_DEVELOPERS = new Set();

export const DEFAULT_TIER2 = new Set();

function firstNonEmptyEnv(env, names) {
  const src = env || {};
  for (const name of names) {
    const val = String(src[name] || "").trim();
    if (val) return val;
  }
  return "";
}

function parseEmailSet(raw, fallbackSet) {
  const clean = String(raw || "").trim();
  if (!clean) return new Set(fallbackSet);
  return new Set(
    clean
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function getAdminEmails(env = {}) {
  return parseEmailSet(
    firstNonEmptyEnv(env, ["ADMIN_EMAILS", "ATELIER_ADMIN_EMAILS", "DEVELOPER_EMAILS", "ATELIER_DEVELOPER_EMAILS"]),
    DEFAULT_DEVELOPERS
  );
}

export function getPaidTierEmails(env = {}) {
  return parseEmailSet(
    firstNonEmptyEnv(env, ["PAID_TIER_EMAILS", "ATELIER_PAID_TIER_EMAILS", "TIER2_EMAILS", "ATELIER_TIER2_EMAILS"]),
    DEFAULT_TIER2
  );
}

export function getFreeTierEmails(env = {}) {
  return parseEmailSet(
    firstNonEmptyEnv(env, ["FREE_TIER_EMAILS", "ATELIER_FREE_TIER_EMAILS", "WHITELIST_EMAILS", "ATELIER_WHITELIST_EMAILS"]),
    DEFAULT_WHITELIST
  );
}

export function getWhitelistedEmails(env = {}) {
  return getFreeTierEmails(env);
}

export function getDeveloperEmails(env = {}) {
  return getAdminEmails(env);
}

export function getTier2Emails(env = {}) {
  return getPaidTierEmails(env);
}

export function evaluateAccess(email, env = {}, devTierOverride = null) {
  const clean = String(email || "").trim().toLowerCase();

  if (clean === GUEST_EMAIL) {
    return {
      allowed: true,
      email: GUEST_EMAIL,
      is_guest: true,
      is_admin: false,
      is_developer: false,
      is_paid: false,
      role: "guest",
      tier: 0,
      tier_label: "Guest (Tier 0 · Lowest)",
      max_wardrobe_items: 200,
      features: {
        all_features: false,
        developer_tools: false,
        cloud_storage: false,
        fashion_trends: false,
        trip_planner: false,
        piece_suggester: false,
        owner_ai_key: false,
        unlimited_ai: false,
        admin_usage_view: false,
      },
    };
  }

  if (!clean || !clean.includes("@")) {
    return {
      allowed: false,
      email: clean,
      is_guest: false,
      is_admin: false,
      is_developer: false,
      is_paid: false,
      role: "blocked",
      tier: 0,
      features: {
        all_features: false,
        developer_tools: false,
        cloud_storage: false,
        fashion_trends: false,
        trip_planner: false,
        piece_suggester: false,
        owner_ai_key: false,
        unlimited_ai: false,
        admin_usage_view: false,
      },
      error: "A valid allowlisted email address is required.",
    };
  }

  const adminSet = getAdminEmails(env);
  const paidSet = getPaidTierEmails(env);
  const freeSet = getFreeTierEmails(env);
  const isAdmin = adminSet.has(clean);
  const isPaid = isAdmin || paidSet.has(clean);
  const isFree = freeSet.has(clean);
  const allowed = isAdmin || isPaid || isFree;

  if (!allowed) {
    return {
      allowed: false,
      email: clean,
      is_guest: false,
      is_admin: false,
      is_developer: false,
      is_paid: false,
      role: "blocked",
      tier: 0,
      features: {
        all_features: false,
        developer_tools: false,
        cloud_storage: false,
        fashion_trends: false,
        trip_planner: false,
        piece_suggester: false,
        owner_ai_key: false,
        unlimited_ai: false,
        admin_usage_view: false,
      },
      error: `'${clean}' is not on the Tanuki Wardrobe allowlist.`,
    };
  }

  if (isAdmin) {
    const overrideStr =
      devTierOverride !== null && devTierOverride !== undefined
        ? String(devTierOverride).trim()
        : "";
    if (overrideStr === "0") {
      return {
        allowed: true,
        email: clean,
        is_guest: true,
        is_admin: true,
        is_developer: true,
        is_paid: true,
        role: "admin",
        tier: 0,
        tier_label: "Admin (Previewing Tier 0 · Guest)",
        max_wardrobe_items: 200,
        features: {
          all_features: false,
          developer_tools: true,
          cloud_storage: false,
          fashion_trends: false,
          trip_planner: false,
          piece_suggester: false,
          owner_ai_key: false,
          unlimited_ai: false,
          admin_usage_view: true,
        },
      };
    }
    if (overrideStr === "1") {
      return {
        allowed: true,
        email: clean,
        is_guest: false,
        is_admin: true,
        is_developer: true,
        is_paid: true,
        role: "admin",
        tier: 1,
        tier_label: "Admin (Previewing Tier 1 · Free)",
        max_wardrobe_items: 400,
        features: {
          all_features: false,
          developer_tools: true,
          cloud_storage: true,
          fashion_trends: true,
          trip_planner: false,
          piece_suggester: false,
          owner_ai_key: false,
          unlimited_ai: false,
          admin_usage_view: true,
        },
      };
    }
    if (overrideStr === "2") {
      return {
        allowed: true,
        email: clean,
        is_guest: false,
        is_admin: true,
        is_developer: true,
        is_paid: true,
        role: "admin",
        tier: 2,
        tier_label: "Admin (Previewing Tier 2 · Paid 100/wk)",
        max_wardrobe_items: 400,
        features: {
          all_features: false,
          developer_tools: true,
          cloud_storage: true,
          fashion_trends: true,
          trip_planner: true,
          piece_suggester: true,
          owner_ai_key: true,
          unlimited_ai: false,
          admin_usage_view: true,
        },
      };
    }
    return {
      allowed: true,
      email: clean,
      is_guest: false,
      is_admin: true,
      is_developer: true,
      is_paid: true,
      role: "admin",
      tier: 3,
      tier_label: "Admin (Tier 3 · Unlimited)",
      max_wardrobe_items: null,
      features: {
        all_features: true,
        developer_tools: true,
        cloud_storage: true,
        fashion_trends: true,
        trip_planner: true,
        piece_suggester: true,
        owner_ai_key: true,
        unlimited_ai: true,
        admin_usage_view: true,
      },
    };
  }

  if (isPaid) {
    return {
      allowed: true,
      email: clean,
      is_guest: false,
      is_admin: false,
      is_developer: false,
      is_paid: true,
      role: "paid",
      tier: 2,
      tier_label: "Paid Tier · 100/wk Dev Key",
      max_wardrobe_items: 400,
      features: {
        all_features: false,
        developer_tools: false,
        cloud_storage: true,
        fashion_trends: true,
        trip_planner: true,
        piece_suggester: true,
        owner_ai_key: true,
        unlimited_ai: false,
        admin_usage_view: false,
      },
    };
  }

  return {
    allowed: true,
    email: clean,
    is_guest: false,
    is_admin: false,
    is_developer: false,
    is_paid: false,
    role: "free",
    tier: 1,
    tier_label: "Free Tier · Standard",
    max_wardrobe_items: 400,
    features: {
      all_features: false,
      developer_tools: false,
      cloud_storage: true,
      fashion_trends: true,
      trip_planner: false,
      piece_suggester: false,
      owner_ai_key: false,
      unlimited_ai: false,
      admin_usage_view: false,
    },
  };
}
