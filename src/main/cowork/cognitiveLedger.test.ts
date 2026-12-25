import { describe, expect, it } from 'vitest'
import { CognitiveLedger } from './cognitiveLedger'
import type { CoworkStepResult } from './types'

/**
 * Regression: the structural fingerprint used `JSON.stringify(payload,
 * Object.keys(payload).sort())`, which drops nested fields not named at the
 * top level - two different actions hashed identically and the divergence
 * guard tripped on a loop that was not one.
 */

function step(input: Record<string, unknown>): CoworkStepResult {
  return {
    stepIndex: 1,
    modality: 'tool',
    actionName: 'write_file',
    inputPayload: input,
    elapsedMs: 1,
    divergenceScore: 0
  }
}

describe('CognitiveLedger fingerprints', () => {
  it('distinguishes payloads that differ only in nested fields', () => {
    const ledger = new CognitiveLedger()
    ledger.record(step({ path: 'a.txt', meta: { bytes: 1 } }))
    ledger.record(step({ path: 'a.txt', meta: { bytes: 2 } }))

    const history = ledger.getHistory()
    expect(history).toHaveLength(2)
    expect(history[0]!.fingerprint).not.toBe(history[1]!.fingerprint)
  })

  it('treats key order as irrelevant but content as significant', () => {
    const ledger = new CognitiveLedger()
    ledger.record(step({ a: { x: 1, y: 2 }, b: 3 }))
    ledger.record(step({ b: 3, a: { y: 2, x: 1 } }))
    ledger.record(step({ b: 3, a: { y: 3, x: 1 } }))

    const history = ledger.getHistory()
    expect(history[0]!.fingerprint).toBe(history[1]!.fingerprint)
    expect(history[0]!.fingerprint).not.toBe(history[2]!.fingerprint)
  })
})
