"""Thread-safe weekly per-user AI quota tracker (ISO-8601 Monday UTC week)."""

from __future__ import annotations

import os
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

DEFAULT_WEEKLY_SCAN_LIMIT = 100
DEFAULT_WEEKLY_IMAGE_LIMIT = 100
DEFAULT_PAID_SPEND_LIMIT_CENTS = 1000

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


def _format_usd(cents: int) -> str:
    return f"{max(0, int(cents or 0)) / 100.0:.2f}"


def estimate_paid_image_cost_cents(provider: str, quality: str = "") -> int:
    """Return conservative estimated cost in cents for one paid owner-key image generation."""
    prov = (provider or "").strip().lower()
    qual = (quality or "").strip().lower()
    if prov == "gemini":
        return 4
    if prov == "openai":
        return 2 if ("low" in qual or "mini" in qual) else 5
    return 0


def get_quota_limits() -> Dict[str, int]:
    """Return configured weekly owner-key limits and lifetime paid spend cap from env vars."""
    return {
        "scan_limit": _parse_positive_int(os.environ.get("OWNER_WEEKLY_SCAN_LIMIT"), DEFAULT_WEEKLY_SCAN_LIMIT),
        "image_limit": _parse_positive_int(os.environ.get("OWNER_WEEKLY_IMAGE_LIMIT"), DEFAULT_WEEKLY_IMAGE_LIMIT),
        "paid_spend_limit_cents": _parse_positive_int(
            os.environ.get("OWNER_PAID_SPEND_LIMIT_CENTS"), DEFAULT_PAID_SPEND_LIMIT_CENTS
        ),
    }


def _quota_key(week_key: str, email: str) -> str:
    return f"quota:{week_key}:{_normalize_email(email)}"


def _spend_key(email: str) -> str:
    return f"spend:total:{_normalize_email(email)}"


def _build_usage_payload(
    email: str,
    access: Optional[Dict[str, Any]],
    record: Optional[Dict[str, Any]],
    spend_record: Optional[Dict[str, Any]],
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

    paid_spend_cents = max(0, int((spend_record or {}).get("total_spend_cents", 0) or 0))
    paid_spend_limit_cents = limits["paid_spend_limit_cents"]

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
        "paid_spend_cents": paid_spend_cents,
        "paid_spend_usd": _format_usd(paid_spend_cents),
        "paid_spend_limit_cents": paid_spend_limit_cents,
        "paid_spend_limit_usd": _format_usd(paid_spend_limit_cents),
        "paid_spend_remaining_cents": None if unlimited_ai else max(0, paid_spend_limit_cents - paid_spend_cents),
        "paid_spend_cap_reached": False if unlimited_ai else (paid_spend_cents >= paid_spend_limit_cents),
        "kv_backed": False,
        "updated_at": updated_at,
    }


