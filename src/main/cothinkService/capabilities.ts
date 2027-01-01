/**
 * Read-only capability snapshot over the in-process Home engines.
 *
 * Every engine owns its own in-memory state. Nothing here observes the screen,
 * the network or the filesystem, and nothing here mutates engine state to make
 * the surface look populated: an engine that has seen no input reports null
 * numbers, zero counts and `observed: false`. The reply is made read-only with
 * `Object.freeze` and carries derived counts only — never a title, a statement,
 * a path, a key handle, a payload or an identifier.
 *
 * Each system is instantiated once by the shared systems runtime with an
 * in-memory, no-op binding. Its section is derived from that system's own
 * diagnostics or counts, so an empty binding reads as zero counts and
 * `observed: false` rather than a borrowed baseline. Operations write to the
 * same instances this reader sees.
 */

import { describeEnergyBand, type EnergyEngine, type EnergySnapshot } from '@co-think/energy'
import { deviceDiagnostics } from '@co-think/devices'
import type { FocusGuardian } from '@co-think/focus'
import type { EvolveEngine } from '@co-think/evolve'
import type { CaptureEngine } from '@co-think/capture'
import type { PursuitEngine } from '@co-think/pursuit'
import type { SurfaceStore } from '@co-think/surfaces'
import type { TeachMode } from '@co-think/teach'
import type { EvolutionLoop } from '@co-think/selfevolve'
import type { AmbientFabric } from '@co-think/ambient'
import type { RadarEngine } from '@co-think/radar'
import type { AssayFramework } from '@co-think/assay'
import type { BriefingComposer } from '@co-think/narrative'
import type { PortableRuntime } from '@co-think/portable'
import type {
  CothinkCapabilitiesSnapshot,
  CothinkCaptureSummary,
  CothinkEnergySummary,
  CothinkEvolveSummary,
  CothinkFocusSummary
} from '@shared/types'
import {
  createDeviceView,
  getSharedRuntime,
  type CapabilityEngines,
  type DeviceView
} from './systemsRuntime'
import { engineModuleSummary } from './engineModules'

export { createDeviceView }
export type { CapabilityEngines, DeviceMachineView, DeviceView } from './systemsRuntime'

export interface CothinkPursuitSummary {
  readonly observed: boolean
  readonly campaigns: number
  readonly active: number
  readonly paused: number
  readonly stalled: number
  readonly totalStepsLanded: number
}

export interface CothinkSurfacesSummary {
  readonly observed: boolean
  readonly records: number
  readonly quarantined: number
  readonly contradictions: number
}

export interface CothinkTeachSummary {
  readonly observed: boolean
  readonly sessions: number
  readonly demonstrations: number
  readonly compiled: number
}

export interface CothinkDevicesSummary {
  readonly observed: boolean
  readonly machines: number
  readonly online: number
  readonly offline: number
  readonly journalEntries: number
  readonly activeLeases: number
  readonly zones: number
}

export interface CothinkSelfevolveSummary {
  readonly observed: boolean
  readonly dimensions: number
  readonly proposals: number
  readonly enacted: number
  readonly reverted: number
}

export interface CothinkAmbientSummary {
  readonly observed: boolean
  readonly events: number
  readonly signals: number
  readonly deduped: number
  readonly days: number
}

export interface CothinkRadarSummary {
  readonly observed: boolean
  readonly sources: number
  readonly sweeps: number
  readonly finds: number
  readonly deduped: number
  readonly surfaced: number
  readonly held: number
}

export interface CothinkAssaySummary {
  readonly observed: boolean
  readonly experiments: number
  readonly running: number
  readonly decided: number
  readonly rolledBack: number
  readonly kept: number
}

export interface CothinkNarrativeSummary {
  readonly observed: boolean
  readonly briefings: number
  readonly threads: number
}

export interface CothinkPortableSummary {
  readonly observed: boolean
  readonly providers: number
  readonly local: number
  readonly cloud: number
  readonly rules: number
  readonly packs: number
}

/** The original four sections plus the neutral summaries of the new systems. */
export interface CothinkSystemsSnapshot extends CothinkCapabilitiesSnapshot {
  readonly pursuit: CothinkPursuitSummary
  readonly surfaces: CothinkSurfacesSummary
  readonly teach: CothinkTeachSummary
  readonly devices: CothinkDevicesSummary
  readonly selfevolve: CothinkSelfevolveSummary
  readonly ambient: CothinkAmbientSummary
  readonly radar: CothinkRadarSummary
  readonly assay: CothinkAssaySummary
  readonly narrative: CothinkNarrativeSummary
  readonly portable: CothinkPortableSummary
}

