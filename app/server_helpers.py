"""Shared server configuration, auth helpers, secret redaction, and AI key/quota resolution."""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
MAX_BODY_BYTES = 20 * 1024 * 1024  # 20 MB in-memory payload for wardrobe recommendations/scans

FREE_TIER_EXHAUSTED_RE = re.compile(r"quota|rate limit|429|resource_exhausted", re.I)
FREE_TIER_EXHAUSTED_MSG = (
    "Shared Free Tier Vision AI quota is temporarily exhausted (no paid credits were used). "
    "Using Local Smart Scan until Google's Free Tier resets — or add your own API key in Settings."
)


def _load_local_env() -> None:
    """Load key=value pairs from the project root ``.env`` file into ``os.environ``.

    Existing environment variables are preserved and never overwritten.
    """
    env_path = BASE_DIR / ".env"
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, val = line.partition("=")
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val


_load_local_env()

from app.quota import get_user_usage, record_user_usage  # noqa: E402


def _resolve_server_attr(name: str, default: Any) -> Any:
    """Resolve an attribute from ``server`` when loaded so ``unittest.mock.patch`` overrides apply.

    Args:
        name: Attribute name on the top-level ``server`` module.
        default: Fallback object or callable if ``server`` is not loaded or lacks ``name``.

    Returns:
        The attribute bound on ``server`` when present, otherwise ``default``.
    """
    srv = sys.modules.get("server")
    if srv is not None and hasattr(srv, name):
        return getattr(srv, name)
    return default


def _extract_bearer_token(headers: Any) -> tuple[bool, str]:
    """Extract an OAuth Bearer token from HTTP request headers.

    Args:
        headers: HTTP headers mapping (or ``None``).

    Returns:
        A ``(has_bearer_header, token)`` tuple.
    """
    auth_header = str(headers.get("Authorization") or "").strip() if headers else ""
    if not auth_header:
        return False, ""
    if auth_header.lower().startswith("bearer "):
        return True, auth_header[7:].strip()
    return False, ""


def _verify_google_bearer_email(token: str, expected_email: str) -> bool:
    """Verify that a Google OAuth Bearer token belongs to ``expected_email``.

    Checks Google Drive ``about`` first (compatible with ``drive.file`` scope),
    falling back to Google ``tokeninfo`` when Drive ``about`` returns no email.

    Args:
        token: OAuth2 access token string.
        expected_email: Expected lowercase user email address.

    Returns:
        ``True`` if the token resolves to ``expected_email``, otherwise ``False``.
    """
    expected = (expected_email or "").strip().lower()
    if not token or not expected:
        return False

    try:
        about_req = urllib.request.Request(
            "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)",
            headers={"Authorization": f"Bearer {token}"},
            method="GET",
        )
        with urllib.request.urlopen(about_req, timeout=5) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
                drive_email = str((data.get("user") or {}).get("emailAddress") or "").strip().lower()
                if drive_email:
                    return drive_email == expected
    except Exception:
        pass

    try:
        encoded = urllib.parse.quote(token, safe="")
        info_req = urllib.request.Request(
            f"https://oauth2.googleapis.com/tokeninfo?access_token={encoded}",
            method="GET",
        )
        with urllib.request.urlopen(info_req, timeout=5) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
                info_email = str(data.get("email") or "").strip().lower()
                if info_email:
                    return info_email == expected
    except Exception:
        pass

    return False


def _redact_secrets(value: Any, secrets: list[str]) -> Any:
    """Recursively replace any raw secret strings inside JSON-compatible structures.

    Args:
        value: Arbitrary string, list, dict, or primitive value.
        secrets: List of secret strings to replace with ``"[REDACTED]"``.

    Returns:
        Sanitized copy of ``value`` with matching secrets masked.
    """
    active = [s for s in secrets if s and len(s) >= 6]
    if not active:
        return value
    if isinstance(value, str):
        out = value
        for s in active:
            if s in out:
                out = out.replace(s, "[REDACTED]")
        return out
    if isinstance(value, list):
        return [_redact_secrets(item, active) for item in value]
    if isinstance(value, dict):
        return {k: _redact_secrets(v, active) for k, v in value.items()}
    return value


def _get_server_ai_keys() -> Dict[str, str]:
    """Read configured split server-side owner AI keys from environment variables.

    Returns:
        Dictionary with ``gemini_free``, ``gemini_paid``, ``openai``, and ``claude`` keys.
    """
    return {
        "gemini_free": os.environ.get("GEMINI_FREE_API_KEY", "").strip(),
        "gemini_paid": (
            os.environ.get("GEMINI_PAID_API_KEY", "").strip()
            or os.environ.get("GEMINI_API_KEY", "").strip()
        ),
        "openai": os.environ.get("OPENAI_API_KEY", "").strip(),
        "claude": os.environ.get("CLAUDE_API_KEY", "").strip(),
    }


def _scan_quota_warning(usage: Dict[str, Any]) -> str:
    """Format the weekly Paid Tier AI scan quota limit warning message.

    Args:
        usage: User usage dictionary containing ``scans_used`` and ``scan_limit``.

    Returns:
        User-facing quota warning string.
    """
    return (
        f"Weekly Paid Tier AI scan limit reached ({usage['scans_used']}/{usage['scan_limit']} this week). "
        "Resets Monday 00:00 UTC — fell back to Local Smart Scan, or add your own API key in Settings."
    )


