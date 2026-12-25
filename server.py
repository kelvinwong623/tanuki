"""Stateless HTTP server and compute-only API for Tanuki.

Zero user wardrobe data, photos, or accounts are stored on the server.
All user wardrobe items, images, and saved outfits reside exclusively
in the user's browser (IndexedDB) or the user's own Google Drive.
"""

from __future__ import annotations

import json
import mimetypes
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Optional


def _load_local_env() -> None:
    """Load key=value pairs from a local .env file into os.environ if not already set."""
    env_path = Path(__file__).resolve().parent / ".env"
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

from app.access import evaluate_access, verify_site_password
from app.ai_stylist import (
    DEFAULT_SUBCATEGORIES,
    TEXT_VISION_FEATURES,
    TREND_PROFILES,
    _format_about_me_prompt_block,
    _infer_color_hex_from_product_text,
    analyze_garment,
    check_ai_features,
    check_gemini_features,
    fetch_product_from_url,
    generate_explore_look,
    generate_outfit_tryon,
    generate_studio_garment_photo,
    generate_trend_tryon,
    generate_weekly_explore_looks,
    match_outfit_photo,
    ping_gemini_api_key_zero_cost,
    plan_trip_packing,
    recommend_outfits,
    shop_fit_check,
    suggest_wardrobe_additions,
    validate_person_photo,
    verify_ai_api_key,
    verify_gemini_api_key,
)
from app.color_utils import FASHION_COLORS
from app.quota import (
    estimate_paid_image_cost_cents,
    get_quota_limits,
    get_user_usage,
    list_all_weekly_usage,
    record_user_usage,
    reset_user_usage,
)
from app.starter_wardrobe import build_starter_bundle
from app.weather import fetch_weather_for_city, fetch_weather_for_coords, search_cities

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
MAX_BODY_BYTES = 20 * 1024 * 1024  # 20 MB in-memory payload for wardrobe recommendations/scans

FREE_TIER_EXHAUSTED_RE = re.compile(r"quota|rate limit|429|resource_exhausted", re.I)
FREE_TIER_EXHAUSTED_MSG = (
    "Shared Free Tier Vision AI quota is temporarily exhausted (no paid credits were used). "
    "Using Local Smart Scan until Google's Free Tier resets — or add your own API key in Settings."
)


def _extract_bearer_token(headers: Any) -> tuple[bool, str]:
    """Return (has_bearer_header, token) from an Authorization header."""
    auth_header = str(headers.get("Authorization") or "").strip() if headers else ""
    if not auth_header:
        return False, ""
    if auth_header.lower().startswith("bearer "):
        return True, auth_header[7:].strip()
    return False, ""


