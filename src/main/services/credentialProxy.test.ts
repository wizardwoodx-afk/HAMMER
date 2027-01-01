/**
 * Credential Proxy boundary: agents/tools only ever hold `cred://<ref>`
 * placeholders. The secret value must appear in no view, audit entry, or
 * error — the only place it materializes is the headers/env handed back
 * by a successful, in-scope inject()/injectEnv() at call time.
 */
import { describe, expect, it } from 'vitest'
import {
  CredentialProxy,
  CredentialProxyError,
  CredentialScopeError,
  credentialHostAllowed,
  isPlaceholderValue,
  parsePlaceholder,
  type CredentialRefView
} from './credentialProxy'

const SECRET = 'test-secret-value-alpha'
const SECRET_BETA = 'test-secret-value-beta'

type RegisterInput = Parameters<CredentialProxy['register']>[0]

function tickingNow(): () => string {
  let n = 0
  return () => `stamp-${n++}`
}

function registerAlpha(
  proxy: CredentialProxy,
  scheme?: string
): CredentialRefView {
  return proxy.register({
    ref: 'alpha-key',
    label: 'Alpha credential',
    headerName: 'Authorization',
    ...(scheme ? { scheme } : {}),
    scopes: ['agent-1'],
    secretValue: SECRET
  })
}

function registerBeta(proxy: CredentialProxy): CredentialRefView {
  return proxy.register({
    ref: 'beta-key',
    label: 'Beta credential',
    headerName: 'X-Beta-Token',
    scopes: ['agent-2'],
    secretValue: SECRET_BETA
  })
}

