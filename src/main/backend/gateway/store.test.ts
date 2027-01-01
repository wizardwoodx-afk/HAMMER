import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { emptyState, GatewayStore } from './store'

/**
 * Regression: a corrupt gateway state file used to be silently replaced by
 * the empty state and then overwritten on the next save, losing channel
 * tokens, bindings and Cowork sessions. The store now quarantines the bytes
 * and writes atomically.
 */

let root = ''
let file = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'selfimpulse-gateway-store-'))
  mkdirSync(join(root, 'gateway'), { recursive: true })
  file = join(root, 'gateway', 'state.json')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('gateway store durability', () => {
  it('quarantines corrupt JSON instead of overwriting it', () => {
    writeFileSync(file, '{"agents":[{"id":"main"', 'utf8')
    const store = new GatewayStore(file)
    expect(store.get()).toEqual(emptyState())

    const quarantined = readdirSync(join(root, 'gateway')).filter((name) => name.includes('.corrupt-'))
    expect(quarantined).toHaveLength(1)
    expect(readFileSync(join(root, 'gateway', quarantined[0]!), 'utf8')).toContain('"main"')

    store.patch({ agents: [] })
    expect(readFileSync(join(root, 'gateway', quarantined[0]!), 'utf8')).toContain('"main"')
  })

  it('quarantines a file whose collections have the wrong shape', () => {
    writeFileSync(file, JSON.stringify({ ...emptyState(), agents: null }), 'utf8')
    const store = new GatewayStore(file)
    expect(store.get().agents).toEqual([])
    expect(readdirSync(join(root, 'gateway')).some((name) => name.includes('.corrupt-'))).toBe(true)
  })

  it('round-trips state through the atomic writer', () => {
    const first = new GatewayStore(file)
    first.upsertAgent({ id: 'main', name: 'SelfImpulse', enabled: true, createdAt: 1 })
    first.setChannelConfig('chan_1', { pluginId: 'telegram' })

    const second = new GatewayStore(file)
    expect(second.get().agents.map((agent) => agent.id)).toEqual(['main'])
    expect(second.get().channelConfig.chan_1).toEqual({ pluginId: 'telegram' })
  })

  it('still migrates the legacy autopilotSessions key', () => {
    writeFileSync(
      file,
      JSON.stringify({ ...emptyState(), coworkSessions: undefined, autopilotSessions: { k: { sessionKey: 'k' } } }),
      'utf8'
    )
    const store = new GatewayStore(file)
    expect(store.get().coworkSessions).toEqual({ k: { sessionKey: 'k' } })
    expect((store.get() as unknown as Record<string, unknown>).autopilotSessions).toBeUndefined()
  })

  it('starts empty when the file does not exist yet', () => {
    const store = new GatewayStore(file)
    expect(store.get()).toEqual(emptyState())
    expect(existsSync(file)).toBe(false)
  })
})
