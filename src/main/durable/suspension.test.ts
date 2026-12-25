/**
 * SelfImpulse — behavioral tests for `@main/durable/suspension`.
 *
 * The suspension ledger parks runs at zero compute, so the tests pin:
 *
 * - the create/resume lifecycle: `resume` stamps `resumedAt` exactly once
 *   (double resume is a CONFLICT, unknown ids NOT_FOUND);
 * - creation validation: `timer` suspensions require a parseable
 *   `wakeAt`, every other reason forbids one; `afterSeq` must be a
 *   positive integer;
 * - `due(now)`: only timer suspensions whose wakeAt has elapsed and that
 *   are still open — at exact boundary, by ISO string and by epoch ms;
 * - external signals: a matching signal resumes its suspension
 *   immediately; a signal for a run without an open suspension parks in
 *   the queue and wakes a later matching create (order never loses
 *   signals); node-targeted signals only match node suspensions;
 * - the whole ledger state survives a new instance over the same store.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isSelfImpulseError, newId, SelfImpulseError } from '@shared/sovereign'
import type { GraphId, RunId, Suspension, SuspensionId } from '@shared/sovereign'

/** The contract infers ids as plain strings; the APIs take branded ids. */
const sid = (suspension: Suspension): SuspensionId => suspension.id as SuspensionId
import { SuspensionLedger, suspensionLedgerFileFor } from './suspension'

let dir: string
let ledger: SuspensionLedger

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'si-susp-'))
  ledger = new SuspensionLedger(dir)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function expectSiError(
  code: string,
  fn: () => unknown | Promise<unknown>,
  messagePattern?: RegExp
): Promise<SelfImpulseError> {
  let thrown: unknown = undefined
  try {
    await fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown).toBeInstanceOf(SelfImpulseError)
  expect(isSelfImpulseError(thrown)).toBe(true)
  const error = thrown as SelfImpulseError
  expect(error.code).toBe(code)
  if (messagePattern !== undefined) expect(error.message).toMatch(messagePattern)
  return error
}

function input(overrides: Partial<Parameters<SuspensionLedger['create']>[0]> = {}): Parameters<SuspensionLedger['create']>[0] {
  return {
    runId: newId<RunId>('srun'),
    reason: 'human_approval',
    wakeAt: null,
    afterSeq: 12,
    graphId: null,
    nodeId: null,
    ...overrides
  }
}

// ---------------------------------------------------------------------------
// create / resume lifecycle
// ---------------------------------------------------------------------------

