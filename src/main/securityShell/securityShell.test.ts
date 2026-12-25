import { describe, expect, it, vi } from 'vitest'
import { ManualClock } from '../security/clock'
import {
  SecurityShell,
  passwordLockedService,
  vaultService,
  type SecretStoreLike,
  type UnlockableService
} from './securityShell'
import { SecurityShellError } from './errors'
import type { LockTimerHost } from './appLock'

class SilentTimer implements LockTimerHost {
  setInterval(): unknown {
    return { unref: () => undefined }
  }
  clearInterval(): void {
    // nothing to clear
  }
}

function fakeVault(): SecretStoreLike {
  const entries = new Map<string, string>()
  return {
    init: vi.fn(async () => undefined),
    get: async (key) => entries.get(key) ?? null,
    set: async (key, secret) => {
      entries.set(key, secret)
    },
    delete: async (key) => entries.delete(key),
    has: async (key) => entries.has(key),
    list: async () => [...entries.keys()].map((key) => ({ key, updatedAt: '2026-01-01T00:00:00.000Z' })),
    status: () => ({ unlocked: true, entries: entries.size, backend: 'test' })
  }
}

interface FakeServiceLog {
  readonly calls: string[]
  readonly service: UnlockableService
}

function fakeService(
  name: string,
  options: { failUnlock?: boolean; failLock?: boolean; lockCapability?: 'full' | 'gate-only' } = {},
  log: string[] = []
): FakeServiceLog {
  const calls = log
  return {
    calls,
    service: {
      name,
      ...(options.lockCapability === undefined ? {} : { lockCapability: options.lockCapability }),
      unlock: vi.fn(async () => {
        calls.push(`unlock:${name}`)
        if (options.failUnlock) throw new Error(`${name} refused`)
      }),
      lock: vi.fn(async () => {
        calls.push(`lock:${name}`)
        if (options.failLock) throw new Error(`${name} lock failed`)
      })
    }
  }
}

function shell(options: {
  services?: readonly UnlockableService[]
  vault?: SecretStoreLike
  idleTimeoutMs?: number
  auditLimit?: number
  minPassphraseLength?: number
  clock?: ManualClock
} = {}): SecurityShell {
  return new SecurityShell({
    ...options,
    clock: options.clock ?? new ManualClock(1_000),
    timer: new SilentTimer()
  })
}

function expectKind(error: unknown, kind: string): void {
  expect(error).toBeInstanceOf(SecurityShellError)
  expect((error as SecurityShellError).kind).toBe(kind)
}

describe('SecurityShell unlock/lock lifecycle', () => {
  it('starts locked at startup with no services open', () => {
    const status = shell().status()
    expect(status).toMatchObject({ locked: true, lockedReason: 'startup', auditHead: 0 })
  })

  it('opens every service in order and records one unlock event', async () => {
    const a = fakeService('a')
    const b = fakeService('b')
    const s = shell({ services: [a.service, b.service] })

    const at = await s.unlock('correct horse battery')
    expect(at).toBe(1_000)
    expect(a.calls).toEqual(['unlock:a'])
    expect(b.calls).toEqual(['unlock:b'])
    expect(s.isUnlocked).toBe(true)
    expect(s.status()).toMatchObject({
      locked: false,
      lockedReason: null,
      services: [
        { name: 'a', unlocked: true, lockCapability: 'full' },
        { name: 'b', unlocked: true, lockCapability: 'full' }
      ]
    })
    expect(s.auditTail().events).toEqual([{ seq: 1, at: 1_000, type: 'unlock' }])
  })

  it('refuses a second unlock while unlocked', async () => {
    const s = shell()
    await s.unlock('correct horse battery')
    await expect(s.unlock('correct horse battery')).rejects.toMatchObject({ kind: 'already-unlocked' })
  })

  it('rolls back services opened before a failure and rethrows typed', async () => {
    const a = fakeService('a')
    const b = fakeService('b', { failUnlock: true })
    const c = fakeService('c')
    const s = shell({ services: [a.service, b.service, c.service] })

    try {
      await s.unlock('correct horse battery')
      expect.unreachable('unlock must fail')
    } catch (error) {
      expectKind(error, 'unlock-failed')
      expect((error as SecurityShellError).details).toMatchObject({ service: 'b', rollbackFailures: [] })
    }
    expect(a.calls).toEqual(['unlock:a', 'lock:a'])
    expect(c.calls).toEqual([])
    expect(s.isUnlocked).toBe(false)
    expect(s.auditTail().events[0]?.type).toBe('unlock-failed')
  })

  it('reports a rollback that itself fails without pretending it worked', async () => {
    const a = fakeService('a', { failLock: true })
    const b = fakeService('b', { failUnlock: true })
    const s = shell({ services: [a.service, b.service] })
    await expect(s.unlock('correct horse battery')).rejects.toMatchObject({
      kind: 'unlock-failed',
      details: { service: 'b', rollbackFailures: ['a'] }
    })
    expect(s.isUnlocked).toBe(false)
  })

  it('closes services in reverse unlock order', async () => {
    const order: string[] = []
    const a = fakeService('a', {}, order)
    const b = fakeService('b', {}, order)
    const s = shell({ services: [a.service, b.service] })
    await s.unlock('correct horse battery')
    await s.lock('user')
    expect(order).toEqual(['unlock:a', 'unlock:b', 'lock:b', 'lock:a'])
    expect(s.status()).toMatchObject({ locked: true, lockedReason: 'user' })
  })

  it('stays locked when a service fails to close, and says which one', async () => {
    const a = fakeService('a')
    const b = fakeService('b', { failLock: true })
    const s = shell({ services: [a.service, b.service] })
    await s.unlock('correct horse battery')

    await expect(s.lock('policy')).rejects.toMatchObject({ kind: 'lock-failed', details: { failed: ['b'] } })
    expect(s.isUnlocked).toBe(false)
    expect(a.calls).toContain('lock:a')
    expect(s.auditTail().events.at(-1)).toMatchObject({ type: 'lock-failed', reason: 'policy' })
  })

  it('is idempotent while locked', async () => {
    const a = fakeService('a')
    const s = shell({ services: [a.service] })
    await s.lock('user')
    await s.lock('user')
    expect(a.calls).toEqual([])
    expect(s.auditTail().events).toEqual([])
  })

  it('locks on idle through the controller it owns', async () => {
    const clock = new ManualClock(0)
    const a = fakeService('a')
    const s = shell({ services: [a.service], idleTimeoutMs: 100, clock })
    await s.unlock('correct horse battery')
    clock.advance(100)
    await s.appLock.tickIdle()
    expect(s.isUnlocked).toBe(false)
    expect(a.calls).toEqual(['unlock:a', 'lock:a'])
    expect(s.auditTail().events.at(-1)).toMatchObject({ type: 'lock', reason: 'idle-timeout' })
  })

  it('refuses bad passphrase shapes without touching any service', async () => {
    const a = fakeService('a')
    const s = shell({ services: [a.service] })
    await expect(s.unlock('short')).rejects.toMatchObject({ kind: 'bad-passphrase' })
    await expect(s.unlock('has\0nul inside')).rejects.toMatchObject({ kind: 'bad-passphrase' })
    await expect(s.unlock(undefined as unknown as string)).rejects.toMatchObject({ kind: 'bad-passphrase' })
    await expect(s.unlock('x'.repeat(1025))).rejects.toMatchObject({ kind: 'bad-passphrase' })
    expect(a.calls).toEqual([])
  })

  it('honours a raised minimum length but never one below the floor', async () => {
    const s = shell({ minPassphraseLength: 12 })
    await expect(s.unlock('elevenchars')).rejects.toMatchObject({ kind: 'bad-passphrase' })
    await expect(s.unlock('twelve chars ok')).resolves.toBeTypeOf('number')
    expect(() => shell({ minPassphraseLength: 7 })).toThrow(/minPassphraseLength/)
  })

  it('refuses duplicate service names', () => {
    const a = fakeService('same')
    expect(() => shell({ services: [a.service, fakeService('same').service] })).toThrow(/attached twice/)
  })

  it('refuses an audit limit that is not a positive integer', () => {
    expect(() => shell({ auditLimit: 0 })).toThrow(/auditLimit/)
  })
})

