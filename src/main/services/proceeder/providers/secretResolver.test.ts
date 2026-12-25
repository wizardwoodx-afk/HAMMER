import { describe, expect, it } from 'vitest'
import {
  PROCEEDER_CREDENTIAL_PRINCIPAL,
  createProceederSecretResolver,
  parseCredentialRef,
  type CredentialProxyPort
} from './secretResolver'
import { CredentialProxy } from '../../credentialProxy'

function fakeProxy(
  values: Record<string, string>,
  scopes: Record<string, string[]> = {}
): CredentialProxyPort & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    has: (ref) => Object.prototype.hasOwnProperty.call(values, ref),
    injectEnv: (principalId, env) => {
      const out: Record<string, string> = { ...env }
      for (const [key, value] of Object.entries(env)) {
        const ref = String(value).replace(/^cred:\/\//, '')
        calls.push(`${principalId}:${ref}`)
        if (!Object.prototype.hasOwnProperty.call(values, ref)) {
          throw new Error(`no credential registered as "${ref}"`)
        }
        if (!(scopes[ref] ?? [PROCEEDER_CREDENTIAL_PRINCIPAL]).includes(principalId)) {
          throw new Error(`principal "${principalId}" is not in scope for "${ref}"`)
        }
        out[key] = values[ref]!
      }
      return out
    }
  }
}

describe('parseCredentialRef', () => {
  it('accepts only an exact cred:// placeholder', () => {
    expect(parseCredentialRef('cred://openai-prod')).toBe('openai-prod')
    expect(parseCredentialRef('cred://A_b-1')).toBe('A_b-1')
    expect(parseCredentialRef('Bearer cred://openai-prod')).toBeNull()
    expect(parseCredentialRef('cred://a')).toBeNull()
    expect(parseCredentialRef('cred://bad ref')).toBeNull()
    expect(parseCredentialRef(undefined)).toBeNull()
  })
})

describe('createProceederSecretResolver', () => {
  it('falls back to the plain environment value', async () => {
    const resolver = createProceederSecretResolver({ env: { OPENAI_API_KEY: 'sk-env' } })
    await expect(resolver.resolve('OPENAI_API_KEY')).resolves.toBe('sk-env')
    await expect(resolver.resolve('MISSING_KEY')).resolves.toBeNull()
    await expect(resolver.resolve('   ')).resolves.toBeNull()
  })

  it('injects a credential named directly as cred://<ref>', async () => {
    const proxy = fakeProxy({ 'openai-prod': 'sk-proxied' })
    const resolver = createProceederSecretResolver({
      credentialProxy: proxy,
      env: { OPENAI_API_KEY: 'sk-env-should-not-win' }
    })
    await expect(resolver.resolve('cred://openai-prod')).resolves.toBe('sk-proxied')
    expect(proxy.calls).toEqual(['proceeder:openai-prod'])
  })

  it('injects an environment value that is a cred:// placeholder', async () => {
    const resolver = createProceederSecretResolver({
      credentialProxy: fakeProxy({ 'openai-prod': 'sk-proxied' }),
      env: { OPENAI_API_KEY: 'cred://openai-prod' }
    })
    await expect(resolver.resolve('OPENAI_API_KEY')).resolves.toBe('sk-proxied')
  })

  it('injects a bare name the proxy has registered as a ref', async () => {
    const resolver = createProceederSecretResolver({
      credentialProxy: fakeProxy({ OPENAI_API_KEY: 'sk-registered' }),
      env: { OPENAI_API_KEY: 'sk-env' }
    })
    await expect(resolver.resolve('OPENAI_API_KEY')).resolves.toBe('sk-registered')
  })

  it('fails closed for a cred:// reference without a proxy', async () => {
    const resolver = createProceederSecretResolver({ env: { OPENAI_API_KEY: 'sk-env' } })
    await expect(resolver.resolve('cred://openai-prod')).rejects.toMatchObject({
      code: 'proceeder/secret-unavailable'
    })
    const envPlaceholder = createProceederSecretResolver({
      env: { OPENAI_API_KEY: 'cred://openai-prod' }
    })
    await expect(envPlaceholder.resolve('OPENAI_API_KEY')).rejects.toMatchObject({
      code: 'proceeder/secret-unavailable'
    })
  })

  it('never falls back to env when the proxy refuses a registered ref', async () => {
    const resolver = createProceederSecretResolver({
      credentialProxy: fakeProxy({ 'openai-prod': 'sk-proxied' }, { 'openai-prod': ['someone-else'] }),
      env: { OPENAI_API_KEY: 'sk-env' }
    })
    const error = await resolver.resolve('cred://openai-prod').then(
      () => null,
      (caught: unknown) => caught as Error & { code?: string }
    )
    expect(error).toMatchObject({ code: 'proceeder/secret-unavailable' })
    expect(error?.message).not.toContain('sk-proxied')
    expect(error?.message).not.toContain('sk-env')
  })

  it('honours a custom principal', async () => {
    const proxy = fakeProxy({ 'openai-prod': 'sk-proxied' }, { 'openai-prod': ['agent-7'] })
    const resolver = createProceederSecretResolver({ credentialProxy: proxy, principalId: 'agent-7' })
    await expect(resolver.resolve('cred://openai-prod')).resolves.toBe('sk-proxied')
  })

  it('resolves cred:// placeholders through a real Credential Proxy', async () => {
    const proxy = new CredentialProxy()
    proxy.register({
      ref: 'openai-prod',
      label: 'OpenAI production',
      headerName: 'authorization',
      scopes: [PROCEEDER_CREDENTIAL_PRINCIPAL],
      secretValue: 'sk-live-xyz'
    })
    const resolver = createProceederSecretResolver({
      credentialProxy: proxy,
      env: { OPENAI_API_KEY: 'cred://openai-prod' }
    })
    await expect(resolver.resolve('OPENAI_API_KEY')).resolves.toBe('sk-live-xyz')
    await expect(resolver.resolve('cred://openai-prod')).resolves.toBe('sk-live-xyz')
    // The proxy audit records injections by ref only, never the value.
    expect(JSON.stringify(proxy.auditLog())).not.toContain('sk-live-xyz')
  })
})
