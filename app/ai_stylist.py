"""AI garment scanning (Gemini Vision + Local Smart Scan) and fashion outfit engine."""

from __future__ import annotations

import base64
import itertools
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Dict, List, Optional, Tuple

from app.color_utils import (
    evaluate_palette_harmony,
    extract_item_colors,
    nearest_fashion_color,
    normalize_color_list,
)

CATEGORIES = ("tops", "bottoms", "outerwear", "dresses", "shoes", "accessories")

GEMINI_TEXT_VISION_MODELS = (
    "gemini-3.5-flash-lite",
    "gemini-4-hydrogen",
    "gemini-3.1-flash-lite",
    "gemini-flash-latest",
    "gemini-2.5-flash-lite",
)

GEMINI_IMAGE_MODELS = (
    "gemini-3.1-flash-lite-image",
    "gemini-nano-banana-2.1",
    "gemini-3.1-flash-image",
    "gemini-2.5-flash-image",
)

SUPPORTED_AI_PROVIDERS = ("gemini", "openai", "claude")

OPENAI_TEXT_VISION_MODELS = (
    "gpt-5-mini",
    "gpt-4.1-mini",
    "gpt-4o-mini",
)

OPENAI_IMAGE_MODELS = (
    "gpt-image-1-mini",
    "gpt-image-1",
)

CLAUDE_TEXT_VISION_MODELS = (
    "claude-haiku-5-5",
    "claude-sonnet-5-6",
    "claude-haiku-4-5",
    "claude-sonnet-4-5",
)

ANTHROPIC_API_VERSION = "2023-06-01"

TEXT_VISION_FEATURES = (
    "Photo Scan",
    "Stylist",
    "Trip Planner",
    "Piece Suggester",
    "Look Concepts",
)
IMAGE_GEN_FEATURES = ("Studio Garment Photos", "AI Lookbook Images", "Virtual Try-On")
FEATURE_CHECK_SWATCH_PROMPT = "A plain minimalist off-white studio fabric swatch"
PAID_TIER_BILLING_ERROR = (
    "Nano Banana / Gemini image models require Google AI Studio Paid Tier billing. "
    "Photo Scan, Stylist, Trip Planner, Piece Suggester, and Look Concepts work on the Free Tier."
)
CLAUDE_NO_IMAGE_ERROR = (
    "Claude (Anthropic) does not offer native image generation. "
    "Pair it with a Paid Gemini or ChatGPT (OpenAI) API key for Studio Garment Photos, "
    "AI Lookbook Photos, and Virtual Try-On."
)

DEFAULT_SUBCATEGORIES: Dict[str, List[str]] = {
    "tops": [
        "T-Shirt",
        "Button-Up Shirt",
        "Crewneck Sweater",
        "Turtleneck",
        "Cardigan",
        "Hoodie / Sweatshirt",
        "Knit Top",
        "Polo",
        "Tank / Camisole",
        "Blouse",
    ],
    "bottoms": [
        "Straight Jeans",
        "Wide-Leg Jeans",
        "Slim Jeans",
        "Tailored Trousers",
        "Chinos",
        "Shorts",
        "Midi Skirt",
        "Mini Skirt",
        "Joggers / Sweatpants",
        "Cargo Pants",
    ],
    "outerwear": [
        "Overcoat",
        "Trench Coat",
        "Blazer",
        "Field / Utility Jacket",
        "Bomber Jacket",
        "Denim Jacket",
        "Leather Jacket",
        "Puffer / Parka",
        "Rain Shell",
    ],
    "dresses": [
        "Midi Dress",
        "Maxi Dress",
        "Mini Dress",
        "Slip Dress",
        "Shirt Dress",
        "Jumpsuit / Romper",
    ],
    "shoes": [
        "Low-Top Sneakers",
        "Running Sneakers",
        "Chelsea Boots",
        "Lace-Up Boots",
        "Loafers",
        "Dress Shoes / Oxfords",
        "Heels / Pumps",
        "Sandals / Slides",
        "Flats / Mules",
    ],
    "accessories": [
        "Tote Bag",
        "Crossbody Bag",
        "Backpack",
        "Belt",
        "Scarf",
        "Hat / Cap",
        "Beanie",
        "Watch / Jewelry",
        "Sunglasses",
    ],
}

TREND_PROFILES: Dict[str, Dict[str, Any]] = {
    "balanced": {
        "label": "Current Mix (2026 Editorial)",
        "description": "Balanced modern styling blending clean tailoring, relaxed proportions, and tonal layers.",
        "preferred_colors": ["ivory", "espresso", "navy", "charcoal", "camel", "burgundy", "olive", "cream", "denim"],
        "preferred_fits": ["relaxed", "tailored", "straight", "boxy", "regular"],
        "preferred_tags": ["minimal", "tailored", "classic", "casual", "elevated", "layered"],
        "tip": "Modern Editorial Balance: Clean anchor pieces paired with one relaxed or tactile element.",
    },
    "quiet-luxury": {
        "label": "Quiet Luxury & Tailoring",
        "description": "Understated tonal neutrals, crisp tailoring, cashmere/wool textures, and zero loud logos.",
        "preferred_colors": ["ivory", "cream", "oatmeal", "camel", "espresso", "charcoal", "navy", "black", "stone", "taupe"],
        "preferred_fits": ["tailored", "relaxed", "wide", "straight"],
        "preferred_tags": ["minimal", "tailored", "classic", "elevated", "smart", "knit", "linen", "wool"],
        "tip": "Quiet Luxury: Stick to rich neutrals and let drape, texture, and tailoring do the talking.",
    },
    "90s-relaxed": {
        "label": "90s Relaxed Heritage",
        "description": "Straight or wide-leg denim, boxy tees, vintage leather or suede layers, and clean retro sneakers.",
        "preferred_colors": ["denim", "white", "black", "grey", "navy", "espresso", "burgundy", "olive"],
        "preferred_fits": ["relaxed", "boxy", "wide", "straight", "oversized"],
        "preferred_tags": ["vintage", "90s", "denim", "casual", "street", "retro", "relaxed"],
        "tip": "90s Heritage Proportion: Ground a boxy or relaxed top with straight-leg denim and clean low-profile shoes.",
    },
    "utility-earth": {
        "label": "Utility & Gorpcore Edge",
        "description": "Earth-toned layers, weatherproof technical shells, cargo/utility textures, and sturdy footwear.",
        "preferred_colors": ["olive", "sage", "khaki", "sand", "charcoal", "black", "rust", "terracotta", "forest"],
        "preferred_fits": ["relaxed", "oversized", "regular"],
        "preferred_tags": ["utility", "gorpcore", "outdoor", "technical", "cargo", "street", "layered"],
        "tip": "Utility Styling: Pair rugged earth tones or technical outerwear with clean neutral base layers.",
    },
    "espresso-burgundy": {
        "label": "Espresso, Burgundy & Cream",
        "description": "2026 standout palette: deep espresso and wine/burgundy tones softened with butter cream or ivory.",
        "preferred_colors": ["espresso", "chocolate", "burgundy", "oxblood", "ivory", "butter", "cream", "camel", "sand"],
        "preferred_fits": ["tailored", "relaxed", "regular"],
        "preferred_tags": ["editorial", "elevated", "date", "autumn", "smart", "classic"],
        "tip": "Espresso & Burgundy Trend: Swap stark black for rich espresso brown or oxblood, brightened with warm ivory.",
    },
    "smart-athleisure": {
        "label": "Smart Athleisure",
        "description": "Structured coats or crisp overshirts layered cleanly over relaxed knits, joggers, or sleek sneakers.",
        "preferred_colors": ["grey", "black", "white", "navy", "sage", "stone", "charcoal"],
        "preferred_fits": ["relaxed", "slim", "regular", "boxy"],
        "preferred_tags": ["athleisure", "sporty", "minimal", "casual", "travel", "comfort"],
        "tip": "High-Low Sport Chic: Elevate comfortable basics by topping them with a structured jacket or trench.",
    },
    "preppy-layered": {
        "label": "Preppy Layered",
        "description": "Crisp oxfords, fine knits draped or layered, tailored chinos/pleated bottoms, and loafers.",
        "preferred_colors": ["navy", "powder", "ivory", "camel", "burgundy", "forest", "khaki", "white"],
        "preferred_fits": ["regular", "tailored", "relaxed"],
        "preferred_tags": ["preppy", "ivy", "classic", "smart", "layered", "knit"],
        "tip": "Modern Prep: Contrast crisp shirting with textured knitwear and heritage loafers or clean sneakers.",
    },
}


def _extract_json_block(text: str) -> Dict[str, Any]:
    """Parse JSON from a Gemini response that may include markdown fences."""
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
    low = (raw_msg or "").strip().lower()
    return any(
        k in low
        for k in ("limit: 0", "free tier", "free_tier", "billing", "not enabled", "paid tier")
    )


def _is_invalid_key_classified(classified_msg: str) -> bool:
    low = (classified_msg or "").lower()
    return "api key is invalid" in low or "lacks permission" in low


def _build_generation_config(
    model: str,
    max_output_tokens: Optional[int] = None,
    use_json: bool = True,
    temperature: float = 0.25,
) -> Dict[str, Any]:
    """Build generationConfig compatible with Gemini 4 and Gemini 3.x / Flash-Lite models."""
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
    low = (mime_type or "image/jpeg").strip().lower()
    if low in ("image/jpeg", "image/png", "image/gif", "image/webp"):
        return low
    if low == "image/jpg":
        return "image/jpeg"
    return "image/jpeg"


def _parse_data_url_parts(raw_val: str) -> Tuple[Optional[str], str]:
    s = (raw_val or "").strip()
    if not s:
        return None, "image/jpeg"
    if s.startswith("data:") and "," in s:
        header, _, enc = s.partition(",")
        m = re.match(r"data:([^;]+)", header)
        return (enc or None), _normalize_image_mime(m.group(1) if m else "image/jpeg")
    return s, "image/jpeg"


