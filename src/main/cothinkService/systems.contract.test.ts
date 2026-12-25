/**
 * Contract of the single systems door. The channel must be declared, the
 * request union must be strict and bounded, and the response union must accept
 * only the closed set of sanitized result shapes.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {COTHINK_IPC,
  type CothinkSystemsRequest,
  type CothinkSystemsResponse} from '@shared/cothink'
import { CothinkSystemsRequestSchema, CothinkSystemsResponseSchema } from '@shared/cothinkSchemas'
import { declaredIpcChannels } from '../ipcBoundary'
import { Schemas } from '../ipcValidate'

type MachineInput = Extract<CothinkSystemsRequest, { op: 'devices.route' }>['input']['machines'][number]

const MACHINE: MachineInput = {
  profile: {
    id: 'machine_1',
    name: 'Desk',
    deviceClass: 'desktop local',
    trusted: 3,
    capabilities: { compute: 3, storage: 2, screen: 3, input: 3, network: 2, trusted: 3 },
    costProfile: 0.5,
    latencyClass: 1 as const,
    availability: [{ startHour: 0, endHour: 24 }],
    syncCadenceMin: 60,
    forbiddenDefaults: [],
    description: 'a local machine'
  },
  lastSeenAt: 1_700_000_000_000,
  load: 0
}

/** One valid request per operation, used to check the whole union. */
const REQUESTS: CothinkSystemsRequest[] = [
  { op: 'focus.evaluate', input: {} },
  {
    op: 'radar.sweep',
    input: {
      intent: 'both',
      collected: [{
        sourceId: 'source_1',
        finds: [{
          id: 'find_1',
          kind: 'opportunity',
          title: 'a find',
          detail: 'some detail',
          expectedValue: 0.8,
          energyCost: 0.2,
          alignsWith: ['goal_1']
        }]
      }]
    }
  },
  {
    op: 'pursuit.tick',
    input: {
      campaignId: 'campaign_1',
      availableSpoons: 8,
      userReachable: true,
      deadlinePressure: 0,
      observations: [{ metricId: 'metric_1', value: 4 }]
    }
  },
  {
    op: 'energy.assess',
    input: { signals: [{ source: 'sleep', value: 7, unit: 'hours', confidence: 0.9 }] }
  },
  {
    op: 'ambient.ingest',
    input: {
      item: {
        id: 'item_1',
        surface: 'notes',
        title: 'a note',
        body: 'some body',
        participants: []
      }
    }
  },
  { op: 'surfaces.write', input: { kind: 'fact', statement: 'a claim', source: 'user-said' } },
  { op: 'surfaces.query', input: { text: 'claim' } },
  {
    op: 'narrative.brief',
    input: {
      absenceMs: 3_600_000,
      threads: [{ title: 'a thread', moved: 'climbed 2 points', stalled: 'none', openLoop: 'continues' }]
    }
  },
  {
    op: 'assay.start',
    input: {
      hypothesis: 'a hypothesis',
      changeSpec: 'a change',
      reversible: true,
      metricKey: 'metric_1',
      baseline: 1,
      windowDays: 7
    }
  },
  { op: 'assay.decide', input: { experimentId: 'exp_1', verdict: 'kept', rationale: 'evidence' } },
  {
    op: 'selfevolve.propose',
    input: {
      dimensionId: 'dim_1',
      to: 0.6,
      hypothesis: 'a hypothesis',
      expectedEffect: 'an effect',
      assayWindowDays: 7,
      reversible: true
    }
  },
  { op: 'teach.check', input: { sessionId: 'tch_1' } },
  {
    op: 'devices.route',
    input: {
      work: {
        id: 'work_1',
        title: 'some work',
        detail: 'details',
        requires: { compute: 2, storage: 0, screen: 0, input: 0, network: 0, trusted: 2 },
        localityHint: 'local',
        spoonCost: 2,
        leaseMinutes: 30,
        tags: []
      },
      machines: [MACHINE],
      zones: [],
      leases: []
    }
  },
  { op: 'portable.export', input: { includes: ['preferences'], excludes: ['secrets'] } }
]

const SUCCESS: CothinkSystemsResponse[] = [
  {
    ok: true,
    op: 'focus.evaluate',
    result: {
      verdict: 'aligned',
      driftScore: 0.1,
      contextSwitchesLastHour: 1,
      distractionMinutesLastHour: 2,
      starvingGoalCount: 0,
      overfedGoalCount: 0
    }
  },
  { ok: false, error: { code: 'focus/no-observations', message: 'nothing recorded', retryable: false } }
]

