/**
 * One shared runtime for the fourteen Home systems.
 *
 * A single set of instances is created here and used by both the operations
 * door and the capability snapshot, so a count in the snapshot always comes
 * from the same state an operation just changed. Each instance keeps its own
 * in-memory state; this module never observes a screen, reaches the network or
 * opens a database. The clock and the state bundle are both supplied by the
 * caller so a test can drive the same code with fixed values.
 *
 * Operations are strict: the request union is parsed before it reaches here,
 * and every result is a bounded set of numbers, ids and closed-set strings. No
 * statement, title, path, payload or key handle is returned. When a system has
 * no bound state, the operation answers with an explicit error rather than a
 * made-up result.
 */

import { FocusGuardian } from '@co-think/focus'
import { RadarEngine, SweepIntent, type RadarFind } from '@co-think/radar'
import { PursuitEngine, CampaignStatus, type WorldInput, type MetricObservation } from '@co-think/pursuit'
import {
  EnergyEngine,
  EnergySignalSource,
  describeEnergyBand,
  type EnergySignalSourceValue
} from '@co-think/energy'
import { EvolveEngine } from '@co-think/evolve'
import { CaptureEngine } from '@co-think/capture'
import { AmbientFabric, type SurfaceItem } from '@co-think/ambient'
import { SurfaceStore, type SurfaceWrite, type SurfaceQuery } from '@co-think/surfaces'
import { TeachMode } from '@co-think/teach'
import {
  routeWork,
  type CapabilityValue,
  type DeviceId,
  type ForbiddenZone,
  type JournalEntry,
  type Lease,
  type MachineProfile,
  type WorkUnit
} from '@co-think/devices'
import { EvolutionLoop } from '@co-think/selfevolve'
import { AssayFramework } from '@co-think/assay'
import { BriefingComposer, type CampaignThread } from '@co-think/narrative'
import { PortableRuntime } from '@co-think/portable'
import type {
  CothinkSystemsRequest,
  CothinkSystemsOperation,
  CothinkSystemsResponse,
  CothinkSystemsSuccess
} from '@shared/cothink'

const ENERGY_SOURCE_BY_VALUE: Readonly<Record<string, EnergySignalSourceValue>> = {
  sleep: EnergySignalSource.Sleep,
  heart_rate: EnergySignalSource.HeartRate,
  activity: EnergySignalSource.Activity,
  steps: EnergySignalSource.Steps,
  self_report: EnergySignalSource.SelfReport,
  calendar: EnergySignalSource.Calendar,
  screen_time: EnergySignalSource.ScreenTime,
  weather: EnergySignalSource.Weather,
  nutrition: EnergySignalSource.Nutrition
}

/** One machine as seen by the device view; only heartbeat metadata is kept. */
export interface DeviceMachineView {
  readonly profile: MachineProfile
  readonly lastSeenAt: number
  readonly load: number
}

/** In-memory inputs to the pure device diagnostics; nothing is fetched. */
export interface DeviceView {
  readonly machines: DeviceMachineView[]
  readonly journal: JournalEntry[]
  readonly leases: Lease[]
  readonly zones: ForbiddenZone[]
}

/** A fresh, empty device view. */
export function createDeviceView(): DeviceView {
  return { machines: [], journal: [], leases: [], zones: [] }
}

/** The instances whose state both the operations and the snapshot read. */
export interface CapabilityEngines {
  readonly focus: FocusGuardian
  readonly energy: EnergyEngine
  readonly evolve: EvolveEngine
  readonly capture: CaptureEngine
  readonly pursuit: PursuitEngine
  readonly surfaces: SurfaceStore
  readonly teach: TeachMode
  readonly devices: DeviceView
  readonly selfevolve: EvolutionLoop
  readonly ambient: AmbientFabric
  readonly radar: RadarEngine
  readonly assay: AssayFramework
  readonly narrative: BriefingComposer
  readonly portable: PortableRuntime
}

/** The two ports the operations need: a clock and the shared state bundle. */
export interface SystemsRuntimePorts {
  readonly clock: () => number
  readonly storage: CapabilityEngines
}

type InputOf<K extends CothinkSystemsOperation> = Extract<CothinkSystemsRequest, { op: K }>['input']
type ResultOf<K extends CothinkSystemsOperation> = Extract<CothinkSystemsSuccess, { op: K }>['result']

/** One async operation per verb; the dispatcher adds the envelope and errors. */
export type SystemsOperations = {
  [K in CothinkSystemsOperation]: (input: InputOf<K>) => Promise<ResultOf<K>>
}

