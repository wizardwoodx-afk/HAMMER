/**
 * SelfImpulse — schema-validated, rate-limited IPC registry.
 *
 * The single registration surface for one namespace of privileged channels.
 * A channel is declared once as a {@link ChannelDefinition} (name, direction,
 * zod request schema, optional response schema, rate policy, unlock
 * requirement, description) and a handler is bound to that declaration. The
 * registry then owns the whole dispatch order for every call:
 *
 *   1. **frame trust**  — an injected check runs first, before the channel is
 *      even looked up, so an untrusted sender cannot probe the surface;
 *   2. **declaration**  — unknown channels are refused, and a renderer call to
 *      a main->renderer channel is a wiring error, not a silent no-op;
 *   3. **rate budget**  — one token bucket per channel, refilled from the
 *      injected clock; the typed refusal carries the retry hint;
 *   4. **unlock gate**  — channels marked `requiresUnlock` refuse while the
 *      shell is locked, *before* the payload is parsed;
 *   5. **validation**   — the payload is parsed by the channel's zod schema and
 *      the handler only ever sees the parsed value (defaults applied, unknown
 *      keys stripped);
 *   6. **response**     — when the definition declares a response schema, the
 *      handler's return value is parsed too, so a handler cannot leak a shape
 *      the plan never promised.
 *
 * Main->renderer channels are not invoked: `publish()` validates their payload
 * and hands it back for the host to send. They carry no trust check, no unlock
 * gate and no rate limit (the main process is the sender).
 *
 * This module never imports Electron. The wiring layer turns an
 * `IpcMainInvokeEvent` into an {@link IpcSenderContext} and registers one
 * `ipcMain.handle` per channel (see the module report for the exact lines).
 */

import type { z } from 'zod'
import { resolveClock, type Clock } from '../security/clock'
import { TokenBucket, type RateLimitResult, type RateLimiter } from '../security/rateLimit'
import {
  SecurityShellError,
  invalidPlanError,
  noHandlerError,
  payloadError,
  rateLimitedError,
  responseError,
  untrustedSenderError,
  lockedError
} from './errors'

/** Which side of the bridge originates a channel. */
export const IPC_DIRECTIONS = ['renderer->main', 'main->renderer'] as const
export type IpcDirection = (typeof IPC_DIRECTIONS)[number]

/** A per-channel budget expressed the way an operator thinks about it. */
export interface RateLimitPolicy {
  /** Calls admitted per window (the bucket's capacity and its burst). */
  readonly maxPerWindow: number
  /** Window length in milliseconds. */
  readonly windowMs: number
}

/** Channel names are lowercase, dot/colon/dash separated, and bounded. */
const CHANNEL_NAME = /^[a-z][a-z0-9]*(?:[.:-][a-z0-9]+)*$/
const MAX_CHANNEL_NAME = 96

/**
 * One declared channel. `Request` is the zod schema of the payload the
 * originating side sends; `Response` is the optional schema of what comes
 * back (for pushes: omitted, the payload is the request schema itself).
 */
export interface ChannelDefinition<
  Request extends z.ZodTypeAny = z.ZodTypeAny,
  Response extends z.ZodTypeAny | undefined = z.ZodTypeAny | undefined
> {
  readonly channel: string
  readonly direction: IpcDirection
  readonly request: Request
  readonly response?: Response
  readonly rateLimit: RateLimitPolicy | null
  readonly requiresUnlock: boolean
  readonly description: string
}

/** Identity helper that preserves the schema types of a declaration. */
export function defineChannel<
  Request extends z.ZodTypeAny,
  Response extends z.ZodTypeAny | undefined = undefined
>(definition: ChannelDefinition<Request, Response>): ChannelDefinition<Request, Response> {
  return definition
}

export type RequestOf<C extends ChannelDefinition> =
  C extends ChannelDefinition<infer Request, z.ZodTypeAny | undefined> ? z.infer<Request> : never

