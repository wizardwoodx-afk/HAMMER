/**
 * Phase 0 smoke test for the bundled selfimpulse-ui catalog.
 *
 * Proves the catalog is safely loadable inside the app:
 *  1. a small composition renders inside the `.si-ui-scope` container;
 *  2. the stylesheet entry carries no unscoped global rules (body, #root,
 *     bare :focus-visible, ::selection, scrollbars, kbd, reduced-motion `*`);
 *  3. the app's own @theme tokens are untouched by the catalog, and the
 *     catalog's CSS is imported before them in the renderer entry so the
 *     app wins the eight colliding keys.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import './selfimpulse-ui.css'
import { Badge } from './components/ui/badge'

/** The eight @theme keys both stylesheets declare. */
const COLLIDING_KEYS = [
  '--color-accent',
  '--color-surface',
  '--font-sans',
  '--font-mono',
  '--radius-sm',
  '--radius-md',
  '--radius-lg',
  '--radius-xl'
] as const

/** Read a file next to this test, as UTF-8 text. */
function read(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')
}

/** Drop CSS comments so prose about `body` never counts as a selector. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Every rule prelude in a stylesheet, with at-rule preludes removed. */
function ruleSelectors(css: string): string[] {
  return [...css.matchAll(/([^{}]+)\{/g)]
    .map((match) => match[1].trim())
    .filter((selector) => selector.length > 0 && !selector.startsWith('@'))
}

/** How many times a custom property is declared in a stylesheet. */
function countDeclaration(css: string, property: string): number {
  return [...css.matchAll(new RegExp(`${property.replace(/[-]/g, '\\-')}\\s*:`, 'g'))].length
}

describe('selfimpulse-ui scope', () => {
  test('a small selfimpulse-ui composition renders inside .si-ui-scope', () => {
    const { container } = render(
      <div className="si-ui-scope">
        <Badge variant="accent" withDot>
          3
        </Badge>
      </div>
    )
    expect(container.querySelector('.si-ui-scope')).not.toBeNull()
    expect(screen.getByTestId('badge')).toHaveTextContent('3')
  })

  test('the stylesheet entry loads without importing fonts or tailwind', () => {
    const entry = read('./selfimpulse-ui.css')
    expect(entry).not.toMatch(/@import\s+['"]\.\/styles\/fonts\.css/)
    const globalCss = stripComments(read('./styles/global.css'))
    expect(globalCss).not.toMatch(/@import\s+['"]tailwindcss/)
    expect(globalCss).not.toMatch(/@import\s+['"]\.\/fonts\.css/)
  })

  test('every base-layer rule is scoped to .si-ui-scope', () => {
    const css = stripComments(read('./styles/global.css'))
    const selectors = ruleSelectors(css)
    // Sanity: the parser saw the rules, so the loop cannot pass vacuously.
    expect(selectors.length).toBeGreaterThanOrEqual(8)
    for (const selector of selectors) {
      expect(selector, `unscoped selector: ${selector}`).toContain('.si-ui-scope')
    }
    // The specific host selectors the scope must never carry bare.
    expect(css).not.toMatch(/(^|[},])\s*body\s*\{/)
    expect(css).not.toMatch(/(^|[},])\s*#root\b/)
    expect(css).not.toMatch(/(^|[},])\s*:focus-visible\s*\{/)
    expect(css).not.toMatch(/(^|[},])\s*::selection\s*\{/)
    expect(css).not.toMatch(/(^|[},])\s*::-webkit-scrollbar/)
    expect(css).not.toMatch(/(^|[},])\s*kbd\s*\{/)
  })

  test("the app's eight colliding @theme tokens are unchanged", () => {
    const appCss = stripComments(read('../app/globals.css'))
    for (const key of COLLIDING_KEYS) {
      expect(countDeclaration(appCss, key), `app ${key}`).toBe(1)
    }
    // The catalog still declares them once each: the app wins by import
    // order, not by the catalog dropping the keys.
    const catalogCss = stripComments(read('./styles/global.css'))
    for (const key of COLLIDING_KEYS) {
      expect(countDeclaration(catalogCss, key), `selfimpulse-ui ${key}`).toBe(1)
    }
  })

  test('the catalog stylesheet is imported before the app stylesheet', () => {
    const entry = read('../app/main.tsx')
    const imports = [...entry.matchAll(/^import\s+['"]([^'"]+)['"]/gm)].map((match) => match[1])
    const catalogAt = imports.indexOf('../selfimpulse-ui/selfimpulse-ui.css')
    const globalsAt = imports.indexOf('./globals.css')
    expect(catalogAt).toBeGreaterThanOrEqual(0)
    expect(globalsAt).toBeGreaterThanOrEqual(0)
    expect(catalogAt).toBeLessThan(globalsAt)
  })
})
