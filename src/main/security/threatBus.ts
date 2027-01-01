/**
 * SelfImpulse — the security event spine.
 *
 * {@link ThreatBus} is the typed publish/subscribe point every defense module
 * reports through. Evidence is redacted with the app's own secret redactor
 * before dispatch: a security log that leaks the API key it is reporting
 * would be its own incident. Subscribers filter by event kind and minimum
 * severity; an optional audit sink receives every event; a broken observer
 * is isolated and reported, never allowed to break the security path.
 *
 * {@link CorrelationEngine} sits on top of the bus: "N events of kind X from
 * subject Y inside Z ms → policy P". Windows are per rule and subject,
 * re-arm after firing, and are TTL-swept so unique subjects cannot grow
 * memory without bound.
 */

import { randomBytes } from 'node:crypto'
import { SelfImpulseError } from '@shared/contracts'
import { resolveClock, type Clock } from './clock'
import { redactText } from './redaction'

export type SecurityEventKind =
  | 'rate-limited'
  | 'injection-detected'
  | 'ssrf-detected'
  | 'path-escape'
  | 'secret-detected'
  | 'pii-disclosure'
  | 'anomaly'
  | 'lockdown-transition'
  | 'kill-switch'
  | 'tamper'
  | 'auth-flood'
  | 'challenge-required'
  | 'waf-block'
  | 'custom'

export interface SecurityEvent {
  readonly id: string
  readonly kind: SecurityEventKind
  /** 0-100, clamped on publish. */
  readonly severity: number
  readonly subject: string
  readonly at: number
  /** Evidence after redaction; never the raw secret. */
  readonly evidence: string
  readonly meta?: Readonly<Record<string, unknown>>
}

export interface SecurityEventInput {
  readonly kind: SecurityEventKind
  readonly severity: number
  readonly subject: string
  readonly at?: number
  readonly evidence?: string
  readonly meta?: Readonly<Record<string, unknown>>
}

/** Append-only destination for every published event. */
export interface AuditSink {
  write(event: SecurityEvent): void | Promise<void>
}

export interface SubscriptionFilter {
  /** Only these kinds (empty/absent = all). */
  readonly kinds?: readonly SecurityEventKind[]
  /** Only events at or above this severity. */
  readonly minSeverity?: number
}

export type SecurityEventListener = (event: SecurityEvent) => void

export interface ThreatBusOptions {
  readonly clock?: Clock
  readonly auditSink?: AuditSink
  /** Extra scrubber applied after the built-in secret redaction. */
  readonly redactor?: (evidence: string) => string
  readonly onError?: (error: unknown, source: 'sink' | 'listener') => void
}

interface Subscription {
  readonly filter: SubscriptionFilter
  readonly listener: SecurityEventListener
}

export class ThreatBus {
  readonly #subscriptions = new Set<Subscription>()
  readonly #clock: Clock
  readonly #auditSink?: AuditSink
  readonly #redactor?: (evidence: string) => string
  readonly #onError?: (error: unknown, source: 'sink' | 'listener') => void
  #published = 0

  constructor(options: ThreatBusOptions = {}) {
    this.#clock = resolveClock(options.clock)
    this.#auditSink = options.auditSink
    this.#redactor = options.redactor
    this.#onError = options.onError
  }

  /** Register a filtered listener; the returned function unsubscribes. */
  subscribe(filter: SubscriptionFilter, listener: SecurityEventListener): () => void {
    if (typeof listener !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'ThreatBus.subscribe: listener must be a function')
    }
    const subscription: Subscription = { filter, listener }
    this.#subscriptions.add(subscription)
    return () => {
      this.#subscriptions.delete(subscription)
    }
  }

  /**
   * Dispatch one event. Returns the exact event object that was handed to
   * observers (with evidence already redacted).
   */
  publish(input: SecurityEventInput): SecurityEvent {
    if (input === null || typeof input !== 'object' || typeof input.kind !== 'string') {
      throw new SelfImpulseError('INVALID_INPUT', 'ThreatBus.publish: event kind is required')
    }
    if (typeof input.subject !== 'string' || input.subject.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'ThreatBus.publish: event subject is required', {
        details: { kind: input.kind }
      })
    }
    if (!Number.isFinite(input.severity)) {
      throw new SelfImpulseError('INVALID_INPUT', 'ThreatBus.publish: severity must be a finite number', {
        details: { kind: input.kind }
      })
    }
    const event: SecurityEvent = {
      id: `sec_${randomBytes(9).toString('hex')}`,
      kind: input.kind,
      severity: Math.max(0, Math.min(100, Math.round(input.severity))),
      subject: input.subject,
      at: input.at ?? this.#clock.now(),
      evidence: this.#scrub(input.evidence ?? ''),
      ...(input.meta === undefined ? {} : { meta: input.meta })
    }
    this.#published++

    for (const { filter, listener } of [...this.#subscriptions]) {
      if (!matches(filter, event)) continue
      try {
        listener(event)
      } catch (error) {
        this.#onError?.(error, 'listener')
      }
    }

    if (this.#auditSink !== undefined) {
      try {
        const pending = this.#auditSink.write(event)
        if (pending !== undefined && typeof (pending as Promise<void>).catch === 'function') {
          void (pending as Promise<void>).catch((error) => this.#onError?.(error, 'sink'))
        }
      } catch (error) {
        this.#onError?.(error, 'sink')
      }
    }
    return event
  }

  get published(): number {
    return this.#published
  }

  #scrub(evidence: string): string {
    let out = redactText(evidence)
    if (this.#redactor !== undefined) out = this.#redactor(out)
    return out
  }
}

