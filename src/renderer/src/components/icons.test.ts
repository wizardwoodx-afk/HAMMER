import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  ICONS,
  ICON_SIZES,
  ICON_STROKE_PX,
  STATEFUL_ICON_NAMES,
  Icon,
  iconStrokeWidth,
  type IconName,
  type IconSize,
  type StatefulIconName
} from '../app/components/ui/icons'

const render = (name: IconName, options: { size?: IconSize; active?: boolean } = {}): string =>
  renderToStaticMarkup(createElement(Icon, { name, ...options }))

const attr = (markup: string, attribute: string): string =>
  markup.match(new RegExp(`${attribute}="([^"]*)"`))?.[1] ?? ''

const SIZES: IconSize[] = ['xs', 'sm', 'md', 'lg', 'xl']

/** Every renderer source file, so a rule can be checked against the whole app.
 *  Resolved from the project root: under Vitest `import.meta.url` is an
 *  http dev-server URL, not a file: URL, and `fileURLToPath` refuses it. */
const RENDERER_ROOT = resolve(process.cwd(), 'src/renderer/src')
function rendererSources(dir: string = RENDERER_ROOT): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      /* v5 has its own stroke set and its own coverage test. */
      if (full.endsWith('v5')) return []
      return rendererSources(full)
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.[tj]sx?$/.test(entry.name) ? [full] : []
  })
}

describe('icon size scale', () => {
  it('is the five fixed steps, and only those', () => {
    expect(ICON_SIZES).toEqual({ xs: 12, sm: 13, md: 16, lg: 18, xl: 22 })
    expect(Object.keys(ICON_SIZES)).toEqual(SIZES)
  })

  it('climbs and never drops under the smallest text in the app', () => {
    SIZES.forEach((size, index) => {
      expect(ICON_SIZES[size]).toBeGreaterThanOrEqual(11)
      if (index > 0) expect(ICON_SIZES[size]).toBeGreaterThan(ICON_SIZES[SIZES[index - 1]])
    })
  })

  it('draws one optical stroke weight at every size', () => {
    for (const size of SIZES) {
      // stroke-width lives on a 24-unit grid, so this is the rendered thickness.
      const renderedPx = (iconStrokeWidth(size) * ICON_SIZES[size]) / 24
      expect(renderedPx).toBeCloseTo(ICON_STROKE_PX, 1)
    }
  })

  it('lands the family on its two pinned viewBox weights', () => {
    // The rule the icon family is held to: 1.58 on the 24-unit grid at 16px, 1.4
    // once the glyph is set at 18px. `ICON_STROKE_PX` is the one constant that
    // produces both, so a section head and a row marker are the same drawing.
    expect(iconStrokeWidth('md')).toBe(1.58)
    expect(iconStrokeWidth('lg')).toBe(1.4)
  })

  it('applies the size and the stroke to the svg it renders', () => {
    const markup = render('spark', { size: 'md' })
    expect(attr(markup, 'width')).toBe('16')
    expect(attr(markup, 'stroke-width')).toBe(String(iconStrokeWidth('md')))
  })

  it('rounds every cap and join, which is what makes one family', () => {
    const markup = render('branch', { size: 'lg' })
    expect(markup).toContain('stroke-linecap="round"')
    expect(markup).toContain('stroke-linejoin="round"')
  })
})

describe('state pairs', () => {
  it('covers every concept that carries a state', () => {
    for (const concept of [
      'spark', // skill installed vs not, model chosen vs not
      'connector', // ready vs failed
      'folder', // working folder attached vs detached
      'folderOpen', // source granted vs none
      'file', // attached vs detached
      'shield', // guarding vs awaiting you
      'stop', // running vs resting
      'voteUp',
      'voteDown'
    ]) {
      expect(STATEFUL_ICON_NAMES).toContain(concept)
    }
  })

  it('pairs each stateful glyph with the same geometry, engaged', () => {
    expect(STATEFUL_ICON_NAMES.length).toBeGreaterThan(0)
    const lineWidth = iconStrokeWidth('sm')
    const engagedWidth = Math.round((lineWidth + 0.6) * 100) / 100
    for (const name of STATEFUL_ICON_NAMES) {
      const line = render(name, { size: 'sm', active: false })
      const engaged = render(name, { size: 'sm', active: true })
      // Same geometry means fill and stroke weight are the only differences
      // between the halves: a stroke set has no body to fill, so the active
      // half is drawn heavier instead.
      const normalized = engaged
        .replace('fill="currentColor"', 'fill="none"')
        .replace(`stroke-width="${engagedWidth}"`, `stroke-width="${lineWidth}"`)
      expect(normalized).toBe(line)
      expect(attr(line, 'fill')).toBe('none')
      expect(attr(engaged, 'fill')).toBe('currentColor')
      expect(Number(attr(engaged, 'stroke-width'))).toBeGreaterThan(Number(attr(line, 'stroke-width')))
    }
  })

  it('refuses to fill a glyph that has no state', () => {
    const lineOnly = (Object.keys(ICONS) as IconName[]).filter(
      (name) => !STATEFUL_ICON_NAMES.includes(name as StatefulIconName)
    )
    expect(lineOnly.length).toBeGreaterThan(0)
    for (const name of lineOnly) {
      expect(attr(render(name, { active: true }), 'fill')).toBe('none')
    }
  })
})