def get_user_usage(email: str, access: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Read current weekly quota usage and persistent lifetime paid spend for `email`."""
    window = get_current_week_window()
    limits = get_quota_limits()
    clean_email = _normalize_email(email or (access or {}).get("email", ""))
    key = _quota_key(window["week_key"], clean_email)
    s_key = _spend_key(clean_email)
    with _STORE_LOCK:
        existing = _WEEKLY_QUOTA_STORE.get(key)
        snapshot = dict(existing) if existing else None
        existing_spend = _WEEKLY_QUOTA_STORE.get(s_key)
        spend_snapshot = dict(existing_spend) if existing_spend else None
    return _build_usage_payload(clean_email, access, snapshot, spend_snapshot, window, limits)


def record_user_usage(
    email: str,
    access: Optional[Dict[str, Any]] = None,
    scans_delta: int = 0,
    images_delta: int = 0,
    free_tier_hits_delta: int = 0,
    spend_cents_delta: int = 0,
) -> Dict[str, Any]:
    """Increment weekly usage counters (and persistent spend when delta > 0) for `email`."""
    window = get_current_week_window()
    limits = get_quota_limits()
    clean_email = _normalize_email(email or (access or {}).get("email", ""))
    key = _quota_key(window["week_key"], clean_email)
    s_key = _spend_key(clean_email)
    tier = int((access or {}).get("tier", 0))
    role = str((access or {}).get("role", "guest"))
    now_iso = _utc_now_iso()
    spend_delta = int(spend_cents_delta or 0)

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

        existing_spend = _WEEKLY_QUOTA_STORE.get(s_key)
        if spend_delta > 0:
            spend_record = {
                "email": clean_email,
                "total_spend_cents": max(
                    0, int((existing_spend or {}).get("total_spend_cents", 0)) + spend_delta
                ),
                "updated_at": now_iso,
            }
            _WEEKLY_QUOTA_STORE[s_key] = spend_record
            spend_snapshot = dict(spend_record)
        else:
            spend_snapshot = dict(existing_spend) if existing_spend else None

    return _build_usage_payload(clean_email, access, snapshot, spend_snapshot, window, limits)


def list_all_weekly_usage() -> Dict[str, Any]:
    """List weekly usage across all users merged with persistent lifetime paid spend."""
    window = get_current_week_window()
    limits = get_quota_limits()
    prefix = f"quota:{window['week_key']}:"
    spend_prefix = "spend:total:"

    by_email: Dict[str, Dict[str, Any]] = {}
    spend_by_email: Dict[str, Dict[str, Any]] = {}

    with _STORE_LOCK:
        for k, val in _WEEKLY_QUOTA_STORE.items():
            if k.startswith(prefix) and isinstance(val, dict):
                em = _normalize_email(val.get("email") or k[len(prefix) :])
                by_email[em] = dict(val)
            elif k.startswith(spend_prefix) and isinstance(val, dict):
                em = _normalize_email(val.get("email") or k[len(spend_prefix) :])
                spend_by_email[em] = dict(val)

    for em, row in by_email.items():
        spend_cents = max(0, int((spend_by_email.get(em) or {}).get("total_spend_cents", 0) or 0))
        row["paid_spend_cents"] = spend_cents
        row["paid_spend_usd"] = _format_usd(spend_cents)

    for em, spend_val in spend_by_email.items():
        spend_cents = max(0, int(spend_val.get("total_spend_cents", 0) or 0))
        if spend_cents > 0 and em not in by_email:
            by_email[em] = {
                "email": em,
                "tier": 0,
                "role": "historical",
                "week_key": window["week_key"],
                "scans_used": 0,
                "images_used": 0,
                "free_tier_hits": 0,
                "paid_spend_cents": spend_cents,
                "paid_spend_usd": _format_usd(spend_cents),
                "updated_at": spend_val.get("updated_at") or None,
            }

    users = sorted(
        by_email.values(),
        key=lambda u: (
            -(int(u.get("scans_used", 0)) + int(u.get("images_used", 0))),
            -int(u.get("paid_spend_cents", 0)),
            -int(u.get("free_tier_hits", 0)),
            str(u.get("email", "")),
        ),
    )

    total_scans = sum(int(u.get("scans_used", 0)) for u in users)
    total_images = sum(int(u.get("images_used", 0)) for u in users)
    total_free_tier_hits = sum(int(u.get("free_tier_hits", 0)) for u in users)
    total_spend_cents = sum(int(u.get("paid_spend_cents", 0)) for u in users)
    paid_spend_limit_cents = limits["paid_spend_limit_cents"]

    return {
        "week_key": window["week_key"],
        "resets_at_utc": window["resets_at_utc"],
        "scan_limit": limits["scan_limit"],
        "image_limit": limits["image_limit"],
        "paid_spend_limit_cents": paid_spend_limit_cents,
        "paid_spend_limit_usd": _format_usd(paid_spend_limit_cents),
        "kv_backed": False,
        "total_scans": total_scans,
        "total_images": total_images,
        "total_free_tier_hits": total_free_tier_hits,
        "total_spend_cents": total_spend_cents,
        "total_spend_usd": _format_usd(total_spend_cents),
        "users": users,
    }


def reset_user_usage(email: str, reset_spend: bool = False) -> Dict[str, Any]:
    """Delete current week's quota record for `email`; delete persistent spend only when requested."""
    window = get_current_week_window()
    clean_email = _normalize_email(email)
    key = _quota_key(window["week_key"], clean_email)
    do_reset_spend = bool(reset_spend)
    with _STORE_LOCK:
        _WEEKLY_QUOTA_STORE.pop(key, None)
        if do_reset_spend:
            _WEEKLY_QUOTA_STORE.pop(_spend_key(clean_email), None)
    return {
        "reset": True,
        "reset_spend": do_reset_spend,
        "email": clean_email,
        "week_key": window["week_key"],
    }
