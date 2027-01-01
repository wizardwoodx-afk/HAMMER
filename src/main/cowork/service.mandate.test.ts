import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CoworkCase, CoworkMandate } from '@shared/cowork'

/**
 * The coordinator consumes the mandate's run budget through the durable
 * mandate store: a start claims one run, the real count is what the limit is
 * judged on, a start at the limit is refused with the typed authority error,
 * and the count survives a store reload.
 */

let dir: string

vi.mock('../paths', () => ({
  getPaths: () => ({
    root: (globalThis as unknown as { __siMandateRunsRoot: string }).__siMandateRunsRoot,
    cowork: (globalThis as unknown as { __siMandateRunsRoot: string }).__siMandateRunsRoot
  })
}))

const h = vi.hoisted(() => ({
  sendMessage: vi.fn(async (_input: { taskId: string; text: string }) => ({})),
  stop: vi.fn(async (_taskId: string) => {}),
  createTask: vi.fn(async (input: Record<string, unknown>) => ({ id: 'task-mandate', ...input })),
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
import { MandateStore, mandateStore } from '../services/mandateStore'

const OWNER = 'local-user'
const CLOCK = '2026-01-01T01:00:00.000Z'

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'si-cowork-mandate-'))
  ;(globalThis as unknown as { __siMandateRunsRoot: string }).__siMandateRunsRoot = dir
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  vi.clearAllMocks()
})

async function seedMandate(id: string, maxRuns: number): Promise<void> {
  const mandate: CoworkMandate = {
    id,
    caseId: 'case-any',
    ownerId: OWNER,
    purpose: 'settle the invoice',
    scope: [],
    allowedOperations: ['read', 'search', 'write', 'execute', 'export'],
    limits: { maxRuns },
    approvalRequired: true,
    policyVersion: 'policy-1',
    issuedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2027-01-01T00:00:00.000Z'
  }
  await coworkStore.putMandate(mandate)
}

async function seedCase(id: string, mandateId: string): Promise<CoworkCase> {
  const record: CoworkCase = {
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
    mandateId
  }
  await coworkStore.putCase(record)
  return record
}

describe('the coordinator consumes the mandate run budget', () => {
  it('starts a run under the limit and counts it', async () => {
    await seedMandate('m-under', 2)
    await seedCase('case-under', 'm-under')

    const service = new CoWorkService(() => CLOCK)
    const started = await service.startCase({ caseId: 'case-under', principalId: OWNER, prompt: 'go' })

    expect(started.state).toBe('running')
    expect(await mandateStore.runsUsed('m-under')).toBe(1)
  })

  it('refuses a start at the limit with the typed authority error and consumes nothing', async () => {
    await seedMandate('m-full', 1)
    await seedCase('case-full-1', 'm-full')
    await seedCase('case-full-2', 'm-full')

    const service = new CoWorkService(() => CLOCK)
    await service.startCase({ caseId: 'case-full-1', principalId: OWNER, prompt: 'first' })

    await expect(
      service.startCase({ caseId: 'case-full-2', principalId: OWNER, prompt: 'second' })
    ).rejects.toMatchObject({ name: 'AuthorityError', code: 'not-permitted' })

    expect(await mandateStore.runsUsed('m-full')).toBe(1)
    // The refused case never moved and never reached the engine.
    expect((await coworkStore.getCase('case-full-2'))?.state).toBe('queued')
    expect(h.createTask).toHaveBeenCalledTimes(1)
  })

  it('keeps the run count across a store reload', async () => {
    await seedMandate('m-reload', 3)
    await seedCase('case-reload', 'm-reload')

    const service = new CoWorkService(() => CLOCK)
    await service.startCase({ caseId: 'case-reload', principalId: OWNER, prompt: 'go' })

    const reopened = new MandateStore(dir)
    expect(await reopened.runsUsed('m-reload')).toBe(1)
  })

  it('gives the run back when the engine never accepts it', async () => {
    await seedMandate('m-failed', 2)
    await seedCase('case-failed', 'm-failed')
    h.sendMessage.mockRejectedValueOnce(new Error('engine refused'))

    const service = new CoWorkService(() => CLOCK)
    await expect(
      service.startCase({ caseId: 'case-failed', principalId: OWNER, prompt: 'go' })
    ).rejects.toThrow(/engine refused/)

    expect(await mandateStore.runsUsed('m-failed')).toBe(0)
  })
})
