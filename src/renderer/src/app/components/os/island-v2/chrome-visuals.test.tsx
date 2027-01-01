/**
 * Dynamic Island chrome visual integration tests — the behaviors the
 * upgraded shell adds on top of the original choreography: the
 * shadow ladder on the chrome, the camera optics, the ambient cast,
 * the Apple Intelligence halo, the privacy dot (iOS 18.4), the
 * specular rim, hover/press affordances and the gooey takeover.
 */

import { act, fireEvent, render } from '@testing-library/react'
import { beforeEach, describe, expect, test } from 'vitest'
import { Island } from './Island'
import { useIslandStore } from './store'
import { AUDIO_PLAYING, CALL_ACTIVE } from './presets'
import type { ActivityKind } from './types'

function mount(): ReturnType<typeof render> {
  // No provider, like the shell's own suite: the island binds to
  // the module singleton, which these tests drive directly.
  return render(<Island />)
}

function start(id: string, kind: ActivityKind, payload: unknown): void {
  act((): void => {
    useIslandStore.getState().startActivity({ id, kind }, payload as never)
  })
}

describe('the shadow ladder on the chrome', (): void => {
  beforeEach((): void => {
    act((): void => {
      useIslandStore.getState().endAllActivities()
    })
  })

  test('idle chrome casts no shadow — the island is the screen', (): void => {
    mount()
    const chrome = document.querySelector('[data-island-chrome]') as HTMLElement
    expect(chrome.style.boxShadow).toBe('none')
  })

  test('a compact activity casts the two-layer treatment', (): void => {
    mount()
    start('a', 'audio', AUDIO_PLAYING)
    const chrome = document.querySelector('[data-island-chrome]') as HTMLElement
    expect(chrome.style.boxShadow).not.toBe('none')
    expect(chrome.style.boxShadow.split(',').length).toBeGreaterThanOrEqual(2)
  })
})

describe('the camera optics', (): void => {
  test('the lens paints a coating and the proximity dot', (): void => {
    mount()
    const camera = document.querySelector('[data-island-camera]') as HTMLElement
    expect(camera).not.toBeNull()
    expect(document.querySelector('[data-island-camera-coating]')).not.toBeNull()
    expect(document.querySelector('[data-island-proximity]')).not.toBeNull()
  })
})

describe('the ambient cast', (): void => {
  beforeEach((): void => {
    act((): void => {
      useIslandStore.getState().endAllActivities()
    })
  })

  test('an active activity casts its accent beneath the chrome', (): void => {
    mount()
    expect(document.querySelector('[data-island-ambient-glow]')).toBeNull()
    start('a', 'audio', AUDIO_PLAYING)
    const glow = document.querySelector('[data-island-ambient-glow]') as HTMLElement
    expect(glow).not.toBeNull()
  })

  test('the cast can be turned off by settings', (): void => {
    mount()
    act((): void => {
      useIslandStore.getState().patchSettings({ ambientGlow: false })
      useIslandStore.getState().endAllActivities()
      useIslandStore.getState().startActivity({ id: 'a', kind: 'audio' }, AUDIO_PLAYING)
    })
    expect(document.querySelector('[data-island-ambient-glow]')).toBeNull()
    act((): void => {
      useIslandStore.getState().patchSettings({ ambientGlow: true })
    })
  })
})

describe('the Apple Intelligence halo', (): void => {
  beforeEach((): void => {
    act((): void => {
      useIslandStore.getState().endAllActivities()
    })
  })

  test('a translate activity lights the Siri glow', (): void => {
    mount()
    expect(document.querySelector('[data-island-siri-glow]')).toBeNull()
    act((): void => {
      useIslandStore.getState().startActivity(
        { id: 't', kind: 'translate' },
        { sourcePhrase: 'hi', translatedPhrase: 'hola', sourceLanguage: 'English', targetLanguage: 'Spanish', state: 'idle' } as never
      )
    })
    expect(document.querySelector('[data-island-siri-glow]')).not.toBeNull()
  })

  test('a plain audio activity never lights it', (): void => {
    mount()
    start('a', 'audio', AUDIO_PLAYING)
    expect(document.querySelector('[data-island-siri-glow]')).toBeNull()
  })
})

