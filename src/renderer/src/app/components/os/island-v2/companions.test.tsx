/**
 * Dynamic Island companion component tests.
 *
 * <IslandMini /> (the embedded compact pill), the shortcuts layer +
 * cheat sheet, the telemetry stream and <IslandTimeline /> — every
 * companion surface pinned to the same contracts as the shell.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { IslandMini } from './IslandMini'
import { ISLAND_SHORTCUTS, SHORTCUT_KEYS, IslandCheatSheet, IslandShortcutsHelp, useIslandShortcuts } from './IslandShortcuts'
import { IslandTelemetry, TELEMETRY_BUFFER, describeTelemetryEvent, useIslandTelemetry } from './telemetry'
import { IslandTimeline } from './IslandTimeline'
import { IslandProvider } from './IslandProvider'
import { useIslandStore } from './store'
import { AUDIO_PLAYING, CALL_ACTIVE, PRESETS, presetFor } from './presets'
import type { ActivityKind, ActivityRecord } from './types'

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
})

/* ------------------------------------------------------------ mini ---- */

describe('<IslandMini />', (): void => {
  test('renders the idle silhouette with no activities', (): void => {
    const { container } = render(<IslandMini />)
    const mini = screen.getByTestId('island-mini')
    expect(mini).toHaveAttribute('data-island-state', 'idle')
    expect(container.firstElementChild).not.toBeNull()
  })

  test('renders the compact chrome for the stack head', (): void => {
    render(<IslandMini />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'm-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    const mini = screen.getByTestId('island-mini')
    expect(mini).toHaveAttribute('data-island-state', 'compact')
    expect(mini).toHaveAttribute('data-mini-kind', 'audio')
    expect(screen.getByText('Nightcrawl')).toBeInTheDocument()
  })

  test('pins to the requested activity id over the head', (): void => {
    render(<IslandMini activityId="m-2" />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'm-1', kind: 'audio' }, AUDIO_PLAYING)
      useIslandStore.getState().startActivity({ id: 'm-2', kind: 'call' }, CALL_ACTIVE)
    })
    expect(screen.getByTestId('island-mini')).toHaveAttribute('data-mini-kind', 'call')
  })

  test('falls back to the head when the pinned id is gone', (): void => {
    render(<IslandMini activityId="m-gone" />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'm-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    expect(screen.getByTestId('island-mini')).toHaveAttribute('data-mini-kind', 'audio')
  })

  test('a tap fires onOpen with the record', (): void => {
    const onOpen = vi.fn()
    render(<IslandMini onOpen={onOpen} />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'm-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    act((): void => {
      fireEvent.click(screen.getByTestId('island-mini'))
    })
    expect(onOpen).toHaveBeenCalledTimes(1)
    const record: ActivityRecord = onOpen.mock.calls[0][0]
    expect(record.kind).toBe('audio')
  })

  test('keyboard activation matches the tap', (): void => {
    const onOpen = vi.fn()
    render(<IslandMini onOpen={onOpen} />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'm-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    act((): void => {
      fireEvent.keyDown(screen.getByTestId('island-mini'), { key: 'Enter' })
    })
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  test('every preset renders in the mini chrome', (): void => {
    render(<IslandMini />)
    for (const kind of Object.keys(PRESETS) as ActivityKind[]) {
      act((): void => {
        useIslandStore.getState().startActivity({ id: `mini-${kind}`, kind }, presetFor(kind))
      })
      expect(screen.getByTestId('island-mini')).toHaveAttribute('data-mini-kind', kind)
      act((): void => {
        useIslandStore.getState().endActivity(`mini-${kind}`)
      })
    }
  })
})

/* ------------------------------------------------------- shortcuts ---- */

