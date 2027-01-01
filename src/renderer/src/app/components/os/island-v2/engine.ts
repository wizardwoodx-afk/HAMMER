/**
 * SelfImpulse — Dynamic Island activity engine.
 *
 * The ActivityKit analogue: a framework-independent class that owns
 * every live activity's lifecycle. React components never mutate
 * activity state directly — they call `engine.start()`, `engine.update()`,
 * `engine.updateState()` and `engine.end()`, exactly like an iOS app
 * calls into ActivityKit. The engine then:
 *
 *   1. validates the request (id present, payload not a stale handle),
 *   2. applies grouping — same `group` replaces its predecessor,
 *   3. recomputes pill precedence by priority then relevance,
 *   4. assigns slots (attached pill vs detached bubbles),
 *   5. emits change events the store subscribes to,
 *   6. prunes staleness (past `staleDate` dims) and the 8-hour hard
 *      limit Apple enforces on Live Activities.
 *
 * The engine is deliberately React-free so it can drive previews,
 * tests, and the SSR-safe store with the same semantics.
 */

import type {
  ActivityDescriptor,
  ActivityEndDisposition,
  ActivityEvent,
  ActivityKind,
  ActivityPayload,
  ActivityPhase,
  ActivityRecord,
  IslandClock,
  IslandSlot
} from './types'

/* --------------------------------------------------------- constants -- */

/** Numeric weights backing ActivityPriority. */
export const PRIORITY_WEIGHT = {
  critical: 400,
  urgent: 300,
  normal: 200,
  low: 100,
  ambient: 50
} as const

/** Apple's hard ceiling: activities may live at most 8 hours. */
export const MAX_ACTIVITY_LIFETIME_MS = 8 * 60 * 60 * 1000

/** Ended records stay queryable this long (ActivityKit: 4 hours). */
export const ENDED_RETENTION_MS = 4 * 60 * 60 * 1000

/** Default relevance when a start carries none. */
const DEFAULT_RELEVANCE = 0.5

/** Engine event listener contract. */
export type ActivityListener = (event: ActivityEvent) => void

/** Group key: activities with the same group replace each other. */
function groupKeyOf(descriptor: ActivityDescriptor): string {
  return descriptor.group ?? descriptor.kind
}

/** System clock adapter — swappable in tests. */
export const systemClock: IslandClock = {
  now: (): number => Date.now()
}

/* ----------------------------------------------------------- engine --- */

/**
 * The Dynamic Island engine. One instance per island surface; the
 * provider creates it and the store mirrors it into React state.
 */
export class ActivityEngine {
  private records: Map<string, ActivityRecord> = new Map()
  private listeners: Set<ActivityListener> = new Set()
  private clock: IslandClock
  private endedDispositions: Map<string, ActivityEndDisposition> = new Map()

  constructor(clock: IslandClock = systemClock) {
    this.clock = clock
  }

  /* ---------------------------------------------------- lifecycle ----- */