def _classify_openai_error(status: int = 0, raw_msg: str = "") -> str:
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
    """Call OpenAI Chat Completions (text/vision) and return (parsed_json, model, error_message)."""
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
    """Generate or edit an image via OpenAI GPT Image models and return (data_url, model, error)."""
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
    """Call Anthropic Claude Messages API (vision images ordered before text)."""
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
    return _call_gemini_with_error(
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
    if provider == "claude":
        return None, None, CLAUDE_NO_IMAGE_ERROR
    if provider == "openai":
        return _call_openai_image_detailed(api_key, prompt, ref_image_data_url, timeout=timeout)
    if provider == "gemini":
        return _call_gemini_image_detailed(api_key, prompt, ref_image_data_url, timeout=timeout)
    return None, None, "Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate AI images."


def _classify_gemini_error(status: int = 0, raw_msg: str = "") -> str:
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


def _call_gemini_with_error(
    api_key: str,
    prompt: str,
    image_b64: Optional[str] = None,
    mime_type: str = "image/jpeg",
    timeout: int = 20,
    max_output_tokens: Optional[int] = None,
    extra_images: Optional[List[Tuple[str, str]]] = None,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """Call Gemini text/vision API with model fallback and return (parsed_json, error_message)."""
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
        discovered = _discover_gemini_flash_model(key)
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
    """Call Gemini API and return parsed JSON object if successful."""
    data, _ = _call_gemini_with_error(
        api_key,
        prompt,
        image_b64=image_b64,
        mime_type=mime_type,
        timeout=timeout,
        max_output_tokens=max_output_tokens,
        extra_images=extra_images,
    )
    return data


def _normalize_subcategory(cat: str, raw_subcat: str) -> str:
    """Match against canonical subcategories when equivalent, or clean Title-Case custom ones."""
    cleaned = (raw_subcat or "").strip()[:50]
    defaults = DEFAULT_SUBCATEGORIES.get(cat, [])
    if not cleaned:
        return defaults[0] if defaults else "Everyday Piece"

    low = cleaned.lower()
    synonyms = {
        "boxy t-shirt": "T-Shirt",
        "t-shirt / top": "T-Shirt",
        "casual top": "T-Shirt",
        "tee": "T-Shirt",
        "crewneck knit": "Crewneck Sweater",
        "knitwear / sweater": "Crewneck Sweater",
        "sweater": "Crewneck Sweater",
        "jeans": "Straight Jeans",
        "trousers": "Tailored Trousers",
        "active / lounge pants": "Joggers / Sweatpants",
        "skirt": "Midi Skirt",
        "coat": "Overcoat",
        "field / shell jacket": "Field / Utility Jacket",
        "jacket": "Field / Utility Jacket",
        "dress": "Midi Dress",
        "sneakers": "Low-Top Sneakers",
        "boots": "Chelsea Boots",
        "dress shoes / loafers": "Loafers",
        "sandals": "Sandals / Slides",
        "accessory": "Tote Bag",
    }
    if low in synonyms:
        return synonyms[low]

    for opt in defaults:
        if opt.lower() == low:
            return opt

    # Preserve custom/AI-created subcategory with clean capitalization
    return " ".join(w.capitalize() if w.islower() else w for w in cleaned.split())


def _normalize_garment_fields(raw: Dict[str, Any], fallback_hex: str = "#3F3F46") -> Dict[str, Any]:
    """Sanitize AI or user garment categorization into valid schema values."""
    cat = str(raw.get("category", "tops")).lower().strip()
    if cat not in CATEGORIES:
        alias = {
            "top": "tops",
            "shirt": "tops",
            "shirts": "tops",
            "bottom": "bottoms",
            "pants": "bottoms",
            "jeans": "bottoms",
            "coat": "outerwear",
            "jacket": "outerwear",
            "dress": "dresses",
            "shoe": "shoes",
            "footwear": "shoes",
            "accessory": "accessories",
        }
        cat = alias.get(cat, "tops")

    raw_primary_hex = str(raw.get("primary_hex") or fallback_hex).strip()
    if not re.match(r"^#[0-9a-fA-F]{6}$", raw_primary_hex):
        raw_primary_hex = fallback_hex
    raw_secondary_hex = str(raw.get("secondary_hex") or "").strip()

    colors = normalize_color_list(
        raw.get("colors"),
        fallback_hex=raw_primary_hex,
        legacy_secondary_hex=raw_secondary_hex,
    )
    primary_hex = colors[0]["hex"]
    primary_color = colors[0]["name"]

    subcat = _normalize_subcategory(cat, str(raw.get("subcategory") or ""))

    formality = raw.get("formality", 2)
    try:
        formality = max(1, min(5, int(formality)))
    except (TypeError, ValueError):
        formality = 2

    seasons = raw.get("seasons") or ["spring", "summer", "fall"]
    if isinstance(seasons, str):
        seasons = [s.strip().lower() for s in seasons.split(",") if s.strip()]
    valid_seasons = [s for s in seasons if s in ("spring", "summer", "fall", "winter")]
    if not valid_seasons:
        valid_seasons = ["spring", "fall"]

    try:
        temp_min = int(raw.get("temp_min_f", 50))
        temp_max = int(raw.get("temp_max_f", 78))
    except (TypeError, ValueError):
        temp_min, temp_max = 50, 78
    if temp_min > temp_max:
        temp_min, temp_max = temp_max, temp_min

    weather_tags = raw.get("weather_tags") or []
    if isinstance(weather_tags, str):
        weather_tags = [w.strip().lower() for w in weather_tags.split(",") if w.strip()]

    style_tags = raw.get("style_tags") or []
    if isinstance(style_tags, str):
        style_tags = [t.strip().lower() for t in style_tags.split(",") if t.strip()]

    return {
        "name": str(raw.get("name") or f"{primary_color} {subcat}").strip()[:80],
        "brand": str(raw.get("brand") or "").strip()[:50],
        "category": cat,
        "subcategory": subcat,
        "colors": colors,
        "primary_color": primary_color[:40],
        "primary_hex": primary_hex.upper(),
        "pattern": str(raw.get("pattern") or "Solid").strip()[:40],
        "fabric": str(raw.get("fabric") or ("Leather" if cat in ("shoes", "accessories") else "Cotton")).strip()[:40],
        "fit": "" if cat in ("shoes", "accessories") else str(raw.get("fit") or "Regular").strip()[:30],
        "formality": formality,
        "seasons": valid_seasons,
        "temp_min_f": max(-10, min(110, temp_min)),
        "temp_max_f": max(-10, min(115, temp_max)),
        "weather_tags": weather_tags[:6],
        "style_tags": style_tags[:8],
        "notes": str(raw.get("notes") or "").strip()[:300],
    }


def _local_smart_scan(
    filename: str = "",
    hint: str = "",
    dominant_hex: str = "#3F3F46",
    secondary_hex: str = "",
    extracted_hexes: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Heuristic + color-science garment classifier when Gemini API key is not configured."""
    text = f"{filename} {hint}".lower()
    raw_hex_list = extracted_hexes if extracted_hexes else [dominant_hex] + ([secondary_hex] if secondary_hex else [])
    colors = normalize_color_list(raw_hex_list, fallback_hex=dominant_hex, legacy_secondary_hex=secondary_hex)
    color_name = colors[0]["name"]

    # Keyword rules for category + canonical subcategory + clothing defaults
    rules = [
        (("trench",), "outerwear", "Trench Coat", "Cotton Gabardine", 3, ["spring", "fall"], 42, 66, ["water-resistant", "windproof"], ["classic", "layered", "tailored"]),
        (("puffer", "parka"), "outerwear", "Puffer / Parka", "Technical Nylon", 2, ["winter", "fall"], 5, 45, ["insulated", "windproof", "water-resistant"], ["utility", "winter", "layered"]),
        (("overcoat", "coat"), "outerwear", "Overcoat", "Wool Blend", 4, ["fall", "winter"], 18, 58, ["windproof", "insulated"], ["classic", "layered", "tailored"]),
        (("blazer", "suit jacket", "sport coat"), "outerwear", "Blazer", "Wool", 4, ["spring", "fall", "winter"], 45, 72, [], ["tailored", "smart", "minimal"]),
        (("bomber",), "outerwear", "Bomber Jacket", "Nylon / Twill", 2, ["spring", "fall"], 45, 68, ["windproof"], ["casual", "street", "layered"]),
        (("denim jacket",), "outerwear", "Denim Jacket", "Denim", 2, ["spring", "fall"], 48, 72, [], ["90s", "casual", "denim"]),
        (("leather jacket", "moto jacket", "biker jacket"), "outerwear", "Leather Jacket", "Leather", 3, ["spring", "fall", "winter"], 40, 66, ["windproof"], ["classic", "street", "elevated"]),
        (("rain", "shell", "windbreaker", "anorak"), "outerwear", "Rain Shell", "Technical Shell", 2, ["spring", "fall"], 42, 70, ["waterproof", "windproof"], ["utility", "gorpcore"]),
        (("jacket",), "outerwear", "Field / Utility Jacket", "Cotton Twill", 2, ["spring", "fall"], 42, 68, ["windproof"], ["casual", "layered", "utility"]),
        (("oxford shoe", "dress shoe"), "shoes", "Dress Shoes / Oxfords", "Leather", 4, ["spring", "summer", "fall"], 42, 85, [], ["tailored", "smart", "quiet-luxury"]),
        (("hoodie", "sweatshirt"), "tops", "Hoodie / Sweatshirt", "Cotton Fleece", 1, ["fall", "winter", "spring"], 38, 68, ["insulated"], ["casual", "athleisure", "relaxed"]),
        (("cardigan",), "tops", "Cardigan", "Knit Wool / Cotton", 3, ["fall", "winter", "spring"], 42, 70, ["insulated"], ["layered", "preppy", "cozy"]),
        (("turtleneck",), "tops", "Turtleneck", "Merino Knit", 3, ["fall", "winter"], 25, 60, ["insulated"], ["quiet-luxury", "minimal", "tailored"]),
        (("pullover", "sweater", "knit", "crewneck"), "tops", "Crewneck Sweater", "Knit Cotton", 2, ["fall", "winter", "spring"], 38, 66, ["insulated"], ["cozy", "layered", "casual"]),
        (("polo",), "tops", "Polo", "Pique Cotton", 3, ["spring", "summer", "fall"], 58, 88, ["breathable"], ["preppy", "smart", "classic"]),
        (("blouse",), "tops", "Blouse", "Silk / Viscose", 3, ["spring", "summer", "fall"], 55, 85, ["breathable"], ["elevated", "smart"]),
        (("oxford", "button", "dress shirt"), "tops", "Button-Up Shirt", "Cotton", 3, ["spring", "summer", "fall"], 52, 82, ["breathable"], ["smart", "classic", "tailored"]),
        (("tank", "camisole"), "tops", "Tank / Camisole", "Ribbed Cotton", 1, ["summer", "spring"], 68, 100, ["breathable"], ["summer", "minimal", "layered"]),
        (("tee", "t-shirt", "tshirt", "top", "shirt"), "tops", "T-Shirt", "Cotton", 1, ["spring", "summer", "fall"], 60, 95, ["breathable"], ["casual", "minimal", "everyday"]),
        (("wide",), "bottoms", "Wide-Leg Jeans", "Denim", 2, ["spring", "fall", "winter"], 32, 78, [], ["90s", "relaxed", "denim"]),
        (("jean", "denim"), "bottoms", "Straight Jeans", "Denim", 2, ["spring", "fall", "winter"], 30, 78, [], ["casual", "denim", "90s", "everyday"]),
        (("cargo",), "bottoms", "Cargo Pants", "Cotton Ripstop", 2, ["spring", "fall"], 45, 78, [], ["utility", "gorpcore", "street"]),
        (("chino",), "bottoms", "Chinos", "Cotton Twill", 3, ["spring", "summer", "fall"], 48, 84, [], ["preppy", "smart", "classic"]),
        (("trouser", "slack", "pleated", "pant"), "bottoms", "Tailored Trousers", "Wool / Twill", 4, ["spring", "summer", "fall", "winter"], 40, 82, [], ["tailored", "smart", "minimal"]),
        (("short", "bermuda"), "bottoms", "Shorts", "Cotton / Linen", 1, ["summer", "spring"], 70, 105, ["breathable"], ["casual", "summer"]),
        (("skirt", "midi", "maxi"), "bottoms", "Midi Skirt", "Viscose / Cotton", 3, ["spring", "summer", "fall"], 55, 88, ["breathable"], ["elevated", "chic"]),
        (("jogger", "sweatpant", "legging", "track"), "bottoms", "Joggers / Sweatpants", "Fleece / Tech", 1, ["fall", "winter", "spring"], 35, 72, [], ["athleisure", "comfort", "sporty"]),
        (("jumpsuit", "romper"), "dresses", "Jumpsuit / Romper", "Cotton / Linen", 3, ["spring", "summer", "fall"], 58, 88, ["breathable"], ["elevated", "chic"]),
        (("slip",), "dresses", "Slip Dress", "Silk Blend", 4, ["spring", "summer", "fall"], 58, 90, ["breathable"], ["elevated", "date", "quiet-luxury"]),
        (("dress", "gown"), "dresses", "Midi Dress", "Cotton / Silk Blend", 3, ["spring", "summer", "fall"], 58, 90, ["breathable"], ["elevated", "chic"]),
        (("runner", "running"), "shoes", "Running Sneakers", "Mesh", 1, ["spring", "summer", "fall"], 40, 95, ["breathable"], ["athleisure", "sporty"]),
        (("sneaker", "trainer"), "shoes", "Low-Top Sneakers", "Leather / Mesh", 2, ["spring", "summer", "fall", "winter"], 30, 95, [], ["casual", "minimal", "everyday"]),
        (("chelsea", "boot", "combat"), "shoes", "Chelsea Boots", "Leather", 3, ["fall", "winter", "spring"], 15, 65, ["water-resistant"], ["classic", "utility", "layered"]),
        (("loafer", "oxford shoe", "derby"), "shoes", "Loafers", "Leather", 4, ["spring", "summer", "fall"], 42, 85, [], ["tailored", "smart", "quiet-luxury"]),
        (("heel", "pump"), "shoes", "Heels / Pumps", "Leather", 4, ["spring", "summer", "fall"], 50, 88, [], ["elevated", "date", "formal"]),
        (("flat", "mule"), "shoes", "Flats / Mules", "Leather", 3, ["spring", "summer", "fall"], 52, 88, [], ["minimal", "chic"]),
        (("sandal", "slide", "flip"), "shoes", "Sandals / Slides", "Leather / Rubber", 1, ["summer"], 72, 105, ["breathable"], ["summer", "casual"]),
        (("shoe",), "shoes", "Low-Top Sneakers", "Leather", 2, ["spring", "summer", "fall", "winter"], 30, 95, [], ["casual", "minimal", "everyday"]),
        (("scarf",), "accessories", "Scarf", "Wool / Silk", 3, ["fall", "winter", "spring"], 15, 65, ["insulated"], ["layered", "classic"]),
        (("beanie",), "accessories", "Beanie", "Knit Wool", 1, ["winter", "fall"], 10, 50, ["insulated"], ["casual", "winter"]),
        (("hat", "cap"), "accessories", "Hat / Cap", "Cotton Twill", 1, ["spring", "summer", "fall"], 45, 98, [], ["casual", "sporty"]),
        (("belt",), "accessories", "Belt", "Leather", 3, ["spring", "summer", "fall", "winter"], 10, 100, [], ["classic", "tailored"]),
        (("watch", "ring", "necklace", "jewelry"), "accessories", "Watch / Jewelry", "Metal / Leather", 3, ["spring", "summer", "fall", "winter"], 10, 100, [], ["minimal", "elevated"]),
        (("sunglass",), "accessories", "Sunglasses", "Acetate", 2, ["spring", "summer", "fall"], 40, 105, [], ["summer", "classic"]),
        (("bag", "tote", "crossbody", "backpack"), "accessories", "Tote Bag", "Leather / Canvas", 2, ["spring", "summer", "fall", "winter"], 15, 100, [], ["everyday", "minimal"]),
        # Material-only fallback kept after specific garment/shoe/accessory nouns
        (("leather",), "outerwear", "Leather Jacket", "Leather", 3, ["spring", "fall", "winter"], 40, 66, ["windproof"], ["classic", "street", "elevated"]),
    ]

    matched = None
    for rule in rules:
        if any(kw in text for kw in rule[0]):
            matched = rule
            break

    if matched:
        _, cat, subcat, fabric, formality, seasons, tmin, tmax, wtags, stags = matched
        if "linen" in text:
            fabric = "Linen"
            wtags = list(set(wtags + ["breathable"]))
        elif "wool" in text or "cashmere" in text:
            fabric = "Wool / Cashmere"
            wtags = list(set(wtags + ["insulated"]))
        elif "rain" in text or "gore" in text or "shell" in text:
            wtags = list(set(wtags + ["waterproof", "windproof"]))
        if "oversized" in text or "boxy" in text:
            fit = "Oversized"
        elif "relaxed" in text or "wide" in text:
            fit = "Relaxed"
        elif "slim" in text or "fitted" in text:
            fit = "Slim"
        elif "tailored" in text:
            fit = "Tailored"
        else:
            fit = "Regular"
        name = f"{color_name} {subcat}"
    else:
        cat = "tops"
        subcat = "T-Shirt"
        fabric = "Cotton"
        formality = 2
        seasons = ["spring", "summer", "fall"]
        tmin, tmax = 52, 82
        wtags = ["breathable"]
        stags = ["everyday", "minimal"]
        fit = "Regular"
        name = f"{color_name} {subcat}"

    pattern = "Striped" if len(colors) >= 2 and "stripe" in text else ("Multi-Tone" if len(colors) >= 3 else "Solid")
    for p_kw, p_name in (
        ("stripe", "Striped"),
        ("plaid", "Plaid"),
        ("check", "Checked"),
        ("floral", "Floral"),
        ("polka", "Polka Dot"),
        ("knit", "Textured Knit"),
        ("rib", "Ribbed"),
        ("camo", "Camo"),
        ("colorblock", "Colorblock"),
    ):
        if p_kw in text:
            pattern = p_name
            break

    normalized = _normalize_garment_fields(
        {
            "name": name,
            "category": cat,
            "subcategory": subcat,
            "colors": colors,
            "pattern": pattern,
            "fabric": fabric,
            "fit": fit,
            "formality": formality,
            "seasons": seasons,
            "temp_min_f": tmin,
            "temp_max_f": tmax,
            "weather_tags": wtags,
            "style_tags": stags,
            "notes": "Auto-categorized via Local Color & Smart Scan. Adjust any field manually if needed.",
        },
        fallback_hex=dominant_hex,
    )
    normalized["ai_source"] = "local-smart-scan"
    normalized["ai_confidence"] = 0.75 if matched else 0.58
    return normalized


def _build_garment_scan_prompt(
    has_back: bool = False,
    clean_user_cat: str = "",
    hint: str = "",
    existing_subcategories: Optional[Dict[str, List[str]]] = None,
) -> str:
    """Build a token-compact Gemini Vision prompt for garment analysis."""
    target_cats = (clean_user_cat,) if clean_user_cat else CATEGORIES
    subcats_parts: List[str] = []
    for c in target_cats:
        base = list(DEFAULT_SUBCATEGORIES.get(c, []))
        extra = (existing_subcategories or {}).get(c, []) if isinstance(existing_subcategories, dict) else []
        for item_sc in extra:
            if isinstance(item_sc, str) and item_sc.strip() and item_sc.strip() not in base:
                base.append(item_sc.strip())
        subcats_parts.append(f"{c}:{','.join(base)}")
    subcats_line = "|".join(subcats_parts)
    cat_spec = f'"{clean_user_cat}"' if clean_user_cat else '"tops|bottoms|outerwear|dresses|shoes|accessories"'

    return (
        ("2 photos of SAME item (1=Front,2=Back); inspect both. " if has_back else "Analyze item photo. ")
        + "Reject unclear/non-wearable photos (quality_ok=false). Return ONLY JSON:\n"
        "{"
        '"quality_ok":bool,'
        '"quality_reason":"reason if false else \\"\\"",'
        '"name":"2-6 word title; include brand/model if logo/signature silhouette clear",'
        '"brand":"brand if logo/label/signature model clear else \\"\\"",'
        f'"category":{cat_spec},'
        '"subcategory":"prefer exact Subcategories match else 1-3 word Title-Case",'
        '"colors":["#RRGGBB main","#RRGGBB optional 2nd/3rd"],'
        '"pattern":"Solid|Striped|Plaid|Floral|Textured Knit|Colorblock|Graphic|etc",'
        '"fabric":"e.g. Cotton,Denim,Wool,Linen,Leather,Nylon",'
        '"fit":"Slim|Regular|Relaxed|Oversized|Tailored|Boxy|Straight|Wide; \\"\\" for shoes/accessories",'
        '"formality":1-5 (1=lounge,3=smart-casual,5=formal),'
        '"seasons":["subset:spring,summer,fall,winter"],'
        '"temp_min_f":min F int,'
        '"temp_max_f":max F int,'
        '"weather_tags":["subset:waterproof,water-resistant,windproof,insulated,breathable"],'
        '"style_tags":["3-5 tags e.g. minimal,tailored,casual,90s,utility,preppy"],'
        '"notes":"1 short styling tip",'
        '"clarification_question":"optional short question if uncertain else \\"\\"",'
        '"clarification_field":"category|fabric|fit|pattern|\\"\\"",'
        '"clarification_options":["2-4 options if question else []"]'
        "}\n"
        f"Subcategories:{subcats_line}\n"
        + (f"User category:{clean_user_cat}\n" if clean_user_cat else "")
        + (f"Hint:{hint}\n" if hint else "")
    )


def analyze_garment(
    image_b64: Optional[str],
    mime_type: str = "image/jpeg",
    back_image_b64: Optional[str] = None,
    back_mime_type: str = "image/jpeg",
    user_category: str = "",
    image_stats: Optional[Dict[str, Any]] = None,
    filename: str = "",
    hint: str = "",
    dominant_hex: str = "#3F3F46",
    secondary_hex: str = "",
    extracted_hexes: Optional[List[str]] = None,
    existing_subcategories: Optional[Dict[str, List[str]]] = None,
    gemini_api_key: str = "",
    ai_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, Any]:
    """
    Scan a clothing image (with optional back photo) and return structured wardrobe metadata.
    Rejects unusable/blank/low-res photos so the user can retake or enter metadata manually.
    """
    if isinstance(image_stats, dict):
        w = int(image_stats.get("width") or 0)
        h = int(image_stats.get("height") or 0)
        buckets = int(image_stats.get("uniqueBuckets") or 0)
        bright = float(image_stats.get("meanBrightness") if image_stats.get("meanBrightness") is not None else 128)
        if w > 0 and h > 0 and (w < 120 or h < 120):
            return {
                "quality_ok": False,
                "quality_reason": "Photo resolution is too low (under 120×120). Upload a clearer photo or enter details manually.",
                "ai_source": "quality-check",
            }
        if buckets > 0 and buckets < 2:
            return {
                "quality_ok": False,
                "quality_reason": "Photo looks blank or flat-colored with no visible clothing details. Retake or enter details manually.",
                "ai_source": "quality-check",
            }
        if bright < 16 or bright > 248:
            return {
                "quality_ok": False,
                "quality_reason": "Photo is too dark or overexposed for AI scanning. Retake in even lighting or enter details manually.",
                "ai_source": "quality-check",
            }

    clean_user_cat = user_category.strip().lower() if user_category and user_category.strip().lower() in CATEGORIES else ""
    provider, api_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    ai_warning: Optional[str] = None
    if api_key and image_b64:
        prompt = _build_garment_scan_prompt(
            has_back=bool(back_image_b64),
            clean_user_cat=clean_user_cat,
            hint=hint,
            existing_subcategories=existing_subcategories,
        )
        extra_imgs = [(back_image_b64, back_mime_type or "image/jpeg")] if back_image_b64 else None
        ai_raw, ai_err = _call_ai_with_error(
            provider,
            api_key,
            prompt,
            image_b64=image_b64,
            mime_type=mime_type,
            timeout=22,
            max_output_tokens=450,
            extra_images=extra_imgs,
        )
        if ai_raw:
            if ai_raw.get("quality_ok") is False:
                return {
                    "quality_ok": False,
                    "quality_reason": str(
                        ai_raw.get("quality_reason")
                        or "Photo is not clear enough for AI scan. Please retake or enter details manually."
                    ),
                    "ai_source": provider,
                }
            if clean_user_cat and not ai_raw.get("category"):
                ai_raw["category"] = clean_user_cat
            normalized = _normalize_garment_fields(ai_raw, fallback_hex=dominant_hex)
            if clean_user_cat:
                normalized["category"] = clean_user_cat
            normalized["quality_ok"] = True
            normalized["ai_source"] = provider
            normalized["ai_confidence"] = 0.94
            normalized["clarification_question"] = str(ai_raw.get("clarification_question") or "").strip()
            normalized["clarification_field"] = str(ai_raw.get("clarification_field") or "").strip()
            opts = ai_raw.get("clarification_options")
            normalized["clarification_options"] = [str(o) for o in opts[:4]] if isinstance(opts, list) else []
            return normalized
        if ai_err:
            ai_warning = ai_err

    local_res = _local_smart_scan(
        filename=filename,
        hint=f"{hint} {clean_user_cat}".strip() if clean_user_cat else hint,
        dominant_hex=dominant_hex,
        secondary_hex=secondary_hex,
        extracted_hexes=extracted_hexes,
    )
    if ai_warning:
        local_res["ai_warning"] = ai_warning
    if clean_user_cat:
        if local_res.get("category") != clean_user_cat:
            local_res["category"] = clean_user_cat
            local_res["subcategory"] = DEFAULT_SUBCATEGORIES.get(clean_user_cat, ["Item"])[0]
            local_res["name"] = f"{local_res['primary_color']} {local_res['subcategory']}"
        if clean_user_cat in ("shoes", "accessories"):
            local_res["fit"] = ""
            if local_res.get("fabric") == "Cotton":
                local_res["fabric"] = "Leather"
    else:
        combined_text = f"{filename} {hint}".lower()
        if not any(k in combined_text for k in ("shirt", "tee", "sweater", "hoodie", "jean", "pant", "trouser", "short", "skirt", "coat", "jacket", "blazer", "dress", "shoe", "sneaker", "boot", "loafer", "bag", "hat", "scarf")):
            local_res["clarification_question"] = "Which category fits this piece best?"
            local_res["clarification_field"] = "category"
            local_res["clarification_options"] = ["tops", "bottoms", "outerwear", "dresses", "shoes", "accessories"]
    local_res["quality_ok"] = True
    return local_res


def _infer_occasion_target(occasion: str) -> Tuple[float, str, List[str]]:
    """Infer target formality (1-5), label, and bonus tags from free-text occasion."""
    low = (occasion or "").lower().strip()
    if not low:
        return (2.3, "Everyday Versatile", ["casual", "everyday", "minimal"])

    mapping = [
        (("wedding", "gala", "cocktail", "black tie", "formal", "ceremony"), 4.6, "Formal / Special Event", ["formal", "elevated", "tailored"]),
        (("interview", "presentation", "client", "boardroom", "conference", "work", "office", "business"), 3.6, "Work / Smart Tailored", ["tailored", "smart", "classic", "minimal"]),
        (("date", "dinner", "gallery", "museum", "theater", "bar", "night out", "anniversary"), 3.2, "Date / Evening Out", ["elevated", "chic", "date", "tailored"]),
        (("brunch", "coffee", "lunch", "shopping", "casual", "hangout", "weekend", "walk"), 2.0, "Casual Daytime", ["casual", "everyday", "90s", "relaxed"]),
        (("gym", "workout", "run", "hike", "errand", "flight", "travel", "airport"), 1.3, "Active / Travel Comfort", ["athleisure", "sporty", "comfort", "utility", "travel"]),
        (("rain", "commute", "outdoor", "festival", "concert"), 2.1, "Outdoor / All-Weather", ["utility", "layered", "street"]),
    ]
    for keywords, target_form, label, tags in mapping:
        if any(k in low for k in keywords):
            return (target_form, label, tags)
    return (2.5, occasion.title(), ["elevated", "casual"])


def _score_weather_fit(
    items: List[Dict[str, Any]], temp_f: int, condition: str
) -> Tuple[float, List[str]]:
    """Score how well an outfit handles temperature and weather conditions (0-24)."""
    score = 16.0
    tips: List[str] = []
    cond = (condition or "mild").lower()

    has_outer = any(i["category"] == "outerwear" for i in items)
    all_weather_tags = {tag for i in items for tag in i.get("weather_tags", [])}
    all_text = " ".join(
        f"{i.get('name','')} {i.get('subcategory','')} {i.get('fabric','')}".lower()
        for i in items
    )

    # Temperature range compatibility per piece
    in_range_count = 0
    for it in items:
        tmin = int(it.get("temp_min_f", 45))
        tmax = int(it.get("temp_max_f", 82))
        if tmin - 5 <= temp_f <= tmax + 5:
            in_range_count += 1
        elif temp_f < tmin - 12 or temp_f > tmax + 12:
            score -= 3.5
    if items:
        score += (in_range_count / len(items)) * 4.0

    # Cold / layering logic
    if temp_f <= 58:
        if has_outer:
            score += 3.5
            tips.append(f"Thermal Layering: Outerwear included for {temp_f}°F temperatures.")
        else:
            score -= 5.0
    elif temp_f >= 78:
        if has_outer:
            score -= 5.5
        if "breathable" in all_weather_tags or any(f in all_text for f in ("linen", "cotton", "short")):
            score += 3.0
            tips.append(f"Warm-Weather Breathability: Lightweight fabrics keep {temp_f}°F comfortable.")

    # Condition-specific rules
    if cond in ("rainy", "snowy"):
        if "waterproof" in all_weather_tags or "water-resistant" in all_weather_tags:
            score += 3.5
            tips.append(f"Weather Protection: Water-resistant piece selected for {cond} conditions.")
        elif has_outer:
            score += 1.0
        else:
            score -= 4.0
        if "sandal" in all_text or "suede" in all_text:
            score -= 5.0
    elif cond == "windy":
        if "windproof" in all_weather_tags or has_outer:
            score += 2.5
            tips.append("Wind-Ready Layer: Outer layer blocks wind chill.")
    elif cond in ("hot", "humid"):
        if "wool" in all_text or "fleece" in all_text:
            score -= 6.0
        elif "breathable" in all_weather_tags:
            score += 2.5

    return (round(max(0.0, min(24.0, score)), 1), tips)


def _score_occasion_fit(
    items: List[Dict[str, Any]], occasion: str
) -> Tuple[float, List[str]]:
    """Score formality match and cross-piece formality cohesion (0-20)."""
    target_form, occ_label, occ_tags = _infer_occasion_target(occasion)
    formalities = [int(i.get("formality", 2)) for i in items]
    avg_form = sum(formalities) / len(formalities)
    form_diff = abs(avg_form - target_form)
    score = max(4.0, 15.0 - form_diff * 4.0)

    # Penalize jarring formality gap (e.g. level 1 gym piece + level 5 formal piece)
    spread = max(formalities) - min(formalities)
    if spread >= 3:
        score -= 3.5
    elif spread <= 1:
        score += 2.5

    # Tag alignment bonus
    item_tags = {
        t.lower()
        for i in items
        for t in (i.get("style_tags") or [])
    }
    overlap = len(item_tags.intersection(occ_tags))
    score += min(3.0, overlap * 1.2)

    tips = [f"Occasion Fit ({occ_label}): Piece formalities align at {avg_form:.1f}/5."]
    return (round(max(0.0, min(20.0, score)), 1), tips)


def _score_proportion_texture(items: List[Dict[str, Any]]) -> Tuple[float, List[str]]:
    """Score silhouette balance and fabric texture contrast (0-10)."""
    score = 6.0
    tips: List[str] = []
    by_cat = {i["category"]: i for i in items}
    top = by_cat.get("tops")
    bottom = by_cat.get("bottoms")
    outer = by_cat.get("outerwear")

    if top and bottom:
        tf = str(top.get("fit", "Regular")).lower()
        bf = str(bottom.get("fit", "Regular")).lower()
        if (tf in ("relaxed", "oversized", "boxy") and bf in ("slim", "tailored", "regular", "straight")) or (
            bf in ("relaxed", "wide", "straight") and tf in ("slim", "tailored", "regular")
        ):
            score += 2.0
            tips.append("Proportion Balance: Contrasting volumes between top and bottom create an intentional silhouette.")
        elif outer and str(outer.get("fit", "")).lower() in ("tailored", "relaxed"):
            score += 1.5

    fabrics = {str(i.get("fabric", "")).lower() for i in items if i.get("fabric")}
    if len(fabrics) >= 2:
        score += 2.0
        tips.append("Texture Contrast: Mixing materials (e.g., denim, knit, leather, cotton) adds visual richness.")

    return (round(min(10.0, score), 1), tips)


def _score_trend_fit(items: List[Dict[str, Any]], trend_key: str) -> Tuple[float, List[str]]:
    """Score alignment with selected 2026 fashion trend (0-10)."""
    profile = TREND_PROFILES.get(trend_key, TREND_PROFILES["balanced"])
    score = 4.5
    for it in items:
        c_list = extract_item_colors(it)
        cnames = " ".join(c["name"].lower() for c in c_list)
        fit = str(it.get("fit", "")).lower()
        tags = [str(t).lower() for t in (it.get("style_tags") or [])]
        if any(pc in cnames for pc in profile["preferred_colors"]):
            score += 1.0
        if fit in profile["preferred_fits"]:
            score += 0.6
        if any(pt in tags for pt in profile["preferred_tags"]):
            score += 0.8
    return (round(min(10.0, score), 1), [profile["tip"]])


def _build_swap_options(
    combo: List[Dict[str, Any]],
    by_cat: Dict[str, List[Dict[str, Any]]],
) -> Dict[str, List[Dict[str, Any]]]:
    """Return alternative wardrobe items per category so user can swap pieces."""
    selected_ids = {i["id"] for i in combo}
    swaps: Dict[str, List[Dict[str, Any]]] = {}
    for it in combo:
        cat = it["category"]
        alts = [cand for cand in by_cat.get(cat, []) if cand["id"] not in selected_ids]
        swaps[cat] = [
            {
                "id": a["id"],
                "name": a["name"],
                "colors": extract_item_colors(a),
                "primary_color": a.get("primary_color", ""),
                "primary_hex": a.get("primary_hex", "#3F3F46"),
                "image_data": a.get("image_data") or a.get("image_path") or "",
            }
            for a in alts[:8]
        ]
    return swaps


def _build_scored_outfit_candidates(
    wardrobe: List[Dict[str, Any]],
    occasion: str = "",
    temp_f: int = 68,
    condition: str = "mild",
    trend: str = "balanced",
    anchor_item_id: Optional[str] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, List[Dict[str, Any]]]]:
    by_cat: Dict[str, List[Dict[str, Any]]] = {c: [] for c in CATEGORIES}
    for item in wardrobe:
        cat = item.get("category", "tops")
        if cat in by_cat:
            by_cat[cat].append(item)

    anchor_item = next((i for i in wardrobe if i["id"] == anchor_item_id), None)

    need_outer = temp_f <= 62 or condition.lower() in ("rainy", "snowy", "windy")
    outer_choices: List[Optional[Dict[str, Any]]] = (
        by_cat["outerwear"] if (need_outer and by_cat["outerwear"]) else [None] + by_cat["outerwear"][:4]
    )
    if temp_f >= 78 and condition.lower() not in ("rainy", "windy"):
        outer_choices = [None]

    shoe_choices: List[Optional[Dict[str, Any]]] = by_cat["shoes"] if by_cat["shoes"] else [None]
    acc_choices: List[Optional[Dict[str, Any]]] = [None] + by_cat["accessories"][:3]

    candidates: List[List[Dict[str, Any]]] = []

    if by_cat["tops"] and by_cat["bottoms"]:
        tops = by_cat["tops"][:10]
        bottoms = by_cat["bottoms"][:10]
        for top, bottom, outer, shoe, acc in itertools.product(
            tops, bottoms, outer_choices[:5], shoe_choices[:5], acc_choices[:3]
        ):
            combo = [top, bottom]
            if outer:
                combo.append(outer)
            if shoe:
                combo.append(shoe)
            if acc:
                combo.append(acc)
            candidates.append(combo)

    if by_cat["dresses"]:
        for dress, outer, shoe, acc in itertools.product(
            by_cat["dresses"][:8], outer_choices[:5], shoe_choices[:5], acc_choices[:3]
        ):
            combo = [dress]
            if outer:
                combo.append(outer)
            if shoe:
                combo.append(shoe)
            if acc:
                combo.append(acc)
            candidates.append(combo)

    if not candidates:
        available_cats = [c for c in ("tops", "bottoms", "outerwear", "dresses", "shoes", "accessories") if by_cat[c]]
        if available_cats:
            pools = [by_cat[c][:4] for c in available_cats]
            for tup in itertools.product(*pools):
                candidates.append(list(tup))

    if anchor_item:
        anchored = [c for c in candidates if any(it["id"] == anchor_item["id"] for it in c)]
        if anchored:
            candidates = anchored

    scored: List[Dict[str, Any]] = []
    for combo in candidates[:1200]:
        color_res = evaluate_palette_harmony(combo)
        wx_score, wx_tips = _score_weather_fit(combo, temp_f, condition)
        occ_score, occ_tips = _score_occasion_fit(combo, occasion)
        prop_score, prop_tips = _score_proportion_texture(combo)
        trend_score, trend_tips = _score_trend_fit(combo, trend)

        total = round(color_res["score"] + wx_score + occ_score + prop_score + trend_score, 1)
        all_tips = list(dict.fromkeys(color_res["tips"] + wx_tips + prop_tips + occ_tips + trend_tips))

        scored.append(
            {
                "items": combo,
                "score": min(100.0, total),
                "breakdown": {
                    "color": color_res["score"],
                    "weather": wx_score,
                    "occasion": occ_score,
                    "proportion": prop_score,
                    "trend": trend_score,
                },
                "harmony_type": color_res["harmony_type"],
                "color_palette": color_res["colors"],
                "tips_applied": all_tips[:6],
                "item_ids": [i["id"] for i in combo],
            }
        )

    scored.sort(key=lambda x: x["score"], reverse=True)
    return scored, by_cat


def recommend_outfits(
    wardrobe: List[Dict[str, Any]],
    occasion: str = "",
    temp_f: int = 68,
    condition: str = "mild",
    trend: str = "balanced",
    anchor_item_id: Optional[str] = None,
    limit: int = 3,
    gemini_api_key: str = "",
    time_of_day: str = "all_day",
    ai_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, Any]:
    """
    Generate ranked outfit recommendations from the user's wardrobe.

    Evaluates color harmony, weather/temperature suitability, occasion formality,
    silhouette proportion, and current fashion trends.
    """
    if not wardrobe:
        return {"outfits": [], "missing_categories": list(CATEGORIES), "trend_info": TREND_PROFILES.get(trend, TREND_PROFILES["balanced"])}

    tod_labels = {
        "all_day": "All Day",
        "day": "Daytime",
        "night": "Nighttime",
        "morning": "Morning",
        "afternoon": "Afternoon",
        "evening": "Evening",
    }
    tod_key = (time_of_day or "all_day").strip().lower()
    tod_label = tod_labels.get(tod_key, "All Day")
    effective_occasion = occasion
    if not effective_occasion and tod_key in ("night", "evening"):
        effective_occasion = "Evening / Night Out"

    scored, by_cat = _build_scored_outfit_candidates(
        wardrobe,
        occasion=effective_occasion,
        temp_f=temp_f,
        condition=condition,
        trend=trend,
        anchor_item_id=anchor_item_id,
    )

    # Pick diverse top outfits (ensure core garments vary when possible)
    picked: List[Dict[str, Any]] = []
    seen_cores = set()
    for entry in scored:
        core_ids = tuple(
            sorted(
                i["id"]
                for i in entry["items"]
                if i["category"] in ("tops", "bottoms", "dresses")
            )
        )
        if core_ids in seen_cores and len(scored) > limit * 2:
            continue
        seen_cores.add(core_ids)
        entry["swap_options"] = _build_swap_options(entry["items"], by_cat)
        picked.append(entry)
        if len(picked) >= limit:
            break

    # Fill up to limit if wardrobe is small
    if len(picked) < limit:
        picked_sigs = {tuple(p["item_ids"]) for p in picked}
        for entry in scored:
            sig = tuple(entry["item_ids"])
            if sig not in picked_sigs:
                entry["swap_options"] = _build_swap_options(entry["items"], by_cat)
                picked.append(entry)
                picked_sigs.add(sig)
            if len(picked) >= limit:
                break

    # Optional AI editorial polish on top outfits
    provider, api_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    ai_warning: Optional[str] = None
    ai_source_used: Optional[str] = None
    if api_key and picked:
        summary_payload = [
            {
                "index": idx,
                "pieces": [
                    f"{i['name']} ({', '.join(p for p in (i.get('primary_color'), i.get('fabric'), i.get('fit')) if p)})"
                    for i in o["items"]
                ],
                "harmony": o["harmony_type"],
            }
            for idx, o in enumerate(picked)
        ]
        prompt = (
            "You are a modern personal fashion stylist. Write one crisp, practical 2-sentence styling insight "
            f"for each outfit below tailored to: Occasion='{effective_occasion or 'Everyday'}', TimeOfDay='{tod_label}', Temp={temp_f}F, "
            f"Weather={condition}, Trend='{TREND_PROFILES.get(trend, TREND_PROFILES['balanced'])['label']}'.\n"
            f"Outfits: {json.dumps(summary_payload)}\n"
            'Return ONLY JSON: {"notes": ["note 0", "note 1", "note 2"]}'
        )
        ai_notes, ai_err = _call_ai_with_error(provider, api_key, prompt, timeout=14)
        if ai_notes and isinstance(ai_notes.get("notes"), list):
            ai_source_used = provider
            for idx, note in enumerate(ai_notes["notes"][: len(picked)]):
                if isinstance(note, str) and note.strip():
                    picked[idx]["stylist_note"] = note.strip()
        elif ai_err:
            ai_warning = ai_err

    for idx, o in enumerate(picked):
        if not o.get("stylist_note"):
            pieces_str = " + ".join(i["name"] for i in o["items"][:3])
            o["stylist_note"] = (
                f"{o['harmony_type']}: {pieces_str} balances color, {tod_label.lower()} {temp_f}°F comfort, "
                f"and {TREND_PROFILES.get(trend, TREND_PROFILES['balanced'])['label']} proportions."
            )
        o["rank"] = idx + 1

    missing = [c for c in ("tops", "bottoms", "shoes") if not by_cat[c] and not by_cat["dresses"]]
    out_res: Dict[str, Any] = {
        "outfits": picked,
        "missing_categories": missing,
        "trend_info": TREND_PROFILES.get(trend, TREND_PROFILES["balanced"]),
    }
    if ai_source_used:
        out_res["ai_source"] = ai_source_used
    if ai_warning:
        out_res["ai_warning"] = ai_warning
    return out_res


def _call_gemini_image_detailed(
    api_key: str,
    prompt: str,
    ref_image_data_url: str = "",
    timeout: int = 30,
) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """Call Gemini image models with discovery fallback; return (data_url, model_used, error)."""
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
        discovered = _discover_gemini_image_model(key)
        if discovered and discovered not in models:
            img_url, err, _retry, _unavail = _try_image_model(discovered)
            if img_url:
                return img_url, discovered, None
            if err:
                last_error = err
                if _is_paid_tier_message(err):
                    paid_tier_error = err

    return None, None, paid_tier_error or last_error or "Could not generate image with your Gemini API key."


def _call_gemini_image_with_error(api_key: str, prompt: str, ref_image_data_url: str = "") -> Tuple[Optional[str], Optional[str]]:
    img, _model, err = _call_gemini_image_detailed(api_key, prompt, ref_image_data_url)
    return img, err


def _call_gemini_image(api_key: str, prompt: str, ref_image_data_url: str = "") -> Optional[str]:
    img, _ = _call_gemini_image_with_error(api_key, prompt, ref_image_data_url)
    return img


def _build_studio_garment_prompt(
    side: str = "front",
    item_name: str = "",
    category: str = "",
    subcategory: str = "",
    primary_color: str = "",
    extra_context: str = "",
) -> str:
    clean_side = "back view" if str(side or "").strip().lower() == "back" else "front view"
    details = ", ".join(
        part for part in (primary_color.strip(), subcategory.strip() or category.strip(), item_name.strip()) if part
    )
    prompt = (
        f"Create a clean e-commerce studio product photograph showing ONLY the exact clothing/footwear/accessory item "
        f"from the reference photo ({clean_side}"
        + (f"; item: {details}" if details else "")
        + "). "
        "Preserve its exact color, fabric texture, stitching, logos, graphics, buttons, zippers, shape, and proportions faithfully. "
        "Completely remove any person, skin, hands, hanger, mannequin, bed, floor, shadows from clutter, and original background. "
        "Present the item neatly centered as a flat-lay or invisible ghost-mannequin product shot on a completely plain seamless solid off-white studio background (#F7F7F5) with soft, even studio lighting. "
        "No props, no text, no watermarks."
    )
    ctx = (extra_context or "").strip()
    if ctx:
        prompt += f" User correction / extra context (follow closely): {ctx}."
    return prompt


def generate_studio_garment_photo(
    image_data: str = "",
    side: str = "front",
    item_name: str = "",
    category: str = "",
    subcategory: str = "",
    primary_color: str = "",
    extra_context: str = "",
    ai_provider: str = "",
    image_provider: str = "",
    gemini_api_key: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, Any]:
    """Regenerate a garment photo on a clean seamless blank studio background using Paid Gemini or OpenAI."""
    if not (image_data or "").strip():
        return {
            "imageUrl": None,
            "provider": None,
            "model": None,
            "paid_tier_required": False,
            "unsupported_by_provider": False,
            "warning": "No reference photo was provided to rebuild.",
        }

    img_provider, img_key = _resolve_image_provider(
        image_provider=image_provider,
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
    )
    if not img_key:
        has_claude = bool((claude_api_key or "").strip())
        return {
            "imageUrl": None,
            "provider": None,
            "model": None,
            "paid_tier_required": False,
            "unsupported_by_provider": has_claude,
            "warning": (
                CLAUDE_NO_IMAGE_ERROR
                if has_claude
                else "Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate clean blank-background studio photos."
            ),
        }

    prompt = _build_studio_garment_prompt(
        side=side,
        item_name=item_name,
        category=category,
        subcategory=subcategory,
        primary_color=primary_color,
        extra_context=extra_context,
    )
    img_url, model, err = _call_ai_image_detailed(
        img_provider,
        img_key,
        prompt,
        ref_image_data_url=image_data,
        timeout=45,
    )
    paid_req = bool(not img_url and img_provider == "gemini" and err and _is_paid_tier_message(err))
    return {
        "imageUrl": img_url,
        "provider": img_provider,
        "model": model if img_url else None,
        "paid_tier_required": paid_req,
        "unsupported_by_provider": False,
        "warning": None if img_url else (err or "Could not generate studio photo."),
    }


def generate_explore_look(
    gender: str = "female",
    category: str = "all",
    style_prompt: str = "",
    model_photo_data: str = "",
    gemini_api_key: str = "",
    ai_provider: str = "",
    image_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
    gemini_image_api_key: Optional[str] = None,
) -> Dict[str, Any]:
    """Generate a new Explore lookbook card using the user's configured AI key(s)."""
    txt_provider, txt_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    if not txt_key:
        raise ValueError("Add a Gemini, ChatGPT (OpenAI), or Claude API key in Settings to generate new AI Explore looks.")

    clean_gender = "male" if gender == "male" else "female"
    trend_keys = list(TREND_PROFILES.keys())
    prompt = (
        f"You are an editorial fashion director. Invent ONE fresh, cohesive outfit lookbook concept for a {clean_gender} model"
        + (f' inspired by "{style_prompt}"' if style_prompt else "")
        + (f' in the "{category}" aesthetic' if category and category != "all" else "")
        + f".\nUse one of these trendKey values: {', '.join(trend_keys)}.\n"
        "Return ONLY valid JSON with keys: title, category (minimal|casual|editorial|utility), trendKey, occasion, "
        "weatherLabel, pieces (list of 4 objects with slot, type, name, colorName, hex), "
        "palette (list of 3 objects with name, hex, pct summing to 100), "
        "explanation (object with aesthetic, proportion, colorTheory)."
    )
    concept, concept_err = _call_ai_with_error(txt_provider, txt_key, prompt, timeout=18)
    if not concept or not concept.get("title"):
        raise ValueError(concept_err or "Could not generate lookbook concept. Please check your AI API key in Settings.")

    trend_key = concept.get("trendKey") if concept.get("trendKey") in TREND_PROFILES else "balanced"
    pieces = concept.get("pieces") if isinstance(concept.get("pieces"), list) else []
    pieces_desc = ", ".join(f"{p.get('colorName', '')} {p.get('name', '')}".strip() for p in pieces if isinstance(p, dict))
    has_ref = bool((model_photo_data or "").strip())
    img_prompt = (
        f"Using the person in the provided reference photo as the model (preserving their face, likeness, hair, and build), "
        f"generate a full-body editorial fashion lookbook photograph of this exact person wearing: {pieces_desc}. "
        "Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks."
        if has_ref
        else (
            f"Full-body editorial fashion lookbook photograph of a stylish {clean_gender} model wearing: {pieces_desc}. "
            "Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks."
        )
    )
    eff_img_gemini_key = gemini_api_key if gemini_image_api_key is None else gemini_image_api_key
    img_provider, img_key = _resolve_image_provider(
        image_provider=image_provider,
        ai_provider=ai_provider,
        gemini_api_key=eff_img_gemini_key,
        openai_api_key=openai_api_key,
    )
    if img_key:
        generated_image, _img_model, img_err = _call_ai_image_detailed(
            img_provider, img_key, img_prompt, model_photo_data, timeout=45
        )
    else:
        generated_image = None
        img_err = (
            CLAUDE_NO_IMAGE_ERROR
            if txt_provider == "claude"
            else "Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate custom lookbook photos."
        )
    fallback_slug = (
        "editorial-balanced"
        if trend_key == "balanced"
        else ("90s-heritage" if trend_key == "90s-relaxed" else trend_key)
    )

    import time

    res: Dict[str, Any] = {
        "id": f"exp-ai-{int(time.time() * 1000)}",
        "title": str(concept.get("title")),
        "category": concept.get("category") if concept.get("category") in ("minimal", "casual", "editorial", "utility") else "editorial",
        "trendKey": trend_key,
        "trendLabel": TREND_PROFILES[trend_key]["label"],
        "occasion": str(concept.get("occasion") or "Everyday Editorial"),
        "weatherLabel": str(concept.get("weatherLabel") or "Mild (64°F)"),
        "pieces": pieces[:4],
        "palette": (concept.get("palette") or [])[:3],
        "explanation": concept.get("explanation") or {
            "aesthetic": TREND_PROFILES[trend_key]["description"],
            "proportion": TREND_PROFILES[trend_key]["tip"],
            "colorTheory": "Balanced 60-30-10 neutral and accent harmony.",
        },
        "imageUrl": generated_image or f"/explore/{clean_gender}/{fallback_slug}.jpg",
        "imageGeneratedByUserKey": bool(generated_image),
        "conceptProvider": txt_provider,
        "imageProvider": img_provider if generated_image else None,
    }
    if not generated_image and img_err:
        res["image_warning"] = img_err
    return res


def generate_weekly_explore_looks(
    gender: str = "female",
    model_photo_data: str = "",
    gemini_api_key: str = "",
) -> List[Dict[str, Any]]:
    """Generate 10 weekly fashion trend looks.

    Without a user photo, uses the website owner's GEMINI_API_KEY so visitors' quota is not used.
    When a user provides their own photo, strictly requires the user's own Gemini API key.
    """
    has_user_photo = bool((model_photo_data or "").strip())
    api_key = (
        (gemini_api_key or "").strip()
        if has_user_photo
        else (os.environ.get("GEMINI_API_KEY", "") or gemini_api_key or "").strip()
    )
    if not api_key:
        raise ValueError(
            "Add your own free Gemini API key in Settings to generate AI lookbook images with your own photo."
            if has_user_photo
            else "Website owner GEMINI_API_KEY is not configured yet for live weekly AI generation."
        )

    clean_gender = "male" if gender == "male" else "female"
    trend_keys = list(TREND_PROFILES.keys())
    prompt = (
        f"You are an editorial fashion director curating 10 fresh, distinct weekly fashion trend looks for a {clean_gender} model.\n"
        f"Distribute across categories (minimal, casual, editorial, utility) and use trendKey values from: {', '.join(trend_keys)}.\n"
        'Return ONLY valid JSON: {"looks": [ ...10 objects, each with title, category, trendKey, occasion, weatherLabel, '
        "pieces (4 items with slot, type, name, colorName, hex), palette (3 items with name, hex, pct summing to 100), "
        "explanation (object with aesthetic, proportion, colorTheory) ]}"
    )
    res = _call_gemini(api_key, prompt, timeout=25)
    raw_looks = res.get("looks")[:10] if res and isinstance(res.get("looks"), list) else []
    if not raw_looks:
        raise ValueError("Could not generate weekly trends. Please verify your Gemini API key in Settings.")

    import time

    looks: List[Dict[str, Any]] = []
    for i, c in enumerate(raw_looks):
        if not isinstance(c, dict):
            continue
        trend_key = c.get("trendKey") if c.get("trendKey") in TREND_PROFILES else "balanced"
        fallback_slug = (
            "editorial-balanced"
            if trend_key == "balanced"
            else ("90s-heritage" if trend_key == "90s-relaxed" else trend_key)
        )
        pieces = c.get("pieces")[:4] if isinstance(c.get("pieces"), list) else []
        pieces_desc = ", ".join(f"{p.get('colorName', '')} {p.get('name', '')}".strip() for p in pieces if isinstance(p, dict))
        generated_image = None
        if i < 4:
            has_ref = bool((model_photo_data or "").strip())
            img_prompt = (
                f"Using the person in the provided reference photo as the model (preserving their face, likeness, hair, and build), "
                f"generate a full-body editorial fashion lookbook photograph of this exact person wearing: {pieces_desc}. "
                "Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks."
                if has_ref
                else (
                    f"Full-body editorial fashion lookbook photograph of a stylish {clean_gender} model wearing: {pieces_desc}. "
                    "Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks."
                )
            )
            generated_image = _call_gemini_image(api_key, img_prompt, model_photo_data)

        looks.append(
            {
                "id": f"exp-wk-{int(time.time() * 1000)}-{i}",
                "title": str(c.get("title") or f"Weekly Trend #{i + 1}"),
                "category": c.get("category") if c.get("category") in ("minimal", "casual", "editorial", "utility") else "editorial",
                "trendKey": trend_key,
                "trendLabel": TREND_PROFILES[trend_key]["label"],
                "occasion": str(c.get("occasion") or "Everyday Editorial"),
                "weatherLabel": str(c.get("weatherLabel") or "Mild (64°F)"),
                "pieces": pieces,
                "palette": (c.get("palette") or [])[:3],
                "explanation": c.get("explanation") or {
                    "aesthetic": TREND_PROFILES[trend_key]["description"],
                    "proportion": TREND_PROFILES[trend_key]["tip"],
                    "colorTheory": "Balanced 60-30-10 neutral and accent harmony.",
                },
                "imageUrl": generated_image or f"/explore/{clean_gender}/{fallback_slug}.jpg",
                "imageGeneratedByUserKey": bool(generated_image),
            }
        )
    return looks


def validate_person_photo(
    image_data: str = "",
    gemini_api_key: str = "",
    stats: Optional[Dict[str, Any]] = None,
    ai_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, Any]:
    """Verify that an uploaded reference photo contains a usable person."""
    raw = (image_data or "").strip()
    if not raw:
        return {"valid": False, "reason": "Invalid or empty image file."}
    mime = "image/jpeg"
    b64 = raw
    if raw.startswith("data:") and "," in raw:
        header, b64 = raw.split(",", 1)
        m = re.search(r"data:([^;]+)", header)
        if m:
            mime = m.group(1)
    if not b64:
        return {"valid": False, "reason": "Invalid or empty image file."}

    provider, api_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    if api_key:
        prompt = (
            "Inspect this image. Determine if it clearly shows a real or illustrated PERSON (human) "
            "whose face/body can be used as a fashion model reference to generate an outfit lookbook photo.\n"
            'Return ONLY JSON: {"is_person": true/false, "usable": true/false, "reason": "short 1-sentence explanation"}'
        )
        res, _err = _call_ai_with_error(provider, api_key, prompt, image_b64=b64, mime_type=mime, timeout=15)
        if res is not None:
            ok = bool(res.get("is_person") and res.get("usable"))
            return {
                "valid": ok,
                "source": provider,
                "reason": "Person verified for trend try-on."
                if ok
                else str(res.get("reason") or "No clear person detected in this photo. Please upload a photo of a person."),
            }

    if isinstance(stats, dict):
        w = int(stats.get("width") or 0)
        h = int(stats.get("height") or 0)
        unique_buckets = int(stats.get("uniqueBuckets") or 0)
        skin_ratio = float(stats.get("skinRatio") or 0)
        if w < 150 or h < 150:
            return {"valid": False, "source": "local", "reason": "Photo is too small. Please upload a clearer photo of a person (at least 150×150)."}
        if unique_buckets < 12:
            return {"valid": False, "source": "local", "reason": "This looks like a flat or blank graphic rather than a photo of a person."}
        if skin_ratio < 0.015:
            return {"valid": False, "source": "local", "reason": "Could not detect a person in this photo. Please upload a clear photo of a person."}

    return {"valid": True, "source": "local", "reason": "Photo looks valid for trend try-on."}


def generate_trend_tryon(
    title: str = "",
    pieces: Optional[List[Dict[str, Any]]] = None,
    model_photo_data: str = "",
    gemini_api_key: str = "",
    ai_provider: str = "",
    image_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, str]:
    """Generate a single weekly trend lookbook image wearing the trend on the user's photo."""
    img_provider, img_key = _resolve_image_provider(
        image_provider=image_provider,
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
    )
    if not img_key:
        if (claude_api_key or "").strip():
            raise ValueError(CLAUDE_NO_IMAGE_ERROR)
        raise ValueError("Add a Paid Gemini or ChatGPT (OpenAI) API key in Settings to generate a try-on image with your photo.")
    if not (model_photo_data or "").strip():
        raise ValueError("Upload a photo of a person first using '+ My Model Photo'.")
    pieces_desc = ", ".join(
        f"{p.get('colorName', '')} {p.get('name', '')}".strip()
        for p in (pieces or [])
        if isinstance(p, dict)
    )
    prompt = (
        f"Using the person in the provided reference photo as the model (preserving their face, likeness, hair, and build), "
        f'generate a full-body editorial fashion lookbook photograph of this exact person wearing the "{title}" outfit: {pieces_desc}. '
        "Minimalist architectural background, natural editorial lighting, sharp focus, no text or watermarks."
    )
    img, _model, img_err = _call_ai_image_detailed(img_provider, img_key, prompt, model_photo_data, timeout=45)
    if not img:
        raise ValueError(img_err or "Could not generate try-on image with your API key. Make sure your key has image generation enabled.")
    return {"imageUrl": img, "provider": img_provider}


def _list_gemini_models(api_key: str, timeout: int = 8) -> List[Dict[str, Any]]:
    """Query Google's v1beta/models endpoint and return model descriptor dicts."""
    url = "https://generativelanguage.googleapis.com/v1beta/models"
    req = urllib.request.Request(url, headers={"x-goog-api-key": api_key.strip()}, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    models = data.get("models")
    return models if isinstance(models, list) else []


def _discover_gemini_flash_model(api_key: str) -> Optional[str]:
    """Query Google's ListModels endpoint to find an available generateContent text/vision model."""
    try:
        usable: List[str] = []
        for m in _list_gemini_models(api_key):
            methods = m.get("supportedGenerationMethods") or []
            if "generateContent" not in methods:
                continue
            name = str(m.get("name") or "").replace("models/", "")
            if name and not re.search(
                r"embedding|imagen|veo|tts|audio|robotics|nano-banana|image", name, re.I
            ):
                usable.append(name)
        pool = [n for n in usable if n not in GEMINI_TEXT_VISION_MODELS] or usable
        for pred in (
            lambda n: "flash" in n.lower() and not any(x in n.lower() for x in ("image", "lite", "8b")),
            lambda n: "flash" in n.lower(),
            lambda _n: True,
        ):
            for n in pool:
                if pred(n):
                    return n
        return None
    except Exception:
        return None


def _discover_gemini_image_model(api_key: str) -> Optional[str]:
    """Query Google's ListModels endpoint for any generateContent image / nano-banana model."""
    try:
        usable: List[str] = []
        for m in _list_gemini_models(api_key):
            methods = m.get("supportedGenerationMethods") or []
            if "generateContent" not in methods:
                continue
            name = str(m.get("name") or "").replace("models/", "")
            low = name.lower()
            if name and ("image" in low or "nano-banana" in low) and "imagen" not in low:
                usable.append(name)
        pool = [n for n in usable if n not in GEMINI_IMAGE_MODELS] or usable
        for pred in (
            lambda n: "nano-banana" in n.lower(),
            lambda n: "flash-lite-image" in n.lower() or "flash-image" in n.lower(),
            lambda _n: True,
        ):
            for n in pool:
                if pred(n):
                    return n
        return None
    except Exception:
        return None


def verify_gemini_api_key(gemini_api_key: str = "") -> Dict[str, Any]:
    """Verify that a user-supplied Gemini API key works with Gemini before saving it."""
    api_key = (gemini_api_key or "").strip()
    if not api_key:
        return {"valid": False, "error": "Please enter a Gemini API key."}
    models = list(GEMINI_TEXT_VISION_MODELS)
    last_err = None
    saw_unavailable = False

    def _try_model(model: str) -> Tuple[bool, int, Optional[str]]:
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
            discovered = _discover_gemini_flash_model(api_key)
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
    """Probe both text/vision and image-generation capabilities for a Gemini API key."""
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
        img_url, img_model, img_err = _call_gemini_image_detailed(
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


PACKING_STRATEGIES: Dict[str, Dict[str, str]] = {
    "minimalist": {
        "label": "Minimalist Capsule (Max Reuse)",
        "description": "Packs as light as possible by reusing bottoms, outerwear, and shoes across multiple days.",
    },
    "balanced": {
        "label": "Balanced Mix",
        "description": "Reuses shoes and outerwear with 1-2 versatile bottoms and fresh tops each day.",
    },
    "variety": {
        "label": "Fresh Variety (Minimal Repeat)",
        "description": "Prioritizes distinct outfits each day with minimal piece repetition.",
    },
}


def _score_packing_candidate(
    entry: Dict[str, Any],
    packed_counts: Dict[str, int],
    packed_cats: set[str],
    strategy: str,
    prev_sig: str,
) -> float:
    bonus = 0.0
    sig = ",".join(sorted(entry.get("item_ids") or []))
    if prev_sig and sig == prev_sig:
        bonus -= 42.0

    for item in entry.get("items") or []:
        cat = item.get("category") or "tops"
        uses = packed_counts.get(item["id"], 0)
        already_packed = uses > 0
        has_packed_cat = cat in packed_cats

        if strategy == "minimalist":
            if cat == "shoes":
                bonus += 30.0 if already_packed else (-12.0 if has_packed_cat else 0.0)
            elif cat == "outerwear":
                bonus += 26.0 if already_packed else (-10.0 if has_packed_cat else 0.0)
            elif cat == "bottoms":
                bonus += 24.0 if already_packed else (-10.0 if has_packed_cat else 0.0)
            elif cat == "accessories":
                bonus += 14.0 if already_packed else (-4.0 if has_packed_cat else 0.0)
            else:
                bonus += -14.0 if already_packed else 4.0
        elif strategy == "balanced":
            if cat == "shoes":
                bonus += 20.0 if already_packed else (-6.0 if has_packed_cat else 0.0)
            elif cat == "outerwear":
                bonus += 18.0 if already_packed else (-5.0 if has_packed_cat else 0.0)
            elif cat == "bottoms":
                bonus += (12.0 if uses < 2 else -4.0) if already_packed else 0.0
            elif cat == "accessories":
                bonus += 8.0 if already_packed else 0.0
            else:
                bonus += -18.0 if already_packed else 4.0
        else:
            if cat in ("shoes", "outerwear"):
                bonus += 6.0 if already_packed else 2.0
            else:
                bonus += -22.0 if already_packed else 6.0

    return float(entry.get("score", 0.0)) + bonus


def verify_ai_api_key(provider: str = "gemini", api_key: str = "") -> Dict[str, Any]:
    """Verify a user-supplied Gemini, OpenAI (ChatGPT), or Claude (Anthropic) API key before saving it."""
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
    """Probe both text/vision and image-generation capabilities for Gemini, OpenAI, or Claude."""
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


def plan_trip_packing(
    wardrobe: List[Dict[str, Any]],
    destination: str = "",
    days: int = 4,
    occasions: Optional[List[str]] = None,
    temp_f: int = 68,
    condition: str = "mild",
    strategy: str = "minimalist",
    trend: str = "balanced",
    gemini_api_key: str = "",
    ai_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, Any]:
    """Generate a multi-day trip outfit plan and deduplicated packing list."""
    num_days = max(1, min(14, int(days or 4)))
    clean_strategy = strategy if strategy in PACKING_STRATEGIES else "minimalist"
    occ_list = [str(o or "").strip() for o in (occasions or []) if str(o or "").strip()]
    active_occasions = occ_list or ["Casual / Sightseeing"]

    if not wardrobe:
        return {
            "destination": destination or "Your Trip",
            "days": num_days,
            "strategy": clean_strategy,
            "strategy_info": PACKING_STRATEGIES[clean_strategy],
            "days_plan": [],
            "packing_list": [],
            "summary": {"total_days": num_days, "unique_pieces": 0, "total_outfit_slots": 0, "pieces_saved": 0, "reused_pieces": 0},
            "packing_tips": ["Add pieces to your wardrobe first so Tanuki can build your trip packing list."],
        }

    packed_counts: Dict[str, int] = {}
    packed_cats: set[str] = set()
    packed_days_by_id: Dict[str, List[int]] = {}
    item_by_id = {it["id"]: it for it in wardrobe if "id" in it}
    days_plan: List[Dict[str, Any]] = []
    prev_sig = ""
    candidates_by_occ: Dict[str, List[Dict[str, Any]]] = {}

    for d in range(num_days):
        day_occ = active_occasions[d % len(active_occasions)]
        if day_occ not in candidates_by_occ:
            scored, _ = _build_scored_outfit_candidates(
                wardrobe, occasion=day_occ, temp_f=temp_f, condition=condition, trend=trend
            )
            candidates_by_occ[day_occ] = scored
        pool = candidates_by_occ[day_occ]
        if not pool:
            continue

        best = pool[0]
        best_adj = float("-inf")
        for cand in pool[:220]:
            adj = _score_packing_candidate(cand, packed_counts, packed_cats, clean_strategy, prev_sig)
            if adj > best_adj:
                best_adj = adj
                best = cand

        prev_sig = ",".join(sorted(best.get("item_ids") or []))
        reused_today: List[str] = []
        for item in best["items"]:
            prev_uses = packed_counts.get(item["id"], 0)
            if prev_uses > 0:
                reused_today.append(item["name"])
            packed_counts[item["id"]] = prev_uses + 1
            packed_cats.add(item.get("category") or "tops")
            packed_days_by_id.setdefault(item["id"], []).append(d + 1)

        pieces_str = " + ".join(i["name"] for i in best["items"][:3])
        reuse_note = f" (reuses {', '.join(reused_today[:2])})" if reused_today else ""
        days_plan.append(
            {
                "day": d + 1,
                "occasion": day_occ,
                "items": best["items"],
                "item_ids": best["item_ids"],
                "score": best["score"],
                "harmony_type": best["harmony_type"],
                "color_palette": best["color_palette"],
                "reused_pieces": reused_today,
                "stylist_note": f"{best['harmony_type']}: {pieces_str} fits {day_occ} at {temp_f}°F{reuse_note}.",
            }
        )

    packing_list: List[Dict[str, Any]] = []
    total_slots = 0
    reused_count = 0
    for item_id, uses in packed_counts.items():
        it = item_by_id.get(item_id)
        if not it:
            continue
        total_slots += uses
        if uses > 1:
            reused_count += 1
        packing_list.append({**it, "pack_uses": uses, "pack_days": packed_days_by_id.get(item_id, [])})

    cat_order = {c: idx for idx, c in enumerate(CATEGORIES)}
    packing_list.sort(key=lambda x: (cat_order.get(x.get("category", "tops"), 99), -x["pack_uses"]))

    unique_pieces = len(packing_list)
    pieces_saved = max(0, total_slots - unique_pieces)
    packing_tips = [
        f"{PACKING_STRATEGIES[clean_strategy]['label']}: {unique_pieces} pieces cover {len(days_plan)} outfits ({pieces_saved} item slots saved through reuse).",
        (
            f"Wear your bulkiest outerwear and shoes on travel day to save luggage space for {temp_f}°F ({condition}) weather."
            if temp_f <= 58 or condition.lower() in ("rainy", "snowy", "windy")
            else f"Pack lightweight, breathable layers tailored for {temp_f}°F ({condition}) weather."
        ),
    ]

    ai_warning = None
    ai_source_used = None
    provider, api_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    if api_key and days_plan:
        packed_summary = ", ".join(f"{p.get('name', '')} ({p.get('pack_uses', 1)}x)" for p in packing_list[:14])
        prompt = (
            f'You are a travel wardrobe stylist. Give 2 concise, practical packing tips for a {num_days}-day trip to "{destination or "the destination"}" '
            f"({temp_f}°F, {condition}, strategy: {PACKING_STRATEGIES[clean_strategy]['label']}). "
            f"Packed items: {packed_summary}.\n"
            'Return ONLY JSON: {"tips": ["tip 1", "tip 2"]}'
        )
        ai_res, ai_err = _call_ai_with_error(provider, api_key, prompt, timeout=14)
        if ai_res and isinstance(ai_res.get("tips"), list):
            ai_source_used = provider
            clean_ai = [str(t or "").strip() for t in ai_res["tips"] if str(t or "").strip()][:2]
            packing_tips.extend(clean_ai)
        elif ai_err:
            ai_warning = ai_err

    res: Dict[str, Any] = {
        "destination": destination or "Your Trip",
        "days": num_days,
        "temp_f": temp_f,
        "condition": condition,
        "strategy": clean_strategy,
        "strategy_info": PACKING_STRATEGIES[clean_strategy],
        "days_plan": days_plan,
        "packing_list": packing_list,
        "summary": {
            "total_days": len(days_plan),
            "unique_pieces": unique_pieces,
            "total_outfit_slots": total_slots,
            "pieces_saved": pieces_saved,
            "reused_pieces": reused_count,
        },
        "packing_tips": packing_tips,
    }
    if ai_source_used:
        res["source"] = ai_source_used
    if ai_warning:
        res["ai_warning"] = ai_warning
    return res


def _build_shop_links(query_text: str, wants_deals: bool = False) -> List[Dict[str, str]]:
    q = urllib.parse.quote((query_text or "").strip())
    return [
        {
            "label": "Google Shopping (Deals)" if wants_deals else "Google Shopping",
            "url": (
                f"https://www.google.com/search?tbm=shop&tbs=mr:1,sales:1&q={q}"
                if wants_deals
                else f"https://www.google.com/search?tbm=shop&q={q}"
            ),
        }
    ]


def suggest_wardrobe_additions(
    wardrobe: List[Dict[str, Any]],
    goal: str = "expand_style",
    trend: str = "balanced",
    category: str = "all",
    deal_pref: str = "any",
    max_budget: str = "",
    style_note: str = "",
    gemini_api_key: str = "",
    ai_provider: str = "",
    openai_api_key: str = "",
    claude_api_key: str = "",
) -> Dict[str, Any]:
    """Suggest new pieces to expand the user's wardrobe and style (Tier 2)."""
    by_cat: Dict[str, List[Dict[str, Any]]] = {c: [] for c in CATEGORIES}
    subcat_set: set[str] = set()
    neutral_count = 0
    rain_ready = 0

    for it in wardrobe:
        c = it.get("category") or "tops"
        if c in by_cat:
            by_cat[c].append(it)
        if it.get("subcategory"):
            subcat_set.add(str(it["subcategory"]).lower())
        meta = nearest_fashion_color(str(it.get("primary_hex") or "#3F3F46"))
        if meta.get("is_neutral"):
            neutral_count += 1
        wtags = it.get("weather_tags") or []
        if "waterproof" in wtags or "water-resistant" in wtags:
            rain_ready += 1

    total = len(wardrobe)
    neutral_pct = round((neutral_count / total) * 100) if total else 0
    accent_pct = 100 - neutral_pct if total else 0

    def pick_pairings(cats: List[str]) -> List[str]:
        names: List[str] = []
        for cat in cats:
            for item in by_cat.get(cat, []):
                nm = item.get("name")
                if nm and nm not in names:
                    names.append(nm)
                if len(names) >= 3:
                    return names
        return names

    trend_obj = TREND_PROFILES.get(trend, TREND_PROFILES["balanced"])
    low_note = (style_note or "").lower()
    wants_deals = deal_pref == "deals" or any(
        w in low_note for w in ("deal", "deals", "sale", "discount", "cheap", "budget", "affordable", "clearance", "outlet")
    )
    clean_cat = category if category in CATEGORIES else "all"
    provider, api_key = _resolve_text_provider(
        ai_provider=ai_provider,
        gemini_api_key=gemini_api_key,
        openai_api_key=openai_api_key,
        claude_api_key=claude_api_key,
    )
    ai_warning = None

    if api_key:
        closet_summary = {
            "total_pieces": total,
            "by_category": {c: len(by_cat[c]) for c in CATEGORIES},
            "neutral_pct": neutral_pct,
            "rain_ready_count": rain_ready,
            "sample_items": [
                f"{i.get('primary_color', '')} {i.get('name', '')} ({i.get('category', '')})".strip()
                for i in wardrobe[:18]
            ],
        }
        prompt = (
            "You are a personal fashion stylist helping a user discover new pieces to add to their wardrobe.\n"
            f"Goal: {goal} (expand_style = fresh silhouettes/colors/trends; fill_gaps = missing essentials/weather; unlock_outfits = maximize pairings).\n"
            f"Target trend: {trend_obj['label']} — {trend_obj['description']}\n"
            + (f"Requested category: {clean_cat}\n" if clean_cat != "all" else "")
            + f"Deal preference: {deal_pref}" + (f", Max budget: {max_budget}" if max_budget else "") + "\n"
            + (f'User request/context: "{style_note}"\n' if style_note else "")
            + f"Current closet: {json.dumps(closet_summary)}\n"
            "Return ONLY valid JSON with 4 specific piece suggestions:\n"
            '{"suggestions":[{"name":"piece name","category":"tops|bottoms|outerwear|dresses|shoes|accessories","subcategory":"specific type","color_name":"Color","color_hex":"#HEX","est_price":"e.g. $65-$110","deal_tip":"short tip on finding deals or quality value","search_query":"concise shopping search query","why_it_fits":"2 sentences explaining why it looks great and fits their request","pairs_with":["exact item name from sample_items"],"outfits_unlocked":5,"trend_tag":"trend label"}]}'
        )
        ai_res, ai_err = _call_ai_with_error(provider, api_key, prompt, timeout=18)
        if ai_res and isinstance(ai_res.get("suggestions"), list) and ai_res["suggestions"]:
            import time

            cleaned = []
            for idx, s in enumerate(ai_res["suggestions"][:5]):
                if not isinstance(s, dict):
                    continue
                name = str(s.get("name") or "Curated Piece")
                query = str(s.get("search_query") or name).strip()
                hex_val = str(s.get("color_hex") or "")
                cleaned.append(
                    {
                        "id": f"sug-ai-{int(time.time() * 1000)}-{idx}",
                        "name": name,
                        "category": s.get("category") if s.get("category") in CATEGORIES else "tops",
                        "subcategory": str(s.get("subcategory") or "Editorial Piece"),
                        "color_name": str(s.get("color_name") or "Olive"),
                        "color_hex": hex_val if re.match(r"^#[0-9a-fA-F]{6}$", hex_val) else "#556B2F",
                        "est_price": str(s.get("est_price") or (f"Within {max_budget}" if max_budget else "$60–$120")),
                        "deal_tip": str(s.get("deal_tip") or ("Check end-of-season sales, outlet stores, or price-drop alerts." if wants_deals else "Prioritize natural fibers and versatile tailoring.")),
                        "shop_links": _build_shop_links(query, wants_deals),
                        "why_it_fits": str(s.get("why_it_fits") or "Expands your wardrobe silhouette and pairs smoothly with your existing neutrals."),
                        "pairs_with": [str(x) for x in (s.get("pairs_with") or [])[:3]] or pick_pairings(["bottoms", "tops", "shoes"]),
                        "outfits_unlocked": max(2, min(20, int(s.get("outfits_unlocked") or 5))),
                        "trend_tag": str(s.get("trend_tag") or trend_obj["label"]),
                    }
                )
            if cleaned:
                return {
                    "source": provider,
                    "goal": goal,
                    "trend_label": trend_obj["label"],
                    "closet_snapshot": {"total": total, "neutral_pct": neutral_pct, "accent_pct": accent_pct, "rain_ready": rain_ready},
                    "suggestions": cleaned,
                }
        if ai_err:
            ai_warning = ai_err

    pool = [
        {
            "id": "sug-sage-overshirt",
            "name": "Washed Sage Relaxed Linen Overshirt",
            "category": "outerwear",
            "subcategory": "Field / Utility Jacket",
            "color_name": "Sage",
            "color_hex": "#6B7F6E",
            "why_it_fits": "Introduces a soft muted earth tone that flatters both warm and cool undertones without feeling loud—an easy way to step beyond basic black/grey.",
            "pairs_with": pick_pairings(["tops", "bottoms", "shoes"]),
            "outfits_unlocked": max(3, min(12, len(by_cat["bottoms"]) * 2 or 5)),
            "trend_tag": "Coastal / Relaxed Layering",
            "priority": 95 if neutral_pct >= 70 else 80,
        },
        {
            "id": "sug-espresso-loafers",
            "name": "Espresso Leather Penny Loafers",
            "category": "shoes",
            "subcategory": "Loafers",
            "color_name": "Espresso",
            "color_hex": "#3B2314",
            "why_it_fits": "Elevates casual tees and denim into smart-casual outfits in one step, giving you a polished alternative to sneakers.",
            "pairs_with": pick_pairings(["bottoms", "outerwear", "tops"]),
            "outfits_unlocked": max(4, min(14, (len(by_cat["tops"]) + len(by_cat["bottoms"])) or 6)),
            "trend_tag": "Quiet Luxury",
            "priority": 92 if "loafers" not in subcat_set else 60,
        },
        {
            "id": "sug-cobalt-knit",
            "name": "Cobalt Fine-Gauge Merino Crewneck",
            "category": "tops",
            "subcategory": "Crewneck Sweater",
            "color_name": "Cobalt",
            "color_hex": "#1D4ED8",
            "why_it_fits": "Adds an unexpected editorial pop of cool color that pairs effortlessly with charcoal, ivory, sand, and indigo denim.",
            "pairs_with": pick_pairings(["bottoms", "outerwear", "shoes"]),
            "outfits_unlocked": max(3, min(10, len(by_cat["bottoms"]) * 2 or 4)),
            "trend_tag": "Editorial Color Pop",
            "priority": 94 if goal == "expand_style" else 76,
        },
        {
            "id": "sug-stone-trench",
            "name": "Stone Water-Resistant Mac Trench",
            "category": "outerwear",
            "subcategory": "Trench Coat",
            "color_name": "Stone",
            "color_hex": "#D6D3D1",
            "why_it_fits": "Covers rainy commutes while brightening dark winter and fall looks with clean architectural drape.",
            "pairs_with": pick_pairings(["tops", "bottoms", "shoes"]),
            "outfits_unlocked": max(4, min(12, len(by_cat["tops"]) + 2 or 5)),
            "trend_tag": "All-Weather Tailoring",
            "priority": 96 if (rain_ready == 0 or goal == "fill_gaps") else 75,
        },
        {
            "id": "sug-pleated-wide",
            "name": "Oatmeal Pleated Wide-Leg Trousers",
            "category": "bottoms",
            "subcategory": "Tailored Trousers",
            "color_name": "Oatmeal",
            "color_hex": "#E7DFD3",
            "why_it_fits": "Shifts your silhouette toward relaxed modern tailoring—lighter and softer than dark trousers while pairing with every top you own.",
            "pairs_with": pick_pairings(["tops", "outerwear", "shoes"]),
            "outfits_unlocked": max(4, min(14, len(by_cat["tops"]) * 2 or 6)),
            "trend_tag": trend_obj["label"],
            "priority": 91 if goal in ("unlock_outfits", "expand_style") else 78,
        },
        {
            "id": "sug-burgundy-bag",
            "name": "Oxblood Structured Crossbody Bag",
            "category": "accessories",
            "subcategory": "Bag",
            "color_name": "Burgundy",
            "color_hex": "#6B1D2F",
            "why_it_fits": "A rich jewel-toned accessory lets you experiment with bold color in a low-risk 10% accent dose across neutral outfits.",
            "pairs_with": pick_pairings(["outerwear", "tops", "shoes"]),
            "outfits_unlocked": max(5, min(15, total or 6)),
            "trend_tag": "60-30-10 Accent",
            "priority": 89 if len(by_cat["accessories"]) <= 1 else 70,
        },
    ]

    budget_text = f"Target {max_budget}" if max_budget else ("$35–$85 (on sale)" if wants_deals else "$65–$140")
    words = [w for w in re.split(r"[^a-z0-9]+", low_note) if len(w) >= 3]
    for item in pool:
        score = int(item["priority"])
        if clean_cat != "all":
            score += 60 if item["category"] == clean_cat else -40
        text = f"{item['name']} {item['subcategory']} {item['color_name']} {item['why_it_fits']} {item['trend_tag']}".lower()
        for w in words:
            if w in text or w in item["category"]:
                score += 20
        item["est_price"] = budget_text
        item["deal_tip"] = (
            "Check seasonal sales, Nordstrom Rack, or Uniqlo promos for 25–40% off."
            if wants_deals
            else "Focus on breathable natural fibers and versatile cut."
        )
        item["shop_links"] = _build_shop_links(item["name"], wants_deals)
        item["_score"] = score

    pool.sort(key=lambda x: x["_score"], reverse=True)
    out: Dict[str, Any] = {
        "source": "smart-engine",
        "goal": goal,
        "trend_label": trend_obj["label"],
        "closet_snapshot": {"total": total, "neutral_pct": neutral_pct, "accent_pct": accent_pct, "rain_ready": rain_ready},
        "suggestions": pool[:4],
    }
    if ai_warning:
        out["ai_warning"] = ai_warning
    return out
