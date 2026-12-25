/**
 * Contract of the capability snapshot. The engines are instantiated with real
 * in-memory state; the reader must never invent numbers for an engine that has
 * seen no input, must never leak engine-owned text, and must hand back a value
 * nobody can write to.
 */
import { describe, expect, it } from 'vitest'
import {
  AttentionEventKind,
  FocusGuardian,
  type AttentionEvent,
  type FocusGoal,
  type FocusGoalId
} from '@co-think/focus'
import { EnergyEngine, EnergySignalSource, type EnergySignalSample } from '@co-think/energy'
import { EvolveEngine, OutcomeKind, type Outcome } from '@co-think/evolve'
import { CaptureEngine, type QuickCapture } from '@co-think/capture'
import { PursuitEngine } from '@co-think/pursuit'
import { SurfaceKind, SurfaceSource, SurfaceStore } from '@co-think/surfaces'
import { TeachMode, TeachModeKind } from '@co-think/teach'
import { EvolutionLoop } from '@co-think/selfevolve'
import { AmbientFabric, WorkSurfaceKind } from '@co-think/ambient'
import { RadarEngine } from '@co-think/radar'
import { AssayFramework } from '@co-think/assay'
import { BriefingComposer } from '@co-think/narrative'
import { PortableRuntime, Tier } from '@co-think/portable'
import { createCapabilities, createDeviceView } from './capabilities'
import { engineModuleSummary } from './engineModules'

const NOW = Date.parse('2026-11-19T12:00:00.000Z')

type Engines = Parameters<typeof createCapabilities>[0]

function engines(): Engines {
  return {
    focus: new FocusGuardian(),
    energy: new EnergyEngine(),
    evolve: new EvolveEngine(),
    capture: new CaptureEngine(),
    pursuit: new PursuitEngine(),
    surfaces: new SurfaceStore(),
    teach: new TeachMode(),
    devices: createDeviceView(),
    selfevolve: new EvolutionLoop(),
    ambient: new AmbientFabric(),
    radar: new RadarEngine(),
    assay: new AssayFramework(),
    narrative: new BriefingComposer(),
    portable: new PortableRuntime()
  }
}

/** The new sections, in the order the snapshot declares them. */
const NEW_SECTIONS = [
  'pursuit',
  'surfaces',
  'teach',
  'devices',
  'selfevolve',
  'ambient',
  'radar',
  'assay',
  'narrative',
  'portable'
] as const

describe('uninitialized capability engines', () => {
  it('reports explicit neutral values instead of a borrowed baseline', () => {
    const parts = engines()
    const read = createCapabilities(parts, () => NOW)
    const snapshot = read()

    expect(snapshot).toEqual({
      focus: {
        observed: false,
        verdict: null,
        driftScore: null,
        contextSwitchesLastHour: 0,
        distractionMinutesLastHour: 0,
        starvingGoalCount: 0,
        overfedGoalCount: 0
      },
      energy: {
        observed: false,
        band: null,
        availableSpoons: null,
        confidence: null,
        trend: null,
        contributorCount: 0
      },
      evolve: {
        observed: false,
        reviewQueueDepth: 0,
        proposalsDrafted: 0,
        proposalsVerified: 0,
        clustersTracked: 0
      },
      capture: { observed: false, dayCount: 0, summaryCount: 0, factCount: 0 },
      pursuit: { observed: false, campaigns: 0, active: 0, paused: 0, stalled: 0, totalStepsLanded: 0 },
      surfaces: { observed: false, records: 0, quarantined: 0, contradictions: 0 },
      teach: { observed: false, sessions: 0, demonstrations: 0, compiled: 0 },
      devices: { observed: false, machines: 0, online: 0, offline: 0, journalEntries: 0, activeLeases: 0, zones: 0 },
      selfevolve: { observed: false, dimensions: 0, proposals: 0, enacted: 0, reverted: 0 },
      ambient: { observed: false, events: 0, signals: 0, deduped: 0, days: 0 },
      radar: { observed: false, sources: 0, sweeps: 0, finds: 0, deduped: 0, surfaced: 0, held: 0 },
      assay: { observed: false, experiments: 0, running: 0, decided: 0, rolledBack: 0, kept: 0 },
      narrative: { observed: false, briefings: 0, threads: 0 },
      portable: { observed: false, providers: 0, local: 0, cloud: 0, rules: 0, packs: 0 },
      engine: engineModuleSummary(),
      hasData: false
    })

    // Reading an empty energy engine must not make it compute a borrowed
    // baseline snapshot, and reading focus must not add observations.
    expect(parts.energy.diagnostics().snapshotsComputed).toBe(0)
    expect(parts.focus.observationCount).toBe(0)
    expect(read()).toEqual(snapshot)
  })

  it('is frozen all the way down, with no write handles or engine text', () => {
    const snapshot = createCapabilities(engines(), () => NOW)()
    expect(Object.isFrozen(snapshot)).toBe(true)
    const sections = [snapshot.focus, snapshot.energy, snapshot.evolve, snapshot.capture, snapshot.engine] as object[]
    for (const name of NEW_SECTIONS) sections.push((snapshot as unknown as Record<string, object>)[name])
    for (const section of sections) expect(Object.isFrozen(section)).toBe(true)

    expect(Object.keys(snapshot)).toEqual([
      'focus',
      'energy',
      'evolve',
      'capture',
      ...NEW_SECTIONS,
      'engine',
      'hasData'
    ])
    const serialized = JSON.stringify(snapshot).toLowerCase()
    for (const forbidden of [
      'title',
      'statement',
      'transcript',
      'path',
      'signature',
      'bykind',
      'persurface',
      'bytier',
      'payload',
      'handle'
    ]) {
      expect(serialized).not.toContain(forbidden)
    }
  })

  it('reports the real linked module inventory as a bounded, structural fact', () => {
    const snapshot = createCapabilities(engines(), () => NOW)()
    const engine = snapshot.engine
    expect(Object.keys(engine)).toEqual(['observed', 'modules', 'exports', 'families'])
    expect(engine.observed).toBe(true)
    // The counts are derived from modules actually linked into the build.
    expect(engine.modules).toBeGreaterThan(0)
    expect(engine.exports).toBeGreaterThan(0)
    expect(engine.families).toBeGreaterThan(0)
    for (const value of Object.values(engine)) {
      expect(typeof value === 'boolean' || typeof value === 'number').toBe(true)
    }
    // It is a structural fact, not a user observation, so it never turns the
    // user-data `hasData` flag on by itself.
    expect(snapshot.hasData).toBe(false)
  })
})

