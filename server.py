"""Stateless HTTP server and compute-only API for Atelier Wardrobe.

Zero user data, photos, or accounts are stored on the server.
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
    TREND_PROFILES,
    analyze_garment,
    check_ai_features,
    check_gemini_features,
    generate_explore_look,
    generate_studio_garment_photo,
    generate_trend_tryon,
    generate_weekly_explore_looks,
    plan_trip_packing,
    recommend_outfits,
    suggest_wardrobe_additions,
    validate_person_photo,
    verify_ai_api_key,
    verify_gemini_api_key,
)
from app.color_utils import FASHION_COLORS
from app.starter_wardrobe import build_starter_bundle
from app.weather import fetch_weather_for_city, fetch_weather_for_coords, search_cities

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
MAX_BODY_BYTES = 20 * 1024 * 1024  # 20 MB in-memory payload for wardrobe recommendations/scans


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
    """Return configured server-side AI keys from environment."""
    return {
        "gemini": os.environ.get("GEMINI_API_KEY", "").strip(),
        "openai": os.environ.get("OPENAI_API_KEY", "").strip(),
        "claude": os.environ.get("CLAUDE_API_KEY", "").strip(),
    }


def _resolve_effective_ai_keys(
    body: Dict[str, Any],
    access: Dict[str, Any],
    headers: Any = None,
) -> Dict[str, Any]:
    """Resolve personal BYOK keys and gated owner server keys for a request."""
    user_gemini = str(body.get("gemini_api_key") or "").strip()
    user_openai = str(body.get("openai_api_key") or "").strip()
    user_claude = str(body.get("claude_api_key") or "").strip()

    server_keys = _get_server_ai_keys()
    owner_key_allowed = bool(access.get("features", {}).get("owner_ai_key"))
    needs_fallback = (
        (not user_gemini and bool(server_keys["gemini"]))
        or (not user_openai and bool(server_keys["openai"]))
        or (not user_claude and bool(server_keys["claude"]))
    )

    if owner_key_allowed and needs_fallback:
        has_bearer, token = _extract_bearer_token(headers)
        if has_bearer:
            owner_key_allowed = _verify_google_bearer_email(token, str(access.get("email") or ""))
        elif os.environ.get("REQUIRE_OAUTH_FOR_OWNER_KEY", "").strip().lower() == "true":
            owner_key_allowed = False

    gemini_key = user_gemini
    openai_key = user_openai
    claude_key = user_claude
    using_owner_key = False

    if owner_key_allowed:
        if not gemini_key and server_keys["gemini"]:
            gemini_key = server_keys["gemini"]
            using_owner_key = True
        if not openai_key and server_keys["openai"]:
            openai_key = server_keys["openai"]
            using_owner_key = True
        if not claude_key and server_keys["claude"]:
            claude_key = server_keys["claude"]
            using_owner_key = True

    return {
        "gemini_api_key": gemini_key,
        "openai_api_key": openai_key,
        "claude_api_key": claude_key,
        "using_owner_key": using_owner_key,
    }


class AtelierStatelessHandler(BaseHTTPRequestHandler):
    """Thread-safe stateless HTTP request handler."""

    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        if os.environ.get("ATELIER_QUIET") != "1":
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
                        "has_server_gemini_key": bool(server_keys["gemini"]),
                        "has_server_openai_key": bool(server_keys["openai"]),
                        "has_server_claude_key": bool(server_keys["claude"]),
                    },
                )
                return

            if path == "/api/config":
                server_keys = _get_server_ai_keys()
                self._send_json(
                    200,
                    {
                        "google_client_id": os.environ.get("GOOGLE_CLIENT_ID", "").strip(),
                        "has_server_gemini_key": bool(server_keys["gemini"]),
                        "has_server_openai_key": bool(server_keys["openai"]),
                        "has_server_claude_key": bool(server_keys["claude"]),
                        "storage_policy": "zero-server-storage",
                        "default_subcategories": DEFAULT_SUBCATEGORIES,
                        "fashion_colors": [
                            {"name": n, "hex": h, "undertone": u, "is_neutral": neu}
                            for (n, h, u, neu) in FASHION_COLORS
                        ],
                    },
                )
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

            if path in (
                "/api/ai/verify-key",
                "/api/ai/check-features",
                "/api/analyze",
                "/api/studio-photo",
                "/api/recommend",
                "/api/trip-plan",
                "/api/suggest-pieces",
                "/api/explore-generate",
                "/api/explore-weekly",
                "/api/validate-person-photo",
                "/api/explore-tryon",
            ):
                user_email = str(
                    self.headers.get("X-Atelier-User-Email")
                    or body.get("user_email")
                    or ""
                )
                dev_tier = self.headers.get("X-Atelier-Dev-Tier")
                access = evaluate_access(user_email, dev_tier_override=dev_tier)
                if not access["allowed"]:
                    self._send_json(403, access)
                    return
                if path == "/api/trip-plan" and not access.get("features", {}).get("trip_planner"):
                    self._send_json(
                        403,
                        {
                            "error": "Trip Planner is a Tier 2 feature. Sign in with a Tier 2 allowlisted account to unlock it.",
                            "required_tier": 2,
                            "current_tier": access.get("tier", 0),
                        },
                    )
                    return
                if path == "/api/suggest-pieces" and not access.get("features", {}).get("piece_suggester"):
                    self._send_json(
                        403,
                        {
                            "error": "Piece Suggester is a Tier 2 feature. Sign in with a Tier 2 allowlisted account to unlock it.",
                            "required_tier": 2,
                            "current_tier": access.get("tier", 0),
                        },
                    )
                    return
                if path in ("/api/explore-generate", "/api/explore-weekly", "/api/explore-tryon") and not access.get("features", {}).get("fashion_trends"):
                    self._send_json(
                        403,
                        {
                            "error": "Fashion Trends is a Tier 1+ feature. Sign in with an allowlisted Google account to unlock it.",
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
                    eff_keys = _resolve_effective_ai_keys({}, access, self.headers)
                    resolved_key = ""
                    resolved_provider = provider
                    if provider == "auto":
                        for cand in ("gemini", "openai", "claude"):
                            cand_key = eff_keys.get(f"{cand}_api_key", "")
                            if cand_key:
                                resolved_key = cand_key
                                resolved_provider = cand
                                break
                    elif provider in ("gemini", "openai", "claude"):
                        resolved_key = eff_keys.get(f"{provider}_api_key", "")
                    if resolved_key:
                        result = check_ai_features(provider=resolved_provider, api_key=resolved_key)
                        result["using_owner_key"] = True
                        result = _redact_secrets(
                            result,
                            [
                                resolved_key,
                                *list(_get_server_ai_keys().values()),
                            ],
                        )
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
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers)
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
                    result = _redact_secrets(result, list(_get_server_ai_keys().values()))
                self._send_json(200, result)
                return

            if path == "/api/suggest-pieces":
                wardrobe = body.get("wardrobe") or []
                if not isinstance(wardrobe, list):
                    self._send_json(400, {"error": "Wardrobe must be a list of items."})
                    return
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers)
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
                )
                if eff_keys["using_owner_key"]:
                    result = _redact_secrets(result, list(_get_server_ai_keys().values()))
                self._send_json(200, result)
                return

            if path == "/api/trip-plan":
                wardrobe = body.get("wardrobe") or []
                if not isinstance(wardrobe, list):
                    self._send_json(400, {"error": "Wardrobe must be a list of items."})
                    return
                occasions = body.get("occasions")
                occ_list = occasions if isinstance(occasions, list) else [str(occasions or "")]
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers)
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
                )
                if eff_keys["using_owner_key"]:
                    result = _redact_secrets(result, list(_get_server_ai_keys().values()))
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
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers)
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
                    result = _redact_secrets(result, list(_get_server_ai_keys().values()))
                self._send_json(200, {"analysis": result})
                return

            if path == "/api/recommend":
                wardrobe = body.get("wardrobe") or []
                if not isinstance(wardrobe, list):
                    self._send_json(400, {"error": "Wardrobe must be a list of items."})
                    return
                # Strip base64 image payloads if client accidentally included them; keep light metadata
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers)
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
                )
                if eff_keys["using_owner_key"]:
                    result = _redact_secrets(result, list(_get_server_ai_keys().values()))
                self._send_json(200, result)
                return

            if path == "/api/explore-generate":
                try:
                    eff_keys = _resolve_effective_ai_keys(body, access, self.headers)
                    look = generate_explore_look(
                        gender=str(body.get("gender", "female")),
                        category=str(body.get("category", "all")),
                        style_prompt=str(body.get("style_prompt", "")),
                        model_photo_data=str(body.get("model_photo_data", "")),
                        gemini_api_key=eff_keys["gemini_api_key"],
                        ai_provider=str(body.get("ai_provider", "")),
                        image_provider=str(body.get("image_provider", "")),
                        openai_api_key=eff_keys["openai_api_key"],
                        claude_api_key=eff_keys["claude_api_key"],
                    )
                    if eff_keys["using_owner_key"]:
                        look = _redact_secrets(look, list(_get_server_ai_keys().values()))
                    self._send_json(200, {"look": look})
                except ValueError as exc:
                    msg = _redact_secrets(str(exc), list(_get_server_ai_keys().values()))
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
                eff_keys = _resolve_effective_ai_keys(body, access, self.headers)
                res = validate_person_photo(
                    image_data=str(body.get("image_data", "")),
                    gemini_api_key=eff_keys["gemini_api_key"],
                    stats=body.get("stats") if isinstance(body.get("stats"), dict) else None,
                    ai_provider=str(body.get("ai_provider", "")),
                    openai_api_key=eff_keys["openai_api_key"],
                    claude_api_key=eff_keys["claude_api_key"],
                )
                if eff_keys["using_owner_key"]:
                    res = _redact_secrets(res, list(_get_server_ai_keys().values()))
                if not res.get("valid"):
                    res["error"] = res.get("reason") or "Invalid person photo."
                self._send_json(200 if res.get("valid") else 400, res)
                return

            if path == "/api/explore-tryon":
                try:
                    eff_keys = _resolve_effective_ai_keys(body, access, self.headers)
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
                        res = _redact_secrets(res, list(_get_server_ai_keys().values()))
                    self._send_json(200, res)
                except ValueError as exc:
                    msg = _redact_secrets(str(exc), list(_get_server_ai_keys().values()))
                    self._send_json(400, {"error": msg})
                return

            self._send_json(404, {"error": "Endpoint not found."})
        except Exception as exc:
            msg = _redact_secrets(f"Server error: {exc}", list(_get_server_ai_keys().values()))
            self._send_json(500, {"error": msg})


def run_server(host: str = "0.0.0.0", port: int = 8080) -> None:
    """Start the stateless HTTP server."""
    server = ThreadingHTTPServer((host, port), AtelierStatelessHandler)
    print(f"Atelier Wardrobe (Zero-Server-Storage) running on http://{host}:{port}", flush=True)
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
