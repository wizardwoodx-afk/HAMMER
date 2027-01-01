import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AgentStatusBar, AgentStatusDot, formatElapsed } from './agent-status'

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
  vi.useRealTimers()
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

describe('formatElapsed', (): void => {
  test('renders raw milliseconds under a second and one decimal above', (): void => {
    expect(formatElapsed(0)).toBe('0ms')
    expect(formatElapsed(999)).toBe('999ms')
    expect(formatElapsed(1000)).toBe('1.0s')
    expect(formatElapsed(12400)).toBe('12.4s')
  })
})

describe('AgentStatusDot', (): void => {
  test('maps every state to its semantic fill and pulse rule', (): void => {
    render(
      <div>
        <AgentStatusDot state="idle" />
        <AgentStatusDot state="connecting" />
        <AgentStatusDot state="thinking" />
        <AgentStatusDot state="tool" />
        <AgentStatusDot state="streaming" />
        <AgentStatusDot state="error" />
        <AgentStatusDot state="done" />
      </div>
    )
    const dots = screen.getAllByTestId('agent-status-dot')
    const byState = new Map(dots.map((dot) => [dot.getAttribute('data-state'), dot.className]))
    expect(byState.get('idle')).toContain('border-line')
    expect(byState.get('idle')).not.toContain('animate-pulse')
    expect(byState.get('connecting')).toContain('bg-status-info')
    expect(byState.get('connecting')).toContain('animate-pulse')
    expect(byState.get('thinking')).toContain('bg-accent')
    expect(byState.get('tool')).toContain('bg-accent')
    expect(byState.get('streaming')).toContain('bg-accent')
    expect(byState.get('error')).toContain('bg-status-danger')
    expect(byState.get('error')).not.toContain('animate-pulse')
    expect(byState.get('done')).toContain('bg-status-success')
    expect(byState.get('done')).not.toContain('animate-pulse')
  })

  test('reduced motion keeps the dot static while live', (): void => {
    setReducedMotion(true)
    render(<AgentStatusDot state="thinking" />)
    expect(screen.getByTestId('agent-status-dot').className).toContain('bg-accent')
    expect(screen.getByTestId('agent-status-dot').className).not.toContain('animate-pulse')
  })
})

describe('AgentStatusBar', (): void => {
  test('carries the phase label, status role and a tabular elapsed figure', (): void => {
    render(<AgentStatusBar state="streaming" startedAt={Date.now() - 500} />)
    const bar = screen.getByTestId('agent-status-bar')
    expect(bar).toHaveAttribute('role', 'status')
    expect(bar).toHaveAttribute('aria-label', 'streaming')
    expect(bar).toHaveAttribute('data-state', 'streaming')
    expect(screen.getByTestId('agent-status-label').textContent).toBe('streaming')
    const elapsed = screen.getByTestId('agent-status-elapsed')
    expect(elapsed.className).toContain('tabular-nums')
    expect(elapsed.textContent).toMatch(/^[\d.]+(?:ms|s)$/)
  })

  test('the label prop overrides the canonical phase label', (): void => {
    render(<AgentStatusBar state="tool" label="compiling shaders" />)
    expect(screen.getByTestId('agent-status-label').textContent).toBe('compiling shaders')
    expect(screen.getByTestId('agent-status-bar')).toHaveAttribute('aria-label', 'compiling shaders')
  })

  test('idle hides the clock — nothing is running', (): void => {
    render(<AgentStatusBar state="idle" />)
    expect(screen.getByTestId('agent-status-bar')).toHaveAttribute('data-state', 'idle')
    expect(screen.queryByTestId('agent-status-elapsed')).toBeNull()
  })

  test('the clock ticks while live and freezes on done', (): void => {
    vi.useFakeTimers({ now: 10_000, toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const { rerender } = render(<AgentStatusBar state="thinking" startedAt={8_000} />)
    expect(screen.getByTestId('agent-status-elapsed').textContent).toBe('2.0s')
    act((): void => {
      vi.advanceTimersByTime(1_000)
    })
    expect(screen.getByTestId('agent-status-elapsed').textContent).toBe('3.0s')
    rerender(<AgentStatusBar state="done" startedAt={8_000} />)
    expect(screen.getByTestId('agent-status-bar')).toHaveAttribute('data-state', 'done')
    act((): void => {
      vi.advanceTimersByTime(5_000)
    })
    expect(screen.getByTestId('agent-status-elapsed').textContent).toBe('3.0s')
  })

  test('the clock starts at mount when startedAt is omitted', (): void => {
    vi.useFakeTimers({ now: 10_000, toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    render(<AgentStatusBar state="connecting" />)
    expect(screen.getByTestId('agent-status-elapsed').textContent).toBe('0ms')
    act((): void => {
      vi.advanceTimersByTime(750)
    })
    expect(screen.getByTestId('agent-status-elapsed').textContent).toBe('750ms')
  })
})
