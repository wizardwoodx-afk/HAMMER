/**
 * RECOVERR contract: classification over the durable records a crashed run
 * leaves (open journal steps, stale/paused/terminal Run Control handles,
 * staged outbox intents), refusal of terminal/corrupt/unknown-version runs,
 * the checkout lease fence, timer re-arm, idempotent double recover, the
 * suspend/resume/cancel controls and the signed audit records.
 *
 * Tmp-dir backed: every store is a real instance on a throwaway root, never
 * the profile. Time is an offset over the real clock so journal records
 * (which stamp nowIso()) and the injected services agree, and staleness needs
 * no real waiting.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RuntimeAuditEvent } from '@shared/audit'
import {
  RecoverrCancelInputSchema,
  RecoverrNoArgSchema,
  RecoverrSuspendInputSchema,
  RecoverrTaskInputSchema
} from '@shared/recoverr'
import { StepJournal } from './stepJournal'
import { RunControl } from './runControl'
import { EffectOutbox } from './effectOutbox'
import { GoalGraph } from './goalGraph'
import { WakeQueue } from './wakeQueue'
import { Recoverr, RecoverrError, openSteps } from './recoverr'

const TASK = 'task_00000000-0000-4000-8000-000000000001'
const TASK_B = 'task_00000000-0000-4000-8000-000000000002'
const RUN = `captain:${TASK}`

interface World {
  root: string
  journal: StepJournal
  control: RunControl
  outbox: EffectOutbox
  graph: GoalGraph
  wakes: WakeQueue
  recoverr: Recoverr
  audits: RuntimeAuditEvent[]
  advance: (ms: number) => void
}

function makeWorld(): World {
  const root = mkdtempSync(join(tmpdir(), 'si-recoverr-'))
  let offset = 0
  const now = (): number => Date.now() + offset
  const journal = new StepJournal({ rootDir: root })
  const control = new RunControl({ rootDir: join(root, 'run-control'), now })
  const outbox = new EffectOutbox({ rootDir: root, now })
  const graph = new GoalGraph({ rootDir: join(root, 'goal-graph'), now })
  const wakes = new WakeQueue({ rootDir: join(root, 'wake-queue'), now })
  const audits: RuntimeAuditEvent[] = []
  const recoverr = new Recoverr({
    rootDir: root,
    now,
    holderId: 'holder-test',
    services: {
      stepJournal: journal,
      runControl: control,
      effectOutbox: outbox,
      goalGraph: graph,
      wakeQueue: wakes
    },
    audit: async (event) => {
      audits.push(event)
      return true
    },
    taskInfo: (taskId) => ({
      title: `Title ${taskId}`,
      engine: 'personal',
      agentId: 'agent-1'
    })
  })
  return {
    root,
    journal,
    control,
    outbox,
    graph,
    wakes,
    recoverr,
    audits,
    advance: (ms) => {
      offset += ms
    }
  }
}

/** One finished tool step plus, optionally, an open one - a crashed run. */
async function seedJournal(
  world: World,
  taskId: string,
  options: { openKind?: 'tool' | 'timer'; openStepId?: string } = {}
): Promise<void> {
  const runId = `captain:${taskId}`
  await world.journal.begin(taskId, runId, 'step-done', 'tool', 'web_fetch')
  await world.journal.complete(taskId, runId, 'step-done', { ok: true })
  if (options.openKind) {
    await world.journal.begin(
      taskId,
      runId,
      options.openStepId ?? 'step-open',
      options.openKind,
      options.openKind === 'timer' ? 'wake timer' : 'run_command'
    )
  }
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<RecoverrError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  expect(error).toBeInstanceOf(RecoverrError)
  expect((error as RecoverrError).code).toBe(code)
  return error as RecoverrError
}

describe('openSteps', () => {
  it('keeps the newest started record per step id that no terminal record resolved', async () => {
    const world = makeWorld()
    await world.journal.begin(TASK, RUN, 'a', 'tool', 'one')
    await world.journal.fail(TASK, RUN, 'a', 'boom')
    await world.journal.begin(TASK, RUN, 'b', 'tool', 'two')
    await world.journal.begin(TASK, RUN, 'b', 'tool', 'two')
    const open = openSteps(await world.journal.list(TASK))
    expect(open.map((record) => record.stepId)).toEqual(['b'])
  })
})

