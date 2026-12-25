/**
 * SelfImpulse — tests for the out-of-band credential proxy
 * (@main/sandbox/proxy).
 *
 * Real tmp directories for the persisted grant ledger; a test double only
 * for the module's own `CredentialSource` port. A deterministic injected
 * clock drives expiry; an event sink captures the audit stream.
 *
 * Coverage:
 *
 * - `issueGrant`: handle identity (never the secret value), defaults and
 *   overrides for quota/TTL, validation of every argument, one-live-grant
 *   conflict, replacement after revoke and after expiry;
 * - `use`: quota decrements, exhaustion (`RATE_LIMITED`), expiry and
 *   revocation (`CAPABILITY_EXPIRED`), domain confinement including the
 *   evil twin (`CONFINEMENT_DENIED`), unknown handles
 *   (`VAULT_ENTRY_NOT_FOUND`), source failures that must not consume quota;
 * - the possession boundary: the fetch port is called with the opaque
 *   handle + bare domain only, the material is returned to the caller side
 *   only, and no persisted/audited state ever contains the secret value;
 * - audit: issued/used/denied/revoked events in order, the bounded ring,
 *   the optional sink, and ledger persistence across proxy instances;
 * - `revoke` semantics and validation;
 * - destination normalization (case, trailing dot, schemes rejected).
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AUDIT_RING,
  CredentialProxy,
  DEFAULT_PROXY_QUOTA,
  DEFAULT_PROXY_TTL_MS,
  MAX_PROXY_QUOTA,
  type CredentialSource,
  type ProxyAuditEvent,
  type ProxyCredentialMaterial
} from './proxy'
import { SelfImpulseError } from '@shared/sovereign'

/** The secret material only the fake vault ever holds. */
const SECRET_VALUE = 'ghp_live_secret_material_9f8e7d6c'
const SECRET_MATERIAL: ProxyCredentialMaterial = { header: 'Authorization', value: SECRET_VALUE }

/** Every fetch the port observed: [handle, destination] pairs. */
interface FetchCall {
  handle: string
  destination: string
}

/** A mutable injected clock — deterministic expiry tests, no sleeping. */
interface TestClock {
  now: () => Date
  advance: (ms: number) => void
}

function makeClock(startMs = Date.UTC(2026, 0, 5, 12, 0, 0)): TestClock {
  let t = startMs
  return {
    now: () => new Date(t),
    advance: (ms: number): void => {
      t += ms
    }
  }
}

/**
 * The CredentialSource test double — the port the real vault implements.
 * Records every fetch and returns (or throws) per-call scripted behavior.
 */
class FakeVaultSource implements CredentialSource {
  readonly calls: FetchCall[] = []
  #script: (handle: string, destination: string) => Promise<ProxyCredentialMaterial>

  constructor(
    script: (handle: string, destination: string) => Promise<ProxyCredentialMaterial> = async () => SECRET_MATERIAL
  ) {
    this.#script = script
  }

  fetch(handle: string, destination: string): Promise<ProxyCredentialMaterial> {
    this.calls.push({ handle, destination })
    return this.#script(handle, destination)
  }
}

let dir: string
let clock: TestClock
let events: ProxyAuditEvent[]

function makeProxy(
  source: CredentialSource = new FakeVaultSource(),
  opts: { defaultQuota?: number; defaultTtlMs?: number } = {}
): CredentialProxy {
  return new CredentialProxy({
    storeDir: dir,
    source,
    now: clock.now,
    onEvent: (event): void => {
      events.push(event)
    },
    ...opts
  })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'si-proxy-'))
  clock = makeClock()
  events = []
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** Asserts a SelfImpulseError rejection with the given code. */
async function expectRefusal(code: string, fn: () => Promise<unknown>): Promise<SelfImpulseError> {
  try {
    await fn()
  } catch (e) {
    expect(e).toBeInstanceOf(SelfImpulseError)
    const err = e as SelfImpulseError
    expect(err.code).toBe(code)
    return err
  }
  throw new Error(`expected a ${code} refusal`)
}

// ---------------------------------------------------------------------------
// issueGrant
// ---------------------------------------------------------------------------