  /**
   * Start (or restart) an activity. If an existing record shares the
   * id it is *updated* in place (ActivityKit semantics: a start with
   * a known id refreshes content). If another *group* member exists
   * it is ended first — a new navigation route replaces the old one.
   */
  start<P extends ActivityKind>(
    descriptor: ActivityDescriptor & { kind: P },
    payload: ActivityPayload<P>
  ): ActivityRecord<ActivityPayload<P>> {
    if (!descriptor.id) {
      throw new Error('ActivityEngine.start: descriptor.id is required')
    }
    if (descriptor.relevanceScore !== undefined) {
      const r = descriptor.relevanceScore
      if (r < 0 || r > 1) {
        throw new Error('ActivityEngine.start: relevanceScore must be within 0..1')
      }
    }
    const now = this.clock.now()

    // Group replacement: end same-group predecessors (silently, so
    // the pill morphs rather than stacking).
    for (const existing of this.records.values()) {
      if (
        existing.id !== descriptor.id &&
        existing.phase !== 'ended' &&
        groupKeyOf(existing) === groupKeyOf(descriptor)
      ) {
        this.end(existing.id, { disposition: 'default' })
      }
    }

    const previous = this.records.get(descriptor.id)
    if (previous !== undefined && previous.phase !== 'ended') {
      // Re-start on a live id = content refresh.
      const refreshed = this.update(descriptor.id, payload, descriptor)
      if (refreshed !== undefined) {
        return refreshed as ActivityRecord<ActivityPayload<P>>
      }
    }
    if (previous !== undefined && previous.phase === 'ended' && this.wasDismissed(descriptor.id)) {
      // The user swiped this activity away for good — a start is refused.
      return previous as unknown as ActivityRecord<ActivityPayload<P>>
    }

    const record: ActivityRecord<ActivityPayload<P>> = {
      ...descriptor,
      priority: descriptor.priority ?? defaultPriorityFor(descriptor.kind),
      group: descriptor.group ?? descriptor.kind,
      staleDate: descriptor.staleDate ?? now + MAX_ACTIVITY_LIFETIME_MS,
      relevanceScore: descriptor.relevanceScore ?? DEFAULT_RELEVANCE,
      payload,
      phase: 'active',
      startedAt: now,
      updatedAt: now,
      slot: 'attached',
      revision: 1
    }
    this.records.set(record.id, record as unknown as ActivityRecord)
    this.emit({ type: 'started', id: record.id, kind: record.kind, at: now })
    this.assignSlots()
    return record
  }

  /**
   * Update an activity's content (the ActivityKit `update` call).
   * Bumps revision and emits `updated`. Unknown ids are a no-op
   * returning undefined — silent because iOS drops orphan updates.
   */
  update<P extends ActivityKind>(
    id: string,
    payload: ActivityPayload<P>,
    descriptorPatch?: Partial<ActivityDescriptor & { kind: P }>
  ): ActivityRecord<ActivityPayload<P>> | undefined {
    return this.applyUpdate(id, payload, descriptorPatch, 'updated')
  }

  /** Shared mutation path for update + updateState. */
  private applyUpdate<P extends ActivityKind>(
    id: string,
    payload: ActivityPayload<P>,
    descriptorPatch: Partial<ActivityDescriptor & { kind: P }> | undefined,
    eventType: 'updated' | 'state'
  ): ActivityRecord<ActivityPayload<P>> | undefined {
    const record = this.records.get(id)
    if (record === undefined || record.phase === 'ended') return undefined
    const now = this.clock.now()
    record.payload = payload
    record.updatedAt = now
    record.revision += 1
    if (descriptorPatch !== undefined) {
      if (descriptorPatch.priority !== undefined) {
        ;(record as { priority: ActivityRecord['priority'] }).priority = descriptorPatch.priority
      }
      if (descriptorPatch.relevanceScore !== undefined) {
        ;(record as { relevanceScore: number }).relevanceScore = descriptorPatch.relevanceScore
      }
      if (descriptorPatch.staleDate !== undefined) {
        ;(record as { staleDate: number }).staleDate = descriptorPatch.staleDate
      }
      if (descriptorPatch.group !== undefined) {
        ;(record as { group: string }).group = descriptorPatch.group
      }
    }
    this.emit({ type: eventType, id: record.id, kind: record.kind, at: now })
    this.assignSlots()
    return record as unknown as ActivityRecord<ActivityPayload<P>> | undefined
  }

  /**
   * Update with a *new payload* and a state transition at once — the
   * ActivityKit `updateState` call (e.g. delivery Preparing → On the
   * way). Emits a `state` event rather than `updated`.
   */
  updateState<P extends ActivityKind>(
    id: string,
    payload: ActivityPayload<P>,
    descriptorPatch?: Partial<ActivityDescriptor & { kind: P }>
  ): ActivityRecord<ActivityPayload<P>> | undefined {
    return this.applyUpdate(id, payload, descriptorPatch, 'state')
  }

  /**
   * End an activity. The record lingers in `ended` phase for the
   * retention window (dismissal animation) then is dropped.
   * `dismissed` marks the id so a later start is refused — the user
   * swiped this one away for good.
   */
  end(id: string, request?: { disposition?: ActivityEndDisposition }): ActivityRecord | undefined {
    const record = this.records.get(id)
    if (record === undefined || record.phase === 'ended') return undefined
    const disposition = request?.disposition ?? 'default'
    const now = this.clock.now()
    record.phase = 'ended'
    record.updatedAt = now
    this.endedDispositions.set(id, disposition)
    this.emit({ type: 'ended', id: record.id, kind: record.kind, at: now })
    this.assignSlots()
    return record
  }

