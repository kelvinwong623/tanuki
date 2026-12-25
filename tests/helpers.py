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
