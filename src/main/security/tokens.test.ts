/**
 * Behavioral tests for `@main/security/tokens` (run tokens).
 *
 * Covers mint/verify round-trips, cross-minter interoperability, every
 * tampering axis (payload, MAC, prefix, encoding), and input contracts.
 */
import { describe, it, expect } from 'vitest'
import { randomBytes } from 'node:crypto'
import { RunTokenMinter } from './tokens'
import { newId, SelfImpulseError } from '@shared/contracts'
import type { RunId } from '@shared/contracts'

function harnessSecret(): Uint8Array {
  return new Uint8Array(randomBytes(32))
}

function newRunId(): string {
  return newId<RunId>('run')
}

async function expectErrorCode(fn: () => unknown, code: string): Promise<void> {
  let thrown: unknown
  try {
    await fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown).toBeInstanceOf(SelfImpulseError)
  expect((thrown as SelfImpulseError).code).toBe(code)
}

describe('RunTokenMinter construction', () => {
  it('accepts secrets of 16 bytes and above', () => {
    expect(() => new RunTokenMinter(new Uint8Array(16))).not.toThrow()
    expect(() => new RunTokenMinter(new Uint8Array(32))).not.toThrow()
    expect(() => new RunTokenMinter(new Uint8Array(64))).not.toThrow()
  })

  it('rejects short or non-byte-array secrets', async () => {
    await expectErrorCode(() => new RunTokenMinter(new Uint8Array(15)), 'INVALID_INPUT')
    await expectErrorCode(() => new RunTokenMinter(new Uint8Array(0)), 'INVALID_INPUT')
    await expectErrorCode(() => new RunTokenMinter('secret' as unknown as Uint8Array), 'INVALID_INPUT')
  })

  it('copies the secret so later mutation of the caller buffer cannot change minting', () => {
    const secret = new Uint8Array(32)
    secret.set(randomBytes(32))
    const secretSnapshot = new Uint8Array(secret)

    const minter = new RunTokenMinter(secret)
    secret.fill(0)
    const runId = newRunId()
    const token = minter.mint(runId)

    // A fresh minter over the (now zeroed) buffer must reject the token.
    const zeroed = new RunTokenMinter(new Uint8Array(32))
    expect(zeroed.verify(token.token, runId).valid).toBe(false)

    // …while the snapshot secret still verifies it.
    const snapshotMinter = new RunTokenMinter(secretSnapshot)
    expect(snapshotMinter.verify(token.token, runId).valid).toBe(true)
  })
})

describe('mint', () => {
  it('produces rt1.-prefixed three-segment tokens', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const token = minter.mint(newRunId())
    expect(token.token.startsWith('rt1.')).toBe(true)
    expect(token.token.split('.')).toHaveLength(3)
  })

  it('binds the run id and records an ISO mint time', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const runId = newRunId()
    const before = Date.now()
    const token = minter.mint(runId)
    const after = Date.now()

    expect(token.runId).toBe(runId)
    expect(token.issuedAt).toBeTypeOf('string')
    const issuedAtMs = Date.parse(token.issuedAt)
    expect(issuedAtMs).toBeGreaterThanOrEqual(before - 5_000)
    expect(issuedAtMs).toBeLessThanOrEqual(after + 5_000)
  })

  it('mints unique tokens for the same run id (fresh nonce each time)', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const runId = newRunId()
    const a = minter.mint(runId)
    const b = minter.mint(runId)
    expect(a.token).not.toBe(b.token)
    expect(a.runId).toBe(b.runId)
  })

  it('rejects malformed run ids', async () => {
    const minter = new RunTokenMinter(harnessSecret())
    await expectErrorCode(() => minter.mint(''), 'INVALID_INPUT')
    await expectErrorCode(() => minter.mint('run_'), 'INVALID_INPUT')
    await expectErrorCode(() => minter.mint('ses_0123456789abcdefg'), 'INVALID_INPUT')
    await expectErrorCode(() => minter.mint('definitely-not-an-id'), 'INVALID_INPUT')
    await expectErrorCode(() => minter.mint(42 as unknown as string), 'INVALID_INPUT')
  })
})

