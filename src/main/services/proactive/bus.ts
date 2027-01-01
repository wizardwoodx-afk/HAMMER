/**
 * The trigger bus: one place every wake enters the engine.
 *
 * The bus owns normalisation and the debounce. Observers must not each invent
 * their own "did I just see this" logic — that is how a watcher re-raises the
 * same finding six times per minute. A trigger with a `key` that fired inside
 * its cooldown window is dropped here, counted, and never reaches a handler.
 *
 * Nothing in this file may import Electron or the app store; the service wires
 * the real sources in, tests wire a fake clock.
 */
import { randomUUID } from 'node:crypto'
import type { TriggerEvent, TriggerInput, TriggerKind } from './types'

export type TriggerHandler = (event: TriggerEvent) => void

interface Registration {
  kind: TriggerKind | undefined
  fn: TriggerHandler
}

export interface BusDeps {
  /** Injectable clock so tests advance time without waiting for it. */
  now: () => number
  idFactory?: () => string
  /** Cap on the dedupe memory; oldest keys fall out first. */
  maxKeys?: number
}

export class TriggerBus {
  private handlers: Registration[] = []
  /** key -> last accepted occurrence (ms). */
  private recent = new Map<string, number>()
  private dropped = 0

  constructor(private readonly deps: BusDeps) {}

  /** Subscribe to one kind, or to everything when `kind` is omitted.
   *  Returns the unsubscribe, because `stop()` has to be real. */
  subscribe(kind: TriggerKind | undefined, fn: TriggerHandler): () => void {
    const registration: Registration = { kind, fn }
    this.handlers.push(registration)
    return () => {
      this.handlers = this.handlers.filter((item) => item !== registration)
    }
  }

  /**
   * Publish one wake. Returns the normalised event when it was let through and
   * null when the debounce swallowed it, so callers can count both.
   */
  publish(input: TriggerInput): TriggerEvent | null {
    const now = input.occurredAt ?? this.deps.now()
    const key =
      input.key ??
      [input.kind, input.taskId ?? '', input.workspacePath ?? '', String(input.payload?.event ?? '')]
        .join(':')
        .toLowerCase()
    const cooldownMs = Math.max(0, input.cooldownMs ?? 0)

    const last = this.recent.get(key)
    if (last !== undefined && cooldownMs > 0 && now - last < cooldownMs) {
      this.dropped += 1
      return null
    }

    this.recent.set(key, now)
    // Touch-reset so the map evicts the genuinely oldest key, not a random one.
    this.recent.delete(key)
    this.recent.set(key, now)
    const maxKeys = this.deps.maxKeys ?? 512
    while (this.recent.size > maxKeys) {
      const oldest = this.recent.keys().next()
      if (oldest.done) break
      this.recent.delete(oldest.value)
    }

    const event: TriggerEvent = {
      id: (this.deps.idFactory ?? (() => `trg_${randomUUID()}`))(),
      kind: input.kind,
      occurredAt: now,
      key,
      cooldownMs,
      payload: input.payload ?? {},
      taskId: input.taskId,
      workspacePath: input.workspacePath
    }

    for (const registration of [...this.handlers]) {
      if (registration.kind && registration.kind !== event.kind) continue
      try {
        registration.fn(event)
      } catch {
        // A failing handler must not break the other handlers or the caller's
        // pulse; the engine logs its own failures through the activity log.
      }
    }
    return event
  }

  /** How many wakes the debounce swallowed since construction. */
  droppedCount(): number {
    return this.dropped
  }

  /** Test/lifecycle seam: forget the debounce memory. */
  resetDedupe(): void {
    this.recent.clear()
  }
}
