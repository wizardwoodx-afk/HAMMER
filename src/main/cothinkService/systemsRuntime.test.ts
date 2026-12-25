/**
 * Behavior of the fourteen operations on real packages with fake ports: a
 * fixed clock and fresh engines. Each group checks a live result, an honest
 * error from an unbound system, and that no engine-owned text crosses the door.
 */
import { describe, expect, it } from 'vitest'
import {type CothinkSystemsRequest,
  type CothinkSystemsResponse} from '@shared/cothink'
import { CothinkSystemsResponseSchema } from '@shared/cothinkSchemas'

type ResponseFor<T extends CothinkSystemsRequest> =
  | Extract<CothinkSystemsResponse, { ok: true; op: T['op'] }>
  | Extract<CothinkSystemsResponse, { ok: false }>
type DeviceRouteInput = Extract<CothinkSystemsRequest, { op: 'devices.route' }>['input']
type MachineInput = DeviceRouteInput['machines'][number]
import { AttentionEventKind } from '@co-think/focus'
import type { RunEventEnvelope } from '@co-think/contracts'
import { AmbientFabric, WorkSurfaceKind } from '@co-think/ambient'
import { EvolutionLoop } from '@co-think/selfevolve'
import { TeachModeKind } from '@co-think/teach'
import { SurfaceStore } from '@co-think/surfaces'
import {
  createSystemsRuntime,
  createSystemEngines,
  getSharedRuntime,
  type CapabilityEngines,
  type SystemsRuntime
} from './systemsRuntime'
import { getCothinkCapabilities } from './capabilities'
import { observeCoThinkEvent } from './liveBridge'

const NOW = Date.parse('2026-11-19T12:00:00.000Z')

function runtime(overrides: Partial<CapabilityEngines> = {}): SystemsRuntime {
  return createSystemsRuntime({ clock: () => NOW, storage: createSystemEngines(overrides) })
}

async function run<T extends CothinkSystemsRequest>(rt: SystemsRuntime, request: T): Promise<ResponseFor<T>> {
  const response = await rt.run(request)
  expect(CothinkSystemsResponseSchema.safeParse(response).success, `${request.op} response shape`).toBe(true)
  return response as ResponseFor<T>
}

function unboundCode(response: CothinkSystemsResponse): string | null {
  return response.ok ? null : response.error.code
}

const MACHINE: MachineInput = {
  profile: {
    id: 'machine_1',
    name: 'SECRET machine name',
    deviceClass: 'desktop local',
    trusted: 3,
    capabilities: { compute: 3, storage: 2, screen: 3, input: 3, network: 2, trusted: 3 },
    costProfile: 0.5,
    latencyClass: 1 as const,
    availability: [{ startHour: 0, endHour: 24 }],
    syncCadenceMin: 60,
    forbiddenDefaults: [],
    description: 'SECRET machine description'
  },
  lastSeenAt: NOW,
  load: 0
}

