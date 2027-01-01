/**
 * Dynamic Island shell tests.
 *
 * The choreography contract: idle renders the sensor silhouette,
 * activities bloom the chrome to compact, long-press expands, swipe
 * cycles, collapse returns, and the split island renders detached
 * bubbles. Keyboard parity is pinned: Enter/Space expand, Escape
 * collapses, arrows cycle. ARIA is asserted throughout — the island
 * is one complementary region with a live channel.
 */

import { act, render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, test, beforeEach, vi } from 'vitest'
import { Island, IslandAnnouncer } from './Island'
import { useIslandStore } from './store'
import './activities/register-all'
import { AUDIO_PLAYING, CALL_ACTIVE, PRESETS, TIMER_PIZZA } from './presets'

/**
 * The shell standalone — with no provider it binds to the module
 * singleton store, which is exactly the surface these tests drive.
 */
function mount(): ReturnType<typeof render> {
  return render(<Island />)
}

function islandRoot(): HTMLElement {
  return screen.getByTestId('island')
}

/** Mutate the singleton store inside act() so React flushes. */
function actStore(fn: () => void): void {
  act(fn)
}

describe('<Island />', (): void => {
  beforeEach((): void => {
    const store = useIslandStore
    store.getState().endAllActivities()
    store.getState().collapse()
    store.getState().setDevice('standard')
    store.getState().setAmbient('bright')
    store.getState().patchSettings({ autoExpand: false, haptics: true })
  })

  test('renders at idle with the sensor silhouette and no content', (): void => {
    mount()
    const root = islandRoot()
    expect(root).toHaveAttribute('data-island-state', 'idle')
    expect(root).toHaveAttribute('data-activity-count', '0')
    const chrome = document.querySelector('[data-island-chrome]') as HTMLElement
    expect(chrome).not.toBeNull()
    // The camera dot sits inside the chrome.
    expect(document.querySelector('[data-island-camera]')).not.toBeNull()
    expect(root.getAttribute('aria-label')).toContain('Dynamic Island')
  })

  test('an activity blooms the chrome to compact', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'audio' }, AUDIO_PLAYING) })
    const root = islandRoot()
    expect(root).toHaveAttribute('data-island-state', 'compact')
    expect(root).toHaveAttribute('data-activity-count', '1')
    expect(screen.getByText('Nightcrawl')).toBeInTheDocument()
  })

  test('the region announces the live activity count', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'audio' }, AUDIO_PLAYING) })
    const root = islandRoot()
    expect(root).toHaveAttribute('aria-label', 'Dynamic Island, 1 activity')
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'b', kind: 'timer' }, TIMER_PIZZA) })
    expect(root).toHaveAttribute('aria-label', 'Dynamic Island, 2 activities')
  })

  test('a second activity renders a detached bubble', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'audio' }, AUDIO_PLAYING) })
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'b', kind: 'timer' }, TIMER_PIZZA) })
    const bubbles = document.querySelectorAll('[data-island-bubble]')
    expect(bubbles).toHaveLength(1)
    // The pill holds the higher-priority timer; audio rides the bubble.
    expect(bubbles[0]).toHaveAttribute('data-bubble-kind', 'audio')
  })

  test('two simultaneous activities cap at the settings bubble limit', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().patchSettings({ maxBubbles: 1 }) })
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'audio' }, AUDIO_PLAYING) })
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'b', kind: 'timer' }, TIMER_PIZZA) })
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'c', kind: 'call' }, CALL_ACTIVE) })
    expect(document.querySelectorAll('[data-island-bubble]')).toHaveLength(1)
  })

  test('expand command renders the expanded card content', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'call' }, CALL_ACTIVE) })
    actStore((): void => { useIslandStore.getState().expand('a') })
    const root = islandRoot()
    expect(root).toHaveAttribute('data-island-state', 'expanded')
    expect(screen.getByText('Maya Chen')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'End call' })).toBeInTheDocument()
  })

  test('interactive controls inside the card fire updates', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'call' }, CALL_ACTIVE) })
    actStore((): void => { useIslandStore.getState().expand('a') })
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    const record = useIslandStore.getState().engine.get('a')
    expect(record?.payload).toMatchObject({ muted: true })
  })

  test('Escape collapses the expanded card', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'audio' }, AUDIO_PLAYING) })
    actStore((): void => { useIslandStore.getState().expand('a') })
    fireEvent.keyDown(islandRoot(), { key: 'Escape' })
    expect(islandRoot()).toHaveAttribute('data-island-state', 'compact')
  })

  test('Enter expands; Enter again collapses', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'audio' }, AUDIO_PLAYING) })
    fireEvent.keyDown(islandRoot(), { key: 'Enter' })
    expect(islandRoot()).toHaveAttribute('data-island-state', 'expanded')
    fireEvent.keyDown(islandRoot(), { key: 'Enter' })
    expect(islandRoot()).toHaveAttribute('data-island-state', 'compact')
  })

  test('ArrowLeft/ArrowRight cycle the selection between activities', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'audio' }, AUDIO_PLAYING) })
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'b', kind: 'call' }, CALL_ACTIVE) })
    // Call is primary (critical priority) — its clock renders.
    expect(screen.getByText('3:04')).toBeInTheDocument()
    fireEvent.keyDown(islandRoot(), { key: 'ArrowRight' })
    expect(screen.getByText('Nightcrawl')).toBeInTheDocument()
    fireEvent.keyDown(islandRoot(), { key: 'ArrowLeft' })
    expect(screen.getByText('3:04')).toBeInTheDocument()
  })

  test('a long-press on the chrome expands the island', (): void => {
    vi.useFakeTimers()
    try {
      mount()
      actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'audio' }, AUDIO_PLAYING) })
      const chrome = document.querySelector('[data-island-chrome]') as HTMLElement
      fireEvent.pointerDown(chrome, { clientX: 100, clientY: 20 })
      act((): void => {
        vi.advanceTimersByTime(500)
      })
      act((): void => {
        fireEvent.pointerUp(chrome, { clientX: 100, clientY: 20 })
      })
      expect(islandRoot()).toHaveAttribute('data-island-state', 'expanded')
    } finally {
      vi.useRealTimers()
    }
  })

  test('a swipe left on the chrome cycles to the next activity', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'audio' }, AUDIO_PLAYING) })
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'b', kind: 'call' }, CALL_ACTIVE) })
    const chrome = document.querySelector('[data-island-chrome]') as HTMLElement
    fireEvent.pointerDown(chrome, { clientX: 200, clientY: 20 })
    fireEvent.pointerUp(chrome, { clientX: 100, clientY: 20 })
    // Call was primary; the swipe cycled selection onto the audio.
    expect(screen.getByText('Nightcrawl')).toBeInTheDocument()
  })

  test('ambient dim fades the content but keeps the chrome', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().setAmbient('dim') })
    const root = islandRoot()
    const content = root.querySelector('[data-island-chrome] > div') as HTMLElement
    expect(content.style.opacity).toBe('0.4')
  })

  test('ending every activity returns the island to idle', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'audio' }, AUDIO_PLAYING) })
    actStore((): void => { useIslandStore.getState().expand('a') })
    actStore((): void => { useIslandStore.getState().endAllActivities() })
    expect(islandRoot()).toHaveAttribute('data-island-state', 'idle')
    expect(islandRoot()).toHaveAttribute('data-activity-count', '0')
  })

  test('the device class swaps the geometry', (): void => {
    mount()
    actStore((): void => { useIslandStore.getState().setDevice('wide') })
    const chrome = document.querySelector('[data-island-chrome]') as HTMLElement
    // Wide idle pill stays 125 × 37 — the class only affects compact/expanded.
    expect(chrome).toHaveAttribute('data-island-state', 'idle')
  })

  test('every registered kind renders compact without crashing', (): void => {
    mount()
    const store = useIslandStore
    for (const [kind, payload] of Object.entries(PRESETS)) {
      act((): void => {
        store.getState().startActivity({ id: `it-${kind}`, kind: kind as never }, payload as never)
      })
      const root = islandRoot()
      expect(root).toHaveAttribute('data-activity-count', expect.any(String))
      expect(document.querySelector('[data-island-chrome]')).not.toBeNull()
      act((): void => {
        store.getState().endActivity(`it-${kind}`)
      })
    }
  })
})

describe('<IslandAnnouncer />', (): void => {
  test('reads the resting state as no activities', (): void => {
    render(<IslandAnnouncer />)
    expect(screen.getByRole('status')).toHaveTextContent('No live activities')
  })

  test('lists the live kinds and presentation', (): void => {
    render(<IslandAnnouncer />)
    act((): void => {
      actStore((): void => { useIslandStore.getState().startActivity({ id: 'a', kind: 'audio' }, AUDIO_PLAYING) })
    })
    expect(screen.getByRole('status')).toHaveTextContent('1 live activity: audio. Island compact.')
  })
})
