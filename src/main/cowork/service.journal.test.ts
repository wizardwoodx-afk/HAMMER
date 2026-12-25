import { describe, expect, it, beforeAll, afterAll, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CoworkCase } from '@shared/cowork'

/**
 * The coordinator's state handling, tested through the service.
 *
 * These tests exist because the framework was wired into `CoWorkService`'s
 * commit path and the wiring is the part that can silently regress: a future
 * edit that sets `state:` directly would keep every unit test green while
 * removing the journal and the legality check from a real path.
 */

const OWNER = 'local-user'

/* One directory for the whole file. `coworkStore` is a module singleton that
 * caches its state after the first read, so moving the root between tests would
 * leave later tests writing to a path the cache no longer matches. A stable root
 * plus a unique case id per test keeps them independent. */
let dir: string

vi.mock('../paths', () => ({
  getPaths: () => ({
    root: (globalThis as unknown as { __siTestRoot: string }).__siTestRoot,
    cowork: (globalThis as unknown as { __siTestRoot: string }).__siTestRoot
  })
}))

import { CoWorkService } from './service'
import { coworkStore } from './store'

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'si-cowork-wire-'))
  ;(globalThis as unknown as { __siTestRoot: string }).__siTestRoot = dir
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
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
    state: 'draft',
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

async function seed(id: string, overrides: Partial<CoworkCase> = {}): Promise<CoworkCase> {
  const record = caseRecord(id, overrides)
  await coworkStore.putCase(record)
  return record
}

const CLOCK = '2026-01-01T01:00:00.000Z'

describe('the coordinator journals every state change', () => {
  it('records a journal entry when a case is cancelled', async () => {
    await seed('case-j1', { state: 'scoped', revision: 2 })

    const service = new CoWorkService(() => CLOCK)
    const cancelled = await service.cancelCase('case-j1', OWNER, 'changed my mind')

    expect(cancelled.state).toBe('cancelled')
    const journal = service.journalFor('case-j1')
    expect(journal.length).toBeGreaterThan(0)
    /* The journal starts where the case stood — it does not invent a move it
       never made. The single entry is the real one. */
    expect(journal).toHaveLength(1)
    const last = journal[journal.length - 1]
    expect(last.from).toBe('scoped')
    expect(last.to).toBe('cancelled')
    expect(last.actor.kind).toBe('person')
    expect(last.actor.id).toBe(OWNER)
  })

  it('refuses a cancellation from someone who is not the owner', async () => {
    await seed('case-j2', { state: 'scoped' })

    const service = new CoWorkService()
    await expect(service.cancelCase('case-j2', 'someone-else', 'nope')).rejects.toThrow(/owner/i)
  })

  it('refuses to verify a case that does not exist', async () => {
    const service = new CoWorkService()
    await expect(service.verifyCase('case-does-not-exist')).rejects.toThrow(/no longer exists/i)
  })

  it('does not change the state of a case that is waiting on a person', async () => {
    await seed('case-j3', { state: 'waiting-approval', revision: 2 })

    const service = new CoWorkService(() => CLOCK)
    const outcome = await service.verifyCase('case-j3')

    expect(outcome).toBeDefined()
    const after = await coworkStore.getCase('case-j3')
    expect(after?.state).toBe('waiting-approval')
  })

  it('uses evidence freshness rather than the stored flag when verifying', async () => {
    await seed('case-j4', { state: 'running', revision: 2 })

    /* A read-back recorded 30 minutes ago is stale under the ledger's rule,
       even though `fresh` is still true. The old check would have accepted it. */
    await coworkStore.addEvidence({
      id: 'ev-stale',
      caseId: 'case-j4',
      kind: 'read-back',
      label: 'Read it back',
      reference: 'file://x',
      status: 'verified',
      createdAt: '2026-01-01T00:30:00.000Z',
      fresh: true
    })

    const service = new CoWorkService(() => CLOCK)
    const outcome = await service.verifyCase('case-j4')

    expect(outcome.status).not.toBe('verified')
    expect(outcome.evidenceIds).toEqual([])
  })

  it('completes a case whose evidence is fresh', async () => {
    await seed('case-j5', { state: 'running', revision: 2 })

    await coworkStore.addEvidence({
      id: 'ev-fresh',
      caseId: 'case-j5',
      kind: 'read-back',
      label: 'Read it back',
      reference: 'file://x',
      status: 'verified',
      createdAt: '2026-01-01T00:59:00.000Z',
      fresh: true
    })

    const service = new CoWorkService(() => CLOCK)
    const outcome = await service.verifyCase('case-j5')

    expect(outcome.status).toBe('verified')
    const after = await coworkStore.getCase('case-j5')
    expect(after?.state).toBe('completed')
  })
})