describe('focus, radar and pursuit operations', () => {
  it('focus.evaluate needs observations and returns only derived numbers', async () => {
    const rt = runtime()
    expect(unboundCode(await run(rt, { op: 'focus.evaluate', input: {} }))).toBe('focus/no-observations')

    rt.storage.focus.observe({
      at: NOW - 60_000,
      kind: AttentionEventKind.DeepWork,
      minutes: 60,
      productive: true,
      label: 'SECRET focus label'
    })
    const response = await run(rt, { op: 'focus.evaluate', input: {} })
    expect(response.ok).toBe(true)
    if (response.ok) {
      expect(response.result.verdict).toBe('aligned')
      expect(response.result.driftScore).toBe(0)
      expect(response.result.starvingGoalCount).toBe(0)
    }
    expect(JSON.stringify(response)).not.toContain('SECRET')
  })

  it('radar.sweep ranks supplied finds without carrying their text', async () => {
    const rt = runtime()
    expect(unboundCode(await run(rt, {
      op: 'radar.sweep',
      input: { intent: 'both', collected: [] }
    }))).toBe('radar/no-finds')

    const response = await run(rt, {
      op: 'radar.sweep',
      input: {
        intent: 'both',
        collected: [{
          sourceId: 'source_1',
          finds: [{
            id: 'find_1',
            kind: 'opportunity',
            title: 'SECRET radar title',
            detail: 'SECRET radar detail',
            expectedValue: 0.9,
            energyCost: 0.1,
            alignsWith: []
          }]
        }]
      }
    })
    expect(response.ok).toBe(true)
    if (response.ok) {
      expect(response.result.finds).toBe(1)
      expect(response.result.ranks).toHaveLength(1)
      expect(response.result.at).toBe(NOW)
    }
    expect(rt.storage.radar.diagnostics().sweeps).toBe(1)
    expect(JSON.stringify(response)).not.toContain('SECRET')
  })

  it('pursuit.tick needs an active campaign and emits a bounded report', async () => {
    const rt = runtime()
    expect(unboundCode(await run(rt, {
      op: 'pursuit.tick',
      input: {
        campaignId: 'missing',
        availableSpoons: 8,
        userReachable: true,
        deadlinePressure: 0,
        observations: []
      }
    }))).toBe('pursuit/no-active-campaign')

    rt.storage.pursuit.register(
      'campaign_1',
      'unknown-archetype',
      { title: 'SECRET campaign title', statement: 'SECRET campaign statement' },
      NOW
    )
    rt.storage.pursuit.start('campaign_1', NOW)
    const response = await run(rt, {
      op: 'pursuit.tick',
      input: {
        campaignId: 'campaign_1',
        availableSpoons: 8,
        userReachable: true,
        deadlinePressure: 0,
        observations: [{ metricId: 'metric_1', value: 4 }]
      }
    })
    expect(response.ok).toBe(true)
    if (response.ok) {
      expect(response.result.campaignId).toBe('campaign_1')
      expect(response.result.score).toBe(0)
      expect(response.result.plannedSteps).toBe(0)
    }
    expect(JSON.stringify(response)).not.toContain('SECRET')
  })
})

describe('energy, ambient and surface operations', () => {
  it('energy.assess ingests signals and narrows the band', async () => {
    const rt = runtime()
    expect(unboundCode(await run(rt, { op: 'energy.assess', input: { signals: [] } }))).toBe('energy/no-signals')

    const response = await run(rt, {
      op: 'energy.assess',
      input: { signals: [{ source: 'sleep', value: 7, unit: 'hours', confidence: 0.9 }] }
    })
    expect(response.ok).toBe(true)
    if (response.ok) {
      expect(response.result.band).toBe('high')
      expect(response.result.contributorCount).toBe(1)
      expect(response.result.at).toBe(NOW)
    }
  })

  it('ambient.ingest respects the permission gate and hides item text', async () => {
    const ambient = new AmbientFabric({
      permissions: [{
        surface: WorkSurfaceKind.Notes,
        granted: true,
        sinceDay: '2020-01-01',
        note: 'SECRET permission note'
      }],
      extractors: {
        generic: (item) => [{
          kind: 'note',
          statement: `SECRET extracted ${item.title}`,
          confidence: 0.8,
          sourceSurface: item.surface
        }]
      }
    })
    const denied = runtime()
    expect(unboundCode(await run(denied, {
      op: 'ambient.ingest',
      input: { item: { id: 'item_1', surface: 'notes', title: 'SECRET', body: 'SECRET', participants: [] } }
    }))).toBe('ambient/not-permitted')

    const rt = runtime({ ambient })
    const response = await run(rt, {
      op: 'ambient.ingest',
      input: {
        item: {
          id: 'item_1',
          surface: 'notes',
          title: 'SECRET ambient title',
          body: 'SECRET ambient body',
          participants: ['SECRET participant']
        }
      }
    })
    expect(response.ok).toBe(true)
    if (response.ok) {
      expect(response.result.surface).toBe('notes')
      expect(response.result.signalCount).toBe(1)
    }
    expect(JSON.stringify(response)).not.toContain('SECRET')
  })

  it('surfaces.write and surfaces.query share one store without echoing statements', async () => {
    const rt = runtime()
    expect(unboundCode(await run(rt, { op: 'surfaces.query', input: { text: '' } }))).toBe('surfaces/empty')

    const written = await run(rt, {
      op: 'surfaces.write',
      input: { kind: 'fact', statement: 'SECRET surface statement', source: 'user-said' }
    })
    expect(written.ok).toBe(true)
    if (written.ok) expect(written.result.freshnessTier).toBe('fresh')

    const queried = await run(rt, { op: 'surfaces.query', input: { text: 'secret surface' } })
    expect(queried.ok).toBe(true)
    if (queried.ok) {
      expect(queried.result.total).toBe(1)
      expect(Object.keys(queried.result.hits[0]!).sort()).toEqual(['at', 'id', 'kind', 'reliability', 'score'])
    }
    expect(rt.storage.surfaces.diagnostics().records).toBe(1)
    expect(JSON.stringify(queried)).not.toContain('SECRET')
  })
})

