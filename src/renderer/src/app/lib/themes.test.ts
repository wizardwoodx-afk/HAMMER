import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { THEMES } from './themes'
import { THEME_IDS as BACKEND_THEME_IDS } from '../../../../main/backend/themes'

const GLOBALS_CSS = readFileSync(
  resolve(process.cwd(), 'src/renderer/src/app/globals.css'),
  'utf8'
)

interface ThemeVars {
  [key: string]: string
}

function parseThemeBlocks(css: string): Map<string, ThemeVars> {
  // a theme block is either the base calibration or its bright radiance overlay:
  // [data-theme="x"] { ... }  /  [data-theme="x"][data-radiance="bright"] { ... }
  // the overlay only redeclares what it changes, so it is merged over its base.
  const raw: Array<[string, string | undefined, ThemeVars]> = []
  const re = /\[data-theme=["']([^"']+)["']\](?:\[data-radiance=["']([^"']+)["']\])?\s*\{([^}]+)\}/g
  for (const match of css.matchAll(re)) {
    const vars: ThemeVars = {}
    for (const decl of match[3].matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g)) {
      vars[decl[1].trim()] = decl[2].trim()
    }
    raw.push([match[1], match[2], vars])
  }
  const map = new Map<string, ThemeVars>()
  for (const [id, radiance, vars] of raw) {
    if (!radiance) map.set(id, vars)
  }
  for (const [id, radiance, vars] of raw) {
    if (radiance) map.set(`${id}@${radiance}`, { ...map.get(id), ...vars })
  }
  return map
}

function parseOklch(value: string): [number, number, number] {
  const m = value.match(/oklch\(\s*([0-9.]+)(%?)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.%]+))?\s*\)/i)
  if (!m) throw new Error(`Unsupported color format in theme token: "${value}"`)
  const L = m[2] === '%' ? parseFloat(m[1]) / 100 : parseFloat(m[1])
  const C = parseFloat(m[3])
  const H = parseFloat(m[4])
  return [L, C, H]
}

function oklchToLinearRgb(L: number, C: number, H: number): [number, number, number] {
  const hRad = (H * Math.PI) / 180
  const a = C * Math.cos(hRad)
  const b = C * Math.sin(hRad)

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b

  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_

  const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s

  return [
    Math.min(1, Math.max(0, r)),
    Math.min(1, Math.max(0, g)),
    Math.min(1, Math.max(0, bl))
  ]
}