export interface SystemsRuntime {
  readonly clock: () => number
  readonly storage: CapabilityEngines
  readonly operations: SystemsOperations
  run(request: CothinkSystemsRequest): Promise<CothinkSystemsResponse>
}

/** Build a fresh bundle of real engines. No engine here reads the host. */
export function createSystemEngines(overrides: Partial<CapabilityEngines> = {}): CapabilityEngines {
  return {
    focus: overrides.focus ?? new FocusGuardian(),
    energy: overrides.energy ?? new EnergyEngine(),
    evolve: overrides.evolve ?? new EvolveEngine(),
    capture: overrides.capture ?? new CaptureEngine(),
    pursuit: overrides.pursuit ?? new PursuitEngine(),
    surfaces: overrides.surfaces ?? new SurfaceStore(),
    teach: overrides.teach ?? new TeachMode(),
    devices: overrides.devices ?? createDeviceView(),
    selfevolve: overrides.selfevolve ?? new EvolutionLoop(),
    ambient: overrides.ambient ?? new AmbientFabric(),
    radar: overrides.radar ?? new RadarEngine(),
    assay: overrides.assay ?? new AssayFramework(),
    narrative: overrides.narrative ?? new BriefingComposer(),
    portable: overrides.portable ?? new PortableRuntime()
  }
}

class SystemsFailure extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

function fail(code: string, message: string): never {
  throw new SystemsFailure(code, message)
}

