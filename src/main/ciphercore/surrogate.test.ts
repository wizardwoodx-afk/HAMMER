import { describe, expect, it } from 'vitest'
import { isSelfImpulseError } from '@shared/sovereign'
import { deriveMintKey, MAX_USES, SURROGATE_PREFIX, SurrogateAuthority, type SurrogateRequest } from './surrogate'
import { utf8 } from './bytes'

const mintKey = deriveMintKey(new Uint8Array(32).fill(3))
const SECRET = utf8('sk-live-very-secret-token')

function request(overrides?: Partial<SurrogateRequest>): SurrogateRequest {
  return {
    secretKid: 'vault/github-pat',
    tool: 'github.createIssue',
    purpose: 'open an issue',
    scope: 'workspace:demo',
    requestedBy: 'coworker:reviewer',
    runId: 'run-1',
    ...overrides
  }
}

async function catches(promise: Promise<unknown>, code: string): Promise<boolean> {
  try {
    await promise
    return false
  } catch (err) {
    return isSelfImpulseError(err) && err.code === code
  }
}

describe('SurrogateAuthority', () => {
  it('rejects a mint key that is not 32 bytes', () => {
    expect(() => new SurrogateAuthority({ mintKey: new Uint8Array(16) })).toThrow()
  })

  it('mints a prefixed token and redeems it for the secret', async () => {
    const authority = new SurrogateAuthority({ mintKey })
    const grant = await authority.mint(request())
    expect(grant.token.startsWith(SURROGATE_PREFIX)).toBe(true)
    expect(grant.maxUses).toBe(MAX_USES)

    const result = await authority.redeem({
      token: grant.token,
      tool: 'github.createIssue',
      purpose: 'open an issue',
      scope: 'workspace:demo',
      requestedBy: 'coworker:reviewer',
      runId: 'run-1',
      secretAccessor: async (kid) => {
        expect(kid).toBe('vault/github-pat')
        return SECRET
      }
    })
    expect(result.ok).toBe(true)
    expect(new TextDecoder().decode(result.secret)).toBe('sk-live-very-secret-token')
  })

  it('is single-use by default: the second redemption is refused', async () => {
    const authority = new SurrogateAuthority({ mintKey })
    const grant = await authority.mint(request())
    const context = {
      token: grant.token,
      tool: 'github.createIssue',
      purpose: 'open an issue',
      scope: 'workspace:demo',
      requestedBy: 'coworker:reviewer',
      runId: 'run-1',
      secretAccessor: async () => SECRET
    }
    await authority.redeem(context)
    expect(await catches(authority.redeem(context), 'SURROGATE_INVALID')).toBe(true)
  })

  it('refuses replay into a different binding', async () => {
    const authority = new SurrogateAuthority({ mintKey })
    const grant = await authority.mint(request())
    expect(
      await catches(
        authority.redeem({
          token: grant.token,
          tool: 'github.createIssue',
          purpose: 'open an issue',
          scope: 'workspace:demo',
          requestedBy: 'coworker:reviewer',
          runId: 'run-2',
          secretAccessor: async () => SECRET
        }),
        'SURROGATE_INVALID'
      )
    ).toBe(true)
  })

  it('refuses redemption after the TTL window', async () => {
    let now = new Date('2026-01-01T00:00:00Z')
    const authority = new SurrogateAuthority({ mintKey, now: () => now })
    const grant = await authority.mint(request({ ttlMs: 60_000 }))
    now = new Date('2026-01-01T00:02:00Z')
    expect(
      await catches(
        authority.redeem({
          token: grant.token,
          tool: 'github.createIssue',
          purpose: 'open an issue',
          scope: 'workspace:demo',
          requestedBy: 'coworker:reviewer',
          runId: 'run-1',
          secretAccessor: async () => SECRET
        }),
        'SURROGATE_EXPIRED'
      )
    ).toBe(true)
  })

  it('rejects tokens without the prefix or from another authority', async () => {
    const authority = new SurrogateAuthority({ mintKey })
    const grant = await authority.mint(request())
    const other = new SurrogateAuthority({ mintKey: deriveMintKey(new Uint8Array(32).fill(4)) })
    expect(await catches(other.redeem(redeemCtx(grant.token)), 'SURROGATE_INVALID')).toBe(true)
    expect(await catches(authority.redeem(redeemCtx('naked-token')), 'SURROGATE_INVALID')).toBe(true)
  })

  it('scrubs the used secret out of a result before model exposure', async () => {
    const authority = new SurrogateAuthority({ mintKey })
    const grant = await authority.mint(request())
    const echoed = utf8('provider said: sk-live-very-secret-token (200 OK)')
    const result = await authority.redeem({
      ...redeemCtx(grant.token),
      resultToScrub: echoed
    })
    const text = new TextDecoder().decode(result.scrubbedResult)
    expect(text).toBe('provider said: [REDACTED-SURROGATE] (200 OK)')
    expect(text).not.toContain('sk-live')
  })

  it('sweeps expired grants and records the ledger without secret values', async () => {
    let now = new Date('2026-01-01T00:00:00Z')
    const rows: string[] = []
    const authority = new SurrogateAuthority({
      mintKey,
      now: () => now,
      onLedger: (row) => rows.push(`${row.kind}:${row.detail}`)
    })
    await authority.mint(request({ ttlMs: 60_000 }))
    expect(authority.liveCount()).toBe(1)
    now = new Date('2026-01-01T00:02:00Z')
    expect(authority.sweep()).toBe(1)
    expect(authority.liveCount()).toBe(0)
    expect(rows.some((row) => row.startsWith('expire:'))).toBe(true)
    for (const row of authority.ledger()) {
      expect(JSON.stringify(row)).not.toContain('sk-live')
      expect(JSON.stringify(row)).not.toContain(SURROGATE_PREFIX)
    }
  })

  it('validates the mint request', async () => {
    const authority = new SurrogateAuthority({ mintKey })
    expect(await catches(authority.mint(request({ tool: '' })), 'INVALID_INPUT')).toBe(true)
    expect(await catches(authority.mint(request({ maxUses: 0 })), 'INVALID_INPUT')).toBe(true)
    expect(await catches(authority.mint(request({ ttlMs: 500 })), 'INVALID_INPUT')).toBe(true)
  })
})

function redeemCtx(token: string): {
  token: string
  tool: string
  purpose: string
  scope: string
  requestedBy: string
  runId: string
  secretAccessor: () => Promise<Uint8Array>
} {
  return {
    token,
    tool: 'github.createIssue',
    purpose: 'open an issue',
    scope: 'workspace:demo',
    requestedBy: 'coworker:reviewer',
    runId: 'run-1',
    secretAccessor: async () => SECRET
  }
}