describe('classification', () => {
  it('lists an interrupted run with an open step and counts states', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK, { openKind: 'tool' })

    const runs = await world.recoverr.list()
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({
      taskId: TASK,
      title: `Title ${TASK}`,
      engine: 'personal',
      state: 'recoverable',
      openSteps: 1
    })
    expect(runs[0]!.reasons).toContain('interrupted-step')
    expect(runs[0]!.reason).toContain('1 unfinished step')

    const status = await world.recoverr.status()
    expect(status.counts.recoverable).toBe(1)
    expect(status.total).toBe(1)
    expect(status.unreadable).toEqual([])
  })

  it('treats a fresh running handle as active and a stale one as recoverable', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK)
    world.control.register(TASK, RUN)

    expect(await world.recoverr.list()).toEqual([])
    expect((await world.recoverr.status()).counts.active).toBe(1)

    world.advance(10 * 60_000)
    const runs = await world.recoverr.list()
    expect(runs).toHaveLength(1)
    expect(runs[0]!.reasons).toContain('interrupted-run')
    expect(runs[0]!.runStatus).toBe('running')
  })

  it('lists a paused run and retires a terminal one', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK)
    world.control.register(TASK, RUN)
    world.control.pause(RUN, 'operator pause')

    const paused = await world.recoverr.list()
    expect(paused[0]!.state).toBe('recoverable')
    expect(paused[0]!.reasons).toContain('run-paused')

    world.control.cancel(RUN, 'done')
    expect(await world.recoverr.list()).toEqual([])
    expect((await world.recoverr.status()).counts.terminal).toBe(1)
  })

  it('counts staged outbox intents even without a run handle', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK)
    await world.outbox.stage({
      taskId: TASK,
      tool: 'send_email',
      reversibility: 'irreversible',
      idempotencyKey: 'key-1'
    })

    const runs = await world.recoverr.list()
    expect(runs[0]!.stagedEffects).toBe(1)
    expect(runs[0]!.reasons).toContain('staged-effects')
  })

  it('reports a corrupt journal as corrupt, never as recoverable', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK)
    const file = join(world.root, 'step-journal', `${TASK}.jsonl`)
    writeFileSync(file, `${readFileSync(file, 'utf8')}{not json\n`)
    const before = readFileSync(file, 'utf8')

    expect(await world.recoverr.list()).toEqual([])
    const status = await world.recoverr.status()
    expect(status.counts.corrupt).toBe(1)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('lists a staged intent with no journal, and recover points at the outbox', async () => {
    const world = makeWorld()
    await world.outbox.stage({
      taskId: TASK_B,
      tool: 'send_email',
      reversibility: 'irreversible',
      idempotencyKey: 'orphan-key'
    })

    const runs = await world.recoverr.list()
    expect(runs.map((entry) => entry.taskId)).toContain(TASK_B)
    expect(runs[0]!.openSteps).toBe(0)
    expect(runs[0]!.reasons).toContain('staged-effects')

    const error = await expectCode(world.recoverr.recover(TASK_B), 'not-found')
    expect(error.message).toContain('effect outbox')
  })
})

