/**
 * SelfImpulse — Dynamic Island theme bridge.
 *
 * The island is device-authentic (its chrome is always pure black —
 * that is the hardware), but its *accents* can follow the app theme
 * so an enterprise island running on velvet-bordeaux tints its
 * progress and success states with the theme's own colors.
 *
 * The bridge maps each theme's tokens onto the island's accent
 * vocabulary (green/red/orange/blue/yellow/teal/indigo) while the
 * chrome tokens stay Apple-fixed. A theme may also elect the
 * "authentic" map (all Apple colors) — the default.
 */

import { ISLAND_COLORS } from './morph'
import type { ThemeTokens } from '../../design/types'

/** The island's accentable surface (everything but chrome/ink). */
export interface IslandAccentMap {
  /** Success / go / connected. */
  green: string
  /** Destructive / recording / decline. */
  red: string
  /** Warning / pending / muted. */
  orange: string
  /** Informational / selected / links. */
  blue: string
  /** Charging / highlighted value. */
  yellow: string
  /** Navigation accents. */
  teal: string
  /** Focus modes. */
  indigo: string
}

/** The full island color surface after theming. */
export interface IslandThemeSurface {
  /** The accent vocabulary (theme-following). */
  accents: IslandAccentMap
  /** The chrome tokens (always Apple-fixed — black chrome, white ink). */
  chrome: {
    background: string
    ink: string
    inkSecondary: string
    inkTertiary: string
    hairline: string
    track: string
  }
}

/** The authentic (Apple) accent map — what the island ships with. */
export const AUTHENTIC_ACCENTS: Readonly<IslandAccentMap> = {
  green: ISLAND_COLORS.green,
  red: ISLAND_COLORS.red,
  orange: ISLAND_COLORS.orange,
  blue: ISLAND_COLORS.blue,
  yellow: ISLAND_COLORS.yellow,
  teal: ISLAND_COLORS.teal,
  indigo: ISLAND_COLORS.indigo
}

/** The fixed chrome — never themed (hardware is not a theme). */
export const FIXED_CHROME: Readonly<IslandThemeSurface['chrome']> = {
  background: ISLAND_COLORS.chrome,
  ink: ISLAND_COLORS.ink,
  inkSecondary: ISLAND_COLORS.inkSecondary,
  inkTertiary: ISLAND_COLORS.inkTertiary,
  hairline: ISLAND_COLORS.hairline,
  track: ISLAND_COLORS.track
}

/**
 * Derive the island accent surface from a theme. The mapping rules:
 *
 *   green  ← status success
 *   red    ← status danger
 *   orange ← status warning
 *   blue   ← accent
 *   yellow ← status warning brightened (charging reads best warm)
 *   teal   ← accent softened (navigation follows the accent family)
 *   indigo ← accent deepened (focus reads as accent-adjacent)
 *
 * The derivation is deterministic pure math on the theme tokens; a
 * theme without usable tokens falls back to authentic.
 */
export function accentsFromTheme(theme: ThemeTokens): IslandAccentMap {
  const color = theme.color
  const status = theme.status
  if (color === undefined || status === undefined) {
    return { ...AUTHENTIC_ACCENTS }
  }
  return {
    green: status.success.base,
    red: status.danger.base,
    orange: status.warning.base,
    blue: color.accent,
    yellow: brighten(status.warning.base, 0.18),
    teal: soften(color.accent, 0.25),
    indigo: deepen(color.accent, 0.2)
  }
}

/** The authentic surface (Apple colors, fixed chrome). */
export const AUTHENTIC_SURFACE: Readonly<IslandThemeSurface> = {
  accents: { ...AUTHENTIC_ACCENTS },
  chrome: { ...FIXED_CHROME }
}

