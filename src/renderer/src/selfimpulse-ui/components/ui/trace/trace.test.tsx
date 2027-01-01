import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test } from 'vitest'
import { Trace, TraceEntry, TraceGroup, TraceSummary, TraceTimeline } from './trace'
import type { TraceSpan } from './trace'

const spans: TraceSpan[] = [
  {
    id: 'plan',
    label: 'Plan run',
    startedAt: 0,
    duration: 100,
    tokens: 1200,
    status: 'complete',
    children: [
      { id: 'search', label: 'web.search', startedAt: 10, duration: 320, tokens: 1000, status: 'complete' },
      { id: 'fetch', label: 'web.fetch', startedAt: 340, duration: 40, status: 'error' }
    ]
  },
  { id: 'stream', label: 'Stream answer', startedAt: 120, duration: 200, status: 'running' },
  { id: 'queued', label: 'Cleanup', startedAt: 900, status: 'pending' }
]

describe('Trace', (): void => {
  test('TraceTimeline renders the span tree with nested groups visible', (): void => {
    render(<TraceTimeline spans={spans} />)
    expect(screen.getAllByTestId('trace-entry')).toHaveLength(5)
    expect(screen.getByText('Plan run')).toBeDefined()
    expect(screen.getByText('web.search')).toBeDefined()
    expect(screen.getByText('web.fetch')).toBeDefined()
    expect(screen.getByText('Stream answer')).toBeDefined()
    // The nested group indents with its own mini spine.
    const group = screen.getByText('web.search').closest('[data-testid="trace-group"]')
    expect(group).not.toBeNull()
    expect(group?.className).toContain('ml-5')
    expect(group?.className).toContain('border-l')
  })

  test('entry meta renders duration and tokens in the telemetry format', (): void => {
    render(<TraceTimeline spans={spans} />)
    const meta = screen.getByText('Plan run').closest('[data-testid="trace-entry"]')?.querySelector('[data-testid="trace-entry-meta"]')
    expect(meta?.textContent).toBe('+100ms · 1.2k tok')
  })

  test('the dot fill encodes the span status', (): void => {
    render(<TraceTimeline spans={spans} />)
    const dotFor = (label: string): Element => {
      const dot = screen
        .getByText(label)
        .closest('[data-testid="trace-entry"]')
        ?.querySelector('[data-testid="trace-entry-dot"]')
      if (dot === null || dot === undefined) throw new Error(`dot for ${label} missing`)
      return dot
    }
    expect(dotFor('Plan run').className).toContain('bg-ink')
    expect(dotFor('web.fetch').className).toContain('bg-status-danger')
    expect(dotFor('Cleanup').className).toContain('border-line')
    expect(dotFor('Cleanup').className).toContain('bg-canvas')
    const running = dotFor('Stream answer')
    expect(running.className).toContain('bg-accent')
    expect(running.className).toContain('animate-pulse')
  })

  test('TraceGroup composes inside TraceEntry with its own spine', (): void => {
    render(
      <Trace>
        <TraceEntry title="Outer" status="complete">
          <TraceGroup>
            <TraceEntry title="Inner" status="running">retrying…</TraceEntry>
          </TraceGroup>
        </TraceEntry>
      </Trace>
    )
    const group = screen.getByTestId('trace-group')
    expect(group.className).toContain('ml-5')
    expect(group.className).toContain('border-l')
    expect(screen.getByText('Inner')).toBeDefined()
    const dot = screen.getByText('Inner').closest('[data-testid="trace-entry"]')?.querySelector('[data-testid="trace-entry-dot"]')
    expect(dot?.className).toContain('animate-pulse')
  })

  test('TraceSummary sums span count, duration and tokens', (): void => {
    render(<TraceSummary spans={spans} />)
    const summary = screen.getByTestId('trace-summary')
    expect(summary.textContent).toContain('5 spans')
    expect(summary.textContent).toContain('+660ms')
    expect(summary.textContent).toContain('2.2k tok')
  })

  test('expandable entries start folded and unfold via Show more', async (): Promise<void> => {
    const user = userEvent.setup()
    render(
      <Trace>
        <TraceEntry title="web.search" status="complete" duration={320} tokens={1500} expandable>
          <p>matched 12 documents</p>
        </TraceEntry>
      </Trace>
    )
    const toggle = screen.getByTestId('trace-entry-toggle')
    expect(toggle).toHaveAttribute('data-state', 'closed')
    expect(screen.queryByText('matched 12 documents')).toBeNull()
    await user.click(toggle)
    expect(toggle).toHaveAttribute('data-state', 'open')
    expect(toggle.textContent).toBe('Show less')
    expect(screen.getByText('matched 12 documents')).toBeDefined()
  })

  test('non-expandable entries render their body directly', (): void => {
    render(
      <Trace>
        <TraceEntry title="fs.read" status="complete">read 4 files</TraceEntry>
      </Trace>
    )
    expect(screen.queryByTestId('trace-entry-toggle')).toBeNull()
    expect(screen.getByText('read 4 files')).toBeDefined()
  })
})
