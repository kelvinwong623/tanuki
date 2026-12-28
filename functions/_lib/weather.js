/** Live weather and city autocomplete lookup via Open-Meteo for Cloudflare Pages. */

export const FALLBACK_CITIES = [
  { name: "Tokyo", admin1: "Tokyo", country: "Japan", country_code: "JP", latitude: 35.6895, longitude: 139.6917 },
  { name: "New York", admin1: "New York", country: "United States", country_code: "US", latitude: 40.7143, longitude: -74.006 },
  { name: "London", admin1: "England", country: "United Kingdom", country_code: "GB", latitude: 51.5085, longitude: -0.1257 },
  { name: "Paris", admin1: "Île-de-France", country: "France", country_code: "FR", latitude: 48.8534, longitude: 2.3488 },
  { name: "Seoul", admin1: "Seoul", country: "South Korea", country_code: "KR", latitude: 37.566, longitude: 126.9784 },
  { name: "Los Angeles", admin1: "California", country: "United States", country_code: "US", latitude: 34.0522, longitude: -118.2437 },
  { name: "San Francisco", admin1: "California", country: "United States", country_code: "US", latitude: 37.7749, longitude: -122.4194 },
  { name: "Seattle", admin1: "Washington", country: "United States", country_code: "US", latitude: 47.6062, longitude: -122.3321 },
  { name: "Chicago", admin1: "Illinois", country: "United States", country_code: "US", latitude: 41.85, longitude: -87.65 },
  { name: "Toronto", admin1: "Ontario", country: "Canada", country_code: "CA", latitude: 43.7001, longitude: -79.4163 },
  { name: "Vancouver", admin1: "British Columbia", country: "Canada", country_code: "CA", latitude: 49.2497, longitude: -123.1193 },
  { name: "Miami", admin1: "Florida", country: "United States", country_code: "US", latitude: 25.7743, longitude: -80.1937 },
  { name: "Boston", admin1: "Massachusetts", country: "United States", country_code: "US", latitude: 42.3584, longitude: -71.0598 },
  { name: "Austin", admin1: "Texas", country: "United States", country_code: "US", latitude: 30.2672, longitude: -97.7431 },
  { name: "Berlin", admin1: "Berlin", country: "Germany", country_code: "DE", latitude: 52.5244, longitude: 13.4105 },
  { name: "Amsterdam", admin1: "North Holland", country: "Netherlands", country_code: "NL", latitude: 52.374, longitude: 4.8897 },
  { name: "Milan", admin1: "Lombardy", country: "Italy", country_code: "IT", latitude: 45.4643, longitude: 9.1895 },
  { name: "Rome", admin1: "Lazio", country: "Italy", country_code: "IT", latitude: 41.8919, longitude: 12.5113 },
  { name: "Madrid", admin1: "Madrid", country: "Spain", country_code: "ES", latitude: 40.4165, longitude: -3.7026 },
  { name: "Barcelona", admin1: "Catalonia", country: "Spain", country_code: "ES", latitude: 41.3888, longitude: 2.159 },
  { name: "Sydney", admin1: "New South Wales", country: "Australia", country_code: "AU", latitude: -33.8678, longitude: 151.2073 },
  { name: "Melbourne", admin1: "Victoria", country: "Australia", country_code: "AU", latitude: -37.814, longitude: 144.9633 },
  { name: "Singapore", admin1: "Central Singapore", country: "Singapore", country_code: "SG", latitude: 1.2897, longitude: 103.8501 },
  { name: "Hong Kong", admin1: "Hong Kong", country: "Hong Kong", country_code: "HK", latitude: 22.2783, longitude: 114.1747 },
  { name: "Taipei", admin1: "Taipei", country: "Taiwan", country_code: "TW", latitude: 25.0478, longitude: 121.5319 },
  { name: "Bangkok", admin1: "Bangkok", country: "Thailand", country_code: "TH", latitude: 13.754, longitude: 100.5014 },
  { name: "Dubai", admin1: "Dubai", country: "United Arab Emirates", country_code: "AE", latitude: 25.0772, longitude: 55.3093 },
  { name: "Mexico City", admin1: "Mexico City", country: "Mexico", country_code: "MX", latitude: 19.4285, longitude: -99.1277 },
];

/**
 * Format an Open-Meteo geocoding result into a normalized city suggestion entry.
 * @param {Record<string, any>} loc - Raw geocoding result object.
 * @returns {{name: string, subtitle: string, label: string, latitude: number, longitude: number}} Normalized city entry.
 */
