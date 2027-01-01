import { describe, expect, it, vi } from 'vitest'
import { bridgeChannelPlugins, toChannelAdapter } from './channelBridge'
import { ChannelPluginRegistry, type ChannelPlugin } from './plugins'
import type { AutopilotChannelStatus, InboundMessage, OutboundMessage } from './types'

interface FakeChannel {
  plugin: ChannelPlugin
  sent: OutboundMessage[]
  emit: (message: InboundMessage) => void
}

function fakeChannel(id: string): FakeChannel {
  const sent: OutboundMessage[] = []
  const handlers: ((m: InboundMessage) => void)[] = []

  const plugin = {
    manifest: {
      id,
      name: `Fake ${id}`,
      description: '',
      icon: 'plug',
      fields: [],
      requiresAuth: true,
      category: 'messaging',
      capabilities: {
        inbound: true,
        outbound: true,
        media: false,
        threads: false,
        reactions: false,
        editing: false,
        deletion: false
      }
    },
    initialize: vi.fn(async () => {}),
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    send: async (message: OutboundMessage) => {
      sent.push(message)
    },
    status: async (): Promise<AutopilotChannelStatus> => ({
      id,
      name: `Fake ${id}`,
      connected: true,
      linkState: 'linked',
      accounts: [{ id: 'acct-1', name: 'Primary', linked: true }],
      pluginId: id,
      state: 'connected',
      error: 'a plugin-only field the adapter contract must not carry'
    }),
    onInbound: (handler: (m: InboundMessage) => void) => {
      handlers.push(handler)
    },
    validateConfig: () => ({ valid: true, errors: [] }),
    getDefaultConfig: () => ({}),
    destroy: vi.fn(async () => {})
  } as unknown as ChannelPlugin

  return { plugin, sent, emit: (message) => handlers.forEach((h) => h(message)) }
}

describe('channel plugin -> engine adapter bridge', () => {
  it('maps the manifest onto the adapter contract', () => {
    const adapter = toChannelAdapter(fakeChannel('discord').plugin)
    expect(adapter.id).toBe('discord')
    expect(adapter.name).toBe('Fake discord')
    expect(adapter.requiresAuth).toBe(true)
    expect(adapter.supportsInbound).toBe(true)
  })

  it('carries traffic both ways through the adapter', async () => {
    const { plugin, sent, emit } = fakeChannel('slack')
    const adapter = toChannelAdapter(plugin)
    const received: InboundMessage[] = []

    adapter.onMessage?.((message) => received.push(message))
    emit({ messageId: 'm1', channel: 'slack', accountId: 'a1', peer: {}, text: 'hello' } as unknown as InboundMessage)
    expect(received.map((m) => m.text)).toEqual(['hello'])

    await adapter.send({ channel: 'slack', accountId: 'a1', text: 'reply' })
    expect(sent.map((m) => m.text)).toEqual(['reply'])

    await adapter.connect?.()
    await adapter.disconnect?.()
    expect(plugin.connect).toHaveBeenCalledTimes(1)
    expect(plugin.disconnect).toHaveBeenCalledTimes(1)
  })

  it('narrows the plugin status to the adapter shape', async () => {
    const status = await toChannelAdapter(fakeChannel('telegram').plugin).status?.()
    expect(status).toEqual({
      id: 'telegram',
      name: 'Fake telegram',
      connected: true,
      linkState: 'linked',
      detail: 'a plugin-only field the adapter contract must not carry',
      accounts: [{ id: 'acct-1', linked: true, label: 'Primary' }]
    })
  })

  it('records a channel that cannot start instead of failing the whole layer', async () => {
    const registry = {
      createInstance: async (id: string) => {
        if (id !== 'discord') throw new Error(`Invalid config for ${id}: token is required`)
        return fakeChannel('discord').plugin
      }
    } as unknown as ChannelPluginRegistry

    const { adapters, failed } = await bridgeChannelPlugins(registry, { discord: { token: 'x' }, slack: {} })

    expect(adapters.map((a) => a.id)).toEqual(['discord'])
    expect(failed).toEqual([{ id: 'slack', reason: 'Invalid config for slack: token is required' }])
  })
})

describe('channel plugin registry lifecycle', () => {
  it('tears the previous instance down before reconnecting, and again on shutdown', async () => {
    const registry = new ChannelPluginRegistry()
    const channel = fakeChannel('discord').plugin
    registry.register(channel)

    await registry.createInstance('discord', { token: 'x' })
    await registry.createInstance('discord', { token: 'x' })

    expect(channel.connect).toHaveBeenCalledTimes(2)
    expect(channel.disconnect).toHaveBeenCalledTimes(1)
    expect(channel.destroy).toHaveBeenCalledTimes(1)

    await registry.removeAllInstances()
    expect(channel.disconnect).toHaveBeenCalledTimes(2)
    expect(channel.destroy).toHaveBeenCalledTimes(2)
    expect(registry.getInstance('discord')).toBeUndefined()
  })
})