describe('Credential Proxy registration', () => {
  it('register/list return metadata only — the value appears nowhere', () => {
    const proxy = new CredentialProxy({ now: tickingNow() })
    const view = registerAlpha(proxy)

    expect(view).toEqual({
      ref: 'alpha-key',
      label: 'Alpha credential',
      headerName: 'Authorization',
      scheme: 'Bearer',
      scopes: ['agent-1'],
      allowedHosts: [],
      createdAt: 'stamp-0',
      hasValue: true
    })
    expect(JSON.stringify(view)).not.toContain(SECRET)
    expect(JSON.stringify(proxy.list())).not.toContain(SECRET)
    expect(JSON.stringify(proxy.auditLog())).not.toContain(SECRET)
    expect(proxy.placeholder('alpha-key')).toBe('cred://alpha-key')
    expect(proxy.placeholder('alpha-key')).not.toContain(SECRET)
    expect(proxy.has('alpha-key')).toBe(true)
    expect(proxy.has('nope-key')).toBe(false)
  })

  it('freezes returned views and copies scopes', () => {
    const proxy = new CredentialProxy()
    const scopes = ['agent-1']
    const view = proxy.register({
      ref: 'alpha-key',
      label: 'Alpha credential',
      headerName: 'Authorization',
      scopes,
      secretValue: SECRET
    })

    // Mutating the caller's array after registration changes nothing.
    scopes.push('agent-2')
    expect(proxy.list()[0]!.scopes).toEqual(['agent-1'])
    expect(() => proxy.inject('agent-2', 'alpha-key', {})).toThrow(
      CredentialScopeError
    )

    expect(Object.isFrozen(view)).toBe(true)
    expect(Object.isFrozen(view.scopes)).toBe(true)
    const listed = proxy.list()[0]!
    expect(Object.isFrozen(listed)).toBe(true)
    expect(Object.isFrozen(listed.scopes)).toBe(true)
    expect(listed).not.toBe(view)
    expect(() => listed.scopes.push('agent-evil')).toThrow(TypeError)
  })

  it('rejects bad ref formats', () => {
    const proxy = new CredentialProxy()
    const base: RegisterInput = {
      ref: 'alpha-key',
      label: 'Alpha credential',
      headerName: 'Authorization',
      scopes: ['agent-1'],
      secretValue: SECRET
    }
    for (const ref of [
      '',
      'a',
      '-abc',
      '_abc',
      'has space',
      'a/b',
      'a.b',
      'x'.repeat(65)
    ]) {
      expect(() => proxy.register({ ...base, ref })).toThrow(
        CredentialProxyError
      )
      expect(proxy.has(ref)).toBe(false)
    }
    expect(proxy.list()).toEqual([])
  })

  it('rejects empty scopes (fail closed: no implicit world access)', () => {
    const proxy = new CredentialProxy()
    const base: RegisterInput = {
      ref: 'alpha-key',
      label: 'Alpha credential',
      headerName: 'Authorization',
      scopes: ['agent-1'],
      secretValue: SECRET
    }
    expect(() => proxy.register({ ...base, scopes: [] })).toThrow(
      CredentialProxyError
    )
    expect(() => proxy.register({ ...base, scopes: [''] })).toThrow(
      CredentialProxyError
    )
    expect(() => proxy.register({ ...base, scopes: ['  '] })).toThrow(
      CredentialProxyError
    )
    expect(proxy.list()).toEqual([])
  })

  it('rejects empty label, header name, or secret value', () => {
    const proxy = new CredentialProxy()
    const base: RegisterInput = {
      ref: 'alpha-key',
      label: 'Alpha credential',
      headerName: 'Authorization',
      scopes: ['agent-1'],
      secretValue: SECRET
    }
    expect(() => proxy.register({ ...base, label: ' ' })).toThrow(
      CredentialProxyError
    )
    expect(() => proxy.register({ ...base, headerName: '' })).toThrow(
      CredentialProxyError
    )
    expect(() => proxy.register({ ...base, secretValue: '' })).toThrow(
      CredentialProxyError
    )
    expect(proxy.list()).toEqual([])
  })

  it('refuses a duplicate ref and never overwrites the original value', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy)
    expect(() =>
      proxy.register({
        ref: 'alpha-key',
        label: 'Replacement attempt',
        headerName: 'Authorization',
        scopes: ['agent-1'],
        secretValue: SECRET_BETA
      })
    ).toThrow(CredentialProxyError)

    const headers = proxy.inject('agent-1', 'alpha-key', {})
    expect(headers.Authorization).toBe(`Bearer ${SECRET}`)
  })

  it('placeholder() throws for an unknown ref', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy)
    expect(() => proxy.placeholder('ghost-key')).toThrow(CredentialProxyError)
    // No principal is involved, so nothing is audited.
    expect(proxy.auditLog().map((e) => e.action)).toEqual(['register'])
  })

  it('stamps createdAt from the injected now() by default via nowIso', () => {
    const proxy = new CredentialProxy()
    const view = registerAlpha(proxy)
    expect(Number.isNaN(Date.parse(view.createdAt))).toBe(false)
  })
})

describe('Credential Proxy placeholder helpers', () => {
  it('parsePlaceholder extracts only an exact cred://<ref>', () => {
    expect(parsePlaceholder('cred://alpha-key')).toBe('alpha-key')
    expect(parsePlaceholder('cred://Alpha_Key-1')).toBe('Alpha_Key-1')
    expect(parsePlaceholder('Bearer cred://alpha-key')).toBeNull()
    expect(parsePlaceholder('cred://alpha-key ')).toBeNull()
    expect(parsePlaceholder('cred://')).toBeNull()
    expect(parsePlaceholder('cred://a')).toBeNull()
    expect(parsePlaceholder('cred://alpha-key!')).toBeNull()
    expect(parsePlaceholder('')).toBeNull()
    expect(parsePlaceholder('plain-value')).toBeNull()
  })

  it('isPlaceholderValue mirrors parsePlaceholder', () => {
    expect(isPlaceholderValue('cred://alpha-key')).toBe(true)
    expect(isPlaceholderValue('xcred://alpha-key')).toBe(false)
    expect(isPlaceholderValue('cred://alpha-key/next')).toBe(false)
  })
})

