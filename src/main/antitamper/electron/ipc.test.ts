import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { SelfImpulseError } from '@shared/contracts'
import {
  ChannelRateLimiter,
  IpcChannelRegistry,
  createIpcBridge,
  guardIpcInvoke,
  type IpcChannelSpec
} from './ipc'

const echoSpec: IpcChannelSpec = {
  channel: 'demo.echo',
  schema: z.object({ text: z.string().min(1) }),
  direction: 'renderer->main'
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (error) {
    return error instanceof SelfImpulseError ? error.code : `non-si: ${String(error)}`
  }
  return undefined
}

describe('IpcChannelRegistry', () => {
  it('registers validated specs', () => {
    const registry = IpcChannelRegistry.of([echoSpec])
    expect(registry.has('demo.echo')).toBe(true)
    expect(registry.list()).toHaveLength(1)
  })

  it('rejects duplicates, bad names and non-zod schemas', () => {
    const registry = new IpcChannelRegistry()
    registry.register(echoSpec)
    expect(() => registry.register(echoSpec)).toThrow(SelfImpulseError)
    expect(() =>
      registry.register({ ...echoSpec, channel: 'Bad Channel' })
    ).toThrow(SelfImpulseError)
    expect(() =>
      registry.register({ ...echoSpec, channel: 'demo.other', schema: {} as never })
    ).toThrow(SelfImpulseError)
  })

  it('rejects out-of-range rate limits', () => {
    const registry = new IpcChannelRegistry()
    expect(() =>
      registry.register({ ...echoSpec, rateLimit: { maxPerWindow: 0, windowMs: 1000 } })
    ).toThrow(SelfImpulseError)
  })
})

describe('guardIpcInvoke', () => {
  const registry = IpcChannelRegistry.of([
    echoSpec,
    {
      channel: 'demo.limited',
      schema: z.object({}),
      direction: 'renderer->main',
      rateLimit: { maxPerWindow: 2, windowMs: 1000 }
    },
    {
      channel: 'demo.push',
      schema: z.object({}),
      direction: 'main->renderer'
    }
  ])

  it('returns the schema-parsed payload', () => {
    const parsed = guardIpcInvoke<{ text: string }>(registry, 'demo.echo', {
      text: 'hi',
      smuggled: true
    })
    expect(parsed).toEqual({ text: 'hi' })
  })

  it('blocks unknown channels', () => {
    expect(codeOf(() => guardIpcInvoke(registry, 'demo.unknown', {}))).toBe('CONFINEMENT_DENIED')
  })

  it('blocks main-only channels from the renderer', () => {
    expect(codeOf(() => guardIpcInvoke(registry, 'demo.push', {}))).toBe('CONFINEMENT_DENIED')
  })

  it('blocks payloads that fail the schema, carrying issues', () => {
    try {
      guardIpcInvoke(registry, 'demo.echo', { text: '' })
      throw new Error('expected a throw')
    } catch (error) {
      expect(error).toBeInstanceOf(SelfImpulseError)
      const details = (error as SelfImpulseError).details
      expect(Array.isArray(details?.['issues'])).toBe(true)
    }
  })

  it('enforces the fixed-window rate limit', () => {
    let clock = 1000
    const limiter = new ChannelRateLimiter(() => clock)
    expect(() => guardIpcInvoke(registry, 'demo.limited', {}, { limiter })).not.toThrow()
    expect(() => guardIpcInvoke(registry, 'demo.limited', {}, { limiter })).not.toThrow()
    expect(codeOf(() => guardIpcInvoke(registry, 'demo.limited', {}, { limiter }))).toBe('RATE_LIMITED')
    clock += 1000
    expect(() => guardIpcInvoke(registry, 'demo.limited', {}, { limiter })).not.toThrow()
  })
})

describe('createIpcBridge', () => {
  it('shares one limiter across bridge calls', () => {
    const registry = IpcChannelRegistry.of([
      {
        channel: 'demo.limited',
        schema: z.object({}),
        direction: 'renderer->main',
        rateLimit: { maxPerWindow: 1, windowMs: 60_000 }
      }
    ])
    const bridge = createIpcBridge(registry, { now: () => 1000 })
    expect(() => bridge.invoke('demo.limited', {})).not.toThrow()
    expect(codeOf(() => bridge.invoke('demo.limited', {}))).toBe('RATE_LIMITED')
    expect(bridge.registry).toBe(registry)
  })
})
