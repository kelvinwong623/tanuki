"""GET route handler for Tanuki's stateless HTTP API and static asset delivery."""

from __future__ import annotations

import json
import os
import urllib.parse
from typing import Any

from app.access import evaluate_access
from app.ai_stylist import DEFAULT_SUBCATEGORIES, TREND_PROFILES
from app.color_utils import FASHION_COLORS
from app.quota import get_quota_limits, get_user_usage, list_all_weekly_usage
from app.server_helpers import STATIC_DIR, _get_server_ai_keys, _resolve_server_attr
from app.starter_wardrobe import build_starter_bundle
from app.weather import fetch_weather_for_city, fetch_weather_for_coords, search_cities


def handle_get_request(handler: Any) -> None:
    """Dispatch all ``GET /api/*`` endpoints and static asset requests for a handler instance.

    Args:
        handler: Active ``TanukiStatelessHandler`` instance providing ``path``,
            ``headers``, ``_send_json``, and ``_send_file``.
    """
    parsed = urllib.parse.urlparse(handler.path)
    path = parsed.path
    query = urllib.parse.parse_qs(parsed.query)
    static_dir = _resolve_server_attr("STATIC_DIR", STATIC_DIR)

    try:
        if path == "/api/health":
            server_keys = _get_server_ai_keys()
            handler._send_json(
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
            handler._send_json(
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
                handler.headers.get("X-Tanuki-User-Email")
                or handler.headers.get("X-Atelier-User-Email")
                or (query.get("email") or [""])[0]
                or ""
            )
            dev_tier = handler.headers.get("X-Tanuki-Dev-Tier") or handler.headers.get("X-Atelier-Dev-Tier")
            access = evaluate_access(user_email, dev_tier_override=dev_tier)
            if not access["allowed"]:
                handler._send_json(403, access)
                return
            server_keys = _get_server_ai_keys()
            usage = get_user_usage(access["email"], access)
            handler._send_json(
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
                handler.headers.get("X-Tanuki-User-Email")
                or handler.headers.get("X-Atelier-User-Email")
                or (query.get("email") or [""])[0]
                or ""
            )
            dev_tier = handler.headers.get("X-Tanuki-Dev-Tier") or handler.headers.get("X-Atelier-Dev-Tier")
            access = evaluate_access(user_email, dev_tier_override=dev_tier)
            if not access["allowed"] or not access.get("is_admin"):
                handler._send_json(403, {"error": "Admin access required."})
                return
            handler._send_json(200, list_all_weekly_usage())
            return

        if path == "/api/trends":
            handler._send_json(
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
            wt_file = static_dir / "weekly-trends.json"
            if wt_file.exists():
                handler._send_json(200, json.loads(wt_file.read_text(encoding="utf-8")))
            else:
                handler._send_json(200, {"week_key": "", "looks": []})
            return

        if path == "/api/starter-wardrobe":
            handler._send_json(200, build_starter_bundle())
            return

        if path == "/api/cities":
            q = (query.get("q") or [""])[0]
            handler._send_json(200, {"cities": _resolve_server_attr("search_cities", search_cities)(q, limit=8)})
            return

        if path == "/api/weather":
            city = (query.get("city") or [""])[0]
            lat_str = (query.get("lat") or [""])[0]
            lon_str = (query.get("lon") or [""])[0]
            label = (query.get("label") or [city])[0]
            date_str = (query.get("date") or [""])[0]
            try:
                if lat_str and lon_str:
                    wx = _resolve_server_attr("fetch_weather_for_coords", fetch_weather_for_coords)(
                        float(lat_str), float(lon_str), label, date_str
                    )
                else:
                    wx = _resolve_server_attr("fetch_weather_for_city", fetch_weather_for_city)(city, date_str)
                handler._send_json(200, wx)
            except Exception as exc:
                handler._send_json(400, {"error": str(exc)})
            return

        if path.startswith("/static/"):
            rel = path[len("/static/") :]
            static_root = static_dir.resolve()
            target = (static_root / rel).resolve()
            if not str(target).startswith(str(static_root)):
                handler._send_json(403, {"error": "Invalid path."})
                return
            handler._send_file(target, cache_control="no-cache")
            return

        rel_root = path.lstrip("/")
        if rel_root:
            static_root = static_dir.resolve()
            root_candidate = (static_root / rel_root).resolve()
            if str(root_candidate).startswith(str(static_root)) and root_candidate.is_file():
                handler._send_file(root_candidate, cache_control="no-cache")
                return

        handler._send_file(static_dir / "index.html", cache_control="no-cache")
    except Exception as exc:
        handler._send_json(500, {"error": f"Server error: {exc}"})
