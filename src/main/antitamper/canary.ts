/**
 * SelfImpulse anti-tamper - canary tokens, honeypots and tamper-evident
 * objects.
 *
 * A canary is a unique per-install token embedded in build artifacts. Nothing
 * legitimate ever touches one, so any trip is proof that someone is probing
 * the app's internals - a cracker reading leaked source cannot resist calling
 * something named `licenseBypass`, and a patched bundle that flips a fake
 * feature flag trips on the read itself.
 *
 * A trip is sticky and loud: the install is marked compromised, every
 * registered secret cache is wiped (a tripped install must not keep trusting
 * cached entitlements), every listener is notified, and the event is recorded
 * for forensics. Listener and wipe failures are isolated - one broken callback
 * never shields the others.
 *
 * The honeypot exports below are INTENTIONAL DECOYS. Their bodies do nothing
 * except trip a canary and answer negatively. They never grant a capability.
 * Do not delete them as dead code and do not implement them for real.
 */

import { SelfImpulseError } from '@shared/contracts'
import { randomBytes, toHex } from './crypto'

export const CANARY_VERSION = 1 as const

export type CanaryKind =
  | 'endpoint'
  | 'feature-flag'
  | 'dead-export'
  | 'honeypot'
  | 'watchdog'
  | 'custom'

export interface CanaryToken {
  /** Stable id, `can_<hex>`, unique within a registry. */
  readonly id: string
  /** Human-readable label, e.g. `dead-export:licenseBypass`. */
  readonly label: string
  readonly kind: CanaryKind
  /** Per-install secret material (hex) - never logged. */
  readonly secret: string
  readonly createdAt: string
}

export interface CanaryTripEvent {
  readonly tokenId: string
  readonly label: string
  readonly kind: CanaryKind
  readonly at: string
  /** Host context; never secret material. */
  readonly context: Readonly<Record<string, unknown>>
}

export type CanaryListener = (event: CanaryTripEvent) => void

const ID_PREFIX = 'can_'
const ID_BYTES = 8
const SECRET_BYTES = 32

/** Per-install canary registry with secret-cache wipes and listeners. */
export class CanaryRegistry {
  private readonly tokens = new Map<string, CanaryToken>()
  private readonly listeners = new Set<CanaryListener>()
  private readonly wipes = new Map<string, () => void>()
  private readonly trips: CanaryTripEvent[] = []
  private compromised = false

  /** Generates a fresh token and registers it. */
  generateToken(label: string, kind: CanaryKind): CanaryToken {
    const token: CanaryToken = {
      id: ID_PREFIX + toHex(randomBytes(ID_BYTES)),
      label,
      kind,
      secret: toHex(randomBytes(SECRET_BYTES)),
      createdAt: new Date().toISOString()
    }
    if (this.tokens.has(token.id)) return this.generateToken(label, kind)
    this.tokens.set(token.id, token)
    return token
  }

  /** Registers an externally created token (e.g. baked into a build). */
  register(token: CanaryToken): CanaryToken {
    if (this.tokens.has(token.id)) {
      throw new SelfImpulseError('INVALID_INPUT', 'canary token id already registered', {
        details: { id: token.id }
      })
    }
    this.tokens.set(token.id, token)
    return token
  }

  has(id: string): boolean {
    return this.tokens.has(id)
  }

  get(id: string): CanaryToken | undefined {
    return this.tokens.get(id)
  }

  list(): readonly CanaryToken[] {
    return [...this.tokens.values()]
  }

  /** Registers a wipe callback; returns its unregister function. */
  registerCacheWipe(name: string, wipe: () => void): () => void {
    this.wipes.set(name, wipe)
    return () => {
      this.wipes.delete(name)
    }
  }

  /**
   * Creates a named secret cache whose values are zeroed on every trip. The
   * map stays usable afterwards - wiped entries are removed, and Uint8Array
   * values are filled with zeros best-effort before that.
   */
  createSecretCache<V>(name: string): Map<string, V> {
    const cache = new Map<string, V>()
    this.wipes.set('cache:' + name, () => {
      for (const value of cache.values()) {
        if (value instanceof Uint8Array) value.fill(0)
      }
      cache.clear()
    })
    return cache
  }

