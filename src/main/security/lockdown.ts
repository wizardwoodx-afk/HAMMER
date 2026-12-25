/**
 * SelfImpulse — containment controls.
 *
 * Two cooperating pieces:
 *
 * - {@link KillSwitchRegistry} holds hard enable/disable gates for named
 *   subsystems (`connector:<id>`, `fs-write`, `outbound-http`, `agent-exec`,
 *   `custom:<name>`). Disabling records who/why/when, notifies observers, and
 *   `guard()` throws the typed `POLICY_DENIED` error whenever a disabled scope
 *   is exercised.
 *
 * - {@link LockdownCoordinator} is the global ladder
 *   `normal → restricted → lockdown → sealed`. Windowed triggers escalate one
 *   step (blocked inputs, auth floods), a tamper signal jumps straight to
 *   `sealed`, and de-escalation is one step at a time after both a cooldown
 *   and a security-event-free quiet period. Leaving `sealed` additionally
 *   requires a proof validated by the operator-supplied callback. Escalation
 *   is never rate-limited; only de-escalation is gated.
 *
 * The coordinator exposes its level as effect booleans (and can mirror them
 * onto a kill-switch registry) so a host binds one policy, not four ad-hoc
 * checks. `attachThreatBus` wires published security events into `report`.
 */

import { SelfImpulseError } from '@shared/contracts'
import { resolveClock, type Clock } from './clock'
import type { SecurityEvent, ThreatBus } from './threatBus'

// ---------------------------------------------------------------------------
// Kill switches
// ---------------------------------------------------------------------------

export type KillSwitchScope = `connector:${string}` | 'fs-write' | 'outbound-http' | 'agent-exec' | `custom:${string}`

export interface KillSwitchStatus {
  readonly scope: KillSwitchScope
  readonly enabled: boolean
  readonly reason?: string
  readonly actor?: string
  readonly disabledAt?: number
}

export type KillSwitchListener = (status: KillSwitchStatus) => void

export interface KillSwitchOptions {
  /** Reject undeclared scopes (default true, fail closed). */
  readonly strictScopes?: boolean
  readonly clock?: Clock
}

export class KillSwitchRegistry {
  readonly #switches = new Map<KillSwitchScope, KillSwitchStatus>()
  readonly #listeners = new Set<KillSwitchListener>()
  readonly #strict: boolean
  readonly #clock: Clock

  constructor(options: KillSwitchOptions = {}) {
    this.#strict = options.strictScopes ?? true
    this.#clock = resolveClock(options.clock)
  }

  /** Declare a scope (idempotent; starts enabled). */
  declare(scope: KillSwitchScope, description?: string): void {
    if (this.#switches.has(scope)) return
    const status: KillSwitchStatus = { scope, enabled: true, ...(description === undefined ? {} : { reason: description }) }
    this.#switches.set(scope, status)
    this.#notify(status)
  }

  disable(scope: KillSwitchScope, reason: string, actor: string): void {
    if (typeof reason !== 'string' || reason.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'KillSwitchRegistry.disable: reason is required', { details: { scope } })
    }
    if (typeof actor !== 'string' || actor.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'KillSwitchRegistry.disable: actor is required', { details: { scope } })
    }
    const previous = this.#switches.get(scope)
    const status: KillSwitchStatus = { scope, enabled: false, reason, actor, disabledAt: this.#clock.now() }
    this.#switches.set(scope, status)
    if (previous === undefined || previous.enabled) this.#notify(status)
  }

  enable(scope: KillSwitchScope, actor: string, reason = 'operator re-enable'): void {
    const previous = this.#switches.get(scope)
    const status: KillSwitchStatus = { scope, enabled: true, reason }
    this.#switches.set(scope, status)
    if (previous === undefined || !previous.enabled) {
      this.#notify({ ...status, actor })
    }
  }

  /** Whether the scope may run. In strict mode an undeclared scope is an error. */
  isEnabled(scope: KillSwitchScope): boolean {
    this.#requireDeclared(scope)
    return this.#switches.get(scope)?.enabled ?? true
  }

