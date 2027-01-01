import { describe, expect, it } from 'vitest'
import {
  buildElementMap,
  elementHarvestScript,
  formatElementMap,
  resolveRef,
  type ElementRow,
} from './browserElements'

const ROWS: ElementRow[] = [
  { role: 'link', name: 'Docs', tag: 'a', selector: '#docs-link' },
  { role: 'button', name: 'Save changes', tag: 'button', selector: 'form > button:nth-of-type(2)' },
  { role: 'textbox', name: 'Email', tag: 'input', selector: '#email' },
]

describe('buildElementMap', () => {
  it('numbers refs e1..eN in harvest order', () => {
    const map = buildElementMap(ROWS, 'https://example.com/app')
    expect(map.items.map((i) => i.ref)).toEqual(['e1', 'e2', 'e3'])
    expect(map.items[1]?.name).toBe('Save changes')
    expect(map.url).toBe('https://example.com/app')
  })

  it('formats one readable line per element', () => {
    const map = buildElementMap(ROWS, 'https://example.com/')
    const text = formatElementMap(map)
    expect(text).toContain('e2 [button] Save changes')
    expect(text).toContain('e3 [textbox] Email')
  })

  it('says so plainly when the page has no interactive elements', () => {
    const map = buildElementMap([], 'https://example.com/')
    expect(formatElementMap(map)).toContain('No interactive elements')
  })
})

describe('resolveRef', () => {
  const map = buildElementMap(ROWS, 'https://example.com/app')

  it('resolves a live ref to its selector', () => {
    const r = resolveRef(map, 'e2', 'https://example.com/app')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.item.selector).toContain('button')
  })

  it('refuses when there is no map yet', () => {
    const r = resolveRef(null, 'e1', 'https://example.com/app')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('browser_elements')
  })

  it('refuses a stale map from another URL', () => {
    const r = resolveRef(map, 'e1', 'https://example.com/other')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('stale')
  })

  it('refuses an unknown ref', () => {
    const r = resolveRef(map, 'e99', 'https://example.com/app')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('e99')
  })
})

describe('elementHarvestScript', () => {
  it('harvests by role with accessible names and builds selectors', () => {
    const script = elementHarvestScript()
    expect(script).toContain('querySelectorAll')
    expect(script).toContain('aria-label')
    expect(script).toContain('nth-of-type')
    expect(script).toContain('getBoundingClientRect')
  })
})
