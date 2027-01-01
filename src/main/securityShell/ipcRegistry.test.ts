import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ManualClock } from '../security/clock'
import {
  SecurityIpcRegistry,
  callsPerMinute,
  createSecurityIpcRegistry,
  defineChannel,
  limiterForPolicy
} from './ipcRegistry'
import { SecurityShellError } from './errors'

const invokeChannel = defineChannel({
  channel: 'test:echo',
  direction: 'renderer->main',
  request: z.object({ text: z.string().min(1), limit: z.number().int().default(10) }).strict(),
  response: z.object({ text: z.string(), limit: z.number().int() }).strict(),
  rateLimit: { maxPerWindow: 2, windowMs: 1_000 },
  requiresUnlock: false,
  description: 'echo one payload'
})

const gatedChannel = defineChannel({
  channel: 'test:gated',
  direction: 'renderer->main',
  request: z.string(),
  rateLimit: { maxPerWindow: 60, windowMs: 60_000 },
  requiresUnlock: true,
  description: 'requires an unlocked shell'
})

const pushChannel = defineChannel({
  channel: 'test:pushed',
  direction: 'main->renderer',
  request: z.object({ at: z.number() }).strict(),
  rateLimit: null,
  requiresUnlock: false,
  description: 'main pushes one event'
})

const sender = { sender: 'main-frame' }

function registry(options: { unlocked?: boolean; trusted?: boolean; clock?: ManualClock } = {}) {
  return createSecurityIpcRegistry({
    isUnlocked: () => options.unlocked ?? true,
    isTrustedSender: () => options.trusted ?? true,
    clock: options.clock ?? new ManualClock()
  })
}

function expectKind(error: unknown, kind: string): void {
  expect(error).toBeInstanceOf(SecurityShellError)
  expect((error as SecurityShellError).kind).toBe(kind)
}

describe('SecurityIpcRegistry registration', () => {
  it('refuses a duplicate channel name', () => {
    const r = registry().register(invokeChannel)
    try {
      r.register(invokeChannel)
      expect.unreachable('duplicate registration must throw')
    } catch (error) {
      expectKind(error, 'duplicate-channel')
    }
  })

  it('refuses malformed declarations', () => {
    const r = registry()
    expect(() => r.register({ ...invokeChannel, channel: 'Not A Channel' })).toThrow(/channel name/)
    expect(() => r.register({ ...invokeChannel, channel: 'test:bad-direction', direction: 'sideways' as never })).toThrow(
      /direction/
    )
    expect(() => r.register({ ...invokeChannel, channel: 'test:no-schema', request: undefined as never })).toThrow(
      /request schema/
    )
    expect(() => r.register({ ...invokeChannel, channel: 'test:no-desc', description: '  ' })).toThrow(/description/)
  })

  it('refuses a rate limit on a push channel and unlock on a push channel', () => {
    const r = registry()
    expect(() =>
      r.register({ ...pushChannel, channel: 'test:push-rate', rateLimit: { maxPerWindow: 5, windowMs: 1_000 } })
    ).toThrow(/rate limit/)
    expect(() => r.register({ ...pushChannel, channel: 'test:push-unlock', requiresUnlock: true })).toThrow(
      /require unlock/
    )
  })

  it('binds a handler only to the exact registered declaration', () => {
    const r = registry().register(invokeChannel)
    expect(() => r.bind({ ...invokeChannel }, () => ({ text: 'x', limit: 1 }))).toThrow(/exact declaration/)
    r.bind(invokeChannel, () => ({ text: 'x', limit: 1 }))
    expect(() => r.bind(invokeChannel, () => ({ text: 'y', limit: 1 }))).toThrow(/already has a handler/)
  })

  it('refuses binding to an unregistered channel', () => {
    try {
      registry().bind(invokeChannel, () => ({ text: 'x', limit: 1 }))
      expect.unreachable('bind must throw')
    } catch (error) {
      expectKind(error, 'unknown-channel')
    }
  })
})

