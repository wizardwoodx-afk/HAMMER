/**
 * Sub-agent switchboard contract: mandate validation, the depth / fan-out /
 * live-run fences, spawn → settle → reap lifecycle with parent delivery,
 * timeout sweeps, fence and run persistence across instances, and the
 * correlated call intercom (busy refusal, cycle refusal, stack floor,
 * answer routing, timeout expiry, ring-delivery failure, marker parsing).
 * Tmp-dir backed with fake ports; no provider is ever called.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeAuditEvent } from '@shared/audit'
import {
  SubagentSwitchboard,
  SubagentSwitchboardError,
  answerMarker,
  extractCallAnswer,
  isCallTerminal,
  isRunSettled,
  validateMandate,
  type CallScheduler,
  type SubagentMandate,
  type SubagentRunRecord,
  type SubagentSwitchboardOptions,
  type SwitchboardPorts
} from './subagentSwitchboard'

/* ── Fixtures ───────────────────────────────────────────────────────────── */

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'si-subagent-switchboard-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function mandate(overrides: Partial<SubagentMandate> = {}): SubagentMandate {
  return {
    objective: 'Map the parser and report its entry points',
    context: 'the parser lives under src/parser',
    budgetMicros: 1_000_000,
    timeoutMs: 60_000,
    allowedTools: ['read_file', 'search_files'],
    writablePrefixes: ['reports'],
    successCriteria: 'A list of entry points with file and line for each',
    resultRequiresApproval: false,
    ...overrides
  }
}

interface FakePorts {
  ports: SwitchboardPorts
  hires: {
    name: string
    role: string
    requiresApproval: boolean
    engineId?: string
    enabledTools?: string[]
  }[]
  submits: { agentId: string; prompt: string; refId: string | null; lane: string }[]
  retires: string[]
  cancels: { runId: string; agentId: string }[]
  busy: Set<string>
  failSubmit: Set<string>
}

function makePorts(): FakePorts {
  const hires: FakePorts['hires'] = []
  const submits: FakePorts['submits'] = []
  const retires: string[] = []
  const cancels: FakePorts['cancels'] = []
  const busy = new Set<string>()
  const failSubmit = new Set<string>()
  const ports: SwitchboardPorts = {
    hire: async (input) => {
      hires.push({
        name: input.name,
        role: input.role,
        requiresApproval: input.requiresApproval,
        ...(input.engineId !== undefined ? { engineId: input.engineId } : {}),
        ...(input.enabledTools !== undefined ? { enabledTools: [...input.enabledTools] } : {})
      })
      return { agentId: `child_${hires.length}` }
    },
    submit: async (input) => {
      if (failSubmit.has(input.agentId)) {
        throw new Error(`the lane for ${input.agentId} is closed`)
      }
      submits.push({ ...input })
      return { deliveryId: `delivery_${submits.length}` }
    },
    retire: async (agentId) => {
      retires.push(agentId)
    },
    cancelRun: async (input) => {
      cancels.push({ ...input })
    },
    isBusy: async (agentId) => busy.has(agentId)
  }
  return { ports, hires, submits, retires, cancels, busy, failSubmit }
}

function makeBoard(
  overrides: Partial<SubagentSwitchboardOptions> = {}
): { board: SubagentSwitchboard } & FakePorts {
  const fakes = makePorts()
  const board = new SubagentSwitchboard({
    rootDir: dir,
    ports: fakes.ports,
    ...overrides
  })
  return { board, ...fakes }
}

/** A deterministic timer source: the test fires deadlines by hand. */
function manualScheduler(): {
  schedule: CallScheduler
  fireAll: () => void
  pending: () => number
} {
  let next = 1
  const timers = new Map<number, () => void>()
  return {
    schedule: (fn) => {
      const id = next
      next += 1
      timers.set(id, fn)
      return {
        cancel: () => {
          timers.delete(id)
        }
      }
    },
    fireAll: () => {
      const fns = [...timers.values()]
      timers.clear()
      for (const fn of fns) fn()
    },
    pending: () => timers.size
  }
}

/** Waits for an async condition to become true (fs writes are asynchronous). */
async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('condition never became true')
}

/** Polls one run until it satisfies `done` (settle runs in the background). */
async function waitForRun(
  board: SubagentSwitchboard,
  runId: string,
  done: (run: SubagentRunRecord) => boolean
): Promise<SubagentRunRecord> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const run = await board.getRun(runId)
    if (done(run)) return run
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('run never reached the expected state')
}

/* ── Mandate validation ───────────────────────────────────────────────── */

describe('validateMandate', () => {
  it('accepts a bounded mandate and normalizes its lists', () => {
    const normalized = validateMandate(
      mandate({ allowedTools: ['read_file', 'read_file', 'search_files'], writablePrefixes: ['reports/'] })
    )
    expect(normalized.allowedTools).toEqual(['read_file', 'search_files'])
    expect(normalized.writablePrefixes).toEqual(['reports'])
  })

  it('refuses a short objective', () => {
    expect(() => validateMandate(mandate({ objective: 'short' }))).toThrowError(/at least 8/)
  })

  it('refuses a mandate with no tools', () => {
    expect(() => validateMandate(mandate({ allowedTools: [] }))).toThrowError(/zero tools/)
  })

  it('refuses a budget above the spawn ceiling', () => {
    expect(() => validateMandate(mandate({ budgetMicros: 50_000_001 }))).toThrowError(/50 dollars/)
  })

  it('refuses a timeout under the floor or above the ceiling', () => {
    expect(() => validateMandate(mandate({ timeoutMs: 1_000 }))).toThrowError(/timeout/)
    expect(() => validateMandate(mandate({ timeoutMs: 3_600_001 }))).toThrowError(/timeout/)
  })

  it('refuses vague success criteria', () => {
    expect(() => validateMandate(mandate({ successCriteria: 'good' }))).toThrowError(/10\+/)
  })

  it('refuses absolute or traversing writable prefixes', () => {
    expect(() => validateMandate(mandate({ writablePrefixes: ['/etc'] }))).toThrowError(
      /workspace-relative/
    )
    expect(() => validateMandate(mandate({ writablePrefixes: ['a/../b'] }))).toThrowError(
      /traverse/
    )
  })

  it('refuses a writable prefix that would normalize to the workspace root', () => {
    expect(() => validateMandate(mandate({ writablePrefixes: ['/'] }))).toThrowError(
      /workspace-relative/
    )
    expect(() => validateMandate(mandate({ writablePrefixes: ['reports///'] }))).not.toThrow()
  })

  it('refuses oversized mandate text at the trust boundary', () => {
    expect(() => validateMandate(mandate({ context: 'x'.repeat(8_001) }))).toThrowError(/capped/)
    expect(() => validateMandate(mandate({ successCriteria: 'x'.repeat(2_001) }))).toThrowError(
      /capped/
    )
    expect(() =>
      validateMandate(mandate({ allowedTools: Array.from({ length: 201 }, (_, i) => `tool_${i}`) }))
    ).toThrowError(/capped/)
  })

  it('carries a typed error code', () => {
    try {
      validateMandate(mandate({ allowedTools: [] }))
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(SubagentSwitchboardError)
      expect((error as SubagentSwitchboardError).code).toBe('mandate_invalid')
    }
  })
})