def _verify_google_bearer_email(token: str, expected_email: str) -> bool:
    """Verify a Google OAuth Bearer token matches `expected_email`.

    Checks Drive `about` first (works with `drive.file` scope), and falls back to
    Google `tokeninfo` only when Drive `about` returns no email.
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
    """Recursively replace any raw secret string inside JSON-compatible values."""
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
    """Return configured split server-side AI keys from environment."""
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
    return (
        f"Weekly Paid Tier AI scan limit reached ({usage['scans_used']}/{usage['scan_limit']} this week). "
        "Resets Monday 00:00 UTC — fell back to Local Smart Scan, or add your own API key in Settings."
    )


def _studio_quota_warning(usage: Dict[str, Any]) -> str:
    return (
        f"Weekly Paid Tier Studio Photo limit reached ({usage['images_used']}/{usage['image_limit']} this week). "
        "Resets Monday 00:00 UTC — use $0 Free Cutout or add your own API key in Settings."
    )


def _tryon_quota_warning(usage: Dict[str, Any]) -> str:
    return (
        f"Weekly Paid Tier Virtual Try-On limit reached ({usage['images_used']}/{usage['image_limit']} this week). "
        "Resets Monday 00:00 UTC — or add your own API key in Settings."
    )


def _spend_cap_warning(usage: Dict[str, Any]) -> str:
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
    """Resolve personal BYOK keys (always unthrottled) and split/gated owner server keys."""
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
    """Attach quota/free-tier flags and increment weekly counters when owner Free Vision key ran."""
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


class TanukiStatelessHandler(BaseHTTPRequestHandler):
    """Thread-safe stateless HTTP request handler."""

    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        if os.environ.get("TANUKI_QUIET") != "1" and os.environ.get("ATELIER_QUIET") != "1":
            super().log_message(format, *args)

    def _send_json(self, status: int, payload: Any) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path: Path, cache_control: str = "no-cache") -> None:
        if not path.is_file():
            self._send_json(404, {"error": "File not found."})
            return
        mime, _ = mimetypes.guess_type(str(path))
        if path.suffix.lower() == ".svg":
            mime = "image/svg+xml"
        elif path.suffix.lower() == ".js":
            mime = "application/javascript; charset=utf-8"
        elif path.suffix.lower() == ".css":
            mime = "text/css; charset=utf-8"
        elif path.suffix.lower() == ".html":
            mime = "text/html; charset=utf-8"
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache_control)
        self.end_headers()
        self.wfile.write(data)

    def _read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        if length > MAX_BODY_BYTES:
            raise ValueError("Request payload exceeds 20 MB limit.")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        try:
            if path == "/api/health":
                server_keys = _get_server_ai_keys()
                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "storage_mode": "zero-server-storage",
                        "has_server_free_vision_key": bool(server_keys["gemini_free"]),
                        "has_server_paid_image_key": bool(server_keys["gemini_paid"] or server_keys["openai"]),
                        "has_server_gemini_key": bool(server_keys["gemini_free"] or server_keys["gemini_paid"]),
                        "has_server_openai_key": bool(server_keys["openai"]),
                        "has_server_claude_key": bool(server_keys["claude"]),
                    },
                )
                return

            if path == "/api/config":
                server_keys = _get_server_ai_keys()
                limits = get_quota_limits()
                self._send_json(
                    200,
                    {
                        "google_client_id": os.environ.get("GOOGLE_CLIENT_ID", "").strip(),
                        "has_server_free_vision_key": bool(server_keys["gemini_free"]),
                        "has_server_paid_image_key": bool(server_keys["gemini_paid"] or server_keys["openai"]),
                        "has_server_gemini_key": bool(server_keys["gemini_free"] or server_keys["gemini_paid"]),
                        "has_server_openai_key": bool(server_keys["openai"]),
                        "has_server_claude_key": bool(server_keys["claude"]),
                        "owner_weekly_scan_limit": limits["scan_limit"],
                        "owner_weekly_image_limit": limits["image_limit"],
                        "owner_paid_spend_limit_cents": limits["paid_spend_limit_cents"],
                        "owner_paid_spend_limit_usd": f"{limits['paid_spend_limit_cents'] / 100.0:.2f}",
                        "kv_quota_enabled": False,
                        "storage_policy": "zero-server-storage",
                        "default_subcategories": DEFAULT_SUBCATEGORIES,
                        "fashion_colors": [
                            {"name": n, "hex": h, "undertone": u, "is_neutral": neu}
                            for (n, h, u, neu) in FASHION_COLORS
                        ],
                    },
                )
                return

            if path == "/api/quota":
                user_email = str(
                    self.headers.get("X-Tanuki-User-Email")
                    or self.headers.get("X-Atelier-User-Email")
                    or (query.get("email") or [""])[0]
                    or ""
                )
                dev_tier = self.headers.get("X-Tanuki-Dev-Tier") or self.headers.get("X-Atelier-Dev-Tier")
                access = evaluate_access(user_email, dev_tier_override=dev_tier)
                if not access["allowed"]:
                    self._send_json(403, access)
                    return
                server_keys = _get_server_ai_keys()
                usage = get_user_usage(access["email"], access)
                self._send_json(
                    200,
                    {
                        **usage,
                        "has_server_free_vision_key": bool(server_keys["gemini_free"]),
                        "has_server_paid_image_key": bool(server_keys["gemini_paid"] or server_keys["openai"]),
                        "has_server_openai_key": bool(server_keys["openai"]),
                        "has_server_claude_key": bool(server_keys["claude"]),
                    },
                )
                return

            if path == "/api/admin/usage":
                user_email = str(
                    self.headers.get("X-Tanuki-User-Email")
                    or self.headers.get("X-Atelier-User-Email")
                    or (query.get("email") or [""])[0]
                    or ""
                )
                dev_tier = self.headers.get("X-Tanuki-Dev-Tier") or self.headers.get("X-Atelier-Dev-Tier")
                access = evaluate_access(user_email, dev_tier_override=dev_tier)
                if not access["allowed"] or not access.get("is_admin"):
                    self._send_json(403, {"error": "Admin access required."})
                    return
                self._send_json(200, list_all_weekly_usage())
                return

            if path == "/api/trends":
                self._send_json(
                    200,
                    {
                        "trends": [
                            {"key": k, "label": v["label"], "description": v["description"]}
                            for k, v in TREND_PROFILES.items()
                        ]
                    },
                )
                return

            if path == "/api/weekly-trends":
                wt_file = STATIC_DIR / "weekly-trends.json"
                if wt_file.exists():
                    self._send_json(200, json.loads(wt_file.read_text(encoding="utf-8")))
                else:
                    self._send_json(200, {"week_key": "", "looks": []})
                return

            if path == "/api/starter-wardrobe":
                self._send_json(200, build_starter_bundle())
                return

            if path == "/api/cities":
                q = (query.get("q") or [""])[0]
                self._send_json(200, {"cities": search_cities(q, limit=8)})
                return

            if path == "/api/weather":
                city = (query.get("city") or [""])[0]
                lat_str = (query.get("lat") or [""])[0]
                lon_str = (query.get("lon") or [""])[0]
                label = (query.get("label") or [city])[0]
                date_str = (query.get("date") or [""])[0]
                try:
                    if lat_str and lon_str:
                        wx = fetch_weather_for_coords(float(lat_str), float(lon_str), label, date_str)
                    else:
                        wx = fetch_weather_for_city(city, date_str)
                    self._send_json(200, wx)
                except Exception as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path.startswith("/static/"):
                rel = path[len("/static/") :]
                static_root = STATIC_DIR.resolve()
                target = (static_root / rel).resolve()
                if not str(target).startswith(str(static_root)):
                    self._send_json(403, {"error": "Invalid path."})
                    return
                self._send_file(target, cache_control="no-cache")
                return

            # Also serve static assets from root (matches Cloudflare Pages output layout)
            rel_root = path.lstrip("/")
            if rel_root:
                static_root = STATIC_DIR.resolve()
                root_candidate = (static_root / rel_root).resolve()
                if str(root_candidate).startswith(str(static_root)) and root_candidate.is_file():
                    self._send_file(root_candidate, cache_control="no-cache")
                    return

            self._send_file(STATIC_DIR / "index.html", cache_control="no-cache")
        except Exception as exc:
            self._send_json(500, {"error": f"Server error: {exc}"})

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json_body()
        except ValueError as exc:
            self._send_json(400, {"error": str(exc)})
            return
        except json.JSONDecodeError:
            self._send_json(400, {"error": "Invalid JSON body."})
            return

        server_keys = _get_server_ai_keys()
        server_secret_list = list(server_keys.values())

        try:
            if path == "/api/access/unlock":
                ok = verify_site_password(str(body.get("password", "")))
                if not ok:
                    self._send_json(403, {"unlocked": False, "error": "Incorrect password. Please try again."})
                    return
                self._send_json(200, {"unlocked": True})
                return

            if path == "/api/access/verify":
                access = evaluate_access(str(body.get("email", "")))
                self._send_json(200 if access["allowed"] else 403, access)
                return

            if path == "/api/admin/usage/reset":
                user_email = str(
                    self.headers.get("X-Tanuki-User-Email")
                    or self.headers.get("X-Atelier-User-Email")
                    or body.get("user_email")
                    or ""
                )
                dev_tier = self.headers.get("X-Tanuki-Dev-Tier") or self.headers.get("X-Atelier-Dev-Tier")
                access = evaluate_access(user_email, dev_tier_override=dev_tier)
                if not access["allowed"] or not access.get("is_admin"):
                    self._send_json(403, {"error": "Admin access required."})
                    return
                target_email = str(body.get("email") or access.get("email") or "")
                reset_res = reset_user_usage(target_email, reset_spend=bool(body.get("reset_spend")))
                self._send_json(200, {**reset_res, "usage": list_all_weekly_usage()})
                return

            if path in (
                "/api/ai/verify-key",
                "/api/ai/check-features",
                "/api/analyze",
                "/api/match-outfit-photo",
                "/api/shop-fit-check",
                "/api/studio-photo",
                "/api/recommend",
                "/api/trip-plan",
                "/api/suggest-pieces",
                "/api/explore-generate",
                "/api/explore-weekly",
                "/api/validate-person-photo",
                "/api/explore-tryon",
                "/api/outfit-tryon",
            ):
                user_email = str(
                    self.headers.get("X-Tanuki-User-Email")
                    or self.headers.get("X-Atelier-User-Email")
                    or body.get("user_email")
                    or ""
                )
                dev_tier = self.headers.get("X-Tanuki-Dev-Tier") or self.headers.get("X-Atelier-Dev-Tier")
                access = evaluate_access(user_email, dev_tier_override=dev_tier)
                if not access["allowed"]:
                    self._send_json(403, access)
                    return
                if path == "/api/trip-plan" and not access.get("features", {}).get("trip_planner"):
                    self._send_json(
                        403,
                        {
                            "error": "Trip Planner is a Tier 2 (Paid) or Tier 3 (Admin) feature. Sign in with a Paid or Admin account to unlock it.",
                            "required_tier": 2,
                            "current_tier": access.get("tier", 0),
                        },
                    )
                    return
                if path == "/api/suggest-pieces" and not access.get("features", {}).get("piece_suggester"):
                    self._send_json(
                        403,
                        {
                            "error": "Piece Suggester is a Tier 2 (Paid) or Tier 3 (Admin) feature. Sign in with a Paid or Admin account to unlock it.",
                            "required_tier": 2,
                            "current_tier": access.get("tier", 0),
                        },
                    )
                    return
                if path in ("/api/explore-generate", "/api/explore-weekly", "/api/explore-tryon") and not access.get("features", {}).get("fashion_trends"):
                    self._send_json(
                        403,
                        {
                            "error": "Fashion Trends is available on Tier 1 (Free), Tier 2 (Paid), and Tier 3 (Admin) accounts. Sign in with an allowlisted Google account to unlock it.",
                            "required_tier": 1,
                            "current_tier": access.get("tier", 0),
                        },
                    )
                    return
                if path == "/api/outfit-tryon" and access.get("is_guest"):
                    self._send_json(
                        403,
                        {
                            "error": "Virtual Try-On is available on Tier 1+ signed-in accounts with Paid Gemini or OpenAI image credits (or Paid/Admin Owner Paid Image Key).",
                            "required_tier": 1,
                            "current_tier": access.get("tier", 0),
                        },
                    )
                    return

            if path == "/api/ai/verify-key":
                provider = str(body.get("provider") or "gemini").strip().lower()
                api_key = str(
                    body.get("api_key")
                    or body.get(f"{provider}_api_key")
                    or body.get("gemini_api_key")
                    or ""
                )
                result = verify_ai_api_key(provider=provider, api_key=api_key)
                self._send_json(200 if result.get("valid") else 400, result)
                return

            if path == "/api/ai/check-features":
                provider = str(body.get("provider") or "gemini").strip().lower()
                is_zero_cost = bool(body.get("zero_cost"))
                personal_key = str(
                    body.get("api_key")
                    or (body.get(f"{provider}_api_key") if provider in ("gemini", "openai", "claude") else "")
                    or (body.get("gemini_api_key") if provider == "gemini" else "")
                    or ""
                ).strip()
                effective_provider = provider
                if not personal_key and provider == "auto":
                    for cand in ("gemini", "openai", "claude"):
                        cand_key = str(body.get(f"{cand}_api_key") or "").strip()
                        if cand_key:
                            personal_key = cand_key
                            effective_provider = cand
                            break

                if is_zero_cost and effective_provider in ("gemini", "auto"):
                    zero_cost_note = (
                        "Verified via GET /v1beta/models (0 tokens, $0.00). Model listing confirms "
                        "key authentication and model visibility; billing status itself is only "
                        "checked by Google on a real image call."
                    )
                    if personal_key:
                        ping_res = ping_gemini_api_key_zero_cost(personal_key)
                        result = _redact_secrets(
                            {**ping_res, "provider": "gemini", "using_owner_key": False},
                            [personal_key, *server_secret_list],
                        )
                        self._send_json(200 if result.get("valid") else 400, result)
                        return

                    wants_owner_key = bool(body.get("use_owner_key")) or bool(
                        access.get("features", {}).get("owner_ai_key")
                    )
                    if wants_owner_key:
                        eff_keys = _resolve_effective_ai_keys({}, access, self.headers, purpose="check")
                        if eff_keys.get("using_owner_key"):
                            free_key = eff_keys.get("gemini_free_api_key", "")
                            paid_key = eff_keys.get("gemini_paid_api_key", "")
                            free_res = ping_gemini_api_key_zero_cost(free_key)
                            paid_res = ping_gemini_api_key_zero_cost(paid_key)
                            valid = bool(free_res["valid"] or paid_res["valid"])
                            result = {
                                "valid": valid,
                                "provider": "gemini",
                                "zero_cost": True,
                                "using_owner_key": True,
                                "split_keys": True,
                                "free_vision_key": dict(free_res),
                                "paid_image_key": dict(paid_res),
                                "note": zero_cost_note,
                            }
                            if not valid:
                                result["error"] = (
                                    free_res.get("error")
                                    or paid_res.get("error")
                                    or "No Gemini API key available."
                                )
                            result = _redact_secrets(result, server_secret_list)
                            self._send_json(200 if valid else 400, result)
                            return

                    unconfigured = {
                        "configured": False,
                        "valid": False,
                        "zero_cost": True,
                        "model_count": 0,
                        "flash_model": None,
                        "image_model": None,
                        "error": "Key not configured.",
                    }
                    self._send_json(
                        400,
                        {
                            "valid": False,
                            "provider": "gemini",
                            "zero_cost": True,
                            "using_owner_key": False,
                            "split_keys": False,
                            "free_vision_key": dict(unconfigured),
                            "paid_image_key": dict(unconfigured),
                            "error": "No Gemini API key available. Enter a personal API key or sign in with a Paid/Admin account.",
                        },
                    )
                    return

                if personal_key:
                    if effective_provider == "auto":
                        effective_provider = "gemini"
                    result = check_ai_features(provider=effective_provider, api_key=personal_key)
                    result["using_owner_key"] = False
                    self._send_json(200 if result.get("valid") else 400, result)
                    return

                wants_owner_key = bool(body.get("use_owner_key")) or bool(
                    access.get("features", {}).get("owner_ai_key")
                )
                if wants_owner_key:
                    eff_keys = _resolve_effective_ai_keys({}, access, self.headers, purpose="check")
                    if eff_keys.get("using_owner_key"):
                        free_key = eff_keys.get("gemini_free_api_key", "")
                        paid_key = eff_keys.get("gemini_paid_api_key", "")

                        if provider in ("gemini", "auto") and (free_key or paid_key):
                            if free_key and paid_key:
                                free_res = check_ai_features(provider="gemini", api_key=free_key)
                                paid_res = check_ai_features(provider="gemini", api_key=paid_key)
                                tv = free_res.get("text_vision") or {}
                                ig = paid_res.get("image_gen") or {}
                                valid = bool(tv.get("ok") or ig.get("ok"))
                                result = {
                                    "valid": valid,
                                    "provider": "gemini",
                                    "error": None if valid else (tv.get("error") or ig.get("error")),
                                    "text_vision": tv,
                                    "image_gen": ig,
                                    "using_owner_key": True,
                                    "split_keys": True,
                                }
                            elif free_key:
                                result = check_ai_features(provider="gemini", api_key=free_key)
                                result["using_owner_key"] = True
                                result["split_keys"] = False
                            else:
                                paid_res = check_ai_features(provider="gemini", api_key=paid_key)
                                ig = paid_res.get("image_gen") or {}
                                tv_err = "GEMINI_FREE_API_KEY not set — Paid key is reserved strictly for Studio Images."
                                tv = {
                                    "ok": False,
                                    "model": None,
                                    "features": list(TEXT_VISION_FEATURES),
                                    "error": tv_err,
                                }
                                valid = bool(ig.get("ok"))
                                result = {
                                    "valid": valid,
                                    "provider": "gemini",
                                    "error": None if valid else tv_err,
                                    "text_vision": tv,
                                    "image_gen": ig,
                                    "using_owner_key": True,
                                    "split_keys": True,
                                }
                            result = _redact_secrets(result, server_secret_list)
                            self._send_json(200 if result.get("valid") else 400, result)
                            return

                        resolved_key = ""
                        resolved_provider = provider
                        if provider == "auto":
                            for cand in ("openai", "claude"):
                                cand_key = eff_keys.get(f"{cand}_api_key", "")
                                if cand_key:
                                    resolved_key = cand_key
                                    resolved_provider = cand
                                    break
                        elif provider in ("openai", "claude"):
                            resolved_key = eff_keys.get(f"{provider}_api_key", "")
                        if resolved_key:
                            result = check_ai_features(provider=resolved_provider, api_key=resolved_key)
                            result["using_owner_key"] = True
                            result = _redact_secrets(result, [resolved_key, *server_secret_list])
                            self._send_json(200 if result.get("valid") else 400, result)
                            return

                self._send_json(
                    400,
                    {
                        "valid": False,
                        "provider": provider,
                        "using_owner_key": False,
                        "text_vision": {"ok": False, "model": None, "error": "No API key available."},
                        "image_gen": {"ok": False, "model": None, "paid_tier_required": False, "unsupported_by_provider": provider == "claude", "error": "No API key available."},
                        "error": "No API key available. Enter a personal API key or sign in with a Paid/Admin account.",
                    },
                )
                return

            if path == "/api/studio-photo":
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers, purpose="image")
                if eff_keys.get("quota_exceeded"):
                    self._send_json(
                        200,
                        {
                            "imageUrl": None,
                            "provider": None,
                            "quota_exceeded": True,
                            "spend_cap_exceeded": bool(eff_keys.get("spend_cap_exceeded")),
                            "warning": eff_keys.get("quota_warning"),
                            "quota": eff_keys.get("quota"),
                        },
                    )
                    return
                result = generate_studio_garment_photo(
                    image_data=str(body.get("image_data", "")),
                    side=str(body.get("side", "front")),
                    item_name=str(body.get("item_name", "")),
                    category=str(body.get("category", "")),
                    subcategory=str(body.get("subcategory", "")),
                    primary_color=str(body.get("primary_color", "")),
                    extra_context=str(body.get("extra_context", "")),
                    ai_provider=str(body.get("ai_provider", "")),
                    image_provider=str(body.get("image_provider", "")),
                    gemini_api_key=eff_keys["gemini_api_key"],
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                )
                if eff_keys["using_owner_key"]:
                    result = _redact_secrets(result, server_secret_list)
                if eff_keys["used_owner_paid_image"] and bool(result.get("imageUrl")):
                    provider_used = str(result.get("provider") or result.get("imageProvider") or "gemini").strip().lower()
                    spend_delta = estimate_paid_image_cost_cents(provider_used)
                    quota = record_user_usage(
                        access["email"], access, images_delta=1, spend_cents_delta=spend_delta
                    )
                else:
                    quota = get_user_usage(access["email"], access)
                result["quota"] = quota
                self._send_json(200, result)
                return

            if path == "/api/suggest-pieces":
                wardrobe = body.get("wardrobe") or []
                if not isinstance(wardrobe, list):
                    self._send_json(400, {"error": "Wardrobe must be a list of items."})
                    return
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers, purpose="vision")
                result = suggest_wardrobe_additions(
                    wardrobe=wardrobe,
                    goal=str(body.get("goal", "expand_style")),
                    trend=str(body.get("trend", "balanced")),
                    category=str(body.get("category", "all")),
                    deal_pref=str(body.get("deal_pref", "any")),
                    max_budget=str(body.get("max_budget", "")),
                    style_note=str(body.get("style_note", "")),
                    gemini_api_key=eff_keys["gemini_api_key"],
                    ai_provider=str(body.get("ai_provider", "")),
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                    about_me=body.get("about_me") if isinstance(body.get("about_me"), dict) else None,
                )
                if eff_keys["using_owner_key"]:
                    result = _redact_secrets(result, server_secret_list)
                result["quota"] = _apply_vision_usage_tracking(
                    result, eff_keys, access, source_key="source", charge_when_no_warning=False
                )
                self._send_json(200, result)
                return

            if path == "/api/trip-plan":
                wardrobe = body.get("wardrobe") or []
                if not isinstance(wardrobe, list):
                    self._send_json(400, {"error": "Wardrobe must be a list of items."})
                    return
                occasions = body.get("occasions")
                occ_list = occasions if isinstance(occasions, list) else [str(occasions or "")]
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers, purpose="vision")
                result = plan_trip_packing(
                    wardrobe=wardrobe,
                    destination=str(body.get("destination", "")),
                    days=int(body.get("days", 4)),
                    occasions=occ_list,
                    temp_f=int(body.get("temp_f", 68)),
                    condition=str(body.get("condition", "mild")),
                    strategy=str(body.get("strategy", "minimalist")),
                    trend=str(body.get("trend", "balanced")),
                    gemini_api_key=eff_keys["gemini_api_key"],
                    ai_provider=str(body.get("ai_provider", "")),
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                    about_me=body.get("about_me") if isinstance(body.get("about_me"), dict) else None,
                )
                if eff_keys["using_owner_key"]:
                    result = _redact_secrets(result, server_secret_list)
                result["quota"] = _apply_vision_usage_tracking(
                    result, eff_keys, access, source_key="source", charge_when_no_warning=bool(wardrobe)
                )
                self._send_json(200, result)
                return

            if path == "/api/analyze":
                def _parse_img(raw_val: Any) -> tuple[Optional[str], str]:
                    s = str(raw_val or "")
                    if not s:
                        return None, "image/jpeg"
                    if s.startswith("data:"):
                        header, _, enc = s.partition(",")
                        m = re.match(r"data:([^;]+)", header)
                        return (enc or None), (m.group(1) if m else "image/jpeg")
                    return s, "image/jpeg"

                image_b64, mime = _parse_img(body.get("image_data"))
                back_b64, back_mime = _parse_img(body.get("back_image_data"))
                raw_hexes = body.get("extracted_hexes")
                hex_list = [str(x) for x in raw_hexes] if isinstance(raw_hexes, list) else None
                existing_subcats = body.get("existing_subcategories")
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers, purpose="vision")
                result = analyze_garment(
                    image_b64=image_b64,
                    mime_type=mime,
                    back_image_b64=back_b64,
                    back_mime_type=back_mime,
                    user_category=str(body.get("user_category", "")),
                    image_stats=body.get("image_stats") if isinstance(body.get("image_stats"), dict) else None,
                    filename=str(body.get("filename", "")),
                    hint=str(body.get("hint", "")),
                    dominant_hex=str(body.get("dominant_hex", "#3F3F46")),
                    secondary_hex=str(body.get("secondary_hex", "")),
                    extracted_hexes=hex_list,
                    existing_subcategories=existing_subcats if isinstance(existing_subcats, dict) else None,
                    gemini_api_key=eff_keys["gemini_api_key"],
                    ai_provider=str(body.get("ai_provider", "")),
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                )
                if eff_keys["using_owner_key"]:
                    result = _redact_secrets(result, server_secret_list)
                quota = _apply_vision_usage_tracking(
                    result, eff_keys, access, source_key="ai_source", charge_when_no_warning=True
                )
                self._send_json(200, {"analysis": result, "quota": quota})
                return

            if path == "/api/match-outfit-photo":
                image_data = str(body.get("image_data") or "").strip()
                if not image_data:
                    self._send_json(400, {"error": "Outfit photo (image_data) is required."})
                    return
                wardrobe = body.get("wardrobe") or []
                if not isinstance(wardrobe, list):
                    self._send_json(400, {"error": "Wardrobe must be a list of items."})
                    return
                raw_bands = body.get("color_bands")
                color_bands = raw_bands if isinstance(raw_bands, dict) else None
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers, purpose="vision")
                result = match_outfit_photo(
                    image_data=image_data,
                    wardrobe=wardrobe,
                    color_bands=color_bands,
                    gemini_api_key=eff_keys["gemini_api_key"],
                    ai_provider=str(body.get("ai_provider", "")),
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                )
                if eff_keys["using_owner_key"]:
                    result = _redact_secrets(result, server_secret_list)
                quota = _apply_vision_usage_tracking(
                    result, eff_keys, access, source_key="source", charge_when_no_warning=False
                )
                self._send_json(200, {**result, "quota": quota})
                return

            if path == "/api/shop-fit-check":
                image_data = str(body.get("image_data") or "").strip()
                product_url = str(body.get("product_url") or "").strip()
                raw_override = body.get("candidate_override")
                has_valid_override = isinstance(raw_override, dict) and bool(
                    str(raw_override.get("category") or "").strip()
                    or str(raw_override.get("name") or "").strip()
                )
                if not image_data and not has_valid_override and not product_url:
                    self._send_json(
                        400,
                        {"error": "Garment photo (image_data), product_url, or candidate_override (with category or name) is required."},
                    )
                    return
                raw_wardrobe = body.get("wardrobe")
                if raw_wardrobe is None:
                    wardrobe = []
                elif not isinstance(raw_wardrobe, list):
                    self._send_json(400, {"error": "Wardrobe must be a list of items."})
                    return
                else:
                    wardrobe = raw_wardrobe

                raw_hexes = body.get("extracted_hexes")
                hex_list = [str(x) for x in raw_hexes] if isinstance(raw_hexes, list) else None
                try:
                    raw_temp = body.get("temp_f")
                    temp_f = int(raw_temp) if raw_temp not in (None, "") else 68
                except (TypeError, ValueError):
                    temp_f = 68

                raw_about_me = body.get("about_me") if isinstance(body.get("about_me"), dict) else None
                if has_valid_override:
                    has_about_me_text = bool(_format_about_me_prompt_block(raw_about_me))
                    eff_keys = (
                        _resolve_effective_ai_keys(body, access, self.headers, purpose="vision")
                        if has_about_me_text
                        else {
                            "gemini_api_key": "",
                            "openai_api_key": "",
                            "claude_api_key": "",
                            "using_owner_key": False,
                            "used_owner_free_vision": False,
                            "quota_exceeded": False,
                        }
                    )
                    result = shop_fit_check(
                        image_data=image_data,
                        wardrobe=wardrobe,
                        user_category=str(body.get("user_category") or ""),
                        hint=str(body.get("hint") or ""),
                        filename=str(body.get("filename") or ""),
                        dominant_hex=str(body.get("dominant_hex") or "#3F3F46"),
                        secondary_hex=str(body.get("secondary_hex") or ""),
                        extracted_hexes=hex_list,
                        occasion=str(body.get("occasion") or ""),
                        temp_f=temp_f,
                        condition=str(body.get("condition") or "mild"),
                        trend=str(body.get("trend") or "balanced"),
                        candidate_override=raw_override,
                        gemini_api_key=eff_keys["gemini_api_key"],
                        ai_provider=str(body.get("ai_provider") or ""),
                        openai_api_key=eff_keys["openai_api_key"],
                        claude_api_key=eff_keys["claude_api_key"],
                        about_me=raw_about_me,
                    )
                    if eff_keys["using_owner_key"]:
                        result = _redact_secrets(result, server_secret_list)
                    quota = (
                        _apply_vision_usage_tracking(
                            result, eff_keys, access, source_key="ai_source", charge_when_no_warning=False
                        )
                        if has_about_me_text
                        else get_user_usage(access["email"], access)
                    )
                    self._send_json(200, {**result, "quota": quota})
                    return

                product_meta: Optional[Dict[str, Any]] = None
                url_warning: Optional[str] = None
                effective_image_data = image_data
                effective_hint = str(body.get("hint") or "").strip()
                raw_dom_hex = str(body.get("dominant_hex") or "").strip()
                effective_dom_hex = raw_dom_hex or "#3F3F46"

                if product_url:
                    fetched = fetch_product_from_url(product_url)
                    if fetched.get("invalid_url"):
                        self._send_json(400, {"error": fetched.get("error") or "Please enter a valid public https:// product URL."})
                        return
                    if fetched.get("blocked_by_store"):
                        self._send_json(
                            200,
                            {
                                "blocked_by_store": True,
                                "source_url": product_url,
                                "error": fetched.get("error"),
                            },
                        )
                        return

                    fetched_img = str(fetched.get("image_data") or "")
                    if not effective_image_data and fetched_img:
                        effective_image_data = fetched_img
                    meta_hint = " ".join(
                        part
                        for part in (
                            str(fetched.get("brand") or "").strip(),
                            str(fetched.get("title") or "").strip(),
                            str(fetched.get("color") or "").strip(),
                            str(fetched.get("description") or "").strip()[:180],
                        )
                        if part
                    ).strip()
                    effective_hint = " ".join(p for p in (meta_hint, effective_hint) if p).strip()
                    if not raw_dom_hex:
                        inferred_hex = _infer_color_hex_from_product_text(
                            str(fetched.get("color") or ""),
                            str(fetched.get("title") or ""),
                        )
                        if inferred_hex:
                            effective_dom_hex = inferred_hex
                    product_meta = {
                        "url": product_url,
                        "title": str(fetched.get("title") or ""),
                        "brand": str(fetched.get("brand") or ""),
                        "price": str(fetched.get("price") or ""),
                        "image_url": str(fetched.get("image_url") or ""),
                        "image_data": fetched_img,
                    }
                    url_warning = fetched.get("url_warning") or None

                eff_keys = _resolve_effective_ai_keys(body, access, self.headers, purpose="vision")
                result = shop_fit_check(
                    image_data=effective_image_data,
                    wardrobe=wardrobe,
                    user_category=str(body.get("user_category") or ""),
                    hint=effective_hint,
                    filename=str(body.get("filename") or ""),
                    dominant_hex=effective_dom_hex,
                    secondary_hex=str(body.get("secondary_hex") or ""),
                    extracted_hexes=hex_list,
                    occasion=str(body.get("occasion") or ""),
                    temp_f=temp_f,
                    condition=str(body.get("condition") or "mild"),
                    trend=str(body.get("trend") or "balanced"),
                    candidate_override=None,
                    gemini_api_key=eff_keys["gemini_api_key"],
                    ai_provider=str(body.get("ai_provider") or ""),
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                    about_me=raw_about_me,
                )
                if product_meta and product_meta.get("brand") and not result.get("candidate", {}).get("brand"):
                    result["candidate"]["brand"] = str(product_meta["brand"])[:50]
                if eff_keys["using_owner_key"]:
                    result = _redact_secrets(result, server_secret_list)
                quota = _apply_vision_usage_tracking(
                    result, eff_keys, access, source_key="ai_source", charge_when_no_warning=False
                )
                payload: Dict[str, Any] = {**result, "quota": quota}
                if product_meta is not None:
                    payload["product_meta"] = product_meta
                if url_warning:
                    payload["url_warning"] = url_warning
                self._send_json(200, payload)
                return

            if path == "/api/recommend":
                wardrobe = body.get("wardrobe") or []
                if not isinstance(wardrobe, list):
                    self._send_json(400, {"error": "Wardrobe must be a list of items."})
                    return
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers, purpose="vision")
                result = recommend_outfits(
                    wardrobe=wardrobe,
                    occasion=str(body.get("occasion", "")),
                    temp_f=int(body.get("temp_f", 68)),
                    condition=str(body.get("condition", "mild")),
                    trend=str(body.get("trend", "balanced")),
                    anchor_item_id=body.get("anchor_item_id") or None,
                    limit=int(body.get("limit", 3)),
                    gemini_api_key=eff_keys["gemini_api_key"],
                    time_of_day=str(body.get("time_of_day", "all_day")),
                    ai_provider=str(body.get("ai_provider", "")),
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                    about_me=body.get("about_me") if isinstance(body.get("about_me"), dict) else None,
                    user_photo_data=str(body.get("user_photo_data") or ""),
                )
                if eff_keys["using_owner_key"]:
                    result = _redact_secrets(result, server_secret_list)
                result["quota"] = _apply_vision_usage_tracking(
                    result, eff_keys, access, source_key="ai_source", charge_when_no_warning=bool(wardrobe)
                )
                self._send_json(200, result)
                return

            if path == "/api/explore-generate":
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers, purpose="explore")
                if eff_keys.get("quota_exceeded"):
                    self._send_json(
                        429,
                        {
                            "error": eff_keys.get("quota_warning"),
                            "quota_exceeded": True,
                            "quota": eff_keys.get("quota"),
                        },
                    )
                    return
                try:
                    look = generate_explore_look(
                        gender=str(body.get("gender", "female")),
                        category=str(body.get("category", "all")),
                        style_prompt=str(body.get("style_prompt", "")),
                        model_photo_data=str(body.get("model_photo_data", "")),
                        gemini_api_key=eff_keys["gemini_api_key"],
                        gemini_image_api_key=eff_keys["gemini_image_api_key"],
                        ai_provider=str(body.get("ai_provider", "")),
                        image_provider=str(body.get("image_provider", "")),
                        openai_api_key=eff_keys["openai_api_key"],
                        claude_api_key=eff_keys["claude_api_key"],
                        about_me=body.get("about_me") if isinstance(body.get("about_me"), dict) else None,
                    )
                    if eff_keys["using_owner_key"]:
                        look = _redact_secrets(look, server_secret_list)
                    if eff_keys.get("image_quota_exceeded"):
                        look["image_quota_exceeded"] = True
                        look["image_spend_cap_exceeded"] = bool(eff_keys.get("image_spend_cap_exceeded"))
                        look["image_warning"] = eff_keys.get("image_quota_warning")
                    scans_delta = 1 if eff_keys["used_owner_free_vision"] else 0
                    images_delta = 1 if (eff_keys["used_owner_paid_image"] and bool(look.get("imageGeneratedByUserKey"))) else 0
                    spend_cents_delta = 0
                    if images_delta:
                        provider_used = str(look.get("provider") or look.get("imageProvider") or "gemini").strip().lower()
                        spend_cents_delta = estimate_paid_image_cost_cents(provider_used)
                    if scans_delta or images_delta or spend_cents_delta:
                        quota = record_user_usage(
                            access["email"],
                            access,
                            scans_delta=scans_delta,
                            images_delta=images_delta,
                            spend_cents_delta=spend_cents_delta,
                        )
                    else:
                        quota = get_user_usage(access["email"], access)
                    self._send_json(200, {"look": look, "quota": quota})
                except ValueError as exc:
                    msg = _redact_secrets(str(exc), server_secret_list)
                    if eff_keys["used_owner_free_vision"] and FREE_TIER_EXHAUSTED_RE.search(msg):
                        quota = record_user_usage(access["email"], access, free_tier_hits_delta=1)
                        self._send_json(
                            429,
                            {
                                "error": FREE_TIER_EXHAUSTED_MSG,
                                "free_tier_exhausted": True,
                                "quota": quota,
                            },
                        )
                        return
                    self._send_json(400, {"error": msg})
                return

            if path == "/api/explore-weekly":
                try:
                    model_photo = str(body.get("model_photo_data", ""))
                    looks = generate_weekly_explore_looks(
                        gender=str(body.get("gender", "female")),
                        model_photo_data=model_photo,
                        gemini_api_key=str(body.get("gemini_api_key", "")),
                    )
                    if not model_photo.strip():
                        wt_file = STATIC_DIR / "weekly-trends.json"
                        wt_file.write_text(
                            json.dumps(
                                {
                                    "week_key": str(body.get("week_key", "")),
                                    "updated_at": "",
                                    "looks": looks,
                                },
                                indent=2,
                            ),
                            encoding="utf-8",
                        )
                    self._send_json(200, {"looks": looks, "shared_on_site": not model_photo.strip()})
                except ValueError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/validate-person-photo":
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers, purpose="vision")
                res = validate_person_photo(
                    image_data=str(body.get("image_data", "")),
                    gemini_api_key=eff_keys["gemini_api_key"],
                    stats=body.get("stats") if isinstance(body.get("stats"), dict) else None,
                    ai_provider=str(body.get("ai_provider", "")),
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                )
                if eff_keys["using_owner_key"]:
                    res = _redact_secrets(res, server_secret_list)
                res["quota"] = _apply_vision_usage_tracking(
                    res, eff_keys, access, source_key="source", charge_when_no_warning=False
                )
                if not res.get("valid"):
                    res["error"] = res.get("reason") or "Invalid person photo."
                self._send_json(200 if res.get("valid") else 400, res)
                return

            if path == "/api/explore-tryon":
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers, purpose="image")
                if eff_keys.get("quota_exceeded"):
                    usage = eff_keys.get("quota") or get_user_usage(access["email"], access)
                    spend_cap = bool(eff_keys.get("spend_cap_exceeded"))
                    self._send_json(
                        429,
                        {
                            "error": eff_keys.get("quota_warning") if spend_cap else _tryon_quota_warning(usage),
                            "quota_exceeded": True,
                            "spend_cap_exceeded": spend_cap,
                            "quota": usage,
                        },
                    )
                    return
                try:
                    res = generate_trend_tryon(
                        title=str(body.get("title", "")),
                        pieces=body.get("pieces") if isinstance(body.get("pieces"), list) else [],
                        model_photo_data=str(body.get("model_photo_data", "")),
                        gemini_api_key=eff_keys["gemini_api_key"],
                        ai_provider=str(body.get("ai_provider", "")),
                        image_provider=str(body.get("image_provider", "")),
                        openai_api_key=eff_keys["openai_api_key"],
                        claude_api_key=eff_keys["claude_api_key"],
                    )
                    if eff_keys["using_owner_key"]:
                        res = _redact_secrets(res, server_secret_list)
                    if eff_keys["used_owner_paid_image"] and bool(res.get("imageUrl")):
                        provider_used = str(res.get("provider") or res.get("imageProvider") or "gemini").strip().lower()
                        spend_delta = estimate_paid_image_cost_cents(provider_used)
                        quota = record_user_usage(
                            access["email"], access, images_delta=1, spend_cents_delta=spend_delta
                        )
                    else:
                        quota = get_user_usage(access["email"], access)
                    res["quota"] = quota
                    self._send_json(200, res)
                except ValueError as exc:
                    msg = _redact_secrets(str(exc), server_secret_list)
                    self._send_json(400, {"error": msg})
                return

            if path == "/api/outfit-tryon":
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers, purpose="image")
                if eff_keys.get("quota_exceeded"):
                    usage = eff_keys.get("quota") or get_user_usage(access["email"], access)
                    spend_cap = bool(eff_keys.get("spend_cap_exceeded"))
                    self._send_json(
                        429,
                        {
                            "error": eff_keys.get("quota_warning") if spend_cap else _tryon_quota_warning(usage),
                            "quota_exceeded": True,
                            "spend_cap_exceeded": spend_cap,
                            "quota": usage,
                        },
                    )
                    return
                try:
                    res = generate_outfit_tryon(
                        title=str(body.get("title", "")),
                        pieces=body.get("pieces") if isinstance(body.get("pieces"), list) else [],
                        model_photo_data=str(body.get("model_photo_data", "")),
                        about_me=body.get("about_me") if isinstance(body.get("about_me"), dict) else None,
                        gemini_api_key=eff_keys["gemini_api_key"],
                        ai_provider=str(body.get("ai_provider", "")),
                        image_provider=str(body.get("image_provider", "")),
                        openai_api_key=eff_keys["openai_api_key"],
                        claude_api_key=eff_keys["claude_api_key"],
                    )
                    if eff_keys["using_owner_key"]:
                        res = _redact_secrets(res, server_secret_list)
                    if eff_keys["used_owner_paid_image"] and bool(res.get("imageUrl")):
                        provider_used = str(res.get("provider") or res.get("imageProvider") or "gemini").strip().lower()
                        spend_delta = estimate_paid_image_cost_cents(provider_used)
                        quota = record_user_usage(
                            access["email"], access, images_delta=1, spend_cents_delta=spend_delta
                        )
                    else:
                        quota = get_user_usage(access["email"], access)
                    res["quota"] = quota
                    self._send_json(200, res)
                except ValueError as exc:
                    msg = _redact_secrets(str(exc), server_secret_list)
                    self._send_json(400, {"error": msg})
                return

            self._send_json(404, {"error": "Endpoint not found."})
        except Exception as exc:
            msg = _redact_secrets(f"Server error: {exc}", server_secret_list)
            self._send_json(500, {"error": msg})


AtelierStatelessHandler = TanukiStatelessHandler


def run_server(host: str = "0.0.0.0", port: int = 8080) -> None:
    """Start the stateless HTTP server."""
    server = ThreadingHTTPServer((host, port), TanukiStatelessHandler)
    print(f"Tanuki (Zero-Server-Storage) running on http://{host}:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    bind_host = os.environ.get("HOST", "0.0.0.0")
    bind_port = int(os.environ.get("PORT", "8080"))
    run_server(bind_host, bind_port)