function relativeLuminance(color: string): number {
  const [L, C, H] = parseOklch(color)
  const [r, g, b] = oklchToLinearRgb(L, C, H)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

describe('theme registry & contrast parity', () => {
  const cssThemes = parseThemeBlocks(GLOBALS_CSS)
  const uiThemeIds = THEMES.map((t) => t.id)

  it('has 1:1 parity between app/lib/themes.ts, globals.css, and backend/themes.ts', () => {
    const cssIds = Array.from(cssThemes.keys()).filter((id) => !id.includes('@'))
    expect(cssIds.sort()).toEqual([...uiThemeIds].sort())
    expect([...BACKEND_THEME_IDS].sort()).toEqual([...uiThemeIds].sort())
  })

  it('meets WCAG AA 4.5:1 contrast floors for ink, muted, sidebar, and on-accent', () => {
    const failures: string[] = []
    for (const theme of THEMES) {
      const vars = cssThemes.get(theme.id)
      if (!vars) {
        failures.push(`${theme.id}: missing CSS block`)
        continue
      }
      const bg = vars['--background']
      const fg = vars['--foreground']
      const muted = vars['--muted-foreground']
      const sidebar = vars['--sidebar']
      const sidebarFg = vars['--sidebar-foreground']
      const primary = vars['--primary']
      const primaryFg = vars['--primary-foreground']

      const checks: Array<[string, string, string]> = [
        ['ink on canvas', fg, bg],
        ['muted on canvas', muted, bg],
        ['muted on sidebar', muted, sidebar],
        ['sidebar-ink on sidebar', sidebarFg, sidebar],
        ['on-accent/primary', primaryFg, primary]
      ]

      for (const [label, c1, c2] of checks) {
        const ratio = contrastRatio(c1, c2)
        if (ratio < 4.5) {
          failures.push(`${theme.id} (${label}): ${ratio.toFixed(2)}:1 < 4.5:1 (${c1} on ${c2})`)
        }
      }
    }
    expect(failures).toEqual([])
  })
})

/* ============================================================================
   CONTRAST FLOORS (WCAG 2.2 AA, non-text 3:1)
   ----------------------------------------------------------------------------
   The fixes live as token-level rules in globals.css; these tests re-derive
   their numbers per theme so token drift cannot silently drop a theme below
   the floor again.
   ========================================================================= */

function oklchToOklab(color: string): [number, number, number] {
  const [L, C, H] = parseOklch(color)
  const rad = (H * Math.PI) / 180
  return [L, C * Math.cos(rad), C * Math.sin(rad)]
}

function oklabToLinearRgb([L, a, b]: [number, number, number]): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b
  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_
  return [
    Math.min(1, Math.max(0, +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
    Math.min(1, Math.max(0, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
    Math.min(1, Math.max(0, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s))
  ]
}

/** Relative luminance of `pct` of `fg` mixed into `bg` (oklab, like color-mix). */
function mixLuminance(fg: string, bg: string, pct: number): number {
  const f = oklchToOklab(fg)
  const b = oklchToOklab(bg)
  const mixed = f.map((v, i) => pct * v + (1 - pct) * b[i]) as [number, number, number]
  const [r, g, bl] = oklabToLinearRgb(mixed)
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl
}

function ratioOf(l1: number, l2: number): number {
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

/** The percentage inside a token's color-mix floor rule in globals.css.
    Only a rule AFTER the last theme block counts: a theme-level color-mix
    must never satisfy this test on the floor's behalf. */
function mixPercent(token: string, from: string, to: string): number {
  const re = new RegExp(
    `${token}:\\s*color-mix\\(\\s*in oklab,\\s*var\\(${from}\\)\\s*([\\d.]+)%,\\s*var\\(${to}\\)\\s*\\)`,
    'g'
  )
  const matches = [...GLOBALS_CSS.matchAll(re)]
  const last = matches[matches.length - 1]
  if (!last || last.index < GLOBALS_CSS.lastIndexOf('[data-theme="')) {
    throw new Error(`${token} contrast floor missing from globals.css`)
  }
  return Number(last[1]) / 100
}

describe('contrast floors', () => {
  const cssThemes = parseThemeBlocks(GLOBALS_CSS)

  it('keeps control boundaries (--input) at 3:1 in every theme and radiance calibration', () => {
    const pct = mixPercent('--input', '--foreground', '--background')
    const failures: string[] = []
    for (const [id, vars] of cssThemes) {
      for (const surface of ['--background', '--card', '--sidebar']) {
        if (!vars[surface]) continue
        const ratio = ratioOf(
          mixLuminance(vars['--foreground'], vars['--background'], pct),
          relativeLuminance(vars[surface])
        )
        if (ratio < 3) failures.push(`${id}: --input on ${surface} = ${ratio.toFixed(2)}:1`)
      }
    }
    expect(failures).toEqual([])
  })

  it('keeps the focus ring (--focus-ring) at 3:1 in every theme and radiance calibration', () => {
    const pct = mixPercent('--focus-ring', '--ring', '--foreground')
    const failures: string[] = []
    for (const [id, vars] of cssThemes) {
      for (const surface of ['--background', '--card', '--sidebar']) {
        if (!vars[surface]) continue
        const ratio = ratioOf(
          mixLuminance(vars['--ring'], vars['--foreground'], pct),
          relativeLuminance(vars[surface])
        )
        if (ratio < 3) failures.push(`${id}: --focus-ring on ${surface} = ${ratio.toFixed(2)}:1`)
      }
    }
    expect(failures).toEqual([])
  })

  it('keeps focus-triggered border indicators at 3:1 in every theme', () => {
    const pseudo: Record<string, string> = {
      focus: ':focus',
      'focus-visible': ':focus-visible',
      'focus-within': ':focus-within',
      'has-[:focus-visible]': ':has(:focus-visible)'
    }
    // variant:border-ring/<alpha> in every app source file
    const usageRe = /(focus|focus-visible|focus-within|has-\[:focus-visible\]):border-ring\/(\d+)/g
    const usages = new Map<string, string>() // class -> variant
    const unhandled: string[] = []
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const text = readFileSync(full, 'utf8')
          for (const match of text.matchAll(usageRe)) {
            const before = text[match.index - 1] ?? ''
            const cls = `${match[1]}:border-ring/${match[2]}`
            // combined variants (dark:focus-visible:...) would need their own selector shape
            if (before === ':' || before === '-') {
              unhandled.push(cls)
              continue
            }
            usages.set(cls, match[1])
          }
        }
      }
    }
    walk(resolve(process.cwd(), 'src/renderer/src/app'))
    expect(usages.size).toBeGreaterThan(0)

    /* every focus-triggered border alpha is re-pointed at the token by the
       one rule in globals.css (a 40-60% wash as a 1px border cannot reach 3:1) */
    const anchor = '.focus\\:border-ring\\/40:focus'
    const start = GLOBALS_CSS.indexOf(anchor)
    expect(start).toBeGreaterThan(-1)
    const block = GLOBALS_CSS.slice(start, GLOBALS_CSS.indexOf('}', GLOBALS_CSS.indexOf('{', start)) + 1)
    expect(block).toContain('border-color: var(--focus-ring)')
    const missing: string[] = []
    for (const [cls, variant] of usages) {
      const escaped = cls.replace(/[:/[\](),]/g, (c) => `\\${c}`)
      if (!block.includes(`.${escaped}${pseudo[variant]}`)) missing.push(cls)
    }
    expect(missing).toEqual([])
    expect(unhandled).toEqual([])

    /* and the routed token clears the non-text floor in every theme */
    const pct = mixPercent('--focus-ring', '--ring', '--foreground')
    const failures: string[] = []
    for (const [id, vars] of cssThemes) {
      for (const surface of ['--background', '--card', '--sidebar']) {
        if (!vars[surface]) continue
        const ratio = ratioOf(
          mixLuminance(vars['--ring'], vars['--foreground'], pct),
          relativeLuminance(vars[surface])
        )
        if (ratio < 3) failures.push(`${id}: border focus on ${surface} = ${ratio.toFixed(2)}:1`)
      }
    }
    expect(failures).toEqual([])
  })

  it('collapses the sub-AA muted and ring opacity steps at the utility level', () => {
    for (const alpha of ['85', '80', '75', '70']) {
      expect(GLOBALS_CSS).toContain(`.text-muted-foreground\\/${alpha}`)
    }
    expect(GLOBALS_CSS).toContain('.focus-visible\\:ring-ring\\/30:focus-visible')
    expect(GLOBALS_CSS).toContain('.focus-visible\\:ring-ring\\/50:focus-visible')
  })

  it('upgrades EVERY focus-triggered ring alpha used in the UI, not just the common ones', () => {
    const FOCUS_VARIANTS = ['focus', 'focus-visible', 'focus-within', 'has-[:focus-visible]'] as const
    const pseudo: Record<string, string> = {
      focus: ':focus',
      'focus-visible': ':focus-visible',
      'focus-within': ':focus-within',
      'has-[:focus-visible]': ':has(:focus-visible)'
    }
    // variant:<ring token>/<alpha> in every app source file (components included)
    const usageRe =
      /(focus|focus-visible|focus-within|has-\[:focus-visible\]):(ring-ring|ring-\[var\(--ring\)\])\/(\d+)/g
    const usages = new Map<string, string>() // class -> variant
    const unhandled: string[] = []
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const text = readFileSync(full, 'utf8')
          for (const match of text.matchAll(usageRe)) {
            const before = text[match.index - 1] ?? ''
            const cls = `${match[1]}:${match[2]}/${match[3]}`
            // combined variants (dark:focus-visible:...) and group-/peer- forms
            // would need their own selector shape in the floor: fail, don't skip
            if (before === ':' || before === '-') {
              unhandled.push(cls)
              continue
            }
            usages.set(cls, match[1])
          }
        }
      }
    }
    walk(resolve(process.cwd(), 'src/renderer/src/app'))
    expect(usages.size).toBeGreaterThan(0)

    const missing: string[] = []
    for (const [cls, variant] of usages) {
      expect(FOCUS_VARIANTS).toContain(variant)
      const escaped = cls.replace(/[:/[\](),]/g, (c) => `\\${c}`)
      if (!GLOBALS_CSS.includes(`.${escaped}${pseudo[variant]}`)) missing.push(cls)
    }
    expect(missing).toEqual([])
    expect(unhandled).toEqual([])
    // exactly one mapping exists, and it is the --focus-ring floor
    expect(GLOBALS_CSS.split('--tw-ring-color: var(--focus-ring)').length - 1).toBe(1)
  })

  it('keeps the contrast floor after every theme block so it wins the cascade', () => {
    const lastTheme = GLOBALS_CSS.lastIndexOf('[data-theme="')
    expect(lastTheme).toBeGreaterThan(-1)
    expect(GLOBALS_CSS.indexOf('--input: color-mix')).toBeGreaterThan(lastTheme)
    expect(GLOBALS_CSS.indexOf('--focus-ring: color-mix')).toBeGreaterThan(lastTheme)
  })

  it('applies the floor to every theme selector shape', () => {
    const i = GLOBALS_CSS.indexOf('--input: color-mix')
    const open = GLOBALS_CSS.lastIndexOf('{', i)
    const selectors = GLOBALS_CSS.slice(GLOBALS_CSS.lastIndexOf('}', open) + 1, open)
    // the base calibration, the bright radiance overlay (same 0,2,0 specificity
    // as its theme block), and the unthemed root all resolve the floor
    expect(selectors).toContain('[data-theme]')
    expect(selectors).toContain('[data-theme][data-radiance]')
    expect(selectors).toContain(':root:not([data-theme])')
  })
})
