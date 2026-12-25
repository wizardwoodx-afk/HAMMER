import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SelfImpulseCoworkEngine } from './cowork-engine'

/**
 * Cowork's scheduled automations had never run in production.
 *
 * The engine's cron tick was started inside `server.listen(...)`'s callback,
 * so it only began if something opened the HTTP surface — and nothing ever
 * called `start()`. `initialize()` was a log line. The result was an
 * automation feature that accepted jobs, listed them back, and never fired.
 *
 * These tests pin the corrected lifecycle: initializing the engine is enough
 * to make a due job run, and the turn runner the host supplies is the one
 * that gets called instead of the built-in no-op.
 */
describe('the Cowork engine lifecycle', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cowork-lifecycle-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const config = (runTurn: (input: { sessionKey: string; text: string; history: never[] }) => Promise<string>) =>
    ({
      workspace: dir,
      allowShell: false,
      provider: { id: 'p', kind: 'openai' as const, baseUrl: null, apiKey: 'k', model: 'm' },
      mode: 'cowork' as const,
      runTurn
    }) as never

  it('runs a due automation from initialize() alone, without opening the HTTP surface', async () => {
    const turns: string[] = []
    const engine = new SelfImpulseCoworkEngine({ storeFile: join(dir, 'gateway.json') })

    const job = engine.upsertAutomation({ prompt: 'compile the overnight report' })

    await engine.initialize(
      config(async ({ text }) => {
        turns.push(text)
        return 'report compiled'
      })
    )

    // Force the job due after initializing: initialize() reschedules, so a
    // past nextRunAt set before it would simply be recomputed to the future.
    engine.store.setAutomations(
      engine.store.get().automations.map((j) => ({ ...j, nextRunAt: Date.now() - 1000 }))
    )

    const due = await engine.tick()

    expect(due).toHaveLength(1)
    expect(turns).toEqual(['compile the overnight report'])
    const after = engine.store.get().automations.find((j) => j.id === job.id)
    expect(after?.lastStatus).toBe('ok')
  })

  it('does not run an automation that is not yet due', async () => {
    const turns: string[] = []
    const engine = new SelfImpulseCoworkEngine({ storeFile: join(dir, 'gateway2.json') })
    engine.upsertAutomation({ prompt: 'later' })
    engine.store.setAutomations(
      engine.store.get().automations.map((j) => ({ ...j, nextRunAt: Date.now() + 600_000 }))
    )

    await engine.initialize(
      config(async ({ text }) => {
        turns.push(text)
        return 'no'
      })
    )

    expect(await engine.tick()).toHaveLength(0)
    expect(turns).toEqual([])
  })

  it('refuses to open the HTTP surface without a token, rather than starting it open', async () => {
    const engine = new SelfImpulseCoworkEngine({ storeFile: join(dir, 'gateway3.json') })
    await expect(engine.start()).rejects.toThrow(/no gateway token/i)
  })

  it('starts a configured channel, routes its inbound message to the agent and replies on the same channel', async () => {
    // The gateway ships nine channel plugins, but nothing turned them into the
    // adapters the engine speaks: a configured platform was never reachable, so
    // no message from outside the app could ever reach the agent. This pins that
    // seam from the outside — start, receive, answer back through the same one.
    const turns: string[] = []
    const outbound: { channel: string; text: string }[] = []
    let inbound: ((message: { channel: string; text: string }) => void) | null = null

    const plugin = {
      manifest: {
        id: 'discord',
        name: 'Discord',
        requiresAuth: true,
        capabilities: { inbound: true, outbound: true }
      },
      initialize: async () => {},
      connect: async () => {},
      disconnect: async () => {},
      send: async (message: { channel: string; text: string }) => {
        outbound.push({ channel: message.channel, text: message.text })
      },
      status: async () => ({ id: 'discord', name: 'Discord', connected: true, linkState: 'linked', accounts: [] }),
      onInbound: (handler: (message: { channel: string; text: string }) => void) => {
        inbound = handler
      }
    }

    const engine = new SelfImpulseCoworkEngine({ storeFile: join(dir, 'gateway4.json') })
    engine.pluginRegistry.createInstance = async () => plugin as never
    engine.store.setChannelConfig('discord', { token: 'x' })

    await engine.initialize(
      config(async ({ text }) => {
        turns.push(text)
        return 'the agent answered'
      })
    )

    expect(inbound, 'a configured channel must be listening').not.toBeNull()
    inbound!({
      channel: 'discord',
      text: 'fix the ledger',
      messageId: 'm1',
      accountId: 'acct-1',
      peer: { id: 'user-1' },
      receivedAt: Date.now()
    } as never)

    await vi.waitFor(() => expect(outbound).toHaveLength(1))
    expect(turns).toEqual(['fix the ledger'])
    expect(outbound[0].text).toBe('the agent answered')
    expect(outbound[0].channel).toBe('discord')
  })

  it('connects one platform on demand and drops it again without touching the others', async () => {
    const engine = new SelfImpulseCoworkEngine({ storeFile: join(dir, 'gateway5.json') })
    const plugin = {
      manifest: {
        id: 'slack',
        name: 'Slack',
        requiresAuth: true,
        capabilities: { inbound: true, outbound: true }
      },
      initialize: async () => {},
      connect: async () => {},
      disconnect: async () => {},
      send: async () => {},
      status: async () => ({ id: 'slack', name: 'Slack', connected: true, linkState: 'linked', accounts: [] }),
      onInbound: () => {},
      destroy: async () => {}
    }
    engine.pluginRegistry.createInstance = async () => plugin as never
    engine.pluginRegistry.removeInstance = async () => {}

    const result = await engine.configureChannel('slack', { token: 'x' })
    expect(result).toEqual({ ok: true, adapter: expect.objectContaining({ id: 'slack' }) })
    expect(engine.store.get().channelConfig.slack).toEqual({ token: 'x' })
    expect(engine.channels.get('slack'), 'the connected platform must be reachable').toBeDefined()

    await engine.disconnectChannel('slack')
    expect(engine.channels.get('slack')).toBeUndefined()
    // The configuration survives: disconnecting is not forgetting the credentials.
    expect(engine.store.get().channelConfig.slack).toEqual({ token: 'x' })
  })

  it('reports the reason a platform refused to start instead of failing silently', async () => {
    const engine = new SelfImpulseCoworkEngine({ storeFile: join(dir, 'gateway6.json') })
    engine.pluginRegistry.createInstance = async () => {
      throw new Error('Invalid config for telegram: botToken is required')
    }

    const result = await engine.configureChannel('telegram', {})
    expect(result).toEqual({ ok: false, reason: 'Invalid config for telegram: botToken is required' })
    expect(await engine.channelStatus()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'telegram', connected: false, detail: 'Invalid config for telegram: botToken is required' })
      ])
    )
  })
})