describe('Credential Proxy inject', () => {
  it('sets the scheme-prefixed header on a new object, input untouched', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy)

    const headers = { 'X-Request-Id': 'req-1' }
    const out = proxy.inject('agent-1', 'alpha-key', headers)

    expect(out).toEqual({
      'X-Request-Id': 'req-1',
      Authorization: `Bearer ${SECRET}`
    })
    expect(out).not.toBe(headers)
    expect(headers).toEqual({ 'X-Request-Id': 'req-1' })
    expect(proxy.auditLog().at(-1)).toMatchObject({
      principalId: 'agent-1',
      ref: 'alpha-key',
      action: 'inject'
    })
  })

  it('honours a custom scheme', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy, 'Token')
    expect(proxy.inject('agent-1', 'alpha-key', {}).Authorization).toBe(
      `Token ${SECRET}`
    )
  })

  it('scheme "raw" injects the bare value with no prefix', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy, 'raw')
    const out = proxy.inject('agent-1', 'alpha-key', {})
    expect(out.Authorization).toBe(SECRET)
  })

  it('wrong principal throws CredentialScopeError and audits deny', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy)

    let message = ''
    try {
      proxy.inject('mallory', 'alpha-key', {})
    } catch (error) {
      expect(error).toBeInstanceOf(CredentialScopeError)
      expect(error).toBeInstanceOf(CredentialProxyError)
      message = error instanceof Error ? error.message : ''
    }
    expect(message).not.toContain(SECRET)

    const last = proxy.auditLog().at(-1)!
    expect(last).toMatchObject({
      principalId: 'mallory',
      ref: 'alpha-key',
      action: 'deny'
    })
    expect(JSON.stringify(proxy.auditLog())).not.toContain(SECRET)
  })

  it('unknown ref throws CredentialProxyError (not a scope error) and audits deny', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy)

    let caught: unknown
    try {
      proxy.inject('agent-1', 'ghost-key', {})
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(CredentialProxyError)
    expect(caught).not.toBeInstanceOf(CredentialScopeError)
    expect(caught instanceof Error ? caught.message : '').not.toContain(SECRET)
    expect(proxy.auditLog().at(-1)).toMatchObject({
      principalId: 'agent-1',
      ref: 'ghost-key',
      action: 'deny',
      detail: 'unknown ref'
    })
  })
})

describe('Credential Proxy injectEnv', () => {
  it('replaces only exact placeholders and leaves other env untouched', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy)

    const env = {
      EXACT: 'cred://alpha-key',
      ALSO_EXACT: 'cred://alpha-key',
      EMBEDDED: 'Bearer cred://alpha-key',
      TRAILING_SPACE: 'cred://alpha-key ',
      MALFORMED: 'cred://alpha-key!',
      PLAIN: 'hello'
    }
    const out = proxy.injectEnv('agent-1', env)

    expect(out).toEqual({
      EXACT: SECRET,
      ALSO_EXACT: SECRET,
      EMBEDDED: 'Bearer cred://alpha-key',
      TRAILING_SPACE: 'cred://alpha-key ',
      MALFORMED: 'cred://alpha-key!',
      PLAIN: 'hello'
    })
    expect(out).not.toBe(env)
    expect(env.EXACT).toBe('cred://alpha-key')

    const envAudits = proxy
      .auditLog()
      .filter((e) => e.action === 'inject_env')
    expect(envAudits.map((e) => e.detail)).toEqual(['EXACT', 'ALSO_EXACT'])
    expect(envAudits.every((e) => e.principalId === 'agent-1')).toBe(true)
  })

  it('throws CredentialScopeError on an out-of-scope placeholder, atomically', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy)
    registerBeta(proxy)

    // FIRST is in scope for agent-1, SECOND is not: fail closed means no
    // inject_env audit for FIRST and no substituted env returned.
    expect(() =>
      proxy.injectEnv('agent-1', {
        FIRST: 'cred://alpha-key',
        SECOND: 'cred://beta-key'
      })
    ).toThrow(CredentialScopeError)

    expect(proxy.auditLog().map((e) => e.action)).toEqual([
      'register',
      'register',
      'deny'
    ])
    expect(proxy.auditLog().at(-1)).toMatchObject({
      principalId: 'agent-1',
      ref: 'beta-key',
      action: 'deny'
    })
  })

  it('fails closed on an unregistered placeholder instead of leaving it in place', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy)

    expect(() =>
      proxy.injectEnv('agent-1', { KEY: 'cred://ghost-key' })
    ).toThrow(CredentialProxyError)
    expect(proxy.auditLog().at(-1)).toMatchObject({
      ref: 'ghost-key',
      action: 'deny',
      detail: 'unknown ref'
    })
  })

  it('injects the raw value into env regardless of the header scheme', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy, 'Token')
    expect(
      proxy.injectEnv('agent-1', { KEY: 'cred://alpha-key' }).KEY
    ).toBe(SECRET)
  })
})

