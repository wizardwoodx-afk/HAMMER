import { describe, expect, it } from 'vitest'
import { createHmac } from 'node:crypto'
import {
  CapabilityAuthority,
  CapabilityError,
  type CapabilityClaims
} from './capabilityToken'

const KEY = Buffer.alloc(32, 5)

function claims(overrides: Partial<CapabilityClaims> = {}): CapabilityClaims {
  return {
    subject: 'agent-run:abc',
    actions: ['write'],
    resources: ['vault:/conv-*'],
    expiresAt: 1_000_000,
    nonce: 'n-1',
    maxUses: 2,
    ...overrides
  }
}

const REQUEST = { subject: 'agent-run:abc', action: 'write', resource: 'vault:/conv-1' }

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(CapabilityError)
    expect((error as CapabilityError).code).toBe(code)
    return
  }
  throw new Error(`expected a CapabilityError with code ${code}`)
}

describe('CapabilityAuthority', () => {
  it('issues, verifies and enforces the use budget', () => {
    const authority = new CapabilityAuthority({ key: KEY })
    const { token } = authority.issue(claims())
    expect(authority.verify(token, REQUEST, 0).subject).toBe('agent-run:abc')
    expect(authority.verify(token, { ...REQUEST, resource: 'vault:/conv-2' }, 0)).toBeTruthy()
    expectCode(() => authority.verify(token, { ...REQUEST, resource: 'vault:/conv-3' }, 0), 'exhausted')
  })

  it('verifyOnly never spends a use', () => {
    const authority = new CapabilityAuthority({ key: KEY })
    const { token } = authority.issue(claims({ maxUses: 1 }))
    for (let i = 0; i < 5; i += 1) {
      expect(authority.verifyOnly(token, REQUEST, 0).maxUses).toBe(1)
    }
    expect(authority.remainingUses(token)).toBe(1)
    authority.verify(token, REQUEST, 0)
    expect(authority.remainingUses(token)).toBe(0)
  })

  it('rejects the wrong subject, action or resource with not-granted', () => {
    const authority = new CapabilityAuthority({ key: KEY })
    const { token } = authority.issue(claims())
    expectCode(() => authority.verify(token, { ...REQUEST, subject: 'other' }, 0), 'not-granted')
    expectCode(() => authority.verify(token, { ...REQUEST, action: 'delete' }, 0), 'not-granted')
    expectCode(() => authority.verify(token, { ...REQUEST, resource: 'other:/x' }, 0), 'not-granted')
  })

  it('matches resources as case-sensitive globs', () => {
    const authority = new CapabilityAuthority({ key: KEY })
    const { token } = authority.issue(claims({ resources: ['https://api.example.com/*'] }))
    expect(
      authority.verify(token, { ...REQUEST, resource: 'https://api.example.com/v1/x' }, 0)
    ).toBeTruthy()
    expectCode(
      () => authority.verify(token, { ...REQUEST, resource: 'https://API.example.com/v1/x' }, 0),
      'not-granted'
    )
  })

  it('rejects an expired capability', () => {
    const authority = new CapabilityAuthority({ key: KEY })
    const { token } = authority.issue(claims({ expiresAt: 1_000 }))
    expect(authority.verify(token, REQUEST, 1_000)).toBeTruthy()
    expectCode(() => authority.verify(token, REQUEST, 1_001), 'expired')
  })

  it('treats expiry 0 as no expiry', () => {
    const authority = new CapabilityAuthority({ key: KEY })
    const { token } = authority.issue(claims({ expiresAt: 0, maxUses: 0 }))
    expect(authority.verify(token, REQUEST, 10 ** 15)).toBeTruthy()
    expect(authority.remainingUses(token)).toBeNull()
  })

  it('is stateless across authorities that share the key', () => {
    const issuer = new CapabilityAuthority({ key: KEY })
    const verifier = new CapabilityAuthority({ key: Buffer.from(KEY) })
    const { token } = issuer.issue(claims())
    expect(verifier.verify(token, REQUEST, 0).subject).toBe('agent-run:abc')
  })

  it('rejects tokens minted under another key as bad-signature', () => {
    const mine = new CapabilityAuthority({ key: KEY })
    const theirs = new CapabilityAuthority({ key: Buffer.alloc(32, 6) })
    const { token } = theirs.issue(claims())
    expectCode(() => mine.verify(token, REQUEST, 0), 'bad-signature')
    expectCode(() => mine.decode(token), 'bad-signature')
  })

  it('rejects an edited payload even when the MAC is kept', () => {
    const authority = new CapabilityAuthority({ key: KEY })
    const { token } = authority.issue(claims({ actions: ['write'] }))
    const [prefix, payload, mac] = token.split('.')
    const tuple = JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8')) as unknown[]
    tuple[2] = ['write', 'shell']
    const edited = Buffer.from(JSON.stringify(tuple), 'utf8').toString('base64url')
    expectCode(() => authority.verify(`${prefix}.${edited}.${mac}`, REQUEST, 0), 'bad-signature')
  })

  it('rejects malformed token shapes', () => {
    const authority = new CapabilityAuthority({ key: KEY })
    for (const token of ['', 'cap1', 'cap1.only-two', 'cap2.abc.def', 'cap1..mac', 'cap1.payload.']) {
      expectCode(() => authority.decode(token), 'malformed')
    }
    /* An unauthenticated payload is a signature failure, never parsed. */
    const notJson = Buffer.from('not json', 'utf8').toString('base64url')
    expectCode(() => authority.decode(`cap1.${notJson}.AAAA`), 'bad-signature')
    /* A correctly MAC'd payload that is not a claims tuple is malformed. */
    const mac = createHmac('sha256', KEY).update(`cap1.${notJson}`, 'utf8').digest().toString('base64url')
    expectCode(() => authority.decode(`cap1.${notJson}.${mac}`), 'malformed')
  })

  it('is deterministic for identical claims and distinct across nonces', () => {
    const authority = new CapabilityAuthority({ key: KEY })
    expect(authority.issue(claims()).token).toBe(authority.issue(claims()).token)
    expect(authority.issue(claims({ nonce: 'n-2' })).token).not.toBe(authority.issue(claims()).token)
    /* Claim order does not change the token: the tuple is canonicalized. */
    expect(authority.issue(claims({ actions: ['b', 'a'] })).token).toBe(
      authority.issue(claims({ actions: ['a', 'b'] })).token
    )
  })

  it('validates claims before issuing', () => {
    const authority = new CapabilityAuthority({ key: KEY })
    expectCode(() => authority.issue(claims({ actions: [] })), 'malformed')
    expectCode(() => authority.issue(claims({ resources: [] })), 'malformed')
    expectCode(() => authority.issue(claims({ maxUses: -1 })), 'malformed')
    expectCode(() => authority.issue(claims({ expiresAt: 1.5 })), 'malformed')
    expectCode(() => authority.issue(claims({ subject: '' })), 'malformed')
  })

  it('refuses a short key and wipes on dispose', () => {
    expectCode(() => new CapabilityAuthority({ key: Buffer.alloc(8) }), 'malformed')
    const authority = new CapabilityAuthority({ key: KEY })
    const { token } = authority.issue(claims())
    authority.dispose()
    expectCode(() => authority.verify(token, REQUEST, 0), 'bad-signature')
  })
})