describe('recover', () => {
  it('seals one attempt, re-arms open timers, reports staged effects and never commits them', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK, { openKind: 'timer' })
    const intent = await world.outbox.stage({
      taskId: TASK,
      tool: 'send_email',
      reversibility: 'irreversible',
      idempotencyKey: 'key-1'
    })

    const attempt = await world.recoverr.recover(TASK)
    expect(attempt.repeated).toBe(false)
    expect(attempt.openSteps).toBe(1)
    expect(attempt.rearmedTimers).toBe(1)
    expect(attempt.stagedEffects).toEqual([intent.id])
    expect(attempt.auditRecorded).toBe(true)

    /* The wake went back into the run's lane; the effect stayed staged. */
    const wakes = world.wakes.peek(RUN)
    expect(wakes).toHaveLength(1)
    expect(wakes[0]!.reason).toBe('timer')
    expect((await world.outbox.get(intent.id))!.status).toBe('staged')

    /* The audit record names the action with counts only. */
    expect(world.audits).toHaveLength(1)
    expect(world.audits[0]!.action).toBe('recoverr.recover')
    expect(world.audits[0]!.metadata).toMatchObject({ rearmedTimers: 1, stagedEffects: 1 })

    /* The lease was taken and released. */
    expect(await world.graph.lease(TASK)).toBeNull()
  })

  it('is idempotent: a repeated recover returns the same attempt and does nothing twice', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK, { openKind: 'timer' })

    const first = await world.recoverr.recover(TASK)
    const second = await world.recoverr.recover(TASK)

    expect(second.repeated).toBe(true)
    expect(second.attemptId).toBe(first.attemptId)
    expect(second.at).toBe(first.at)
    expect(second.rearmedTimers).toBe(first.rearmedTimers)
    /* Only the first attempt re-armed a wake and wrote an audit record. */
    expect(world.wakes.peek(RUN)).toHaveLength(1)
    expect(world.audits).toHaveLength(1)
    const records = await world.journal.list(TASK)
    const recoverrRecords = records.filter((record) => record.stepId.startsWith('recoverr:'))
    expect(recoverrRecords).toHaveLength(2)
    expect(recoverrRecords.every((record) => record.idempotencyKey === first.attemptId)).toBe(true)
  })

  it('refuses a terminal run', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK, { openKind: 'tool' })
    world.control.register(TASK, RUN)
    world.control.cancel(RUN, 'finished')

    const error = await expectCode(world.recoverr.recover(TASK), 'terminal')
    expect(error.message).toContain('terminal')
  })

  it('refuses a corrupt journal and leaves the file untouched', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK, { openKind: 'tool' })
    const file = join(world.root, 'step-journal', `${TASK}.jsonl`)
    writeFileSync(file, `${readFileSync(file, 'utf8')}{torn\n`)
    const before = readFileSync(file, 'utf8')

    const error = await expectCode(world.recoverr.recover(TASK), 'corrupt')
    expect(error.detail.brokenAt).toBeDefined()
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('refuses a journal carrying a step kind this build does not know', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK, { openKind: 'tool' })
    const file = join(world.root, 'step-journal', `${TASK}.jsonl`)
    writeFileSync(
      file,
      `${readFileSync(file, 'utf8')}${JSON.stringify({
        seq: 99,
        taskId: TASK,
        runId: RUN,
        stepId: 'future-step',
        kind: 'hologram',
        name: 'future',
        status: 'started',
        startedAt: new Date().toISOString(),
        prevHash: '',
        hash: 'deadbeef'
      })}\n`
    )

    const error = await expectCode(world.recoverr.recover(TASK), 'unknown-version')
    expect(error.message).toContain('hologram')
  })

  it('refuses a task with no journal', async () => {
    const world = makeWorld()
    await expectCode(world.recoverr.recover(TASK_B), 'not-found')
  })

  it('refuses while another holder owns the task lease', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK, { openKind: 'tool' })
    await world.graph.checkout(TASK, 'other-holder', 60_000)

    const error = await expectCode(world.recoverr.recover(TASK), 'lease-held')
    expect(error.detail.holderId).toBe('other-holder')

    await world.graph.release(TASK, 'other-holder')
    const attempt = await world.recoverr.recover(TASK)
    expect(attempt.repeated).toBe(false)
  })

  it('refuses a corrupt lease store instead of failing raw', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK, { openKind: 'tool' })
    const dir = join(world.root, 'goal-graph')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'goals.json'), 'not json')

    await expectCode(world.recoverr.recover(TASK), 'store-unreadable')
    expect(readFileSync(join(dir, 'goals.json'), 'utf8')).toBe('not json')
  })

  it('refuses an unknown-version or corrupt RECOVERR ledger without resetting it', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK, { openKind: 'tool' })
    const stateFile = join(world.root, 'recoverr', 'state.json')
    mkdirSync(join(world.root, 'recoverr'), { recursive: true })

    writeFileSync(stateFile, '{"version":2,"suspensions":[]}')
    await expectCode(world.recoverr.recover(TASK), 'unknown-version')
    expect(readFileSync(stateFile, 'utf8')).toBe('{"version":2,"suspensions":[]}')

    writeFileSync(stateFile, 'not json at all')
    await expectCode(world.recoverr.suspend(TASK), 'corrupt')
    expect(readFileSync(stateFile, 'utf8')).toBe('not json at all')

    const status = await world.recoverr.status()
    expect(status.unreadable).toContain('recoverr')
  })
})

