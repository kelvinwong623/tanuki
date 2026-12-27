"""Stateless HTTP server entry point and compute-only API for Tanuki.

Zero user wardrobe data, photos, or accounts are stored on the server.
All user wardrobe items, images, and saved outfits reside exclusively
in the user's browser (IndexedDB) or the user's own Google Drive.
"""

from __future__ import annotations

import json
import mimetypes
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict

from app.server_helpers import (
    BASE_DIR,
    FREE_TIER_EXHAUSTED_MSG,
    FREE_TIER_EXHAUSTED_RE,
    MAX_BODY_BYTES,
    STATIC_DIR,
    _apply_vision_usage_tracking,
    _extract_bearer_token,
    _get_server_ai_keys,
    _load_local_env,
    _redact_secrets,
    _resolve_effective_ai_keys,
    _scan_quota_warning,
    _spend_cap_warning,
    _studio_quota_warning,
    _tryon_quota_warning,
    _verify_google_bearer_email,
)

_load_local_env()

from app.ai_stylist import (  # noqa: E402, F401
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
    shortlist_outfit_items,
    suggest_wardrobe_additions,
    validate_person_photo,
    verify_ai_api_key,
    verify_gemini_api_key,
)
from app.server_routes_get import handle_get_request  # noqa: E402
from app.server_routes_post import handle_post_request  # noqa: E402


class TanukiStatelessHandler(BaseHTTPRequestHandler):
    """Thread-safe stateless HTTP request handler delegating to GET and POST route modules."""

    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        """Emit standard HTTP access logs unless suppressed via ``TANUKI_QUIET`` or ``ATELIER_QUIET``.

        Args:
            format: printf-style format string.
            *args: Positional arguments interpolated into ``format``.
        """
        if os.environ.get("TANUKI_QUIET") != "1" and os.environ.get("ATELIER_QUIET") != "1":
            super().log_message(format, *args)

    def _send_json(self, status: int, payload: Any) -> None:
        """Serialize ``payload`` as UTF-8 JSON with ``Cache-Control: no-store``.

        Args:
            status: HTTP response status code.
            payload: JSON-serializable object to send.
        """
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path: Path, cache_control: str = "no-cache") -> None:
        """Serve a static file from disk with explicit web MIME types.

        Args:
            path: Resolved filesystem path of the asset to transmit.
            cache_control: Value for the ``Cache-Control`` response header.
        """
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
        """Read and parse a UTF-8 JSON request body up to ``MAX_BODY_BYTES``.

        Returns:
            Parsed JSON dictionary (empty dict when ``Content-Length`` is 0).
        """
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        if length > MAX_BODY_BYTES:
            raise ValueError("Request payload exceeds 20 MB limit.")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        """Handle incoming HTTP GET requests via ``app.server_routes_get``."""
        handle_get_request(self)

    def do_POST(self) -> None:
        """Handle incoming HTTP POST requests via ``app.server_routes_post``."""
        handle_post_request(self)


AtelierStatelessHandler = TanukiStatelessHandler


def run_server(host: str = "0.0.0.0", port: int = 8080) -> None:
    """Start the multi-threaded stateless HTTP server until interrupted.

    Args:
        host: Bind address (defaults to ``"0.0.0.0"``).
        port: TCP listen port (defaults to ``8080``).
    """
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