describe('shortcut bindings', (): void => {
  test('the binding table matches the shipped layer', (): void => {
    expect(ISLAND_SHORTCUTS.map((s): string => s.key)).toEqual(['i', 'j', 'k', 'm', 'Escape'])
    expect(SHORTCUT_KEYS.size).toBe(5)
    for (const binding of ISLAND_SHORTCUTS) {
      expect(binding.label.length).toBeGreaterThan(0)
      expect(binding.fires.length).toBeGreaterThan(0)
    }
  })

  test('i expands the head and collapses the card', (): void => {
    function Harness(): null {
      useIslandShortcuts()
      return null
    }
    render(<Harness />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'sc-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    act((): void => {
      fireEvent.keyDown(document, { key: 'i' })
    })
    expect(useIslandStore.getState().state).toBe('expanded')
    act((): void => {
      fireEvent.keyDown(document, { key: 'i' })
    })
    expect(useIslandStore.getState().state).toBe('compact')
  })

  test('j and k cycle the selection', (): void => {
    function Harness(): null {
      useIslandShortcuts()
      return null
    }
    render(<Harness />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'sc-1', kind: 'audio' }, AUDIO_PLAYING)
      useIslandStore.getState().startActivity({ id: 'sc-2', kind: 'call' }, CALL_ACTIVE)
    })
    act((): void => {
      fireEvent.keyDown(document, { key: 'j' })
    })
    expect(useIslandStore.getState().selectedId).toBe('sc-1')
    act((): void => {
      fireEvent.keyDown(document, { key: 'k' })
    })
    expect(useIslandStore.getState().selectedId).toBe('sc-2')
  })

  test('typing in an input is never hijacked', (): void => {
    function Harness(): null {
      useIslandShortcuts()
      return null
    }
    render(
      <div>
        <Harness />
        <input type="text" data-testid="the-input" />
      </div>
    )
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'sc-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    act((): void => {
      fireEvent.keyDown(screen.getByTestId('the-input'), { key: 'i' })
    })
    expect(useIslandStore.getState().state).toBe('compact')
  })

  test('modifier combos pass through untouched', (): void => {
    function Harness(): null {
      useIslandShortcuts()
      return null
    }
    render(<Harness />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'sc-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    act((): void => {
      fireEvent.keyDown(document, { key: 'i', metaKey: true })
    })
    expect(useIslandStore.getState().state).toBe('compact')
  })

  test('escape collapses from expanded', (): void => {
    function Harness(): null {
      useIslandShortcuts()
      return null
    }
    render(<Harness />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'sc-1', kind: 'audio' }, AUDIO_PLAYING)
      useIslandStore.getState().expand('sc-1')
    })
    act((): void => {
      fireEvent.keyDown(document, { key: 'Escape' })
    })
    expect(useIslandStore.getState().state).toBe('compact')
  })

  test('the layer can be disabled', (): void => {
    function Harness(): null {
      useIslandShortcuts({ enabled: false })
      return null
    }
    render(<Harness />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'sc-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    act((): void => {
      fireEvent.keyDown(document, { key: 'i' })
    })
    expect(useIslandStore.getState().state).toBe('compact')
  })
})

describe('<IslandCheatSheet />', (): void => {
  test('lists every binding with a key chip', (): void => {
    render(<IslandCheatSheet />)
    const chips = document.querySelectorAll('[data-cheat-key]')
    expect(chips).toHaveLength(5)
    expect(screen.getByText('Expand / collapse')).toBeInTheDocument()
    expect(screen.getByText('Cycle forward')).toBeInTheDocument()
  })

  test('can filter to a subset of keys', (): void => {
    render(<IslandCheatSheet keys={['i', 'm']} />)
    expect(document.querySelectorAll('[data-cheat-key]')).toHaveLength(2)
  })
})

describe('<IslandShortcutsHelp />', (): void => {
  test('toggles the cheat sheet open and closed', async (): Promise<void> => {
    render(<IslandShortcutsHelp />)
    expect(screen.queryByTestId('island-cheat-sheet')).not.toBeInTheDocument()
    act((): void => {
      fireEvent.click(document.querySelector('[data-cheat-toggle]') as HTMLElement as unknown as HTMLElement)
    })
    expect(screen.getByTestId('island-cheat-sheet')).toBeInTheDocument()
    expect(document.querySelector('[data-cheat-toggle]') as HTMLElement).toHaveAttribute('aria-expanded', 'true')
  })
})

/* -------------------------------------------------------- telemetry -- */

