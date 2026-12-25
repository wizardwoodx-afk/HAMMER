import { engineSupervisor, type EngineStatus } from './supervisor'
import { toolBridge } from './bridge'
import { buildEngineConfig } from './config'
import type { EngineClient } from './client'
import { store, openSecret } from '../store'
import { NODE_RUNTIME_UNAVAILABLE, resolveNodeRuntime } from '../nodeRuntime'
import type { PermissionMode } from '@shared/types'

export interface PreparedEngine {
  client: EngineClient
  providerId: string
  model: string
}

export class EngineUnavailable extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EngineUnavailable'
  }
}

/**
 * Starts (or reuses) the execution engine with the current settings and hands
 * back a client. Keys are decrypted here and passed through the child's
 * environment; the generated config only references them as `{env:...}`.
 */
export async function prepareEngine(input: {
  providerId?: string
  model?: string
  permissionMode: PermissionMode
}): Promise<PreparedEngine> {
  const settings = store.getPublicSettings()
  const chosenId = input.providerId || settings.defaultProviderId
  const stored = chosenId ? store.getProvider(chosenId) : undefined
  if (!chosenId || !stored) throw new EngineUnavailable('Connect an AI provider in Settings to get started.')
  if (!stored.enabled) throw new EngineUnavailable(`The provider “${stored.name}” is disabled.`)
  const apiKey = openSecret(stored.secret)
  if (!apiKey) throw new EngineUnavailable(`The provider “${stored.name}” has no key saved.`)
  if (stored.kind !== 'anthropic' && !stored.baseUrl) {
    throw new EngineUnavailable(`The provider “${stored.name}” needs a base URL before the engine can use it.`)
  }
  const model = input.model || settings.defaultModel || stored.models[0]
  if (!model) throw new EngineUnavailable(`The provider “${stored.name}” has no model to run.`)

  const bridge = await toolBridge.start()
  /* The engine spawns this bridge command itself, so the runner must be a real
     Node binary: the packaged Electron binary can no longer act as one
     (RunAsNode is disabled), and the engine has no utilityProcess to reach for. */
  const runtime = resolveNodeRuntime()
  if (!runtime) throw new EngineUnavailable(NODE_RUNTIME_UNAVAILABLE)
  const built = buildEngineConfig({
    providers: settings.providers.map((provider) => {
      const secret = openSecret(store.getProvider(provider.id)?.secret)
      return {
        id: provider.id,
        name: provider.name,
        kind: provider.kind,
        baseUrl: provider.baseUrl,
        models: provider.models,
        apiKey: secret,
        enabled: provider.enabled
      }
    }),
    bridge: {
      command: [runtime.command, engineSupervisor.bridgeScript()],
      environment: {
        ...runtime.env,
        SI_ENGINE_PIPE: bridge.pipePath,
        SI_ENGINE_TOKEN: bridge.token
      }
    },
    permissionMode: input.permissionMode,
    model: { providerId: chosenId, model }
  })

  const client = await engineSupervisor.start({
    config: built.config,
    env: built.env,
    providerCount: settings.providers.filter((provider) => provider.enabled).length
  })
  return { client, providerId: chosenId, model }
}

export function engineStatus(): EngineStatus {
  return engineSupervisor.status()
}

export async function stopEngine(): Promise<void> {
  await engineSupervisor.stop()
  await toolBridge.stop()
}