describe('populated capability engines', () => {
  it('reads derived counts and bands, never engine-owned text', () => {
    const parts = engines()

    const goal: FocusGoal = {
      id: 'goal_private' as FocusGoalId,
      title: 'private-goal-title',
      createdAt: NOW - 86_400_000,
      progress: 0.2,
      focusWeight: 1,
      archived: false,
      milestones: []
    }
    parts.focus.trackGoal(goal)
    const event: AttentionEvent = {
      at: NOW - 60_000,
      kind: AttentionEventKind.DeepWork,
      minutes: 60,
      goalId: goal.id,
      productive: true,
      label: 'private-goal-title'
    }
    parts.focus.observe(event)

    const signal: EnergySignalSample = {
      source: EnergySignalSource.Sleep,
      value: 7,
      unit: 'hours',
      confidence: 0.9,
      observedAt: NOW - 3_600_000
    }
    expect(parts.energy.ingest(signal).ok).toBe(true)

    const outcome: Outcome = {
      at: NOW,
      subsystem: 'private-subsystem',
      kind: OutcomeKind.Failure,
      detail: 'private-outcome-detail',
      signature: 'private-signature'
    }
    for (let index = 0; index < 3; index += 1) expect(parts.evolve.observe(outcome).ok).toBe(true)

    const quick: QuickCapture = {
      at: NOW,
      modality: 'text',
      text: 'We decided to ship the release on Friday.',
      origin: 'local'
    }
    expect(parts.capture.ingestQuick(quick).ok).toBe(true)

    const read = createCapabilities(parts, () => NOW)
    const snapshot = read()

    expect(snapshot.hasData).toBe(true)
    expect(snapshot.focus.observed).toBe(true)
    expect(snapshot.focus.verdict).toBe('aligned')
    expect(snapshot.focus.driftScore).toBe(0)
    expect(snapshot.focus.starvingGoalCount).toBe(0)

    expect(snapshot.energy.observed).toBe(true)
    expect(snapshot.energy.band).toBe('high')
    expect(snapshot.energy.availableSpoons).toBe(12)
    expect(snapshot.energy.contributorCount).toBe(1)

    expect(snapshot.evolve.observed).toBe(true)
    expect(snapshot.evolve.clustersTracked).toBe(1)
    expect(snapshot.evolve.reviewQueueDepth).toBe(0)

    expect(snapshot.capture.observed).toBe(true)
    expect(snapshot.capture.dayCount).toBe(1)
    expect(snapshot.capture.summaryCount).toBe(1)
    expect(snapshot.capture.factCount).toBeGreaterThanOrEqual(1)

    for (const secret of [
      'private-goal-title',
      'private-subsystem',
      'private-outcome-detail',
      'private-signature',
      'We decided'
    ]) {
      expect(JSON.stringify(snapshot)).not.toContain(secret)
    }

    // Fixed clock: the same engine state reads identically every time.
    expect(read()).toEqual(snapshot)
    // The snapshot is a view, not a control surface: no engine was written to
    // by the read itself (focus observations and captured days are unchanged).
    expect(parts.focus.observationCount).toBe(1)
    expect(parts.capture.diagnostics().days).toBe(1)
  })

  it('derives counts from the new systems without carrying their text', () => {
    const parts = {
      ...engines(),
      ambient: new AmbientFabric({
        permissions: [
          { surface: WorkSurfaceKind.Notes, granted: true, sinceDay: '2020-01-01', note: 'SECRET permission note' }
        ]
      })
    }

    parts.pursuit.register('c1', 'daily-practice', { title: 'SECRET pursuit title', statement: 'SECRET pursuit statement' }, NOW)

    parts.surfaces.write({
      kind: SurfaceKind.Fact,
      statement: 'SECRET surface statement',
      source: SurfaceSource.UserSaid,
      at: NOW,
      payload: { secret: 'SECRET payload' }
    })

    parts.teach.beginSession('SECRET teach title', TeachModeKind.Live, NOW)

    parts.selfevolve.setLevel('L4-enact-small-auto')

    parts.ambient.ingest({
      id: 'item-1',
      surface: WorkSurfaceKind.Notes,
      at: NOW,
      title: 'SECRET ambient title',
      body: 'SECRET ambient body',
      participants: ['SECRET participant']
    })

    const experiment = parts.assay.start('SECRET assay hypothesis', 'SECRET change spec', true, 'metric', 1, 14, NOW)
    expect(experiment).not.toBeNull()

    parts.portable.setRules([
      { workClass: 'draft', preferred: 'local-small', fallbacks: [], tier: Tier.Local, reason: 'SECRET rule reason' }
    ])
    parts.portable.importPack(parts.portable.buildPack(['preferences'], [], NOW))

    const snapshot = createCapabilities(parts, () => NOW)()

    expect(snapshot.pursuit).toMatchObject({ observed: true, campaigns: 1, active: 0, totalStepsLanded: 0 })
    expect(snapshot.surfaces).toEqual({ observed: true, records: 1, quarantined: 0, contradictions: 0 })
    expect(snapshot.teach).toEqual({ observed: true, sessions: 1, demonstrations: 0, compiled: 0 })
    expect(snapshot.ambient).toMatchObject({ observed: true, events: 1, days: 1 })
    expect(snapshot.assay).toEqual({ observed: true, experiments: 1, running: 1, decided: 0, rolledBack: 0, kept: 0 })
    expect(snapshot.portable).toEqual({ observed: true, providers: 0, local: 0, cloud: 0, rules: 1, packs: 1 })

    // The self-evolve level is not carried; the section stays a count view.
    expect(snapshot.selfevolve).toEqual({ observed: false, dimensions: 0, proposals: 0, enacted: 0, reverted: 0 })
    // Systems with no data stay honest even beside populated ones.
    expect(snapshot.devices.observed).toBe(false)
    expect(snapshot.radar.observed).toBe(false)
    expect(snapshot.narrative.observed).toBe(false)
    expect(snapshot.hasData).toBe(true)

    const serialized = JSON.stringify(snapshot)
    for (const secret of [
      'SECRET pursuit title',
      'SECRET pursuit statement',
      'SECRET surface statement',
      'SECRET payload',
      'SECRET teach title',
      'SECRET permission note',
      'SECRET ambient title',
      'SECRET ambient body',
      'SECRET participant',
      'SECRET assay hypothesis',
      'SECRET change spec',
      'SECRET rule reason'
    ]) {
      expect(serialized).not.toContain(secret)
    }
  })

  it('keeps every new section a closed set of counts and a boolean', () => {
    const snapshot = createCapabilities(engines(), () => NOW)()
    const expected: Record<string, string[]> = {
      pursuit: ['observed', 'campaigns', 'active', 'paused', 'stalled', 'totalStepsLanded'],
      surfaces: ['observed', 'records', 'quarantined', 'contradictions'],
      teach: ['observed', 'sessions', 'demonstrations', 'compiled'],
      devices: ['observed', 'machines', 'online', 'offline', 'journalEntries', 'activeLeases', 'zones'],
      selfevolve: ['observed', 'dimensions', 'proposals', 'enacted', 'reverted'],
      ambient: ['observed', 'events', 'signals', 'deduped', 'days'],
      radar: ['observed', 'sources', 'sweeps', 'finds', 'deduped', 'surfaced', 'held'],
      assay: ['observed', 'experiments', 'running', 'decided', 'rolledBack', 'kept'],
      narrative: ['observed', 'briefings', 'threads'],
      portable: ['observed', 'providers', 'local', 'cloud', 'rules', 'packs']
    }
    for (const name of NEW_SECTIONS) {
      const section = (snapshot as unknown as Record<string, object>)[name]
      expect(Object.keys(section)).toEqual(expected[name])
      for (const value of Object.values(section)) {
        expect(typeof value === 'boolean' || typeof value === 'number').toBe(true)
      }
    }
  })
})