export type ResponseOf<C extends ChannelDefinition> =
  C extends ChannelDefinition<z.ZodTypeAny, infer Response> ? (Response extends z.ZodTypeAny ? z.infer<Response> : unknown) : unknown

/** The handler shape a declaration admits, fully typed from its schemas. */
export type ChannelHandler<C extends ChannelDefinition> = (
  input: RequestOf<C>
) => ResponseOf<C> | Promise<ResponseOf<C>>

/** What the trust check and the host see about a call's origin. */
export interface IpcSenderContext {
  /** Opaque sender handle (`event.senderFrame` in production). */
  readonly sender: unknown
}

/** One row of the renderer-facing channel manifest. */
export interface IpcChannelManifestEntry {
  readonly channel: string
  readonly direction: IpcDirection
  readonly requiresUnlock: boolean
  readonly ratePerMinute: number | null
  readonly description: string
}

/** Info emitted when a channel's budget refuses a call. */
export interface RateLimitedInfo {
  readonly channel: string
  readonly retryAfterMs: number
  readonly at: number
}

export interface SecurityIpcRegistryOptions {
  /** Unlock gate; defaults to always locked (fail closed). */
  readonly isUnlocked?: () => boolean
  /**
   * Frame-trust check. Defaults to always refusing: a registry that is
   * wired without a sender check is a bug, not an open door.
   */
  readonly isTrustedSender?: (context: IpcSenderContext) => boolean | void
  readonly clock?: Clock
  /** Test seam; the default builds a TokenBucket from the policy. */
  readonly limiterFactory?: (policy: RateLimitPolicy, clock: Clock) => RateLimiter
  readonly onRateLimited?: (info: RateLimitedInfo) => void
}

interface RegisteredChannel {
  readonly definition: ChannelDefinition
  readonly limiter: RateLimiter | null
  handler: ((input: unknown) => unknown) | null
}

/**
 * Validate a rate policy and turn it into a bucket: capacity is the burst,
 * refill is `maxPerWindow` per `windowMs`.
 */
export function limiterForPolicy(policy: RateLimitPolicy, clock: Clock): RateLimiter {
  if (
    typeof policy !== 'object' ||
    policy === null ||
    !Number.isInteger(policy.maxPerWindow) ||
    policy.maxPerWindow <= 0
  ) {
    throw invalidPlanError('rate limit maxPerWindow must be a positive integer', {
      maxPerWindow: (policy as { maxPerWindow?: unknown } | null)?.maxPerWindow
    })
  }
  if (!Number.isFinite(policy.windowMs) || policy.windowMs <= 0) {
    throw invalidPlanError('rate limit windowMs must be a positive finite number', {
      windowMs: policy.windowMs
    })
  }
  return new TokenBucket({
    ratePerSec: (policy.maxPerWindow * 1000) / policy.windowMs,
    capacity: policy.maxPerWindow,
    clock
  })
}

/** Whole calls per minute a policy allows, for the manifest. */
export function callsPerMinute(policy: RateLimitPolicy): number {
  return Math.round((policy.maxPerWindow * 60_000) / policy.windowMs)
}

export class SecurityIpcRegistry {
  readonly #isUnlocked: () => boolean
  readonly #isTrustedSender: (context: IpcSenderContext) => boolean | void
  readonly #clock: Clock
  readonly #limiterFactory: (policy: RateLimitPolicy, clock: Clock) => RateLimiter
  readonly #onRateLimited: ((info: RateLimitedInfo) => void) | undefined
  readonly #channels = new Map<string, RegisteredChannel>()

  constructor(options: SecurityIpcRegistryOptions = {}) {
    this.#isUnlocked = options.isUnlocked ?? (() => false)
    this.#isTrustedSender =
      options.isTrustedSender ??
      (() => {
        throw untrustedSenderError('no sender-trust check is wired for this registry')
      })
    this.#clock = resolveClock(options.clock)
    this.#limiterFactory = options.limiterFactory ?? limiterForPolicy
    this.#onRateLimited = options.onRateLimited
  }

