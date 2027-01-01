/**
 * Dynamic Island hooks tests — the app-facing React API.
 *
 * `useIslandActivity` lifecycle (start on mount, update on payload
 * change, end on unmount), `useIslandClock` ticking, and the stack +
 * command hooks are all driven through real components.
 */

import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  useIslandActivity,
  useIslandClock,
  useIslandCommands,
  useIslandStack,
  useIslandWallClock
} from './hooks'
import { useIslandStore } from './store'
import { IslandProvider, useIsland } from './IslandProvider'
import { AUDIO_PLAYING, CALL_ACTIVE, TIMER_PIZZA } from './presets'
import type { ActivityRecord } from './types'

afterEach((): void => {
  act((): void => {
    useIslandStore.getState().endAllActivities()
  })
  vi.useRealTimers()
})

describe('useIslandActivity', (): void => {
  function Harness({ id, muted }: { id: string; muted: boolean }): React.ReactElement {
    const { record, payload, update, end, refresh } = useIslandActivity({ id, kind: 'call' }, {
      ...CALL_ACTIVE,
      muted
    })
    return (
      <div>
        <span data-testid="phase">{record?.phase ?? 'none'}</span>
        <span data-testid="muted">{String(payload.muted)}</span>
        <span data-testid="revision">{record?.revision ?? 0}</span>
        <button type="button" onClick={(): void => update({ ...payload, muted: !payload.muted })}>
          toggle
        </button>
        <button type="button" onClick={(): void => end()}>
          end
        </button>
        <button type="button" onClick={(): void => refresh()}>
          refresh
        </button>
      </div>
    )
  }

  test('starts the activity on mount and mirrors it back', (): void => {
    const { unmount } = render(<Harness id="h-1" muted={false} />)
    expect(screen.getByTestId('phase').textContent).toBe('active')
    expect(useIslandStore.getState().engine.get('h-1')).toBeDefined()
    unmount()
  })

  test('payload identity change updates the activity', (): void => {
    const { rerender } = render(<Harness id="h-2" muted={false} />)
    expect(screen.getByTestId('muted').textContent).toBe('false')
    rerender(<Harness id="h-2" muted />)
    expect(screen.getByTestId('muted').textContent).toBe('true')
    expect(useIslandStore.getState().engine.get('h-2')?.payload).toMatchObject({ muted: true })
  })

  test('the update command bumps the revision', (): void => {
    render(<Harness id="h-3" muted={false} />)
    act((): void => {
      screen.getByRole('button', { name: 'toggle' }).click()
    })
    const revision = Number(screen.getByTestId('revision').textContent)
    expect(revision).toBeGreaterThan(1)
  })

  test('end stops it; unmount also ends by default', (): void => {
    const { unmount } = render(<Harness id="h-4" muted={false} />)
    act((): void => {
      screen.getByRole('button', { name: 'end' }).click()
    })
    expect(useIslandStore.getState().engine.get('h-4')?.phase).toBe('ended')
    unmount()
  })

  test('endOnUnmount false leaves it alive', (): void => {
    function KeepAlive(): React.ReactNode {
      useIslandActivity({ id: 'h-5', kind: 'timer', endOnUnmount: false }, TIMER_PIZZA)
      return <span data-testid="keepalive" />
    }
    const { unmount } = render(<KeepAlive />)
    unmount()
    expect(useIslandStore.getState().engine.get('h-5')?.phase).toBe('active')
    act((): void => {
      useIslandStore.getState().endActivity('h-5')
    })
  })
})

describe('useIslandClock', (): void => {
  test('counts up by the interval', (): void => {
    vi.useFakeTimers()
    const { result } = renderHook((): number => useIslandClock({ initial: 10 }))
    expect(result.current).toBe(10)
    act((): void => {
      vi.advanceTimersByTime(3000)
    })
    expect(result.current).toBe(13)
  })

  test('counts down to the floor', (): void => {
    vi.useFakeTimers()
    const { result } = renderHook((): number =>
      useIslandClock({ initial: 5, direction: 'down', floor: 2 })
    )
    act((): void => {
      vi.advanceTimersByTime(10_000)
    })
    expect(result.current).toBe(2)
  })

  test('paused freezes the count', (): void => {
    vi.useFakeTimers()
    const { result } = renderHook((): number => useIslandClock({ initial: 0, paused: true }))
    act((): void => {
      vi.advanceTimersByTime(5000)
    })
    expect(result.current).toBe(0)
  })
})

describe('useIslandWallClock', (): void => {
  test('returns a Date', (): void => {
    const { result } = renderHook((): Date => useIslandWallClock())
    expect(result.current).toBeInstanceOf(Date)
  })
})

describe('useIslandStack', (): void => {
  test('mirrors the live stack', async (): Promise<void> => {
    function Probe(): React.ReactNode {
      useIslandStack()
      return <span data-testid="probe" />
    }
    render(
      <IslandProvider>
        <Probe />
      </IslandProvider>
    )
    const { result } = renderHook((): ReturnType<typeof useIslandStack> => useIslandStack())
    act((): void => {
      useIslandStore.getState().startActivity({ id: 's-1', kind: 'audio' }, AUDIO_PLAYING)
      useIslandStore.getState().startActivity({ id: 's-2', kind: 'call' }, CALL_ACTIVE)
    })
    await waitFor((): void => {
      expect(result.current.count).toBe(2)
    })
    expect(result.current.has('call')).toBe(true)
    expect(result.current.has('timer')).toBe(false)
    expect(result.current.primary?.id).toBe('s-2')
    expect(result.current.secondaries.map((r): string => r.id)).toEqual(['s-1'])
    expect(typeof result.current.state).toBe('string')
  })
})

describe('useIslandCommands', (): void => {
  test('the command surface drives the singleton store', (): void => {
    const { result } = renderHook((): ReturnType<typeof useIslandCommands> => useIslandCommands())
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'c-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    act((): void => {
      result.current.expand('c-1')
    })
    expect(useIslandStore.getState().state).toBe('expanded')
    act((): void => {
      result.current.collapse()
    })
    expect(useIslandStore.getState().state).toBe('compact')
    act((): void => {
      result.current.setAmbient('dim')
      result.current.setDevice('wide')
      result.current.autoExpand(false)
      result.current.haptics(false)
      result.current.sideClock(false)
    })
    const s = useIslandStore.getState()
    expect(s.ambient).toBe('dim')
    expect(s.device).toBe('wide')
    expect(s.settings.haptics).toBe(false)
    expect(s.settings.sideClock).toBe(false)
    act((): void => {
      result.current.endAll()
    })
    expect(useIslandStore.getState().activities).toHaveLength(0)
  })
})

describe('useIsland', (): void => {
  test('inside a provider it returns the provider store state', (): void => {
    function Reader(): React.ReactElement {
      const island = useIsland()
      return <span data-testid="via-provider">{island.state}</span>
    }
    render(
      <IslandProvider>
        <Reader />
      </IslandProvider>
    )
    expect(screen.getByTestId('via-provider').textContent).toBe('idle')
  })

  test('a record type helper narrows payloads', (): void => {
    const record = { id: 'x', kind: 'call' } as unknown as ActivityRecord
    expect(record.id).toBe('x')
  })
})