function formatCityEntry(loc) {
  const name = String(loc.name || "").trim();
  const admin1 = String(loc.admin1 || "").trim();
  const country = String(loc.country || "").trim();
  const countryCode = String(loc.country_code || "").trim();
  const subtitleParts = [admin1, country || countryCode].filter((p) => p && p.toLowerCase() !== name.toLowerCase());
  const labelParts = [name, ...[admin1, countryCode].filter((p) => p && p.toLowerCase() !== name.toLowerCase())];
  return {
    name,
    subtitle: subtitleParts.join(", "),
    label: labelParts.join(", "),
    latitude: Number(loc.latitude),
    longitude: Number(loc.longitude),
  };
}

/**
 * Search matching city suggestions via Open-Meteo geocoding with built-in fallback cities.
 * @param {string} query - Partial city name query.
 * @param {number} [limit=8] - Maximum number of suggestions to return.
 * @returns {Promise<Array<{name: string, subtitle: string, label: string, latitude: number, longitude: number}>>} Matching city list.
 */
export async function searchCities(query, limit = 8) {
  const clean = String(query || "").trim();
  if (clean.length < 2) return [];

  try {
    const geoUrl =
      "https://geocoding-api.open-meteo.com/v1/search?name=" +
      encodeURIComponent(clean) +
      `&count=${Math.max(1, Math.min(12, limit))}&language=en&format=json`;
    const resp = await fetch(geoUrl, { headers: { "User-Agent": "Tanuki/1.0" } });
    if (resp.ok) {
      const geoData = await resp.json();
      const formatted = (geoData.results || []).filter((r) => r.name).map(formatCityEntry);
      if (formatted.length) return formatted.slice(0, limit);
    }
  } catch {
    // Fall back to built-in cities
  }

  const low = clean.toLowerCase();
  return FALLBACK_CITIES.filter(
    (c) =>
      c.name.toLowerCase().includes(low) ||
      c.admin1.toLowerCase().includes(low) ||
      c.country.toLowerCase().includes(low)
  )
    .map(formatCityEntry)
    .slice(0, limit);
}

/**
 * Map a WMO weather code integer to Tanuki's simplified condition keyword.
 * @param {number} code - WMO weather code from Open-Meteo.
 * @returns {string} One of `"sunny"`, `"cloudy"`, `"rainy"`, or `"snowy"`.
 */
function wmoToCondition(code) {
  if (code === 0 || code === 1) return "sunny";
  if ([2, 3, 45, 48].includes(code)) return "cloudy";
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99].includes(code)) return "rainy";
  if ([71, 73, 75, 77, 85, 86].includes(code)) return "snowy";
  return "cloudy";
}

/**
 * Extract morning/afternoon/evening forecast slots, peak daytime wind, and day alerts from Open-Meteo hourly data.
 * Mirrors Python `app/weather.py::_summarize_day_forecast` 1:1.
 * @param {Record<string, any>} wxData - Raw Open-Meteo forecast JSON payload.
 * @param {string} targetDate - Target ISO date string (`YYYY-MM-DD`).
 * @param {string} baseCondition - Baseline simplified weather condition string.
 * @returns {{temp_min_f: number, temp_max_f: number, temp_min_c: number, temp_max_c: number, max_wind_mph: number, slots: Array<Record<string, any>>, day_alerts: string[], outfit_condition: string}} Daily forecast summary.
 */