describe('suspend / resume / cancel', () => {
  it('suspends a running run, shows it suspended until a wake time, then resumes it', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK)
    world.control.register(TASK, RUN)
    const until = new Date(Date.now() + 3_600_000).toISOString()

    const suspended = await world.recoverr.suspend(TASK, until)
    expect(suspended.action).toBe('suspend')
    expect(suspended.run.state).toBe('suspended')
    expect(suspended.run.suspendedUntil).toBe(until)
    expect(world.control.get(RUN)!.status).toBe('paused')

    /* The wake time armed a timer on the task lane (agent-1). */
    expect(world.wakes.dueTimerAgents(Date.now() + 3_600_001)).toContain('agent-1')

    const resumed = await world.recoverr.resume(TASK)
    expect(resumed.action).toBe('resume')
    expect(world.control.get(RUN)!.status).toBe('running')
    expect(resumed.run.suspendedUntil).toBeUndefined()
    /* Resume wakes the lane explicitly. */
    expect(world.wakes.peek('agent-1').some((wake) => wake.reason === 'manual')).toBe(true)
  })

  it('refuses a wake time that is not in the future', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK, { openKind: 'tool' })
    await expectCode(
      world.recoverr.suspend(TASK, new Date(Date.now() - 1000).toISOString()),
      'invalid-input'
    )
    await expectCode(world.recoverr.suspend(TASK, 'not-a-date'), 'invalid-input')
  })

  it('cancels the run and the suspension but leaves staged effects staged', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK, { openKind: 'tool' })
    world.control.register(TASK, RUN)
    const intent = await world.outbox.stage({
      taskId: TASK,
      tool: 'send_email',
      reversibility: 'compensable',
      idempotencyKey: 'key-cancel'
    })
    await world.recoverr.suspend(TASK)

    const cancelled = await world.recoverr.cancel(TASK, 'operator cancelled')
    expect(cancelled.action).toBe('cancel')
    expect(world.control.get(RUN)!.status).toBe('cancelled')
    expect((await world.outbox.get(intent.id))!.status).toBe('staged')
    expect(world.audits.map((event) => event.action)).toEqual([
      'recoverr.suspend',
      'recoverr.cancel'
    ])
  })

  it('refuses to cancel a terminal run', async () => {
    const world = makeWorld()
    await seedJournal(world, TASK)
    world.control.register(TASK, RUN)
    world.control.complete(RUN)
    await expectCode(world.recoverr.cancel(TASK), 'terminal')
  })
})

describe('IPC boundary schemas', () => {
  it('accepts a real task id trimmed, and refuses empty, oversized or non-string input', () => {
    expect(RecoverrTaskInputSchema.parse({ taskId: ` ${TASK} ` })).toEqual({ taskId: TASK })
    expect(() => RecoverrTaskInputSchema.parse({})).toThrow()
    expect(() => RecoverrTaskInputSchema.parse({ taskId: '' })).toThrow()
    expect(() => RecoverrTaskInputSchema.parse({ taskId: 'x'.repeat(201) })).toThrow()
    expect(() => RecoverrTaskInputSchema.parse({ taskId: 42 })).toThrow()
    expect(() => RecoverrTaskInputSchema.parse('task')).toThrow()
  })

  it('bounds suspend until to an ISO instant and cancel reason to 500 chars', () => {
    expect(RecoverrSuspendInputSchema.parse({ taskId: TASK })).toEqual({ taskId: TASK })
    const until = '2026-01-02T03:04:05.000Z'
    expect(RecoverrSuspendInputSchema.parse({ taskId: TASK, until }).until).toBe(until)
    expect(() => RecoverrSuspendInputSchema.parse({ taskId: TASK, until: 'tomorrow' })).toThrow()
    expect(RecoverrCancelInputSchema.parse({ taskId: TASK, reason: 'why' }).reason).toBe('why')
    expect(() => RecoverrCancelInputSchema.parse({ taskId: TASK, reason: '' })).toThrow()
    expect(() => RecoverrCancelInputSchema.parse({ taskId: TASK, reason: 'x'.repeat(501) })).toThrow()
  })

  it('the no-argument doors accept undefined only', () => {
    expect(RecoverrNoArgSchema.parse(undefined)).toBeUndefined()
    expect(() => RecoverrNoArgSchema.parse({ taskId: TASK })).toThrow()
  })

  it('every RECOVERR channel is registered in main and exposed by the preload', () => {
    const main = readFileSync(join(process.cwd(), 'src/main/ipc.ts'), 'utf8')
    const preload = readFileSync(join(process.cwd(), 'src/preload/index.ts'), 'utf8')
    for (const key of [
      'recoverrStatus',
      'recoverrList',
      'recoverrRecover',
      'recoverrSuspend',
      'recoverrResume',
      'recoverrCancel'
    ]) {
      expect(main).toContain(`IPC.${key}`)
      expect(preload).toContain(`IPC.${key}`)
    }
  })
})
