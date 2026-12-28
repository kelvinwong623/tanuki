"""Live weather and city autocomplete lookup via Open-Meteo (free, no API key required)."""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional

# Built-in fallback cities for instant offline/sandbox autocomplete
FALLBACK_CITIES: List[Dict[str, Any]] = [
    {"name": "Tokyo", "admin1": "Tokyo", "country": "Japan", "country_code": "JP", "latitude": 35.6895, "longitude": 139.6917},
    {"name": "New York", "admin1": "New York", "country": "United States", "country_code": "US", "latitude": 40.7143, "longitude": -74.006},
    {"name": "London", "admin1": "England", "country": "United Kingdom", "country_code": "GB", "latitude": 51.5085, "longitude": -0.1257},
    {"name": "Paris", "admin1": "Île-de-France", "country": "France", "country_code": "FR", "latitude": 48.8534, "longitude": 2.3488},
    {"name": "Seoul", "admin1": "Seoul", "country": "South Korea", "country_code": "KR", "latitude": 37.566, "longitude": 126.9784},
    {"name": "Los Angeles", "admin1": "California", "country": "United States", "country_code": "US", "latitude": 34.0522, "longitude": -118.2437},
    {"name": "San Francisco", "admin1": "California", "country": "United States", "country_code": "US", "latitude": 37.7749, "longitude": -122.4194},
    {"name": "Seattle", "admin1": "Washington", "country": "United States", "country_code": "US", "latitude": 47.6062, "longitude": -122.3321},
    {"name": "Chicago", "admin1": "Illinois", "country": "United States", "country_code": "US", "latitude": 41.85, "longitude": -87.65},
    {"name": "Toronto", "admin1": "Ontario", "country": "Canada", "country_code": "CA", "latitude": 43.7001, "longitude": -79.4163},
    {"name": "Vancouver", "admin1": "British Columbia", "country": "Canada", "country_code": "CA", "latitude": 49.2497, "longitude": -123.1193},
    {"name": "Miami", "admin1": "Florida", "country": "United States", "country_code": "US", "latitude": 25.7743, "longitude": -80.1937},
    {"name": "Boston", "admin1": "Massachusetts", "country": "United States", "country_code": "US", "latitude": 42.3584, "longitude": -71.0598},
    {"name": "Austin", "admin1": "Texas", "country": "United States", "country_code": "US", "latitude": 30.2672, "longitude": -97.7431},
    {"name": "Berlin", "admin1": "Berlin", "country": "Germany", "country_code": "DE", "latitude": 52.5244, "longitude": 13.4105},
    {"name": "Amsterdam", "admin1": "North Holland", "country": "Netherlands", "country_code": "NL", "latitude": 52.374, "longitude": 4.8897},
    {"name": "Milan", "admin1": "Lombardy", "country": "Italy", "country_code": "IT", "latitude": 45.4643, "longitude": 9.1895},
    {"name": "Rome", "admin1": "Lazio", "country": "Italy", "country_code": "IT", "latitude": 41.8919, "longitude": 12.5113},
    {"name": "Madrid", "admin1": "Madrid", "country": "Spain", "country_code": "ES", "latitude": 40.4165, "longitude": -3.7026},
    {"name": "Barcelona", "admin1": "Catalonia", "country": "Spain", "country_code": "ES", "latitude": 41.3888, "longitude": 2.159},
    {"name": "Sydney", "admin1": "New South Wales", "country": "Australia", "country_code": "AU", "latitude": -33.8678, "longitude": 151.2073},
    {"name": "Melbourne", "admin1": "Victoria", "country": "Australia", "country_code": "AU", "latitude": -37.814, "longitude": 144.9633},
    {"name": "Singapore", "admin1": "Central Singapore", "country": "Singapore", "country_code": "SG", "latitude": 1.2897, "longitude": 103.8501},
    {"name": "Hong Kong", "admin1": "Hong Kong", "country": "Hong Kong", "country_code": "HK", "latitude": 22.2783, "longitude": 114.1747},
    {"name": "Taipei", "admin1": "Taipei", "country": "Taiwan", "country_code": "TW", "latitude": 25.0478, "longitude": 121.5319},
    {"name": "Bangkok", "admin1": "Bangkok", "country": "Thailand", "country_code": "TH", "latitude": 13.754, "longitude": 100.5014},
    {"name": "Dubai", "admin1": "Dubai", "country": "United Arab Emirates", "country_code": "AE", "latitude": 25.0772, "longitude": 55.3093},
    {"name": "Mexico City", "admin1": "Mexico City", "country": "Mexico", "country_code": "MX", "latitude": 19.4285, "longitude": -99.1277},
]