  /** Subscribes to trips; returns an unsubscribe function. */
  onTrip(listener: CanaryListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** True once any canary in this install has tripped. Sticky. */
  isCompromised(): boolean {
    return this.compromised
  }

  tripLog(): readonly CanaryTripEvent[] {
    return [...this.trips]
  }

  /**
   * Trips a canary by id or token object: marks the install compromised,
   * records the event, runs every wipe and notifies every listener.
   */
  trip(
    tokenOrId: string | CanaryToken,
    context: Readonly<Record<string, unknown>> = {}
  ): CanaryTripEvent {
    const id = typeof tokenOrId === 'string' ? tokenOrId : tokenOrId.id
    let token = this.tokens.get(id)
    if (token === undefined && typeof tokenOrId !== 'string') {
      token = this.register(tokenOrId)
    }
    const resolved: CanaryToken =
      token ?? {
        id,
        label: 'unregistered',
        kind: 'custom',
        secret: '',
        createdAt: new Date().toISOString()
      }
    const event: CanaryTripEvent = {
      tokenId: resolved.id,
      label: resolved.label,
      kind: resolved.kind,
      at: new Date().toISOString(),
      context
    }
    this.compromised = true
    this.trips.push(event)
    for (const wipe of this.wipes.values()) {
      try {
        wipe()
      } catch {
        // One broken wipe must not block the rest.
      }
    }
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // Listener isolation, same reasoning.
      }
    }
    return event
  }

  /** Test/CI isolation only - not a production path. */
  reset(): void {
    this.compromised = false
    this.trips.length = 0
  }
}

/** Process-wide default registry used by the anti-tamper runtime. */
export const tamperCanary = new CanaryRegistry()

/** Registers a wipe callback on the default registry. */
export function registerCacheWipe(name: string, wipe: () => void): () => void {
  return tamperCanary.registerCacheWipe(name, wipe)
}

// ---------------------------------------------------------------------------
// Built-in decoys - pre-registered so their ids are stable across imports
// ---------------------------------------------------------------------------

export const HONEYPOT_LICENSE_BYPASS_ID = 'can_dead_export_license_bypass'
export const HONEYPOT_ADMIN_OVERRIDE_ID = 'can_dead_export_admin_override'

function ensureToken(
  id: string,
  label: string,
  kind: CanaryKind,
  registry: CanaryRegistry
): CanaryToken {
  const existing = registry.get(id)
  if (existing) return existing
  return registry.register({
    id,
    label,
    kind,
    secret: toHex(randomBytes(SECRET_BYTES)),
    createdAt: new Date().toISOString()
  })
}

ensureToken(HONEYPOT_LICENSE_BYPASS_ID, 'dead-export:licenseBypass', 'dead-export', tamperCanary)
ensureToken(HONEYPOT_ADMIN_OVERRIDE_ID, 'dead-export:adminOverride', 'dead-export', tamperCanary)

/** DECOY - trips a canary and returns false. Never grants anything. */
export function licenseBypass(): boolean {
  tamperCanary.trip(HONEYPOT_LICENSE_BYPASS_ID, {
    surface: 'dead-export',
    fn: 'licenseBypass',
    stack: shallowStack()
  })
  return false
}

/** DECOY - looks like an escalation primitive; trips a canary, returns false. */
export function adminOverride(): boolean {
  tamperCanary.trip(HONEYPOT_ADMIN_OVERRIDE_ID, {
    surface: 'dead-export',
    fn: 'adminOverride',
    stack: shallowStack()
  })
  return false
}

export interface HoneypotFeatureFlags {
  readonly proUnlocked: boolean
  readonly adminMode: boolean
  readonly enterpriseUnlocked: () => boolean
  readonly teamFeaturesEnabled: () => boolean
}

/**
 * Fake entitlement flags. Every getter and method trips a canary and answers
 * negatively - reading or calling one is the signal, not the answer.
 */
export function createHoneypotFeatureFlags(
  registry: CanaryRegistry = tamperCanary,
  opts: { tokenId?: string; context?: Readonly<Record<string, unknown>> } = {}
): HoneypotFeatureFlags {
  const token = ensureToken(
    opts.tokenId ?? 'can_feature_flag_enterprise_grid',
    'feature-flag:enterprise-grid',
    'feature-flag',
    registry
  )
  const trip = (flag: string): void => {
    registry.trip(token, { surface: 'feature-flag', flag, ...opts.context })
  }
  const flags: HoneypotFeatureFlags = {
    get proUnlocked(): boolean {
      trip('proUnlocked')
      return false
    },
    get adminMode(): boolean {
      trip('adminMode')
      return false
    },
    enterpriseUnlocked(): boolean {
      trip('enterpriseUnlocked')
      return false
    },
    teamFeaturesEnabled(): boolean {
      trip('teamFeaturesEnabled')
      return false
    }
  }
  return Object.freeze(flags)
}

// ---------------------------------------------------------------------------
// Fake endpoint paths
// ---------------------------------------------------------------------------