/** Build a themed surface from a theme, or fall back to authentic. */
export function surfaceForTheme(theme: ThemeTokens | undefined | null): IslandThemeSurface {
  if (theme === undefined || theme === null) {
    return { accents: { ...AUTHENTIC_ACCENTS }, chrome: { ...FIXED_CHROME } }
  }
  return {
    accents: accentsFromTheme(theme),
    chrome: { ...FIXED_CHROME }
  }
}

/* ------------------------------------------------------- color math ---- */

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n
}

/** Parse a hex (3/6/8) to rgb 0..255; null when unparseable. */
export function hexToRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '')
  const short = clean.length === 3
  const full = clean.length === 6 || clean.length === 8
  if (!short && !full) return null
  const digits = short ? clean.split('').map((c): string => c + c).join('') : clean
  const r = parseInt(digits.slice(0, 2), 16)
  const g = parseInt(digits.slice(2, 4), 16)
  const b = parseInt(digits.slice(4, 6), 16)
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null
  return [r, g, b]
}

/** rgb → hex string. */
export function rgbToHex(r: number, g: number, b: number): string {
  const to = (v: number): string => Math.round(clamp01(v / 255) * 255).toString(16).padStart(2, '0')
  return `#${to(r)}${to(g)}${to(b)}`
}

/** Mix toward white by amount (0..1). */
export function brighten(hex: string, amount: number): string {
  const rgb = hexToRgb(hex)
  if (rgb === null) return hex
  const [r, g, b] = rgb
  return rgbToHex(
    r + (255 - r) * amount,
    g + (255 - g) * amount,
    b + (255 - b) * amount
  )
}

/** Mix toward black by amount (0..1). */
export function deepen(hex: string, amount: number): string {
  const rgb = hexToRgb(hex)
  if (rgb === null) return hex
  const [r, g, b] = rgb
  return rgbToHex(r * (1 - amount), g * (1 - amount), b * (1 - amount))
}

/** Mix toward the chrome background (a "soften" that stays island-legal). */
export function soften(hex: string, amount: number): string {
  const rgb = hexToRgb(hex)
  if (rgb === null) return hex
  const target = hexToRgb(FIXED_CHROME.background)
  if (target === null) return hex
  const [r, g, b] = rgb
  const [tr, tg, tb] = target
  const a = clamp01(amount)
  return rgbToHex(r + (tr - r) * a, g + (tg - g) * a, b + (tb - b) * a)
}

/**
 * Resolve an accent for a kind's payload under a theme — the hook
 * renderers consult when the island runs themed. Falls back to the
 * renderer's own authentic accent when no theme surface is given.
 */
export function themedAccent(
  kind: string,
  authentic: string,
  surface: IslandThemeSurface | null
): string {
  if (surface === null) return authentic
  switch (kind) {
    case 'call':
    case 'shareplay':
      return surface.accents.green
    case 'recording':
    case 'voice-memo':
      return surface.accents.red
    case 'weather':
      return surface.accents.orange
    case 'faceid':
    case 'flight':
      return surface.accents.blue
    case 'charging':
      return surface.accents.yellow
    case 'maps':
      return surface.accents.teal
    case 'focus':
      return surface.accents.indigo
    default:
      return authentic
  }
}

/** Read the theme tokens' shape defensively (the bridge is a boundary). */
export function readThemeStatus(theme: unknown): { success: string; warning: string; danger: string } | null {
  if (typeof theme !== 'object' || theme === null) return null
  const t = theme as { status?: Record<string, unknown> }
  if (typeof t.status !== 'object' || t.status === null) return null
  const readColor = (token: unknown): string | null => {
    if (typeof token === 'string') return token
    if (typeof token === 'object' && token !== null && typeof (token as { base?: unknown }).base === 'string') {
      return (token as { base: string }).base
    }
    return null
  }
  const success = readColor(t.status.success)
  const warning = readColor(t.status.warning)
  const danger = readColor(t.status.danger)
  if (success === null || warning === null || danger === null) return null
  return { success, warning, danger }
}