def _format_city_entry(loc: Dict[str, Any]) -> Dict[str, Any]:
    """Format an Open-Meteo geocoding result into a normalized city suggestion entry.

    Args:
        loc: Raw geocoding location dictionary.

    Returns:
        Normalized city entry containing name, subtitle, label, latitude, and longitude.
    """
    name = str(loc.get("name") or "").strip()
    admin1 = str(loc.get("admin1") or "").strip()
    country = str(loc.get("country") or "").strip()
    country_code = str(loc.get("country_code") or "").strip()
    subtitle_parts = [p for p in (admin1, country or country_code) if p and p.lower() != name.lower()]
    label_parts = [name] + [p for p in (admin1, country_code) if p and p.lower() != name.lower()]
    return {
        "name": name,
        "subtitle": ", ".join(subtitle_parts),
        "label": ", ".join(label_parts),
        "latitude": float(loc["latitude"]),
        "longitude": float(loc["longitude"]),
    }


def search_cities(query: str, limit: int = 8) -> List[Dict[str, Any]]:
    """Return matching city suggestions for autocomplete."""
    clean = (query or "").strip()
    if len(clean) < 2:
        return []

    try:
        geo_url = (
            "https://geocoding-api.open-meteo.com/v1/search?name="
            + urllib.parse.quote(clean)
            + f"&count={max(1, min(12, limit))}&language=en&format=json"
        )
        req = urllib.request.Request(geo_url, headers={"User-Agent": "Tanuki/1.0"})
        with urllib.request.urlopen(req, timeout=4) as resp:
            geo_data = json.loads(resp.read().decode("utf-8"))
        results = geo_data.get("results") or []
        formatted = [_format_city_entry(r) for r in results if r.get("name")]
        if formatted:
            return formatted[:limit]
    except (urllib.error.URLError, TimeoutError, ValueError, json.JSONDecodeError):
        pass

    # Fallback filter across curated global cities
    low = clean.lower()
    matches = [
        _format_city_entry(c)
        for c in FALLBACK_CITIES
        if low in c["name"].lower() or low in c["admin1"].lower() or low in c["country"].lower()
    ]
    return matches[:limit]


def _wmo_to_condition(code: int) -> str:
    """Map WMO weather code to simplified stylist condition."""
    if code in (0, 1):
        return "sunny"
    if code in (2, 3, 45, 48):
        return "cloudy"
    if code in (51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99):
        return "rainy"
    if code in (71, 73, 75, 77, 85, 86):
        return "snowy"
    return "cloudy"