def _studio_quota_warning(usage: Dict[str, Any]) -> str:
    """Format the weekly Paid Tier Studio Photo quota limit warning message.

    Args:
        usage: User usage dictionary containing ``images_used`` and ``image_limit``.

    Returns:
        User-facing studio photo quota warning string.
    """
    return (
        f"Weekly Paid Tier Studio Photo limit reached ({usage['images_used']}/{usage['image_limit']} this week). "
        "Resets Monday 00:00 UTC — use $0 Free Cutout or add your own API key in Settings."
    )


def _tryon_quota_warning(usage: Dict[str, Any]) -> str:
    """Format the weekly Paid Tier Virtual Try-On quota limit warning message.

    Args:
        usage: User usage dictionary containing ``images_used`` and ``image_limit``.

    Returns:
        User-facing virtual try-on quota warning string.
    """
    return (
        f"Weekly Paid Tier Virtual Try-On limit reached ({usage['images_used']}/{usage['image_limit']} this week). "
        "Resets Monday 00:00 UTC — or add your own API key in Settings."
    )


def _spend_cap_warning(usage: Dict[str, Any]) -> str:
    """Format the lifetime owner-key Paid Tier spend cap warning message.

    Args:
        usage: User usage dictionary containing ``paid_spend_limit_usd`` and ``paid_spend_usd``.

    Returns:
        User-facing lifetime spend-cap warning string.
    """
    limit_usd = str(usage.get("paid_spend_limit_usd") or "10.00")
    spent_usd = str(usage.get("paid_spend_usd") or "0.00")
    return (
        f"Paid Tier ${limit_usd} studio image budget reached (${spent_usd} / ${limit_usd} lifetime owner key spend). "
        "Browsing, local cutouts, and $0 vision scans continue — or add your own API key in Settings."
    )