describe('SuspensionLedger — create/resume lifecycle', () => {
  it('creates an open suspension with the parked position', async () => {
    const data = input({ reason: 'timer', wakeAt: new Date(Date.now() + 60_000).toISOString() })
    const suspension = await ledger.create(data)
    expect(suspension.id).toMatch(/^sus_/)
    expect(suspension.runId).toBe(data.runId)
    expect(suspension.reason).toBe('timer')
    expect(suspension.wakeAt).toBe(data.wakeAt)
    expect(suspension.afterSeq).toBe(12)
    expect(suspension.resumedAt).toBeNull()
    expect(suspension.suspendedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(suspension.graphId).toBeNull()
    expect(suspension.nodeId).toBeNull()
  })

  it('resume stamps resumedAt exactly once; double resume is a CONFLICT', async () => {
    const suspension = await ledger.create(input())
    const resumed = await ledger.resume(sid(suspension))
    expect(resumed.resumedAt).not.toBeNull()
    expect(resumed.id).toBe(suspension.id)
    await expectSiError('CONFLICT', () => ledger.resume(sid(suspension)), /already resumed/)
  })

  it('resume of an unknown id is NOT_FOUND; malformed ids are INVALID_INPUT', async () => {
    await expectSiError('NOT_FOUND', () => ledger.resume('sus_0000000000zzzzz' as SuspensionId))
    await expectSiError('INVALID_INPUT', () => ledger.resume('nope' as SuspensionId))
  })

  it('get / list / open views agree', async () => {
    const a = await ledger.create(input())
    const b = await ledger.create(input({ reason: 'resource' }))
    await ledger.resume(sid(a))
    expect((await ledger.get(sid(a)))?.resumedAt).not.toBeNull()
    expect(await ledger.get('sus_0000000000zzzzz' as SuspensionId)).toBeNull()
    expect((await ledger.list()).map((s) => s.id).sort()).toEqual([a.id, b.id].sort())
    expect((await ledger.open()).map((s) => s.id)).toEqual([b.id])
  })

  it('list is oldest first', async () => {
    const first = await ledger.create(input())
    const second = await ledger.create(input())
    expect((await ledger.list()).map((s) => s.id)).toEqual([first.id, second.id])
  })
})

// ---------------------------------------------------------------------------
// create validation
// ---------------------------------------------------------------------------

describe('SuspensionLedger — create validation', () => {
  it('timer suspensions require a parseable wakeAt', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () => ledger.create(input({ reason: 'timer', wakeAt: 'tomorrow' })),
      /require a parseable wakeAt/
    )
    await expectSiError(
      'INVALID_INPUT',
      () => ledger.create(input({ reason: 'timer', wakeAt: null })),
      /require a parseable wakeAt/
    )
  })

  it('non-timer suspensions must not carry a wakeAt', async () => {
    const wakeAt = new Date().toISOString()
    await expectSiError(
      'INVALID_INPUT',
      () => ledger.create(input({ reason: 'human_approval', wakeAt })),
      /must not carry wakeAt/
    )
    await expectSiError(
      'INVALID_INPUT',
      () => ledger.create(input({ reason: 'external_event', wakeAt })),
      /must not carry wakeAt/
    )
  })

  it('afterSeq must be a positive integer', async () => {
    await expectSiError('INVALID_INPUT', () => ledger.create(input({ afterSeq: 0 })), /positive integer/)
    await expectSiError('INVALID_INPUT', () => ledger.create(input({ afterSeq: -3 })), /positive integer/)
    await expectSiError('INVALID_INPUT', () => ledger.create(input({ afterSeq: 1.5 })), /positive integer/)
  })

  it('validates runId, reason, graphId and nodeId', async () => {
    await expectSiError('INVALID_INPUT', () => ledger.create(input({ runId: 'nope' as RunId })))
    await expectSiError(
      'INVALID_INPUT',
      () => ledger.create(input({ reason: 'midnight' as 'timer' })),
      /not a suspension reason/
    )
    await expectSiError('INVALID_INPUT', () => ledger.create(input({ graphId: 'bad' as GraphId })))
    await expectSiError('INVALID_INPUT', () => ledger.create(input({ nodeId: '' })))
    await expectSiError('INVALID_INPUT', () => ledger.create(input({ nodeId: 'x'.repeat(65) })))
  })

  it('keeps graph and node attribution for graph-sourced suspensions', async () => {
    const graphId = newId<GraphId>('grf')
    const suspension = await ledger.create(
      input({ reason: 'timer', wakeAt: new Date().toISOString(), graphId, nodeId: 'approve-gate' })
    )
    expect(suspension.graphId).toBe(graphId)
    expect(suspension.nodeId).toBe('approve-gate')
  })
})

// ---------------------------------------------------------------------------
// due — the pure timer query
// ---------------------------------------------------------------------------