function summarizeDayForecast(wxData, targetDate, baseCondition) {
  const hourly = wxData.hourly || {};
  const hTimes = Array.isArray(hourly.time) ? hourly.time : [];
  const hTemps = Array.isArray(hourly.temperature_2m) ? hourly.temperature_2m : [];
  const hProbs = Array.isArray(hourly.precipitation_probability) ? hourly.precipitation_probability : [];
  const hCodes = Array.isArray(hourly.weather_code) ? hourly.weather_code : [];
  const hWinds = Array.isArray(hourly.wind_speed_10m) ? hourly.wind_speed_10m : [];

  const dayPrefix = targetDate ? `${targetDate}T` : "";
  const dayHours = [];
  for (let i = 0; i < hTimes.length; i += 1) {
    const ts = String(hTimes[i] || "");
    if (dayPrefix && !ts.startsWith(dayPrefix)) continue;
    const timePart = ts.split("T")[1];
    if (!timePart) continue;
    const hourNum = Number.parseInt(timePart.split(":")[0], 10);
    if (!Number.isFinite(hourNum)) continue;
    const tF = i < hTemps.length && hTemps[i] !== null && hTemps[i] !== undefined ? Math.round(Number(hTemps[i])) : 68;
    const prob = i < hProbs.length && hProbs[i] !== null && hProbs[i] !== undefined ? Math.round(Number(hProbs[i])) : 0;
    const code = i < hCodes.length && hCodes[i] !== null && hCodes[i] !== undefined ? Math.trunc(Number(hCodes[i])) : 0;
    const wind = i < hWinds.length && hWinds[i] !== null && hWinds[i] !== undefined ? Math.round(Number(hWinds[i])) : 0;
    let cond = wmoToCondition(code);
    if ((cond === "cloudy" || cond === "sunny") && wind >= 16 && tF < 82) cond = "windy";
    if (prob >= 50 && cond !== "rainy" && cond !== "snowy") cond = "rainy";
    if (tF >= 82 && cond === "sunny") cond = "hot";
    dayHours.push({
      hour: hourNum,
      temp_f: tF,
      temp_c: Math.round(((tF - 32) * 5) / 9),
      condition: cond,
      wind_mph: wind,
      precip_prob: prob,
    });
  }

  /**
   * Select the hourly entry closest to `targetHour` for a named time-of-day slot.
   * @param {number} targetHour - Target hour (0-23).
   * @param {string} label - Slot display label.
   * @returns {Record<string, any>|null} Closest slot summary or `null` when empty.
   */
  const pickSlot = (targetHour, label) => {
    if (!dayHours.length) return null;
    let best = dayHours[0];
    for (let i = 1; i < dayHours.length; i += 1) {
      if (Math.abs(dayHours[i].hour - targetHour) < Math.abs(best.hour - targetHour)) {
        best = dayHours[i];
      }
    }
    return {
      label,
      temp_f: best.temp_f,
      temp_c: best.temp_c,
      condition: best.condition,
      wind_mph: best.wind_mph,
      precip_prob: best.precip_prob,
    };
  };

  const slots = [pickSlot(9, "Morning"), pickSlot(14, "Afternoon"), pickSlot(19, "Evening")].filter(Boolean);
  const daytime = dayHours.filter((h) => h.hour >= 7 && h.hour <= 22);
  const activeHours = daytime.length ? daytime : dayHours;
  const hasRain = activeHours.some((h) => h.condition === "rainy" || h.precip_prob >= 45);
  const hasSnow = activeHours.some((h) => h.condition === "snowy");
  const maxWind = activeHours.reduce((mx, h) => Math.max(mx, h.wind_mph), 0);
  const hasWind = maxWind >= 15;

  const daily = wxData.daily || {};
  const dTimes = Array.isArray(daily.time) ? daily.time : [];
  const dIdx = targetDate && dTimes.includes(targetDate) ? dTimes.indexOf(targetDate) : 0;
  const dMax = Math.round(Number(daily.temperature_2m_max?.[dIdx] ?? 68) || 68);
  const dMin = Math.round(Number(daily.temperature_2m_min?.[dIdx] ?? dMax) || dMax);
  const swing = dMax - dMin;

  const alerts = [];
  if (hasSnow) {
    alerts.push("Snow expected during the day");
  } else if (hasRain) {
    const rainSlots = slots
      .filter((s) => s.condition === "rainy" || s.precip_prob >= 45)
      .map((s) => s.label.toLowerCase());
    alerts.push(rainSlots.length ? `Rain likely (${rainSlots.join(", ")})` : "Rain possible during the day");
  }
  if (hasWind) alerts.push(`Windy up to ${maxWind} mph`);
  if (swing >= 14) alerts.push(`${swing}°F swing — pack a layer`);

  let outfitCondition = baseCondition;
  if (hasSnow) outfitCondition = "snowy";
  else if (hasRain) outfitCondition = "rainy";
  else if (hasWind && (baseCondition === "cloudy" || baseCondition === "sunny")) outfitCondition = "windy";

  return {
    temp_min_f: dMin,
    temp_max_f: dMax,
    temp_min_c: Math.round(((dMin - 32) * 5) / 9),
    temp_max_c: Math.round(((dMax - 32) * 5) / 9),
    max_wind_mph: maxWind,
    slots,
    day_alerts: alerts,
    outfit_condition: outfitCondition,
  };
}

/**
 * Fetch live or forecast weather, hourly slots, peak wind, and day alerts for coordinates via Open-Meteo.
 * @param {number} lat - Latitude coordinate.
 * @param {number} lon - Longitude coordinate.
 * @param {string} [displayName=""] - Optional display label for the location.
 * @param {string} [dateStr=""] - Optional target ISO date string (`YYYY-MM-DD`).
 * @returns {Promise<Record<string, any>>} Normalized weather payload matching Python backend output.
 */