describe('narrative, assay and self-evolve operations', () => {
  it('narrative.brief composes a briefing without carrying thread text', async () => {
    const rt = runtime()
    expect(unboundCode(await run(rt, { op: 'narrative.brief', input: { absenceMs: 0, threads: [] } })))
      .toBe('narrative/no-threads')

    const response = await run(rt, {
      op: 'narrative.brief',
      input: {
        absenceMs: 3_600_000,
        threads: [{
          title: 'SECRET thread title',
          moved: 'climbed 3 points',
          stalled: 'no stall',
          openLoop: 'continues'
        }]
      }
    })
    expect(response.ok).toBe(true)
    if (response.ok) {
      expect(response.result.awayTier).toBe('hours')
      expect(response.result.now).toBe(NOW)
      expect(response.result.sectionCount).toBeGreaterThan(0)
    }
    expect(JSON.stringify(response)).not.toContain('SECRET')
  })

  it('assay.start and assay.decide refuse unknown ids and hide rationale', async () => {
    const rt = runtime()
    expect(unboundCode(await run(rt, {
      op: 'assay.decide',
      input: { experimentId: 'missing', verdict: 'kept', rationale: 'SECRET' }
    }))).toBe('assay/not-found')

    const started = await run(rt, {
      op: 'assay.start',
      input: {
        hypothesis: 'SECRET hypothesis',
        changeSpec: 'SECRET change',
        reversible: true,
        metricKey: 'metric_1',
        baseline: 1,
        windowDays: 7
      }
    })
    expect(started.ok).toBe(true)
    if (!started.ok) return
    expect(started.result.state).toBe('running')

    const refused = await run(rt, {
      op: 'assay.start',
      input: {
        hypothesis: 'irreversible',
        changeSpec: 'change',
        reversible: false,
        metricKey: 'metric_1',
        baseline: 1,
        windowDays: 7
      }
    })
    expect(unboundCode(refused)).toBe('assay/refused')

    const decided = await run(rt, {
      op: 'assay.decide',
      input: { experimentId: started.result.experimentId, verdict: 'kept', rationale: 'SECRET rationale' }
    })
    expect(decided.ok).toBe(true)
    if (decided.ok) expect(decided.result.decidedAt).toBe(NOW)
    expect(JSON.stringify(decided)).not.toContain('SECRET')
    expect(JSON.stringify(started)).not.toContain('SECRET')
  })

  it('selfevolve.propose checks bounds and hides the hypothesis', async () => {
    const defaultRt = runtime()
    expect(unboundCode(await run(defaultRt, {
      op: 'selfevolve.propose',
      input: {
        dimensionId: 'dim_1',
        to: 0.6,
        hypothesis: 'SECRET',
        expectedEffect: 'SECRET',
        assayWindowDays: 7,
        reversible: true
      }
    }))).toBe('selfevolve/refused')

    const selfevolve = new EvolutionLoop({
      dimensions: [{
        id: 'dim_1',
        name: 'Pace',
        description: 'a bounded dimension',
        safeRange: { lo: 0, hi: 1 },
        current: 0.4,
        rateLimitPerWeek: 2,
        affects: [],
        assayMetric: 'metric_1',
        rollbackNote: 'restore 0.4'
      }]
    })
    const rt = runtime({ selfevolve })
    const response = await run(rt, {
      op: 'selfevolve.propose',
      input: {
        dimensionId: 'dim_1',
        to: 0.6,
        hypothesis: 'SECRET hypothesis',
        expectedEffect: 'SECRET effect',
        assayWindowDays: 7,
        reversible: true
      }
    })
    expect(response.ok).toBe(true)
    if (response.ok) {
      expect(response.result.status).toBe('queued')
      expect(response.result.from).toBe(0.4)
      expect(response.result.to).toBe(0.6)
    }
    expect(JSON.stringify(response)).not.toContain('SECRET')
  })
})