  /** Throws `POLICY_DENIED` when the scope is disabled. */
  guard(scope: KillSwitchScope, context?: Readonly<Record<string, unknown>>): void {
    this.#requireDeclared(scope)
    const status = this.#switches.get(scope)
    if (status !== undefined && !status.enabled) {
      throw new SelfImpulseError(
        'POLICY_DENIED',
        `subsystem "${scope}" is disabled: ${status.reason ?? 'no reason recorded'}`,
        {
          details: {
            scope,
            reason: status.reason,
            actor: status.actor,
            disabledAt: status.disabledAt,
            ...context
          }
        }
      )
    }
  }

  status(scope: KillSwitchScope): KillSwitchStatus | undefined {
    return this.#switches.get(scope)
  }

  all(): readonly KillSwitchStatus[] {
    return [...this.#switches.values()]
  }

  disabledScopes(): readonly KillSwitchScope[] {
    return this.all()
      .filter((status) => !status.enabled)
      .map((status) => status.scope)
  }

  subscribe(listener: KillSwitchListener): () => void {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  #requireDeclared(scope: KillSwitchScope): void {
    if (this.#strict && !this.#switches.has(scope)) {
      throw new SelfImpulseError('INVALID_INPUT', `undeclared kill-switch scope "${scope}"`, {
        details: { scope }
      })
    }
  }

  #notify(status: KillSwitchStatus): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(status)
      } catch {
        // Listener isolation: a broken observer never breaks the switch.
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Lockdown ladder
// ---------------------------------------------------------------------------

export type LockdownLevel = 'normal' | 'restricted' | 'lockdown' | 'sealed'

/** Strictly increasing containment order. */
export const LOCKDOWN_ORDER: readonly LockdownLevel[] = ['normal', 'restricted', 'lockdown', 'sealed']

export type LockdownTrigger = 'blocked-input' | 'auth-flood' | 'tamper'

export interface LockdownEffects {
  readonly connectorsEnabled: boolean
  readonly outboundHttpFrozen: boolean
  readonly agentExecFrozen: boolean
  /** Restricted level: execution still possible, but only through approval. */
  readonly agentExecRequiresApproval: boolean
  readonly requiresUnlockProof: boolean
}

export interface LockdownOptions {
  /** Blocked inputs inside the window that escalate one level (default 5). */
  readonly blockedThreshold?: number
  readonly blockedWindowMs?: number
  /** Auth failures inside the window that escalate one level (default 10). */
  readonly authFloodThreshold?: number
  readonly authFloodWindowMs?: number
  /** Minimum time between de-escalations (default 30s). */
  readonly deEscalateCooldownMs?: number
  /** Security-event-free period required before de-escalation (default 300s). */
  readonly quietPeriodMs?: number
  /** Validator for a proof required to leave `sealed`. */
  readonly unlockProofValidator?: (proof: string) => boolean
  readonly clock?: Clock
}

export interface LockdownTransition {
  readonly from: LockdownLevel
  readonly to: LockdownLevel
  readonly at: number
  readonly reason: string
}

export type LockdownAuditHook = (transition: LockdownTransition) => void

interface TriggerWindow {
  readonly stamps: number[]
}

export class LockdownCoordinator {
  #level: LockdownLevel = 'normal'
  readonly #triggers = new Map<LockdownTrigger, TriggerWindow>()
  #lastStateChange: number
  #lastSecurityEvent: number
  readonly #blockedThreshold: number
  readonly #blockedWindowMs: number
  readonly #authThreshold: number
  readonly #authWindowMs: number
  readonly #cooldownMs: number
  readonly #quietMs: number
  readonly #clock: Clock
  readonly #hooks = new Set<LockdownAuditHook>()
  readonly #unlockProofValidator?: (proof: string) => boolean
  #pendingUnlockProof: string | null = null

  constructor(options: LockdownOptions = {}) {
    this.#blockedThreshold = Math.max(1, Math.floor(options.blockedThreshold ?? 5))
    this.#blockedWindowMs = Math.max(1, options.blockedWindowMs ?? 60_000)
    this.#authThreshold = Math.max(1, Math.floor(options.authFloodThreshold ?? 10))
    this.#authWindowMs = Math.max(1, options.authFloodWindowMs ?? 60_000)
    this.#cooldownMs = Math.max(0, options.deEscalateCooldownMs ?? 30_000)
    this.#quietMs = Math.max(0, options.quietPeriodMs ?? 300_000)
    this.#clock = resolveClock(options.clock)
    this.#unlockProofValidator = options.unlockProofValidator
    this.#lastStateChange = this.#clock.now()
    this.#lastSecurityEvent = this.#clock.now()
  }

  get currentLevel(): LockdownLevel {
    return this.#level
  }

  /** What the current level permits; the host binds these to real gates. */
  effects(): LockdownEffects {
    switch (this.#level) {
      case 'normal':
        return {
          connectorsEnabled: true,
          outboundHttpFrozen: false,
          agentExecFrozen: false,
          agentExecRequiresApproval: false,
          requiresUnlockProof: false
        }
      case 'restricted':
        return {
          connectorsEnabled: true,
          outboundHttpFrozen: false,
          agentExecFrozen: false,
          agentExecRequiresApproval: true,
          requiresUnlockProof: false
        }
      case 'lockdown':
        return {
          connectorsEnabled: false,
          outboundHttpFrozen: true,
          agentExecFrozen: true,
          agentExecRequiresApproval: true,
          requiresUnlockProof: false
        }
      case 'sealed':
        return {
          connectorsEnabled: false,
          outboundHttpFrozen: true,
          agentExecFrozen: true,
          agentExecRequiresApproval: true,
          requiresUnlockProof: true
        }
    }
  }

  /** Mirror the current effects onto a kill-switch registry. */
  applyToSwitches(switches: KillSwitchRegistry, actor = 'lockdown-coordinator'): void {
    const effects = this.effects()
    const reason = `lockdown level ${this.#level}`
    if (effects.outboundHttpFrozen) switches.disable('outbound-http', reason, actor)
    else switches.enable('outbound-http', actor, `lockdown level ${this.#level}`)
    if (effects.agentExecFrozen) switches.disable('agent-exec', reason, actor)
    else switches.enable('agent-exec', actor, `lockdown level ${this.#level}`)
  }

  /** Observe every transition (audit log). Returns an unsubscribe function. */
  onStateChange(hook: LockdownAuditHook): () => void {
    this.#hooks.add(hook)
    return () => {
      this.#hooks.delete(hook)
    }
  }

  /** Report a security event; escalates when a windowed policy trips. */
  report(kind: LockdownTrigger, at?: number, detail?: string): LockdownLevel {
    const now = at ?? this.#clock.now()
    this.#lastSecurityEvent = now
    if (kind === 'tamper') {
      this.#transition('sealed', now, detail ?? 'tamper signal')
      this.#resetWindows()
      return this.#level
    }
    const window = kind === 'blocked-input' ? this.#blockedWindowMs : this.#authWindowMs
    const threshold = kind === 'blocked-input' ? this.#blockedThreshold : this.#authThreshold
    let trigger = this.#triggers.get(kind)
    if (trigger === undefined) {
      trigger = { stamps: [] }
      this.#triggers.set(kind, trigger)
    }
    trigger.stamps.push(now)
    while (trigger.stamps.length > 0 && now - trigger.stamps[0]! > window) trigger.stamps.shift()
    if (trigger.stamps.length >= threshold) {
      this.#escalateOne(now, `${kind} count ${trigger.stamps.length} within ${window}ms${detail === undefined ? '' : ` (${detail})`}`)
      trigger.stamps.length = 0
    }
    return this.#level
  }

  /**
   * Submit an unlock proof while `sealed`. The operator callback decides;
   * without one the proof is refused outright. A validated proof is kept
   * until the next de-escalation attempt consumes it.
   */
  provideUnlockProof(proof: string): boolean {
    if (this.#level !== 'sealed') {
      throw new SelfImpulseError('INVALID_INPUT', 'unlock proof is only relevant in the sealed state', {
        details: { level: this.#level }
      })
    }
    if (this.#unlockProofValidator === undefined) {
      throw new SelfImpulseError('POLICY_DENIED', 'no unlock-proof validator is configured')
    }
    const accepted = this.#unlockProofValidator(proof)
    this.#pendingUnlockProof = accepted ? proof : null
    return accepted
  }

  /**
   * Attempt exactly one step of de-escalation. Requires the cooldown since
   * the last state change, the quiet period since the last security event,
   * and (from `sealed`) a previously validated unlock proof.
   */
  tryDeEscalate(at?: number): boolean {
    const now = at ?? this.#clock.now()
    if (this.#level === 'normal') return false
    if (now - this.#lastStateChange < this.#cooldownMs) return false
    if (now - this.#lastSecurityEvent < this.#quietMs) return false
    if (this.#level === 'sealed') {
      if (this.#pendingUnlockProof === null) return false
      this.#pendingUnlockProof = null
    }
    const index = LOCKDOWN_ORDER.indexOf(this.#level)
    this.#transition(
      LOCKDOWN_ORDER[index - 1]!,
      now,
      `de-escalation after ${this.#quietMs}ms quiet and ${this.#cooldownMs}ms cooldown`
    )
    return true
  }

  /** Time-driven de-escalation tick; returns true when a step happened. */
  tick(at?: number): boolean {
    return this.tryDeEscalate(at)
  }

  /** Operator override: jump to an explicit level (audited). */
  forceSet(level: LockdownLevel, reason: string, at?: number): void {
    if (!LOCKDOWN_ORDER.includes(level)) {
      throw new SelfImpulseError('INVALID_INPUT', 'unknown lockdown level', { details: { level } })
    }
    this.#transition(level, at ?? this.#clock.now(), `forced: ${reason}`)
    this.#resetWindows()
  }

  /**
   * Subscribe the coordinator to a threat bus: matching events feed
   * `report` as their trigger kind. Returns the unsubscribe function.
   */
  attachThreatBus(bus: ThreatBus): () => void {
    return bus.subscribe({}, (event: SecurityEvent) => {
      const kind = triggerForEvent(event)
      if (kind !== null) this.report(kind, event.at, `${event.kind} from ${event.subject}`)
    })
  }

  get state(): {
    readonly level: LockdownLevel
    readonly lastStateChangeAt: number
    readonly lastSecurityEventAt: number
    readonly proofPending: boolean
  } {
    return {
      level: this.#level,
      lastStateChangeAt: this.#lastStateChange,
      lastSecurityEventAt: this.#lastSecurityEvent,
      proofPending: this.#pendingUnlockProof !== null
    }
  }

  #escalateOne(now: number, reason: string): void {
    const index = LOCKDOWN_ORDER.indexOf(this.#level)
    if (index >= LOCKDOWN_ORDER.length - 1) return
    this.#transition(LOCKDOWN_ORDER[index + 1]!, now, reason)
  }

  #transition(to: LockdownLevel, now: number, reason: string): void {
    if (to === this.#level) return
    const from = this.#level
    this.#level = to
    this.#lastStateChange = now
    const transition: LockdownTransition = { from, to, at: now, reason }
    for (const hook of [...this.#hooks]) {
      try {
        hook(transition)
      } catch {
        // Audit hook isolation.
      }
    }
  }

  #resetWindows(): void {
    for (const trigger of this.#triggers.values()) trigger.stamps.length = 0
  }
}

/** Map a bus event to a lockdown trigger, or null when it is informational. */
function triggerForEvent(event: SecurityEvent): LockdownTrigger | null {
  switch (event.kind) {
    case 'tamper':
      return 'tamper'
    case 'auth-flood':
      return 'auth-flood'
    case 'rate-limited':
    case 'injection-detected':
    case 'ssrf-detected':
    case 'path-escape':
    case 'secret-detected':
    case 'waf-block':
      return 'blocked-input'
    default:
      return null
  }
}