describe('SuspensionLedger.due', () => {
  it('returns timer wakes whose wakeAt elapsed and only unresumed ones', async () => {
    const now = Date.now()
    const elapsed = await ledger.create(
      input({ reason: 'timer', wakeAt: new Date(now - 1000).toISOString() })
    )
    const future = await ledger.create(
      input({ reason: 'timer', wakeAt: new Date(now + 60_000).toISOString() })
    )
    const resumed = await ledger.create(
      input({ reason: 'timer', wakeAt: new Date(now - 1000).toISOString() })
    )
    await ledger.resume(sid(resumed))

    const due = await ledger.due(now)
    expect(due.map((s) => s.id)).toEqual([elapsed.id])
    expect(due[0].reason).toBe('timer')

    // The future wake becomes due once its time arrives.
    const dueLater = await ledger.due(now + 120_000)
    expect(dueLater.map((s) => s.id).sort()).toEqual([elapsed.id, future.id].sort())
  })

  it('non-timer suspensions are never due, even with time passing', async () => {
    await ledger.create(input({ reason: 'human_approval' }))
    await ledger.create(input({ reason: 'external_event' }))
    expect(await ledger.due(Date.now() + 10 * 365 * 24 * 3600_000)).toEqual([])
  })

  it('treats wakeAt == now as due (the boundary is inclusive)', async () => {
    const at = new Date('2026-03-01T12:00:00.000Z')
    const boundary = await ledger.create(input({ reason: 'timer', wakeAt: at.toISOString() }))
    expect((await ledger.due(Date.parse(at.toISOString()))).map((s) => s.id)).toEqual([boundary.id])
    expect(await ledger.due(Date.parse(at.toISOString()) - 1)).toEqual([])
  })

  it('accepts an ISO instant or epoch ms for `now`, and rejects garbage', async () => {
    const wake = new Date('2026-03-01T12:00:00.000Z').toISOString()
    await ledger.create(input({ reason: 'timer', wakeAt: wake }))
    expect(await ledger.due('2026-03-01T12:00:01.000Z')).toHaveLength(1)
    expect(await ledger.due(Date.parse('2026-03-01T12:00:01.000Z'))).toHaveLength(1)
    await expectSiError('INVALID_INPUT', () => ledger.due('not a date'), /epoch milliseconds or an ISO instant/)
  })
})

// ---------------------------------------------------------------------------
// External signals
// ---------------------------------------------------------------------------