describe('issueGrant', () => {
  it('issues a grant whose handle is the identity, never the secret value', async () => {
    const proxy = makeProxy()
    const grant = await proxy.issueGrant('vault/github', ['api.github.com'])
    expect(grant.handle).toBe('vault/github')
    expect(grant.domains).toEqual(['api.github.com'])
    expect(grant.used).toBe(0)
    expect(grant.revokedAt).toBeNull()
    expect(JSON.stringify(grant)).not.toContain(SECRET_VALUE)
  })

  it('applies the default quota and TTL', async () => {
    expect(DEFAULT_PROXY_QUOTA).toBe(100)
    expect(DEFAULT_PROXY_TTL_MS).toBe(15 * 60_000)
    const proxy = makeProxy()
    const grant = await proxy.issueGrant('h', ['example.com'])
    expect(grant.quota).toBe(100)
    expect(grant.expiresAt).toBe(new Date(Date.UTC(2026, 0, 5, 12, 15, 0)).toISOString())
  })

  it('applies explicit quota and TTL overrides', async () => {
    const proxy = makeProxy()
    const grant = await proxy.issueGrant('h', ['example.com'], { quota: 3, ttlMs: 60_000 })
    expect(grant.quota).toBe(3)
    expect(grant.expiresAt).toBe(new Date(Date.UTC(2026, 0, 5, 12, 1, 0)).toISOString())
  })

  it('normalizes domains (case, whitespace, duplicates)', async () => {
    const proxy = makeProxy()
    const grant = await proxy.issueGrant('h', ['  API.GitHub.com ', 'api.github.com'])
    expect(grant.domains).toEqual(['api.github.com'])
  })

  it('rejects malformed handles, domains, quotas and TTLs', async () => {
    const proxy = makeProxy()
    await expectRefusal('INVALID_INPUT', () => proxy.issueGrant('', ['a.com']))
    await expectRefusal('INVALID_INPUT', () => proxy.issueGrant('x'.repeat(129), ['a.com']))
    await expectRefusal('INVALID_INPUT', () => proxy.issueGrant('h', []))
    await expectRefusal('INVALID_INPUT', () => proxy.issueGrant('h', ['bad domain']))
    await expectRefusal('INVALID_INPUT', () => proxy.issueGrant('h', ['a.com'], { quota: 0 }))
    await expectRefusal('INVALID_INPUT', () => proxy.issueGrant('h', ['a.com'], { quota: MAX_PROXY_QUOTA + 1 }))
    await expectRefusal('INVALID_INPUT', () => proxy.issueGrant('h', ['a.com'], { quota: 1.5 }))
    await expectRefusal('INVALID_INPUT', () => proxy.issueGrant('h', ['a.com'], { ttlMs: 500 }))
    await expectRefusal('INVALID_INPUT', () =>
      proxy.issueGrant('h', ['a.com'], { ttlMs: 24 * 60 * 60_000 + 1 })
    )
  })

  it('rejects a second live grant for the same handle (CONFLICT)', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['a.com'])
    await expectRefusal('CONFLICT', () => proxy.issueGrant('h', ['b.com']))
    // the original grant is untouched
    const grants = await proxy.listGrants()
    expect(grants).toHaveLength(1)
    expect(grants[0]?.domains).toEqual(['a.com'])
  })

  it('replaces the grant after expiry', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['a.com'], { ttlMs: 1_000 })
    clock.advance(1_001)
    const reissued = await proxy.issueGrant('h', ['b.com'], { ttlMs: 60_000 })
    expect(reissued.domains).toEqual(['b.com'])
    expect(await proxy.listGrants()).toHaveLength(1)
  })

  it('replaces the grant after revocation', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['a.com'])
    await proxy.revoke('h')
    const reissued = await proxy.issueGrant('h', ['b.com'])
    expect(reissued.domains).toEqual(['b.com'])
  })

  it('emits an issued audit event', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('vault/github', ['api.github.com'], { quota: 5, ttlMs: 60_000 })
    const issued = events.find((e) => e.type === 'issued')
    expect(issued).toMatchObject({
      handle: 'vault/github',
      domains: ['api.github.com'],
      quota: 5
    })
  })
})

// ---------------------------------------------------------------------------
// use — gates and quota
// ---------------------------------------------------------------------------

