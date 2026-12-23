"""Allowlist, guest mode, and 4-tier role-based access control (stateless config)."""

from __future__ import annotations

import hmac
import os
from typing import Any, Dict, Set

DEFAULT_SITE_PASSWORD = "kelvinwong"
GUEST_EMAIL = "guest@local.browser"

DEFAULT_WHITELIST: Set[str] = set()

DEFAULT_DEVELOPERS: Set[str] = set()

DEFAULT_TIER2: Set[str] = set()


def verify_site_password(password: str) -> bool:
    """Verify the site access password (constant-time)."""
    expected = os.environ.get("SITE_PASSWORD") or os.environ.get("ATELIER_SITE_PASSWORD") or DEFAULT_SITE_PASSWORD
    return hmac.compare_digest(str(password or ""), expected)


def _parse_email_set(env_vars: tuple[str, ...], default_set: Set[str]) -> Set[str]:
    raw = ""
    for var in env_vars:
        val = os.environ.get(var, "").strip()
        if val:
            raw = val
            break
    if not raw:
        return set(default_set)
    return {e.strip().lower() for e in raw.split(",") if e.strip()}


def get_admin_emails() -> Set[str]:
    """Return the normalized set of admin emails with full features and unlimited AI access."""
    return _parse_email_set(
        ("ADMIN_EMAILS", "ATELIER_ADMIN_EMAILS", "DEVELOPER_EMAILS", "ATELIER_DEVELOPER_EMAILS"),
        DEFAULT_DEVELOPERS,
    )


def get_paid_tier_emails() -> Set[str]:
    """Return the normalized set of Paid Tier (Tier 2) emails with owner dev key access."""
    return _parse_email_set(
        ("PAID_TIER_EMAILS", "ATELIER_PAID_TIER_EMAILS", "TIER2_EMAILS", "ATELIER_TIER2_EMAILS"),
        DEFAULT_TIER2,
    )


def get_free_tier_emails() -> Set[str]:
    """Return the normalized set of Free Tier (Tier 1) allowlisted emails."""
    return _parse_email_set(
        ("FREE_TIER_EMAILS", "ATELIER_FREE_TIER_EMAILS", "WHITELIST_EMAILS", "ATELIER_WHITELIST_EMAILS"),
        DEFAULT_WHITELIST,
    )


def get_whitelisted_emails() -> Set[str]:
    """Legacy alias for `get_free_tier_emails`."""
    return get_free_tier_emails()


def get_developer_emails() -> Set[str]:
    """Legacy alias for `get_admin_emails`."""
    return get_admin_emails()


def get_tier2_emails() -> Set[str]:
    """Legacy alias for `get_paid_tier_emails`."""
    return get_paid_tier_emails()