describe('systems door contract', () => {
  it('declares one channel in the shared catalog', () => {
    expect(COTHINK_IPC.systems).toBe('cothink:systems')
    expect(declaredIpcChannels().has(COTHINK_IPC.systems)).toBe(true)
    expect(Schemas.cothinkSystems).toBe(CothinkSystemsRequestSchema)
  })

  it('accepts exactly the fourteen operations', () => {
    const ops = REQUESTS.map((request) => request.op)
    expect(ops).toHaveLength(14)
    expect(new Set(ops).size).toBe(14)
    for (const request of REQUESTS) {
      expect(CothinkSystemsRequestSchema.safeParse(request).success, request.op).toBe(true)
    }
    const names = [...CothinkSystemsRequestSchema.options].map((option) => option.shape.op.value)
    expect(names.sort()).toEqual(ops.slice().sort())
  })

  it('refuses unknown operations and extra fields at every level', () => {
    const rogue = [
      { op: 'focus.teleport', input: {} },
      { op: 'focus.evaluate', input: {}, extra: true },
      { op: 'focus.evaluate' },
      { op: 'radar.sweep', input: { intent: 'both', collected: [], at: 1 } },
      { op: 'assay.start', input: { ...(REQUESTS[8] as { input: object }).input, callback: 'x' } }
    ]
    for (const request of rogue) {
      expect(CothinkSystemsRequestSchema.safeParse(request).success).toBe(false)
    }
  })

  it('never accepts renderer-supplied time', () => {
    const bad = [
      { op: 'pursuit.tick', input: { ...(REQUESTS[2] as { input: object }).input, at: 1_700_000_000_000 } },
      { op: 'narrative.brief', input: { ...(REQUESTS[7] as { input: object }).input, now: 1 } },
      { op: 'portable.export', input: { includes: ['a'], excludes: [], at: 1 } }
    ]
    for (const request of bad) {
      expect(CothinkSystemsRequestSchema.safeParse(request).success).toBe(false)
    }
  })

  it('bounds text, counts and array lengths', () => {
    const tooLong = 'x'.repeat(2_001)
    const cases = [
      { op: 'surfaces.write', input: { kind: 'fact', statement: tooLong, source: 'user-said' } },
      { op: 'assay.decide', input: { experimentId: 'exp_1', verdict: 'kept', rationale: tooLong } },
      { op: 'portable.export', input: { includes: new Array(21).fill('x'), excludes: [] } },
      {
        op: 'pursuit.tick',
        input: { ...(REQUESTS[2] as { input: object }).input, availableSpoons: -1 }
      },
      {
        op: 'radar.sweep',
        input: { intent: 'both', collected: new Array(9).fill({ sourceId: 's', finds: [] }) }
      }
    ]
    for (const request of cases) {
      expect(CothinkSystemsRequestSchema.safeParse(request).success).toBe(false)
    }
  })

  it('accepts only bounded success and error responses', () => {
    for (const response of SUCCESS) {
      expect(CothinkSystemsResponseSchema.safeParse(response).success).toBe(true)
    }
    const bad = [
      { ...SUCCESS[0], result: { ...(SUCCESS[0] as { result: object }).result, title: 'SECRET' } },
      { ok: true, op: 'focus.evaluate', result: { ...(SUCCESS[0] as { result: object }).result, verdict: 'maybe' } },
      { ok: false, error: { code: '', message: 'x', retryable: false } },
      { ok: true, op: 'focus.evaluate', result: {} }
    ]
    for (const response of bad) {
      expect(CothinkSystemsResponseSchema.safeParse(response).success).toBe(false)
    }
  })

  it('carries no content-bearing keys in the result shapes', () => {
    const result = (SUCCESS[0] as { result: object }).result
    expect(Object.keys(result).sort()).toEqual([
      'contextSwitchesLastHour',
      'distractionMinutesLastHour',
      'driftScore',
      'overfedGoalCount',
      'starvingGoalCount',
      'verdict'
    ])
    for (const option of CothinkSystemsRequestSchema.options) {
      const input = option.shape.input as z.ZodObject<z.ZodRawShape>
      for (const forbidden of ['observedAt', 'now', 'createdAt', 'apiKey', 'handle']) {
        expect(Object.keys(input.shape), `${option.shape.op.value} ${forbidden}`).not.toContain(forbidden)
      }
    }
  })

  it('wires the main handler and the preload bridge to the same door', () => {
    const main = readFileSync(join(process.cwd(), 'src/main/ipc.ts'), 'utf8')
    expect(main).toContain('handleValidated(COTHINK_IPC.systems, Schemas.cothinkSystems, async')
    expect(main).toContain('CothinkSystemsResponseSchema.parse(await dispatchCoThinkSystems(input))')

    const preload = readFileSync(join(process.cwd(), 'src/preload/index.ts'), 'utf8')
    expect(preload).toContain('cothinkSystems: (request: CothinkSystemsRequest): Promise<CothinkSystemsResponse>')
    expect(preload).toContain('ipcRenderer.invoke(COTHINK_IPC.systems, request)')
  })
})