describe('use', () => {
  it('returns the fetched material to the caller side', async () => {
    const source = new FakeVaultSource()
    const proxy = makeProxy(source)
    await proxy.issueGrant('vault/github', ['api.github.com'])
    const material = await proxy.use('vault/github', 'api.github.com')
    expect(material).toEqual({ header: 'Authorization', value: SECRET_VALUE })
    expect(source.calls).toEqual([{ handle: 'vault/github', destination: 'api.github.com' }])
  })

  it('decrements the quota per use and exhausts predictably', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['a.com'], { quota: 2 })
    await proxy.use('h', 'a.com')
    expect((await proxy.listGrants())[0]?.used).toBe(1)
    await proxy.use('h', 'a.com')
    expect((await proxy.listGrants())[0]?.used).toBe(2)
    const err = await expectRefusal('RATE_LIMITED', () => proxy.use('h', 'a.com'))
    expect(err.message).toMatch(/exhausted its 2-call quota/)
    // the denial is audited with a reason
    const denied = events.filter((e) => e.type === 'denied').pop()
    expect(denied).toMatchObject({ handle: 'h', reason: /quota of 2 calls exhausted/ })
  })

  it('records remaining quota on each used event', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['a.com'], { quota: 3 })
    await proxy.use('h', 'a.com')
    await proxy.use('h', 'a.com')
    const usedEvents = events.filter((e) => e.type === 'used')
    expect(usedEvents.map((e) => (e as { remainingQuota: number }).remainingQuota)).toEqual([2, 1])
  })

  it('refuses after expiry with the expiry timestamp in the reason', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['a.com'], { ttlMs: 1_000 })
    clock.advance(999)
    await expect(proxy.use('h', 'a.com')).resolves.toBeDefined()
    clock.advance(2)
    const err = await expectRefusal('CAPABILITY_EXPIRED', () => proxy.use('h', 'a.com'))
    expect(err.message).toMatch(/expired at/)
    const denied = events.filter((e) => e.type === 'denied').pop()
    expect(denied).toMatchObject({ reason: /grant expired at/ })
  })

  it('refuses revoked grants and revoking twice is a conflict', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['a.com'])
    await proxy.revoke('h')
    const err = await expectRefusal('CAPABILITY_EXPIRED', () => proxy.use('h', 'a.com'))
    expect(err.message).toMatch(/was revoked at/)
    await expectRefusal('CONFLICT', () => proxy.revoke('h'))
    const revokedEvents = events.filter((e) => e.type === 'revoked')
    expect(revokedEvents).toHaveLength(1)
  })

  it('refuses destinations outside the granted domains — including the evil twin', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['api.github.com'])
    // subdomain of the grant is fine
    await expect(proxy.use('h', 'v2.api.github.com')).resolves.toBeDefined()
    // sibling, parent and twin are refused
    await expectRefusal('CONFINEMENT_DENIED', () => proxy.use('h', 'status.github.com'))
    await expectRefusal('CONFINEMENT_DENIED', () => proxy.use('h', 'github.com'))
    await expectRefusal('CONFINEMENT_DENIED', () => proxy.use('h', 'api.github.com.evil.net'))
    await expectRefusal('CONFINEMENT_DENIED', () => proxy.use('h', 'evil.net'))
  })

  it('refuses handles with no grant at all', async () => {
    const proxy = makeProxy()
    await expectRefusal('VAULT_ENTRY_NOT_FOUND', () => proxy.use('never-issued', 'a.com'))
    const denied = events.filter((e) => e.type === 'denied').pop()
    expect(denied).toMatchObject({ reason: /no grant was ever issued for handle 'never-issued'/ })
  })

  it('rejects malformed handles and destinations up front', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['a.com'])
    await expectRefusal('INVALID_INPUT', () => proxy.use('', 'a.com'))
    await expectRefusal('INVALID_INPUT', () => proxy.use('   ', 'a.com'))
    await expectRefusal('INVALID_INPUT', () => proxy.use('h', ''))
    await expectRefusal('INVALID_INPUT', () => proxy.use('h', 'https://a.com'))
    await expectRefusal('INVALID_INPUT', () => proxy.use('h', 'a.com:443'))
    await expectRefusal('INVALID_INPUT', () => proxy.use('h', 'not a domain'))
  })

  it('normalizes the destination before confinement (case, trailing dot)', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['api.github.com'])
    await expect(proxy.use('h', 'API.GITHUB.COM.')).resolves.toBeDefined()
  })

  it('does not consume quota when the source fetch fails', async () => {
    const failing = new FakeVaultSource(async () => {
      throw new Error('vault is locked')
    })
    const proxy = makeProxy(failing)
    await proxy.issueGrant('h', ['a.com'], { quota: 1 })
    const err = await expectRefusal('INTERNAL', () => proxy.use('h', 'a.com'))
    expect(err.message).toMatch(/source fetch failed: vault is locked/)
    expect((await proxy.listGrants())[0]?.used).toBe(0)
    // the quota survives: a healthy source still gets exactly one use
    const healthy = makeProxy()
    await healthy.issueGrant('h-healthy', ['a.com'], { quota: 1 })
    await expect(healthy.use('h-healthy', 'a.com')).resolves.toBeDefined()
    await expectRefusal('RATE_LIMITED', () => healthy.use('h-healthy', 'a.com'))
  })

  it('rejects malformed material returned by the source', async () => {
    const malformed = new FakeVaultSource(async () => ({ header: '', value: 'x' }))
    const proxy = makeProxy(malformed)
    await proxy.issueGrant('h', ['a.com'])
    await expectRefusal('INTERNAL', () => proxy.use('h', 'a.com'))
    expect((await proxy.listGrants())[0]?.used).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// The possession boundary
// ---------------------------------------------------------------------------

describe('capability without possession', () => {
  it('fetches with the opaque handle and bare domain only', async () => {
    const source = new FakeVaultSource()
    const proxy = makeProxy(source)
    await proxy.issueGrant('vault/github', ['api.github.com'])
    await proxy.use('vault/github', 'api.github.com')
    expect(source.calls).toHaveLength(1)
    expect(source.calls[0]).toEqual({ handle: 'vault/github', destination: 'api.github.com' })
    // nothing in the fetch args ever carries the material
    expect(JSON.stringify(source.calls)).not.toContain(SECRET_VALUE)
  })

  it('never persists or audits the secret value', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('vault/github', ['api.github.com'], { quota: 5 })
    await proxy.use('vault/github', 'api.github.com')
    await proxy.use('vault/github', 'v2.api.github.com')
    // the audit ring is JSON-safe and material-free
    const auditText = JSON.stringify(proxy.auditLog())
    expect(auditText).not.toContain(SECRET_VALUE)
    expect(auditText).not.toContain('Authorization')
    // the persisted ledger on disk is material-free
    const ledgerPath = join(dir, 'proxy-grants.json')
    expect(existsSync(ledgerPath)).toBe(true)
    const ledgerText = readFileSync(ledgerPath, 'utf8')
    expect(ledgerText).not.toContain(SECRET_VALUE)
    // and the in-memory grant list too
    const grantsText = JSON.stringify(await proxy.listGrants())
    expect(grantsText).not.toContain(SECRET_VALUE)
  })
})

// ---------------------------------------------------------------------------
// Audit ledger
// ---------------------------------------------------------------------------

describe('audit ledger', () => {
  it('records issued, used and denied events in order', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['a.com'], { quota: 1 })
    await proxy.use('h', 'a.com')
    await expectRefusal('RATE_LIMITED', () => proxy.use('h', 'a.com'))
    const kinds = proxy.auditLog().map((e) => e.type)
    expect(kinds).toEqual(['issued', 'used', 'denied'])
    const denied = proxy.auditLog()[2]
    expect(denied).toMatchObject({ type: 'denied', handle: 'h' })
  })

  it('feeds the optional sink with every event', async () => {
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['a.com'])
    await proxy.use('h', 'a.com')
    await proxy.revoke('h')
    const kinds = events.map((e) => e.type)
    expect(kinds).toEqual(['issued', 'used', 'revoked'])
  })

  it('keeps the in-memory ring bounded', async () => {
    expect(AUDIT_RING).toBe(500)
    const proxy = makeProxy()
    await proxy.issueGrant('h', ['a.com'], { quota: MAX_PROXY_QUOTA })
    // 501 uses + 1 issue + enough denials to cross the ring bound
    for (let i = 0; i < 501; i++) {
      try {
        await proxy.use('h', 'a.com')
      } catch {
        // quota exhaustion after 10_000 uses is not reached here
      }
    }
    expect(proxy.auditLog().length).toBeLessThanOrEqual(AUDIT_RING)
    // the newest events are at the tail
    const tail = proxy.auditLog().slice(-1)[0]
    expect(tail?.type).toBe('used')
  })

  it('persists the grant ledger across proxy instances', async () => {
    const first = makeProxy()
    await first.issueGrant('h', ['a.com'], { quota: 5 })
    await first.use('h', 'a.com')
    // a second proxy over the same store dir sees the exact ledger state
    const second = makeProxy()
    const grants = await second.listGrants()
    expect(grants).toHaveLength(1)
    expect(grants[0]).toMatchObject({ handle: 'h', used: 1, quota: 5 })
    // and can keep spending it
    await expect(second.use('h', 'a.com')).resolves.toBeDefined()
    expect((await second.listGrants())[0]?.used).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// Construction validation
// ---------------------------------------------------------------------------

describe('construction', () => {
  it('validates default quota and TTL', () => {
    expect(() => makeProxy(new FakeVaultSource(), { defaultQuota: 0 })).toThrow(/default quota must be 1/)
    expect(() => makeProxy(new FakeVaultSource(), { defaultQuota: MAX_PROXY_QUOTA + 1 })).toThrow(
      /default quota must be 1/
    )
    expect(() => makeProxy(new FakeVaultSource(), { defaultTtlMs: 100 })).toThrow(/default TTL/)
    expect(() => makeProxy(new FakeVaultSource(), { defaultTtlMs: 25 * 60 * 60_000 })).toThrow(
      /default TTL/
    )
    expect(() => makeProxy(new FakeVaultSource(), { defaultQuota: 1, defaultTtlMs: 60_000 })).not.toThrow()
  })

  it('creates the store directory on demand', async () => {
    const storeDir = join(dir, 'nested', 'proxy')
    const proxy = new CredentialProxy({
      storeDir,
      source: new FakeVaultSource(),
      now: clock.now
    })
    await proxy.ensureStore()
    await proxy.issueGrant('h', ['a.com'])
    expect(existsSync(join(storeDir, 'proxy-grants.json'))).toBe(true)
  })
})