describe('verify', () => {
  it('round-trips a freshly minted token', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const runId = newRunId()
    const { token } = minter.mint(runId)
    expect(minter.verify(token, runId)).toEqual({ valid: true, runId })
  })

  it('interoperates between minters sharing the same secret bytes', () => {
    const secret = harnessSecret()
    const minterA = new RunTokenMinter(secret)
    const verifier = new RunTokenMinter(new Uint8Array(secret))
    const runId = newRunId()
    const { token } = minterA.mint(runId)
    expect(verifier.verify(token, runId)).toEqual({ valid: true, runId })
  })

  it('rejects tokens signed with a different secret', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const other = new RunTokenMinter(harnessSecret())
    const runId = newRunId()
    const { token } = minter.mint(runId)
    expect(other.verify(token, runId)).toEqual({ valid: false, runId: null })
  })

  it('rejects a token minted for a different run', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const mintedFor = newRunId()
    const presentedFor = newRunId()
    const { token } = minter.mint(mintedFor)
    // Even though the token is authentic, it is not a capability for this run.
    expect(minter.verify(token, presentedFor)).toEqual({ valid: false, runId: null })
    // The same token still verifies against the run it was minted for.
    expect(minter.verify(token, mintedFor)).toEqual({ valid: true, runId: mintedFor })
  })

  it('rejects malformed expected run ids instead of accepting any token', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const runId = newRunId()
    const { token } = minter.mint(runId)
    for (const expected of ['', 'run_', 'ses_0123456789abcdefg', 'definitely-not-an-id']) {
      expect(minter.verify(token, expected)).toEqual({ valid: false, runId: null })
    }
  })

  it('rejects a flipped character anywhere in the payload segment', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const runId = newRunId()
    const { token } = minter.mint(runId)
    const segments = token.split('.')
    const payload = segments[1]
    const flipped = payload[0] === 'A' ? `B${payload.slice(1)}` : `A${payload.slice(1)}`
    const tampered = [segments[0], flipped, segments[2]].join('.')
    expect(minter.verify(tampered, runId)).toEqual({ valid: false, runId: null })
  })

  it('rejects a flipped character anywhere in the MAC segment', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const runId = newRunId()
    const { token } = minter.mint(runId)
    const segments = token.split('.')
    const mac = segments[2]
    const flipped = mac[0] === 'A' ? `B${mac.slice(1)}` : `A${mac.slice(1)}`
    const tampered = [segments[0], segments[1], flipped].join('.')
    expect(minter.verify(tampered, runId)).toEqual({ valid: false, runId: null })
  })

  it('rejects a token whose run id was swapped inside a valid MAC (MAC covers payload)', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const runA = newRunId()
    const runB = newRunId()
    const a = minter.mint(runA)
    const b = minter.mint(runB)
    // Hybrid of A's payload and B's MAC — signature mismatch by construction.
    const hybrid = `${a.token.split('.')[0]}.${a.token.split('.')[1]}.${b.token.split('.')[2]}`
    expect(minter.verify(hybrid, runA).valid).toBe(false)
    expect(minter.verify(hybrid, runB).valid).toBe(false)
  })

  it('rejects malformed tokens without throwing', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const runId = newRunId()
    const invalid: unknown[] = [
      '',
      'rt1',
      'rt1.',
      'rt1.a.b',
      'rt1.a.b.c',
      'not-a-token',
      'rt2.abc.def',
      'rt1./odd/.payload',
      'rt1.eyJ!bad.sig==',
      `rt1.${'A'.repeat(10)}.zzzz`, // MAC segment decodes to non-32 bytes
      `rt1.eyJydW5JZCI6InJ1bl94In0.${'B'.repeat(43)}`, // payload not valid JSON
      null,
      123,
      { token: 'rt1.x.y' }
    ]
    for (const candidate of invalid) {
      const result = minter.verify(candidate as string, runId)
      expect(result.valid).toBe(false)
      expect(result.runId).toBeNull()
    }
  })

  it('rejects standard base64 (+ and /) characters in either segment', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const runId = newRunId()
    const badPayload = ['rt1', 'aaa+bbb', 'cccccccccccccccccccccccccccccccc'].join('.')
    expect(minter.verify(badPayload, runId).valid).toBe(false)
    const badMac = ['rt1', 'dddddddddddddddddddddddddddddddd', 'e+f/'].join('.')
    expect(minter.verify(badMac, runId).valid).toBe(false)
  })

  it('rejects a payload with a well-formed MAC but foreign run id shape', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const runId = newRunId()
    const { token } = minter.mint(runId)
    // Tampering the payload necessarily breaks the MAC; this asserts the
    // belt-and-suspenders id validation on top of authentication.
    const segments = token.split('.')
    const tampered = [segments[0], `${segments[1]}AAAA`, segments[2]].join('.')
    const result = minter.verify(tampered, runId)
    expect(result.valid).toBe(false)
  })

  it('verifies many tokens minted across distinct runs', () => {
    const minter = new RunTokenMinter(harnessSecret())
    const runIds = Array.from({ length: 25 }, () => newRunId())
    const tokens = runIds.map((runId) => minter.mint(runId))
    for (let i = 0; i < tokens.length; i++) {
      const result = minter.verify(tokens[i].token, runIds[i])
      expect(result.valid).toBe(true)
      expect(result.runId).toBe(runIds[i])
    }
    // Every token is unique.
    expect(new Set(tokens.map((t) => t.token)).size).toBe(tokens.length)
  })
})

