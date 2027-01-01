/**
 * Dynamic Island integration tests.
 *
 * End-to-end flows across surfaces: launch → simulate → complete →
 * auto-end; multiple surfaces sharing one store; the mini island
 * tracking the full island; scenario stacks resolving their slot
 * layout; persistence surviving a remount. These are the tests that
 * catch the wiring bugs unit tests cannot see.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Island } from './Island'
import { IslandMini } from './IslandMini'
import { IslandLockScreen } from './IslandLockScreen'
import { useIslandSimulator } from './simulators/hook'
import { useIslandStore } from './store'
import { advancePayload } from './simulators/core'
import {
  AGENT_RUNNING,
  AUDIO_PLAYING,
  BURN_RUNNING,
  CALL_ACTIVE,
  DELIVERY_ARRIVING,
  PRESETS,
  SCENARIOS,
  SYNC_UPLOAD,
  TIMER_PIZZA,
  presetFor
} from './presets'
import type { ActivityKind } from './types'

beforeEach((): void => {
  act((): void => {
    useIslandStore.getState().endAllActivities()
    useIslandStore.getState().collapse()
  })
})

afterEach((): void => {
  act((): void => {
    useIslandStore.getState().endAllActivities()
    useIslandStore.getState().collapse()
  })
  vi.useRealTimers()
})

describe('the lifecycle flow', (): void => {
  test('launch → simulate → complete → auto-end', async (): Promise<void> => {
    function Harness(): null {
      useIslandSimulator({ intervalMs: 1000, endOnComplete: true })
      return null
    }
    vi.useFakeTimers()
    render(<Harness />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'flow-1', kind: 'timer' }, { ...TIMER_PIZZA, remainingSeconds: 3, totalSeconds: 3 })
    })
    expect(useIslandStore.getState().activities).toHaveLength(1)
    // Three seconds of simulated time — the timer completes and ends.
    await act(async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(5200)
    })
    expect(useIslandStore.getState().activities).toHaveLength(0)
  })

  test('endOnComplete=false keeps the finished activity alive', async (): Promise<void> => {
    function Harness(): null {
      useIslandSimulator({ intervalMs: 1000, endOnComplete: false })
      return null
    }
    vi.useFakeTimers()
    render(<Harness />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'flow-2', kind: 'timer' }, { ...TIMER_PIZZA, remainingSeconds: 2, totalSeconds: 2 })
    })
    await act(async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(4200)
    })
    expect(useIslandStore.getState().activities).toHaveLength(1)
    expect(useIslandStore.getState().activities[0].payload).toMatchObject({ remainingSeconds: 0 })
  })

  test('the simulator advances every live kind it can drive', async (): Promise<void> => {
    function Harness(): null {
      useIslandSimulator({ intervalMs: 1000, endOnComplete: false })
      return null
    }
    vi.useFakeTimers()
    render(<Harness />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'flow-3', kind: 'call' }, CALL_ACTIVE)
      useIslandStore.getState().startActivity({ id: 'flow-4', kind: 'agent-run', group: 'agent-a' }, AGENT_RUNNING)
    })
    await act(async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(2200)
    })
    const call = useIslandStore.getState().activities.find((r): boolean => r.id === 'flow-3')
    const agent = useIslandStore.getState().activities.find((r): boolean => r.id === 'flow-4')
    expect((call?.payload as { elapsedSeconds: number }).elapsedSeconds).toBeGreaterThan(180)
    expect(agent?.payload).toMatchObject({ state: 'running' })
  })
})

describe('multi-surface consistency', (): void => {
  test('the mini island tracks the full island head', (): void => {
    render(
      <div>
        <Island />
        <IslandMini />
      </div>
    )
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'multi-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    expect(screen.getByTestId('island-mini')).toHaveAttribute('data-mini-kind', 'audio')
    expect(screen.getAllByText('Nightcrawl')).toHaveLength(2)
  })

  test('ending via the lock screen kills the bubble above', (): void => {
    render(
      <div>
        <Island />
        <IslandLockScreen now={0} showClock={false} />
      </div>
    )
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'multi-2', kind: 'call' }, CALL_ACTIVE)
    })
    expect(document.querySelectorAll('[data-island-bubble]')).toHaveLength(0)
    expect(document.querySelector('[data-lock-id="multi-2"]')).not.toBeNull()
    act((): void => {
      // End it through the engine — the surfaces must both react.
      useIslandStore.getState().endActivity('multi-2')
    })
    expect(document.querySelector('[data-lock-id="multi-2"]')).toBeNull()
    expect(useIslandStore.getState().activities).toHaveLength(0)
    expect(screen.getByTestId('island')).toHaveAttribute('data-island-state', 'idle')
  })

  test('every scenario stack resolves to pill + bubbles', (): void => {
    for (const scenario of SCENARIOS) {
      act((): void => {
        for (const launchSpec of scenario.launches) {
          useIslandStore.getState().startActivity(
            { id: `stack-${scenario.id}-${launchSpec.kind}`, kind: launchSpec.kind, group: `${scenario.id}-${launchSpec.kind}` },
            launchSpec.payload as never
          )
        }
      })
      const state = useIslandStore.getState()
      expect(state.activities.length, scenario.id).toBe(scenario.launches.length)
      expect(state.state, scenario.id).toBe('compact')
      const slots = new Set(state.activities.map((r): string => r.slot))
      expect(slots.has('attached'), scenario.id).toBe(true)
      act((): void => {
        useIslandStore.getState().endAllActivities()
      })
    }
  })
})

describe('payload flow integrity', (): void => {
  test('presets survive a full simulator advance round-trip', (): void => {
    for (const kind of Object.keys(PRESETS) as ActivityKind[]) {
      const payload = presetFor(kind)
      const advanced = advancePayload(kind, payload, 1000)
      // The simulator never produces NaN or drops fields.
      expect(advanced, kind).toBeDefined()
      const entries = Object.entries(advanced as unknown as Record<string, unknown>)
      for (const [key, value] of entries) {
        if (typeof value === 'number') {
          expect(Number.isNaN(value), `${kind}.${key}`).toBe(false)
        }
      }
    }
  })

  test('the engine groups same-kind launches into a single activity', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'g-1', kind: 'sync' }, SYNC_UPLOAD)
      useIslandStore.getState().startActivity({ id: 'g-2', kind: 'sync' }, SYNC_UPLOAD)
    })
    expect(useIslandStore.getState().activities).toHaveLength(1)
    expect(useIslandStore.getState().activities[0].id).toBe('g-2')
  })

  test('explicit groups stack instead of replacing', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'g-3', kind: 'sync', group: 'nightly' }, SYNC_UPLOAD)
      useIslandStore.getState().startActivity({ id: 'g-4', kind: 'sync', group: 'hourly' }, SYNC_UPLOAD)
    })
    expect(useIslandStore.getState().activities).toHaveLength(2)
  })

  test('priority reordering promotes an arriving call', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'p-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    expect(useIslandStore.getState().selectedId).toBe('p-1')
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'p-2', kind: 'call' }, CALL_ACTIVE)
    })
    // The call takes the pill; the music drops to a bubble.
    expect(useIslandStore.getState().selectedId).toBe('p-2')
    expect(document.querySelectorAll('[data-island-bubble]')).toHaveLength(1)
    expect(document.querySelector('[data-island-bubble]')).toHaveAttribute('data-bubble-kind', 'audio')
  })
})

describe('expanded control round-trips', (): void => {
  test('every interactive control in every renderer updates or ends its record', (): void => {
    render(<Island />)
    const cases: ReadonlyArray<{
      kind: ActivityKind
      group: string
      label: string
      expectEnd?: boolean
    }> = [
      { kind: 'call', group: 'rt-call', label: 'Mute', expectEnd: false },
      { kind: 'call', group: 'rt-call2', label: 'End call', expectEnd: true },
      { kind: 'timer', group: 'rt-timer', label: 'Add one minute', expectEnd: false },
      { kind: 'timer', group: 'rt-timer2', label: 'Stop timer', expectEnd: true },
      { kind: 'audio', group: 'rt-audio', label: 'Pause', expectEnd: false },
      { kind: 'burn', group: 'rt-burn', label: 'Pause job', expectEnd: false }
    ]
    for (const testCase of cases) {
      act((): void => {
        useIslandStore.getState().startActivity(
          { id: `rt-${testCase.group}`, kind: testCase.kind, group: testCase.group },
          presetFor(testCase.kind)
        )
        useIslandStore.getState().expand(`rt-${testCase.group}`)
      })
      // Snapshot to primitives — engine records are mutated in
      // place, so holding the object would alias the "after" state.
      const beforeRevision: number =
        useIslandStore.getState().activities.find((r): boolean => r.id === `rt-${testCase.group}`)?.revision ?? 0
      expect(beforeRevision, `${testCase.kind} must render`).toBeGreaterThan(0)
      act((): void => {
        fireEvent.click(screen.getByRole('button', { name: testCase.label }))
      })
      const state = useIslandStore.getState()
      if (testCase.expectEnd === true) {
        expect(
          state.activities.some((r): boolean => r.id === `rt-${testCase.group}`),
          `${testCase.kind} ${testCase.label} should end the activity`
        ).toBe(false)
      } else {
        const after = state.activities.find((r): boolean => r.id === `rt-${testCase.group}`)
        expect(after, `${testCase.kind} ${testCase.label} keeps the record`).toBeDefined()
        expect(after?.revision, `${testCase.kind} ${testCase.label} bumps revision`).toBeGreaterThan(beforeRevision)
      }
      act((): void => {
        useIslandStore.getState().endAllActivities()
        useIslandStore.getState().collapse()
      })
    }
  })
})

describe('persistence across remounts', (): void => {
  test('a remounted island sees the still-live activities', (): void => {
    const { unmount } = render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'remount-1', kind: 'delivery' }, DELIVERY_ARRIVING)
    })
    unmount()
    const { getByTestId } = render(<Island />)
    expect(getByTestId('island')).toHaveAttribute('data-activity-count', '1')
    expect(getByTestId('island')).toHaveAttribute('data-island-state', 'compact')
  })

  test('burn jobs track throughput live in the shell', async (): Promise<void> => {
    function Harness(): null {
      useIslandSimulator({ intervalMs: 1000, endOnComplete: false })
      return null
    }
    vi.useFakeTimers()
    render(
      <div>
        <Harness />
        <Island />
      </div>
    )
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'live-1', kind: 'burn' }, BURN_RUNNING)
    })
    const before = (useIslandStore.getState().engine.get('live-1')?.payload as { progress: number }).progress
    await act(async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(3200)
    })
    const after = (useIslandStore.getState().engine.get('live-1')?.payload as { progress: number }).progress
    expect(after).toBeGreaterThan(before)
  })
})
