/**
 * Dynamic Island store tests — the presentation state machine.
 *
 * The store is the single source of transition legality: idle only
 * grows to compact/minimal, compact expands, expanded collapses back
 * to resting, the selection cycles, and ended activities fall out of
 * the mirrored list automatically.
 */

import { beforeEach, describe, expect, test } from 'vitest'
import { DEFAULT_ISLAND_SETTINGS, createIslandStore, needsMinimal } from './store'

const CALL = {
  caller: 'Maya Chen',
  service: 'FaceTime',
  status: 'active' as const,
  elapsedSeconds: 12,
  muted: false,
  video: false
}

const AUDIO = {
  track: 'Nightcrawl',
  artist: 'Faye Webster',
  playing: true,
  positionSeconds: 72,
  durationSeconds: 214,
  volume: 0.6,
  source: 'Music'
}

describe('island store', (): void => {
  let store: ReturnType<typeof createIslandStore>

  beforeEach((): void => {
    store = createIslandStore()
  })

  test('a fresh island rests at idle with nothing selected', (): void => {
    const state = store.getState()
    expect(state.state).toBe('idle')
    expect(state.activities).toHaveLength(0)
    expect(state.selectedId).toBeNull()
    expect(state.expandedId).toBeNull()
    expect(state.settings).toEqual(DEFAULT_ISLAND_SETTINGS)
  })

  test('starting an activity rests the island at compact and selects it', (): void => {
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    const state = store.getState()
    expect(state.activities).toHaveLength(1)
    expect(state.state).toBe('compact')
    expect(state.selectedId).toBe('call-1')
  })

  test('the priority table decides the attached activity', (): void => {
    store.getState().startActivity({ id: 'audio-1', kind: 'audio' }, AUDIO)
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    const state = store.getState()
    expect(state.selectedId).toBe('call-1')
    expect(state.activities[0].kind).toBe('call')
  })

  test('expand grows to expanded with the target owning the card', (): void => {
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    store.getState().expand('call-1')
    const state = store.getState()
    expect(state.state).toBe('expanded')
    expect(state.expandedId).toBe('call-1')
  })

  test('expand without an id takes the primary', (): void => {
    store.getState().startActivity({ id: 'audio-1', kind: 'audio' }, AUDIO)
    store.getState().expand()
    expect(store.getState().expandedId).toBe('audio-1')
  })

  test('expand on an empty stack is refused', (): void => {
    store.getState().expand('anything')
    expect(store.getState().state).toBe('idle')
  })

  test('collapse returns to resting and clears the expanded id', (): void => {
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    store.getState().expand('call-1')
    store.getState().collapse()
    const state = store.getState()
    expect(state.state).toBe('compact')
    expect(state.expandedId).toBeNull()
  })

  test('maximize lifts the expanded card to the lock-screen banner', (): void => {
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    store.getState().expand('call-1')
    store.getState().maximize()
    expect(store.getState().state).toBe('maximal')
  })

  test('ending everything collapses the island to idle', (): void => {
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    store.getState().expand('call-1')
    store.getState().endActivity('call-1')
    const state = store.getState()
    expect(state.state).toBe('idle')
    expect(state.activities).toHaveLength(0)
  })

  test('ending the expanded activity collapses the presentation', (): void => {
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    store.getState().startActivity({ id: 'audio-1', kind: 'audio' }, AUDIO)
    store.getState().expand('call-1')
    store.getState().endActivity('call-1')
    const state = store.getState()
    expect(state.state).toBe('compact')
    expect(state.expandedId).toBeNull()
    expect(state.activities).toHaveLength(1)
  })

  test('selection cycles forward and backward through the stack', (): void => {
    store.getState().startActivity({ id: 'audio-1', kind: 'audio' }, AUDIO)
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    expect(store.getState().selectedId).toBe('call-1')
    store.getState().cycleSelection(1)
    expect(store.getState().selectedId).toBe('audio-1')
    store.getState().cycleSelection(1)
    expect(store.getState().selectedId).toBe('call-1')
    store.getState().cycleSelection(-1)
    expect(store.getState().selectedId).toBe('audio-1')
  })

  test('cycling a single activity is a no-op', (): void => {
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    store.getState().cycleSelection()
    expect(store.getState().selectedId).toBe('call-1')
  })

  test('select picks a stack member', (): void => {
    store.getState().startActivity({ id: 'audio-1', kind: 'audio' }, AUDIO)
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    store.getState().select('audio-1')
    expect(store.getState().selectedId).toBe('audio-1')
  })

  test('dismiss ends with the dismissed disposition and collapses if expanded', (): void => {
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    store.getState().expand('call-1')
    store.getState().dismiss('call-1')
    const state = store.getState()
    expect(state.activities).toHaveLength(0)
    expect(state.state).toBe('idle')
    expect(store.getState().engine.wasDismissed('call-1')).toBe(true)
  })

  test('updates mirror into the activities list', (): void => {
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    store.getState().updateActivity('call-1', { ...CALL, muted: true })
    const state = store.getState()
    expect(state.activities[0].payload).toMatchObject({ muted: true })
    expect(state.activities[0].revision).toBe(2)
  })

  test('endAllActivities empties the stack', (): void => {
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    store.getState().startActivity({ id: 'audio-1', kind: 'audio' }, AUDIO)
    store.getState().endAllActivities()
    expect(store.getState().activities).toHaveLength(0)
  })

  test('environment switches persist', (): void => {
    store.getState().setDevice('wide')
    store.getState().setAmbient('dim')
    store.getState().patchSettings({ autoExpand: true, haptics: false })
    const state = store.getState()
    expect(state.device).toBe('wide')
    expect(state.ambient).toBe('dim')
    expect(state.settings.autoExpand).toBe(true)
    expect(state.settings.haptics).toBe(false)
  })

  test('pulseHaptic sequences monotonically', (): void => {
    store.getState().pulseHaptic('light')
    const first = store.getState().pulse
    store.getState().pulseHaptic('heavy')
    const second = store.getState().pulse
    expect(second?.sequence).toBe((first?.sequence ?? 0) + 1)
    expect(second?.kind).toBe('heavy')
  })

  test('auto-expand promotes a starting activity straight to expanded', (): void => {
    store.getState().patchSettings({ autoExpand: true })
    store.getState().startActivity({ id: 'call-1', kind: 'call' }, CALL)
    const state = store.getState()
    expect(state.state).toBe('expanded')
    expect(state.expandedId).toBe('call-1')
  })

  test('a lone badge-style activity rests at minimal', (): void => {
    store.getState().startActivity({ id: 'torch-1', kind: 'flashlight' }, { on: true, level: 0.8 })
    expect(needsMinimal(store.getState().activities[0])).toBe(true)
  })

  test('invalid starts surface as undefined, not throws', (): void => {
    const result = store.getState().startActivity({ id: '', kind: 'call' }, CALL)
    expect(result).toBeUndefined()
    expect(store.getState().activities).toHaveLength(0)
  })
})
