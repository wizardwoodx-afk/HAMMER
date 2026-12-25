/**
 * The app provider the Home engine boots on.
 *
 * Resolution mirrors the two existing consumers of the same settings, so the
 * engine spends the same key as the main agent:
 * - `resolveEngineProvider` in `agent/runtime.ts` (default provider, stored
 *   key, task-or-default model, then `resolveConfig`);
 * - `initSelfImpulseEngine` in `selfimpulse/bridge/facade.ts` (provider
 *   record + secret + model, no key when the provider is a local compatible
 *   endpoint).
 *
 * A missing provider, disabled provider, missing key (except local compatible
 * endpoints, which legitimately run keyless) or missing model resolves to
 * `null` - the caller then keeps the honest "not booted" message instead of
 * booting a fake that would answer from a script.
 */

import { resolveConfig } from '../backend/provider'
import { store } from '../store'

export interface CoThinkModelBinding {
  /** Resolved provider id (may be a built-in when the stored one has no endpoint). */
  readonly providerId: string
  /** Display name from the stored provider record; never a secret. */
  readonly name: string
  /** Endpoint the provider client will reach. */
  readonly baseUrl: string
  /** Wire family of the configured provider. */
  readonly kind: 'anthropic' | 'openai'
  /** The credential itself - held by the provider client, never logged. */
  readonly apiKey: string
  readonly model: string
}

/**
 * Reads the current provider settings from the store. Never throws: an
 * uninitialized or unreadable store is the same as "nothing configured".
 */
export function resolveCoThinkModelBinding(): CoThinkModelBinding | null {
  let settings: ReturnType<typeof store.getPublicSettings>
  try {
    settings = store.getPublicSettings()
  } catch {
    return null
  }
  const providerId = settings.defaultProviderId
  if (!providerId) return null
  const stored = store.getProvider(providerId)
  if (!stored || !stored.enabled) return null
  const apiKey = store.getProviderSecret(providerId) ?? ''
  if (!apiKey && stored.kind !== 'compatible') return null
  const model = settings.defaultModel || stored.models[0] || ''
  if (!model) return null
  const config = resolveConfig({ providerId, baseUrl: stored.baseUrl, apiKey, model })
  if (!config.baseUrl) return null
  return {
    providerId: config.providerId,
    name: stored.name,
    baseUrl: config.baseUrl,
    kind: stored.kind === 'anthropic' ? 'anthropic' : 'openai',
    apiKey: config.apiKey,
    model: config.model
  }
}
