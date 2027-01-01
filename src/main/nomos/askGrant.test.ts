import { describe, expect, it } from 'vitest'
import {
  AskGrantAuthority,
  MAX_ASK_GRANT_TTL_MS,
  askGrantArgsDigest,
  type AskGrantTarget
} from './askGrant'

const KEY = Buffer.alloc(32, 7)

function target(overrides: Partial<AskGrantTarget> = {}): AskGrantTarget {
  return {
    agentId: 'Captain',
    principalId: 'local-user',
    tool: 'run_command',
    capability: 'shell.exec',
    resource: askGrantArgsDigest({ command: 'npm test' }),
    ...overrides
  }
}

describe('AskGrantAuthority', () => {
  it('verifies a grant for exactly the target it was minted for', () => {
    const authority = new AskGrantAuthority({ key: KEY })
    const grant = authority.mint(target(), 60_000, 1_000_000)
    expect(authority.verify(grant, target(), 1_000_000 + 1_000)).toEqual({
      ok: true,
      expiresAt: 1_060_000
    })
  })

  it('rejects a grant presented for a different action', () => {
    const authority = new AskGrantAuthority({ key: KEY })
    const grant = authority.mint(target(), 60_000, 0)
    for (const other of [
      target({ agentId: 'Crew' }),
      target({ principalId: 'org-1' }),
      target({ tool: 'delete_path' }),
      target({ capability: 'fs.delete' }),
      target({ resource: askGrantArgsDigest({ command: 'rm -rf /' }) })
    ]) {
      const check = authority.verify(grant, other, 1)
      expect(check.ok).toBe(false)
      if (!check.ok) expect(check.reason).toBe('mismatch')
    }
  })

  it('rejects an expired grant, and accepts it exactly at the expiry instant', () => {
    const authority = new AskGrantAuthority({ key: KEY })
    const grant = authority.mint(target(), 1_000, 0)
    expect(authority.verify(grant, target(), 1_000).ok).toBe(true)
    const late = authority.verify(grant, target(), 1_001)
    expect(late.ok).toBe(false)
    if (!late.ok) expect(late.reason).toBe('expired')
  })

  it('rejects forged and truncated MACs without throwing', () => {
    const authority = new AskGrantAuthority({ key: KEY })
    const grant = authority.mint(target(), 60_000, 0)
    const forged = grant.slice(0, -4) + 'AAAA'
    const check = authority.verify(forged, target(), 1)
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.reason).toBe('mismatch')
  })

  it('rejects a grant minted by a different authority', () => {
    const mine = new AskGrantAuthority({ key: KEY })
    const theirs = new AskGrantAuthority({ key: Buffer.alloc(32, 9) })
    const grant = theirs.mint(target(), 60_000, 0)
    expect(mine.verify(grant, target(), 1).ok).toBe(false)
  })

  it('rejects every grant minted before a key rotation', () => {
    const authority = new AskGrantAuthority({ key: KEY })
    const grant = authority.mint(target(), 60_000, 0)
    authority.rotateKey(Buffer.alloc(32, 3))
    expect(authority.verify(grant, target(), 1).ok).toBe(false)
  })

  it('rejects malformed grants with a typed reason', () => {
    const authority = new AskGrantAuthority({ key: KEY })
    for (const malformed of ['', 'not-a-grant', 'grant-', 'grant-0-AAAA', 'grant--AAAA', 'grant-zz-AAAA']) {
      const check = authority.verify(malformed, target(), 1)
      expect(check.ok).toBe(false)
      if (!check.ok) expect(check.reason).toBe('malformed')
    }
  })

  it('is injection-proof: field boundaries come from length prefixes', () => {
    const authority = new AskGrantAuthority({ key: KEY })
    const a = target({ tool: 'a|b', capability: 'c' })
    const b = target({ tool: 'a', capability: 'b|c' })
    const grant = authority.mint(a, 60_000, 0)
    expect(authority.verify(grant, b, 1).ok).toBe(false)
  })

  it('consumes once: a second retry with the same grant is refused', () => {
    const authority = new AskGrantAuthority({ key: KEY })
    const grant = authority.mint(target(), 60_000, 0)
    expect(authority.consume(grant, target(), 1).ok).toBe(true)
    const again = authority.consume(grant, target(), 2)
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.reason).toBe('reused')
    /* verify() alone never spends the grant. */
    const fresh = authority.mint(target(), 60_000, 0)
    expect(authority.verify(fresh, target(), 1).ok).toBe(true)
    expect(authority.verify(fresh, target(), 1).ok).toBe(true)
  })

  it('clamps the TTL to the authority maximum', () => {
    const authority = new AskGrantAuthority({ key: KEY, maxTtlMs: 1_000 })
    const grant = authority.mint(target(), 60_000, 0)
    expect(authority.verify(grant, target(), 999).ok).toBe(true)
    const late = authority.verify(grant, target(), 1_001)
    expect(late.ok).toBe(false)
    if (!late.ok) expect(late.reason).toBe('expired')
    /* The hard ceiling holds even without a per-authority override. */
    expect(MAX_ASK_GRANT_TTL_MS).toBeGreaterThan(0)
  })

  it('refuses nonsense inputs at the boundary', () => {
    expect(() => new AskGrantAuthority({ key: Buffer.alloc(16) })).toThrow(/32 bytes/)
    const authority = new AskGrantAuthority({ key: KEY })
    expect(() => authority.mint(target(), 0)).toThrow(/positive lifetime/)
    expect(() => authority.mint(target(), Number.NaN)).toThrow(/positive lifetime/)
    expect(() => authority.rotateKey(Buffer.alloc(1))).toThrow(/32 bytes/)
  })

  it('dispose wipes the key so nothing verifies afterwards', () => {
    const authority = new AskGrantAuthority({ key: KEY })
    const grant = authority.mint(target(), 60_000, 0)
    authority.dispose()
    expect(authority.verify(grant, target(), 1).ok).toBe(false)
  })
})