def _summarize_day_forecast(wx_data: Dict[str, Any], target_date: str, base_condition: str) -> Dict[str, Any]:
    """Extract morning/afternoon/evening slots, peak wind, and day alerts from hourly data.

    Args:
        wx_data: Raw Open-Meteo forecast response dictionary.
        target_date: Target ISO date string (``YYYY-MM-DD``).
        base_condition: Initial simplified weather condition keyword.

    Returns:
        Dictionary with daily min/max temps, slots, ``max_wind_mph``, ``day_alerts``,
        and ``outfit_condition``.
    """
    hourly = wx_data.get("hourly") or {}
    h_times = hourly.get("time") or []
    h_temps = hourly.get("temperature_2m") or []
    h_probs = hourly.get("precipitation_probability") or []
    h_codes = hourly.get("weather_code") or []
    h_winds = hourly.get("wind_speed_10m") or []

    day_prefix = f"{target_date}T" if target_date else ""
    day_hours: List[Dict[str, Any]] = []
    for i, ts in enumerate(h_times):
        if day_prefix and not str(ts).startswith(day_prefix):
            continue
        try:
            hour_num = int(str(ts).split("T")[1].split(":")[0])
        except (IndexError, ValueError):
            continue
        t_f = round(float(h_temps[i])) if i < len(h_temps) and h_temps[i] is not None else 68
        prob = round(float(h_probs[i])) if i < len(h_probs) and h_probs[i] is not None else 0
        code = int(h_codes[i]) if i < len(h_codes) and h_codes[i] is not None else 0
        wind = round(float(h_winds[i])) if i < len(h_winds) and h_winds[i] is not None else 0
        cond = _wmo_to_condition(code)
        if cond in ("cloudy", "sunny") and wind >= 16 and t_f < 82:
            cond = "windy"
        if prob >= 50 and cond not in ("rainy", "snowy"):
            cond = "rainy"
        if t_f >= 82 and cond == "sunny":
            cond = "hot"
        day_hours.append(
            {
                "hour": hour_num,
                "temp_f": t_f,
                "temp_c": round((t_f - 32) * 5 / 9),
                "condition": cond,
                "wind_mph": wind,
                "precip_prob": prob,
            }
        )

    def pick_slot(target_hour: int, label: str) -> Optional[Dict[str, Any]]:
        """Pick the hourly forecast entry closest to ``target_hour`` for a display slot."""
        if not day_hours:
            return None
        best = min(day_hours, key=lambda h: abs(h["hour"] - target_hour))
        return {
            "label": label,
            "temp_f": best["temp_f"],
            "temp_c": best["temp_c"],
            "condition": best["condition"],
            "wind_mph": best["wind_mph"],
            "precip_prob": best["precip_prob"],
        }

    slots = [s for s in (pick_slot(9, "Morning"), pick_slot(14, "Afternoon"), pick_slot(19, "Evening")) if s]
    daytime = [h for h in day_hours if 7 <= h["hour"] <= 22] or day_hours
    has_rain = any(h["condition"] == "rainy" or h["precip_prob"] >= 45 for h in daytime)
    has_snow = any(h["condition"] == "snowy" for h in daytime)
    max_wind = max((h["wind_mph"] for h in daytime), default=0)
    has_wind = max_wind >= 15

    daily = wx_data.get("daily") or {}
    d_times = daily.get("time") or []
    d_idx = d_times.index(target_date) if target_date in d_times else 0
    d_max = round(float((daily.get("temperature_2m_max") or [68])[d_idx] or 68))
    d_min = round(float((daily.get("temperature_2m_min") or [d_max])[d_idx] or d_max))
    swing = d_max - d_min

    alerts: List[str] = []
    if has_snow:
        alerts.append("Snow expected during the day")
    elif has_rain:
        rain_slots = [s["label"].lower() for s in slots if s["condition"] == "rainy" or s["precip_prob"] >= 45]
        if rain_slots:
            alerts.append(f"Rain likely ({', '.join(rain_slots)})")
        else:
            alerts.append("Rain possible during the day")
    if has_wind:
        alerts.append(f"Windy up to {max_wind} mph")
    if swing >= 14:
        alerts.append(f"{swing}°F swing — pack a layer")

    outfit_condition = base_condition
    if has_snow:
        outfit_condition = "snowy"
    elif has_rain:
        outfit_condition = "rainy"
    elif has_wind and base_condition in ("cloudy", "sunny"):
        outfit_condition = "windy"

    return {
        "temp_min_f": d_min,
        "temp_max_f": d_max,
        "temp_min_c": round((d_min - 32) * 5 / 9),
        "temp_max_c": round((d_max - 32) * 5 / 9),
        "max_wind_mph": max_wind,
        "slots": slots,
        "day_alerts": alerts,
        "outfit_condition": outfit_condition,
    }