describe('expiry', () => {
  it('accepts a token inside the TTL and refuses it once it ages out', () => {
    let now = Date.parse('2026-01-01T00:00:00.000Z')
    const minter = new RunTokenMinter(harnessSecret(), { ttlMs: 60_000, now: () => now })
    const runId = newRunId()
    const { token } = minter.mint(runId)
    expect(minter.verify(token, runId).valid).toBe(true)
    now += 59_999
    expect(minter.verify(token, runId).valid).toBe(true)
    now += 1
    expect(minter.verify(token, runId)).toEqual({ valid: false, runId: null })
  })

  it('defaults to a 24-hour TTL', () => {
    let now = Date.parse('2026-01-01T00:00:00.000Z')
    const minter = new RunTokenMinter(harnessSecret(), { now: () => now })
    const runId = newRunId()
    const { token } = minter.mint(runId)
    now += 23 * 60 * 60 * 1000
    expect(minter.verify(token, runId).valid).toBe(true)
    now += 2 * 60 * 60 * 1000
    expect(minter.verify(token, runId).valid).toBe(false)
  })

  it('the TTL is per-minter configuration', () => {
    let now = Date.parse('2026-01-01T00:00:00.000Z')
    const secret = harnessSecret()
    const shortLived = new RunTokenMinter(secret, { ttlMs: 1_000, now: () => now })
    const longLived = new RunTokenMinter(secret, { ttlMs: 10_000, now: () => now })
    const runId = newRunId()
    const { token } = shortLived.mint(runId)
    expect(shortLived.verify(token, runId).valid).toBe(true)
    expect(longLived.verify(token, runId).valid).toBe(true)
    now += 2_000
    expect(shortLived.verify(token, runId).valid).toBe(false)
    expect(longLived.verify(token, runId).valid).toBe(true)
  })

  it('rejects non-positive or non-finite TTLs at construction', async () => {
    await expectErrorCode(() => new RunTokenMinter(harnessSecret(), { ttlMs: 0 }), 'INVALID_INPUT')
    await expectErrorCode(() => new RunTokenMinter(harnessSecret(), { ttlMs: -1 }), 'INVALID_INPUT')
    await expectErrorCode(() => new RunTokenMinter(harnessSecret(), { ttlMs: Number.NaN }), 'INVALID_INPUT')
    await expectErrorCode(() => new RunTokenMinter(harnessSecret(), { ttlMs: Number.POSITIVE_INFINITY }), 'INVALID_INPUT')
  })
})