describe('Credential Proxy revoke', () => {
  it('removes the credential; later placeholder/inject/injectEnv all throw', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy)

    expect(proxy.revoke('alpha-key')).toBe(true)
    expect(proxy.has('alpha-key')).toBe(false)
    expect(proxy.list()).toEqual([])
    expect(() => proxy.placeholder('alpha-key')).toThrow(CredentialProxyError)
    expect(() => proxy.inject('agent-1', 'alpha-key', {})).toThrow(
      CredentialProxyError
    )
    expect(() =>
      proxy.injectEnv('agent-1', { KEY: 'cred://alpha-key' })
    ).toThrow(CredentialProxyError)

    expect(proxy.revoke('alpha-key')).toBe(false)
    expect(
      proxy.auditLog().filter((e) => e.action === 'revoke')
    ).toHaveLength(1)
    expect(JSON.stringify(proxy.auditLog())).not.toContain(SECRET)
  })
})

describe('Credential Proxy audit log', () => {
  it('records actions in order with principal and ref', () => {
    const proxy = new CredentialProxy({ now: tickingNow() })
    registerAlpha(proxy)
    proxy.inject('agent-1', 'alpha-key', {})
    proxy.injectEnv('agent-1', { KEY: 'cred://alpha-key' })
    expect(() => proxy.inject('mallory', 'alpha-key', {})).toThrow(
      CredentialScopeError
    )
    proxy.revoke('alpha-key')

    const log = proxy.auditLog()
    expect(log.map((e) => e.action)).toEqual([
      'register',
      'inject',
      'inject_env',
      'deny',
      'revoke'
    ])
    expect(log.map((e) => e.principalId)).toEqual([
      '',
      'agent-1',
      'agent-1',
      'mallory',
      ''
    ])
    expect(log.every((e) => e.ref === 'alpha-key')).toBe(true)
    // Timestamps are non-decreasing in insertion order.
    const stamps = log.map((e) => Number(e.ts.split('-')[1]))
    expect(stamps).toEqual([...stamps].sort((a, b) => a - b))
    expect(JSON.stringify(log)).not.toContain(SECRET)
  })

  it('returns a copy that cannot mutate the stored log', () => {
    const proxy = new CredentialProxy()
    registerAlpha(proxy)
    const copy = proxy.auditLog()
    copy.pop()
    copy.push({
      ts: 'forged',
      principalId: 'mallory',
      ref: 'alpha-key',
      action: 'inject'
    })
    expect(proxy.auditLog()).toHaveLength(1)
    expect(Object.isFrozen(proxy.auditLog()[0])).toBe(true)
  })

  it('caps the stored log at 500 entries, dropping the oldest', () => {
    const proxy = new CredentialProxy()
    for (let i = 1; i <= 505; i += 1) {
      proxy.register({
        ref: `ref-${i}`,
        label: `Credential ${i}`,
        headerName: 'Authorization',
        scopes: ['agent-1'],
        secretValue: SECRET
      })
    }
    const log = proxy.auditLog()
    expect(log).toHaveLength(500)
    expect(log[0]!.ref).toBe('ref-6')
    expect(log.at(-1)!.ref).toBe('ref-505')
    expect(log.every((e) => e.action === 'register')).toBe(true)
  })
})

