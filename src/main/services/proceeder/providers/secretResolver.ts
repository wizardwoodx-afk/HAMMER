/**
 * Proceeder secret resolution over the Credential Proxy.
 *
 * A secret NAME resolves in this order:
 *  1. an exact `cred://<ref>` name is injected through the Credential Proxy
 *     for this service's principal;
 *  2. an environment value that is exactly a `cred://<ref>` placeholder is
 *     injected the same way (the placeholder form agents/tools normally
 *     receive, so a proxied env var resolves without exposing the value);
 *  3. a bare name the proxy has registered as a ref is injected as that ref;
 *  4. otherwise the plain environment value is returned.
 *
 * Fail-closed rules:
 *  - an explicitly referenced credential (`cred://` in the name or the env
 *    value) that is unknown, out of scope, or unresolvable throws a typed
 *    `proceeder/secret-unavailable` error instead of silently falling back
 *    to a different value;
 *  - a registered ref the proxy refuses (scope) also throws, never falling
 *    back to an env var of the same name;
 *  - no error message ever contains the secret value or the proxy's
 *    substituted env object.
 *
 * Values stay in this process: the resolver hands them only to the provider
 * code that asked, and status/journal surfaces never see them.
 */
import { ProceedError, type SecretResolver } from '@shared/proceeder/core'

/**
 * The Credential Proxy surface this resolver needs. Structural so tests (and
 * the real proxy) can be passed without importing the service class.
 */
export interface CredentialProxyPort {
  has(ref: string): boolean
  injectEnv(principalId: string, env: Record<string, string>): Record<string, string>
}

export interface ProceederSecretResolverOptions {
  credentialProxy?: CredentialProxyPort
  /** Principal the proxy scope-checks against. Default `proceeder`. */
  principalId?: string
  /** Environment source; defaults to `process.env`. */
  env?: Record<string, string | undefined>
}

/** Default principal for Proceeder's credential injections. */
export const PROCEEDER_CREDENTIAL_PRINCIPAL = 'proceeder'

/** The ref named by an exact `cred://<ref>` placeholder, else null. */
const CRED_PLACEHOLDER_RE = /^cred:\/\/([a-z0-9][a-z0-9-_]{1,63})$/i

export function parseCredentialRef(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = CRED_PLACEHOLDER_RE.exec(value.trim())
  return match ? match[1]! : null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createProceederSecretResolver(
  options: ProceederSecretResolverOptions = {}
): SecretResolver {
  const env = options.env ?? process.env
  const principalId = options.principalId?.trim() || PROCEEDER_CREDENTIAL_PRINCIPAL
  const proxy = options.credentialProxy

  /** Inject one ref; every failure is a typed error naming the ref only. */
  const inject = (ref: string, via: string): string => {
    if (!proxy) {
      throw new ProceedError(
        'proceeder/secret-unavailable',
        `Secret "${ref}" is a Credential Proxy reference (${via}) but no Credential Proxy is wired into Proceeder.`
      )
    }
    try {
      const injected = proxy.injectEnv(principalId, { PROCEEDER_SECRET: `cred://${ref}` })
      const value = injected?.PROCEEDER_SECRET
      if (typeof value !== 'string' || !value || value === `cred://${ref}`) {
        throw new Error('the proxy returned no value for the placeholder')
      }
      return value
    } catch (error) {
      if (error instanceof ProceedError) throw error
      throw new ProceedError(
        'proceeder/secret-unavailable',
        `Credential Proxy could not resolve "${ref}" for principal "${principalId}": ${errorMessage(error).slice(0, 300)}`
      )
    }
  }

  return {
    async resolve(name: string): Promise<string | null> {
      const key = typeof name === 'string' ? name.trim() : ''
      if (!key) return null

      const directRef = parseCredentialRef(key)
      if (directRef) return inject(directRef, 'named directly')

      const envValue = env[key]
      const envRef = parseCredentialRef(envValue)
      if (envRef) return inject(envRef, `env ${key}`)

      if (proxy?.has(key)) return inject(key, 'registered ref')

      if (typeof envValue === 'string' && envValue.length > 0) return envValue
      return null
    }
  }
}
