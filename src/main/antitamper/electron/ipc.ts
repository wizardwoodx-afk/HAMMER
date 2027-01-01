/**
 * SelfImpulse anti-tamper - IPC channel allowlist guard.
 *
 * Once a renderer is compromised (or a bundle is patched after an asar swap),
 * the raw `ipcRenderer` surface is the most dangerous thing it can reach. This
 * guard is the typed bridge the preload layer uses instead of a bare invoke:
 *
 *  - only registered channels can be invoked - an unknown channel is blocked;
 *  - payloads must match the channel's zod schema - a mismatch is blocked
 *    with the schema issues attached (never the payload itself);
 *  - per-channel fixed-window rate limits stop a compromised renderer from
 *    hammering a sensitive channel such as a keyring unlock;
 *  - direction is enforced: a `main->renderer` channel is not invokable.
 *
 * Electron APIs are injected by the host - this module only needs zod.
 */

import { z } from 'zod'
import { SelfImpulseError } from '@shared/contracts'

export const IPC_GUARD_VERSION = 1 as const

export type IpcDirection = 'renderer->main' | 'main->renderer' | 'both'

export interface IpcRateLimit {
  /** Max invocations per window per channel. */
  readonly maxPerWindow: number
  /** Window length in ms. */
  readonly windowMs: number
}

export interface IpcChannelSpec {
  /** Namespaced channel name, e.g. `vault.unlock`. */
  readonly channel: string
  /** Zod schema for the payload (an object schema is recommended). */
  readonly schema: z.ZodType
  readonly direction: IpcDirection
  readonly rateLimit?: IpcRateLimit
  readonly description?: string
}

function validateChannelName(channel: string): void {
  if (typeof channel !== 'string' || channel.length === 0 || channel.length > 128) {
    throw new SelfImpulseError('INVALID_INPUT', 'ipc channel name must be 1..128 chars')
  }
  // Lowercase namespaced convention: letters, digits, dots, colons, hyphens.
  // No whitespace and no wildcards - a channel is an exact key, never a glob.
  if (!/^[a-z0-9][a-z0-9.:-]*$/.test(channel)) {
    throw new SelfImpulseError('INVALID_INPUT', 'ipc channel name must be lowercase namespaced', {
      details: { channel }
    })
  }
}

function isZodSchema(value: unknown): value is z.ZodType {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { safeParse?: unknown }).safeParse === 'function'
  )
}

/** The allowlist: one validated spec per channel. */
export class IpcChannelRegistry {
  private readonly channels = new Map<string, IpcChannelSpec>()

  register(spec: IpcChannelSpec): IpcChannelSpec {
    validateChannelName(spec.channel)
    if (this.channels.has(spec.channel)) {
      throw new SelfImpulseError('INVALID_INPUT', 'ipc channel already registered', {
        details: { channel: spec.channel }
      })
    }
    if (!isZodSchema(spec.schema)) {
      throw new SelfImpulseError('INVALID_INPUT', 'ipc channel schema must be a zod schema', {
        details: { channel: spec.channel }
      })
    }
    if (spec.rateLimit !== undefined) {
      const { maxPerWindow, windowMs } = spec.rateLimit
      if (
        !Number.isSafeInteger(maxPerWindow) ||
        maxPerWindow < 1 ||
        !Number.isSafeInteger(windowMs) ||
        windowMs < 1
      ) {
        throw new SelfImpulseError('INVALID_INPUT', 'ipc rate limit out of range', {
          details: { channel: spec.channel }
        })
      }
    }
    this.channels.set(spec.channel, spec)
    return spec
  }

  registerAll(specs: readonly IpcChannelSpec[]): IpcChannelRegistry {
    for (const spec of specs) this.register(spec)
    return this
  }

  has(channel: string): boolean {
    return this.channels.has(channel)
  }

  get(channel: string): IpcChannelSpec | undefined {
    return this.channels.get(channel)
  }

  list(): readonly IpcChannelSpec[] {
    return [...this.channels.values()].sort((a, b) => (a.channel < b.channel ? -1 : 1))
  }

  static of(specs: readonly IpcChannelSpec[]): IpcChannelRegistry {
    return new IpcChannelRegistry().registerAll(specs)
  }
}

// ---------------------------------------------------------------------------
// Fixed-window rate limiting per channel
// ---------------------------------------------------------------------------

interface RateWindow {
  windowStart: number
  count: number
}

export class ChannelRateLimiter {
  private readonly windows = new Map<string, RateWindow>()

  constructor(private readonly clock: () => number = Date.now) {}

  /** Records one attempt; true when it is allowed. */
  allow(spec: IpcChannelSpec): boolean {
    const limit = spec.rateLimit
    if (limit === undefined) return true
    const now = this.clock()
    const window = this.windows.get(spec.channel)
    if (window === undefined || now - window.windowStart >= limit.windowMs) {
      this.windows.set(spec.channel, { windowStart: now, count: 1 })
      return true
    }
    if (window.count >= limit.maxPerWindow) return false
    window.count++
    return true
  }

  /** Clears limiter state (e.g. on renderer reload). */
  reset(channel?: string): void {
    if (channel === undefined) this.windows.clear()
    else this.windows.delete(channel)
  }
}

// ---------------------------------------------------------------------------
// The guard
// ---------------------------------------------------------------------------

export interface GuardIpcOptions {
  readonly now?: () => number
  readonly limiter?: ChannelRateLimiter
}

/**
 * Guards one invoke-style call. Returns the schema-parsed payload on success;
 * throws a typed error on any violation.
 */
export function guardIpcInvoke<T = unknown>(
  registry: IpcChannelRegistry,
  channel: string,
  payload: unknown,
  opts: GuardIpcOptions = {}
): T {
  const spec = registry.get(channel)
  if (spec === undefined) {
    // Never echo the payload: it may be an injection probe.
    throw new SelfImpulseError('CONFINEMENT_DENIED', 'ipc channel is not registered in the allowlist', {
      details: { channel, registeredCount: registry.list().length }
    })
  }
  if (spec.direction === 'main->renderer') {
    throw new SelfImpulseError('CONFINEMENT_DENIED', 'ipc channel direction is main->renderer only', {
      details: { channel }
    })
  }
  const limiter = opts.limiter ?? new ChannelRateLimiter(opts.now)
  if (!limiter.allow(spec)) {
    throw new SelfImpulseError('RATE_LIMITED', 'ipc channel rate limit exceeded', {
      details: { channel, maxPerWindow: spec.rateLimit?.maxPerWindow, windowMs: spec.rateLimit?.windowMs }
    })
  }
  const parsed = spec.schema.safeParse(payload)
  if (!parsed.success) {
    throw new SelfImpulseError('CONFINEMENT_DENIED', 'ipc payload does not match the channel schema', {
      details: {
        channel,
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          code: issue.code,
          message: issue.message
        }))
      }
    })
  }
  return parsed.data as T
}

/** Preload-side bridge: validates, then the host forwards to ipcRenderer. */
export interface IpcBridge {
  invoke<T = unknown>(channel: string, payload: unknown): T
  readonly registry: IpcChannelRegistry
}

export function createIpcBridge(
  registry: IpcChannelRegistry,
  opts: GuardIpcOptions = {}
): IpcBridge {
  const limiter = opts.limiter ?? new ChannelRateLimiter(opts.now)
  return {
    registry,
    invoke<T = unknown>(channel: string, payload: unknown): T {
      return guardIpcInvoke<T>(registry, channel, payload, { ...opts, limiter })
    }
  }
}
