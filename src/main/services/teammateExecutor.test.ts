/**
 * Teammate Executor contract: a pending handoff is executed by its
 * receiving teammate through the injected runner and resolved — `completed`
 * with the runner's report text, `rejected` with a bounded reason when the
 * runner throws. Non-ready teammates are skipped, already-resolved
 * handoffs are never touched, one handoff runs per teammate per drain, and
 * an overlapping drain never double-runs a teammate already in flight.
 * Temp-root backed; the runner is always a fake, so no provider is called.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { SubagentResult } from '@shared/types'
import type { RunSubagentInput } from '../agent/subagents/runner'
import { TeammateService } from './teammateProfile'
import { TeammateRoutines } from './teammateRoutines'
import { TeammateExecutor, teammateExecutor } from './teammateExecutor'

// The executor reads the originating task (folders, permission mode) from the
// shared store only when a handoff names one; this keeps the read a fixture.
const storeMock = vi.hoisted(() => ({ getTask: vi.fn() }))
vi.mock('../store', () => ({ store: { getTask: storeMock.getTask } }))

// Creating a handoff reads the shared teammate/wake singletons through the
// wiring module (lazy-imported by the routines service for its ready-guard
// and wake enqueue). Mock that wiring with temp-root instances — the same
// pattern the routines tests use — so no suite touches a real profile and
// the guard sees an unknown id (ad-hoc handoffs stay allowed) on this
// store. The executor under test uses its own per-test temp instances,
// injected below, never the wiring singletons.
vi.mock('./agentSystems', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-teammate-executor-wiring-'))
  const { TeammateService } = await import('./teammateProfile')
  const { WakeQueue } = await import('./wakeQueue')
  return {
    teammateService: new TeammateService({ rootDir: path.join(root, 'teammates') }),
    wakeQueue: new WakeQueue({ rootDir: path.join(root, 'wake-queue') })
  }
})

function makeWorld(routinesOpts?: { now?: () => number; handoffTtlMs?: number }) {
  const dir = mkdtempSync(join(tmpdir(), 'si-teammate-executor-'))
  const profiles = new TeammateService({ rootDir: dir })
  const routines = new TeammateRoutines({ rootDir: dir, ...routinesOpts })
  return { dir, profiles, routines }
}

function fakeRunner(impl?: (input: RunSubagentInput) => Promise<SubagentResult>) {
  const calls: RunSubagentInput[] = []
  const run = vi.fn(async (input: RunSubagentInput): Promise<SubagentResult> => {
    calls.push(input)
    return impl ? impl(input) : { summary: 'Done.', findings: ['First finding'] }
  })
  return { runner: { run }, calls }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('TeammateExecutor', () => {
  it('exports its own-module singleton', () => {
    expect(teammateExecutor).toBeInstanceOf(TeammateExecutor)
  })

  it('executes the oldest pending handoff and resolves it completed with the runner result', async () => {
    const { profiles, routines } = makeWorld()
    const teammate = await profiles.create({
      name: 'Digest Helper',
      job: 'summarize the overnight notes',
      instructions: 'Always cite the source note.'
    })
    await profiles.remember({
      teammateId: teammate.id,
      kind: 'fact',
      text: 'The owner prefers morning digests.'
    })
    const first = await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: teammate.id,
      task: 'Summarize the overnight notes'
    })
    const second = await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: teammate.id,
      task: 'Draft the follow-up'
    })

    const { runner, calls } = fakeRunner()
    const executor = new TeammateExecutor({ profiles, routines, runner })
    const result = await executor.drainPending()

    expect(result).toEqual({ executed: 1, completed: 1, failed: 0 })
    expect(calls).toHaveLength(1)
    // No linked task: the run is filed under the handoff's own id.
    expect(calls[0]?.taskId).toBe(first.id)
    // The instruction carries the job, the standing instructions, the
    // remembered fact, the task text, and the reply contract.
    expect(calls[0]?.instruction).toContain('summarize the overnight notes')
    expect(calls[0]?.instruction).toContain('Always cite the source note.')
    expect(calls[0]?.instruction).toContain('The owner prefers morning digests.')
    expect(calls[0]?.instruction).toContain('Summarize the overnight notes')
    expect(calls[0]?.instruction).toContain('reply with the outcome')

    const listed = await routines.listHandoffs({ teammateId: teammate.id })
    expect(listed.find((h) => h.id === first.id)).toMatchObject({
      status: 'completed',
      result: 'Done.\n1. First finding',
      resolvedBy: teammate.id
    })
    // One handoff per drain slot: the second waits for a later drain.
    expect((await routines.pendingHandoffs(teammate.id)).map((h) => h.id)).toEqual([second.id])
  })

  it('rejects the handoff with a bounded reason when the runner throws', async () => {
    const { profiles, routines } = makeWorld()
    const teammate = await profiles.create({ name: 'Scout', job: 'research leads' })
    const handoff = await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: teammate.id,
      task: 'Research the leads'
    })

    const { runner, calls } = fakeRunner(async () => {
      throw new Error(`provider exploded: ${'x'.repeat(600)}`)
    })
    const executor = new TeammateExecutor({ profiles, routines, runner })
    const result = await executor.drainPending()

    expect(result).toEqual({ executed: 1, completed: 0, failed: 1 })
    expect(calls).toHaveLength(1)
    const listed = await routines.listHandoffs({ teammateId: teammate.id })
    const rejected = listed.find((h) => h.id === handoff.id)
    expect(rejected?.status).toBe('rejected')
    expect(rejected?.resolvedBy).toBe(teammate.id)
    expect(rejected?.result).toContain('provider exploded')
    expect(rejected?.result?.length).toBeLessThanOrEqual(500)
    expect(await routines.pendingHandoffs(teammate.id)).toEqual([])
  })

  it('rejects a pending handoff addressed to a teammate that is no longer ready to act', async () => {
    const { profiles, routines } = makeWorld()
    const teammate = await profiles.create({ name: 'Paused Scout', job: 'research leads' })
    const handoff = await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: teammate.id,
      task: 'Research the leads'
    })
    await profiles.pauseTeammate(teammate.id)

    const { runner, calls } = fakeRunner()
    const executor = new TeammateExecutor({ profiles, routines, runner })
    const result = await executor.drainPending()

    expect(result).toEqual({ executed: 0, completed: 0, failed: 0 })
    expect(calls).toHaveLength(0)
    // A paused teammate can never consume it, so it is rejected honestly
    // instead of staying pending forever.
    expect(await routines.pendingHandoffs(teammate.id)).toEqual([])
    const rejected = (await routines.listHandoffs({ teammateId: teammate.id })).find(
      (h) => h.id === handoff.id
    )
    expect(rejected?.status).toBe('rejected')
    expect(rejected?.resolvedBy).toBe('system')
    expect(rejected?.result).toContain('paused')
  })

  it('expires a pending handoff past the TTL during a drain', async () => {
    let now = Date.parse('2026-01-05T12:00:00.000Z')
    const { profiles, routines } = makeWorld({ now: () => now, handoffTtlMs: 60_000 })
    const teammate = await profiles.create({ name: 'Slow Scout', job: 'research leads' })
    const handoff = await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: teammate.id,
      task: 'Old task'
    })
    now += 61_000

    const { runner, calls } = fakeRunner()
    const executor = new TeammateExecutor({ profiles, routines, runner })
    expect(await executor.drainPending()).toEqual({ executed: 0, completed: 0, failed: 0 })
    expect(calls).toHaveLength(0)
    expect((await routines.listHandoffs()).find((h) => h.id === handoff.id)?.status).toBe(
      'rejected'
    )
  })

  it('never touches a handoff that was already resolved', async () => {
    const { profiles, routines } = makeWorld()
    const teammate = await profiles.create({ name: 'Scout', job: 'research leads' })
    const settled = await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: teammate.id,
      task: 'Yesterday task'
    })
    const settledRecord = await routines.resolveHandoff(
      settled.id,
      'completed',
      'Handled manually.',
      teammate.id
    )
    const waiting = await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: teammate.id,
      task: 'Today task'
    })

    const { runner, calls } = fakeRunner()
    const executor = new TeammateExecutor({ profiles, routines, runner })
    const result = await executor.drainPending()

    expect(result).toEqual({ executed: 1, completed: 1, failed: 0 })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.taskId).toBe(waiting.id)
    expect(calls[0]?.instruction).toContain('Today task')
    expect(calls[0]?.instruction).not.toContain('Yesterday task')

    const listed = await routines.listHandoffs({ teammateId: teammate.id })
    expect(listed.find((h) => h.id === settled.id)).toEqual(settledRecord)
  })

  it('does not double-run a teammate while a drain is already in flight for it', async () => {
    const { profiles, routines } = makeWorld()
    const teammate = await profiles.create({ name: 'Scout', job: 'research leads' })
    const handoff = await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: teammate.id,
      task: 'Research the leads'
    })

    const gate = deferred<SubagentResult>()
    const calls: RunSubagentInput[] = []
    const runner = {
      run: vi.fn(async (input: RunSubagentInput): Promise<SubagentResult> => {
        calls.push(input)
        return gate.promise
      })
    }
    const executor = new TeammateExecutor({ profiles, routines, runner })

    const firstDrain = executor.drainPending()
    await vi.waitFor(() => expect(calls).toHaveLength(1))

    // The first drain holds the teammate mid-run; a concurrent drain must
    // skip it entirely rather than start the same handoff twice.
    const second = await executor.drainPending()
    expect(second).toEqual({ executed: 0, completed: 0, failed: 0 })
    expect(calls).toHaveLength(1)

    gate.resolve({ summary: 'Finished.', findings: [] })
    await expect(firstDrain).resolves.toEqual({ executed: 1, completed: 1, failed: 0 })
    expect(calls).toHaveLength(1)

    const listed = await routines.listHandoffs({ teammateId: teammate.id })
    expect(listed.find((h) => h.id === handoff.id)).toMatchObject({
      status: 'completed',
      result: 'Finished.',
      resolvedBy: teammate.id
    })
  })

  it('is a no-op with zeros when nothing is pending', async () => {
    const { profiles, routines } = makeWorld()
    const { runner, calls } = fakeRunner()
    const executor = new TeammateExecutor({ profiles, routines, runner })

    // No teammates on the roster at all.
    expect(await executor.drainPending()).toEqual({ executed: 0, completed: 0, failed: 0 })

    // A ready teammate with an empty queue is equally a no-op.
    await profiles.create({ name: 'Idle Scout', job: 'research leads' })
    expect(await executor.drainPending()).toEqual({ executed: 0, completed: 0, failed: 0 })
    expect(calls).toHaveLength(0)
  })

  it('stops at the drain limit, one handoff per teammate', async () => {
    const { profiles, routines } = makeWorld()
    const first = await profiles.create({ name: 'First Scout', job: 'research leads' })
    const second = await profiles.create({ name: 'Second Scout', job: 'research leads' })
    await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: first.id,
      task: 'First task'
    })
    const waiting = await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: second.id,
      task: 'Second task'
    })

    const { runner, calls } = fakeRunner()
    const executor = new TeammateExecutor({ profiles, routines, runner })
    const result = await executor.drainPending(1)

    expect(result).toEqual({ executed: 1, completed: 1, failed: 0 })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.instruction).toContain('First task')
    expect(await routines.pendingHandoffs(first.id)).toEqual([])
    expect((await routines.pendingHandoffs(second.id)).map((h) => h.id)).toEqual([waiting.id])
  })

  it('runs a teammate in its Engine mode and carries the originating task folders', async () => {
    const { profiles, routines } = makeWorld()
    const workTeammate = await profiles.create({
      name: 'Work Scout',
      job: 'ship the brief',
      engineId: 'work'
    })
    const personalTeammate = await profiles.create({
      name: 'Personal Scout',
      job: 'read the mail',
      engineId: 'personal'
    })
    const originTaskId = 'task-origin'
    storeMock.getTask.mockImplementation((id: string) =>
      id === originTaskId
        ? { id, folders: ['C:/work'], permissionMode: 'manual' }
        : undefined
    )
    await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: workTeammate.id,
      task: 'Do the work',
      taskId: originTaskId
    })
    await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: personalTeammate.id,
      task: 'Check the mail'
    })

    const { runner, calls } = fakeRunner()
    const executor = new TeammateExecutor({ profiles, routines, runner })
    expect(await executor.drainPending()).toEqual({ executed: 2, completed: 2, failed: 0 })

    const workCall = calls.find((call) => call.taskId === originTaskId)
    expect(workCall?.mode).toBe('cowork')
    expect(workCall?.permissions?.folders).toEqual(['C:/work'])
    const personalCall = calls.find((call) => call.taskId !== originTaskId)
    expect(personalCall?.mode).toBe('chat')
    // No originating task: nothing to inherit a permission ceiling from.
    expect(personalCall?.permissions).toBeUndefined()
    /* A coworker is not a leaf: both engines' runs may reach the switchboard
     * (which then applies its own mandate/engine/depth fences). */
    expect(workCall?.canDelegate).toBe(true)
    expect(personalCall?.canDelegate).toBe(true)
  })

  it('leases the handoff accepted first and never re-runs it when the outcome write fails', async () => {
    const { profiles, routines } = makeWorld()
    const teammate = await profiles.create({ name: 'Scout', job: 'research leads' })
    const handoff = await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: teammate.id,
      task: 'Exactly once'
    })

    const { runner, calls } = fakeRunner()
    const executor = new TeammateExecutor({ profiles, routines, runner })
    const original = routines.resolveHandoff.bind(routines)
    const spy = vi
      .spyOn(routines, 'resolveHandoff')
      .mockImplementation(async (id, status, result, resolvedBy) => {
        if (status === 'completed') throw new Error('disk full')
        return original(id, status, result, resolvedBy)
      })

    expect(await executor.drainPending()).toEqual({ executed: 1, completed: 1, failed: 0 })
    expect(calls).toHaveLength(1)
    // The lease survived the failed completion write, so the handoff is no
    // longer pending and cannot execute a second time.
    expect((await routines.listHandoffs()).find((h) => h.id === handoff.id)?.status).toBe(
      'accepted'
    )

    spy.mockImplementation(original)
    expect(await executor.drainPending()).toEqual({ executed: 0, completed: 0, failed: 0 })
    expect(calls).toHaveLength(1)
    // The saved outcome was written on the next drain, not the run repeated.
    expect((await routines.listHandoffs()).find((h) => h.id === handoff.id)).toMatchObject({
      status: 'completed',
      result: 'Done.\n1. First finding',
      resolvedBy: teammate.id
    })
    spy.mockRestore()
  })

  it('does not run a handoff it cannot lease', async () => {
    const { profiles, routines } = makeWorld()
    const teammate = await profiles.create({ name: 'Scout', job: 'research leads' })
    const handoff = await routines.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: teammate.id,
      task: 'Lease me'
    })

    const { runner, calls } = fakeRunner()
    const executor = new TeammateExecutor({ profiles, routines, runner })
    const spy = vi
      .spyOn(routines, 'resolveHandoff')
      .mockRejectedValueOnce(new Error('disk full'))

    expect(await executor.drainPending()).toEqual({ executed: 0, completed: 0, failed: 0 })
    expect(calls).toHaveLength(0)
    expect((await routines.listHandoffs()).find((h) => h.id === handoff.id)?.status).toBe(
      'pending'
    )
    spy.mockRestore()
  })
})
