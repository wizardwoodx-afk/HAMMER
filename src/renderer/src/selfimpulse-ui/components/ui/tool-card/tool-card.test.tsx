import { render, screen, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ToolCallCard } from './tool-card'

/**
 * framer-motion's `useReducedMotion` reads the exact query
 * '(prefers-reduced-motion)' — and happy-dom creates a fresh
 * MediaQueryList per matchMedia() call, so listeners on one instance
 * never hear events dispatched on another. This stub caches one list
 * per query (the semantics the browser actually guarantees) so the
 * change event reaches framer's module-level listener.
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
  // The map is deliberately NOT cleared between tests: framer-motion
  // initialises its reduced-motion listener once per module graph and
  // stays bound to the first list it saw — the cached instance must
  // survive for flips to reach it. Each test just resets to non-reduced.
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
  // Restore non-reduced motion for the next test — framer's listener
  // reads `matches` off the cached list on every change event.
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

describe('ToolCallCard', (): void => {
  test('renders the header contract with the semantic dot per status', (): void => {
    render(
      <div>
        <ToolCallCard tool="shell.run" status="running" elapsedMs={240} />
        <ToolCallCard tool="fs.search" status="succeeded" elapsedMs={1200} />
        <ToolCallCard tool="web.fetch" status="failed" elapsedMs={90} />
      </div>
    )
    const [running, succeeded, failed] = screen.getAllByTestId('tool-card')
    expect(running).toHaveAttribute('data-status', 'running')
    expect(running.querySelector('[data-testid="tool-card-dot"]')?.className).toContain('bg-accent')
    expect(running.querySelector('[data-testid="tool-card-dot"]')?.className).toContain(
      'animate-pulse'
    )
    expect(succeeded.querySelector('[data-testid="tool-card-dot"]')?.className).toContain(
      'bg-status-success'
    )
    expect(succeeded.querySelector('[data-testid="tool-card-dot"]')?.className).not.toContain(
      'animate-pulse'
    )
    expect(failed.querySelector('[data-testid="tool-card-dot"]')?.className).toContain(
      'bg-status-danger'
    )
    expect(screen.getAllByTestId('tool-card-name').map((el) => el.textContent)).toEqual([
      'shell.run',
      'fs.search',
      'web.fetch'
    ])
    expect(screen.getAllByTestId('tool-card-elapsed').map((el) => el.textContent)).toEqual([
      '· 240ms',
      '· 1200ms',
      '· 90ms'
    ])
  })

  test('reduced motion drops the running dot pulse', (): void => {
    setReducedMotion(true)
    render(<ToolCallCard tool="shell.run" status="running" args={{ command: 'ls' }} />)
    expect(screen.getByTestId('tool-card-dot').className).not.toContain('animate-pulse')
  })

  test('the disclosure carries the full ARIA contract and folds the body', async (): Promise<void> => {
    const user = userEvent.setup()
    render(
      <ToolCallCard
        tool="shell.run"
        status="succeeded"
        args={{ command: 'cargo build' }}
        result="compiling…\ndone"
      />
    )
    const toggle = screen.getByTestId('tool-card-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle.getAttribute('aria-controls')).toBeTruthy()
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const body = screen.getByTestId('tool-card-body')
    expect(body).toHaveAttribute('role', 'region')
    expect(body.getAttribute('aria-labelledby')).toBe(toggle.id)
    expect(screen.getByTestId('tool-card-args').textContent).toContain('command')
    expect(screen.getByTestId('tool-card-args').textContent).toContain('cargo build')
    expect(screen.getByTestId('tool-card-result-pre').textContent).toContain('compiling…')
    // Closing is asserted through the disclosure state only — the exit
    // animation is asynchronous under happy-dom.
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAttribute('data-state', 'closed')
  })

  test('defaultOpen starts expanded and onOpenChange reports transitions', async (): Promise<void> => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(
      <ToolCallCard tool="fs.search" status="running" args={{ query: 'x' }} defaultOpen onOpenChange={onOpenChange} />
    )
    expect(screen.getByTestId('tool-card-toggle')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('tool-card-body')).toBeDefined()
    await user.click(screen.getByTestId('tool-card-toggle'))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test('controlled open state wins over clicks', async (): Promise<void> => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(
      <ToolCallCard tool="fs.search" status="running" args={{ query: 'x' }} open onOpenChange={onOpenChange} />
    )
    const toggle = screen.getByTestId('tool-card-toggle')
    await user.click(toggle)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('tool-card-body')).toBeDefined()
  })

  test('record args render the key/value grid, raw args the shared fallback preview', (): void => {
    const { container } = render(
      <div>
        <ToolCallCard tool="shell.run" status="running" defaultOpen args={{ command: 'make', retries: 2 }} />
        <ToolCallCard tool="shell.raw" status="running" defaultOpen args="cargo build --release" />
      </div>
    )
    const grid = screen.getByTestId('tool-card-args-grid')
    expect(grid.textContent).toContain('command')
    expect(grid.textContent).toContain('make')
    expect(grid.textContent).toContain('retries')
    expect(grid.textContent).toContain('2')
    const fallbackPreview = screen.getByTestId('tool-fallback-args')
    expect(fallbackPreview.textContent).toContain('cargo build --release')
    expect(container.querySelectorAll('[data-testid="tool-fallback-header"]').length).toBe(0)
  })

  test('result payloads render in a scrollable pre — strings raw, objects pretty JSON', (): void => {
    render(
      <div>
        <ToolCallCard tool="fs.read" status="succeeded" defaultOpen result={'line one\nline two'} />
        <ToolCallCard tool="fs.stat" status="succeeded" defaultOpen result={{ ok: true }} />
      </div>
    )
    const pres = screen.getAllByTestId('tool-card-result-pre')
    expect(pres[0].textContent).toBe('line one\nline two')
    expect(pres[0].className).toContain('overflow-y-auto')
    expect(pres[1].textContent).toContain('"ok": true')
  })

  test('cancel renders only while running and fires onCancel', async (): Promise<void> => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    const { rerender } = render(<ToolCallCard tool="shell.run" status="running" onCancel={onCancel} />)
    const cancel = screen.getByTestId('tool-card-cancel')
    expect(cancel).toHaveAttribute('aria-label', 'Cancel tool call')
    await user.click(cancel)
    expect(onCancel).toHaveBeenCalledTimes(1)
    rerender(<ToolCallCard tool="shell.run" status="succeeded" onCancel={onCancel} />)
    expect(screen.queryByTestId('tool-card-cancel')).toBeNull()
  })

  test('a bodyless card renders no disclosure semantics', (): void => {
    render(<ToolCallCard tool="noop.tool" status="running" elapsedMs={12} />)
    expect(screen.queryByTestId('tool-card-toggle')).toBeNull()
    expect(screen.queryByTestId('tool-card-body')).toBeNull()
    expect(screen.getByTestId('tool-card-header').textContent).toContain('noop.tool')
    expect(screen.getByTestId('tool-card-elapsed').textContent).toBe('· 12ms')
  })
})