def evaluate_access(email: str, dev_tier_override: Any = None) -> Dict[str, Any]:
    """Check whether `email` is allowlisted, its tier (0-3), a guest session, or blocked."""
    clean = (email or "").strip().lower()
    if clean == GUEST_EMAIL:
        return {
            "allowed": True,
            "email": GUEST_EMAIL,
            "is_guest": True,
            "is_admin": False,
            "is_developer": False,
            "is_paid": False,
            "role": "guest",
            "tier": 0,
            "tier_label": "Guest (Tier 0 · Lowest)",
            "max_wardrobe_items": 200,
            "features": {
                "all_features": False,
                "developer_tools": False,
                "cloud_storage": False,
                "fashion_trends": False,
                "trip_planner": False,
                "piece_suggester": False,
                "owner_ai_key": False,
                "unlimited_ai": False,
                "admin_usage_view": False,
            },
        }

    if not clean or "@" not in clean:
        return {
            "allowed": False,
            "email": clean,
            "is_guest": False,
            "is_admin": False,
            "is_developer": False,
            "is_paid": False,
            "role": "blocked",
            "tier": 0,
            "features": {
                "all_features": False,
                "developer_tools": False,
                "cloud_storage": False,
                "fashion_trends": False,
                "trip_planner": False,
                "piece_suggester": False,
                "owner_ai_key": False,
                "unlimited_ai": False,
                "admin_usage_view": False,
            },
            "error": "A valid allowlisted email address is required.",
        }

    admin_set = get_admin_emails()
    paid_set = get_paid_tier_emails()
    free_set = get_free_tier_emails()
    is_admin = clean in admin_set
    is_paid = is_admin or (clean in paid_set)
    is_free = clean in free_set
    allowed = is_admin or is_paid or is_free

    if not allowed:
        return {
            "allowed": False,
            "email": clean,
            "is_guest": False,
            "is_admin": False,
            "is_developer": False,
            "is_paid": False,
            "role": "blocked",
            "tier": 0,
            "features": {
                "all_features": False,
                "developer_tools": False,
                "cloud_storage": False,
                "fashion_trends": False,
                "trip_planner": False,
                "piece_suggester": False,
                "owner_ai_key": False,
                "unlimited_ai": False,
                "admin_usage_view": False,
            },
            "error": f"'{clean}' is not on the Tanuki Wardrobe allowlist.",
        }

    if is_admin:
        override_str = str(dev_tier_override if dev_tier_override is not None else "").strip()
        if override_str == "0":
            return {
                "allowed": True,
                "email": clean,
                "is_guest": True,
                "is_admin": True,
                "is_developer": True,
                "is_paid": True,
                "role": "admin",
                "tier": 0,
                "tier_label": "Admin (Previewing Tier 0 · Guest)",
                "max_wardrobe_items": 200,
                "features": {
                    "all_features": False,
                    "developer_tools": True,
                    "cloud_storage": False,
                    "fashion_trends": False,
                    "trip_planner": False,
                    "piece_suggester": False,
                    "owner_ai_key": False,
                    "unlimited_ai": False,
                    "admin_usage_view": True,
                },
            }
        if override_str == "1":
            return {
                "allowed": True,
                "email": clean,
                "is_guest": False,
                "is_admin": True,
                "is_developer": True,
                "is_paid": True,
                "role": "admin",
                "tier": 1,
                "tier_label": "Admin (Previewing Tier 1 · Free)",
                "max_wardrobe_items": 400,
                "features": {
                    "all_features": False,
                    "developer_tools": True,
                    "cloud_storage": True,
                    "fashion_trends": True,
                    "trip_planner": False,
                    "piece_suggester": False,
                    "owner_ai_key": False,
                    "unlimited_ai": False,
                    "admin_usage_view": True,
                },
            }
        if override_str == "2":
            return {
                "allowed": True,
                "email": clean,
                "is_guest": False,
                "is_admin": True,
                "is_developer": True,
                "is_paid": True,
                "role": "admin",
                "tier": 2,
                "tier_label": "Admin (Previewing Tier 2 · Paid 100/wk)",
                "max_wardrobe_items": 400,
                "features": {
                    "all_features": False,
                    "developer_tools": True,
                    "cloud_storage": True,
                    "fashion_trends": True,
                    "trip_planner": True,
                    "piece_suggester": True,
                    "owner_ai_key": True,
                    "unlimited_ai": False,
                    "admin_usage_view": True,
                },
            }
        return {
            "allowed": True,
            "email": clean,
            "is_guest": False,
            "is_admin": True,
            "is_developer": True,
            "is_paid": True,
            "role": "admin",
            "tier": 3,
            "tier_label": "Admin (Tier 3 · Unlimited)",
            "max_wardrobe_items": None,
            "features": {
                "all_features": True,
                "developer_tools": True,
                "cloud_storage": True,
                "fashion_trends": True,
                "trip_planner": True,
                "piece_suggester": True,
                "owner_ai_key": True,
                "unlimited_ai": True,
                "admin_usage_view": True,
            },
        }

    if is_paid:
        return {
            "allowed": True,
            "email": clean,
            "is_guest": False,
            "is_admin": False,
            "is_developer": False,
            "is_paid": True,
            "role": "paid",
            "tier": 2,
            "tier_label": "Paid Tier · 100/wk Dev Key",
            "max_wardrobe_items": 400,
            "features": {
                "all_features": False,
                "developer_tools": False,
                "cloud_storage": True,
                "fashion_trends": True,
                "trip_planner": True,
                "piece_suggester": True,
                "owner_ai_key": True,
                "unlimited_ai": False,
                "admin_usage_view": False,
            },
        }

    return {
        "allowed": True,
        "email": clean,
        "is_guest": False,
        "is_admin": False,
        "is_developer": False,
        "is_paid": False,
        "role": "free",
        "tier": 1,
        "tier_label": "Free Tier · Standard",
        "max_wardrobe_items": 400,
        "features": {
            "all_features": False,
            "developer_tools": False,
            "cloud_storage": True,
            "fashion_trends": True,
            "trip_planner": False,
            "piece_suggester": False,
            "owner_ai_key": False,
            "unlimited_ai": False,
            "admin_usage_view": False,
        },
    }