  /**
   * End every active activity (the "clear all" the playground and the
   * notification center expose). Returns the ids ended.
   */
  endAll(): string[] {
    const ended: string[] = []
    for (const record of [...this.records.values()]) {
      if (record.phase !== 'ended') {
        this.end(record.id, { disposition: 'default' })
        ended.push(record.id)
      }
    }
    return ended
  }

  /* ------------------------------------------------------- queries ---- */

  /** A snapshot of every live (non-ended) record, pill-ordered. */
  active(): ActivityRecord[] {
    this.sweep()
    return [...this.records.values()]
      .filter((r): boolean => r.phase !== 'ended')
      .sort(compareRecords)
  }

  /** Records including recently ended (for the dismissal animation). */
  includingEnded(): ActivityRecord[] {
    this.sweep()
    return [...this.records.values()].sort(compareRecords)
  }

  /** One record by id, any phase. */
  get(id: string): ActivityRecord | undefined {
    return this.records.get(id)
  }

  /** Whether the user dismissed this id permanently. */
  wasDismissed(id: string): boolean {
    return this.endedDispositions.get(id) === 'dismissed'
  }

  /** How many detached bubbles the current stack needs. */
  bubbleCount(): number {
    return Math.max(0, this.active().length - 1)
  }

  /** The primary (pill-attached) activity, if any. */
  primary(): ActivityRecord | undefined {
    return this.active()[0]
  }

  /** Activities currently rendered as detached bubbles. */
  secondaries(): ActivityRecord[] {
    return this.active().slice(1)
  }

  /** True when any record exists with the given kind. */
  hasKind(kind: ActivityKind): boolean {
    return [...this.records.values()].some((r): boolean => r.kind === kind && r.phase !== 'ended')
  }

  /** Records of one kind (e.g. every timer). */
  byKind(kind: ActivityKind): ActivityRecord[] {
    return this.active().filter((r): boolean => r.kind === kind)
  }

  /* ------------------------------------------------------- staleness -- */

  /**
   * Sweep: mark records past their staleness date as `stale`, and
   * drop ended records past the retention window. Runs lazily inside
   * queries; the provider also calls it on an interval.
   */
  sweep(): void {
    const now = this.clock.now()
    for (const [id, record] of [...this.records.entries()]) {
      if (record.phase === 'ended') {
        if (now - record.updatedAt > ENDED_RETENTION_MS) {
          this.records.delete(id)
        }
        continue
      }
      if (record.phase === 'active' && record.staleDate !== undefined && now > record.staleDate) {
        record.phase = 'stale'
        this.emit({ type: 'stale', id: record.id, kind: record.kind, at: now })
      } else if (record.phase === 'stale') {
        // A later update refreshed content — revive.
        if (record.staleDate !== undefined && now <= record.staleDate) {
          record.phase = 'active'
        }
      }
      // The 8-hour hard ceiling Apple enforces. (Phase here is
      // necessarily active or stale — ended records `continue` above.)
      if (now - record.startedAt > MAX_ACTIVITY_LIFETIME_MS) {
        this.emit({ type: 'ended', id: record.id, kind: record.kind, at: now })
        record.phase = 'ended'
        record.updatedAt = now
      }
    }
  }

  /** Force-expire everything past the lifetime ceiling right now. */
  expireOverdue(): number {
    const now = this.clock.now()
    let expired = 0
    for (const record of this.records.values()) {
      if (record.phase !== 'ended' && now - record.startedAt > MAX_ACTIVITY_LIFETIME_MS) {
        this.end(record.id, { disposition: 'default' })
        expired += 1
      }
    }
    return expired
  }

  /* --------------------------------------------------------- events --- */

  /** Subscribe to lifecycle events. Returns an unsubscribe. */
  subscribe(listener: ActivityListener): () => void {
    this.listeners.add(listener)
    return (): void => {
      this.listeners.delete(listener)
    }
  }

