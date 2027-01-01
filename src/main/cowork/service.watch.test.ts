import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CoworkCase, CoworkMandate } from '@shared/cowork'

/**
 * The engine follower: a task event is dispatched with `void`, so anything the
 * follow-up throws used to become an unhandled rejection in the main process.
 * A refused transition (the case moved while the task was finishing) is
 * exactly that case; it must be logged, not leaked.
 */

let dir: string

vi.mock('../paths', () => ({
  getPaths: () => ({
    root: (globalThis as unknown as { __siWatchRoot: string }).__siWatchRoot,
    cowork: (globalThis as unknown as { __siWatchRoot: string }).__siWatchRoot
  })
}))

const h = vi.hoisted(() => ({
  listeners: [] as Array<(event: unknown) => void>,
  sendMessage: vi.fn(async (_input: { taskId: string; text: string }) => ({})),
  stop: vi.fn(async (_taskId: string) => {}),
  createTask: vi.fn(async (input: Record<string, unknown>) => ({ id: 'task-watch', ...input })),
  deleteTask: vi.fn(async (_id: string) => {}),
  getTask: vi.fn()
}))

vi.mock('../agent/runtime', () => ({
  agentRuntime: { sendMessage: h.sendMessage, stop: h.stop }
}))
vi.mock('../store', () => ({
  store: { createTask: h.createTask, deleteTask: h.deleteTask, getTask: h.getTask }
}))
vi.mock('../emitter', () => ({
  subscribeTaskEvents: (listener: (event: unknown) => void) => {
    h.listeners.push(listener)
    return () => {}
  }
}))

import { CoWorkService } from './service'
import { coworkStore } from './store'

const OWNER = 'local-user'
const CLOCK = '2026-01-01T01:00:00.000Z'

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'si-cowork-watch-'))
  ;(globalThis as unknown as { __siWatchRoot: string }).__siWatchRoot = dir
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  vi.clearAllMocks()
  h.listeners.length = 0
})

async function seedCase(id: string): Promise<void> {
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
    mandateId: `mandate-${id}`
  }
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
  await coworkStore.putCase(record)
}

describe('the engine follower', () => {
  it('logs a refused follow-up instead of leaking an unhandled rejection', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await seedCase('case-watch')
    h.createTask.mockResolvedValueOnce({ id: 'task-watch' })

    const service = new CoWorkService(() => CLOCK)
    await service.startCase({ caseId: 'case-watch', principalId: OWNER, prompt: 'go' })

    /* The case is already terminal when the engine reports its task: the
     * follower's running -> verifying move is refused. */
    const current = await coworkStore.getCase('case-watch')
    await coworkStore.putCase({ ...current!, state: 'completed' })
    h.getTask.mockReturnValue({ id: 'task-watch', status: 'done', artifacts: [] })

    service.watch()
    for (const listener of h.listeners) listener({ type: 'task', task: { id: 'task-watch' } })
    await new Promise((resolve) => setTimeout(resolve, 25))

    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('could not follow task')
    warn.mockRestore()
  })
})