describe('SuspensionLedger — external signals', () => {
  it('a matching signal resumes its suspension immediately and records the delivery', async () => {
    const runId = newId<RunId>('srun')
    const suspension = await ledger.create(input({ runId, reason: 'external_event', nodeId: 'webhook' }))

    const delivered = await ledger.deliver({ runId, nodeId: 'webhook', payload: { ok: true } })
    expect(delivered.matched).toBe(true)
    expect(delivered.suspension?.id).toBe(suspension.id)
    expect(delivered.suspension?.resumedAt).not.toBeNull()
    expect(delivered.signal.id).toMatch(/^wak_/)
    expect(delivered.signal.payload).toEqual({ ok: true })

    const delivery = await ledger.deliveryFor(sid(suspension))
    expect(delivery?.id).toBe(delivered.signal.id)
    expect((await ledger.open())).toEqual([])
  })

  it('a signal for a run without an open suspension parks in the queue', async () => {
    const runId = newId<RunId>('srun')
    const parked = await ledger.deliver({ runId, payload: 'early bird' })
    expect(parked.matched).toBe(false)
    expect(parked.suspension).toBeNull()
    expect((await ledger.pendingSignals()).map((s) => s.id)).toEqual([parked.signal.id])
  })

  it('a parked signal wakes a later matching suspension (order never loses signals)', async () => {
    const runId = newId<RunId>('srun')
    const parked = await ledger.deliver({ runId, nodeId: 'worker', payload: { n: 1 } })

    const created = await ledger.create(input({ runId, reason: 'external_event', nodeId: 'worker' }))
    expect(created.resumedAt).not.toBeNull() // created already-resumed

    const delivery = await ledger.deliveryFor(sid(created))
    expect(delivery?.id).toBe(parked.signal.id)
    expect((await ledger.pendingSignals())).toEqual([])
  })

  it('a signal targeting one node does not match a different node of the same run', async () => {
    const runId = newId<RunId>('srun')
    const n1 = await ledger.create(input({ runId, reason: 'resource', nodeId: 'n1' }))
    await ledger.deliver({ runId, nodeId: 'n2', payload: null })
    expect((await ledger.open()).map((s) => s.id)).toEqual([n1.id])
    expect((await ledger.pendingSignals())).toHaveLength(1)
  })

  it('a run-wide (nodeId null) signal matches any open suspension of the run', async () => {
    const runId = newId<RunId>('srun')
    const n1 = await ledger.create(input({ runId, reason: 'resource', nodeId: 'n1' }))
    const delivered = await ledger.deliver({ runId, payload: null })
    expect(delivered.matched).toBe(true)
    expect(delivered.suspension?.id).toBe(n1.id)
  })

  it('a node-targeted signal does not match a run-wide suspension', async () => {
    const runId = newId<RunId>('srun')
    const wide = await ledger.create(input({ runId, reason: 'resource', nodeId: null }))
    const delivered = await ledger.deliver({ runId, nodeId: 'n1', payload: null })
    expect(delivered.matched).toBe(false)
    expect((await ledger.open()).map((s) => s.id)).toEqual([wide.id])
  })

  it('signals never match an already-resumed suspension', async () => {
    const runId = newId<RunId>('srun')
    const first = await ledger.create(input({ runId, reason: 'resource', nodeId: 'n1' }))
    await ledger.deliver({ runId, nodeId: 'n1', payload: 1 }) // resumes first
    const again = await ledger.deliver({ runId, nodeId: 'n1', payload: 2 })
    expect(again.matched).toBe(false)
    expect((await ledger.pendingSignals())).toHaveLength(1)
    // The suspension was resumed by the first delivery (re-read, not the stale snapshot).
    expect((await ledger.get(sid(first)))?.resumedAt).not.toBeNull()
  })

  it('deliver validates its inputs', async () => {
    await expectSiError('INVALID_INPUT', () => ledger.deliver({ runId: 'nope' as RunId }), /srun_ identifier/)
    await expectSiError('INVALID_INPUT', () => ledger.deliver({ runId: newId<RunId>('srun'), nodeId: '' }), /nodeId/)
  })

  it('a signal defaults its payload to null', async () => {
    const runId = newId<RunId>('srun')
    const delivered = await ledger.deliver({ runId })
    expect(delivered.signal.payload).toBeNull()
    expect(delivered.signal.nodeId).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

describe('SuspensionLedger — persistence', () => {
  it('a new ledger over the same store sees suspensions, queue and deliveries', async () => {
    const runA = newId<RunId>('srun')
    const runB = newId<RunId>('srun')
    const open = await ledger.create(input({ runId: runA, reason: 'human_approval' }))
    const done = await ledger.create(
      input({ reason: 'timer', wakeAt: new Date(Date.now() + 5000).toISOString() })
    )
    await ledger.resume(sid(done))
    // A signal for a run with no open suspension parks in the queue.
    const parked = await ledger.deliver({ runId: runB, nodeId: 'later', payload: 'queued' })

    const reborn = new SuspensionLedger(dir)
    const list = await reborn.list()
    expect(list.map((s) => s.id).sort()).toEqual([open.id, done.id].sort())
    expect((await reborn.open()).map((s) => s.id)).toEqual([open.id])
    expect((await reborn.pendingSignals()).map((s) => s.id)).toEqual([parked.signal.id])
    expect((await reborn.get(sid(done)))?.resumedAt).not.toBeNull()

    // A matching suspension created afterwards consumes the parked signal.
    const n1 = await ledger.create(input({ runId: runB, reason: 'external_event', nodeId: 'later' }))
    expect(n1.resumedAt).not.toBeNull()

    // A third instance verifies the delivery was durably recorded on disk.
    const third = new SuspensionLedger(dir)
    expect((await third.deliveryFor(sid(n1)))?.id).toBe(parked.signal.id)
    expect(await third.pendingSignals()).toEqual([])
  })

  it('the ledger file lives where the layout promises', () => {
    expect(suspensionLedgerFileFor('/store')).toBe(join('/store', 'suspension', 'ledger.json'))
  })
})
