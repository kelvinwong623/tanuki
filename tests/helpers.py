"""Shared test helpers and ephemeral stateless HTTP server fixture for Tanuki."""

from __future__ import annotations

import json
import os
import sys
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

TINY_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
TINY_DATA_URL = f"data:image/png;base64,{TINY_PNG_B64}"


def read_frontend_js() -> str:
    """Read and concatenate the modular frontend JS entry point and all static/js/*.js modules."""
    parts = [(ROOT / "static" / "app.js").read_text(encoding="utf-8")]
    js_dir = ROOT / "static" / "js"
    if js_dir.is_dir():
        for path in sorted(js_dir.glob("*.js")):
            parts.append(path.read_text(encoding="utf-8"))
    return "\n".join(parts)


def read_frontend_css() -> str:
    """Read and concatenate all ordered stylesheet modules under static/css/ (fallback: static/styles.css)."""
    css_dir = ROOT / "static" / "css"
    css_files = sorted(css_dir.glob("*.css")) if css_dir.is_dir() else []
    if css_files:
        return "\n".join(path.read_text(encoding="utf-8") for path in css_files)
    return (ROOT / "static" / "styles.css").read_text(encoding="utf-8")


def read_cf_stylist_js() -> str:
    """Read and concatenate the Cloudflare AI stylist barrel and all functions/_lib/stylist/*.js modules."""
    parts = [(ROOT / "functions" / "_lib" / "ai_stylist.js").read_text(encoding="utf-8")]
    stylist_dir = ROOT / "functions" / "_lib" / "stylist"
    if stylist_dir.is_dir():
        for path in sorted(stylist_dir.glob("*.js")):
            parts.append(path.read_text(encoding="utf-8"))
    return "\n".join(parts)


def read_cf_router_js() -> str:
    """Read and concatenate the Cloudflare catch-all API router and its modular route/helper files."""
    candidates = [
        ROOT / "functions" / "api" / "[[path]].js",
        ROOT / "functions" / "_lib" / "api_helpers.js",
        ROOT / "functions" / "_lib" / "api_get_routes.js",
        ROOT / "functions" / "_lib" / "api_post_routes.js",
    ]
    return "\n".join(path.read_text(encoding="utf-8") for path in candidates if path.is_file())


def api_req(base_url: str, method: str, path: str, body=None, extra_headers=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if body is not None else {}
    if extra_headers:
        headers.update(extra_headers)
    r = urllib.request.Request(f"{base_url}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8"))


class StatelessServerTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._prev_env = {
            k: os.environ.get(k)
            for k in (
                "TANUKI_QUIET",
                "ATELIER_QUIET",
                "ADMIN_EMAILS",
                "PAID_TIER_EMAILS",
                "FREE_TIER_EMAILS",
                "DEVELOPER_EMAILS",
                "TIER2_EMAILS",
                "WHITELIST_EMAILS",
                "GEMINI_API_KEY",
                "GEMINI_FREE_API_KEY",
                "GEMINI_PAID_API_KEY",
                "OPENAI_API_KEY",
                "CLAUDE_API_KEY",
                "OWNER_WEEKLY_SCAN_LIMIT",
                "OWNER_WEEKLY_IMAGE_LIMIT",
                "OWNER_PAID_SPEND_LIMIT_CENTS",
                "REQUIRE_OAUTH_FOR_OWNER_KEY",
            )
        }
        os.environ["TANUKI_QUIET"] = "1"
        os.environ["ATELIER_QUIET"] = "1"
        os.environ["ADMIN_EMAILS"] = "admin@example.test"
        os.environ["PAID_TIER_EMAILS"] = "paid@example.test,admin@example.test"
        os.environ["FREE_TIER_EMAILS"] = "free@example.test"
        for k in (
            "DEVELOPER_EMAILS",
            "TIER2_EMAILS",
            "WHITELIST_EMAILS",
            "GEMINI_API_KEY",
            "GEMINI_FREE_API_KEY",
            "GEMINI_PAID_API_KEY",
            "OPENAI_API_KEY",
            "CLAUDE_API_KEY",
            "OWNER_WEEKLY_SCAN_LIMIT",
            "OWNER_WEEKLY_IMAGE_LIMIT",
            "OWNER_PAID_SPEND_LIMIT_CENTS",
            "REQUIRE_OAUTH_FOR_OWNER_KEY",
        ):
            os.environ.pop(k, None)
        from server import TanukiStatelessHandler

        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), TanukiStatelessHandler)
        port = cls.server.server_address[1]
        cls.base_url = f"http://127.0.0.1:{port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        for k, v in cls._prev_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
