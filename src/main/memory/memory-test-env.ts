/**
 * SelfImpulse — memory5 test environment.
 *
 * Shared fixtures for the 5-layer memory + synthesis suite: tmp dirs
 * (one per test), a deterministic injectable clock, and the error
 * rejection helpers matching the sphragis suite's conventions.
 */

import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'
import { isSelfImpulseError } from '@shared/sovereign'
import type { SelfImpulseError } from '@shared/sovereign'

/** Fresh tmp dir for a test (per the CONVENTIONS tmp prefix style). */
export async function makeTmpDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'si-memory5-'))
}

/** The epoch the suite's clock starts at. */
export const T0 = 1_700_000_000_000

/**
 * A mutable deterministic clock: starts at T0, `advance(ms)` moves it.
 */
export function testClock(): { now: () => number; advance: (ms: number) => void } {
  let current = T0
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms
    }
  }
}

/** Assert that a promise rejects with a SelfImpulseError of the given code. */
export async function expectReject(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise
  } catch (e) {
    expect(isSelfImpulseError(e)).toBe(true)
    expect((e as SelfImpulseError).code).toBe(code)
    return
  }
  throw new Error(`expected the call to reject with ${code}, but it resolved`)
}

/** Assert that a synchronous call throws a SelfImpulseError of the given code. */
export function expectThrow(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (e) {
    expect(isSelfImpulseError(e)).toBe(true)
    expect((e as SelfImpulseError).code).toBe(code)
    return
  }
  throw new Error(`expected the call to throw ${code}, but it returned`)
}