/* ── Spawn lifecycle ──────────────────────────────────────────────────── */

describe('spawn', () => {
  it('hires a child, records the lineage and submits the opening brief', async () => {
    const { board, hires, submits } = makeBoard()
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    expect(run.depth).toBe(0)
    expect(run.status).toBe('running')
    expect(run.childAgentId).toBe('child_1')
    expect(hires[0].name).toBe('scout-1')
    expect(submits[0].agentId).toBe(run.childAgentId)
    expect(submits[0].refId).toBe(run.id)
    expect(submits[0].prompt).toContain('## Objective')
  })

  it('names slots from the durable ledger, so names never repeat after a restart', async () => {
    const first = makeBoard()
    await first.board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    const second = makeBoard()
    await second.board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    expect(first.hires[0].name).toBe('scout-1')
    expect(second.hires[0].name).toBe('scout-2')
  })

  it('refuses a parent run that does not exist', async () => {
    const { board } = makeBoard()
    await expect(
      board.spawn({ parentId: 'parent_1', parentRunId: 'sub_missing', slotName: 'scout', mandate: mandate() })
    ).rejects.toMatchObject({ code: 'parent_not_found' })
  })

  it('hires the child onto the parent engine with the mandate as its scope', async () => {
    const { board, hires } = makeBoard()
    await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      parentEngineId: 'work',
      parentTools: ['subagent_spawn', 'read_file', 'search_files'],
      mandate: mandate()
    })
    expect(hires[0]).toMatchObject({
      engineId: 'work',
      enabledTools: ['read_file', 'search_files']
    })
  })

  it('refuses a parent that does not hold the spawn tool, with a typed reason', async () => {
    const { board, hires } = makeBoard()
    await expect(
      board.spawn({
        parentId: 'parent_1',
        parentRunId: null,
        slotName: 'scout',
        parentTools: ['read_file', 'search_files'],
        mandate: mandate()
      })
    ).rejects.toMatchObject({ code: 'spawn_forbidden' })
    expect(hires).toHaveLength(0)
  })

  it('refuses a mandate that asks for tools outside the parent grant', async () => {
    const { board, hires } = makeBoard()
    await expect(
      board.spawn({
        parentId: 'parent_1',
        parentRunId: null,
        slotName: 'scout',
        parentTools: ['subagent_spawn', 'read_file'],
        mandate: mandate({ allowedTools: ['read_file', 'run_command'] })
      })
    ).rejects.toMatchObject({ code: 'mandate_exceeds_parent' })
    expect(hires).toHaveLength(0)
  })

  it('enforces the depth cap', async () => {
    const { board } = makeBoard({ maxDepth: 1 })
    const root = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    const child = await board.spawn({
      parentId: root.childAgentId,
      parentRunId: root.id,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    expect(child.depth).toBe(1)
    await expect(
      board.spawn({
        parentId: child.childAgentId,
        parentRunId: child.id,
        parentEngineId: 'work',
        slotName: 'scout',
        mandate: mandate()
      })
    ).rejects.toMatchObject({ code: 'depth_exceeded' })
  })

  it('refuses to spawn under a parent run that already settled', async () => {
    const { board } = makeBoard()
    const root = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    await board.settle({
      runId: root.id,
      status: 'succeeded',
      result: 'done',
      spentMicros: 0,
      deliverToParent: false
    })
    /* The settled run is reaped: no report can ever reach it, so hiring under
     * it would only leak a worker. The refusal names the parent run. */
    await expect(
      board.spawn({
        parentId: root.childAgentId,
        parentRunId: root.id,
        slotName: 'scout',
        mandate: mandate()
      })
    ).rejects.toMatchObject({ code: 'parent_not_found' })
  })

  it('enforces the fan-out cap and frees a slot when a child settles', async () => {
    const { board } = makeBoard({ maxFanoutPerParent: 1 })
    const first = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    await expect(
      board.spawn({ parentId: 'parent_1', parentRunId: null, slotName: 'scout', mandate: mandate() })
    ).rejects.toMatchObject({ code: 'fanout_exceeded' })
    await board.settle({
      runId: first.id,
      status: 'succeeded',
      result: 'done',
      spentMicros: 0,
      deliverToParent: false
    })
    const second = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    expect(second.status).toBe('running')
  })

  it('enforces the company-wide live cap', async () => {
    const { board } = makeBoard({ maxLiveRuns: 1 })
    await board.spawn({ parentId: 'parent_a', parentRunId: null, slotName: 'scout', mandate: mandate() })
    await expect(
      board.spawn({ parentId: 'parent_b', parentRunId: null, slotName: 'scout', mandate: mandate() })
    ).rejects.toMatchObject({ code: 'live_cap_exceeded' })
  })

  it('persists the fences in the ledger: a restart does not widen them', async () => {
    const first = makeBoard({ maxDepth: 2 })
    await first.board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    const second = makeBoard()
    expect((await second.board.fences()).maxDepth).toBe(2)
  })

  it('records two concurrent spawns of the same slot with distinct durable names', async () => {
    const { board, hires } = makeBoard()
    const [first, second] = await Promise.all([
      board.spawn({ parentId: 'parent_1', parentRunId: null, slotName: 'scout', mandate: mandate() }),
      board.spawn({ parentId: 'parent_1', parentRunId: null, slotName: 'scout', mandate: mandate() })
    ])
    expect(first.id).not.toBe(second.id)
    expect(first.childAgentId).not.toBe(second.childAgentId)
    expect(hires.map((hire) => hire.name).sort()).toEqual(['scout-1', 'scout-2'])
    const stored = (await board.list()).map((run) => run.id).sort()
    expect(stored).toEqual([first.id, second.id].sort())
  })

  it('keeps slot names monotonic from the persisted counter even when the run history is gone', async () => {
    mkdirSync(join(dir, 'subagents'), { recursive: true })
    writeFileSync(
      join(dir, 'subagents', 'switchboard.json'),
      JSON.stringify({
        version: 1,
        runs: [],
        calls: [],
        slotCounters: { parent_1: { scout: 7 } },
        maxDepth: 0,
        maxFanoutPerParent: 4,
        maxLiveRuns: 24
      })
    )
    const { board, hires } = makeBoard()
    await board.spawn({ parentId: 'parent_1', parentRunId: null, slotName: 'scout', mandate: mandate() })
    expect(hires[0].name).toBe('scout-8')
  })

  it('defaults to the leaf-only policy when no engine is named, and to the engine bound when one is', async () => {
    /* No engine claim: the leaf-only default still applies, whatever the
     * persisted outer cap says. */
    const leafOnly = makeBoard()
    const root = await leafOnly.board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    await expect(
      leafOnly.board.spawn({
        parentId: root.childAgentId,
        parentRunId: root.id,
        slotName: 'scout',
        mandate: mandate()
      })
    ).rejects.toMatchObject({ code: 'depth_exceeded' })

    /* A Work coworker's worker may nest; the outer cap is the widest bound. */
    const work = makeBoard()
    expect((await work.board.fences()).maxDepth).toBe(2)
    const workRoot = await work.board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    const workChild = await work.board.spawn({
      parentId: workRoot.childAgentId,
      parentRunId: workRoot.id,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    expect(workChild.depth).toBe(1)
  })

  it('refuses an unknown role and an unsafe slot name before hiring', async () => {
    const { board, hires } = makeBoard()
    await expect(
      board.spawn({
        parentId: 'parent_1',
        parentRunId: null,
        slotName: 'scout',
        mandate: mandate(),
        role: 'architect' as never
      })
    ).rejects.toMatchObject({ code: 'mandate_invalid' })
    await expect(
      board.spawn({ parentId: 'parent_1', parentRunId: null, slotName: '../escape', mandate: mandate() })
    ).rejects.toMatchObject({ code: 'mandate_invalid' })
    expect(hires).toHaveLength(0)
  })

  it('filters runs by parent', async () => {
    const { board } = makeBoard()
    const a = await board.spawn({ parentId: 'parent_a', parentRunId: null, slotName: 'scout', mandate: mandate() })
    await board.spawn({ parentId: 'parent_b', parentRunId: null, slotName: 'scout', mandate: mandate() })
    expect((await board.list({ parentId: 'parent_a' })).map((run) => run.id)).toEqual([a.id])
  })
})

/* ── Engine-aware delegation, the data boundary, and the audit trail ─── */

describe('engine-aware delegation', () => {
  it('bounds self-spawn recursion on the Work engine: depths 0-2 admit, the next generation refuses', async () => {
    const { board } = makeBoard()
    const root = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    expect(root.engineId).toBe('work')
    const child = await board.spawn({
      parentId: root.childAgentId,
      parentRunId: root.id,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    const grandchild = await board.spawn({
      parentId: child.childAgentId,
      parentRunId: child.id,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    expect([root.depth, child.depth, grandchild.depth]).toEqual([0, 1, 2])
    await expect(
      board.spawn({
        parentId: grandchild.childAgentId,
        parentRunId: grandchild.id,
        parentEngineId: 'work',
        slotName: 'scout',
        mandate: mandate()
      })
    ).rejects.toMatchObject({ code: 'depth_exceeded' })
  })

  it('keeps a Personal worker a leaf even under a wider outer cap', async () => {
    const { board } = makeBoard({ maxDepth: 4 })
    const root = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      parentEngineId: 'personal',
      slotName: 'scout',
      mandate: mandate()
    })
    await expect(
      board.spawn({
        parentId: root.childAgentId,
        parentRunId: root.id,
        parentEngineId: 'personal',
        slotName: 'scout',
        mandate: mandate()
      })
    ).rejects.toMatchObject({ code: 'depth_exceeded' })
  })

  it('holds fan-out to the engine bound while the outer cap stays wider', async () => {
    const { board } = makeBoard({ maxFanoutPerParent: 4 })
    for (let index = 0; index < 2; index += 1) {
      await board.spawn({
        parentId: 'parent_a',
        parentRunId: null,
        parentEngineId: 'personal',
        slotName: 'scout',
        mandate: mandate()
      })
    }
    await expect(
      board.spawn({
        parentId: 'parent_a',
        parentRunId: null,
        parentEngineId: 'personal',
        slotName: 'scout',
        mandate: mandate()
      })
    ).rejects.toMatchObject({ code: 'fanout_exceeded' })
    for (let index = 0; index < 4; index += 1) {
      await board.spawn({
        parentId: 'parent_b',
        parentRunId: null,
        parentEngineId: 'work',
        slotName: 'scout',
        mandate: mandate()
      })
    }
    await expect(
      board.spawn({
        parentId: 'parent_b',
        parentRunId: null,
        parentEngineId: 'work',
        slotName: 'scout',
        mandate: mandate()
      })
    ).rejects.toMatchObject({ code: 'fanout_exceeded' })
  })

  it('keeps the company-wide live cap global across engines', async () => {
    const { board } = makeBoard({ maxLiveRuns: 2 })
    await board.spawn({
      parentId: 'parent_a',
      parentRunId: null,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    await board.spawn({
      parentId: 'parent_b',
      parentRunId: null,
      parentEngineId: 'personal',
      slotName: 'scout',
      mandate: mandate()
    })
    await expect(
      board.spawn({
        parentId: 'parent_c',
        parentRunId: null,
        parentEngineId: 'work',
        slotName: 'scout',
        mandate: mandate()
      })
    ).rejects.toMatchObject({ code: 'live_cap_exceeded' })
  })

  it('refuses a spawn that asks for the other engine, and hires nothing', async () => {
    const { board, hires } = makeBoard()
    await expect(
      board.spawn({
        parentId: 'parent_1',
        parentRunId: null,
        parentEngineId: 'work',
        requestedEngineId: 'personal',
        slotName: 'scout',
        mandate: mandate()
      })
    ).rejects.toMatchObject({ code: 'engine_mismatch' })
    expect(hires).toHaveLength(0)
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      parentEngineId: 'work',
      requestedEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    expect(run.engineId).toBe('work')
    expect(hires[0].engineId).toBe('work')
  })

  it('refuses a child under a parent run recorded on the other engine', async () => {
    const { board } = makeBoard()
    const root = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    await expect(
      board.spawn({
        parentId: root.childAgentId,
        parentRunId: root.id,
        parentEngineId: 'personal',
        slotName: 'scout',
        mandate: mandate()
      })
    ).rejects.toMatchObject({ code: 'engine_mismatch' })
  })

  it('refuses an engine id no engine has', async () => {
    const { board } = makeBoard()
    await expect(
      board.spawn({
        parentId: 'parent_1',
        parentRunId: null,
        parentEngineId: 'chat' as never,
        slotName: 'scout',
        mandate: mandate()
      })
    ).rejects.toMatchObject({ code: 'mandate_invalid' })
  })
})

describe('data boundary', () => {
  it('refuses a mandate that names vault, credential or secured-memory tools', async () => {
    const { board, hires } = makeBoard()
    await expect(
      board.spawn({
        parentId: 'parent_1',
        parentRunId: null,
        parentEngineId: 'work',
        parentTools: ['subagent_spawn', 'read_file', 'credential_proxy', 'vault_list_logins'],
        slotName: 'scout',
        mandate: mandate({ allowedTools: ['read_file', 'credential_proxy', 'vault_list_logins'] })
      })
    ).rejects.toMatchObject({ code: 'boundary_refused' })
    expect(hires).toHaveLength(0)
  })

  it('binds the child to the parent engine, never the other one', async () => {
    const { board, hires } = makeBoard()
    await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      parentEngineId: 'personal',
      slotName: 'scout',
      mandate: mandate()
    })
    expect(hires[0].engineId).toBe('personal')
  })

  it('records the engine on the run and reads it back after a restart', async () => {
    const first = makeBoard()
    const run = await first.board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    const second = makeBoard()
    expect((await second.board.getRun(run.id)).engineId).toBe('work')
  })
})

describe('audit', () => {
  it('records every spawn and retire in the audit ledger', async () => {
    const events: RuntimeAuditEvent[] = []
    const { board } = makeBoard({
      audit: {
        record: (event) => {
          events.push(event)
        }
      }
    })
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    expect(events.map((entry) => entry.action)).toEqual(['subagent.spawned'])
    expect(events[0]).toMatchObject({
      actorId: 'subagent-switchboard',
      runId: run.id,
      target: run.childAgentId,
      outcome: 'ok'
    })
    expect(events[0].metadata).toMatchObject({ depth: 0, engineId: 'work' })

    await board.settle({
      runId: run.id,
      status: 'succeeded',
      result: 'done',
      spentMicros: 0,
      deliverToParent: false
    })
    expect(events.map((entry) => entry.action)).toEqual(['subagent.spawned', 'subagent.retired'])
    expect(events[1]).toMatchObject({ runId: run.id, outcome: 'ok' })
  })

  it('keeps a spawn and reap intact when the audit writer fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const { board } = makeBoard({
        audit: {
          record: () => {
            throw new Error('ledger down')
          }
        }
      })
      const run = await board.spawn({
        parentId: 'parent_1',
        parentRunId: null,
        parentEngineId: 'work',
        slotName: 'scout',
        mandate: mandate()
      })
      expect(run.status).toBe('running')
      const settled = await board.settle({
        runId: run.id,
        status: 'succeeded',
        result: 'done',
        spentMicros: 0,
        deliverToParent: false
      })
      expect(settled.status).toBe('succeeded')
    } finally {
      warn.mockRestore()
    }
  })
})

