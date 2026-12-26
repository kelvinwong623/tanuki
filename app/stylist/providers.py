"""Multi-provider AI HTTP clients, error classifiers, model discovery, and key verification."""

from __future__ import annotations

import base64
import json
import re
import urllib.error
import urllib.request
import uuid
from typing import Any, Dict, List, Optional, Tuple

from app.stylist import _dispatch
from app.stylist.constants import (
    ANTHROPIC_API_VERSION,
    CLAUDE_NO_IMAGE_ERROR,
    CLAUDE_TEXT_VISION_MODELS,
    FEATURE_CHECK_SWATCH_PROMPT,
    GEMINI_IMAGE_MODELS,
    GEMINI_TEXT_VISION_MODELS,
    IMAGE_GEN_FEATURES,
    OPENAI_IMAGE_MODELS,
    OPENAI_TEXT_VISION_MODELS,
    PAID_TIER_BILLING_ERROR,
    SUPPORTED_AI_PROVIDERS,
    TEXT_VISION_FEATURES,
)


def _extract_json_block(text: str) -> Dict[str, Any]:
    """Parse a JSON object from an AI model response that may include markdown fences.

    Args:
        text: Raw text returned by an LLM completion endpoint.

    Returns:
        Parsed JSON object dictionary.
    """
    cleaned = text.strip()
    fence_match = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, re.DOTALL)
    if fence_match:
        cleaned = fence_match.group(1)
    else:
        brace_match = re.search(r"(\{.*\})", cleaned, re.DOTALL)
        if brace_match:
            cleaned = brace_match.group(1)
    return json.loads(cleaned)


def _is_paid_tier_message(raw_msg: str) -> bool:
    """Detect whether an upstream error message indicates a paid-tier or billing gate.

    Args:
        raw_msg: Raw or classified error text from an API provider.

    Returns:
        ``True`` if the error message matches known paid-tier/billing indicators.
    """
    low = (raw_msg or "").strip().lower()
    return any(
        k in low
        for k in ("limit: 0", "free tier", "free_tier", "billing", "not enabled", "paid tier")
    )


def _is_invalid_key_classified(classified_msg: str) -> bool:
    """Check whether a classified provider error indicates an invalid or unauthorized API key.

    Args:
        classified_msg: User-facing classified error message.

    Returns:
        ``True`` when retrying alternate models cannot succeed due to invalid credentials.
    """
    low = (classified_msg or "").lower()
    return "api key is invalid" in low or "lacks permission" in low


def _build_generation_config(
    model: str,
    max_output_tokens: Optional[int] = None,
    use_json: bool = True,
    temperature: float = 0.25,
) -> Dict[str, Any]:
    """Build a Gemini ``generationConfig`` compatible with Gemini 4 and 3.x / Flash-Lite models.

    Args:
        model: Target Gemini model identifier.
        max_output_tokens: Optional output token cap (raised to >= 2048 on Gemini 4).
        use_json: Whether to request ``application/json`` MIME output.
        temperature: Sampling temperature for non-Gemini-4 models.

    Returns:
        Dictionary suitable for the Gemini ``generationConfig`` request field.
    """
    low = (model or "").strip().lower()
    is_gemini4 = low.startswith("gemini-4") or "/gemini-4" in low
    cfg: Dict[str, Any] = {}
    if not is_gemini4:
        cfg["temperature"] = temperature
    if use_json:
        cfg["responseMimeType"] = "application/json"
    if max_output_tokens is not None:
        tok = int(max_output_tokens)
        cfg["maxOutputTokens"] = max(tok, 2048) if is_gemini4 else tok
    if is_gemini4:
        cfg["thinkingConfig"] = {"thinkingLevel": "low"}
    return cfg


