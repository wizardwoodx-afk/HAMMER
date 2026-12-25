/**
 * Boundary contract of the single capability door. The channel must be in the
 * shared catalog, the request must be the strict version marker, a rogue frame
 * must be refused before the body runs, and the reply must pass the bounded
 * response mirror before it can travel to the renderer.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const frameStub = { url: 'file:///app/index.html' }
const windowStub = { webContents: { mainFrame: frameStub, getURL: () => frameStub.url } }

vi.mock('./window', () => ({
  applyTitleBarTheme: vi.fn(),
  getMainWindow: vi.fn(() => windowStub)
}))

const registrations = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
      registrations.set(channel, listener)
      return undefined as never
    })
  }
}))

import { IPC } from '@shared/ipc'
import { installIpcBoundary, declaredIpcChannels } from './ipcBoundary'
import {
  Schemas,
  handleValidated,
  CothinkCapabilitiesResponseSchema
} from './ipcValidate'
import { getCothinkCapabilities } from './cothinkService/capabilities'

const trusted = { senderFrame: frameStub }
const untrusted = { senderFrame: { url: 'file:///elsewhere/index.html' } }

/** A fully populated reply: every declared section plus `hasData`. */
const fullSnapshot = {
  focus: {
    observed: true,
    verdict: 'aligned',
    driftScore: 0.2,
    contextSwitchesLastHour: 1,
    distractionMinutesLastHour: 2,
    starvingGoalCount: 3,
    overfedGoalCount: 4
  },
  energy: {
    observed: true,
    band: 'moderate',
    availableSpoons: 5,
    confidence: 0.5,
    trend: 0,
    contributorCount: 6
  },
  evolve: {
    observed: true,
    reviewQueueDepth: 1,
    proposalsDrafted: 2,
    proposalsVerified: 3,
    clustersTracked: 4
  },
  capture: {
    observed: true,
    dayCount: 1,
    summaryCount: 2,
    factCount: 3
  },
  pursuit: {
    observed: true,
    campaigns: 1,
    active: 1,
    paused: 0,
    stalled: 0,
    totalStepsLanded: 7
  },
  surfaces: {
    observed: true,
    records: 2,
    quarantined: 0,
    contradictions: 1
  },
  teach: {
    observed: true,
    sessions: 1,
    demonstrations: 3,
    compiled: 1
  },
  devices: {
    observed: true,
    machines: 2,
    online: 1,
    offline: 1,
    journalEntries: 4,
    activeLeases: 1,
    zones: 2
  },
  selfevolve: {
    observed: true,
    dimensions: 3,
    proposals: 2,
    enacted: 1,
    reverted: 0
  },
  ambient: {
    observed: true,
    events: 5,
    signals: 4,
    deduped: 2,
    days: 3
  },
  radar: {
    observed: true,
    sources: 2,
    sweeps: 5,
    finds: 3,
    deduped: 1,
    surfaced: 2,
    held: 0
  },
  assay: {
    observed: true,
    experiments: 2,
    running: 1,
    decided: 1,
    rolledBack: 0,
    kept: 1
  },
  narrative: {
    observed: true,
    briefings: 2,
    threads: 3
  },
  portable: {
    observed: true,
    providers: 2,
    local: 1,
    cloud: 1,
    rules: 3,
    packs: 2
  },
  engine: {
    observed: true,
    modules: 15,
    exports: 400,
    families: 3
  },
  hasData: true
}

installIpcBoundary()

