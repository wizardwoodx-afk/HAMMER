/**
 * The switchboard↔runner seam: one runner run per switchboard run, observed
 * on repeat, mapped to the switchboard's outcome vocabulary, and never
 * rejecting into the switchboard's background watcher.
 */
import { describe, expect, it } from 'vitest'
import type { SubagentResult, SubagentRun } from '@shared/types'
import type { SubagentMandate, SubagentRunRecord } from './subagentSwitchboard'
import {
  SubagentRunnerBridge,
  buildRunnerInstruction,
  staffRoleFor,
  type RunnerBridgeRunInput,
  type RunnerBridgeRunner,
  type RunnerBridgeTeammate
} from './subagentRunnerBridge'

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

function runRecord(overrides: Partial<SubagentRunRecord> = {}): SubagentRunRecord {
  return {
    id: 'sub_1',
    parentId: 'task_1',
    childAgentId: 'child_1',
    parentRunId: null,
    depth: 0,
    slotName: 'scout',
    mandate: mandate(),
    status: 'running',
    spawnedAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    settledAt: null,
    reapedAt: null,
    result: null,
    resultJson: null,
    spentMicros: 0,
    ...overrides
  }
}

function runnerRun(overrides: Partial<SubagentRun> = {}): SubagentRun {
  return {
    id: 'subagent_1',
    taskId: 'task_1',
    role: 'research',
    instruction: 'do it',
    status: 'completed',
    startedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function makeRunner(options: {
  start?: (input: RunnerBridgeRunInput) => SubagentRun
  wait?: (id: string) => Promise<SubagentResult>
  get?: (id: string) => Promise<SubagentRun | undefined>
} = {}): { runner: RunnerBridgeRunner; starts: RunnerBridgeRunInput[]; waits: string[] } {
  const starts: RunnerBridgeRunInput[] = []
  const waits: string[] = []
  const runner: RunnerBridgeRunner = {
    start: (input) => {
      starts.push(input)
      return options.start ? options.start(input) : runnerRun()
    },
    wait: async (id) => {
      waits.push(id)
      return options.wait ? options.wait(id) : { summary: 'done', findings: ['one'] }
    },
    get: async (id) => (options.get ? options.get(id) : runnerRun())
  }
  return { runner, starts, waits }
}

function makeBridge(options: {
  runner: RunnerBridgeRunner
  teammate?: RunnerBridgeTeammate | null
  record?: SubagentRunRecord
}): SubagentRunnerBridge {
  return new SubagentRunnerBridge({
    runner: async () => options.runner,
    board: () => ({ getRun: async () => options.record ?? runRecord() }),
    teammates: () => ({ get: async () => options.teammate ?? null })
  })
}

const input = { runId: 'sub_1', agentId: 'child_1', mandate: mandate() }

describe('SubagentRunnerBridge', () => {
  it('starts one runner run for the hired worker and maps its report', async () => {
    const { runner, starts } = makeRunner()
    const bridge = makeBridge({
      runner,
      teammate: { name: 'Scout', job: 'Researcher', instructions: 'Stay brief', engineId: 'work' }
    })
    bridge.recordHiredRole('child_1', 'reviewer')

    const outcome = await bridge.awaitOutcome(input)

    expect(starts).toHaveLength(1)
    expect(starts[0]).toMatchObject({
      taskId: 'task_1',
      role: 'verify',
      engineId: 'work',
      timeoutMs: 60_000,
      allowedTools: ['read_file', 'search_files'],
      /* The hired worker is a coworker: it may use the switchboard, and a
       * spawn it issues is recorded under this run, not as a new root. */
      canDelegate: true,
      delegationParentRunId: 'sub_1'
    })
    expect(starts[0].instruction).toContain('You are Scout, Researcher')
    expect(starts[0].instruction).toContain('Map the parser')
    expect(outcome.status).toBe('succeeded')
    expect(outcome.result).toContain('done')
    expect(outcome.result).toContain('1. one')
    expect(outcome.resultJson).toMatchObject({ runnerRunId: 'subagent_1', role: 'research' })
    expect(outcome.spentMicros).toBe(0)
  })

  it('passes the mandate tool list to the runner as an attenuation', async () => {
    const { runner, starts } = makeRunner()
    const bridge = makeBridge({ runner })

    await bridge.awaitOutcome(input)

    expect(starts[0].allowedTools).toEqual(['read_file', 'search_files'])
  })

  it('cancels the runner run behind a switchboard run when asked', async () => {
    const cancelled: string[] = []
    const { runner } = makeRunner()
    runner.cancel = (id) => {
      cancelled.push(id)
      return true
    }
    const bridge = makeBridge({ runner })

    await bridge.awaitOutcome(input)
    await bridge.cancelRun({ runId: 'sub_1', agentId: 'child_1' })

    expect(cancelled).toEqual(['subagent_1'])
  })

  it('cancelRun is a no-op for a switchboard run it never started', async () => {
    const { runner } = makeRunner()
    runner.cancel = () => {
      throw new Error('must not cancel an unknown run')
    }
    const bridge = makeBridge({ runner })

    await expect(
      bridge.cancelRun({ runId: 'sub_unknown', agentId: 'child_x' })
    ).resolves.toBeUndefined()
  })

  it('observes the recorded runner run instead of executing the mandate twice', async () => {
    const { runner, starts, waits } = makeRunner()
    const bridge = makeBridge({ runner })

    const first = await bridge.awaitOutcome(input)
    const second = await bridge.awaitOutcome(input)

    expect(starts).toHaveLength(1)
    expect(new Set(waits)).toEqual(new Set(['subagent_1']))
    expect(second).toEqual(first)
  })

  it('shares one in-flight await between concurrent callers', async () => {
    let release!: (result: SubagentResult) => void
    const gate = new Promise<SubagentResult>((resolve) => {
      release = resolve
    })
    const { runner, starts, waits } = makeRunner({ wait: () => gate })
    const bridge = makeBridge({ runner })

    const first = bridge.awaitOutcome(input)
    const second = bridge.awaitOutcome(input)
    release({ summary: 'shared', findings: [] })
    const [a, b] = await Promise.all([first, second])

    expect(starts).toHaveLength(1)
    expect(waits).toHaveLength(1)
    expect(a.result).toContain('shared')
    expect(b).toEqual(a)
  })

  it('fails soft with the reason when the runner refuses to start', async () => {
    const { runner } = makeRunner({
      start: () => {
        throw new Error('run/busy: the worker is mid-turn')
      }
    })
    const bridge = makeBridge({ runner })

    const outcome = await bridge.awaitOutcome(input)

    expect(outcome.status).toBe('failed')
    expect(outcome.result).toContain('could not take the run')
    expect(outcome.result).toContain('mid-turn')
  })

  it('fails soft when waiting for the runner rejects', async () => {
    const { runner } = makeRunner({
      wait: async () => {
        throw new Error('Sub-agent run “subagent_1” has no report')
      }
    })
    const bridge = makeBridge({ runner })

    const outcome = await bridge.awaitOutcome(input)

    expect(outcome.status).toBe('failed')
    expect(outcome.result).toContain('no report')
  })

  it('maps a timed-out runner run to timed_out with its error text', async () => {
    const { runner } = makeRunner({
      get: async () => runnerRun({ status: 'failed', error: 'Sub-agent timed out after 60000ms.' })
    })
    const bridge = makeBridge({ runner })

    const outcome = await bridge.awaitOutcome(input)

    expect(outcome.status).toBe('timed_out')
    expect(outcome.result).toContain('Runner error: Sub-agent timed out')
  })

  it('maps a cancelled runner run to cancelled', async () => {
    const { runner } = makeRunner({
      get: async () => runnerRun({ status: 'cancelled' })
    })
    const bridge = makeBridge({ runner })

    await expect(bridge.awaitOutcome(input)).resolves.toMatchObject({ status: 'cancelled' })
  })

  it('keeps the report but never invents success when the run record cannot be reloaded', async () => {
    const { runner } = makeRunner({
      get: async () => {
        throw new Error('store unavailable')
      }
    })
    const bridge = makeBridge({ runner })

    const outcome = await bridge.awaitOutcome(input)

    /* The report text survives, but with no recorded terminal status the
     * outcome is failed: a missing record must not read as a success. */
    expect(outcome.status).toBe('failed')
    expect(outcome.result).toContain('done')
    expect(outcome.result).toContain('could not be read back')
    expect(outcome.resultJson).toMatchObject({ runnerRunId: 'subagent_1', runnerStatus: null })
  })

  it('never claims success for a runner record that is not terminal', async () => {
    const { runner } = makeRunner({ get: async () => runnerRun({ status: 'running' }) })
    const bridge = makeBridge({ runner })

    await expect(bridge.awaitOutcome(input)).resolves.toMatchObject({ status: 'failed' })
  })

  it('does not start a runner run for a switchboard run that already settled', async () => {
    const { runner, starts, waits } = makeRunner()
    const bridge = makeBridge({
      runner,
      record: runRecord({
        status: 'failed',
        result: 'the provider refused the call',
        settledAt: '2026-01-01T00:00:01.000Z',
        reapedAt: '2026-01-01T00:00:02.000Z'
      })
    })

    const outcome = await bridge.awaitOutcome(input)

    /* A settled run is reaped: nothing could receive a report, so executing
     * its mandate would only spend budget on work nobody can settle. */
    expect(starts).toHaveLength(0)
    expect(waits).toHaveLength(0)
    expect(outcome).toMatchObject({ status: 'failed', result: 'the provider refused the call' })
  })

  it('mirrors a settled success without re-executing it', async () => {
    const { runner, starts } = makeRunner()
    const bridge = makeBridge({
      runner,
      record: runRecord({ status: 'succeeded', result: 'entry points mapped' })
    })

    await expect(bridge.awaitOutcome(input)).resolves.toMatchObject({
      status: 'succeeded',
      result: 'entry points mapped'
    })
    expect(starts).toHaveLength(0)
  })

  it('remembers hired roles only while the process lives and defaults unknowns', () => {
    const bridge = makeBridge({ runner: makeRunner().runner })
    expect(bridge.roleOf('child_1')).toBeNull()
    bridge.recordHiredRole('child_1', 'operator')
    expect(bridge.roleOf('child_1')).toBe('operator')
    expect(bridge.roleOf('child_2')).toBeNull()
  })

  it('maps every switchboard role onto a staff voice', () => {
    expect(staffRoleFor('researcher')).toBe('research')
    expect(staffRoleFor('analyst')).toBe('analyze')
    expect(staffRoleFor('engineer')).toBe('engineering')
    expect(staffRoleFor('reviewer')).toBe('verify')
    expect(staffRoleFor('operator')).toBe('operations')
    expect(staffRoleFor('writer')).toBe('research')
    expect(staffRoleFor(null)).toBe('research')
  })

  it('clips an over-long instruction to the runner door cap', () => {
    const instruction = buildRunnerInstruction({
      mandate: mandate({ context: 'x'.repeat(8_000) }),
      slotName: 'scout'
    })
    expect(instruction.length).toBeLessThanOrEqual(8_000)
    expect(instruction).toContain('Map the parser')
  })
})