  /** Register one channel declaration; a duplicate name is refused. */
  register<C extends ChannelDefinition>(definition: C): this {
    validateDefinition(definition)
    if (this.#channels.has(definition.channel)) {
      throw new SecurityShellError('duplicate-channel', 'CONFLICT', `channel ${definition.channel} is already registered`, {
        channel: definition.channel
      })
    }
    const limiter =
      definition.rateLimit === null ? null : this.#limiterFactory(definition.rateLimit, this.#clock)
    this.#channels.set(definition.channel, { definition, limiter, handler: null })
    return this
  }

  /** Register a whole table, refusing the first duplicate. */
  registerAll(definitions: readonly ChannelDefinition[]): this {
    for (const definition of definitions) this.register(definition)
    return this
  }

  /**
   * Bind a handler to a declaration that was registered as the *same object*.
   * Binding by name alone would let a handler be attached to a channel whose
   * schema changed underneath it.
   */
  bind<C extends ChannelDefinition>(definition: C, handler: ChannelHandler<C>): this {
    const entry = this.#channels.get(definition.channel)
    if (!entry) {
      throw new SecurityShellError('unknown-channel', 'NOT_FOUND', `channel ${definition.channel} is not registered`, {
        channel: definition.channel
      })
    }
    if (entry.definition !== definition) {
      throw invalidPlanError(`bind() must use the exact declaration registered for ${definition.channel}`, {
        channel: definition.channel
      })
    }
    if (entry.handler !== null) {
      throw new SecurityShellError('duplicate-channel', 'CONFLICT', `channel ${definition.channel} already has a handler`, {
        channel: definition.channel
      })
    }
    if (typeof handler !== 'function') {
      throw invalidPlanError(`handler for ${definition.channel} must be a function`, { channel: definition.channel })
    }
    entry.handler = handler as (input: unknown) => unknown
    return this
  }

  has(channel: string): boolean {
    return this.#channels.has(channel)
  }