def _resolve_effective_ai_keys(
    body: Dict[str, Any],
    access: Dict[str, Any],
    headers: Any = None,
    purpose: str = "vision",
) -> Dict[str, Any]:
    """Resolve personal BYOK keys (always unthrottled) and split/gated owner server keys.

    Args:
        body: Parsed JSON request body potentially containing user BYOK keys.
        access: Access evaluation dictionary returned by ``evaluate_access``.
        headers: HTTP request headers for optional OAuth Bearer verification.
        purpose: Workload category (``"vision"``, ``"image"``, ``"explore"``, or ``"check"``).

    Returns:
        Dictionary of resolved API keys, owner-key flags, quota status flags, and usage snapshot.
    """
    user_gemini = str(body.get("gemini_api_key") or "").strip()
    user_openai = str(body.get("openai_api_key") or "").strip()
    user_claude = str(body.get("claude_api_key") or "").strip()

    has_any_personal = bool(user_gemini or user_openai or user_claude)
    has_personal_image = bool(user_gemini or user_openai)

    server_keys = _get_server_ai_keys()
    features = access.get("features") or {}
    owner_key_allowed = bool(features.get("owner_ai_key"))
    unlimited_ai = bool(features.get("unlimited_ai"))
    email = str(access.get("email") or "")

    if purpose == "vision":
        needs_fallback = (not has_any_personal) and bool(server_keys["gemini_free"])
    elif purpose == "image":
        needs_fallback = (not has_personal_image) and bool(server_keys["gemini_paid"] or server_keys["openai"])
    elif purpose == "explore":
        needs_fallback = (
            ((not has_any_personal) and bool(server_keys["gemini_free"]))
            or ((not has_personal_image) and bool(server_keys["gemini_paid"] or server_keys["openai"]))
        )
    elif purpose == "check":
        needs_fallback = any(server_keys.values())
    else:
        needs_fallback = False

    if owner_key_allowed and needs_fallback:
        has_bearer, token = _extract_bearer_token(headers)
        if has_bearer:
            owner_key_allowed = _verify_google_bearer_email(token, email)
        elif os.environ.get("REQUIRE_OAUTH_FOR_OWNER_KEY", "").strip().lower() == "true":
            owner_key_allowed = False

    gemini_key = user_gemini
    openai_key = user_openai
    claude_key = user_claude
    gemini_image_key: Optional[str] = None
    using_owner_key = False
    used_owner_free_vision = False
    used_owner_paid_image = False
    quota_exceeded = False
    spend_cap_exceeded = False
    quota_warning: Optional[str] = None
    image_quota_exceeded = False
    image_spend_cap_exceeded = False
    image_quota_warning: Optional[str] = None
    usage: Optional[Dict[str, Any]] = None

    if purpose == "check":
        if owner_key_allowed and needs_fallback:
            return {
                "gemini_free_api_key": server_keys["gemini_free"],
                "gemini_paid_api_key": server_keys["gemini_paid"],
                "openai_api_key": server_keys["openai"],
                "claude_api_key": server_keys["claude"],
                "using_owner_key": True,
            }
        return {
            "gemini_free_api_key": "",
            "gemini_paid_api_key": "",
            "openai_api_key": "",
            "claude_api_key": "",
            "using_owner_key": False,
        }

    if owner_key_allowed and needs_fallback:
        usage = get_user_usage(email, access)

    if purpose == "vision":
        if (not has_any_personal) and owner_key_allowed and server_keys["gemini_free"]:
            assert usage is not None
            if (not unlimited_ai) and usage["scans_used"] >= usage["scan_limit"]:
                quota_exceeded = True
                quota_warning = _scan_quota_warning(usage)
            else:
                gemini_key = server_keys["gemini_free"]
                using_owner_key = True
                used_owner_free_vision = True
    elif purpose == "image":
        if (not has_personal_image) and owner_key_allowed and (server_keys["gemini_paid"] or server_keys["openai"]):
            assert usage is not None
            if (not unlimited_ai) and usage.get("paid_spend_cap_reached"):
                quota_exceeded = True
                spend_cap_exceeded = True
                quota_warning = _spend_cap_warning(usage)
            elif (not unlimited_ai) and usage["images_used"] >= usage["image_limit"]:
                quota_exceeded = True
                quota_warning = _studio_quota_warning(usage)
            else:
                if server_keys["gemini_paid"]:
                    gemini_key = server_keys["gemini_paid"]
                if server_keys["openai"]:
                    openai_key = server_keys["openai"]
                using_owner_key = True
                used_owner_paid_image = True
    elif purpose == "explore":
        gemini_image_key = user_gemini if has_personal_image else ""
        if (not has_any_personal) and owner_key_allowed and server_keys["gemini_free"]:
            assert usage is not None
            if (not unlimited_ai) and usage["scans_used"] >= usage["scan_limit"]:
                quota_exceeded = True
                quota_warning = _scan_quota_warning(usage)
            else:
                gemini_key = server_keys["gemini_free"]
                using_owner_key = True
                used_owner_free_vision = True
        if (not has_personal_image) and owner_key_allowed and (server_keys["gemini_paid"] or server_keys["openai"]):
            assert usage is not None
            if (not unlimited_ai) and usage.get("paid_spend_cap_reached"):
                image_quota_exceeded = True
                image_spend_cap_exceeded = True
                image_quota_warning = _spend_cap_warning(usage)
                gemini_image_key = ""
            elif (not unlimited_ai) and usage["images_used"] >= usage["image_limit"]:
                image_quota_exceeded = True
                image_quota_warning = _studio_quota_warning(usage)
                gemini_image_key = ""
            else:
                gemini_image_key = server_keys["gemini_paid"]
                if server_keys["openai"]:
                    openai_key = server_keys["openai"]
                using_owner_key = True
                used_owner_paid_image = True

    return {
        "gemini_api_key": gemini_key,
        "gemini_image_api_key": gemini_image_key,
        "openai_api_key": openai_key,
        "claude_api_key": claude_key,
        "using_owner_key": using_owner_key,
        "used_owner_free_vision": used_owner_free_vision,
        "used_owner_paid_image": used_owner_paid_image,
        "quota_exceeded": quota_exceeded,
        "spend_cap_exceeded": spend_cap_exceeded,
        "quota_warning": quota_warning,
        "image_quota_exceeded": image_quota_exceeded,
        "image_spend_cap_exceeded": image_spend_cap_exceeded,
        "image_quota_warning": image_quota_warning,
        "quota": usage,
    }


def _apply_vision_usage_tracking(
    result: Dict[str, Any],
    eff_keys: Dict[str, Any],
    access: Dict[str, Any],
    *,
    source_key: str = "ai_source",
    charge_when_no_warning: bool = True,
) -> Dict[str, Any]:
    """Attach quota/free-tier flags and increment weekly counters when owner Free Vision ran.

    Args:
        result: Endpoint response dictionary (mutated in place with warning/quota flags).
        eff_keys: Effective key resolution dictionary from ``_resolve_effective_ai_keys``.
        access: Access evaluation dictionary from ``evaluate_access``.
        source_key: Key inside ``result`` indicating the AI execution source.
        charge_when_no_warning: Whether to charge a scan when no warning occurred and the
            source is not a local fallback.

    Returns:
        Updated user quota/usage dictionary.
    """
    email = str(access.get("email") or "")
    if eff_keys.get("quota_exceeded"):
        result["quota_exceeded"] = True
        result["ai_warning"] = eff_keys.get("quota_warning")
        return get_user_usage(email, access)

    if eff_keys.get("used_owner_free_vision"):
        warn = str(result.get("ai_warning") or "")
        if warn and FREE_TIER_EXHAUSTED_RE.search(warn):
            result["free_tier_exhausted"] = True
            result["ai_warning"] = FREE_TIER_EXHAUSTED_MSG
            return record_user_usage(email, access, free_tier_hits_delta=1)
        src = str(result.get(source_key) or "")
        if src == "gemini" or (charge_when_no_warning and not warn and src not in ("quality-check", "local-smart-scan", "local", "smart-engine")):
            return record_user_usage(email, access, scans_delta=1)

    return get_user_usage(email, access)
