import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CoworkCase, CoworkMandate } from '@shared/cowork'

/**
 * The coordinator's run lifecycle, tested through the service: a start that
 * cannot make its state move must leave no running marker and no orphan task,
 * and a cancel must stop the run it started (also after a restart, when the
 * task id is recovered from the durable outbox).
 */

let dir: string

/* One directory for the whole file: `coworkStore` is a module singleton that
 * caches after the first read, so the root must not move between tests. */
vi.mock('../paths', () => ({
  getPaths: () => ({
    root: (globalThis as unknown as { __siLifecycleRoot: string }).__siLifecycleRoot,
    cowork: (globalThis as unknown as { __siLifecycleRoot: string }).__siLifecycleRoot
  })
}))

const h = vi.hoisted(() => ({
  sendMessage: vi.fn(async (_input: { taskId: string; text: string }) => ({})),
  stop: vi.fn(async (_taskId: string) => {}),
  createTask: vi.fn(async (input: Record<string, unknown>) => ({ id: 'task-live', ...input })),
  deleteTask: vi.fn(async (_id: string) => {}),
  getTask: vi.fn()
}))

vi.mock('../agent/runtime', () => ({
  agentRuntime: { sendMessage: h.sendMessage, stop: h.stop }
}))
vi.mock('../store', () => ({
  store: { createTask: h.createTask, deleteTask: h.deleteTask, getTask: h.getTask }
}))

import { CoWorkService } from './service'
import { coworkStore } from './store'

const OWNER = 'local-user'
const CLOCK = '2026-01-01T01:00:00.000Z'

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'si-cowork-lifecycle-'))
  ;(globalThis as unknown as { __siLifecycleRoot: string }).__siLifecycleRoot = dir
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  vi.clearAllMocks()
})

