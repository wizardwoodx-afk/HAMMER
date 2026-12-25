/**
 * Backend theme registry — mirrors the canonical surfaces defined in
 * `src/renderer/src/app/lib/themes.ts` and `src/renderer/src/app/globals.css`.
 *
 * Single source of truth: no separate 6-palette drift.
 */

export type ThemeMode = 'light' | 'dark'

export interface Swatch {
  name: string
  hex: string
}

export interface ThemeStyle {
  id: string
  label: string
  builtin: boolean
  note: string
  accent: string
  swatches: Swatch[]
  modes: ThemeMode[]
}

export const THEME_IDS = [
  'graphite',
  'paper',
  'amoled',
  'signature',
  'lagoon',
  'dune'
] as const

export type BackendThemeId = (typeof THEME_IDS)[number]

const THEME_META: Record<BackendThemeId, { label: string; light: boolean; accent: string }> = {
  graphite: { label: 'Graphite', light: false, accent: '#0099ff' },
  paper: { label: 'Paper', light: true, accent: '#0099ff' },
  amoled: { label: 'AMOLED', light: false, accent: '#0099ff' },
  signature: { label: 'Signature', light: false, accent: '#eab54f' },
  lagoon: { label: 'Lagoon', light: false, accent: '#41c2d4' },
  dune: { label: 'Dune', light: true, accent: '#b45a2c' }
}

export function styles(): ThemeStyle[] {
  return THEME_IDS.map((id) => {
    const meta = THEME_META[id]
    return {
      id,
      label: meta.label,
      builtin: true,
      note: `${meta.label} surface`,
      accent: meta.accent,
      swatches: [{ name: 'Accent', hex: meta.accent }],
      modes: [meta.light ? 'light' : 'dark']
    }
  })
}

export function isValidThemeId(value: string): value is BackendThemeId {
  return (THEME_IDS as readonly string[]).includes(value)
}