/** Build a runtime over the supplied clock and state bundle. */
export function createSystemsRuntime(ports: SystemsRuntimePorts): SystemsRuntime {
  const { clock, storage } = ports
  const at = (): number => clock()

  const operations: SystemsOperations = {
    'focus.evaluate': async (input) => {
      void input
      if (storage.focus.observationCount === 0) {
        fail('focus/no-observations', 'No attention observations have been recorded.')
      }
      const report = storage.focus.report(at())
      return {
        verdict: report.verdict,
        driftScore: report.driftScore,
        contextSwitchesLastHour: report.contextSwitchesLastHour,
        distractionMinutesLastHour: report.distractionMinutesLastHour,
        starvingGoalCount: report.starvingGoals.length,
        overfedGoalCount: report.overfedGoals.length
      }
    },

    'radar.sweep': async (input) => {
      if (input.collected.length === 0 || input.collected.every((entry) => entry.finds.length === 0)) {
        fail('radar/no-finds', 'No finds were supplied for this sweep.')
      }
      const collected = input.collected.map((entry) => ({
        sourceId: entry.sourceId,
        finds: entry.finds.map((find): RadarFind => ({
          id: find.id,
          sourceId: entry.sourceId,
          at: at(),
          kind: find.kind,
          title: find.title,
          detail: find.detail,
          expectedValue: find.expectedValue,
          energyCost: find.energyCost,
          alignsWith: find.alignsWith
        }))
      }))
      const intent = input.intent === 'opportunity'
        ? SweepIntent.Opportunity
        : input.intent === 'constraint'
          ? SweepIntent.Constraint
          : SweepIntent.Both
      const report = storage.radar.sweep(at(), intent, collected)
      return {
        at: report.at,
        intent: report.intent,
        sources: report.consulted.length,
        finds: report.finds.length,
        deduped: report.deduped,
        surfaced: report.surfaced.length,
        held: report.held.length,
        ranks: report.surfaced.map((entry) => entry.rank)
      }
    },

    'pursuit.tick': async (input) => {
      const campaign = storage.pursuit.campaign(input.campaignId)
      if (campaign === null || campaign.status !== CampaignStatus.Active) {
        fail('pursuit/no-active-campaign', 'No active campaign is bound to that id.')
      }
      const now = at()
      const world: WorldInput = {
        at: now,
        availableSpoons: input.availableSpoons,
        userReachable: input.userReachable,
        deadlinePressure: input.deadlinePressure,
        worldEvents: []
      }
      const observations: MetricObservation[] = input.observations.map((observation) => ({
        metricId: observation.metricId,
        at: now,
        value: observation.value,
        doneItems: observation.doneItems
      }))
      const tick = storage.pursuit.tick(input.campaignId, world, observations)
      if (tick === null) {
        fail('pursuit/no-active-campaign', 'No active campaign is bound to that id.')
      }
      return {
        campaignId: input.campaignId,
        at: now,
        score: tick.tick.score,
        grade: tick.tick.grade,
        stallCount: tick.tick.stalls.length,
        plannedSteps: tick.tick.plan?.steps.length ?? 0,
        skippedSteps: tick.tick.plan?.skipped.length ?? 0,
        actions: tick.actions.length,
        events: tick.events.length
      }
    },

    'energy.assess': async (input) => {
      for (const signal of input.signals) {
        storage.energy.ingest({
          source: ENERGY_SOURCE_BY_VALUE[signal.source]!,
          value: signal.value,
          unit: signal.unit,
          confidence: signal.confidence,
          observedAt: at()
        })
      }
      if (storage.energy.diagnostics().signalsIngested === 0) {
        fail('energy/no-signals', 'No energy signals have been ingested.')
      }
      const now = at()
      const snapshot = storage.energy.snapshot(now)
      const described = describeEnergyBand(snapshot)
      return {
        at: now,
        band: described === 'low' || described === 'moderate' || described === 'high' ? described : 'low',
        availableSpoons: snapshot.availableSpoons,
        confidence: snapshot.confidence,
        trend: snapshot.trend,
        contributorCount: snapshot.contributors.length
      }
    },

    'ambient.ingest': async (input) => {
      const item: SurfaceItem = {
        id: input.item.id,
        surface: input.item.surface,
        at: at(),
        title: input.item.title,
        body: input.item.body,
        participants: input.item.participants
      }
      if (!storage.ambient.allows(item)) {
        fail('ambient/not-permitted', 'That surface has no active permission in this runtime.')
      }
      const event = storage.ambient.ingest(item)
      if (event === null) {
        fail('ambient/not-permitted', 'That surface has no active permission in this runtime.')
      }
      return {
        id: event.id,
        at: event.at,
        surface: event.surface,
        dayKey: event.dayKey,
        signalCount: event.signals.length,
        dedupedCount: event.reducedTo.length
      }
    },

    'surfaces.write': async (input) => {
      const write: SurfaceWrite = {
        kind: input.kind,
        statement: input.statement,
        source: input.source,
        at: at()
      }
      const record = storage.surfaces.write(write)
      return {
        id: record.id,
        kind: record.kind,
        source: record.source,
        at: record.at,
        confidenceValue: record.confidence.value,
        freshnessTier: record.freshness.tier,
        quarantined: record.quarantined
      }
    },

    'surfaces.query': async (input) => {
      if (storage.surfaces.diagnostics().records === 0) {
        fail('surfaces/empty', 'No surface records have been written.')
      }
      const query: SurfaceQuery = {
        text: input.text,
        kinds: input.kinds,
        limit: input.limit ?? 20
      }
      const hits = storage.surfaces.query(query)
      return {
        total: hits.length,
        hits: hits.map((hit) => ({
          id: hit.record.id,
          kind: hit.record.kind,
          at: hit.record.at,
          reliability: hit.reliability,
          score: hit.score
        }))
      }
    },

    'narrative.brief': async (input) => {
      if (input.threads.length === 0) {
        fail('narrative/no-threads', 'No threads were supplied for this briefing.')
      }
      const now = at()
      const since = Math.max(0, now - input.absenceMs)
      const threads: CampaignThread[] = input.threads.map((thread) => ({
        title: thread.title,
        moved: thread.moved,
        stalled: thread.stalled,
        openLoop: thread.openLoop
      }))
      const briefing = storage.narrative.compose(since, now, threads)
      return {
        id: briefing.id,
        awayTier: briefing.awayTier,
        since: briefing.since,
        now: briefing.now,
        sectionCount: briefing.sections.length,
        lineCount: briefing.sections.reduce((sum, section) => sum + section.lines.length, 0),
        openLoopCount: briefing.openLoopCount,
        wordBudget: briefing.wordBudget,
        styleKey: briefing.styleKey
      }
    },

    'assay.start': async (input) => {
      const experiment = storage.assay.start(
        input.hypothesis,
        input.changeSpec,
        input.reversible,
        input.metricKey,
        input.baseline,
        input.windowDays,
        at()
      )
      if (experiment === null) {
        fail('assay/refused', 'The framework refused that experiment; irreversible changes are not allowed.')
      }
      return {
        experimentId: experiment.id,
        state: experiment.state as 'running' | 'measuring' | 'decided',
        startedAt: experiment.startedAt,
        windowDays: experiment.windowDays
      }
    },

    'assay.decide': async (input) => {
      const decidedAt = at()
      const ok = storage.assay.decide(input.experimentId, input.verdict, input.rationale, decidedAt)
      if (!ok) {
        fail('assay/not-found', 'No experiment is bound to that id.')
      }
      return { experimentId: input.experimentId, verdict: input.verdict, decidedAt }
    },

    'selfevolve.propose': async (input) => {
      const proposal = storage.selfevolve.propose(
        input.dimensionId,
        input.to,
        input.hypothesis,
        input.expectedEffect,
        input.assayWindowDays,
        at(),
        input.reversible
      )
      if (proposal === null) {
        fail('selfevolve/refused', 'No bound dimension accepted that proposal.')
      }
      return {
        proposalId: proposal.id,
        status: proposal.status === 'enacted' ? 'enacted' : 'queued',
        dimensionId: proposal.dimensionId,
        from: proposal.from,
        to: proposal.to,
        createdAt: proposal.createdAt
      }
    },

    'teach.check': async (input) => {
      if (storage.teach.getSession(input.sessionId) === null) {
        fail('teach/not-found', 'No teaching session is bound to that id.')
      }
      const review = storage.teach.reviewSession(input.sessionId)
      return {
        sessionId: review.sessionId,
        compiled: review.compiled !== null,
        matchingCompiler: review.matchingCompiler,
        matchScore: review.matchScore,
        needsConfirmationCount: review.needsConfirmation.length,
        demonstrationCount: review.demonstrationCount,
        stepCount: review.stepCount,
        energyPerRun: review.energyPerRun,
        consistency: review.consistency,
        openQuestionCount: review.openQuestions.length
      }
    },

    'devices.route': async (input) => {
      if (input.machines.length === 0) {
        fail('devices/no-machines', 'No machines were supplied for routing.')
      }
      const view = storage.devices
      view.machines.length = 0
      for (const machine of input.machines) {
        view.machines.push({
          profile: machine.profile as MachineProfile,
          lastSeenAt: machine.lastSeenAt,
          load: machine.load
        })
      }
      view.leases.length = 0
      for (const lease of input.leases) view.leases.push(lease)
      view.zones.length = 0
      for (const zone of input.zones) view.zones.push(zone)
      const work: WorkUnit = {
        id: input.work.id,
        title: input.work.title,
        detail: input.work.detail,
        requires: input.work.requires as Readonly<Record<CapabilityValue, 0 | 1 | 2 | 3>>,
        localityHint: input.work.localityHint,
        spoonCost: input.work.spoonCost,
        leaseMinutes: input.work.leaseMinutes,
        tags: input.work.tags
      }
      const decision = routeWork(work, {
        now: at(),
        machines: view.machines,
        leases: view.leases
      }, view.zones)
      return {
        workId: decision.workId,
        chosen: decision.chosen as DeviceId | null,
        ranked: decision.ranked.map((candidate) => ({ deviceId: candidate.deviceId, score: candidate.score })),
        excludedCount: decision.excluded.length
      }
    },

    'portable.export': async (input) => {
      const pack = storage.portable.exportPack(input.includes, input.excludes, at())
      return {
        packId: pack.id,
        version: pack.version,
        createdAt: pack.createdAt,
        includeCount: pack.includes.length,
        excludeCount: pack.excludes.length,
        checksum: pack.checksum,
        imported: storage.portable.importPack(pack)
      }
    }
  }

  return {
    clock,
    storage,
    operations,
    async run(request) {
      // Own-property lookup: a bare `operations[request.op]` would resolve
      // `constructor`/`toString`/`__proto__` from Object.prototype and call
      // them as operations instead of refusing an unknown op.
      const operation = Object.prototype.hasOwnProperty.call(operations, request.op)
        ? (operations[request.op] as unknown as (input: unknown) => Promise<unknown>)
        : undefined
      if (operation === undefined) {
        return {
          ok: false,
          error: { code: 'systems/unknown-operation', message: 'Unknown system operation.', retryable: false }
        }
      }
      try {
        const result = await operation(request.input)
        return { ok: true, op: request.op, result } as CothinkSystemsResponse
      } catch (error) {
        if (error instanceof SystemsFailure) {
          return { ok: false, error: { code: error.code, message: error.message, retryable: false } }
        }
        return {
          ok: false,
          error: { code: 'systems/internal', message: 'The system could not complete the operation.', retryable: false }
        }
      }
    }
  }
}

/** The one runtime the app uses; the snapshot reads the same state bundle. */
const sharedRuntime = createSystemsRuntime({
  clock: () => Date.now(),
  storage: createSystemEngines()
})

export function getSharedRuntime(): SystemsRuntime {
  return sharedRuntime
}
