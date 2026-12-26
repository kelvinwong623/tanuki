"""Facade-aware AI call dispatchers preserving ``app.ai_stylist`` mock patches.

Existing unit tests patch private call helpers directly on ``app.ai_stylist``
(for example ``mock.patch("app.ai_stylist._call_ai_with_error", ...)``). Each
helper in this module checks whether ``app.ai_stylist`` is loaded in
``sys.modules`` and invokes the attribute on the facade when present, falling
back to the canonical implementation in ``app.stylist.providers``.
"""

from __future__ import annotations

import sys
from typing import Any, Callable, Dict, List, Optional, Tuple


def _resolve_facade_callable(attr_name: str, fallback: Callable[..., Any]) -> Callable[..., Any]:
    """Resolve an AI helper from ``app.ai_stylist`` if loaded, otherwise return ``fallback``.

    Args:
        attr_name: Attribute name on ``app.ai_stylist`` (e.g. ``"_call_ai_with_error"``).
        fallback: Canonical callable from ``app.stylist.providers``.

    Returns:
        The callable bound on ``app.ai_stylist`` when available, or ``fallback``.
    """
    facade = sys.modules.get("app.ai_stylist")
    if facade is not None:
        candidate = getattr(facade, attr_name, None)
        if callable(candidate):
            return candidate
    return fallback


def call_ai_with_error(
    provider: str,
    api_key: str,
    prompt: str,
    image_b64: Optional[str] = None,
    mime_type: str = "image/jpeg",
    timeout: int = 22,
    max_output_tokens: Optional[int] = None,
    extra_images: Optional[List[Tuple[str, str]]] = None,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """Dispatch a text/vision JSON AI request through the ``app.ai_stylist`` facade when patched.

    Args:
        provider: Provider identifier (``"gemini"``, ``"openai"``, or ``"claude"``).
        api_key: Provider API key string.
        prompt: Text prompt instructing the model to return JSON.
        image_b64: Optional primary base64-encoded image payload.
        mime_type: MIME type of ``image_b64``.
        timeout: HTTP timeout in seconds.
        max_output_tokens: Optional output token cap.
        extra_images: Optional list of ``(base64_data, mime_type)`` tuples.

    Returns:
        A ``(parsed_json, error_message)`` tuple.
    """
    from app.stylist import providers

    fn = _resolve_facade_callable("_call_ai_with_error", providers._call_ai_with_error)
    return fn(
        provider,
        api_key,
        prompt,
        image_b64=image_b64,
        mime_type=mime_type,
        timeout=timeout,
        max_output_tokens=max_output_tokens,
        extra_images=extra_images,
    )


def call_ai_image_detailed(
    provider: str,
    api_key: str,
    prompt: str,
    ref_image_data_url: str = "",
    timeout: int = 45,
) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """Dispatch an AI image generation/editing call through the ``app.ai_stylist`` facade when patched.

    Args:
        provider: Image provider identifier (``"gemini"``, ``"openai"``, or ``"claude"``).
        api_key: Provider API key string.
        prompt: Image generation or editing prompt.
        ref_image_data_url: Optional reference image data URL or raw base64 string.
        timeout: HTTP timeout in seconds.

    Returns:
        A ``(data_url, model_used, error_message)`` tuple.
    """
    from app.stylist import providers

    fn = _resolve_facade_callable("_call_ai_image_detailed", providers._call_ai_image_detailed)
    return fn(
        provider,
        api_key,
        prompt,
        ref_image_data_url=ref_image_data_url,
        timeout=timeout,
    )


def call_gemini_with_error(
    api_key: str,
    prompt: str,
    image_b64: Optional[str] = None,
    mime_type: str = "image/jpeg",
    timeout: int = 20,
    max_output_tokens: Optional[int] = None,
    extra_images: Optional[List[Tuple[str, str]]] = None,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """Dispatch a Gemini text/vision call through ``app.ai_stylist._call_gemini_with_error`` when patched.

    Args:
        api_key: Gemini API key string.
        prompt: Text prompt expecting a JSON response.
        image_b64: Optional primary base64-encoded image payload.
        mime_type: MIME type of ``image_b64``.
        timeout: HTTP timeout in seconds.
        max_output_tokens: Optional output token cap.
        extra_images: Optional list of ``(base64_data, mime_type)`` tuples.

    Returns:
        A ``(parsed_json, error_message)`` tuple.
    """
    from app.stylist import providers

    fn = _resolve_facade_callable("_call_gemini_with_error", providers._call_gemini_with_error)
    return fn(
        api_key,
        prompt,
        image_b64=image_b64,
        mime_type=mime_type,
        timeout=timeout,
        max_output_tokens=max_output_tokens,
        extra_images=extra_images,
    )


def call_gemini_image_detailed(
    api_key: str,
    prompt: str,
    ref_image_data_url: str = "",
    timeout: int = 30,
) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """Dispatch a Gemini image generation call through ``app.ai_stylist._call_gemini_image_detailed`` when patched.

    Args:
        api_key: Gemini API key string.
        prompt: Image generation or editing prompt.
        ref_image_data_url: Optional reference image data URL or raw base64 string.
        timeout: HTTP timeout in seconds.

    Returns:
        A ``(data_url, model_used, error_message)`` tuple.
    """
    from app.stylist import providers

    fn = _resolve_facade_callable("_call_gemini_image_detailed", providers._call_gemini_image_detailed)
    return fn(
        api_key,
        prompt,
        ref_image_data_url=ref_image_data_url,
        timeout=timeout,
    )


def discover_gemini_flash_model(api_key: str) -> Optional[str]:
    """Dispatch Gemini flash model discovery through ``app.ai_stylist._discover_gemini_flash_model`` when patched.

    Args:
        api_key: Gemini API key string.

    Returns:
        A discovered Gemini text/vision model name, or ``None`` if unavailable.
    """
    from app.stylist import providers

    fn = _resolve_facade_callable("_discover_gemini_flash_model", providers._discover_gemini_flash_model)
    return fn(api_key)


def discover_gemini_image_model(api_key: str) -> Optional[str]:
    """Dispatch Gemini image model discovery through ``app.ai_stylist._discover_gemini_image_model`` when patched.

    Args:
        api_key: Gemini API key string.

    Returns:
        A discovered Gemini image model name, or ``None`` if unavailable.
    """
    from app.stylist import providers

    fn = _resolve_facade_callable("_discover_gemini_image_model", providers._discover_gemini_image_model)
    return fn(api_key)