  channels(): readonly string[] {
    return [...this.#channels.keys()]
  }

  manifest(): IpcChannelManifestEntry[] {
    return [...this.#channels.values()].map(({ definition }) => ({
      channel: definition.channel,
      direction: definition.direction,
      requiresUnlock: definition.requiresUnlock,
      ratePerMinute: definition.rateLimit === null ? null : callsPerMinute(definition.rateLimit),
      description: definition.description
    }))
  }

  /** Current budget for one channel without spending any (null when unlimited/unknown). */
  rateSnapshot(channel: string): RateLimitResult | null {
    const entry = this.#channels.get(channel)
    if (!entry || entry.limiter === null) return null
    return entry.limiter.tryTake(0)
  }

  /**
   * Every invoke channel of `plan` must be registered and bound. Push
   * channels only need to be registered.
   */
  assertComplete(plan: readonly ChannelDefinition[]): void {
    for (const definition of plan) {
      const entry = this.#channels.get(definition.channel)
      if (!entry) {
        throw new SecurityShellError('unknown-channel', 'NOT_FOUND', `channel ${definition.channel} is missing from the registry`, {
          channel: definition.channel
        })
      }
      if (definition.direction === 'renderer->main' && entry.handler === null) {
        throw noHandlerError(definition.channel)
      }
    }
  }

  /**
   * The dispatch path for a renderer call. Throws a typed
   * {@link SecurityShellError}; resolves with the parsed response.
   */
  async invoke(channel: string, raw: unknown, context: IpcSenderContext): Promise<unknown> {
    // Trust first: an untrusted frame learns nothing about the surface.
    if (this.#isTrustedSender(context) === false) throw untrustedSenderError()

    const entry = this.#channels.get(channel)
    if (!entry) {
      throw new SecurityShellError('unknown-channel', 'NOT_FOUND', `unknown channel ${channel}`, { channel })
    }
    const definition = entry.definition
    if (definition.direction !== 'renderer->main') {
      throw invalidPlanError(`${channel} is a main->renderer channel and cannot be invoked`, { channel })
    }

    if (entry.limiter !== null) {
      const result = entry.limiter.tryTake(1)
      if (!result.allowed) {
        this.#onRateLimited?.({ channel, retryAfterMs: result.retryAfterMs, at: this.#clock.now() })
        throw rateLimitedError(channel, result.retryAfterMs, result.limit)
      }
    }

    if (definition.requiresUnlock && !this.#isUnlocked()) {
      throw lockedError(channel)
    }

    const parsed = definition.request.safeParse(raw)
    if (!parsed.success) throw payloadError(channel, summarizeIssues(parsed.error))
    if (entry.handler === null) throw noHandlerError(channel)

    const output = await entry.handler(parsed.data)
    if (definition.response !== undefined) {
      const checked = definition.response.safeParse(output)
      if (!checked.success) throw responseError(channel, summarizeIssues(checked.error))
      return checked.data
    }
    return output
  }

  /**
   * Validate a main->renderer payload and return the parsed value the host
   * sends. No trust check (main is the sender), no budget, no unlock gate.
   */
  publish(channel: string, payload: unknown): unknown {
    const entry = this.#channels.get(channel)
    if (!entry) {
      throw new SecurityShellError('unknown-channel', 'NOT_FOUND', `unknown channel ${channel}`, { channel })
    }
    const definition = entry.definition
    if (definition.direction !== 'main->renderer') {
      throw invalidPlanError(`${channel} is a renderer->main channel and cannot be published`, { channel })
    }
    const parsed = definition.request.safeParse(payload)
    if (!parsed.success) throw payloadError(channel, summarizeIssues(parsed.error))
    return parsed.data
  }
}

/** Build a registry from options (thin convenience for the wiring layer). */
export function createSecurityIpcRegistry(options: SecurityIpcRegistryOptions = {}): SecurityIpcRegistry {
  return new SecurityIpcRegistry(options)
}

function validateDefinition(definition: ChannelDefinition): void {
  if (typeof definition !== 'object' || definition === null) {
    throw invalidPlanError('channel definition must be an object')
  }
  if (
    typeof definition.channel !== 'string' ||
    definition.channel.length > MAX_CHANNEL_NAME ||
    !CHANNEL_NAME.test(definition.channel)
  ) {
    throw invalidPlanError('channel name must be lowercase, separator-joined and at most 96 characters', {
      channel: definition.channel
    })
  }
  if (!IPC_DIRECTIONS.includes(definition.direction)) {
    throw invalidPlanError(`channel ${definition.channel} has an unknown direction`, {
      channel: definition.channel,
      direction: definition.direction
    })
  }
  if (typeof definition.request?.safeParse !== 'function') {
    throw invalidPlanError(`channel ${definition.channel} needs a zod request schema`, {
      channel: definition.channel
    })
  }
  if (definition.response !== undefined && typeof definition.response?.safeParse !== 'function') {
    throw invalidPlanError(`channel ${definition.channel} has a response that is not a zod schema`, {
      channel: definition.channel
    })
  }
  if (typeof definition.description !== 'string' || definition.description.trim().length === 0) {
    throw invalidPlanError(`channel ${definition.channel} needs a description`, { channel: definition.channel })
  }
  if (definition.direction === 'main->renderer') {
    if (definition.rateLimit !== null) {
      throw invalidPlanError(`push channel ${definition.channel} must not carry a rate limit`, {
        channel: definition.channel
      })
    }
    if (definition.requiresUnlock) {
      throw invalidPlanError(`push channel ${definition.channel} must not require unlock`, {
        channel: definition.channel
      })
    }
  }
}

/** One-line zod issue summary: `path: message; path: message`. */
function summarizeIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ')
}