describe('teach, device and portable operations', () => {
  it('teach.check reads a real session without returning lesson text', async () => {
    const rt = runtime()
    expect(unboundCode(await run(rt, { op: 'teach.check', input: { sessionId: 'missing' } })))
      .toBe('teach/not-found')

    const session = rt.storage.teach.beginSession('SECRET lesson title', TeachModeKind.Live, NOW)
    const response = await run(rt, { op: 'teach.check', input: { sessionId: session.id } })
    expect(response.ok).toBe(true)
    if (response.ok) {
      expect(response.result.compiled).toBe(false)
      expect(response.result.demonstrationCount).toBe(0)
    }
    expect(JSON.stringify(response)).not.toContain('SECRET')
  })

  it('devices.route ranks machines and writes them into the shared view', async () => {
    const rt = runtime()
    const input: { op: 'devices.route'; input: DeviceRouteInput } = {
      op: 'devices.route',
      input: {
        work: {
          id: 'work_1',
          title: 'SECRET work title',
          detail: 'SECRET work detail',
          requires: { compute: 2, storage: 0, screen: 0, input: 0, network: 0, trusted: 2 },
          localityHint: 'local',
          spoonCost: 2,
          leaseMinutes: 30,
          tags: []
        },
        machines: [],
        zones: [],
        leases: []
      }
    }
    expect(unboundCode(await run(rt, input))).toBe('devices/no-machines')

    const response = await run(rt, {
      ...input,
      input: {
        ...input.input,
        machines: [MACHINE],
        zones: [{
          deviceId: 'machine_1',
          pattern: 'SECRET zone pattern',
          scope: 'apps' as const,
          reason: 'SECRET zone reason'
        }]
      }
    })
    expect(response.ok).toBe(true)
    if (response.ok) {
      expect(response.result.chosen).toBe('machine_1')
      expect(response.result.ranked).toHaveLength(1)
    }
    expect(rt.storage.devices.machines).toHaveLength(1)
    expect(JSON.stringify(response)).not.toContain('SECRET')
  })

  it('portable.export builds and imports a manifest without echoing paths', async () => {
    const rt = runtime()
    const response = await run(rt, {
      op: 'portable.export',
      input: { includes: ['SECRET/path/preferences'], excludes: ['SECRET/path/keys'] }
    })
    expect(response.ok).toBe(true)
    if (response.ok) {
      expect(response.result.includeCount).toBe(1)
      expect(response.result.imported).toBe(true)
      expect(response.result.packId.startsWith('pack_')).toBe(true)
    }
    expect(rt.storage.portable.diagnostics().packs).toBe(1)
    expect(JSON.stringify(response)).not.toContain('SECRET/path')
  })
})

describe('one shared state for operations and snapshot', () => {
  it('the snapshot reads the same store an operation wrote to', async () => {
    const rt = getSharedRuntime()
    const before = getCothinkCapabilities().surfaces.records
    const written = await run(rt, {
      op: 'surfaces.write',
      input: { kind: 'fact', statement: 'a shared record', source: 'user-said' }
    })
    expect(written.ok).toBe(true)
    expect(getCothinkCapabilities().surfaces.records).toBe(before + 1)
    expect(rt.storage.surfaces).toBeInstanceOf(SurfaceStore)
  })

  it('a real-shaped engine event makes a snapshot section observed', async () => {
    const envelope: RunEventEnvelope<'observation.recorded'> = {
      eventId: 'evt_observation_1',
      runId: 'run_1',
      seq: 7,
      type: 'observation.recorded',
      schemaVersion: 1,
      recordedAt: '2026-11-20T10:00:00.000Z',
      payload: {
        invocationId: 'inv_1',
        actionId: 'act_1',
        trustClass: 'tool-observation',
        summary: 'the build finished with a clean result',
        truncated: false,
        evidenceDigests: []
      }
    }
    const before = getCothinkCapabilities().surfaces.records
    await observeCoThinkEvent(envelope, getSharedRuntime())

    const after = getCothinkCapabilities().surfaces
    expect(after.records).toBe(before + 1)
    expect(after.observed).toBe(true)
  })
})

describe('systems dispatcher guards', () => {
  it('refuses inherited Object.prototype names as operations', async () => {
    const rt = runtime()
    for (const op of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      const response = await rt.run({ op, input: {} } as never)
      expect(response.ok).toBe(false)
      if (!response.ok) expect(response.error.code).toBe('systems/unknown-operation')
    }
  })
})
