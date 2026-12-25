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

function wmoToCondition(code) {
  if (code === 0 || code === 1) return "sunny";
  if ([2, 3, 45, 48].includes(code)) return "cloudy";
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99].includes(code)) return "rainy";
  if ([71, 73, 75, 77, 85, 86].includes(code)) return "snowy";
  return "cloudy";
}

export async function fetchWeatherForCoords(lat, lon, displayName = "", dateStr = "") {
  const cleanDate = String(dateStr || "").trim();
  const wxUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    "&current=temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m" +
    "&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code,wind_speed_10m_max" +
    "&forecast_days=16&timezone=auto&temperature_unit=fahrenheit&wind_speed_unit=mph";
  const resp = await fetch(wxUrl, { headers: { "User-Agent": "Tanuki/1.0" } });
  if (!resp.ok) throw new Error("Weather lookup failed.");
  const wxData = await resp.json();

  const daily = wxData.daily || {};
  const dayIdx = cleanDate && Array.isArray(daily.time) ? daily.time.indexOf(cleanDate) : -1;
  if (dayIdx > 0) {
    const tMax = Number(daily.temperature_2m_max?.[dayIdx] ?? 68);
    const tMin = Number(daily.temperature_2m_min?.[dayIdx] ?? tMax);
    const tempF = Math.round(tMax * 0.65 + tMin * 0.35);
    const windMph = Math.round(Number(daily.wind_speed_10m_max?.[dayIdx] ?? 0));
    const precip = Number(daily.precipitation_sum?.[dayIdx] ?? 0);
    const code = Number(daily.weather_code?.[dayIdx] ?? 0);
    let condition = wmoToCondition(code);
    if (condition === "cloudy" && windMph >= 16) condition = "windy";
    if (precip > 0.15 && condition !== "rainy" && condition !== "snowy") condition = "rainy";
    if (tempF >= 82 && condition === "sunny") condition = "hot";
    const tempC = Math.round(((tempF - 32) * 5) / 9);
    return {
      city: displayName || `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
      date: cleanDate,
      is_forecast: true,
      temp_f: tempF,
      temp_c: tempC,
      feels_like_f: tempF,
      wind_mph: windMph,
      condition,
      summary: `${cleanDate} Forecast: ${tempF}°F (${tempC}°C) · ${condition[0].toUpperCase() + condition.slice(1)}`,
    };
  }

  const cur = wxData.current || {};
  const tempF = Math.round(Number(cur.temperature_2m ?? 68));
  const feelsF = Math.round(Number(cur.apparent_temperature ?? tempF));
  const windMph = Math.round(Number(cur.wind_speed_10m ?? 0));
  const precip = Number(cur.precipitation ?? 0);
  const code = Number(cur.weather_code ?? 0);

  let condition = wmoToCondition(code);
  if (condition === "cloudy" && windMph >= 16) condition = "windy";
  if (precip > 0.1 && condition !== "rainy" && condition !== "snowy") condition = "rainy";
  if (tempF >= 82 && condition === "sunny") condition = "hot";

  const tempC = Math.round(((tempF - 32) * 5) / 9);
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
  };
}

export async function fetchWeatherForCity(city, dateStr = "") {
  const clean = String(city || "").trim();
  if (!clean) throw new Error("City name is required.");
  const matches = await searchCities(clean, 1);
  if (!matches.length) throw new Error(`Could not find location '${clean}'.`);
  const loc = matches[0];
  return fetchWeatherForCoords(loc.latitude, loc.longitude, loc.label, dateStr);
}