export async function fetchWeatherForCoords(lat, lon, displayName = "", dateStr = "") {
  const cleanDate = String(dateStr || "").trim();
  const wxUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    "&current=temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m" +
    "&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m" +
    "&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code,wind_speed_10m_max" +
    "&forecast_days=16&timezone=auto&temperature_unit=fahrenheit&wind_speed_unit=mph";
  const resp = await fetch(wxUrl, { headers: { "User-Agent": "Tanuki/1.0" } });
  if (!resp.ok) throw new Error("Weather lookup failed.");
  const wxData = await resp.json();

  const daily = wxData.daily || {};
  const times = Array.isArray(daily.time) ? daily.time : [];
  const effectiveDate = cleanDate && times.includes(cleanDate) ? cleanDate : times[0] || "";
  const dayIdx = cleanDate ? times.indexOf(cleanDate) : -1;
  if (dayIdx > 0) {
    const tMax = Number(daily.temperature_2m_max?.[dayIdx] ?? 68);
    const tMin = Number(daily.temperature_2m_min?.[dayIdx] ?? tMax);
    const tempF = Math.round(tMax * 0.65 + tMin * 0.35);
    const windMph = Math.round(Number(daily.wind_speed_10m_max?.[dayIdx] ?? 0));
    const precip = Number(daily.precipitation_sum?.[dayIdx] ?? 0);
    const code = Number(daily.weather_code?.[dayIdx] ?? 0);
    let condition = wmoToCondition(code);
    if ((condition === "cloudy" || condition === "sunny") && windMph >= 16 && tempF < 82) condition = "windy";
    if (precip > 0.15 && condition !== "rainy" && condition !== "snowy") condition = "rainy";
    if (tempF >= 82 && condition === "sunny") condition = "hot";
    const tempC = Math.round(((tempF - 32) * 5) / 9);
    const dayExtra = summarizeDayForecast(wxData, effectiveDate, condition);
    return {
      city: displayName || `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
      date: cleanDate,
      is_forecast: true,
      temp_f: tempF,
      temp_c: tempC,
      feels_like_f: tempF,
      wind_mph: windMph,
      condition,
      summary: `${cleanDate} Forecast: ${tempF}°F (${tempC}°C) · ${condition[0].toUpperCase() + condition.slice(1)} · Wind ${windMph} mph`,
      ...dayExtra,
    };
  }

  const cur = wxData.current || {};
  const tempF = Math.round(Number(cur.temperature_2m ?? 68));
  const feelsF = Math.round(Number(cur.apparent_temperature ?? tempF));
  const windMph = Math.round(Number(cur.wind_speed_10m ?? 0));
  const precip = Number(cur.precipitation ?? 0);
  const code = Number(cur.weather_code ?? 0);

  let condition = wmoToCondition(code);
  if ((condition === "cloudy" || condition === "sunny") && windMph >= 16 && tempF < 82) condition = "windy";
  if (precip > 0.1 && condition !== "rainy" && condition !== "snowy") condition = "rainy";
  if (tempF >= 82 && condition === "sunny") condition = "hot";

  const tempC = Math.round(((tempF - 32) * 5) / 9);
  const dayExtra = summarizeDayForecast(wxData, effectiveDate, condition);
  return {
    city: displayName || `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
    date: cleanDate || "",
    is_forecast: false,
    temp_f: tempF,
    temp_c: tempC,
    feels_like_f: feelsF,
    wind_mph: windMph,
    condition,
    summary: `${tempF}°F (${tempC}°C) · ${condition[0].toUpperCase() + condition.slice(1)} · Wind ${windMph} mph`,
    ...dayExtra,
  };
}

/**
 * Resolve a city name query to coordinates and fetch its weather forecast.
 * @param {string} city - City name query.
 * @param {string} [dateStr=""] - Optional target ISO date string (`YYYY-MM-DD`).
 * @returns {Promise<Record<string, any>>} Normalized weather payload for the resolved city.
 */
export async function fetchWeatherForCity(city, dateStr = "") {
  const clean = String(city || "").trim();
  if (!clean) throw new Error("City name is required.");
  const matches = await searchCities(clean, 1);
  if (!matches.length) throw new Error(`Could not find location '${clean}'.`);
  const loc = matches[0];
  return fetchWeatherForCoords(loc.latitude, loc.longitude, loc.label, dateStr);
}
