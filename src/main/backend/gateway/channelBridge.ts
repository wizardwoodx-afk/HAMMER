/**
 * The seam between a gateway channel PLUGIN and an engine channel ADAPTER.
 *
 * A plugin describes itself with a manifest, needs credentials before it can do
 * anything, and reports an extended status. The engine speaks adapters: something
 * it can `send` to, subscribe for inbound messages, and ask for a narrow
 * `ChannelStatus`. Registering a plugin where an adapter is expected is what made
 * the messaging channels unreachable — anything iterating the engine's channels
 * received a registry instead of an adapter — so each plugin now comes through
 * here, explicitly, one bridge per channel.
 */

import type { ChannelAdapter, ChannelStatus, InboundMessage } from "./types"
import type { ChannelPlugin, ChannelPluginRegistry } from "./plugins"

/** Wrap an already-configured plugin as an adapter the engine can register. */
export function toChannelAdapter(plugin: ChannelPlugin): ChannelAdapter {
  return {
    id: plugin.manifest.id,
    name: plugin.manifest.name,
    requiresAuth: plugin.manifest.requiresAuth,
    supportsInbound: plugin.manifest.capabilities.inbound,
    connect: () => plugin.connect(),
    disconnect: () => plugin.disconnect(),
    send: (message) => plugin.send(message),
    status: async (): Promise<ChannelStatus> => {
      const state = await plugin.status()
      // The adapter contract is the narrower shape: the plugin's own extras
      // (pluginId, state, unreadCount) stay with the plugin.
      //
      // `AutopilotChannelStatus` re-declares `accounts` on top of `ChannelStatus`
      // (one names accounts with `name`, the other with `label`), so an
      // intersection gives the compiler only the narrower element type. Reading
      // both spellings keeps the account label a human can recognise.
      const accounts = (state as { accounts?: { id: string; linked: boolean; name?: string; label?: string }[] })
        .accounts
      return {
        id: state.id,
        name: state.name,
        connected: state.connected,
        linkState: state.linkState,
        detail: state.detail ?? state.error,
        accounts: (accounts ?? []).map((account) => ({
          id: account.id,
          linked: account.linked,
          label: account.label ?? account.name ?? account.id
        }))
      }
    },
    onMessage: (handler: (message: InboundMessage) => void) => plugin.onInbound(handler)
  }
}

export interface BridgeFailures {
  id: string
  reason: string
}

/**
 * Start every channel the user configured. A channel that cannot start — bad
 * credentials, an id with no plugin behind it — is returned as a failure with
 * its reason rather than thrown, because one unconfigured platform must not
 * take the engine's whole channel layer down.
 */
export async function bridgeChannelPlugins(
  registry: ChannelPluginRegistry,
  configs: Record<string, Record<string, unknown>>
): Promise<{ adapters: ChannelAdapter[]; failed: BridgeFailures[] }> {
  const adapters: ChannelAdapter[] = []
  const failed: BridgeFailures[] = []

  for (const [id, config] of Object.entries(configs)) {
    try {
      const plugin = await registry.createInstance(id, config)
      adapters.push(toChannelAdapter(plugin))
    } catch (caught) {
      failed.push({ id, reason: caught instanceof Error ? caught.message : String(caught) })
    }
  }

  return { adapters, failed }
}