function freeze<T extends object>(value: T): T {
  return Object.freeze(value)
}

/**
 * Build a snapshot reader over a given set of engines.
 *
 * `now` is injectable so the same engine state reads identically in a test;
 * the app uses `Date.now`. Focus reads `report()` (a pure computation), and
 * energy reads `snapshot()` only when a real signal has been ingested, so an
 * uninitialized engine is never nudged into producing a borrowed baseline.
 */
export function createCapabilities(
  engines: CapabilityEngines,
  now: () => number = Date.now
): () => CothinkSystemsSnapshot {
  return () => {
    const at = now()
    const focus = focusSummary(engines.focus, at)
    const energy = energySummary(engines.energy, at)
    const evolve = evolveSummary(engines.evolve)
    const capture = captureSummary(engines.capture)
    const pursuit = pursuitSummary(engines.pursuit)
    const surfaces = surfacesSummary(engines.surfaces)
    const teach = teachSummary(engines.teach)
    const devices = devicesSummary(engines.devices, at)
    const selfevolve = selfevolveSummary(engines.selfevolve)
    const ambient = ambientSummary(engines.ambient)
    const radar = radarSummary(engines.radar)
    const assay = assaySummary(engines.assay)
    const narrative = narrativeSummary(engines.narrative)
    const portable = portableSummary(engines.portable)
    // A structural fact about this build, not a user observation: included in
    // the reply but deliberately excluded from `hasData` below.
    const engine = engineModuleSummary()
    return freeze({
      focus,
      energy,
      evolve,
      capture,
      pursuit,
      surfaces,
      teach,
      devices,
      selfevolve,
      ambient,
      radar,
      assay,
      narrative,
      portable,
      engine,
      hasData:
        focus.observed ||
        energy.observed ||
        evolve.observed ||
        capture.observed ||
        pursuit.observed ||
        surfaces.observed ||
        teach.observed ||
        devices.observed ||
        selfevolve.observed ||
        ambient.observed ||
        radar.observed ||
        assay.observed ||
        narrative.observed ||
        portable.observed
    })
  }
}

function focusSummary(guardian: FocusGuardian, at: number): CothinkFocusSummary {
  if (guardian.observationCount === 0) {
    return freeze({
      observed: false,
      verdict: null,
      driftScore: null,
      contextSwitchesLastHour: 0,
      distractionMinutesLastHour: 0,
      starvingGoalCount: 0,
      overfedGoalCount: 0
    })
  }
  const report = guardian.report(at)
  return freeze({
    observed: true,
    verdict: report.verdict,
    driftScore: report.driftScore,
    contextSwitchesLastHour: report.contextSwitchesLastHour,
    distractionMinutesLastHour: report.distractionMinutesLastHour,
    // Counts only: the report's goal objects carry titles and descriptions.
    starvingGoalCount: report.starvingGoals.length,
    overfedGoalCount: report.overfedGoals.length
  })
}

function energySummary(engine: EnergyEngine, at: number): CothinkEnergySummary {
  if (engine.diagnostics().signalsIngested === 0) {
    return freeze({
      observed: false,
      band: null,
      availableSpoons: null,
      confidence: null,
      trend: null,
      contributorCount: 0
    })
  }
  const snapshot = engine.snapshot(at)
  return freeze({
    observed: true,
    band: energyBand(snapshot),
    availableSpoons: snapshot.availableSpoons,
    confidence: snapshot.confidence,
    trend: snapshot.trend,
    contributorCount: snapshot.contributors.length
  })
}

function evolveSummary(engine: EvolveEngine): CothinkEvolveSummary {
  const diagnostics = engine.diagnostics()
  if (diagnostics.outcomesObserved === 0) {
    return freeze({
      observed: false,
      reviewQueueDepth: 0,
      proposalsDrafted: 0,
      proposalsVerified: 0,
      clustersTracked: 0
    })
  }
  return freeze({
    observed: true,
    reviewQueueDepth: diagnostics.reviewQueueDepth,
    proposalsDrafted: diagnostics.proposalsDrafted,
    proposalsVerified: diagnostics.proposalsVerified,
    clustersTracked: diagnostics.clustersTracked
  })
}

function captureSummary(engine: CaptureEngine): CothinkCaptureSummary {
  const diagnostics = engine.diagnostics()
  if (diagnostics.days === 0) {
    return freeze({
      observed: false,
      dayCount: 0,
      summaryCount: 0,
      factCount: 0
    })
  }
  return freeze({
    observed: true,
    dayCount: diagnostics.days,
    summaryCount: diagnostics.screen + diagnostics.audio + diagnostics.quick,
    factCount: diagnostics.facts
  })
}

