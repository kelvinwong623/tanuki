/**
 * Theme system for Tanuki Wardrobe (4 curated palettes x Light/Dark + Auto + Soft Neutral Garment Tiles).
 *
 * Pure helpers (`normalizeAppearance`, `resolveEffectiveTheme`) have zero DOM dependencies
 * so they can be imported and tested directly in Node.js ESM.
 */

const STORAGE_KEY = "tanuki_appearance_v1";
const LEGACY_STORAGE_KEY = "atelier_appearance_v1";
const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

export const VALID_MODES = Object.freeze(["light", "dark", "auto"]);
export const VALID_PALETTES = Object.freeze(["classic", "plum", "tokyo", "sage"]);

export const PALETTE_CATALOG = Object.freeze({
  classic: Object.freeze({
    name: "Classic",
    subtitle: "Gallery Light / Soft Charcoal",
    light: Object.freeze({
      bg: "#FFFFFF",
      surface: "#FFFFFF",
      well: "#F4F4F4",
      ink: "#111111",
      muted: "#555555",
      border: "#E5E5E5",
      accent: "#C0392B",
    }),
    dark: Object.freeze({
      bg: "#1F2126",
      surface: "#272A30",
      well: "#32363F",
      ink: "#F2F0EC",
      muted: "#A8ACB6",
      border: "#3D414C",
      accent: "#E06B55",
    }),
  }),
  plum: Object.freeze({
    name: "Twilight Plum",
    subtitle: "Soft Lavender / Purple Slate",
    light: Object.freeze({
      bg: "#FAF8FF",
      surface: "#FFFFFF",
      well: "#F0ECF8",
      ink: "#1E1930",
      muted: "#5B5175",
      border: "#E1D9F0",
      accent: "#7C3AED",
    }),
    dark: Object.freeze({
      bg: "#211D30",
      surface: "#2B2540",
      well: "#37304F",
      ink: "#F5F2FF",
      muted: "#B8AED4",
      border: "#494068",
      accent: "#A78BFA",
    }),
  }),
  tokyo: Object.freeze({
    name: "Tokyo Skyline",
    subtitle: "Mist Day / Shibuya Dusk",
    light: Object.freeze({
      bg: "#F7F9FC",
      surface: "#FFFFFF",
      well: "#EDF1F7",
      ink: "#151E30",
      muted: "#4E5D78",
      border: "#D7DFEB",
      accent: "#E15342",
    }),
    dark: Object.freeze({
      bg: "#192033",
      surface: "#222C45",
      well: "#2E3A59",
      ink: "#F0F4FA",
      muted: "#9FB0CC",
      border: "#3D4C70",
      accent: "#7CC6FE",
    }),
  }),
  sage: Object.freeze({
    name: "Kyoto Sage",
    subtitle: "Paper Mist / Calm Moss",
    light: Object.freeze({
      bg: "#F7F9F7",
      surface: "#FFFFFF",
      well: "#EDF1ED",
      ink: "#16201B",
      muted: "#4E5E55",
      border: "#D8E0D9",
      accent: "#2F6F56",
    }),
    dark: Object.freeze({
      bg: "#1C2421",
      surface: "#232E2A",
      well: "#2D3A35",
      ink: "#EEF3F0",
      muted: "#A4B6AC",
      border: "#3C4C46",
      accent: "#84B899",
    }),
  }),
});

function sanitizeToken(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function getSystemPrefersDark() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return Boolean(window.matchMedia(DARK_MEDIA_QUERY)?.matches);
  } catch {
    return false;
  }
}

export function normalizeAppearance(prefs = {}) {
  const safe = prefs && typeof prefs === "object" ? prefs : {};

  const rawMode = sanitizeToken(safe.mode);
  const mappedMode = rawMode === "system" ? "auto" : rawMode;
  const mode = VALID_MODES.includes(mappedMode) ? mappedMode : "light";

  const rawPalette = sanitizeToken(safe.palette);
  const palette = VALID_PALETTES.includes(rawPalette) ? rawPalette : "classic";

  const rawLightPalette = sanitizeToken(safe.lightPalette);
  const lightPalette = VALID_PALETTES.includes(rawLightPalette) ? rawLightPalette : palette;

  const rawDarkPalette = sanitizeToken(safe.darkPalette);
  const darkPalette = VALID_PALETTES.includes(rawDarkPalette) ? rawDarkPalette : palette;

  const lightWells = Boolean(safe.lightWells);

  return { mode, palette, lightPalette, darkPalette, lightWells };
}

export function resolveEffectiveTheme(prefs = {}, systemPrefersDark = false) {
  const normalized = normalizeAppearance(prefs);
  const theme =
    normalized.mode === "auto" ? (systemPrefersDark ? "dark" : "light") : normalized.mode;
  const palette = theme === "dark" ? normalized.darkPalette : normalized.lightPalette;

  return {
    mode: normalized.mode,
    theme,
    palette,
    lightPalette: normalized.lightPalette,
    darkPalette: normalized.darkPalette,
    lightWells: normalized.lightWells,
  };
}

export function loadSavedAppearance() {
  try {
    if (typeof localStorage === "undefined") {
      return normalizeAppearance({});
    }
    const raw = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) {
      return normalizeAppearance({});
    }
    const parsed = JSON.parse(raw);
    return normalizeAppearance(parsed);
  } catch {
    return normalizeAppearance({});
  }
}

export function applyAppearance(prefs = {}) {
  const normalized = normalizeAppearance(prefs);
  const resolved = resolveEffectiveTheme(normalized, getSystemPrefersDark());

  if (typeof document !== "undefined" && document.documentElement?.dataset) {
    document.documentElement.dataset.theme = resolved.theme;
    document.documentElement.dataset.palette = resolved.palette;
    document.documentElement.dataset.lightWells = String(resolved.lightWells);
  }

  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
    }
  } catch {
    // Ignore storage errors (private mode, quota, SSR/Node).
  }

  return resolved;
}

export function watchSystemTheme(callback) {
  if (
    typeof callback !== "function" ||
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return () => {};
  }

  let mediaQuery;
  try {
    mediaQuery = window.matchMedia(DARK_MEDIA_QUERY);
  } catch {
    return () => {};
  }
  if (!mediaQuery) {
    return () => {};
  }

  const handler = (event) => {
    callback(Boolean(event?.matches));
  };

  if (typeof mediaQuery.addEventListener === "function") {
    mediaQuery.addEventListener("change", handler);
    return () => {
      mediaQuery.removeEventListener("change", handler);
    };
  }

  if (typeof mediaQuery.addListener === "function") {
    mediaQuery.addListener(handler);
    return () => {
      mediaQuery.removeListener(handler);
    };
  }

  return () => {};
}
