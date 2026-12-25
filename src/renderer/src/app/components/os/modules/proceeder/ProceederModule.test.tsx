import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ProceederModule } from './index'
import type { ProceederBridge, ProceedEvent, ProceedStatusLike } from './bridge'
import { useProceederStore } from './store'

function setBridge(bridge: ProceederBridge | null): void {
  const win = globalThis as unknown as {
    window?: { selfimpulse?: Record<string, unknown> }
  }
  if (!win.window) win.window = {}
  if (bridge) {
    win.window.selfimpulse = { ...(win.window.selfimpulse ?? {}), proceeder: bridge }
  } else if (win.window.selfimpulse) {
    delete win.window.selfimpulse.proceeder
  }
}

function makeStatus(overrides?: Partial<ProceedStatusLike>): ProceedStatusLike {
  return {
    state: 'idle',
    mode: 'dry-run',
    plannerRef: 'demo:scripted',
    framesSent: 0,
    framesSkipped: 0,
    stepsRun: 0,
    journalEntries: 0,
    browser: { searches: 0, opens: 0, acts: 0 },
    ...overrides
  }
}

afterEach(() => {
  cleanup()
  setBridge(null)
  useProceederStore.setState({
    mode: 'dry-run',
    runState: 'idle',
    steps: [],
    lastResult: null,
    error: null
  })
})

describe('ProceederModule', () => {
  it('shows the unavailable state when no desktop bridge is present', () => {
    render(<ProceederModule />)
    expect(
      screen.getByText(/Proceeder only works in the desktop app/i)
    ).toBeTruthy()
  })

  it('shows loading state while hydrating status and surfaces lastError', async () => {
    let resolveStatus!: (status: ProceedStatusLike) => void
    const statusPromise = new Promise<ProceedStatusLike>((resolve) => {
      resolveStatus = resolve
    })
    const bridge: ProceederBridge = {
      run: vi.fn(),
      stop: vi.fn(async () => ({ stopped: false })),
      status: vi.fn(() => statusPromise),
      observe: vi.fn(),
      transcribe: vi.fn(async () => ''),
      speak: vi.fn(async () => ({ ok: true as const })),
      setMode: vi.fn(async () => makeStatus())
    }
    setBridge(bridge)

    render(<ProceederModule />)
    expect(screen.getByText(/Getting ready/i)).toBeTruthy()

    await act(async () => {
      resolveStatus(makeStatus({ mode: 'guide', state: 'error', lastError: 'Previous run failed' }))
    })

    await waitFor(() => {
      expect(screen.queryByText(/Getting ready/i)).toBeNull()
    })
    expect(screen.getByText('Previous run failed')).toBeTruthy()
    expect(useProceederStore.getState().mode).toBe('guide')
    expect(useProceederStore.getState().runState).toBe('error')

    fireEvent.click(screen.getByRole('button', { name: /Dismiss/i }))
    expect(screen.queryByText('Previous run failed')).toBeNull()
  })

  it('streams live onEvent step updates in place without duplicating rows', async () => {
    let emitEvent!: (event: ProceedEvent) => void
    const bridge: ProceederBridge = {
      run: vi.fn(),
      stop: vi.fn(async () => ({ stopped: false })),
      status: vi.fn(async () => makeStatus()),
      observe: vi.fn(),
      transcribe: vi.fn(async () => ''),
      speak: vi.fn(async () => ({ ok: true as const })),
      setMode: vi.fn(async () => makeStatus()),
      onEvent: (cb) => {
        emitEvent = cb
        return () => undefined
      }
    }
    setBridge(bridge)

    render(<ProceederModule />)
    await waitFor(() => expect(bridge.status).toHaveBeenCalled())

    act(() => {
      emitEvent({ type: 'state', state: 'working' })
      emitEvent({ type: 'step', index: 0, label: 'CLICK 10 20', status: 'started' })
    })

    expect(screen.getByText('CLICK 10 20')).toBeTruthy()
    expect(screen.getByText('started')).toBeTruthy()

    act(() => {
      emitEvent({ type: 'step', index: 0, label: 'CLICK 10 20', status: 'done', detail: 'ok' })
      emitEvent({ type: 'done', summary: 'finished' })
    })

    expect(screen.getAllByText('CLICK 10 20')).toHaveLength(1)
    expect(screen.getByText('done')).toBeTruthy()
    expect(screen.getByText('ok')).toBeTruthy()
    expect(useProceederStore.getState().runState).toBe('done')
  })
})