function matches(filter: SubscriptionFilter, event: SecurityEvent): boolean {
  if (filter.kinds !== undefined && filter.kinds.length > 0 && !filter.kinds.includes(event.kind)) return false
  if (filter.minSeverity !== undefined && event.severity < filter.minSeverity) return false
  return true
}

// ---------------------------------------------------------------------------
// Correlation
// ---------------------------------------------------------------------------

export interface CorrelationRule {
  readonly id: string
  /** Event kinds that count toward this rule (at least one). */
  readonly kinds: readonly SecurityEventKind[]
  /** Restrict to one subject, or omit/'*' for any. */
  readonly subject?: string
  readonly windowMs: number
  readonly threshold: number
  /** Policy label surfaced on the trigger (e.g. 'escalate-lockdown'). */
  readonly action?: string
}

export interface CorrelationTrigger {
  readonly ruleId: string
  readonly subject: string
  readonly kind: SecurityEventKind
  readonly count: number
  readonly windowMs: number
  readonly at: number
  readonly action?: string
}

export interface CorrelationEngineOptions {
  readonly clock?: Clock
  /** Idle TTL for per-rule windows (default 10 minutes). */
  readonly ttlMs?: number
}

interface CorrelationWindow {
  readonly stamps: number[]
  lastSeen: number
}

export type CorrelationHandler = (trigger: CorrelationTrigger) => void

export class CorrelationEngine {
  readonly #rules: readonly CorrelationRule[]
  readonly #windows = new Map<string, CorrelationWindow>()
  readonly #handlers = new Set<CorrelationHandler>()
  readonly #clock: Clock
  readonly #ttlMs: number

  constructor(rules: readonly CorrelationRule[], options: CorrelationEngineOptions = {}) {
    if (!Array.isArray(rules) || rules.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'CorrelationEngine: rules must be a non-empty array')
    }
    const ids = new Set<string>()
    for (const rule of rules) {
      if (typeof rule?.id !== 'string' || rule.id.length === 0 || ids.has(rule.id)) {
        throw new SelfImpulseError('INVALID_INPUT', 'CorrelationEngine: rule ids must be unique and non-empty', {
          details: { rule: rule?.id }
        })
      }
      ids.add(rule.id)
      if (!Array.isArray(rule.kinds) || rule.kinds.length === 0) {
        throw new SelfImpulseError('INVALID_INPUT', `CorrelationEngine: rule ${rule.id} needs at least one kind`)
      }
      if (!Number.isSafeInteger(rule.windowMs) || rule.windowMs <= 0) {
        throw new SelfImpulseError('INVALID_INPUT', `CorrelationEngine: rule ${rule.id} windowMs must be positive`)
      }
      if (!Number.isSafeInteger(rule.threshold) || rule.threshold < 1) {
        throw new SelfImpulseError('INVALID_INPUT', `CorrelationEngine: rule ${rule.id} threshold must be >= 1`)
      }
    }
    this.#rules = rules
    this.#clock = resolveClock(options.clock)
    this.#ttlMs = options.ttlMs ?? 600_000
  }

  /** Register a callback for every trigger; the returned function detaches it. */
  onTrigger(handler: CorrelationHandler): () => void {
    this.#handlers.add(handler)
    return () => {
      this.#handlers.delete(handler)
    }
  }

  /**
   * Feed one event. Returns the triggers it completed (each also delivered
   * to registered handlers). A fired window is cleared so sustained abuse
   * re-triggers instead of firing once.
   */
  observe(event: SecurityEvent, at?: number): readonly CorrelationTrigger[] {
    const now = at ?? event.at ?? this.#clock.now()
    const fired: CorrelationTrigger[] = []
    for (const rule of this.#rules) {
      if (!rule.kinds.includes(event.kind)) continue
      if (rule.subject !== undefined && rule.subject !== '*' && rule.subject !== event.subject) continue
      const key = `${rule.id}|${event.subject}`
      let window = this.#windows.get(key)
      if (window === undefined || now - window.lastSeen > this.#ttlMs) {
        window = { stamps: [], lastSeen: now }
        this.#windows.set(key, window)
      }
      window.stamps.push(now)
      window.lastSeen = now
      while (window.stamps.length > 0 && now - window.stamps[0]! > rule.windowMs) window.stamps.shift()
      if (window.stamps.length >= rule.threshold) {
        const trigger: CorrelationTrigger = {
          ruleId: rule.id,
          subject: event.subject,
          kind: event.kind,
          count: window.stamps.length,
          windowMs: rule.windowMs,
          at: now,
          ...(rule.action === undefined ? {} : { action: rule.action })
        }
        window.stamps.length = 0 // re-arm
        fired.push(trigger)
        for (const handler of [...this.#handlers]) {
          try {
            handler(trigger)
          } catch {
            // Handler isolation: a broken observer must not break detection.
          }
        }
      }
    }
    return fired
  }

  /** In-window count for one rule/subject pair (introspection and tests). */
  countFor(ruleId: string, subject: string): number {
    return this.#windows.get(`${ruleId}|${subject}`)?.stamps.length ?? 0
  }

  /** Drop windows idle past the TTL; returns removed count. */
  sweep(at?: number): number {
    const now = at ?? this.#clock.now()
    let removed = 0
    for (const [key, window] of this.#windows) {
      if (now - window.lastSeen > this.#ttlMs) {
        this.#windows.delete(key)
        removed++
      }
    }
    return removed
  }

  trackedWindows(): number {
    return this.#windows.size
  }
}
