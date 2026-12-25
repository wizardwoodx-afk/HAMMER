import { afterEach, describe, expect, it } from 'vitest'
import { getProceederBridge } from './bridge'
import type { ProceederBridge } from './bridge'

const fakeBridge: ProceederBridge = {
  run: async () => ({
    ok: true,
    summary: 'done',
    steps: [],
    framesSent: 0,
    framesSkipped: 0,
    mode: 'dry-run'
  }),
  stop: async () => ({ stopped: false }),
  status: async () => ({
    state: 'idle',
    mode: 'dry-run',
    plannerRef: 'demo:scripted',
    framesSent: 0,
    framesSkipped: 0,
    stepsRun: 0,
    journalEntries: 0,
    browser: { searches: 0, opens: 0, acts: 0 }
  }),
  observe: async () => ({
    frame: { id: 'frame-1', width: 800, height: 600, hash: 'hash-1', takenAt: 0 },
    windows: []
  }),
  transcribe: async () => '',
  speak: async () => ({ ok: true }),
  setMode: async () => undefined,
  onEvent: () => () => undefined,
  onConfirm: () => () => undefined,
  answerConfirm: async () => undefined,
  getSettings: async () => ({
    plannerRef: 'demo:scripted',
    mode: 'dry-run',
    countdownSeconds: 10,
    countdown: 10
  }),
  setSettings: async (patch) => ({
    plannerRef: 'demo:scripted',
    mode: 'dry-run',
    countdownSeconds: 10,
    countdown: 10,
    ...patch
  })
}

type WindowScope = { window?: { selfimpulse?: { proceeder?: unknown } } }

function setWindow(value: WindowScope['window']): void {
  ;(globalThis as unknown as WindowScope).window = value
}

afterEach(() => {
  delete (globalThis as unknown as WindowScope).window
})

describe('getProceederBridge', () => {
  it('returns null when no Electron bridge is present', () => {
    expect(getProceederBridge()).toBeNull()
  })

  it('reads window.selfimpulse.proceeder when present', () => {
    setWindow({ selfimpulse: { proceeder: fakeBridge } })
    expect(getProceederBridge()).toBe(fakeBridge)
  })

  it('returns null for a malformed bridge without a run method', () => {
    setWindow({ selfimpulse: { proceeder: { stop: async () => undefined } } })
    expect(getProceederBridge()).toBeNull()
  })

  it('returns null when selfimpulse exists but proceeder does not', () => {
    setWindow({ selfimpulse: {} })
    expect(getProceederBridge()).toBeNull()
  })
})
