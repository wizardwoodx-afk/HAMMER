import { render, screen, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ThinkingIndicator } from './thinking'

/**
 * framer-motion's `useReducedMotion` reads the exact query
 * '(prefers-reduced-motion)' — and happy-dom creates a fresh
 * MediaQueryList per matchMedia() call, so listeners on one instance
 * never hear events dispatched on another. This stub caches one list
 * per query (the semantics the browser actually guarantees) so the
 * change event reaches framer's module-level listener. The cache is
 * never cleared: framer binds its listener exactly once, to the first
 * list it saw.
 */
const REDUCED_QUERY = '(prefers-reduced-motion)'

class FakeMediaQueryList extends EventTarget {
  readonly media: string
  matches: boolean

  constructor(media: string, matches: boolean) {
    super()
    this.media = media
    this.matches = matches
  }
}

const lists = new Map<string, FakeMediaQueryList>()

beforeEach((): void => {
  for (const list of lists.values()) list.matches = false
  vi.stubGlobal(
    'matchMedia',
    (query: string): FakeMediaQueryList => {
      let list = lists.get(query)
      if (list === undefined) {
        list = new FakeMediaQueryList(query, false)
        lists.set(query, list)
      }
      return list
    }
  )
})

afterEach((): void => {
  const list = lists.get(REDUCED_QUERY)
  if (list !== undefined) {
    list.matches = false
    list.dispatchEvent(new Event('change'))
  }
  vi.unstubAllGlobals()
})

/** Flips the cached reduced-motion list and notifies framer's listener. */
function setReducedMotion(reduced: boolean): void {
  const list = lists.get(REDUCED_QUERY)
  if (list === undefined) throw new Error('matchMedia was not queried yet')
  list.matches = reduced
  act((): void => {
    list.dispatchEvent(new Event('change'))
  })
}

describe('ThinkingIndicator', (): void => {
  test('renders two decorative shimmer lines and a polite live region', (): void => {
    render(<ThinkingIndicator />)
    const root = screen.getByTestId('thinking-indicator')
    expect(root).toHaveAttribute('aria-live', 'polite')
    expect(root).toHaveAttribute('role', 'status')
    expect(screen.getByText('Reasoning', { selector: '.sr-only' })).toBeDefined()
    const lines = screen.getAllByTestId('thinking-line')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toHaveAttribute('aria-hidden', 'true')
    expect(lines[1]).toHaveClass('w-[60%]')
    const sweeps = screen.getAllByTestId('thinking-sweep')
    expect(sweeps).toHaveLength(2)
    expect(sweeps[0].className).toContain('si-thinking-sweep')
    // No visible label by default.
    expect(screen.queryByTestId('thinking-label')).toBeNull()
  })

  test('a label renders visibly and carries the announcement', (): void => {
    render(<ThinkingIndicator label="reasoning…" />)
    expect(screen.getByTestId('thinking-label').textContent).toBe('reasoning…')
    expect(screen.getByTestId('thinking-label').className).toContain('font-mono')
    expect(screen.getByTestId('thinking-indicator')).toHaveAttribute('aria-label', 'reasoning…')
    expect(screen.getByText('reasoning…', { selector: '.sr-only' })).toBeDefined()
  })

  test('the tail line trails the lead with a delayed sweep', (): void => {
    render(<ThinkingIndicator />)
    const sweeps = screen.getAllByTestId('thinking-sweep')
    expect(sweeps[1].className).toContain('[animation-delay:0.25s]')
    expect(sweeps[0].className).not.toContain('[animation-delay')
    const lines = screen.getAllByTestId('thinking-line')
    expect(lines[0]).toHaveAttribute('data-variant', 'lead')
    expect(lines[1]).toHaveAttribute('data-variant', 'tail')
  })

  test('reduced motion renders calm static lines — no sweep spans', (): void => {
    setReducedMotion(true)
    render(<ThinkingIndicator label="reasoning…" />)
    expect(screen.getAllByTestId('thinking-line')).toHaveLength(2)
    expect(screen.queryByTestId('thinking-sweep')).toBeNull()
  })
})