describe('cothink capabilities IPC boundary', () => {
  it('declares the channel and validates the version marker, not raw args', () => {
    expect(declaredIpcChannels().has(IPC.cothinkCapabilities)).toBe(true)

    const body = vi.fn(() => 'ran')
    handleValidated(IPC.cothinkCapabilities, Schemas.cothinkCapabilities, body)
    const listener = registrations.get(IPC.cothinkCapabilities)!

    for (const bad of [undefined, 'version-1', { version: 2 }, { version: 1, filter: 'x' }, null]) {
      expect(() => listener(trusted as never, bad)).toThrow(/Invalid cothink:capabilities input/)
    }
    expect(body, 'no invalid request reached the handler').not.toHaveBeenCalled()

    expect(listener(trusted as never, { version: 1 })).toBe('ran')
    expect(body).toHaveBeenCalledTimes(1)
  })

  it('refuses a rogue frame before the body runs', () => {
    const body = vi.fn(() => 'ran')
    handleValidated(IPC.cothinkCapabilities, Schemas.cothinkCapabilities, body)
    const listener = registrations.get(IPC.cothinkCapabilities)!
    expect(() => listener(untrusted as never, { version: 1 })).toThrow(/Untrusted IPC sender/)
    expect(body).not.toHaveBeenCalled()
  })

  it('bounds the reply and accepts a full snapshot with every section', () => {
    expect(CothinkCapabilitiesResponseSchema.safeParse(fullSnapshot).success).toBe(true)
    expect(CothinkCapabilitiesResponseSchema.safeParse(getCothinkCapabilities()).success).toBe(true)

    const withExtra = { ...fullSnapshot, note: 'anything' }
    expect(CothinkCapabilitiesResponseSchema.safeParse(withExtra).success).toBe(false)

    const outOfRange = {
      ...fullSnapshot,
      focus: { ...fullSnapshot.focus, driftScore: 4 }
    }
    expect(CothinkCapabilitiesResponseSchema.safeParse(outOfRange).success).toBe(false)

    const negativeCount = {
      ...fullSnapshot,
      pursuit: { ...fullSnapshot.pursuit, campaigns: -1 }
    }
    expect(CothinkCapabilitiesResponseSchema.safeParse(negativeCount).success).toBe(false)

    const fractionalCount = {
      ...fullSnapshot,
      devices: { ...fullSnapshot.devices, machines: 1.5 }
    }
    expect(CothinkCapabilitiesResponseSchema.safeParse(fractionalCount).success).toBe(false)

    const wrongBand = {
      ...fullSnapshot,
      energy: { ...fullSnapshot.energy, band: 'unknown' }
    }
    expect(CothinkCapabilitiesResponseSchema.safeParse(wrongBand).success).toBe(false)
  })

  it('refuses content-bearing keys in every section', () => {
    const leaks = [
      { section: 'focus', key: 'goalTitle' },
      { section: 'pursuit', key: 'campaignTitle' },
      { section: 'surfaces', key: 'statement' },
      { section: 'teach', key: 'transcript' },
      { section: 'devices', key: 'handle' },
      { section: 'selfevolve', key: 'proposalTitle' },
      { section: 'ambient', key: 'payload' },
      { section: 'radar', key: 'payload' },
      { section: 'assay', key: 'experimentTitle' },
      { section: 'narrative', key: 'headline' },
      { section: 'portable', key: 'ruleTitle' },
      { section: 'engine', key: 'moduleSource' }
    ] as const

    for (const { section, key } of leaks) {
      const poisoned = {
        ...fullSnapshot,
        [section]: { ...fullSnapshot[section], [key]: 'private-content' }
      }
      expect(
        CothinkCapabilitiesResponseSchema.safeParse(poisoned).success,
        `${section}.${key} must be refused`
      ).toBe(false)
    }
  })

  it('wires the main handler and the preload bridge to the same door', () => {
    const main = readFileSync(join(process.cwd(), 'src/main/ipc.ts'), 'utf8')
    expect(main).toContain(
      'handleValidated(IPC.cothinkCapabilities, Schemas.cothinkCapabilities, () =>'
    )
    expect(main).toContain('CothinkCapabilitiesResponseSchema.parse(getCothinkCapabilities())')

    const preload = readFileSync(join(process.cwd(), 'src/preload/index.ts'), 'utf8')
    expect(preload).toContain('getCothinkCapabilities: (): Promise<CothinkCapabilitiesSnapshot>')
    expect(preload).toContain('ipcRenderer.invoke(IPC.cothinkCapabilities, { version: 1 })')
  })
})