def _resolve_text_provider(
    ai_provider: str = "",
    gemini_api_key: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Tuple[str, str]:
    """Select the active text/vision AI provider and API key based on preference and availability.

    Args:
        ai_provider: Optional preferred provider name (``"gemini"``, ``"openai"``, or ``"claude"``).
        gemini_api_key: Optional Gemini API key.
        openai_api_key: Optional OpenAI API key.
        claude_api_key: Optional Anthropic Claude API key.

    Returns:
        A ``(provider, api_key)`` tuple, or ``("", "")`` when no key is available.
    """
    keys = {
        "gemini": (gemini_api_key or "").strip(),
        "openai": (openai_api_key or "").strip(),
        "claude": (claude_api_key or "").strip(),
    }
    pref = (ai_provider or "").strip().lower()
    if pref in SUPPORTED_AI_PROVIDERS and keys[pref]:
        return pref, keys[pref]
    for p in SUPPORTED_AI_PROVIDERS:
        if keys[p]:
            return p, keys[p]
    return "", ""


def _resolve_image_provider(
    image_provider: str = "",
    ai_provider: str = "",
    gemini_api_key: str = "",
    openai_api_key: str = "",
) -> Tuple[str, str]:
    """Select the active image-generation AI provider and API key.

    Args:
        image_provider: Optional explicit image provider preference (``"gemini"`` or ``"openai"``).
        ai_provider: Optional general AI provider preference used as secondary tie-breaker.
        gemini_api_key: Optional Gemini API key.
        openai_api_key: Optional OpenAI API key.

    Returns:
        A ``(provider, api_key)`` tuple, or ``("", "")`` when no image-capable key is configured.
    """
    keys = {
        "gemini": (gemini_api_key or "").strip(),
        "openai": (openai_api_key or "").strip(),
    }
    pref_img = (image_provider or "").strip().lower()
    if pref_img in keys and keys[pref_img]:
        return pref_img, keys[pref_img]
    pref_txt = (ai_provider or "").strip().lower()
    if pref_txt in keys and keys[pref_txt]:
        return pref_txt, keys[pref_txt]
    if keys["openai"]:
        return "openai", keys["openai"]
    if keys["gemini"]:
        return "gemini", keys["gemini"]
    return "", ""


def _normalize_image_mime(mime_type: str) -> str:
    """Normalize an image MIME string to a canonical provider-supported type.

    Args:
        mime_type: Raw MIME type string.

    Returns:
        One of ``image/jpeg``, ``image/png``, ``image/gif``, or ``image/webp``.
    """
    low = (mime_type or "image/jpeg").strip().lower()
    if low in ("image/jpeg", "image/png", "image/gif", "image/webp"):
        return low
    if low == "image/jpg":
        return "image/jpeg"
    return "image/jpeg"


def _parse_data_url_parts(raw_val: str) -> Tuple[Optional[str], str]:
    """Split a data URL (or raw base64 string) into base64 payload and normalized MIME type.

    Args:
        raw_val: Data URL string (``data:image/...;base64,...``) or bare base64 string.

    Returns:
        A ``(base64_payload_or_none, normalized_mime_type)`` tuple.
    """
    s = (raw_val or "").strip()
    if not s:
        return None, "image/jpeg"
    if s.startswith("data:") and "," in s:
        header, _, enc = s.partition(",")
        m = re.match(r"data:([^;]+)", header)
        return (enc or None), _normalize_image_mime(m.group(1) if m else "image/jpeg")
    return s, "image/jpeg"


def _classify_openai_error(status: int = 0, raw_msg: str = "") -> str:
    """Translate an OpenAI HTTP status and raw error message into a user-friendly explanation.

    Args:
        status: HTTP response status code.
        raw_msg: Raw error message extracted from the response body.

    Returns:
        Actionable, user-facing error message string.
    """
    msg = (raw_msg or "").strip()
    low = msg.lower()
    if status == 401 or any(k in low for k in ("invalid_api_key", "incorrect api key", "invalid api key", "unauthorized")):
        return "Your OpenAI (ChatGPT) API key is invalid or lacks permission. Check or replace it in Settings."
    if any(k in low for k in ("insufficient_quota", "billing", "not active", "credit balance", "hard limit")):
        return "Your OpenAI API account has insufficient billing credits (ChatGPT Plus does not include API credits). Add credits on platform.openai.com."
    if status == 429 or any(k in low for k in ("rate limit", "rate_limit")):
        return "Your OpenAI API rate limit was temporarily reached. Wait a moment and try again."
    if status == 404 or any(k in low for k in ("model_not_found", "does not exist", "not found", "not supported")):
        return f"The requested OpenAI model isn't available for this API key ({msg})." if msg else "The requested OpenAI model isn't available for this API key."
    if status >= 500:
        return "OpenAI's service is temporarily busy. Please try again in a moment."
    return msg or "OpenAI API request failed. Please try again."


def _read_openai_http_error(exc: urllib.error.HTTPError) -> str:
    """Extract and classify an error payload from an OpenAI ``HTTPError``.

    Args:
        exc: Raised ``urllib.error.HTTPError`` from an OpenAI API request.

    Returns:
        Classified user-facing error message.
    """
    raw_msg = f"OpenAI API returned HTTP {exc.code}"
    try:
        err_body = json.loads(exc.read().decode("utf-8"))
        if isinstance(err_body, dict) and isinstance(err_body.get("error"), dict):
            err_obj = err_body["error"]
            raw_msg = str(err_obj.get("message") or raw_msg)
            code = str(err_obj.get("code") or "")
            if code and code.lower() not in raw_msg.lower():
                raw_msg = f"{raw_msg} ({code})"
    except Exception:
        pass
    return _classify_openai_error(exc.code, raw_msg)


def _list_openai_models(api_key: str, timeout: int = 8) -> List[str]:
    """Query OpenAI's ``/v1/models`` endpoint and return visible model IDs.

    Args:
        api_key: OpenAI API key string.
        timeout: HTTP timeout in seconds.

    Returns:
        List of model identifier strings.
    """
    req = urllib.request.Request(
        "https://api.openai.com/v1/models",
        headers={"Authorization": f"Bearer {api_key.strip()}"},
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    items = data.get("data")
    if not isinstance(items, list):
        return []
    return [str(m.get("id") or "") for m in items if isinstance(m, dict) and m.get("id")]


def _discover_openai_chat_model(api_key: str) -> Optional[str]:
    """Discover a fallback OpenAI chat/vision model available to the supplied key.

    Args:
        api_key: OpenAI API key string.

    Returns:
        A compatible OpenAI chat model identifier, or ``None`` if discovery fails.
    """
    try:
        models = _list_openai_models(api_key)
        usable = [
            m for m in models
            if m.startswith(("gpt-", "o1", "o3", "o4"))
            and not re.search(r"image|audio|realtime|transcribe|tts|whisper|embedding|moderation|search|codex", m, re.I)
        ]
        pool = [m for m in usable if m not in OPENAI_TEXT_VISION_MODELS] or usable
        for pred in (
            lambda n: "mini" in n.lower() and "gpt-5" in n.lower(),
            lambda n: "mini" in n.lower(),
            lambda n: n.lower().startswith("gpt-"),
            lambda _n: True,
        ):
            for n in pool:
                if pred(n):
                    return n
        return None
    except Exception:
        return None


def _discover_openai_image_model(api_key: str) -> Optional[str]:
    """Discover a fallback OpenAI GPT-Image model available to the supplied key.

    Args:
        api_key: OpenAI API key string.

    Returns:
        A compatible OpenAI image model identifier, or ``None`` if unavailable.
    """
    try:
        models = _list_openai_models(api_key)
        usable = [m for m in models if "gpt-image" in m.lower()]
        pool = [m for m in usable if m not in OPENAI_IMAGE_MODELS] or usable
        for pred in (
            lambda n: "mini" in n.lower(),
            lambda _n: True,
        ):
            for n in pool:
                if pred(n):
                    return n
        return None
    except Exception:
        return None


def _is_openai_reasoning_model(model: str) -> bool:
    """Return whether an OpenAI model uses reasoning-model completion parameters.

    Args:
        model: OpenAI model identifier.

    Returns:
        ``True`` for ``gpt-5*``, ``gpt-6*``, and ``o1``/``o3``/``o4`` families.
    """
    low = (model or "").strip().lower()
    return low.startswith(("gpt-5", "gpt-6", "o1", "o3", "o4"))


def _call_openai_with_error(
    api_key: str,
    prompt: str,
    image_b64: Optional[str] = None,
    mime_type: str = "image/jpeg",
    timeout: int = 22,
    max_output_tokens: Optional[int] = None,
    extra_images: Optional[List[Tuple[str, str]]] = None,
    use_json: bool = True,
) -> Tuple[Optional[Dict[str, Any]], Optional[str], Optional[str]]:
    """Call OpenAI Chat Completions (text/vision) with automatic model fallback.

    Args:
        api_key: OpenAI API key string.
        prompt: User prompt text.
        image_b64: Optional primary base64-encoded image.
        mime_type: MIME type for ``image_b64``.
        timeout: HTTP timeout in seconds.
        max_output_tokens: Optional output token limit.
        extra_images: Optional extra ``(base64_data, mime_type)`` images.
        use_json: Whether to enforce JSON object output and parse it.

    Returns:
        A ``(parsed_json, model_used, error_message)`` tuple.
    """
    key = (api_key or "").strip()
    if not key:
        return None, None, None
    content: List[Dict[str, Any]] = [{"type": "text", "text": prompt}]
    if image_b64:
        norm_mime = _normalize_image_mime(mime_type)
        content.append({"type": "image_url", "image_url": {"url": f"data:{norm_mime};base64,{image_b64}"}})
    if extra_images:
        for img_data, img_mime in extra_images:
            if img_data:
                norm_mime = _normalize_image_mime(img_mime)
                content.append({"type": "image_url", "image_url": {"url": f"data:{norm_mime};base64,{img_data}"}})

    models = list(OPENAI_TEXT_VISION_MODELS)
    last_err: Optional[str] = None
    saw_unavailable = False

    def _try_model(model: str) -> Tuple[Optional[Dict[str, Any]], Optional[str], bool, bool]:
        """Attempt one OpenAI chat-completions request against the given model ID."""
        payload: Dict[str, Any] = {
            "model": model,
            "messages": [{"role": "user", "content": content}],
        }
        if _is_openai_reasoning_model(model):
            tok = max(int(max_output_tokens or 1024), 2048) if use_json else max(int(max_output_tokens or 16), 32)
            payload["max_completion_tokens"] = tok
        else:
            payload["temperature"] = 0.25 if use_json else 0
            if max_output_tokens is not None:
                payload["max_completion_tokens"] = int(max_output_tokens)
        if use_json:
            payload["response_format"] = {"type": "json_object"}
        req = urllib.request.Request(
            "https://api.openai.com/v1/chat/completions",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            choices = body.get("choices") or []
            if not choices:
                return None, "OpenAI returned an empty response.", False, False
            text = str(((choices[0].get("message") or {}).get("content")) or "")
            if not text.strip() and use_json:
                return None, "OpenAI returned an empty response.", False, False
            if not use_json:
                return {"text": text.strip()}, None, False, False
            parsed = _extract_json_block(text)
            if not parsed:
                return None, "OpenAI returned an unexpected response format.", False, False
            return parsed, None, False, False
        except urllib.error.HTTPError as exc:
            err = _read_openai_http_error(exc)
            if _is_invalid_key_classified(err):
                return None, err, False, False
            unavail = exc.code in (400, 404) or exc.code >= 500 or "model isn't available" in err.lower()
            return None, err, unavail, unavail
        except (urllib.error.URLError, TimeoutError) as exc:
            return None, f"Could not reach OpenAI ({exc}).", True, False
        except (json.JSONDecodeError, KeyError, ValueError):
            return None, "OpenAI returned an unexpected response format.", False, False

    for model in models:
        parsed, err, should_retry, unavail = _try_model(model)
        if parsed is not None:
            return parsed, model, None
        if err:
            last_err = err
        if unavail:
            saw_unavailable = True
        if not should_retry:
            return None, None, last_err

    if saw_unavailable:
        discovered = _discover_openai_chat_model(key)
        if discovered and discovered not in models:
            parsed, err, _retry, _unavail = _try_model(discovered)
            if parsed is not None:
                return parsed, discovered, None
            if err:
                last_err = err

    return None, None, last_err or "Could not reach OpenAI."


def _build_multipart_form(
    fields: List[Tuple[str, str]],
    files: List[Tuple[str, str, str, bytes]],
) -> Tuple[bytes, str]:
    """Encode form fields and binary file uploads as a ``multipart/form-data`` body.

    Args:
        fields: List of ``(field_name, string_value)`` pairs.
        files: List of ``(field_name, filename, content_type, data_bytes)`` tuples.

    Returns:
        A ``(body_bytes, content_type_header)`` tuple.
    """
    boundary = f"----TanukiBoundary{uuid.uuid4().hex}"
    chunks: List[bytes] = []
    for name, value in fields:
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode("utf-8"))
        chunks.append(f"{value}\r\n".encode("utf-8"))
    for name, filename, content_type, data in files:
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(
            f'Content-Disposition: form-data; name="{name}"; filename="{filename}"\r\n'.encode("utf-8")
        )
        chunks.append(f"Content-Type: {content_type}\r\n\r\n".encode("utf-8"))
        chunks.append(data)
        chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def _call_openai_image_detailed(
    api_key: str,
    prompt: str,
    ref_image_data_url: str = "",
    timeout: int = 45,
) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """Generate or edit an image via OpenAI GPT Image models with discovery fallback.

    Args:
        api_key: OpenAI API key string.
        prompt: Image generation or editing prompt.
        ref_image_data_url: Optional reference image data URL for ``/v1/images/edits``.
        timeout: HTTP timeout in seconds.

    Returns:
        A ``(data_url, model_used, error_message)`` tuple.
    """
    key = (api_key or "").strip()
    if not key:
        return None, None, "No OpenAI API key provided."

    ref_b64, ref_mime = _parse_data_url_parts(ref_image_data_url)
    ref_bytes: Optional[bytes] = None
    if ref_b64:
        try:
            ref_bytes = base64.b64decode(ref_b64)
        except Exception:
            ref_bytes = None
    ext = "png" if ref_mime == "image/png" else ("webp" if ref_mime == "image/webp" else "jpg")

    models = list(OPENAI_IMAGE_MODELS)
    last_error: Optional[str] = None
    saw_unavailable = False

    def _try_image_model(model: str) -> Tuple[Optional[str], Optional[str], bool, bool]:
        """Attempt one OpenAI image generation or edit request for the given model ID."""
        if ref_bytes:
            body_bytes, content_type = _build_multipart_form(
                fields=[
                    ("model", model),
                    ("prompt", prompt),
                    ("size", "1024x1024"),
                    ("output_format", "jpeg"),
                    ("quality", "low"),
                ],
                files=[("image", f"garment.{ext}", ref_mime, ref_bytes)],
            )
            url = "https://api.openai.com/v1/images/edits"
        else:
            body_bytes = json.dumps(
                {
                    "model": model,
                    "prompt": prompt,
                    "size": "1024x1024",
                    "output_format": "jpeg",
                    "quality": "low",
                }
            ).encode("utf-8")
            content_type = "application/json"
            url = "https://api.openai.com/v1/images/generations"

        req = urllib.request.Request(
            url,
            data=body_bytes,
            headers={"Content-Type": content_type, "Authorization": f"Bearer {key}"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            data_list = body.get("data") or []
            if data_list and isinstance(data_list[0], dict) and data_list[0].get("b64_json"):
                return f"data:image/jpeg;base64,{data_list[0]['b64_json']}", None, False, False
            return None, "OpenAI did not return an image. Try a different prompt or photo.", True, False
        except urllib.error.HTTPError as exc:
            err = _read_openai_http_error(exc)
            if _is_invalid_key_classified(err):
                return None, err, False, False
            unavail = exc.code in (400, 404) or exc.code >= 500 or "model isn't available" in err.lower()
            return None, err, True, unavail
        except Exception as exc:
            return None, f"Could not reach OpenAI ({exc}).", True, False

    for model in models:
        img_url, err, should_retry, unavail = _try_image_model(model)
        if img_url:
            return img_url, model, None
        if err:
            last_error = err
        if unavail:
            saw_unavailable = True
        if not should_retry:
            return None, None, last_error

    if saw_unavailable:
        discovered = _discover_openai_image_model(key)
        if discovered and discovered not in models:
            img_url, err, _retry, _unavail = _try_image_model(discovered)
            if img_url:
                return img_url, discovered, None
            if err:
                last_error = err

    return None, None, last_error or "Could not generate image with your OpenAI API key."


def _classify_claude_error(status: int = 0, raw_msg: str = "") -> str:
    """Translate an Anthropic Claude HTTP status and message into a user-friendly explanation.

    Args:
        status: HTTP response status code.
        raw_msg: Raw error message returned by Anthropic.

    Returns:
        Actionable, user-facing error message string.
    """
    msg = (raw_msg or "").strip()
    low = msg.lower()
    if status in (401, 403) or any(k in low for k in ("authentication_error", "invalid x-api-key", "invalid api key", "permission")):
        return "Your Claude (Anthropic) API key is invalid or lacks permission. Check or replace it in Settings."
    if any(k in low for k in ("credit balance", "billing", "insufficient")):
        return "Your Anthropic API account has insufficient credits (Claude Pro does not include API credits). Add credits on console.anthropic.com."
    if status == 429 or any(k in low for k in ("rate_limit", "rate limit")):
        return "Your Anthropic API rate limit was temporarily reached. Wait a moment and try again."
    if status == 404 or any(k in low for k in ("not_found_error", "not found")):
        return f"The requested Claude model isn't available for this API key ({msg})." if msg else "The requested Claude model isn't available for this API key."
    if status in (529,) or status >= 500 or "overloaded" in low:
        return "Anthropic's Claude service is temporarily busy. Please try again in a moment."
    return msg or "Claude API request failed. Please try again."


def _read_claude_http_error(exc: urllib.error.HTTPError) -> str:
    """Extract and classify an error payload from an Anthropic ``HTTPError``.

    Args:
        exc: Raised ``urllib.error.HTTPError`` from an Anthropic API request.

    Returns:
        Classified user-facing error message.
    """
    raw_msg = f"Claude API returned HTTP {exc.code}"
    try:
        err_body = json.loads(exc.read().decode("utf-8"))
        if isinstance(err_body, dict) and isinstance(err_body.get("error"), dict):
            err_obj = err_body["error"]
            raw_msg = str(err_obj.get("message") or raw_msg)
            err_type = str(err_obj.get("type") or "")
            if err_type and err_type.lower() not in raw_msg.lower():
                raw_msg = f"{raw_msg} ({err_type})"
    except Exception:
        pass
    return _classify_claude_error(exc.code, raw_msg)


def _list_claude_models(api_key: str, timeout: int = 8) -> List[str]:
    """Query Anthropic's ``/v1/models`` endpoint and return visible model IDs.

    Args:
        api_key: Anthropic API key string.
        timeout: HTTP timeout in seconds.

    Returns:
        List of available Claude model identifier strings.
    """
    req = urllib.request.Request(
        "https://api.anthropic.com/v1/models",
        headers={
            "x-api-key": api_key.strip(),
            "anthropic-version": ANTHROPIC_API_VERSION,
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    items = data.get("data")
    if not isinstance(items, list):
        return []
    return [str(m.get("id") or "") for m in items if isinstance(m, dict) and m.get("id")]


def _discover_claude_model(api_key: str) -> Optional[str]:
    """Discover a fallback Claude model available to the supplied Anthropic key.

    Args:
        api_key: Anthropic API key string.

    Returns:
        A compatible Claude model ID, or ``None`` if discovery fails.
    """
    try:
        models = _list_claude_models(api_key)
        pool = [m for m in models if m not in CLAUDE_TEXT_VISION_MODELS] or models
        for pred in (
            lambda n: "haiku" in n.lower(),
            lambda n: "sonnet" in n.lower(),
            lambda _n: True,
        ):
            for n in pool:
                if pred(n):
                    return n
        return None
    except Exception:
        return None


def _call_claude_with_error(
    api_key: str,
    prompt: str,
    image_b64: Optional[str] = None,
    mime_type: str = "image/jpeg",
    timeout: int = 22,
    max_output_tokens: Optional[int] = None,
    extra_images: Optional[List[Tuple[str, str]]] = None,
    use_json: bool = True,
) -> Tuple[Optional[Dict[str, Any]], Optional[str], Optional[str]]:
    """Call Anthropic Claude Messages API with vision images ordered before text.

    Args:
        api_key: Anthropic API key string.
        prompt: User prompt text.
        image_b64: Optional primary base64-encoded image.
        mime_type: MIME type for ``image_b64``.
        timeout: HTTP timeout in seconds.
        max_output_tokens: Optional output token cap.
        extra_images: Optional extra ``(base64_data, mime_type)`` images.
        use_json: Whether to extract and return parsed JSON from the response.

    Returns:
        A ``(parsed_json, model_used, error_message)`` tuple.
    """
    key = (api_key or "").strip()
    if not key:
        return None, None, None
    content: List[Dict[str, Any]] = []
    if image_b64:
        content.append(
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": _normalize_image_mime(mime_type),
                    "data": image_b64,
                },
            }
        )
    if extra_images:
        for img_data, img_mime in extra_images:
            if img_data:
                content.append(
                    {
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": _normalize_image_mime(img_mime),
                            "data": img_data,
                        },
                    }
                )
    content.append({"type": "text", "text": prompt})

    models = list(CLAUDE_TEXT_VISION_MODELS)
    last_err: Optional[str] = None
    saw_unavailable = False

    def _try_model(model: str) -> Tuple[Optional[Dict[str, Any]], Optional[str], bool, bool]:
        """Attempt one Anthropic Messages request against the given Claude model ID."""
        payload = {
            "model": model,
            "max_tokens": max(int(max_output_tokens or 1024), 1024) if use_json else max(int(max_output_tokens or 16), 16),
            "messages": [{"role": "user", "content": content}],
        }
        req = urllib.request.Request(
            "https://api.anthropic.com/v1/messages",
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "content-type": "application/json",
                "x-api-key": key,
                "anthropic-version": ANTHROPIC_API_VERSION,
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            blocks = body.get("content") or []
            text = "\n".join(str(b.get("text") or "") for b in blocks if isinstance(b, dict) and b.get("type") == "text")
            if not text.strip() and use_json:
                return None, "Claude returned an empty response.", False, False
            if not use_json:
                return {"text": text.strip()}, None, False, False
            parsed = _extract_json_block(text)
            if not parsed:
                return None, "Claude returned an unexpected response format.", False, False
            return parsed, None, False, False
        except urllib.error.HTTPError as exc:
            err = _read_claude_http_error(exc)
            if _is_invalid_key_classified(err):
                return None, err, False, False
            unavail = exc.code in (400, 404, 529) or exc.code >= 500 or "model isn't available" in err.lower()
            return None, err, unavail, unavail
        except (urllib.error.URLError, TimeoutError) as exc:
            return None, f"Could not reach Anthropic Claude ({exc}).", True, False
        except (json.JSONDecodeError, KeyError, ValueError):
            return None, "Claude returned an unexpected response format.", False, False

    for model in models:
        parsed, err, should_retry, unavail = _try_model(model)
        if parsed is not None:
            return parsed, model, None
        if err:
            last_err = err
        if unavail:
            saw_unavailable = True
        if not should_retry:
            return None, None, last_err

    if saw_unavailable:
        discovered = _discover_claude_model(key)
        if discovered and discovered not in models:
            parsed, err, _retry, _unavail = _try_model(discovered)
            if parsed is not None:
                return parsed, discovered, None
            if err:
                last_err = err

    return None, None, last_err or "Could not reach Anthropic Claude."


def _classify_gemini_error(status: int = 0, raw_msg: str = "") -> str:
    """Translate a Gemini HTTP status and error message into a user-friendly explanation.

    Args:
        status: HTTP response status code.
        raw_msg: Raw error message returned by Google Gemini.

    Returns:
        Actionable, user-facing error message string.
    """
    msg = (raw_msg or "").strip()
    low = msg.lower()
    if any(k in low for k in ("api key", "api_key_invalid", "unauthenticated")):
        return "Your Gemini API key is invalid or lacks permission. Check or replace it in Settings."
    if _is_paid_tier_message(msg):
        return PAID_TIER_BILLING_ERROR
    if status in (401, 403) or "permission" in low:
        return "Your Gemini API key is invalid or lacks permission. Check or replace it in Settings."
    if status == 429 or any(k in low for k in ("quota", "rate limit", "resource_exhausted")):
        return "Your Gemini API quota is temporarily exceeded. Wait a minute or check your Google AI Studio quota."
    if status == 404 or any(k in low for k in ("not found", "not supported", "no longer available")):
        return (
            f"The requested Gemini model isn't available for this API key ({msg})."
            if msg
            else "The requested Gemini model isn't available for this API key."
        )
    if status >= 500:
        return "Google's Gemini service is temporarily busy. Please try again in a moment."
    return msg or "Gemini AI request failed. Please try again."


def _read_gemini_http_error(exc: urllib.error.HTTPError) -> str:
    """Extract and classify an error payload from a Gemini ``HTTPError``.

    Args:
        exc: Raised ``urllib.error.HTTPError`` from a Gemini API request.

    Returns:
        Classified user-facing error message.
    """
    raw_msg = f"Gemini API returned HTTP {exc.code}"
    try:
        err_body = json.loads(exc.read().decode("utf-8"))
        if isinstance(err_body, dict) and isinstance(err_body.get("error"), dict):
            err_obj = err_body["error"]
            raw_msg = str(err_obj.get("message") or raw_msg)
            details = err_obj.get("details")
            if isinstance(details, list):
                reasons = [
                    str(d.get("reason") or "")
                    for d in details
                    if isinstance(d, dict) and d.get("reason")
                ]
                if reasons and not any(r.lower() in raw_msg.lower() for r in reasons):
                    raw_msg = f"{raw_msg} ({', '.join(reasons)})"
    except Exception:
        pass
    return _classify_gemini_error(exc.code, raw_msg)


def _list_gemini_models(api_key: str, timeout: int = 8) -> List[Dict[str, Any]]:
    """Query Google's ``v1beta/models`` endpoint and return raw model descriptor dicts.

    Args:
        api_key: Gemini API key string.
        timeout: HTTP timeout in seconds.

    Returns:
        List of model metadata dictionaries.
    """
    url = "https://generativelanguage.googleapis.com/v1beta/models"
    req = urllib.request.Request(url, headers={"x-goog-api-key": api_key.strip()}, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    models = data.get("models")
    return models if isinstance(models, list) else []


def _select_gemini_flash_model(
    models: List[Dict[str, Any]], exclude_known: bool = False
) -> Optional[str]:
    """Select the preferred ``generateContent`` text/vision model from a ListModels array.

    Args:
        models: Model descriptor list from ``/v1beta/models``.
        exclude_known: When ``True``, prefer models not already in ``GEMINI_TEXT_VISION_MODELS``.

    Returns:
        Selected model short name (without ``models/`` prefix), or ``None``.
    """
    usable: List[str] = []
    for m in models:
        if not isinstance(m, dict):
            continue
        methods = m.get("supportedGenerationMethods") or []
        if "generateContent" not in methods:
            continue
        name = re.sub(r"^models/", "", str(m.get("name") or ""))
        if name and not re.search(
            r"embedding|imagen|veo|tts|audio|robotics|nano-banana|image", name, re.I
        ):
            usable.append(name)
    if exclude_known:
        pool = [n for n in usable if n not in GEMINI_TEXT_VISION_MODELS] or usable
    else:
        pool = usable
    for pred in (
        lambda n: "flash" in n.lower() and not any(x in n.lower() for x in ("image", "lite", "8b")),
        lambda n: "flash" in n.lower(),
        lambda _n: True,
    ):
        for n in pool:
            if pred(n):
                return n
    return None


def _select_gemini_image_model(
    models: List[Dict[str, Any]], exclude_known: bool = False
) -> Optional[str]:
    """Select the preferred ``generateContent`` image / Nano Banana model from a ListModels array.

    Args:
        models: Model descriptor list from ``/v1beta/models``.
        exclude_known: When ``True``, prefer models not already in ``GEMINI_IMAGE_MODELS``.

    Returns:
        Selected image model short name, or ``None``.
    """
    usable: List[str] = []
    for m in models:
        if not isinstance(m, dict):
            continue
        methods = m.get("supportedGenerationMethods") or []
        if "generateContent" not in methods:
            continue
        name = re.sub(r"^models/", "", str(m.get("name") or ""))
        low = name.lower()
        if name and ("image" in low or "nano-banana" in low) and "imagen" not in low:
            usable.append(name)
    if exclude_known:
        pool = [n for n in usable if n not in GEMINI_IMAGE_MODELS] or usable
    else:
        pool = usable
    for pred in (
        lambda n: "nano-banana" in n.lower(),
        lambda n: "flash-lite-image" in n.lower() or "flash-image" in n.lower(),
        lambda _n: True,
    ):
        for n in pool:
            if pred(n):
                return n
    return None


def _discover_gemini_flash_model(api_key: str) -> Optional[str]:
    """Query Google's ListModels endpoint to discover an available text/vision Gemini model.

    Args:
        api_key: Gemini API key string.

    Returns:
        Discovered Gemini flash model name, or ``None`` on error.
    """
    try:
        return _select_gemini_flash_model(_list_gemini_models(api_key), exclude_known=True)
    except Exception:
        return None


def _discover_gemini_image_model(api_key: str) -> Optional[str]:
    """Query Google's ListModels endpoint for any ``generateContent`` image / Nano Banana model.

    Args:
        api_key: Gemini API key string.

    Returns:
        Discovered Gemini image model name, or ``None`` on error.
    """
    try:
        return _select_gemini_image_model(_list_gemini_models(api_key), exclude_known=True)
    except Exception:
        return None


def _call_gemini_with_error(
    api_key: str,
    prompt: str,
    image_b64: Optional[str] = None,
    mime_type: str = "image/jpeg",
    timeout: int = 20,
    max_output_tokens: Optional[int] = None,
    extra_images: Optional[List[Tuple[str, str]]] = None,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """Call Gemini text/vision API with model fallback and return parsed JSON plus error.

    Args:
        api_key: Gemini API key string.
        prompt: Text prompt requesting a JSON object response.
        image_b64: Optional primary base64-encoded image.
        mime_type: MIME type of ``image_b64``.
        timeout: HTTP timeout in seconds.
        max_output_tokens: Optional maximum output token limit.
        extra_images: Optional additional ``(base64_data, mime_type)`` images.

    Returns:
        A ``(parsed_json, error_message)`` tuple.
    """
    key = (api_key or "").strip()
    if not key:
        return None, None
    parts: List[Dict[str, Any]] = [{"text": prompt}]
    if image_b64:
        parts.append({"inline_data": {"mime_type": mime_type or "image/jpeg", "data": image_b64}})
    if extra_images:
        for img_data, img_mime in extra_images:
            if img_data:
                parts.append({"inline_data": {"mime_type": img_mime or "image/jpeg", "data": img_data}})

    models = list(GEMINI_TEXT_VISION_MODELS)
    last_err: Optional[str] = None
    saw_unavailable = False

    def _try_model(model: str) -> Tuple[Optional[Dict[str, Any]], Optional[str], bool, bool]:
        """Attempt one Gemini generateContent JSON request against the given model ID."""
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        payload = {
            "contents": [{"parts": parts}],
            "generationConfig": _build_generation_config(
                model, max_output_tokens=max_output_tokens, use_json=True
            ),
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "x-goog-api-key": key},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            candidates = body.get("candidates") or []
            if not candidates:
                return None, "Gemini returned an empty response.", False, False
            text_parts = (candidates[0].get("content") or {}).get("parts") or []
            non_thought = [p for p in text_parts if isinstance(p, dict) and not p.get("thought")]
            combined = "\n".join(str(p.get("text") or "") for p in non_thought)
            if not combined.strip():
                return None, "Gemini returned an empty response.", False, False
            parsed = _extract_json_block(combined)
            if not parsed:
                return None, "Gemini returned an unexpected response format.", False, False
            return parsed, None, False, False
        except urllib.error.HTTPError as exc:
            err = _read_gemini_http_error(exc)
            if _is_invalid_key_classified(err):
                return None, err, False, False
            unavail = (
                exc.code in (400, 404)
                or exc.code >= 500
                or "model isn't available" in err.lower()
            )
            if unavail or _is_paid_tier_message(err):
                return None, err, True, unavail
            return None, err, False, False
        except (urllib.error.URLError, TimeoutError) as exc:
            return None, f"Could not reach Google Gemini ({exc}).", True, False
        except (json.JSONDecodeError, KeyError, ValueError):
            return None, "Gemini returned an unexpected response format.", False, False

    for model in models:
        parsed, err, should_retry, unavail = _try_model(model)
        if parsed is not None:
            return parsed, None
        if err:
            last_err = err
        if unavail:
            saw_unavailable = True
        if not should_retry:
            return None, last_err

    if saw_unavailable:
        discovered = _dispatch.discover_gemini_flash_model(key)
        if discovered and discovered not in models:
            parsed, err, _retry, _unavail = _try_model(discovered)
            if parsed is not None:
                return parsed, None
            if err:
                last_err = err

    return None, last_err or "The requested Gemini model isn't available for this API key."


def _call_gemini(
    api_key: str,
    prompt: str,
    image_b64: Optional[str] = None,
    mime_type: str = "image/jpeg",
    timeout: int = 20,
    max_output_tokens: Optional[int] = None,
    extra_images: Optional[List[Tuple[str, str]]] = None,
) -> Optional[Dict[str, Any]]:
    """Call Gemini text/vision API and return only the parsed JSON object on success.

    Args:
        api_key: Gemini API key string.
        prompt: Text prompt requesting JSON output.
        image_b64: Optional primary base64-encoded image.
        mime_type: MIME type of ``image_b64``.
        timeout: HTTP timeout in seconds.
        max_output_tokens: Optional output token cap.
        extra_images: Optional additional ``(base64_data, mime_type)`` images.

    Returns:
        Parsed JSON dictionary, or ``None`` if the request failed.
    """
    data, _ = _dispatch.call_gemini_with_error(
        api_key,
        prompt,
        image_b64=image_b64,
        mime_type=mime_type,
        timeout=timeout,
        max_output_tokens=max_output_tokens,
        extra_images=extra_images,
    )
    return data


def _call_gemini_image_detailed(
    api_key: str,
    prompt: str,
    ref_image_data_url: str = "",
    timeout: int = 30,
) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """Call Gemini image models with discovery fallback and return image data URL, model, and error.

    Args:
        api_key: Gemini API key string.
        prompt: Image generation or editing prompt.
        ref_image_data_url: Optional reference image data URL or raw base64 string.
        timeout: HTTP timeout in seconds.

    Returns:
        A ``(data_url, model_used, error_message)`` tuple.
    """
    key = (api_key or "").strip()
    if not key:
        return None, None, "No Gemini API key provided."
    parts: List[Dict[str, Any]] = [{"text": prompt}]
    raw_ref = (ref_image_data_url or "").strip()
    if raw_ref:
        mime = "image/jpeg"
        b64 = raw_ref
        if raw_ref.startswith("data:") and "," in raw_ref:
            header, b64 = raw_ref.split(",", 1)
            m = re.search(r"data:([^;]+)", header)
            if m:
                mime = m.group(1)
        if b64:
            parts.append({"inline_data": {"mime_type": mime, "data": b64}})

    payload_bytes = json.dumps(
        {
            "contents": [{"parts": parts}],
            "generationConfig": {"responseModalities": ["TEXT", "IMAGE"]},
        }
    ).encode("utf-8")

    models = list(GEMINI_IMAGE_MODELS)
    last_error: Optional[str] = None
    paid_tier_error: Optional[str] = None
    saw_unavailable = False

    def _try_image_model(model: str) -> Tuple[Optional[str], Optional[str], bool, bool]:
        """Attempt one Gemini image-generation request against the given model ID."""
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        req = urllib.request.Request(
            url,
            data=payload_bytes,
            headers={"Content-Type": "application/json", "x-goog-api-key": key},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            candidates = body.get("candidates") or []
            out_parts = (candidates[0].get("content") or {}).get("parts") or [] if candidates else []
            for p in out_parts:
                if not isinstance(p, dict):
                    continue
                inline = p.get("inlineData") or p.get("inline_data")
                if isinstance(inline, dict) and inline.get("data"):
                    out_mime = inline.get("mimeType") or inline.get("mime_type") or "image/png"
                    return f"data:{out_mime};base64,{inline['data']}", None, False, False
            return None, "Gemini did not return an image. Try a different prompt or photo.", True, False
        except urllib.error.HTTPError as exc:
            err = _read_gemini_http_error(exc)
            if _is_invalid_key_classified(err):
                return None, err, False, False
            unavail = (
                exc.code in (400, 404)
                or exc.code >= 500
                or "model isn't available" in err.lower()
            )
            return None, err, True, unavail
        except Exception as exc:
            return None, f"Could not reach Google Gemini ({exc}).", True, False

    for model in models:
        img_url, err, should_retry, unavail = _try_image_model(model)
        if img_url:
            return img_url, model, None
        if err:
            last_error = err
            if _is_paid_tier_message(err):
                paid_tier_error = err
        if unavail:
            saw_unavailable = True
        if not should_retry:
            return None, None, paid_tier_error or last_error

    if saw_unavailable and not paid_tier_error:
        discovered = _dispatch.discover_gemini_image_model(key)
        if discovered and discovered not in models:
            img_url, err, _retry, _unavail = _try_image_model(discovered)
            if img_url:
                return img_url, discovered, None
            if err:
                last_error = err
                if _is_paid_tier_message(err):
                    paid_tier_error = err

    return None, None, paid_tier_error or last_error or "Could not generate image with your Gemini API key."


def _call_gemini_image_with_error(
    api_key: str, prompt: str, ref_image_data_url: str = ""
) -> Tuple[Optional[str], Optional[str]]:
    """Call Gemini image generation and return only the image data URL and error string.

    Args:
        api_key: Gemini API key string.
        prompt: Image generation or editing prompt.
        ref_image_data_url: Optional reference image data URL.

    Returns:
        A ``(data_url, error_message)`` tuple.
    """
    img, _model, err = _dispatch.call_gemini_image_detailed(api_key, prompt, ref_image_data_url)
    return img, err


def _call_gemini_image(api_key: str, prompt: str, ref_image_data_url: str = "") -> Optional[str]:
    """Call Gemini image generation and return the resulting data URL on success.

    Args:
        api_key: Gemini API key string.
        prompt: Image generation or editing prompt.
        ref_image_data_url: Optional reference image data URL.

    Returns:
        Generated image data URL string, or ``None`` if generation failed.
    """
    img, _ = _call_gemini_image_with_error(api_key, prompt, ref_image_data_url)
    return img


def _call_ai_with_error(
    provider: str,
    api_key: str,
    prompt: str,
    image_b64: Optional[str] = None,
    mime_type: str = "image/jpeg",
    timeout: int = 22,
    max_output_tokens: Optional[int] = None,
    extra_images: Optional[List[Tuple[str, str]]] = None,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """Route a structured JSON text/vision request to Gemini, OpenAI, or Claude.

    Args:
        provider: Active provider name (``"gemini"``, ``"openai"``, or ``"claude"``).
        api_key: API key for the chosen provider.
        prompt: Text prompt requesting JSON output.
        image_b64: Optional primary base64-encoded image.
        mime_type: MIME type of ``image_b64``.
        timeout: HTTP timeout in seconds.
        max_output_tokens: Optional output token limit.
        extra_images: Optional extra ``(base64_data, mime_type)`` images.

    Returns:
        A ``(parsed_json, error_message)`` tuple.
    """
    if not provider or not (api_key or "").strip():
        return None, None
    if provider == "openai":
        parsed, _model, err = _call_openai_with_error(
            api_key,
            prompt,
            image_b64=image_b64,
            mime_type=mime_type,
            timeout=timeout,
            max_output_tokens=max_output_tokens,
            extra_images=extra_images,
            use_json=True,
        )
        return parsed, err
    if provider == "claude":
        parsed, _model, err = _call_claude_with_error(
            api_key,
            prompt,
            image_b64=image_b64,
            mime_type=mime_type,
            timeout=timeout,
            max_output_tokens=max_output_tokens,
            extra_images=extra_images,
            use_json=True,
        )
        return parsed, err
    return _dispatch.call_gemini_with_error(
        api_key,
        prompt,
        image_b64=image_b64,
        mime_type=mime_type,
        timeout=timeout,
        max_output_tokens=max_output_tokens,
        extra_images=extra_images,
    )


def _call_ai_image_detailed(
    provider: str,
    api_key: str,
    prompt: str,
    ref_image_data_url: str = "",
    timeout: int = 45,
) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """Route an image generation or editing request to the configured image provider.

    Args:
        provider: Image provider name (``"gemini"``, ``"openai"``, or ``"claude"``).
        api_key: API key for the chosen provider.
        prompt: Image generation or editing prompt.
        ref_image_data_url: Optional reference image data URL.
        timeout: HTTP timeout in seconds.

    Returns:
        A ``(data_url, model_used, error_message)`` tuple.
    """
    if provider == "claude":
        return None, None, CLAUDE_NO_IMAGE_ERROR
    if provider == "openai":
        return _call_openai_image_detailed(api_key, prompt, ref_image_data_url, timeout=timeout)
    if provider == "gemini":
        return _dispatch.call_gemini_image_detailed(api_key, prompt, ref_image_data_url, timeout=timeout)
    return None, None, "Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate AI images."


def ping_gemini_api_key_zero_cost(api_key: str) -> Dict[str, Any]:
    """Verify a Gemini API key strictly via ``GET /v1beta/models`` (0 tokens, $0.00).

    Args:
        api_key: Gemini API key string to verify.

    Returns:
        Status dictionary with ``configured``, ``valid``, ``zero_cost``, ``model_count``,
        ``flash_model``, ``image_model``, and ``error`` keys.
    """
    key = (api_key or "").strip()
    if not key:
        return {
            "configured": False,
            "valid": False,
            "zero_cost": True,
            "model_count": 0,
            "flash_model": None,
            "image_model": None,
            "error": "Key not configured.",
        }

    def _redact_key(msg: str) -> str:
        """Mask the raw API key value inside an error message before returning it."""
        if len(key) >= 6 and key in msg:
            return msg.replace(key, "[REDACTED]")
        return msg

    url = "https://generativelanguage.googleapis.com/v1beta/models"
    req = urllib.request.Request(url, headers={"x-goog-api-key": key}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            status = getattr(resp, "status", 200)
            raw_bytes = resp.read()
        if status != 200:
            raw_msg = f"Gemini API returned HTTP {status}"
            try:
                err_body = json.loads(raw_bytes.decode("utf-8"))
                if isinstance(err_body, dict) and isinstance(err_body.get("error"), dict):
                    err_obj = err_body["error"]
                    raw_msg = str(err_obj.get("message") or raw_msg)
                    details = err_obj.get("details")
                    if isinstance(details, list):
                        reasons = [
                            str(d.get("reason") or "")
                            for d in details
                            if isinstance(d, dict) and d.get("reason")
                        ]
                        if reasons and not any(r.lower() in raw_msg.lower() for r in reasons):
                            raw_msg = f"{raw_msg} ({', '.join(reasons)})"
            except Exception:
                pass
            return {
                "configured": True,
                "valid": False,
                "zero_cost": True,
                "model_count": 0,
                "flash_model": None,
                "image_model": None,
                "error": _redact_key(_classify_gemini_error(status, raw_msg)),
            }
        data = json.loads(raw_bytes.decode("utf-8"))
        models = data.get("models") if isinstance(data, dict) else None
        model_list = models if isinstance(models, list) else []
        return {
            "configured": True,
            "valid": True,
            "zero_cost": True,
            "model_count": len(model_list),
            "flash_model": _select_gemini_flash_model(model_list, exclude_known=False),
            "image_model": _select_gemini_image_model(model_list, exclude_known=False),
            "error": None,
        }
    except urllib.error.HTTPError as exc:
        err = _redact_key(_read_gemini_http_error(exc))
        return {
            "configured": True,
            "valid": False,
            "zero_cost": True,
            "model_count": 0,
            "flash_model": None,
            "image_model": None,
            "error": err,
        }
    except Exception as exc:
        err = _redact_key(f"Could not reach Google Gemini ({exc}).")
        return {
            "configured": True,
            "valid": False,
            "zero_cost": True,
            "model_count": 0,
            "flash_model": None,
            "image_model": None,
            "error": err,
        }


def verify_gemini_api_key(gemini_api_key: str = "") -> Dict[str, Any]:
    """Verify that a user-supplied Gemini API key works for text generation before saving it.

    Args:
        gemini_api_key: Gemini API key string to test.

    Returns:
        Dictionary with ``valid`` bool and either ``model`` (on success) or ``error``.
    """
    api_key = (gemini_api_key or "").strip()
    if not api_key:
        return {"valid": False, "error": "Please enter a Gemini API key."}
    models = list(GEMINI_TEXT_VISION_MODELS)
    last_err = None
    saw_unavailable = False

    def _try_model(model: str) -> Tuple[bool, int, Optional[str]]:
        """Send a minimal text probe to verify access to the given Gemini model ID."""
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        payload = json.dumps(
            {
                "contents": [{"parts": [{"text": "Reply OK"}]}],
                "generationConfig": _build_generation_config(
                    model, max_output_tokens=4, use_json=False, temperature=0
                ),
            }
        ).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=payload,
            headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=7) as resp:
            if 200 <= resp.status < 300:
                return True, resp.status, None
            return False, resp.status, f"Gemini API returned HTTP {resp.status}"

    try:
        for model in models:
            try:
                ok, _st, err = _try_model(model)
                if ok:
                    return {"valid": True, "model": model}
                last_err = err
            except urllib.error.HTTPError as exc:
                last_err = _read_gemini_http_error(exc)
                if _is_invalid_key_classified(last_err):
                    return {"valid": False, "error": last_err}
                if exc.code in (400, 404) or exc.code >= 500 or "model isn't available" in last_err.lower():
                    saw_unavailable = True
                    continue
                return {"valid": False, "error": last_err}
            except (TimeoutError, urllib.error.URLError) as exc:
                last_err = f"Could not reach Google Gemini ({exc})."
                continue
        if saw_unavailable:
            discovered = _dispatch.discover_gemini_flash_model(api_key)
            if discovered and discovered not in models:
                try:
                    ok, _st, err = _try_model(discovered)
                    if ok:
                        return {"valid": True, "model": discovered}
                    last_err = err
                except urllib.error.HTTPError as exc:
                    last_err = _read_gemini_http_error(exc)
                except (TimeoutError, urllib.error.URLError) as exc:
                    last_err = f"Could not reach Google Gemini ({exc})."
    except Exception as exc:
        return {"valid": False, "error": f"Could not reach Google Gemini ({exc})."}
    return {"valid": False, "error": last_err or "The requested Gemini model isn't available for this API key."}


def check_gemini_features(gemini_api_key: str = "") -> Dict[str, Any]:
    """Probe both text/vision and image-generation capabilities for a Gemini API key.

    Args:
        gemini_api_key: Gemini API key string.

    Returns:
        Capability report containing ``valid``, ``error``, ``text_vision``, and ``image_gen``.
    """
    api_key = (gemini_api_key or "").strip()
    if not api_key:
        err = "Please enter a Gemini API key."
        return {
            "valid": False,
            "error": err,
            "text_vision": {
                "ok": False,
                "model": None,
                "features": list(TEXT_VISION_FEATURES),
                "error": err,
            },
            "image_gen": {
                "ok": False,
                "model": None,
                "paid_tier_required": False,
                "features": list(IMAGE_GEN_FEATURES),
                "error": err,
            },
        }

    tv_res = verify_gemini_api_key(api_key)
    tv_ok = bool(tv_res.get("valid"))
    tv_err = None if tv_ok else (tv_res.get("error") or "Could not verify Gemini text/vision access.")

    if not tv_ok and tv_err and _is_invalid_key_classified(tv_err):
        img_url, img_model, img_err = None, None, tv_err
    else:
        img_url, img_model, img_err = _dispatch.call_gemini_image_detailed(
            api_key, FEATURE_CHECK_SWATCH_PROMPT, timeout=20
        )

    img_ok = bool(img_url)
    paid_req = bool(not img_ok and img_err and _is_paid_tier_message(img_err))
    valid = tv_ok or img_ok
    return {
        "valid": valid,
        "error": None if valid else (tv_err or img_err),
        "text_vision": {
            "ok": tv_ok,
            "model": tv_res.get("model") if tv_ok else None,
            "features": list(TEXT_VISION_FEATURES),
            "error": tv_err,
        },
        "image_gen": {
            "ok": img_ok,
            "model": img_model if img_ok else None,
            "paid_tier_required": paid_req,
            "features": list(IMAGE_GEN_FEATURES),
            "error": None if img_ok else img_err,
        },
    }


def verify_ai_api_key(provider: str = "gemini", api_key: str = "") -> Dict[str, Any]:
    """Verify a user-supplied Gemini, OpenAI (ChatGPT), or Claude (Anthropic) API key.

    Args:
        provider: Provider identifier (``"gemini"``, ``"openai"``, or ``"claude"``).
        api_key: API key string to verify.

    Returns:
        Dictionary with ``valid``, ``provider``, and either ``model`` or ``error``.
    """
    prov = (provider or "gemini").strip().lower()
    if prov not in SUPPORTED_AI_PROVIDERS:
        return {"valid": False, "provider": prov, "error": f"Unsupported AI provider: {prov}"}
    key = (api_key or "").strip()
    if prov == "openai":
        if not key:
            return {"valid": False, "provider": "openai", "error": "Please enter an OpenAI (ChatGPT) API key."}
        parsed, model, err = _call_openai_with_error(
            key, "Reply OK", timeout=10, max_output_tokens=16, use_json=False
        )
        if parsed is not None:
            return {"valid": True, "provider": "openai", "model": model}
        return {"valid": False, "provider": "openai", "error": err or "Could not verify OpenAI API key."}
    if prov == "claude":
        if not key:
            return {"valid": False, "provider": "claude", "error": "Please enter a Claude (Anthropic) API key."}
        parsed, model, err = _call_claude_with_error(
            key, "Reply OK", timeout=10, max_output_tokens=16, use_json=False
        )
        if parsed is not None:
            return {"valid": True, "provider": "claude", "model": model}
        return {"valid": False, "provider": "claude", "error": err or "Could not verify Claude API key."}
    res = verify_gemini_api_key(key)
    return {**res, "provider": "gemini"}


def check_ai_features(provider: str = "gemini", api_key: str = "") -> Dict[str, Any]:
    """Probe both text/vision and image-generation capabilities for Gemini, OpenAI, or Claude.

    Args:
        provider: Provider identifier (``"gemini"``, ``"openai"``, or ``"claude"``).
        api_key: Provider API key string.

    Returns:
        Capability dictionary containing ``valid``, ``provider``, ``error``, ``text_vision``,
        and ``image_gen``.
    """
    prov = (provider or "gemini").strip().lower()
    key = (api_key or "").strip()
    if prov not in SUPPORTED_AI_PROVIDERS:
        err = f"Unsupported AI provider: {prov}"
        return {
            "valid": False,
            "provider": prov,
            "error": err,
            "text_vision": {"ok": False, "model": None, "features": list(TEXT_VISION_FEATURES), "error": err},
            "image_gen": {"ok": False, "model": None, "paid_tier_required": False, "unsupported_by_provider": False, "features": list(IMAGE_GEN_FEATURES), "error": err},
        }
    if prov == "gemini":
        res = check_gemini_features(key)
        res["provider"] = "gemini"
        res["image_gen"].setdefault("unsupported_by_provider", False)
        return res
    if prov == "claude":
        if not key:
            err = "Please enter a Claude (Anthropic) API key."
            return {
                "valid": False,
                "provider": "claude",
                "error": err,
                "text_vision": {"ok": False, "model": None, "features": list(TEXT_VISION_FEATURES), "error": err},
                "image_gen": {"ok": False, "model": None, "paid_tier_required": False, "unsupported_by_provider": True, "features": list(IMAGE_GEN_FEATURES), "error": CLAUDE_NO_IMAGE_ERROR},
            }
        tv_res = verify_ai_api_key("claude", key)
        tv_ok = bool(tv_res.get("valid"))
        tv_err = None if tv_ok else (tv_res.get("error") or "Could not verify Claude text/vision access.")
        return {
            "valid": tv_ok,
            "provider": "claude",
            "error": None if tv_ok else tv_err,
            "text_vision": {"ok": tv_ok, "model": tv_res.get("model") if tv_ok else None, "features": list(TEXT_VISION_FEATURES), "error": tv_err},
            "image_gen": {"ok": False, "model": None, "paid_tier_required": False, "unsupported_by_provider": True, "features": list(IMAGE_GEN_FEATURES), "error": CLAUDE_NO_IMAGE_ERROR},
        }
    # OpenAI (ChatGPT)
    if not key:
        err = "Please enter an OpenAI (ChatGPT) API key."
        return {
            "valid": False,
            "provider": "openai",
            "error": err,
            "text_vision": {"ok": False, "model": None, "features": list(TEXT_VISION_FEATURES), "error": err},
            "image_gen": {"ok": False, "model": None, "paid_tier_required": False, "unsupported_by_provider": False, "features": list(IMAGE_GEN_FEATURES), "error": err},
        }
    tv_res = verify_ai_api_key("openai", key)
    tv_ok = bool(tv_res.get("valid"))
    tv_err = None if tv_ok else (tv_res.get("error") or "Could not verify OpenAI text/vision access.")
    if not tv_ok and tv_err and _is_invalid_key_classified(tv_err):
        img_url, img_model, img_err = None, None, tv_err
    else:
        img_url, img_model, img_err = _call_openai_image_detailed(key, FEATURE_CHECK_SWATCH_PROMPT, timeout=25)
    img_ok = bool(img_url)
    valid = tv_ok or img_ok
    return {
        "valid": valid,
        "provider": "openai",
        "error": None if valid else (tv_err or img_err),
        "text_vision": {"ok": tv_ok, "model": tv_res.get("model") if tv_ok else None, "features": list(TEXT_VISION_FEATURES), "error": tv_err},
        "image_gen": {"ok": img_ok, "model": img_model if img_ok else None, "paid_tier_required": False, "unsupported_by_provider": False, "features": list(IMAGE_GEN_FEATURES), "error": None if img_ok else img_err},
    }
