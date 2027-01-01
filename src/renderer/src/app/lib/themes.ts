import type { ThemeId } from "@/lib/types";

/* re-exported for palette doors that import the id type from the registry */
export type { ThemeId };

/* ============================================================================
   SELFIMPULSE \u2014 Theme registry
   ----------------------------------------------------------------------------
   Six themes, one geometry. Graphite and Paper are the working pair; AMOLED
   is pure black with every surface stepped in visible white percentages;
   Signature is the brand colourway (the sigil\u2019s plum depths, its gold
   spark); Lagoon is the teal trust-and-calm dark; Dune is warm sand light.
   Twenty-two earlier glazes were retired in round thirteen \u2014 six is enough
   to get lost in none of them. Every entry carries its own swatch strip
   (bg, surface, accent, ink) so pickers can paint honest previews without
   loading a theme. A stored id from a retired theme falls back to the
   default in the store \u2014 nobody\u2019s screen breaks.
   ========================================================================= */

export interface ThemeEntry {
  id: ThemeId;
  name: string;
  label: string;
  description: string;
  swatches: { bg: string; surface: string; accent: string; fg: string };
  light: boolean;
  /** one-word mood — shown as the picker's hover caption */
  mood: string;
  /** family label used by the picker's grouping */
  family: "dark" | "light";
}

export const THEMES: ThemeEntry[] = [
  {
    id: "graphite",
    name: "Graphite",
    label: "Layered charcoal",
    description: "Charcoal layers \u00b7 white light",
    swatches: { bg: "#191a1a", surface: "#212222", accent: "#ebecec", fg: "#f0f0f0" },
    light: false,
    mood: "Default",
    family: "dark",
  },
  {
    id: "paper",
    name: "Paper",
    label: "Ink on paper",
    description: "White canvas \u00b7 ink \u00b7 blue",
    swatches: { bg: "#ffffff", surface: "#f4f4f4", accent: "#0099ff", fg: "#1f1f1f" },
    light: true,
    mood: "Daylight",
    family: "light",
  },
  {
    id: "amoled",
    name: "AMOLED",
    label: "Pure black OLED",
    description: "Pure #000000 \u00b7 stepped surfaces",
    swatches: { bg: "#000000", surface: "#0d0d0d", accent: "#0099ff", fg: "#ffffff" },
    light: false,
    mood: "Pure black",
    family: "dark",
  },
  {
    id: "signature",
    name: "Signature",
    label: "Plum and gold",
    description: "Deep plum \u00b7 porcelain \u00b7 gold",
    swatches: { bg: "#201228", surface: "#2c1a3c", accent: "#eab54f", fg: "#f5eef8" },
    light: false,
    mood: "Brand",
    family: "dark",
  },
  {
    id: "lagoon",
    name: "Lagoon",
    label: "Deep teal water",
    description: "Deep teal \u00b7 foam ink \u00b7 calm",
    swatches: { bg: "#0b1e26", surface: "#14303c", accent: "#41c2d4", fg: "#e8f4f6" },
    light: false,
    mood: "Calm",
    family: "dark",
  },
  {
    id: "dune",
    name: "Dune",
    label: "Warm sand light",
    description: "Ivory sand \u00b7 umber \u00b7 terracotta",
    swatches: { bg: "#f7f1e3", surface: "#f1e7d2", accent: "#b45a2c", fg: "#3a2c1e" },
    light: true,
    mood: "Unhurried",
    family: "light",
  },
  {
    id: "black-satin",
    name: "Black Satin",
    label: "Brushed dark satin",
    description: "Obsidian \u00b7 graphite \u00b7 silver",
    swatches: { bg: "#030304", surface: "#1f2029", accent: "#8e9097", fg: "#f2f3f5" },
    light: false,
    mood: "Satin",
    family: "dark",
  },
  {
    id: "riptide",
    name: "Riptide",
    label: "Electric ocean",
    description: "Deep navy \u00b7 tide blue \u00b7 mist",
    swatches: { bg: "#080d14", surface: "#1a5cac", accent: "#3ea3e1", fg: "#d8f5f3" },
    light: false,
    mood: "Current",
    family: "dark",
  },
  {
    id: "blue-crossing",
    name: "Blue Crossing",
    label: "Cosmic cobalt",
    description: "Night sky \u00b7 cobalt \u00b7 ice",
    swatches: { bg: "#0a0b0f", surface: "#133495", accent: "#4577d2", fg: "#d7ecf4" },
    light: false,
    mood: "Horizon",
    family: "dark",
  },
  {
    id: "venom",
    name: "Venom",
    label: "Obsidian emerald",
    description: "Deep forest \u00b7 emerald \u00b7 spark",
    swatches: { bg: "#010806", surface: "#0d6236", accent: "#5bee79", fg: "#e7f8dd" },
    light: false,
    mood: "Signal",
    family: "dark",
  },
  {
    id: "ultra-silk",
    name: "Ultra Silk",
    label: "Velvet orchid",
    description: "Deep plum \u00b7 silk violet \u00b7 lilac",
    swatches: { bg: "#260435", surface: "#4b0b6b", accent: "#c169ce", fg: "#f4ecfc" },
    light: false,
    mood: "Velvet",
    family: "dark",
  },
  {
    id: "rose-flare",
    name: "Rose Flare",
    label: "Petal prism",
    description: "Warm chalk \u00b7 rose \u00b7 violet",
    swatches: { bg: "#f7f2f2", surface: "#f6a2c2", accent: "#7846d2", fg: "#2a1b3d" },
    light: true,
    mood: "Vivid",
    family: "light",
  },
  {
    id: "pearl",
    name: "Pearl",
    label: "Soft shell light",
    description: "Alabaster \u00b7 mauve \u00b7 iris",
    swatches: { bg: "#efeaeb", surface: "#ddb3d5", accent: "#7c5273", fg: "#2d1f2b" },
    light: true,
    mood: "Soft",
    family: "light",
  },
  {
    id: "light-river",
    name: "Light River",
    label: "Forest mist light",
    description: "Pale sky \u00b7 moss \u00b7 river blue",
    swatches: { bg: "#e5f1f9", surface: "#d5e7dc", accent: "#3f6f36", fg: "#193924" },
    light: true,
    mood: "Fresh",
    family: "light",
  },
];

/** The ids that paint light — every other theme is a member of the dark family. */
export const LIGHT_THEME_IDS: ThemeId[] = THEMES.filter((t) => t.light).map((t) => t.id);

/** Is this theme one of the light surfaces? */
export function isLightTheme(id: ThemeId): boolean {
  return LIGHT_THEME_IDS.includes(id);
}

/** The canonical working pair (dark, light) — the classic step. The quick
    toggle itself now walks the whole registry (see nextTheme); the pair
    stays exported for pair-flipping callers. */
export const TOGGLE_PAIR: [ThemeId, ThemeId] = ["graphite", "paper"];

export const DEFAULT_THEME: ThemeId = "graphite";

export const THEME_STORAGE_KEY = "selfimpulse.theme";

export function isThemeId(value: string | null | undefined): value is ThemeId {
  return THEMES.some((t) => t.id === value);
}

/** The next theme in the registry — the cycle picker's step. */
export function nextTheme(current: ThemeId): ThemeId {
  const i = THEMES.findIndex((t) => t.id === current);
  if (i === -1) return DEFAULT_THEME;
  return THEMES[(i + 1) % THEMES.length]!.id;
}

export function getTheme(id: ThemeId): ThemeEntry {
  return THEMES.find((t) => t.id === id) ?? THEMES[0]!;
}