function caseRecord(id: string, overrides: Partial<CoworkCase> = {}): CoworkCase {
  return {
    schemaVersion: 1,
    id,
    mode: 'co-work',
    contextId: 'ctx',
    ownerId: OWNER,
    goal: 'Settle the invoice',
    constraints: [],
    successCriteria: [],
    state: 'queued',
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

async function seedCase(id: string, state: CoworkCase['state']): Promise<CoworkCase> {
  const record = caseRecord(id, { state, revision: 2 })
  const mandate: CoworkMandate = {
    id: `mandate-${id}`,
    caseId: id,
    ownerId: OWNER,
    purpose: record.goal,
    scope: [],
    allowedOperations: ['read', 'search', 'write', 'execute', 'export'],
    limits: { maxRuns: 3 },
    approvalRequired: true,
    policyVersion: 'policy-1',
    issuedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2027-01-01T00:00:00.000Z'
  }
  await coworkStore.putMandate(mandate)
  await coworkStore.putCase({ ...record, mandateId: mandate.id })
  return record
}

describe('the coordinator run lifecycle', () => {
  it('starts a fresh scoped case along the legal planning path and refuses a second start', async () => {
    await seedCase('case-fresh-start', 'scoped')
    h.createTask.mockResolvedValueOnce({ id: 'task-fresh', mode: 'cowork' })
    const service = new CoWorkService(() => CLOCK)

    /* Starting a case IS the owner's approval: scoped -> planned -> queued ->
       running, applied atomically (one durable write). */
    const started = await service.startCase({
      caseId: 'case-fresh-start',
      principalId: OWNER,
      prompt: 'go'
    })
    expect(started.state).toBe('running')
    // Seeded at revision 2, and each of the three legal moves increments it.
    expect(started.revision).toBe(5)
    expect(h.createTask).toHaveBeenCalledTimes(1)
    expect(h.sendMessage).toHaveBeenCalledWith({ taskId: 'task-fresh', text: 'go' })

    /* The journal records the honest route, not a jump from scoped to
       running. */
    expect(
      service.journalFor('case-fresh-start').map((entry) => `${entry.from}->${entry.to}`)
    ).toEqual(['scoped->planned', 'planned->queued', 'queued->running'])

    // A second start is refused while the run is live, and creates nothing.
    await expect(
      service.startCase({ caseId: 'case-fresh-start', principalId: OWNER, prompt: 'again' })
    ).rejects.toThrow(/already running/i)
    expect(h.createTask).toHaveBeenCalledTimes(1)
  })

  it('stops the run a case started when the case is cancelled', async () => {
    await seedCase('case-live', 'queued')
    h.createTask.mockResolvedValueOnce({ id: 'task-live', mode: 'cowork' })
    const service = new CoWorkService(() => CLOCK)

    const started = await service.startCase({
      caseId: 'case-live',
      principalId: OWNER,
      prompt: 'Do it'
    })
    expect(started.state).toBe('running')
    expect(h.sendMessage).toHaveBeenCalledWith({ taskId: 'task-live', text: 'Do it' })

    const cancelled = await service.cancelCase('case-live', OWNER, 'changed my mind')
    expect(cancelled.state).toBe('cancelled')
    expect(h.stop).toHaveBeenCalledWith('task-live')
  })

  it('finds the task from the durable outbox after a restart', async () => {
    await seedCase('case-restart', 'queued')
    h.createTask.mockResolvedValueOnce({ id: 'task-restart', mode: 'cowork' })
    const first = new CoWorkService(() => CLOCK)
    await first.startCase({ caseId: 'case-restart', principalId: OWNER, prompt: 'Do it' })

    // A fresh process: the in-memory running map is empty, but the
    // `case-started` outbox entry still names the task.
    const second = new CoWorkService(() => CLOCK)
    await second.cancelCase('case-restart', OWNER, 'stop from a new process')
    expect(h.stop).toHaveBeenCalledWith('task-restart')
  })
})

describe('the coordinator enforces case revisions', () => {
  it('refuses a stale case write with a typed conflict', async () => {
    const seeded = await seedCase('case-cas-store', 'scoped')
    const stale = { ...seeded, note: 'written from a stale read' }
    await expect(coworkStore.putCase(stale, seeded.revision - 1)).rejects.toMatchObject({
      name: 'CoworkConflictError',
      code: 'CONFLICT'
    })
    // The stored case is untouched.
    expect((await coworkStore.getCase('case-cas-store'))?.note).toBeUndefined()
  })

  it('re-reads and retries once when a cancel conflicts', async () => {
    await seedCase('case-cas-retry', 'scoped')
    const service = new CoWorkService(() => CLOCK)
    const original = coworkStore.putCase.bind(coworkStore)
    let conflicts = 1
    const spy = vi.spyOn(coworkStore, 'putCase').mockImplementation(async (next, expected) => {
      if (expected !== undefined && conflicts > 0) {
        conflicts -= 1
        // A concurrent writer bumps the revision between our read and write.
        const fresh = await coworkStore.getCase(next.id)
        await original(
          { ...fresh!, note: 'concurrent edit', revision: fresh!.revision + 1 },
          fresh!.revision
        )
      }
      return original(next, expected)
    })
    try {
      const cancelled = await service.cancelCase('case-cas-retry', OWNER, 'stop')
      expect(cancelled.state).toBe('cancelled')
      expect(conflicts).toBe(0)
      // Only the committed move is journalled: the conflicting attempt left
      // no record of a move that never happened.
      expect(service.journalFor('case-cas-retry').map((entry) => entry.to)).toEqual([
        'cancelled'
      ])
    } finally {
      spy.mockRestore()
    }
  })

  it('surfaces a conflict that keeps happening after the retry', async () => {
    await seedCase('case-cas-surface', 'scoped')
    const service = new CoWorkService(() => CLOCK)
    const original = coworkStore.putCase.bind(coworkStore)
    const spy = vi.spyOn(coworkStore, 'putCase').mockImplementation(async (next, expected) => {
      if (expected !== undefined) {
        const fresh = await coworkStore.getCase(next.id)
        await original(
          { ...fresh!, note: 'concurrent edit', revision: fresh!.revision + 1 },
          fresh!.revision
        )
      }
      return original(next, expected)
    })
    try {
      await expect(service.cancelCase('case-cas-surface', OWNER, 'stop')).rejects.toMatchObject({
        name: 'CoworkConflictError',
        code: 'CONFLICT'
      })
    } finally {
      spy.mockRestore()
    }
  })
})