/* ── Settle and reap ──────────────────────────────────────────────────── */

describe('settle', () => {
  it('delivers the result to the parent and reaps the child', async () => {
    const { board, submits, retires } = makeBoard()
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    const settled = await board.settle({
      runId: run.id,
      status: 'succeeded',
      result: 'entry points: parse() at parser.ts:10',
      spentMicros: 42
    })
    expect(settled.status).toBe('succeeded')
    expect(settled.reapedAt).not.toBeNull()
    expect(settled.spentMicros).toBe(42)
    expect(retires).toContain(run.childAgentId)
    expect(
      submits.some(
        (submission) =>
          submission.agentId === 'parent_1' && submission.prompt.includes('parser.ts:10')
      )
    ).toBe(true)
    const stored = await board.getRun(run.id)
    expect(stored.status).toBe('succeeded')
    expect(stored.reapedAt).not.toBeNull()
    expect(isRunSettled(stored)).toBe(true)
  })

  it('treats a repeated settle with the same outcome as idempotent success', async () => {
    const { board, submits } = makeBoard()
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    const first = await board.settle({
      runId: run.id,
      status: 'failed',
      result: 'the provider refused the call',
      spentMicros: 3
    })
    const deliveries = submits.filter((entry) => entry.agentId === 'parent_1').length
    const second = await board.settle({
      runId: run.id,
      status: 'failed',
      result: 'a late retry claiming the same failure',
      spentMicros: 0
    })
    /* The recorded outcome wins: the late caller gets the stored record back,
     * its result text is not written over the first one, and the parent is not
     * told twice. */
    expect(second.status).toBe('failed')
    expect(second.result).toBe(first.result)
    expect(second.result).toBe('the provider refused the call')
    expect(second.spentMicros).toBe(3)
    expect(submits.filter((entry) => entry.agentId === 'parent_1')).toHaveLength(deliveries)
  })

  it('refuses a late settle with a different outcome as a typed conflict', async () => {
    const { board } = makeBoard()
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    await board.settle({ runId: run.id, status: 'failed', result: 'nope', spentMicros: 0 })
    await expect(
      board.settle({ runId: run.id, status: 'succeeded', result: 'again', spentMicros: 0 })
    ).rejects.toMatchObject({ code: 'settle_conflict' })
    const stored = await board.getRun(run.id)
    expect(stored.status).toBe('failed')
    expect(stored.result).toBe('nope')
  })

  it('keeps one outcome when two settles race with the same outcome', async () => {
    const { board, submits, retires } = makeBoard()
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    const [a, b] = await Promise.all([
      board.settle({ runId: run.id, status: 'succeeded', result: 'first', spentMicros: 1 }),
      board.settle({ runId: run.id, status: 'succeeded', result: 'second', spentMicros: 2 })
    ])
    expect(a.status).toBe('succeeded')
    expect(b.status).toBe('succeeded')
    const stored = await board.getRun(run.id)
    expect(stored.result).toBe('first')
    expect(stored.spentMicros).toBe(1)
    expect(submits.filter((entry) => entry.agentId === 'parent_1')).toHaveLength(1)
    expect(retires.filter((id) => id === run.childAgentId)).toHaveLength(1)
  })

  it('keeps one outcome when two settles race with different outcomes', async () => {
    const { board } = makeBoard()
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    const results = await Promise.allSettled([
      board.settle({ runId: run.id, status: 'failed', result: 'watcher lost', spentMicros: 0 }),
      board.settle({ runId: run.id, status: 'succeeded', result: 'model claim', spentMicros: 0 })
    ])
    const fulfilled = results.filter(
      (entry): entry is PromiseFulfilledResult<SubagentRunRecord> => entry.status === 'fulfilled'
    )
    const rejected = results.filter(
      (entry): entry is PromiseRejectedResult => entry.status === 'rejected'
    )
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toMatchObject({ code: 'settle_conflict' })
    const stored = await board.getRun(run.id)
    expect(stored.status).toBe(fulfilled[0].value.status)
  })

  it('settles after a timeout sweep: same outcome is idempotent, another conflicts', async () => {
    const { board } = makeBoard()
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate({ timeoutMs: 5_000 })
    })
    await board.sweepTimeouts(Date.parse(run.spawnedAt) + 6_000)
    const again = await board.settle({
      runId: run.id,
      status: 'timed_out',
      result: 'the late caller also noticed the clock',
      spentMicros: 0
    })
    expect(again.status).toBe('timed_out')
    expect(again.result).toContain('wall clock expired')
    await expect(
      board.settle({ runId: run.id, status: 'succeeded', result: 'too late', spentMicros: 0 })
    ).rejects.toMatchObject({ code: 'settle_conflict' })
  })

  it('settles after a cancel: same outcome is idempotent, another conflicts', async () => {
    const { board } = makeBoard()
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    await board.settle({
      runId: run.id,
      status: 'cancelled',
      result: 'stopped by the operator',
      spentMicros: 0,
      deliverToParent: false
    })
    await expect(
      board.settle({
        runId: run.id,
        status: 'cancelled',
        result: 'a retry of the same cancel',
        spentMicros: 0,
        deliverToParent: false
      })
    ).resolves.toMatchObject({ status: 'cancelled', result: 'stopped by the operator' })
    await expect(
      board.settle({ runId: run.id, status: 'succeeded', result: 'no', spentMicros: 0 })
    ).rejects.toMatchObject({ code: 'settle_conflict' })
  })

  it('dispatches three children, settles each failure once, and loses none', async () => {
    /* The reported scenario: three sub-agents dispatched, the outcome watcher
       settles each one failed (the provider refused the calls), and the parent
       then settles the same runs by hand. Every run must stay recorded and
       reaped, the manual settles must not surface a hard error, and the parent
       must be told exactly once per child. */
    const fakes = makePorts()
    const board = new SubagentSwitchboard({
      rootDir: dir,
      ports: {
        ...fakes.ports,
        awaitOutcome: async ({ agentId }) => ({
          status: 'failed',
          result: `${agentId}: the provider refused the call`,
          spentMicros: 0
        })
      }
    })
    const runs = []
    for (const slotName of ['research', 'analyze', 'verify']) {
      runs.push(
        await board.spawn({ parentId: 'parent_1', parentRunId: null, slotName, mandate: mandate() })
      )
    }
    for (const run of runs) {
      await waitForRun(
        board,
        run.id,
        (entry) => entry.reapedAt !== null && entry.deliveredAt != null
      )
    }
    for (const run of runs) {
      await expect(
        board.settle({
          runId: run.id,
          status: 'failed',
          result: 'the parent repeats the failure',
          spentMicros: 0
        })
      ).resolves.toMatchObject({ id: run.id, status: 'failed' })
    }
    const stored = await board.list()
    expect(stored).toHaveLength(3)
    expect(stored.every((run) => run.status === 'failed' && run.reapedAt !== null)).toBe(true)
    expect(stored.filter((run) => !isRunSettled(run))).toHaveLength(0)
    expect(fakes.submits.filter((entry) => entry.agentId === 'parent_1')).toHaveLength(3)
  })

  it('reaps even when the parent delivery fails, then reports the failure', async () => {
    const { board, failSubmit } = makeBoard()
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    failSubmit.add('parent_1')
    await expect(
      board.settle({ runId: run.id, status: 'succeeded', result: 'done', spentMicros: 1 })
    ).rejects.toMatchObject({ code: 'delivery_failed' })
    const stored = await board.getRun(run.id)
    expect(stored.status).toBe('succeeded')
    expect(stored.reapedAt).not.toBeNull()
  })

  it('sweeps runs whose mandate wall clock expired', async () => {
    const { board } = makeBoard()
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate({ timeoutMs: 5_000 })
    })
    const swept = await board.sweepTimeouts(Date.parse(run.spawnedAt) + 6_000)
    expect(swept).toHaveLength(1)
    expect(swept[0].status).toBe('timed_out')
    expect(swept[0].reapedAt).not.toBeNull()
    expect((await board.getRun(run.id)).result).toContain('wall clock expired')
  })

  it('stops the work behind a settled run before retiring its worker', async () => {
    const { board, cancels, retires } = makeBoard()
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    await board.settle({
      runId: run.id,
      status: 'cancelled',
      result: 'stopped by the operator',
      spentMicros: 0,
      deliverToParent: false
    })
    expect(cancels).toEqual([{ runId: run.id, agentId: run.childAgentId }])
    expect(retires).toContain(run.childAgentId)
  })

  it('still retires the worker when the cancel port fails', async () => {
    const fakes = makePorts()
    fakes.ports.cancelRun = async () => {
      throw new Error('the cancel backend is down')
    }
    const board = new SubagentSwitchboard({ rootDir: dir, ports: fakes.ports })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const run = await board.spawn({
        parentId: 'parent_1',
        parentRunId: null,
        slotName: 'scout',
        mandate: mandate()
      })
      await board.settle({
        runId: run.id,
        status: 'failed',
        result: 'runner died',
        spentMicros: 0,
        deliverToParent: false
      })
      expect((await board.getRun(run.id)).status).toBe('failed')
      expect(fakes.retires).toContain(run.childAgentId)
    } finally {
      warn.mockRestore()
    }
  })

  it('settles every run spawned below a settled run, releasing their slots', async () => {
    const { board, retires, cancels, submits } = makeBoard({ maxDepth: 2 })
    const root = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    const child = await board.spawn({
      parentId: root.childAgentId,
      parentRunId: root.id,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    const grandchild = await board.spawn({
      parentId: child.childAgentId,
      parentRunId: child.id,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    const briefsBefore = submits.length

    await board.settle({
      runId: root.id,
      status: 'succeeded',
      result: 'the root finished first',
      spentMicros: 0,
      deliverToParent: false
    })

    const childAfter = await board.getRun(child.id)
    const grandchildAfter = await board.getRun(grandchild.id)
    expect(childAfter.status).toBe('cancelled')
    expect(grandchildAfter.status).toBe('cancelled')
    expect(childAfter.reapedAt).not.toBeNull()
    expect(grandchildAfter.reapedAt).not.toBeNull()
    expect(childAfter.result).toContain('settled first')
    /* The worker behind each descendant is stopped and retired, not left
     * spending budget until its own clock expires. */
    expect(cancels.map((entry) => entry.runId)).toEqual(
      expect.arrayContaining([root.id, child.id, grandchild.id])
    )
    expect(retires).toEqual(
      expect.arrayContaining([child.childAgentId, grandchild.childAgentId])
    )
    /* A descendant's result has nowhere to go: the cascade delivers nothing. */
    expect(submits).toHaveLength(briefsBefore)
    await expect(
      board.settle({ runId: child.id, status: 'succeeded', result: 'late', spentMicros: 0 })
    ).rejects.toMatchObject({ code: 'settle_conflict' })
  })

  it('leaves an already-settled descendant with its own outcome', async () => {
    const { board } = makeBoard({ maxDepth: 1 })
    const root = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    const child = await board.spawn({
      parentId: root.childAgentId,
      parentRunId: root.id,
      parentEngineId: 'work',
      slotName: 'scout',
      mandate: mandate()
    })
    await board.settle({
      runId: child.id,
      status: 'succeeded',
      result: 'the child reported first',
      spentMicros: 0,
      deliverToParent: false
    })
    await board.settle({
      runId: root.id,
      status: 'failed',
      result: 'root failed later',
      spentMicros: 0,
      deliverToParent: false
    })
    const childAfter = await board.getRun(child.id)
    expect(childAfter.status).toBe('succeeded')
    expect(childAfter.result).toBe('the child reported first')
  })

  it('refuses a settle from a parent that does not own the run', async () => {
    const { board } = makeBoard()
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    await expect(
      board.settle({
        runId: run.id,
        status: 'succeeded',
        result: 'forged',
        spentMicros: 0,
        parentId: 'parent_2'
      })
    ).rejects.toMatchObject({ code: 'run_forbidden' })
    expect((await board.getRun(run.id)).status).toBe('running')
  })

  it('keeps sweeping after a timed-out run whose parent is gone', async () => {
    const { board, failSubmit } = makeBoard()
    const first = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate({ timeoutMs: 5_000 })
    })
    const second = await board.spawn({
      parentId: 'parent_2',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate({ timeoutMs: 5_000 })
    })
    failSubmit.add('parent_1')
    const swept = await board.sweepTimeouts(Date.parse(first.spawnedAt) + 6_000)
    expect(swept.map((run) => run.id).sort()).toEqual([first.id, second.id].sort())
    expect(swept.every((run) => run.status === 'timed_out')).toBe(true)
    for (const id of [first.id, second.id]) {
      expect((await board.getRun(id)).reapedAt).not.toBeNull()
    }
  })

  it('runs a spawn end to end through a fake runner', async () => {
    const fakes = makePorts()
    const seen: { runId: string; agentId: string }[] = []
    const board = new SubagentSwitchboard({
      rootDir: dir,
      ports: {
        ...fakes.ports,
        awaitOutcome: async ({ runId, agentId }) => {
          seen.push({ runId, agentId })
          return {
            status: 'succeeded',
            result: `${agentId} mapped 3 entry points`,
            spentMicros: 7
          }
        }
      }
    })
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    const settled = await waitForRun(
      board,
      run.id,
      (entry) => entry.reapedAt !== null && entry.deliveredAt != null
    )
    expect(seen).toEqual([{ runId: run.id, agentId: run.childAgentId }])
    expect(settled.status).toBe('succeeded')
    expect(settled.result).toContain('mapped 3 entry points')
    expect(settled.spentMicros).toBe(7)
    expect(fakes.retires).toContain(run.childAgentId)
    expect(
      fakes.submits.some(
        (submission) =>
          submission.agentId === 'parent_1' && submission.prompt.includes('mapped 3 entry points')
      )
    ).toBe(true)
    /* A healthy spawn is settled by the watcher; the parent settling the same
     * success afterwards is an idempotent read, not a second delivery. */
    const deliveries = fakes.submits.filter((entry) => entry.agentId === 'parent_1').length
    await expect(
      board.settle({
        runId: run.id,
        status: 'succeeded',
        result: 'the parent repeats the success',
        spentMicros: 0
      })
    ).resolves.toMatchObject({ id: run.id, status: 'succeeded' })
    expect(fakes.submits.filter((entry) => entry.agentId === 'parent_1')).toHaveLength(deliveries)
  })

  it('settles a run failed when the fake runner rejects', async () => {
    const fakes = makePorts()
    const board = new SubagentSwitchboard({
      rootDir: dir,
      ports: {
        ...fakes.ports,
        awaitOutcome: async () => {
          throw new Error('runner crashed')
        }
      }
    })
    const run = await board.spawn({
      parentId: 'parent_1',
      parentRunId: null,
      slotName: 'scout',
      mandate: mandate()
    })
    const settled = await waitForRun(board, run.id, (entry) => entry.reapedAt !== null)
    expect(settled.status).toBe('failed')
    expect(settled.result).toContain('runner crashed')
  })
})

