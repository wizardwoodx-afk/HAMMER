/**
 * Dynamic Island accessibility tests.
 *
 * The a11y contract: the island is a complementary region with a
 * polite live channel, every interactive control is reachable and
 * named, the keyboard parity is exact (Enter/Space/Escape/arrows),
 * focus never lands on decorative chrome, and the screen-reader
 * text mirrors what matters (activity count, state, dismissals).
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'
import { Island, IslandAnnouncer } from './Island'
import { IslandProvider } from './IslandProvider'
import { IslandStatusBar } from './IslandStatusBar'
import { useIslandStore } from './store'
import './activities/register-all'
import { AUDIO_PLAYING, CALL_ACTIVE, TIMER_PIZZA } from './presets'

afterEach((): void => {
  act((): void => {
    useIslandStore.getState().endAllActivities()
    useIslandStore.getState().collapse()
    useIslandStore.getState().setAmbient('bright')
    useIslandStore.getState().patchSettings({ haptics: true })
  })
})

describe('landmark + live region', (): void => {
  test('the island is a complementary landmark with a label', (): void => {
    render(<Island />)
    const island = screen.getByTestId('island')
    expect(island).toHaveAttribute('role', 'complementary')
    expect(island.getAttribute('aria-label')).toContain('Dynamic Island')
  })

  test('the live channel is polite, not assertive', (): void => {
    render(<Island />)
    expect(screen.getByTestId('island')).toHaveAttribute('aria-live', 'polite')
  })

  test('the region announces stacking in words', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'a11y-1', kind: 'audio' }, AUDIO_PLAYING)
      useIslandStore.getState().startActivity({ id: 'a11y-2', kind: 'timer' }, TIMER_PIZZA)
    })
    expect(screen.getByTestId('island')).toHaveAttribute('aria-label', 'Dynamic Island, 2 activities')
  })

  test('the announcer reads the resting state', (): void => {
    render(<IslandAnnouncer />)
    expect(screen.getByRole('status')).toHaveTextContent('No live activities')
  })

  test('the announcer names every live kind', (): void => {
    render(<IslandAnnouncer />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'a11y-1', kind: 'audio' }, AUDIO_PLAYING)
      useIslandStore.getState().startActivity({ id: 'a11y-2', kind: 'call' }, CALL_ACTIVE)
    })
    expect(screen.getByRole('status')).toHaveTextContent('2 live activities: call, audio')
  })
})

describe('keyboard parity', (): void => {
  test('the island root is focusable', (): void => {
    render(<Island />)
    expect(screen.getByTestId('island')).toHaveAttribute('tabindex', '0')
  })

  test('Enter expands an activity; Enter again collapses', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'kb-1', kind: 'audio' }, AUDIO_PLAYING)
    })
    const island = screen.getByTestId('island')
    act((): void => {
      fireEvent.keyDown(island, { key: 'Enter' })
    })
    expect(useIslandStore.getState().state).toBe('expanded')
    act((): void => {
      fireEvent.keyDown(island, { key: 'Enter' })
    })
    expect(useIslandStore.getState().state).toBe('compact')
  })

  test('Space works like Enter', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'kb-2', kind: 'audio' }, AUDIO_PLAYING)
    })
    act((): void => {
      fireEvent.keyDown(screen.getByTestId('island'), { key: ' ' })
    })
    expect(useIslandStore.getState().state).toBe('expanded')
  })

  test('Escape collapses from maximal too', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'kb-3', kind: 'audio' }, AUDIO_PLAYING)
      useIslandStore.getState().expand('kb-3')
      useIslandStore.getState().maximize()
    })
    act((): void => {
      fireEvent.keyDown(screen.getByTestId('island'), { key: 'Escape' })
    })
    expect(useIslandStore.getState().state).toBe('compact')
  })

  test('arrows cycle without expanding', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'kb-4', kind: 'audio' }, AUDIO_PLAYING)
      useIslandStore.getState().startActivity({ id: 'kb-5', kind: 'call' }, CALL_ACTIVE)
    })
    const island = screen.getByTestId('island')
    act((): void => {
      fireEvent.keyDown(island, { key: 'ArrowRight' })
    })
    expect(useIslandStore.getState().state).toBe('compact')
    expect(useIslandStore.getState().selectedId).toBe('kb-4')
    act((): void => {
      fireEvent.keyDown(island, { key: 'ArrowLeft' })
    })
    expect(useIslandStore.getState().selectedId).toBe('kb-5')
  })
})

describe('control accessibility', (): void => {
  test('expanded controls expose accessible names', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'ctl-1', kind: 'call' }, CALL_ACTIVE)
      useIslandStore.getState().expand('ctl-1')
    })
    expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'FaceTime video' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'End call' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dial 5' })).toBeInTheDocument()
  })

  test('progress surfaces carry values', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'ctl-2', kind: 'sync' }, {
        jobName: 'Dataset 7 → lake',
        totalFiles: 128,
        doneFiles: 96,
        state: 'uploading',
        speedLabel: '42 MB/s',
        etaLabel: '18s'
      })
      useIslandStore.getState().expand('ctl-2')
    })
    const bar = screen.getByRole('progressbar', { name: 'Sync progress' })
    expect(bar).toHaveAttribute('aria-valuenow', '75')
    expect(bar).toHaveAttribute('aria-valuemin', '0')
    expect(bar).toHaveAttribute('aria-valuemax', '100')
  })

  test('the scrubber and volume sliders expose slider semantics', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'ctl-3', kind: 'audio' }, AUDIO_PLAYING)
      useIslandStore.getState().expand('ctl-3')
    })
    const scrubber = screen.getByRole('slider', { name: 'Track position' })
    expect(scrubber).toHaveAttribute('aria-valuemin', '0')
    expect(scrubber).toHaveAttribute('aria-valuemax', '214')
    expect(scrubber.getAttribute('aria-valuenow')).toBe('72')
    const volume = screen.getByRole('slider', { name: 'Volume' })
    expect(volume.getAttribute('aria-valuenow')).toBe('62')
  })

  test('decorative chrome stays aria-hidden or unlabeled', (): void => {
    render(<Island />)
    const camera = document.querySelector('[data-island-camera]')
    expect(camera).toHaveAttribute('aria-hidden', 'true')
  })

  test('the status bar meters name their values', (): void => {
    render(<IslandStatusBar now={new Date('2026-05-01T09:41:00').getTime()} batteryLevel={44} signalBars={2} />)
    expect(screen.getByRole('img', { name: 'Battery 44 percent' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Signal 2 of 4' })).toBeInTheDocument()
  })
})

describe('haptic + ambient a11y', (): void => {
  test('haptics off suppress the pulse ring', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().patchSettings({ haptics: false })
      useIslandStore.getState().pulseHaptic('heavy')
    })
    expect(document.querySelector('[data-island-pulse]')).toBeNull()
  })

  test('ambient dim is opacity only — content still reads', (): void => {
    render(<Island />)
    act((): void => {
      useIslandStore.getState().startActivity({ id: 'amb-1', kind: 'audio' }, AUDIO_PLAYING)
      useIslandStore.getState().setAmbient('dim')
    })
    expect(screen.getByText('Nightcrawl')).toBeInTheDocument()
    // The content layer scales opacity to 0.4 under ambient dim.
    const chrome = document.querySelector('[data-island-chrome]') as HTMLElement
    const content = chrome.querySelector('div[style*="transform"]') as HTMLElement | null
    expect(content?.style.opacity).toBe('0.4')
  })

  test('the provider warns nothing and renders islands in isolation', (): void => {
    render(
      <IslandProvider>
        <Island />
      </IslandProvider>
    )
    expect(screen.getByTestId('island')).toHaveAttribute('data-island-state', 'idle')
  })
})