  private emit(event: ActivityEvent): void {
    for (const listener of [...this.listeners]) {
      listener(event)
    }
  }

  /* ------------------------------------------------------- slots ------ */

  /**
   * Recompute slot assignment after any mutation. The ordering rule
   * mirrors iOS: priority first, then relevance, then recency.
   * Slot 0 (attached pill) goes to the head; others become bubbles.
   */
  private assignSlots(): void {
    const active = [...this.records.values()]
      .filter((r): boolean => r.phase !== 'ended')
      .sort(compareRecords)
    active.forEach((record, index): void => {
      record.slot =
        index === 0 ? 'attached' : index === 1 ? 'detached-trailing' : 'detached-leading'
    })
  }

  /** Test seam: replace the clock. */
  setClock(clock: IslandClock): void {
    this.clock = clock
  }

  /** Test seam: wipe everything. */
  reset(): void {
    this.records.clear()
    this.endedDispositions.clear()
  }
}

/* -------------------------------------------------------- ordering ---- */

/**
 * Total order over records for pill precedence:
 *   1. priority weight (descending),
 *   2. relevance score (descending),
 *   3. most recently updated (descending).
 * Stable enough that identical records keep insertion order.
 */
export function compareRecords(a: ActivityRecord, b: ActivityRecord): number {
  const weightA = PRIORITY_WEIGHT[a.priority ?? 'normal']
  const weightB = PRIORITY_WEIGHT[b.priority ?? 'normal']
  if (weightA !== weightB) return weightB - weightA
  const relA = a.relevanceScore ?? DEFAULT_RELEVANCE
  const relB = b.relevanceScore ?? DEFAULT_RELEVANCE
  if (relA !== relB) return relB - relA
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt
  return a.id.localeCompare(b.id)
}

/* --------------------------------------------------------- helpers ---- */

/**
 * The default priority per kind — what `start()` falls back to when
 * the caller does not pass one. Encodes Apple's real precedence
 * (calls and recording above navigation above media above badges).
 */
export const DEFAULT_PRIORITY = {
  call: 'critical',
  faceid: 'critical',
  applepay: 'critical',
  recording: 'critical',
  'voice-memo': 'urgent',
  maps: 'urgent',
  timer: 'urgent',
  delivery: 'urgent',
  translate: 'urgent',
  audio: 'normal',
  sports: 'normal',
  flight: 'normal',
  ride: 'normal',
  findmy: 'normal',
  shareplay: 'normal',
  weather: 'normal',
  order: 'normal',
  'agent-run': 'normal',
  build: 'normal',
  sync: 'normal',
  print: 'low',
  burn: 'low',
  charging: 'low',
  hotspot: 'low',
  airpods: 'low',
  airdrop: 'low',
  focus: 'low',
  'wallet-key': 'low',
  silent: 'ambient',
  flashlight: 'ambient',
  privacy: 'ambient'
} as const satisfies Record<string, unknown>

/** Narrow: the subset of kinds the ambient priority table covers. */
type AmbientKey = 'silent' | 'flashlight' | 'privacy'

/** Look up the default priority for a kind ('wallet-key' style ids included). */
export function defaultPriorityFor(kind: ActivityKind): ActivityRecord['priority'] {
  const table = DEFAULT_PRIORITY as Record<string, ActivityRecord['priority']>
  return table[kind] ?? 'normal'
}

/** The ambient-only kinds, exported for tests and the playground. */
export const AMBIENT_KINDS: readonly AmbientKind[] = ['silent', 'flashlight', 'privacy']
type AmbientKind = AmbientKey

/**
 * Slot label for humans — used by tests and debug overlays.
 */
export function describeSlot(slot: IslandSlot): string {
  switch (slot) {
    case 'attached':
      return 'pill'
    case 'detached-leading':
      return 'bubble (leading)'
    case 'detached-trailing':
      return 'bubble (trailing)'
  }
}

/**
 * Phase label for humans — used by tests and debug overlays.
 */
export function describePhase(phase: ActivityPhase): string {
  switch (phase) {
    case 'active':
      return 'Active'
    case 'stale':
      return 'Stale'
    case 'ended':
      return 'Ended'
  }
}
