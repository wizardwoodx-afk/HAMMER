/**
 * SelfImpulse — Dynamic Island notifications.
 *
 * The island doubles as a transient notification surface: banners
 * that arrive, bloom the pill for a few seconds, then leave (either
 * promoting themselves to a live activity or vanishing). iOS does
 * this with every Face ID unlock and Apple Pay sheet — the island is
 * the notification, briefly.
 *
 * The queue is engine-side: notifications are first-class short-lived
 * activities with `residenceMs` lifetimes; a sweeper ends them when
 * their window passes. Priority follows the normal table, so a
 * notification never outranks a live call.
 */

import type { ActivityDescriptor, ActivityKind, ActivityPayload, IslandClock } from './types'

/** A notification is an activity descriptor plus its residence window. */
export interface IslandNotification<P extends ActivityKind = ActivityKind> {
  /** Stable id (dedupe on arrival). */
  readonly id: string
  readonly kind: P
  readonly payload: ActivityPayload<P>
  /** How long the banner lives before auto-ending (default 3500ms). */
  readonly residenceMs?: number
  /** Optional priority override. */
  readonly priority?: ActivityDescriptor['priority']
  /** Promote to a *persistent* activity instead of ending. */
  readonly promote?: boolean
}

/** Default banner lifetime. */
export const DEFAULT_RESIDENCE_MS = 3500

/** The max length of the visible notification queue. */
export const MAX_QUEUE = 4

/**
 * The notification queue — engine-adjacent, framework-free. Owns the
 * pending banners, their expiry timeline and the promote/decay rules.
 */
export class NotificationQueue {
  private pending: Map<string, { notification: IslandNotification; endsAt: number }> = new Map()
  private listeners: Set<() => void> = new Set()
  private clock: IslandClock
  /** History of shown notifications (id + kind + shown-at), capped. */
  private history: Array<{ id: string; kind: ActivityKind; at: number }> = []

  constructor(clock: IslandClock = { now: (): number => Date.now() }) {
    this.clock = clock
  }

  /** Enqueue a banner. Re-enqueuing an id refreshes its window. */
  push<P extends ActivityKind>(notification: IslandNotification<P>): void {
    if (this.pending.size >= MAX_QUEUE && !this.pending.has(notification.id)) {
      // Drop the oldest to make room — the island shows few things.
      const oldest = this.pending.keys().next().value
      if (oldest !== undefined) this.pending.delete(oldest)
    }
    this.pending.set(notification.id, {
      notification: notification as unknown as IslandNotification,
      endsAt: this.clock.now() + (notification.residenceMs ?? DEFAULT_RESIDENCE_MS)
    })
    this.emitChange()
  }

  /** End one banner now (tap-through, dismissal). */
  remove(id: string): boolean {
    const existed = this.pending.delete(id)
    if (existed) this.emitChange()
    return existed
  }

  /** Clear the queue. */
  clear(): void {
    this.pending.clear()
    this.emitChange()
  }

  /** Sweep expired banners; returns their ids (the provider ends them). */
  sweep(): string[] {
    const now = this.clock.now()
    const expired: string[] = []
    for (const [id, entry] of [...this.pending.entries()]) {
      if (now >= entry.endsAt) {
        this.pending.delete(id)
        expired.push(id)
      }
    }
    if (expired.length > 0) this.emitChange()
    return expired
  }

  /** The live banners in arrival order. */
  list(): IslandNotification[] {
    return [...this.pending.values()].map((e): IslandNotification => e.notification)
  }

  /** Whether an id is currently queued. */
  has(id: string): boolean {
    return this.pending.has(id)
  }

  /** The recent history (latest first, capped at 20). */
  recent(): ReadonlyArray<{ id: string; kind: ActivityKind; at: number }> {
    return [...this.history].reverse().slice(0, 20)
  }

  /** Record a shown notification in history (called by the provider). */
  record(id: string, kind: ActivityKind): void {
    this.history.push({ id, kind, at: this.clock.now() })
    if (this.history.length > 40) {
      this.history = this.history.slice(-40)
    }
  }

  /** Subscribe to queue changes. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return (): void => {
      this.listeners.delete(listener)
    }
  }

  private emitChange(): void {
    for (const listener of [...this.listeners]) {
      listener()
    }
  }
}

/**
 * Pure helper: should a notification promote to a persistent
 * activity or end when its window closes? Promotions are for
 * notifications that carry a live process (a delivery update); the
 * rest decay.
 */
export function promotesToActivity(notification: IslandNotification): boolean {
  if (notification.promote === true) return true
  // Kinds whose business is being live promote themselves.
  const liveKinds: ReadonlySet<ActivityKind> = new Set([
    'call',
    'audio',
    'timer',
    'stopwatch',
    'maps',
    'flight',
    'delivery',
    'ride',
    'recording',
    'voice-memo',
    'shareplay',
    'order',
    'agent-run',
    'build',
    'sync',
    'print',
    'burn',
    'hotspot'
  ])
  return liveKinds.has(notification.kind)
}

/**
 * Pure helper: the queue-order comparator — newest first within the
 * visible set (the newest banner takes the pill, the rest bubble).
 */
export function newestFirst(
  a: { endsAt: number },
  b: { endsAt: number }
): number {
  // A later endsAt = pushed later (same residence) → newer.
  return b.endsAt - a.endsAt
}