describe('IslandTelemetry', (): void => {
  test('records events onto the ring', (): void => {
    const telemetry = new IslandTelemetry()
    telemetry.record({ type: 'started', kind: 'audio', id: 't-1', at: 1 })
    telemetry.record({ type: 'updated', kind: 'audio', id: 't-1', at: 2 })
    expect(telemetry.events()).toHaveLength(2)
    expect(telemetry.counts().updated).toBe(1)
    expect(telemetry.forId('t-1')).toHaveLength(2)
  })

  test('impressions dedupe on first sight until forgotten', (): void => {
    const telemetry = new IslandTelemetry()
    telemetry.record({ type: 'impression', kind: 'audio', id: 't-1', at: 1 })
    telemetry.record({ type: 'impression', kind: 'audio', id: 't-1', at: 2 })
    expect(telemetry.events()).toHaveLength(1)
    telemetry.forget('t-1')
    telemetry.record({ type: 'impression', kind: 'audio', id: 't-1', at: 3 })
    expect(telemetry.events()).toHaveLength(2)
  })

  test('the ring caps at TELEMETRY_BUFFER', (): void => {
    const telemetry = new IslandTelemetry()
    for (let i = 0; i < TELEMETRY_BUFFER + 50; i += 1) {
      telemetry.record({ type: 'updated', kind: 'audio', id: `t-${i}`, at: i })
    }
    expect(telemetry.events()).toHaveLength(TELEMETRY_BUFFER)
    const first = telemetry.events()[0]
    expect('id' in first ? first.id : '').toBe(`t-${50}`)
  })

  test('subscribers hear every record', (): void => {
    const telemetry = new IslandTelemetry()
    const seen: string[] = []
    const off = telemetry.subscribe((e): void => {
      seen.push(e.type)
    })
    telemetry.record({ type: 'stale', kind: 'audio', id: 'x', at: 0 })
    off()
    telemetry.record({ type: 'ended', kind: 'audio', id: 'x', at: 1 })
    expect(seen).toEqual(['stale'])
  })

  test('reset clears buffer and impressions', (): void => {
    const telemetry = new IslandTelemetry()
    telemetry.record({ type: 'impression', kind: 'audio', id: 't-1', at: 1 })
    telemetry.reset()
    expect(telemetry.events()).toHaveLength(0)
    telemetry.record({ type: 'impression', kind: 'audio', id: 't-1', at: 2 })
    expect(telemetry.events()).toHaveLength(1)
  })

  test('describeTelemetryEvent humanizes every type', (): void => {
    expect(describeTelemetryEvent({ type: 'expand', kind: 'call', id: 'x', at: 0 })).toContain('expanded')
    expect(describeTelemetryEvent({ type: 'collapse', kind: null, id: null, at: 0, from: 'expanded' })).toContain('collapsed')
    expect(describeTelemetryEvent({ type: 'control', kind: 'call', id: 'x', control: 'Mute', at: 0 })).toContain('Mute')
    expect(describeTelemetryEvent({ type: 'haptic', haptic: 'heavy', at: 0 })).toContain('heavy')
    expect(describeTelemetryEvent({ type: 'ambient', ambient: 'dim', at: 0 })).toContain('dim')
    expect(describeTelemetryEvent({ type: 'device', device: 'wide', at: 0 })).toContain('wide')
  })
})

describe('useIslandTelemetry', (): void => {
  test('streams lifecycle events into the React surface', async (): Promise<void> => {
    function Reader(): React.ReactElement {
      const { events } = useIslandTelemetry()
      return <span data-testid="tele-count">{events.length}</span>
    }
    const { unmount } = render(<Reader />)
    const store = useIslandStore
    await act(async (): Promise<void> => {
      store.getState().startActivity({ id: 'tele-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    const count = Number(screen.getByTestId('tele-count').textContent)
    expect(count).toBeGreaterThan(0)
    unmount()
  })
})

/* --------------------------------------------------------- timeline -- */

describe('<IslandTimeline />', (): void => {
  test('renders the empty state on a fresh surface', (): void => {
    render(
      <IslandProvider>
        <IslandTimeline />
      </IslandProvider>
    )
    expect(screen.getByText(/Nothing yet/i)).toBeInTheDocument()
  })

  test('lists live activities with badges', (): void => {
    render(<IslandTimeline />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'tl-1', kind: 'call' }, CALL_ACTIVE)
    })
    const row = document.querySelector('[data-timeline-id="tl-1"]') as HTMLElement
    expect(row).not.toBeNull()
    expect(row).toHaveAttribute('data-timeline-phase', 'active')
    expect(row.textContent).toContain('Active')
  })

  test('ended activities drop out of live rows but stay in history', (): void => {
    render(<IslandTimeline />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'tl-2', kind: 'audio' }, AUDIO_PLAYING)
    })
    act((): void => {
      useIslandStore.getState().endActivity('tl-2')
    })
    const row = document.querySelector('[data-timeline-id="tl-2"]') as HTMLElement
    expect(row).toHaveAttribute('data-timeline-phase', 'ended')
  })

  test('the limit caps the rows', (): void => {
    render(<IslandTimeline limit={2} />)
    act((): void => {
      for (let i = 0; i < 5; i += 1) {
        useIslandStore.getState().startActivity({ id: `tl-${i}`, kind: 'call', group: `g-${i}` }, { ...CALL_ACTIVE, caller: `Caller ${i}` })
      }
    })
    expect(document.querySelectorAll('[data-timeline-id]')).toHaveLength(2)
  })

  test('includeLive=false hides the live stack', (): void => {
    render(<IslandTimeline includeLive={false} />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'tl-3', kind: 'call' }, CALL_ACTIVE)
    })
    expect(document.querySelector('[data-timeline-id="tl-3"]')).toBeNull()
  })

  test('the header counts the records', (): void => {
    render(<IslandTimeline />)
    expect(screen.getByText(/records/)).toBeInTheDocument()
  })
})