describe('SecurityShell vault access', () => {
  it('routes vault operations only while unlocked', async () => {
    const vault = fakeVault()
    const s = shell({ vault })
    await expect(s.withVault((v) => v.has('k'))).rejects.toMatchObject({ kind: 'locked' })

    await s.unlock('correct horse battery')
    await s.withVault((v) => v.set('provider', 'secret'))
    await expect(s.withVault((v) => v.get('provider'))).resolves.toBe('secret')
    await expect(s.withVault((v) => v.list())).resolves.toEqual([
      { key: 'provider', updatedAt: '2026-01-01T00:00:00.000Z' }
    ])
  })

  it('refuses vault access when no vault is attached', async () => {
    const s = shell()
    await s.unlock('correct horse battery')
    await expect(s.withVault((v) => v.has('k'))).rejects.toMatchObject({ kind: 'service-unavailable' })
  })

  it('adapts the real vault as gate-only until it can drop its key', async () => {
    const vault = fakeVault()
    const service = vaultService(vault)
    expect(service.lockCapability).toBe('gate-only')
    await service.unlock('ignored passphrase')
    expect(vault.init).toHaveBeenCalledTimes(1)
    expect(() => service.lock()).not.toThrow()

    const closable = { ...fakeVault(), lock: vi.fn() }
    const full = vaultService(closable, 'closable')
    expect(full.lockCapability).toBe('full')
    full.lock()
    expect(closable.lock).toHaveBeenCalledTimes(1)
  })

  it('adapts a password-locked store, forwarding the passphrase', async () => {
    const store = { unlock: vi.fn(async () => ({ ok: true })), lock: vi.fn() }
    const service = passwordLockedService(store)
    await service.unlock('vault password')
    expect(store.unlock).toHaveBeenCalledWith('vault password')
    service.lock()
    expect(store.lock).toHaveBeenCalledTimes(1)
  })
})

describe('SecurityShell audit tail', () => {
  it('is sequenced, filterable, bounded and validated', async () => {
    const s = shell({ auditLimit: 2 })
    await s.unlock('correct horse battery')
    await s.lock('user')
    await s.unlock('correct horse battery')
    await s.lock('policy')

    const tail = s.auditTail()
    expect(tail.head).toBe(4)
    expect(tail.events.map((event) => event.seq)).toEqual([3, 4])
    expect(s.auditTail(4).events.map((event) => event.seq)).toEqual([4])
    expect(s.auditTail(0, 1).events.map((event) => event.seq)).toEqual([3])
    expect(() => s.auditTail(-1)).toThrow(/fromSeq/)
    expect(() => s.auditTail(0, 0)).toThrow(/limit/)
  })
})