describe('the privacy dot (iOS 18.4)', (): void => {
  beforeEach((): void => {
    act((): void => {
      useIslandStore.getState().endAllActivities()
    })
  })

  test('a recording activity parks the green mic dot beside the island', (): void => {
    mount()
    expect(document.querySelector('[data-island-privacy-dot]')).toBeNull()
    start('r', 'recording', { elapsedSeconds: 45 })
    const dot = document.querySelector('[data-island-privacy-dot]') as HTMLElement
    expect(dot).not.toBeNull()
    expect(dot.getAttribute('data-sensor')).toBe('microphone')
  })

  test('face id paints the camera-orange dot', (): void => {
    mount()
    act((): void => {
      useIslandStore.getState().startActivity(
        { id: 'f', kind: 'faceid' },
        { purpose: 'iPhone', status: 'scanning', scanProgress: 0.4 } as never
      )
    })
    const dot = document.querySelector('[data-island-privacy-dot]') as HTMLElement
    expect(dot.getAttribute('data-sensor')).toBe('camera')
  })
})

describe('the specular rim', (): void => {
  test('the chrome wears the edge light', (): void => {
    mount()
    expect(document.querySelector('[data-island-edge-light]')).not.toBeNull()
  })
})

describe('the liquid merge', (): void => {
  beforeEach((): void => {
    act((): void => {
      useIslandStore.getState().endAllActivities()
    })
  })

  test('two activities engage the gooey shape layer', (): void => {
    mount()
    expect(document.querySelector('[data-island-gooey-shapes]')).toBeNull()
    start('a', 'call', CALL_ACTIVE)
    start('b', 'audio', AUDIO_PLAYING)
    expect(document.querySelector('[data-island-gooey-shapes]')).not.toBeNull()
    // The interactive chrome goes transparent — the mass is the shape layer's job.
    const chrome = document.querySelector('[data-island-chrome]') as HTMLElement
    expect(chrome.style.background).toBe('transparent')
  })

  test('one activity never filters — the pill is already perfect', (): void => {
    mount()
    start('a', 'audio', AUDIO_PLAYING)
    expect(document.querySelector('[data-island-gooey-shapes]')).toBeNull()
    const chrome = document.querySelector('[data-island-chrome]') as HTMLElement
    expect(chrome.style.background).not.toBe('transparent')
  })

  test('gooey off keeps black chrome even with bubbles', (): void => {
    mount()
    act((): void => {
      useIslandStore.getState().patchSettings({ gooey: false })
      useIslandStore.getState().startActivity({ id: 'a', kind: 'call' }, CALL_ACTIVE)
      useIslandStore.getState().startActivity({ id: 'b', kind: 'audio' }, AUDIO_PLAYING)
    })
    expect(document.querySelector('[data-island-gooey-shapes]')).toBeNull()
    const chrome = document.querySelector('[data-island-chrome]') as HTMLElement
    expect(chrome.style.background).not.toBe('transparent')
  })
})

describe('pointer affordances', (): void => {
  beforeEach((): void => {
    act((): void => {
      useIslandStore.getState().endAllActivities()
    })
  })

  test('the chrome cursor invites interaction while activities run', (): void => {
    mount()
    const chrome = document.querySelector('[data-island-chrome]') as HTMLElement
    expect(chrome.style.cursor).toBe('default')
    start('a', 'audio', AUDIO_PLAYING)
    expect(chrome.style.cursor).toBe('pointer')
  })

  test('a bubble tap reaches the recognizer and activates (the iOS contract)', (): void => {
    mount()
    start('a', 'call', CALL_ACTIVE)
    start('b', 'audio', AUDIO_PLAYING)
    const bubble = document.querySelector('[data-island-bubble]') as HTMLElement
    expect(bubble).not.toBeNull()
    fireEvent.pointerDown(bubble, { clientX: 40, clientY: 20 })
    fireEvent.pointerUp(bubble, { clientX: 40, clientY: 20 })
    // A tap activates the island — exactly like tapping the chrome.
    expect(document.querySelector('[data-island-chrome]')?.getAttribute('data-island-state')).toBe('expanded')
  })
})