describe('SecurityIpcRegistry dispatch', () => {
  it('parses the payload and applies schema defaults before the handler sees it', async () => {
    const seen: unknown[] = []
    const r = registry().register(invokeChannel)
    r.bind(invokeChannel, (input) => {
      seen.push(input)
      return { text: input.text, limit: input.limit }
    })
    await expect(r.invoke('test:echo', { text: 'hi' }, sender)).resolves.toEqual({ text: 'hi', limit: 10 })
    expect(seen).toEqual([{ text: 'hi', limit: 10 }])
  })

  it('refuses an invalid payload with the issue summary and never calls the handler', async () => {
    const handler = vi.fn()
    const r = registry().register(invokeChannel)
    r.bind(invokeChannel, handler)
    try {
      await r.invoke('test:echo', { text: '' }, sender)
      expect.unreachable('invalid payload must throw')
    } catch (error) {
      expectKind(error, 'invalid-payload')
      expect((error as SecurityShellError).details?.['issues']).toContain('text')
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('refuses an unknown channel', async () => {
    try {
      await registry().invoke('test:nope', {}, sender)
      expect.unreachable('unknown channel must throw')
    } catch (error) {
      expectKind(error, 'unknown-channel')
    }
  })

  it('refuses invoking a main->renderer channel', async () => {
    const r = registry().register(pushChannel)
    try {
      await r.invoke('test:pushed', { at: 1 }, sender)
      expect.unreachable('push channel must not be invokable')
    } catch (error) {
      expectKind(error, 'invalid-plan')
    }
  })

  it('refuses an untrusted sender before anything else', async () => {
    const r = registry({ trusted: false }).register(invokeChannel)
    r.bind(invokeChannel, () => ({ text: 'x', limit: 1 }))
    try {
      await r.invoke('test:echo', 'not even an object', sender)
      expect.unreachable('untrusted sender must throw')
    } catch (error) {
      expectKind(error, 'untrusted-sender')
    }
  })

  it('fails closed when no sender-trust check is wired', async () => {
    const r = new SecurityIpcRegistry({ isUnlocked: () => true }).register(invokeChannel)
    r.bind(invokeChannel, () => ({ text: 'x', limit: 1 }))
    await expect(r.invoke('test:echo', { text: 'x' }, sender)).rejects.toThrow(/sender-trust/)
  })

  it('refuses a locked shell before parsing the payload', async () => {
    const r = registry({ unlocked: false }).register(gatedChannel)
    r.bind(gatedChannel, () => 'opened')
    // 42 cannot satisfy z.string(): reaching the schema would be 'invalid-payload'.
    await expect(r.invoke('test:gated', 42, sender)).rejects.toMatchObject({ kind: 'locked' })
  })

  it('fails closed when no unlock gate is wired', async () => {
    const r = new SecurityIpcRegistry({ isTrustedSender: () => true }).register(gatedChannel)
    r.bind(gatedChannel, () => 'opened')
    await expect(r.invoke('test:gated', 'x', sender)).rejects.toMatchObject({ kind: 'locked' })
  })

  it('refuses a channel with no handler', async () => {
    const r = registry().register(invokeChannel)
    try {
      await r.invoke('test:echo', { text: 'hi' }, sender)
      expect.unreachable('missing handler must throw')
    } catch (error) {
      expectKind(error, 'no-handler')
    }
  })

  it('validates the handler response against the declared schema', async () => {
    const r = registry().register(invokeChannel)
    r.bind(invokeChannel, () => ({ text: 'x', limit: 1, extra: 'leak' }) as never)
    try {
      await r.invoke('test:echo', { text: 'hi' }, sender)
      expect.unreachable('invalid response must throw')
    } catch (error) {
      expectKind(error, 'invalid-response')
    }
  })

  it('rate-limits per channel and reports the retry hint', async () => {
    const clock = new ManualClock(0)
    const limited = vi.fn()
    const r = createSecurityIpcRegistry({
      isUnlocked: () => true,
      isTrustedSender: () => true,
      clock,
      onRateLimited: limited
    }).register(invokeChannel)
    r.bind(invokeChannel, (input) => ({ text: input.text, limit: input.limit }))

    await r.invoke('test:echo', { text: 'a' }, sender)
    await r.invoke('test:echo', { text: 'b' }, sender)
    try {
      await r.invoke('test:echo', { text: 'c' }, sender)
      expect.unreachable('third call must be limited')
    } catch (error) {
      expectKind(error, 'rate-limited')
      expect((error as SecurityShellError).details?.['retryAfterMs']).toBe(500)
    }
    expect(limited).toHaveBeenCalledWith({ channel: 'test:echo', retryAfterMs: 500, at: 0 })

    clock.advance(500)
    await expect(r.invoke('test:echo', { text: 'd' }, sender)).resolves.toEqual({ text: 'd', limit: 10 })
  })

  it('keeps budgets independent per channel', async () => {
    const r = registry().register(invokeChannel).register(gatedChannel)
    r.bind(invokeChannel, (input) => ({ text: input.text, limit: input.limit }))
    r.bind(gatedChannel, () => 'ok')
    await r.invoke('test:echo', { text: 'a' }, sender)
    await r.invoke('test:echo', { text: 'b' }, sender)
    await expect(r.invoke('test:gated', 'x', sender)).resolves.toBe('ok')
  })
})

describe('SecurityIpcRegistry publish + manifest', () => {
  it('validates a pushed payload and refuses to publish on an invoke channel', () => {
    const r = registry().register(pushChannel).register(invokeChannel)
    expect(r.publish('test:pushed', { at: 5 })).toEqual({ at: 5 })
    expect(() => r.publish('test:pushed', { at: 'soon' })).toThrow(/payload/)
    expect(() => r.publish('test:echo', { text: 'x' })).toThrow(/renderer->main/)
    expect(() => r.publish('test:missing', {})).toThrow(/unknown channel/)
  })

  it('describes every channel with its derived per-minute budget', () => {
    const r = registry().register(invokeChannel).register(pushChannel)
    expect(r.manifest()).toEqual([
      {
        channel: 'test:echo',
        direction: 'renderer->main',
        requiresUnlock: false,
        ratePerMinute: 120,
        description: 'echo one payload'
      },
      {
        channel: 'test:pushed',
        direction: 'main->renderer',
        requiresUnlock: false,
        ratePerMinute: null,
        description: 'main pushes one event'
      }
    ])
    expect(callsPerMinute({ maxPerWindow: 5, windowMs: 60_000 })).toBe(5)
  })

  it('exposes a zero-cost budget snapshot', async () => {
    const clock = new ManualClock(0)
    const r = registry({ clock }).register(invokeChannel)
    r.bind(invokeChannel, (input) => ({ text: input.text, limit: input.limit }))
    expect(r.rateSnapshot('test:echo')).toMatchObject({ allowed: true, remaining: 2 })
    await r.invoke('test:echo', { text: 'a' }, sender)
    expect(r.rateSnapshot('test:echo')).toMatchObject({ allowed: true, remaining: 1 })
    expect(r.rateSnapshot('test:missing')).toBeNull()
  })

  it('assertComplete demands registration and, for invoke channels, a handler', () => {
    const r = registry().registerAll([invokeChannel, pushChannel])
    expect(() => r.assertComplete([invokeChannel, pushChannel])).toThrow(/no handler/)
    r.bind(invokeChannel, (input) => ({ text: input.text, limit: input.limit }))
    expect(() => r.assertComplete([invokeChannel, pushChannel])).not.toThrow()
    expect(() => r.assertComplete([gatedChannel])).toThrow(/missing/)
  })

  it('refuses invalid rate policies at build time', () => {
    expect(() => limiterForPolicy({ maxPerWindow: 0, windowMs: 1_000 }, new ManualClock())).toThrow(/maxPerWindow/)
    expect(() => limiterForPolicy({ maxPerWindow: 5, windowMs: 0 }, new ManualClock())).toThrow(/windowMs/)
  })
})