describe('Credential Proxy host binding (fetch door)', () => {
  function registerBound(proxy: CredentialProxy, allowedHosts?: string[]): CredentialRefView {
    return proxy.register({
      ref: 'bound-key',
      label: 'Bound credential',
      headerName: 'Authorization',
      scopes: ['agent-1'],
      ...(allowedHosts ? { allowedHosts } : {}),
      secretValue: SECRET
    })
  }

  it('matches exact hosts and *.suffix subdomains only', () => {
    expect(credentialHostAllowed(['api.example.com'], 'api.example.com')).toBe(true)
    expect(credentialHostAllowed(['api.example.com'], 'other.example.com')).toBe(false)
    expect(credentialHostAllowed(['*.example.com'], 'a.example.com')).toBe(true)
    expect(credentialHostAllowed(['*.example.com'], 'example.com')).toBe(false)
    expect(credentialHostAllowed(['*.example.com'], 'evil-example.com')).toBe(false)
    expect(credentialHostAllowed([], 'api.example.com')).toBe(false)
  })

  it('rejects malformed allowed-host entries at registration', () => {
    const proxy = new CredentialProxy({ now: tickingNow() })
    expect(() =>
      proxy.register({
        ref: 'bad-host',
        label: 'Bad',
        headerName: 'Authorization',
        scopes: ['agent-1'],
        allowedHosts: ['https://api.example.com/path'],
        secretValue: SECRET
      })
    ).toThrow(CredentialProxyError)
    expect(() =>
      proxy.register({
        ref: 'bad-host-2',
        label: 'Bad',
        headerName: 'Authorization',
        scopes: ['agent-1'],
        allowedHosts: ['*'],
        secretValue: SECRET
      })
    ).toThrow(CredentialProxyError)
  })

  it('refuses fetch for a credential with no host binding', async () => {
    const proxy = new CredentialProxy({ now: tickingNow() })
    registerBound(proxy)
    await expect(
      proxy.assertFetchAllowed('agent-1', 'bound-key', 'https://93.184.216.34/')
    ).rejects.toThrow(/not bound to any host/)
  })

  it('refuses hosts outside the binding, credentials in URL, and non-http(s)', async () => {
    const proxy = new CredentialProxy({ now: tickingNow() })
    registerBound(proxy, ['api.example.com', '93.184.216.34'])
    await expect(
      proxy.assertFetchAllowed('agent-1', 'bound-key', 'https://other.example.net/')
    ).rejects.toThrow(/not in the credential's allowed hosts/)
    await expect(
      proxy.assertFetchAllowed('agent-1', 'bound-key', 'https://user:pass@api.example.com/')
    ).rejects.toThrow(/embedded credentials/)
    await expect(
      proxy.assertFetchAllowed('agent-1', 'bound-key', 'ftp://api.example.com/x')
    ).rejects.toThrow(/only http/)
  })

  it('blocks loopback/metadata targets even when a host entry would match', async () => {
    const proxy = new CredentialProxy({ now: tickingNow() })
    // Registration accepts the shape; the egress guard refuses the target.
    registerBound(proxy, ['169.254.169.254'])
    await expect(
      proxy.assertFetchAllowed('agent-1', 'bound-key', 'http://169.254.169.254/latest/meta-data/')
    ).rejects.toThrow(CredentialProxyError)
  })

  it('allows a bound public literal-IP target and denies out-of-scope principals', async () => {
    const proxy = new CredentialProxy({ now: tickingNow() })
    registerBound(proxy, ['93.184.216.34'])
    const url = await proxy.assertFetchAllowed('agent-1', 'bound-key', 'https://93.184.216.34/path')
    expect(url.hostname).toBe('93.184.216.34')
    await expect(
      proxy.assertFetchAllowed('agent-2', 'bound-key', 'https://93.184.216.34/')
    ).rejects.toThrow(CredentialScopeError)
    const audit = proxy.auditLog()
    expect(audit.some((e) => e.action === 'deny')).toBe(true)
    expect(JSON.stringify(audit)).not.toContain(SECRET)
  })
})
