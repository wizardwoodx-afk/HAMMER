import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CoworkOutboxEntry } from './store'

/**
 * The outbox dispatcher: one entry is dispatched once under concurrent
 * callers, a failing entry backs off exponentially, and it is marked failed
 * at the attempt cap instead of retrying forever.
 */

let dir: string

vi.mock('../paths', () => ({
  getPaths: () => ({
    root: (globalThis as unknown as { __siOutboxRoot: string }).__siOutboxRoot,
    cowork: (globalThis as unknown as { __siOutboxRoot: string }).__siOutboxRoot
  })
}))

const h = vi.hoisted(() => ({
  sendMessage: vi.fn(async (_input: { taskId: string; text: string }) => ({})),
  stop: vi.fn(async (_taskId: string) => {}),
  createTask: vi.fn(async (input: Record<string, unknown>) => ({ id: 'task-outbox', ...input })),
  deleteTask: vi.fn(async (_id: string) => {}),
  getTask: vi.fn()
}))

vi.mock('../agent/runtime', () => ({
  agentRuntime: { sendMessage: h.sendMessage, stop: h.stop }
}))
vi.mock('../store', () => ({
  store: { createTask: h.createTask, deleteTask: h.deleteTask, getTask: h.getTask }
}))

import { CoWorkService, OUTBOX_MAX_ATTEMPTS } from './service'
import { coworkStore } from './store'

const CLOCK = '2026-01-01T01:00:00.000Z'
const FAILING_EFFECT = 'mystery-effect'

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'si-cowork-outbox-'))
  ;(globalThis as unknown as { __siOutboxRoot: string }).__siOutboxRoot = dir
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

async function entryFor(dedupKey: string): Promise<CoworkOutboxEntry> {
  const entry = (await coworkStore.listOutbox()).find((item) => item.dedupKey === dedupKey)
  if (!entry) throw new Error(`No outbox entry for ${dedupKey}`)
  return entry
}

describe('outbox dispatch', () => {
  it('delivers a known effect once and never again', async () => {
    await coworkStore.enqueue({
      caseId: 'case-outbox',
      kind: 'case-created',
      payload: {},
      dedupKey: 'delivered-once'
    })
    const service = new CoWorkService(() => CLOCK)
    await service.dispatchOutbox()
    expect(await entryFor('delivered-once')).toMatchObject({ receipt: 'delivered', attempts: 1 })

    await service.dispatchOutbox()
    expect((await entryFor('delivered-once')).attempts).toBe(1)
  })

  it('backs off exponentially and marks an entry failed at the attempt cap', async () => {
    await coworkStore.enqueue({
      caseId: 'case-outbox',
      kind: FAILING_EFFECT,
      payload: {},
      dedupKey: 'failing-effect'
    })
    let clock = Date.parse(CLOCK)
    const service = new CoWorkService(() => new Date(clock).toISOString())

    await service.dispatchOutbox()
    let stored = await entryFor('failing-effect')
    expect(stored.attempts).toBe(1)
    expect(stored.receipt).toBeUndefined()
    expect(stored.lastError).toMatch(/Unknown effect/)
    // First backoff: one second.
    expect(stored.nextAttemptAt).toBe(new Date(clock + 1_000).toISOString())

    // Before the backoff elapses nothing is retried.
    await service.dispatchOutbox()
    expect((await entryFor('failing-effect')).attempts).toBe(1)

    // Every later attempt waits for its own (longer) backoff.
    const delays: number[] = []
    for (let attempt = 2; attempt <= OUTBOX_MAX_ATTEMPTS; attempt += 1) {
      const next = Date.parse((await entryFor('failing-effect')).nextAttemptAt as string)
      delays.push(next - clock)
      clock = next
      await service.dispatchOutbox()
    }
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000])

    stored = await entryFor('failing-effect')
    expect(stored.attempts).toBe(OUTBOX_MAX_ATTEMPTS)
    expect(stored.receipt).toBe('failed')

    // A failed entry is never retried again, however much time passes.
    clock += 60 * 60_000
    await service.dispatchOutbox()
    expect((await entryFor('failing-effect')).attempts).toBe(OUTBOX_MAX_ATTEMPTS)
  })

  it('claims an entry so two concurrent dispatchers run it once', async () => {
    await coworkStore.enqueue({
      caseId: 'case-outbox',
      kind: FAILING_EFFECT,
      payload: {},
      dedupKey: 'claimed-once'
    })
    const service = new CoWorkService(() => CLOCK)
    const mark = vi.spyOn(coworkStore, 'markOutbox')
    try {
      await Promise.all([service.dispatchOutbox(), service.dispatchOutbox()])
      // One dispatch attempt: without the claim both callers would mark it.
      expect(mark).toHaveBeenCalledTimes(1)
      expect((await entryFor('claimed-once')).attempts).toBe(1)
    } finally {
      mark.mockRestore()
    }
  })
})
