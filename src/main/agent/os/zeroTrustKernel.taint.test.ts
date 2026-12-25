/**
 * The process taint ledger: provenance ingested anywhere in the process is
 * visible to every egress guard, and the guard's own sticky flag keeps its
 * exact old semantics.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TaintEgressGuard, TaintLedger, processTaintLedger } from './zeroTrustKernel'

beforeEach(() => processTaintLedger.clear())
afterEach(() => processTaintLedger.clear())

describe('the process taint ledger', () => {
  it('taints egress on UNTRUSTED_* labels only', () => {
    const guard = new TaintEgressGuard(['api.github.com'])
    expect(guard.canEgress('api.github.com', 'POST', { body: '{"q":1}' }).allowed).toBe(true)

    processTaintLedger.record(['LOCAL_PRIVATE', 'USER_TRUSTED'])
    expect(guard.isTainted()).toBe(false)
    expect(guard.canEgress('api.github.com', 'POST', { body: '{"q":1}' }).allowed).toBe(true)

    processTaintLedger.record(['UNTRUSTED_WEB'])
    expect(guard.isTainted()).toBe(true)
    const verdict = guard.canEgress('api.github.com', 'POST', { body: '{"q":1}' })
    expect(verdict.allowed).toBe(false)
    expect(verdict.reason).toMatch(/Tainted context blocked/)
  })

  it('is sticky until an explicit clear - nothing ages out', () => {
    processTaintLedger.record(['UNTRUSTED_FILE'])
    expect(processTaintLedger.isTainted()).toBe(true)
    expect(processTaintLedger.isTainted()).toBe(true)
    processTaintLedger.clear()
    expect(processTaintLedger.isTainted()).toBe(false)
  })

  it('keeps scoped marks scoped, mirroring the guard flag', () => {
    processTaintLedger.record(['UNTRUSTED_WEB'], { scope: 'run-1' })
    expect(processTaintLedger.isTainted('run-1')).toBe(true)
    expect(processTaintLedger.isTainted()).toBe(false)
    expect(processTaintLedger.isTainted('run-2')).toBe(false)

    const guard = new TaintEgressGuard(['api.github.com'])
    expect(guard.canEgress('api.github.com', 'POST', { body: 'x', scope: 'run-1' }).allowed).toBe(false)
    expect(guard.canEgress('api.github.com', 'POST', { body: 'x' }).allowed).toBe(true)

    processTaintLedger.clear('run-1')
    expect(processTaintLedger.isTainted('run-1')).toBe(false)
  })

  it("never clears the guard's own instance flag", () => {
    const guard = new TaintEgressGuard(['api.github.com'])
    guard.markTainted()
    processTaintLedger.clear()
    expect(guard.isTainted()).toBe(true)
    guard.clearTaint()
    expect(guard.isTainted()).toBe(false)
  })

  it('can be isolated per guard when a caller needs independence', () => {
    const guard = new TaintEgressGuard(['api.github.com'], undefined, new TaintLedger())
    processTaintLedger.record(['UNTRUSTED_WEB'])
    expect(guard.isTainted()).toBe(false)
  })

  it('records labels deduped and sorted, and reports them', () => {
    processTaintLedger.record(['UNTRUSTED_WEB', 'LOCAL_PRIVATE', 'UNTRUSTED_WEB'], { at: '2026-01-01T00:00:00.000Z' })
    expect(processTaintLedger.entries().at(-1)).toEqual({
      labels: ['LOCAL_PRIVATE', 'UNTRUSTED_WEB'],
      at: '2026-01-01T00:00:00.000Z'
    })
    expect(processTaintLedger.labels()).toEqual(['LOCAL_PRIVATE', 'UNTRUSTED_WEB'])
  })
})
