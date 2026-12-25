/**
 * SelfImpulse — behavioral tests for `@main/durable/idempotency`.
 *
 * Idempotency keys are exactly-once effects in a world of retries, so the
 * tests pin the claim semantics:
 *
 * - the key is a deterministic function of (tool, canonical args, scope):
 *   argument key order never splits a key, scope and tool always do;
 * - `registerIfAbsent`: the first claim wins (suppressed: false), repeats
 *   inside the window are suppressed with an incremented counter;
 * - TTL windows expire: after `windowMs` the same key claims fresh again,
 *   and `get` returns null once the window elapsed;
 * - `linkReceipt` is set-once: the same receipt is a no-op, a different
 *   receipt is a CONFLICT (two effects behind one key is a correctness
 *   violation);
 * - claims, counters and receipts survive a new registry instance over
 *   the same store directory.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isSelfImpulseError, newId, SelfImpulseError } from '@shared/sovereign'
import type { ReceiptId, RunId } from '@shared/sovereign'
import {
  computeIdempotencyKey,
  IdempotencyRegistry,
  idempotencyFileFor
} from './idempotency'

let dir: string
let registry: IdempotencyRegistry

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'si-idem-'))
  registry = new IdempotencyRegistry(dir)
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const LONG_WINDOW = 60 * 60 * 1000

// ---------------------------------------------------------------------------
// computeIdempotencyKey
// ---------------------------------------------------------------------------

describe('computeIdempotencyKey', () => {
  it('is deterministic: the same effect always maps to the same key', () => {
    const a = computeIdempotencyKey('fs.write', { path: '/tmp/x', bytes: 10 }, 'run-1')
    const b = computeIdempotencyKey('fs.write', { path: '/tmp/x', bytes: 10 }, 'run-1')
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
  })

  it('is invariant to argument key order (canonical serialization)', () => {
    const a = computeIdempotencyKey('fs.write', { path: '/x', bytes: 1 }, 'scope')
    const b = computeIdempotencyKey('fs.write', { bytes: 1, path: '/x' }, 'scope')
    expect(a).toBe(b)
  })

  it('is NOT invariant to array order (arrays are positional, not sets)', () => {
    const a = computeIdempotencyKey('tool', [1, 2], 'scope')
    const b = computeIdempotencyKey('tool', [2, 1], 'scope')
    expect(a).not.toBe(b)
  })

  it('separates tools: a different effect never shares a key', () => {
    const a = computeIdempotencyKey('fs.write', { path: '/x' }, 'scope')
    const b = computeIdempotencyKey('fs.move', { path: '/x' }, 'scope')
    expect(a).not.toBe(b)
  })

  it('separates scopes: the same effect in two namespaces dedupes independently', () => {
    const runA = newId<RunId>('srun')
    const runB = newId<RunId>('srun')
    const a = computeIdempotencyKey('fs.write', { path: '/x' }, runA)
    const b = computeIdempotencyKey('fs.write', { path: '/x' }, runB)
    expect(a).not.toBe(b)
  })

  it('separates different arguments', () => {
    expect(computeIdempotencyKey('t', { n: 1 }, 's')).not.toBe(computeIdempotencyKey('t', { n: 2 }, 's'))
    expect(computeIdempotencyKey('t', { n: 1 }, 's')).not.toBe(computeIdempotencyKey('t', { n: 1, extra: true }, 's'))
  })

  it('accepts null arguments (use null, never undefined)', () => {
    expect(computeIdempotencyKey('t', null, 's')).toMatch(/^[0-9a-f]{64}$/)
    expect(computeIdempotencyKey('t', null, 's')).toBe(computeIdempotencyKey('t', null, 's'))
  })

  it('rejects absent, non-JSON-safe and malformed inputs', async () => {
    await expectSiError('INVALID_INPUT', () => computeIdempotencyKey('t', undefined, 's'), /must be present/)
    await expectSiError('INVALID_INPUT', () => computeIdempotencyKey('t', () => 'nope', 's'), /not JSON-safe/)
    await expectSiError('INVALID_INPUT', () => computeIdempotencyKey('', {}, 's'))
    await expectSiError('INVALID_INPUT', () => computeIdempotencyKey('t', {}, ''))
  })
})

// ---------------------------------------------------------------------------
// registerIfAbsent — the claim operation
// ---------------------------------------------------------------------------

describe('IdempotencyRegistry.registerIfAbsent', () => {
  it('the first claim wins: suppressed false, counter zero, no receipt yet', async () => {
    const key = computeIdempotencyKey('mail.send', { to: 'a@b.c' }, 'scope-1')
    const { suppressed, record } = await registry.registerIfAbsent(key, LONG_WINDOW, 'mail.send')
    expect(suppressed).toBe(false)
    expect(record.key).toBe(key)
    expect(record.tool).toBe('mail.send')
    expect(record.suppressed).toBe(0)
    expect(record.receiptId).toBeNull()
    expect(record.windowMs).toBe(LONG_WINDOW)
    expect(Date.parse(record.firstSeenAt)).toBeGreaterThan(Date.now() - 60_000)
  })

  it('repeats inside the window are suppressed with an incremented counter', async () => {
    const key = computeIdempotencyKey('mail.send', { to: 'a@b.c' }, 'scope-1')
    const first = await registry.registerIfAbsent(key, LONG_WINDOW, 'mail.send')
    const second = await registry.registerIfAbsent(key, LONG_WINDOW, 'mail.send')
    const third = await registry.registerIfAbsent(key, LONG_WINDOW, 'mail.send')
    expect([first.suppressed, second.suppressed, third.suppressed]).toEqual([false, true, true])
    expect([first.record.suppressed, second.record.suppressed, third.record.suppressed]).toEqual([0, 1, 2])
  })

  it('different keys claim independently in the same registry', async () => {
    const keyA = computeIdempotencyKey('t', { n: 1 }, 's')
    const keyB = computeIdempotencyKey('t', { n: 2 }, 's')
    await registry.registerIfAbsent(keyA, LONG_WINDOW, 't')
    const b = await registry.registerIfAbsent(keyB, LONG_WINDOW, 't')
    expect(b.suppressed).toBe(false)
  })

  it('claim() derives the key from the effect itself (equivalent to registerIfAbsent)', async () => {
    const tool = 'fs.write'
    const args = { path: '/tmp/claim', content: 'x' }
    const scope = 'claims-scope'
    const first = await registry.claim(tool, args, scope, LONG_WINDOW)
    const second = await registry.claim(tool, args, scope, LONG_WINDOW)
    expect(first.suppressed).toBe(false)
    expect(second.suppressed).toBe(true)
    // And the derived key matches the public derivation exactly.
    const direct = await registry.get(computeIdempotencyKey(tool, args, scope))
    expect(direct?.suppressed).toBe(1)
  })

  it('a key that differs in argument key order suppresses the twin call', async () => {
    const first = await registry.claim('t', { a: 1, b: 2 }, 's', LONG_WINDOW)
    const twin = await registry.claim('t', { b: 2, a: 1 }, 's', LONG_WINDOW)
    expect(first.suppressed).toBe(false)
    expect(twin.suppressed).toBe(true)
  })

  it('validates the key shape, window bounds and tool name', async () => {
    await expectSiError('INVALID_INPUT', () => registry.registerIfAbsent('not-hex', LONG_WINDOW, 't'), /64 hex/)
    await expectSiError('INVALID_INPUT', () => registry.registerIfAbsent('z'.repeat(64), LONG_WINDOW, 't'))
    await expectSiError('INVALID_INPUT', () => registry.registerIfAbsent('a'.repeat(64), 0, 't'), /windowMs/)
    await expectSiError('INVALID_INPUT', () => registry.registerIfAbsent('a'.repeat(64), 1.5, 't'), /windowMs/)
    await expectSiError(
      'INVALID_INPUT',
      () => registry.registerIfAbsent('a'.repeat(64), 3 * 365 * 24 * 60 * 60 * 1000, 't'),
      /windowMs/
    )
    await expectSiError('INVALID_INPUT', () => registry.registerIfAbsent('a'.repeat(64), LONG_WINDOW, ''))
  })

  it('accepts the maximal sane window (two years)', async () => {
    const twoYears = 2 * 365 * 24 * 60 * 60 * 1000
    const { suppressed } = await registry.registerIfAbsent('a'.repeat(64), twoYears, 't')
    expect(suppressed).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// TTL window expiry
// ---------------------------------------------------------------------------

describe('TTL window expiry', () => {
  it('an expired key claims fresh again (the window really elapsed)', async () => {
    const key = computeIdempotencyKey('t', { n: 1 }, 'ttl-scope')
    const first = await registry.registerIfAbsent(key, 1, 't')
    expect(first.suppressed).toBe(false)
    await sleep(15) // the 1ms window has certainly elapsed
    const fresh = await registry.registerIfAbsent(key, LONG_WINDOW, 't')
    expect(fresh.suppressed).toBe(false)
    expect(fresh.record.suppressed).toBe(0) // a fresh record, counter reset
    // The re-claimed key now dedupes inside its new long window.
    const twin = await registry.registerIfAbsent(key, LONG_WINDOW, 't')
    expect(twin.suppressed).toBe(true)
    expect(twin.record.suppressed).toBe(1)
  })

  it('get() returns null once the window elapsed (lazy eviction)', async () => {
    const shortLived = computeIdempotencyKey('t', { n: 2 }, 'ttl-get')
    const longLived = computeIdempotencyKey('t', { n: 3 }, 'ttl-get')
    await registry.registerIfAbsent(shortLived, 1, 't')
    await registry.registerIfAbsent(longLived, LONG_WINDOW, 't')
    expect(await registry.get(longLived)).not.toBeNull() // a long window is live
    await sleep(15)
    expect(await registry.get(shortLived)).toBeNull()
    expect(await registry.get(longLived)).not.toBeNull()
  })

  it('evictExpired drops only the elapsed records', async () => {
    const shortLived = computeIdempotencyKey('t', { n: 4 }, 'ttl-evict')
    const longLived = computeIdempotencyKey('t', { n: 5 }, 'ttl-evict')
    await registry.registerIfAbsent(longLived, LONG_WINDOW, 't')
    await registry.registerIfAbsent(shortLived, 1, 't')
    await sleep(15)
    expect(await registry.evictExpired()).toBe(1)
    expect(await registry.get(longLived)).not.toBeNull()
    expect(await registry.get(shortLived)).toBeNull()
    expect(await registry.evictExpired()).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Receipt linkage
// ---------------------------------------------------------------------------

describe('IdempotencyRegistry.linkReceipt', () => {
  it('records the receipt of the one executed effect', async () => {
    const key = computeIdempotencyKey('payment.charge', { amount: 500 }, 'pay-scope')
    await registry.registerIfAbsent(key, LONG_WINDOW, 'payment.charge')
    const receipt = newId<ReceiptId>('rct')
    const linked = await registry.linkReceipt(key, receipt)
    expect(linked.receiptId).toBe(receipt)
    expect((await registry.get(key))?.receiptId).toBe(receipt)
  })

  it('linking the same receipt again is a no-op', async () => {
    const key = computeIdempotencyKey('t', { n: 1 }, 'rct-scope')
    await registry.registerIfAbsent(key, LONG_WINDOW, 't')
    const receipt = newId<ReceiptId>('rct')
    await registry.linkReceipt(key, receipt)
    const again = await registry.linkReceipt(key, receipt)
    expect(again.receiptId).toBe(receipt)
  })

  it('linking a DIFFERENT receipt to a claimed key is a CONFLICT', async () => {
    const key = computeIdempotencyKey('t', { n: 2 }, 'rct-conflict')
    await registry.registerIfAbsent(key, LONG_WINDOW, 't')
    await registry.linkReceipt(key, newId<ReceiptId>('rct'))
    await expectSiError(
      'CONFLICT',
      () => registry.linkReceipt(key, newId<ReceiptId>('rct')),
      /already linked/
    )
  })

  it('unknown keys and malformed receipts are rejected', async () => {
    await expectSiError('NOT_FOUND', () => registry.linkReceipt('a'.repeat(64), newId<ReceiptId>('rct')))
    const key = computeIdempotencyKey('t', { n: 3 }, 'rct-bad')
    await registry.registerIfAbsent(key, LONG_WINDOW, 't')
    await expectSiError('INVALID_INPUT', () => registry.linkReceipt(key, 'not-a-receipt' as ReceiptId))
    await expectSiError('INVALID_INPUT', () => registry.linkReceipt('zzz', newId<ReceiptId>('rct')))
  })
})

// ---------------------------------------------------------------------------
// get / freshKey
// ---------------------------------------------------------------------------

describe('get and freshKey', () => {
  it('get returns the live record and rejects malformed keys', async () => {
    const key = computeIdempotencyKey('t', { n: 1 }, 'get-scope')
    await registry.registerIfAbsent(key, LONG_WINDOW, 't')
    const record = await registry.get(key)
    expect(record?.key).toBe(key)
    expect(await registry.get('b'.repeat(64))).toBeNull()
    await expectSiError('INVALID_INPUT', () => registry.get('short'))
  })

  it('freshKey mints unique 64-hex keys', () => {
    const a = IdempotencyRegistry.freshKey()
    const b = IdempotencyRegistry.freshKey()
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(b).toMatch(/^[0-9a-f]{64}$/)
    expect(a).not.toBe(b)
  })
})

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

describe('persistence across registry instances', () => {
  it('a new registry over the same store sees claims, counters and receipts', async () => {
    const key = computeIdempotencyKey('mail.send', { to: 'x@y.z' }, 'persist-scope')
    await registry.registerIfAbsent(key, LONG_WINDOW, 'mail.send')
    await registry.registerIfAbsent(key, LONG_WINDOW, 'mail.send')
    await registry.registerIfAbsent(key, LONG_WINDOW, 'mail.send')
    const receipt = newId<ReceiptId>('rct')
    await registry.linkReceipt(key, receipt)

    const reborn = new IdempotencyRegistry(dir)
    const record = await reborn.get(key)
    expect(record).not.toBeNull()
    expect(record?.suppressed).toBe(2)
    expect(record?.receiptId).toBe(receipt)

    // And the reborn registry keeps suppressing the twin call.
    const again = await reborn.registerIfAbsent(key, LONG_WINDOW, 'mail.send')
    expect(again.suppressed).toBe(true)
    expect(again.record.suppressed).toBe(3)
  })

  it('the store file lives where the layout promises', () => {
    expect(idempotencyFileFor('/store')).toBe(join('/store', 'idempotency', 'records.json'))
  })
})