def fetch_weather_for_coords(lat: float, lon: float, display_name: str = "", date_str: str = "") -> Dict[str, Any]:
    """Fetch current or forecast weather for explicit coordinates."""
    clean_date = (date_str or "").strip()
    wx_url = (
        f"https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}"
        "&current=temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m"
        "&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m"
        "&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code,wind_speed_10m_max"
        "&forecast_days=16&timezone=auto&temperature_unit=fahrenheit&wind_speed_unit=mph"
    )
    wx_req = urllib.request.Request(wx_url, headers={"User-Agent": "Tanuki/1.0"})
    with urllib.request.urlopen(wx_req, timeout=6) as resp:
        wx_data = json.loads(resp.read().decode("utf-8"))

    daily = wx_data.get("daily") or {}
    times = daily.get("time") or []
    effective_date = clean_date if (clean_date and clean_date in times) else (times[0] if times else "")
    if clean_date and clean_date in times and times.index(clean_date) > 0:
        idx = times.index(clean_date)
        t_max = float((daily.get("temperature_2m_max") or [68])[idx] or 68)
        t_min = float((daily.get("temperature_2m_min") or [t_max])[idx] or t_max)
        temp_f = round(t_max * 0.65 + t_min * 0.35)
        wind_mph = round(float((daily.get("wind_speed_10m_max") or [0])[idx] or 0))
        precip = float((daily.get("precipitation_sum") or [0])[idx] or 0)
        code = int((daily.get("weather_code") or [0])[idx] or 0)
        condition = _wmo_to_condition(code)
        if condition in ("cloudy", "sunny") and wind_mph >= 16 and temp_f < 82:
            condition = "windy"
        if precip > 0.15 and condition not in ("rainy", "snowy"):
            condition = "rainy"
        if temp_f >= 82 and condition == "sunny":
            condition = "hot"
        day_extra = _summarize_day_forecast(wx_data, effective_date, condition)
        return {
            "city": display_name or f"{lat:.2f}, {lon:.2f}",
            "date": clean_date,
            "is_forecast": True,
            "temp_f": temp_f,
            "temp_c": round((temp_f - 32) * 5 / 9),
            "feels_like_f": temp_f,
            "wind_mph": wind_mph,
            "condition": condition,
            "summary": f"{clean_date} Forecast: {temp_f}°F ({round((temp_f - 32) * 5 / 9)}°C) · {condition.title()} · Wind {wind_mph} mph",
            **day_extra,
        }

    cur = wx_data.get("current") or {}
    temp_f = round(float(cur.get("temperature_2m", 68)))
    feels_f = round(float(cur.get("apparent_temperature", temp_f)))
    wind_mph = round(float(cur.get("wind_speed_10m", 0)))
    precip = float(cur.get("precipitation", 0))
    code = int(cur.get("weather_code", 0))

    condition = _wmo_to_condition(code)
    if condition in ("cloudy", "sunny") and wind_mph >= 16 and temp_f < 82:
        condition = "windy"
    if precip > 0.1 and condition not in ("rainy", "snowy"):
        condition = "rainy"
    if temp_f >= 82 and condition == "sunny":
        condition = "hot"

    day_extra = _summarize_day_forecast(wx_data, effective_date, condition)
    return {
        "city": display_name or f"{lat:.2f}, {lon:.2f}",
        "date": clean_date,
        "is_forecast": False,
        "temp_f": temp_f,
        "temp_c": round((temp_f - 32) * 5 / 9),
        "feels_like_f": feels_f,
        "wind_mph": wind_mph,
        "condition": condition,
        "summary": f"{temp_f}°F ({round((temp_f - 32) * 5 / 9)}°C) · {condition.title()} · Wind {wind_mph} mph",
        **day_extra,
    }


def fetch_weather_for_city(city: str, date_str: str = "") -> Dict[str, Any]:
    """Resolve city coordinates and fetch temperature & condition."""
    clean_city = (city or "").strip()
    if not clean_city:
        raise ValueError("City name is required.")

    matches = search_cities(clean_city, limit=1)
    if not matches:
        raise ValueError(f"Could not find location '{clean_city}'.")

    loc = matches[0]
    return fetch_weather_for_coords(loc["latitude"], loc["longitude"], loc["label"], date_str)