describe('registry', () => {
  it("is the app's glyph set, not a re-export of all of Lucide", () => {
    const names = Object.keys(ICONS) as IconName[]
    expect(names.length).toBeGreaterThan(30)
    // A curation budget, not a convenience count: Lucide ships over a
    // thousand glyphs, and this set is what the app actually names.
    expect(names.length).toBeLessThan(160)
    for (const name of names) {
      expect(render(name)).toContain('<svg')
      // Every glyph is decorative: the control or the word beside it names it.
      expect(render(name)).toContain('aria-hidden="true"')
    }
  })

  it('answers every name a view actually asks for', () => {
    // The name contract is the whole seam: 105 files reach for a glyph by word,
    // and a word the map lacks is a type error at best and an empty box at worst.
    const names = new Set(Object.keys(ICONS))
    const missing: string[] = []
    for (const file of rendererSources()) {
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(/<Icon\b[^>]*?\bname="([a-zA-Z0-9_]+)"/g)) {
        if (!names.has(match[1])) missing.push(`${match[1]} (${relative(RENDERER_ROOT, file)})`)
      }
    }
    expect(missing).toEqual([])
  })

  it('keeps an alias drawing the same glyph as the name it stands in for', () => {
    for (const [alias, canonical] of [
      ['check', 'confirm'],
      ['plus', 'add'],
      ['circle', 'dot'],
      ['arrowUp', 'send'],
      ['refreshCw', 'refresh']
    ] as const) {
      expect(render(alias, { size: 'md' })).toBe(render(canonical, { size: 'md' }))
    }
  })

  it('names the three activity glyphs the motion line asks for', () => {
    // `motion/stateVocabulary.ts` resolves these by name and falls back until they
    // exist; they exist, so the fallback is no longer load-bearing.
    for (const name of ['reasoning', 'searching', 'listening'] as const) {
      expect(Object.keys(ICONS)).toContain(name)
    }
  })

  it('draws the neutral marker for a word the map lacks instead of taking the view down', () => {
    // Not every name arrives through the compiler: a channel record, a settings
    // row, a manifest id. An unmapped word used to render nothing at all; it must
    // not become an undefined component, which would fail the whole render.
    expect(render('no-such-glyph' as IconName)).toContain('<svg')
  })
})

describe('one icon library, one owner', () => {
  it('ships no second icon library in the app', () => {
    // Lucide is gone entirely: the drawings are HugeIcons strokes owned
    // by selfimpulse/components/HugeIcons.tsx. No renderer file may reach for
    // lucide-react — not even the map itself.
    const importers = rendererSources()
      .filter((file) => /from 'lucide-react'|require\(['"]lucide-react/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(RENDERER_ROOT, file))
    expect(importers).toEqual([])
  })

  it('never injects glyph markup a view wrote by hand', () => {
    // The rail used to carry its own ~31 path strings and push them into the DOM
    // with `dangerouslySetInnerHTML`. A second set of hand-inlined geometry is how
    // the app got chevrons in three weights, so the seam is asserted, not trusted.
    const offenders = rendererSources()
      .filter((file) => /__html=|dangerouslySetInnerHTML\s*:/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(RENDERER_ROOT, file))
    expect(offenders).toEqual([])
  })

  /* The old shell rail this guarded was removed with `shell/`; the rule it
   * locked (icons come from the map, never hand-inlined SVG) is asserted for
   * every renderer source by the dangerous-html check above. */
})
