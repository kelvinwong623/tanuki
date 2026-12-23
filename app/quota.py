"""Thread-safe weekly per-user AI quota tracker (ISO-8601 Monday UTC week)."""

from __future__ import annotations

import os
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

DEFAULT_WEEKLY_SCAN_LIMIT = 100
DEFAULT_WEEKLY_IMAGE_LIMIT = 100

_STORE_LOCK = threading.Lock()
_WEEKLY_QUOTA_STORE: Dict[str, Dict[str, Any]] = {}


def reset_quota_store() -> None:
    """Clear the in-memory weekly quota store (used by tests)."""
    with _STORE_LOCK:
        _WEEKLY_QUOTA_STORE.clear()


def _parse_positive_int(raw: Any, default: int) -> int:
    try:
        val = int(str(raw or "").strip())
        return val if val > 0 else default
    except (TypeError, ValueError):
        return default


def _normalize_email(email: str) -> str:
    return (email or "").strip().lower()


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def get_current_week_window(now: Optional[datetime] = None) -> Dict[str, str]:
    """Return ISO-8601 Monday-start UTC week key and next Monday 00:00:00Z reset timestamp."""
    if now is None:
        dt = datetime.now(timezone.utc)
    elif now.tzinfo is None:
        dt = now.replace(tzinfo=timezone.utc)
    else:
        dt = now.astimezone(timezone.utc)

    iso_year, iso_week, iso_weekday = dt.isocalendar()
    week_key = f"{iso_year}-W{iso_week:02d}"
    next_monday = dt.date() + timedelta(days=8 - iso_weekday)
    resets_at_utc = f"{next_monday.isoformat()}T00:00:00Z"
    return {
        "week_key": week_key,
        "resets_at_utc": resets_at_utc,
    }


def get_quota_limits() -> Dict[str, int]:
    """Return configured weekly owner-key limits from environment variables."""
    return {
        "scan_limit": _parse_positive_int(os.environ.get("OWNER_WEEKLY_SCAN_LIMIT"), DEFAULT_WEEKLY_SCAN_LIMIT),
        "image_limit": _parse_positive_int(os.environ.get("OWNER_WEEKLY_IMAGE_LIMIT"), DEFAULT_WEEKLY_IMAGE_LIMIT),
    }


def _quota_key(week_key: str, email: str) -> str:
    return f"quota:{week_key}:{_normalize_email(email)}"


def _build_usage_payload(
    email: str,
    access: Optional[Dict[str, Any]],
    record: Optional[Dict[str, Any]],
    window: Dict[str, str],
    limits: Dict[str, int],
) -> Dict[str, Any]:
    clean_email = _normalize_email(email or (access or {}).get("email", ""))
    features = (access or {}).get("features") or {}
    unlimited_ai = bool(features.get("unlimited_ai"))
    owner_ai_key = bool(features.get("owner_ai_key"))
    tier = int((access or {}).get("tier", 0))
    role = str((access or {}).get("role", "guest"))

    scans_used = int((record or {}).get("scans_used", 0))
    images_used = int((record or {}).get("images_used", 0))
    free_tier_hits = int((record or {}).get("free_tier_hits", 0))
    updated_at = (record or {}).get("updated_at") or None

    scan_limit = limits["scan_limit"]
    image_limit = limits["image_limit"]

    return {
        "email": clean_email,
        "tier": tier,
        "role": role,
        "unlimited_ai": unlimited_ai,
        "owner_ai_key": owner_ai_key,
        "week_key": window["week_key"],
        "resets_at_utc": window["resets_at_utc"],
        "scans_used": scans_used,
        "scan_limit": scan_limit,
        "scans_remaining": None if unlimited_ai else max(0, scan_limit - scans_used),
        "images_used": images_used,
        "image_limit": image_limit,
        "images_remaining": None if unlimited_ai else max(0, image_limit - images_used),
        "free_tier_hits": free_tier_hits,
        "kv_backed": False,
        "updated_at": updated_at,
    }


def get_user_usage(email: str, access: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Read current weekly quota usage for `email`."""
    window = get_current_week_window()
    limits = get_quota_limits()
    clean_email = _normalize_email(email or (access or {}).get("email", ""))
    key = _quota_key(window["week_key"], clean_email)
    with _STORE_LOCK:
        existing = _WEEKLY_QUOTA_STORE.get(key)
        snapshot = dict(existing) if existing else None
    return _build_usage_payload(clean_email, access, snapshot, window, limits)


def record_user_usage(
    email: str,
    access: Optional[Dict[str, Any]] = None,
    scans_delta: int = 0,
    images_delta: int = 0,
    free_tier_hits_delta: int = 0,
) -> Dict[str, Any]:
    """Increment weekly usage counters for `email` and return updated usage payload."""
    window = get_current_week_window()
    limits = get_quota_limits()
    clean_email = _normalize_email(email or (access or {}).get("email", ""))
    key = _quota_key(window["week_key"], clean_email)
    tier = int((access or {}).get("tier", 0))
    role = str((access or {}).get("role", "guest"))
    now_iso = _utc_now_iso()

    with _STORE_LOCK:
        existing = _WEEKLY_QUOTA_STORE.get(key) or {}
        record = {
            "email": clean_email,
            "tier": tier,
            "role": role,
            "week_key": window["week_key"],
            "scans_used": max(0, int(existing.get("scans_used", 0)) + int(scans_delta or 0)),
            "images_used": max(0, int(existing.get("images_used", 0)) + int(images_delta or 0)),
            "free_tier_hits": max(0, int(existing.get("free_tier_hits", 0)) + int(free_tier_hits_delta or 0)),
            "updated_at": now_iso,
        }
        _WEEKLY_QUOTA_STORE[key] = record
        snapshot = dict(record)

    return _build_usage_payload(clean_email, access, snapshot, window, limits)


def list_all_weekly_usage() -> Dict[str, Any]:
    """List weekly usage across all users for the current ISO UTC week."""
    window = get_current_week_window()
    limits = get_quota_limits()
    prefix = f"quota:{window['week_key']}:"

    with _STORE_LOCK:
        records: List[Dict[str, Any]] = [
            dict(val) for k, val in _WEEKLY_QUOTA_STORE.items() if k.startswith(prefix)
        ]

    users = sorted(
        records,
        key=lambda u: (
            -(int(u.get("scans_used", 0)) + int(u.get("images_used", 0))),
            -int(u.get("free_tier_hits", 0)),
            str(u.get("email", "")),
        ),
    )

    total_scans = sum(int(u.get("scans_used", 0)) for u in users)
    total_images = sum(int(u.get("images_used", 0)) for u in users)
    total_free_tier_hits = sum(int(u.get("free_tier_hits", 0)) for u in users)

    return {
        "week_key": window["week_key"],
        "resets_at_utc": window["resets_at_utc"],
        "scan_limit": limits["scan_limit"],
        "image_limit": limits["image_limit"],
        "kv_backed": False,
        "total_scans": total_scans,
        "total_images": total_images,
        "total_free_tier_hits": total_free_tier_hits,
        "users": users,
    }


def reset_user_usage(email: str) -> Dict[str, Any]:
    """Delete current week's quota record for `email`."""
    window = get_current_week_window()
    clean_email = _normalize_email(email)
    key = _quota_key(window["week_key"], clean_email)
    with _STORE_LOCK:
        _WEEKLY_QUOTA_STORE.pop(key, None)
    return {
        "reset": True,
        "email": clean_email,
        "week_key": window["week_key"],
    }