function pursuitSummary(engine: PursuitEngine): CothinkPursuitSummary {
  const stats = engine.stats()
  return freeze({
    observed: stats.campaigns > 0,
    campaigns: stats.campaigns,
    active: stats.active,
    paused: stats.paused,
    // Count only; the campaign's goal and log carry titles and prose.
    stalled: stats.campaignsStalled,
    totalStepsLanded: stats.totalStepsLanded
  })
}

function surfacesSummary(store: SurfaceStore): CothinkSurfacesSummary {
  const diagnostics = store.diagnostics()
  return freeze({
    observed: diagnostics.records > 0 || diagnostics.contradictions > 0,
    records: diagnostics.records,
    quarantined: diagnostics.quarantined,
    // The by-kind map is deliberately omitted: its keys are user-owned text.
    contradictions: diagnostics.contradictions
  })
}

function teachSummary(mode: TeachMode): CothinkTeachSummary {
  const sessions = mode.listSessions()
  return freeze({
    observed: sessions.length > 0,
    sessions: sessions.length,
    demonstrations: sessions.reduce((sum, session) => sum + session.demonstrations.length, 0),
    compiled: sessions.filter((session) => session.compiled !== null).length
  })
}

function devicesSummary(view: DeviceView, at: number): CothinkDevicesSummary {
  const diagnostics = deviceDiagnostics({
    now: at,
    machines: view.machines,
    journal: view.journal,
    leases: view.leases,
    zones: view.zones
  })
  return freeze({
    observed: diagnostics.journalEntries > 0 || diagnostics.activeLeases > 0,
    machines: diagnostics.machines,
    online: diagnostics.online,
    offline: diagnostics.offline,
    journalEntries: diagnostics.journalEntries,
    activeLeases: diagnostics.activeLeases,
    zones: diagnostics.zones
  })
}

function selfevolveSummary(loop: EvolutionLoop): CothinkSelfevolveSummary {
  const diagnostics = loop.diagnostics()
  return freeze({
    observed: diagnostics.proposals > 0,
    dimensions: diagnostics.dimensions,
    proposals: diagnostics.proposals,
    enacted: diagnostics.enacted,
    reverted: diagnostics.reverted
  })
}

function ambientSummary(fabric: AmbientFabric): CothinkAmbientSummary {
  const diagnostics = fabric.diagnostics()
  return freeze({
    observed: diagnostics.events > 0,
    events: diagnostics.events,
    signals: diagnostics.signals,
    deduped: diagnostics.deduped,
    days: diagnostics.days
  })
}

function radarSummary(engine: RadarEngine): CothinkRadarSummary {
  const diagnostics = engine.diagnostics()
  return freeze({
    observed: diagnostics.sweeps > 0 || diagnostics.finds > 0,
    sources: diagnostics.sources,
    sweeps: diagnostics.sweeps,
    finds: diagnostics.finds,
    deduped: diagnostics.deduped,
    surfaced: diagnostics.surfaced,
    held: diagnostics.held
  })
}

function assaySummary(framework: AssayFramework): CothinkAssaySummary {
  const diagnostics = framework.diagnostics()
  return freeze({
    observed: diagnostics.experiments > 0,
    experiments: diagnostics.experiments,
    running: diagnostics.running,
    decided: diagnostics.decided,
    rolledBack: diagnostics.rolledBack,
    kept: diagnostics.kept
  })
}

function narrativeSummary(composer: BriefingComposer): CothinkNarrativeSummary {
  const diagnostics = composer.diagnostics()
  return freeze({
    observed: diagnostics.briefings > 0,
    briefings: diagnostics.briefings,
    // The by-tier map is omitted: a line count is bounded, its keys are not.
    threads: diagnostics.threads
  })
}

function portableSummary(runtime: PortableRuntime): CothinkPortableSummary {
  const diagnostics = runtime.diagnostics()
  return freeze({
    observed: diagnostics.rules > 0 || diagnostics.packs > 0,
    providers: diagnostics.providers,
    local: diagnostics.local,
    cloud: diagnostics.cloud,
    rules: diagnostics.rules,
    packs: diagnostics.packs
  })
}

/** Narrow the engine's descriptive string to the three bands the door allows. */
function energyBand(snapshot: EnergySnapshot): CothinkEnergySummary['band'] {
  const band = describeEnergyBand(snapshot)
  return band === 'low' || band === 'moderate' || band === 'high' ? band : null
}

/**
 * The single read function the capability IPC door calls. It reads the state
 * bundle owned by the shared systems runtime, so a snapshot and an operation
 * always describe the same instances.
 */
export const getCothinkCapabilities = createCapabilities(getSharedRuntime().storage)