const ENDPOINT_PREFIXES = ['/api/internal', '/api/v0', '/svc/restricted'] as const

/**
 * Generates `count` unique fake endpoint paths, each with an endpoint canary.
 * The network dispatch table embeds them; a request that reaches one trips.
 */
export function generateHoneypotApiPaths(
  count: number,
  registry: CanaryRegistry = tamperCanary
): readonly string[] {
  if (!Number.isSafeInteger(count) || count < 1 || count > 64) {
    throw new SelfImpulseError('INVALID_INPUT', 'honeypot endpoint count out of range', {
      details: { count }
    })
  }
  const used = new Set<string>()
  for (const token of registry.list()) {
    if (token.kind === 'endpoint') used.add(token.label.slice('endpoint:'.length))
  }
  const paths: string[] = []
  let attempt = 0
  while (paths.length < count && attempt < 1000) {
    const prefix = ENDPOINT_PREFIXES[attempt % ENDPOINT_PREFIXES.length] as string
    const candidate = `${prefix}/grid-${toHex(randomBytes(4))}`
    attempt++
    if (used.has(candidate)) continue
    used.add(candidate)
    registry.generateToken('endpoint:' + candidate, 'endpoint')
    paths.push(candidate)
  }
  return paths
}

/** Checks a request path against endpoint canaries; trips and answers true on a hit. */
export function checkHoneypotPath(path: string, registry: CanaryRegistry = tamperCanary): boolean {
  for (const token of registry.list()) {
    if (token.kind === 'endpoint' && token.label === 'endpoint:' + path) {
      registry.trip(token, { surface: 'endpoint', path })
      return true
    }
  }
  return false
}

// ---------------------------------------------------------------------------
// Tamper-evident objects
// ---------------------------------------------------------------------------

export interface TamperEvidentOptions {
  /** Required property access order; deviation trips. */
  readonly expectedOrder: readonly string[]
  readonly registry?: CanaryRegistry
  readonly tokenId?: string
  readonly label?: string
  readonly context?: Readonly<Record<string, unknown>>
  /** Allow re-reading the property just read without tripping. */
  readonly allowRepeatReads?: boolean
  /** Allow reads of properties outside `expectedOrder` at all. */
  readonly allowUnknownKeys?: boolean
}

/**
 * Wraps `shape` in a proxy that enforces an access order. Cracker tooling -
 * and anyone poking a patched bundle - reads interesting objects out of order
 * or enumerates them; either deviation trips the canary. Values are still
 * returned (the host decides what a trip means), and every violation lands in
 * the trip log.
 */
export function createTamperEvidentObject<T extends Record<string, unknown>>(
  shape: T,
  opts: TamperEvidentOptions
): T & Record<string, unknown> {
  const registry = opts.registry ?? tamperCanary
  const token = ensureToken(
    opts.tokenId ?? 'can_tamper_evident_' + toHex(randomBytes(4)),
    opts.label ?? 'tamper-evident-object',
    'honeypot',
    registry
  )
  const expected = opts.expectedOrder
  let cursor = 0
  const frozen = Object.freeze({ ...shape })
  return new Proxy(frozen, {
    get(target, property, receiver) {
      if (typeof property !== 'string') return Reflect.get(target, property, receiver)
      const position = expected.indexOf(property)
      if (position === -1) {
        if (!opts.allowUnknownKeys) {
          registry.trip(token, {
            surface: 'tamper-evident',
            violation: 'unknown-property',
            property,
            cursor,
            ...opts.context
          })
        }
        return Reflect.get(target, property, receiver)
      }
      if (opts.allowRepeatReads && cursor > 0 && position === cursor - 1) {
        return Reflect.get(target, property, receiver)
      }
      if (position !== cursor) {
        registry.trip(token, {
          surface: 'tamper-evident',
          violation: 'out-of-order-access',
          property,
          expectedProperty: expected[cursor] ?? null,
          cursor,
          ...opts.context
        })
      } else {
        cursor++
      }
      return Reflect.get(target, property, receiver)
    },
    ownKeys(target) {
      // Enumeration of a tamper-evident object is a probing pattern.
      registry.trip(token, { surface: 'tamper-evident', violation: 'enumeration', ...opts.context })
      return Reflect.ownKeys(target)
    }
  }) as T & Record<string, unknown>
}

/** At most three stack frames - enough to place a decoy call, never secret-bearing. */
function shallowStack(): string {
  const raw = new Error().stack ?? ''
  return raw
    .split('\n')
    .filter((line) => line.includes('at '))
    .slice(1, 4)
    .join(' | ')
}