/* ── Calls ────────────────────────────────────────────────────────────── */

describe('calls', () => {
  it('refuses a self-call and an empty brief', async () => {
    const { board } = makeBoard()
    await expect(board.place({ callerId: 'a', calleeId: 'a', brief: 'hello' })).rejects.toMatchObject({
      code: 'call_self'
    })
    await expect(board.place({ callerId: 'a', calleeId: 'b', brief: '   ' })).rejects.toMatchObject({
      code: 'call_brief_invalid'
    })
  })

  it('refuses a busy callee honestly instead of queueing', async () => {
    const { board, busy } = makeBoard()
    busy.add('b')
    const record = await board.place({ callerId: 'a', calleeId: 'b', brief: 'ping' })
    expect(record.status).toBe('busy')
    expect(record.failureNote).toContain('mid-turn')
    expect((await board.history())[0].id).toBe(record.id)
  })

  it('routes an answer back to the waiting caller', async () => {
    const { board, submits } = makeBoard()
    const callPromise = board.place({ callerId: 'a', calleeId: 'b', brief: 'what is the port?' })
    await until(() => submits.length === 1)
    const live = board.liveStack()[0]
    expect(submits[0].prompt).toContain(answerMarker(live.callId))
    const completed = await board.answer(live.callId, 'the port is 4319')
    expect(completed?.status).toBe('completed')
    expect(completed?.answer).toBe('the port is 4319')
    await expect(callPromise).resolves.toMatchObject({
      id: live.callId,
      status: 'completed',
      answer: 'the port is 4319'
    })
    expect(isCallTerminal('completed')).toBe(true)
  })

  it('refuses a call that would close a cycle of waits', async () => {
    const { board } = makeBoard()
    const first = board.place({ callerId: 'a', calleeId: 'b', brief: 'question one' })
    await until(() => board.pendingCount() === 1)
    const live = board.liveStack()[0]
    const second = await board.place({ callerId: 'b', calleeId: 'a', brief: 'question two' })
    expect(second.status).toBe('declined')
    expect(second.failureNote).toContain('cycle')
    await board.answer(live.callId, 'first answer')
    await expect(first).resolves.toMatchObject({ status: 'completed' })
  })

  it('refuses past the live stack floor', async () => {
    const { board } = makeBoard({ maxStackDepth: 1 })
    const first = board.place({ callerId: 'a', calleeId: 'b', brief: 'one' })
    await until(() => board.pendingCount() === 1)
    const live = board.liveStack()[0]
    const second = await board.place({ callerId: 'c', calleeId: 'd', brief: 'two' })
    expect(second.status).toBe('declined')
    expect(second.failureNote).toContain('depth floor')
    await board.answer(live.callId, 'done')
    await first
  })

  it('expires a ringing call when its deadline fires', async () => {
    const scheduler = manualScheduler()
    const { board } = makeBoard({ schedule: scheduler.schedule })
    const callPromise = board.place({ callerId: 'a', calleeId: 'b', brief: 'are you there?' })
    await until(() => board.pendingCount() === 1)
    expect(scheduler.pending()).toBe(1)
    scheduler.fireAll()
    await expect(callPromise).resolves.toMatchObject({ status: 'timeout' })
    expect(board.pendingCount()).toBe(0)
  })

  /* REGRESSION: expire() deleted the pending entry and then awaited the disk
     write. A failed write left the caller's promise unsettled forever and the
     `void this.expire(...)` call became an unhandled rejection. */
  it('expires a ringing call even when its timeout record cannot be persisted', async () => {
    const scheduler = manualScheduler()
    const { board, submits } = makeBoard({ schedule: scheduler.schedule })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const callPromise = board.place({ callerId: 'a', calleeId: 'b', brief: 'still there?' })
      // The ring is persisted and delivered before we break the state path.
      await until(() => submits.length === 1)
      // Break the state path: a file where the subagents directory should be.
      rmSync(join(dir, 'subagents'), { recursive: true, force: true })
      writeFileSync(join(dir, 'subagents'), 'blocked')
      scheduler.fireAll()
      await expect(callPromise).resolves.toMatchObject({ status: 'timeout' })
      expect(board.pendingCount()).toBe(0)
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('declines honestly when the ring cannot be delivered', async () => {
    const { board, failSubmit } = makeBoard()
    failSubmit.add('b')
    const record = await board.place({ callerId: 'a', calleeId: 'b', brief: 'hello?' })
    expect(record.status).toBe('declined')
    expect(record.failureNote).toContain('could not be delivered')
    expect(board.pendingCount()).toBe(0)
  })

  it('persists the call log across instances', async () => {
    const first = makeBoard()
    const callPromise = first.board.place({ callerId: 'a', calleeId: 'b', brief: 'persist me' })
    await until(() => first.board.pendingCount() === 1)
    const live = first.board.liveStack()[0]
    await first.board.answer(live.callId, 'persisted answer')
    await callPromise
    const second = makeBoard()
    const history = await second.board.history()
    expect(history).toHaveLength(1)
    expect(history[0].answer).toBe('persisted answer')
    expect((await second.board.getCall(live.callId)).status).toBe('completed')
  })

  it('does not route an answer that arrives after the deadline', async () => {
    const scheduler = manualScheduler()
    const { board } = makeBoard({ schedule: scheduler.schedule })
    const callPromise = board.place({ callerId: 'a', calleeId: 'b', brief: 'are you there?' })
    await until(() => board.pendingCount() === 1)
    const live = board.liveStack()[0]
    scheduler.fireAll()
    await expect(callPromise).resolves.toMatchObject({ status: 'timeout' })
    await expect(board.answer(live.callId, 'too late')).resolves.toBeNull()
  })

  it('refuses a second concurrent call to the same callee instead of queueing it', async () => {
    const fakes = makePorts()
    let releaseBusy!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseBusy = resolve
    })
    const realIsBusy = fakes.ports.isBusy
    fakes.ports.isBusy = async (agentId) => {
      await gate
      return realIsBusy(agentId)
    }
    const board = new SubagentSwitchboard({ rootDir: dir, ports: fakes.ports })
    const first = board.place({ callerId: 'a', calleeId: 'b', brief: 'first' })
    const second = board.place({ callerId: 'c', calleeId: 'b', brief: 'second' })
    releaseBusy()
    await until(() => board.pendingCount() === 1)
    const live = board.liveStack()[0]
    expect(live.calleeId).toBe('b')
    await board.answer(live.callId, 'done')
    const results = await Promise.all([first, second])
    expect(results.map((record) => record.status).sort()).toEqual(['busy', 'completed'])
  })

  it('never overshoots the stack floor when calls race', async () => {
    const fakes = makePorts()
    let releaseBusy!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseBusy = resolve
    })
    const realIsBusy = fakes.ports.isBusy
    fakes.ports.isBusy = async (agentId) => {
      await gate
      return realIsBusy(agentId)
    }
    const board = new SubagentSwitchboard({
      rootDir: dir,
      ports: fakes.ports,
      maxStackDepth: 1
    })
    const first = board.place({ callerId: 'a', calleeId: 'b', brief: 'one' })
    const second = board.place({ callerId: 'c', calleeId: 'd', brief: 'two' })
    releaseBusy()
    await until(() => board.pendingCount() === 1)
    const live = board.liveStack()[0]
    await board.answer(live.callId, 'done')
    const results = await Promise.all([first, second])
    expect(results.map((record) => record.status).sort()).toEqual(['completed', 'declined'])
  })

  it('parses the answer marker out of a callee message', () => {
    expect(answerMarker('cld_123')).toBe('# ANSWER: cld_123')
    expect(extractCallAnswer('the answer is 42\n# ANSWER: cld_123')).toEqual({
      callId: 'cld_123',
      answer: 'the answer is 42'
    })
    expect(extractCallAnswer('no marker here')).toBeNull()
  })
})

/* ── Corrupt state ────────────────────────────────────────────────────── */

describe('corrupt state', () => {
  function seedState(content: string): string {
    const stateDir = join(dir, 'subagents')
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(join(stateDir, 'switchboard.json'), content, 'utf8')
    return stateDir
  }

  it('quarantines an unparseable state file and refuses writes until the marker is resolved', async () => {
    const corrupt = '{{{ not json'
    const stateDir = seedState(corrupt)
    const { board, hires } = makeBoard()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      /* A write is the very first operation: it must be refused BEFORE
       * hiring, so no worker is leaked. */
      await expect(
        board.spawn({
          parentId: 'parent_1',
          parentRunId: null,
          slotName: 'scout',
          mandate: mandate()
        })
      ).rejects.toMatchObject({ code: 'storage_failed' })
      expect(hires).toHaveLength(0)

      /* Reads keep working from an empty document. */
      expect(await board.list()).toEqual([])

      const aside = readdirSync(stateDir).find((name) =>
        name.startsWith('switchboard.json.corrupt-')
      )
      expect(aside).toBeTruthy()
      expect(readFileSync(join(stateDir, aside!), 'utf8')).toBe(corrupt)
      expect(existsSync(join(stateDir, 'switchboard.json'))).toBe(false)
      expect(existsSync(join(stateDir, 'switchboard.json.blocked'))).toBe(true)
    } finally {
      error.mockRestore()
    }
  })

  it('quarantines an incompatible (newer-version) state file and names the reason', async () => {
    const newer = JSON.stringify({ version: 99, runs: [], calls: [], slotCounters: {} })
    const stateDir = seedState(newer)
    const { board } = makeBoard()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(await board.fences()).toMatchObject({
        maxDepth: 2,
        maxFanoutPerParent: 4,
        maxLiveRuns: 24
      })
      const aside = readdirSync(stateDir).find((name) =>
        name.startsWith('switchboard.json.corrupt-')
      )
      expect(aside).toBeTruthy()
      expect(readFileSync(join(stateDir, aside!), 'utf8')).toBe(newer)
      const marker = JSON.parse(
        readFileSync(join(stateDir, 'switchboard.json.blocked'), 'utf8')
      ) as { reason: string; quarantinedTo: string | null }
      expect(marker.reason).toContain('unsupported state version 99')
      expect(marker.quarantinedTo).toContain('switchboard.json.corrupt-')
    } finally {
      error.mockRestore()
    }
  })

  it('keeps a valid state file untouched', async () => {
    const valid = JSON.stringify({
      version: 1,
      runs: [],
      calls: [],
      slotCounters: {},
      maxDepth: 2,
      maxFanoutPerParent: 3,
      maxLiveRuns: 5
    })
    const stateDir = seedState(valid)
    const { board } = makeBoard()
    expect(await board.fences()).toMatchObject({
      maxDepth: 2,
      maxFanoutPerParent: 3,
      maxLiveRuns: 5
    })
    expect(readFileSync(join(stateDir, 'switchboard.json'), 'utf8')).toBe(valid)
    expect(readdirSync(stateDir)).toEqual(['switchboard.json'])
  })
})
