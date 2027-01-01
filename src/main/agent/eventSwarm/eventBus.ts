import { randomUUID } from 'node:crypto'
import type { EngineId } from '@shared/engines'
import {
  EVENT_SEVERITIES,
  EVENT_SEVERITY_RANK,
  EVENT_SWARM_TYPES,
  type EventBusOptions,
  type EventBusPublishResult,
  type EventBusStats,
  type EventSeverity,
  type EventSubscriber,
  type EventSubscriptionFilter,
  type EventSwarmType,
  type OverflowStrategy,
  type SwarmEvent,
  type SwarmEventInput
} from './types'

const VALID_EVENT_TYPES: ReadonlySet<string> = new Set(EVENT_SWARM_TYPES)
const VALID_SEVERITIES: ReadonlySet<string> = new Set(EVENT_SEVERITIES)
const DEFAULT_CAPACITY = 512
const DEFAULT_MAX_QUEUE_DEPTH = 256
const DEFAULT_SUBSCRIBER_TIMEOUT_MS = 5_000

interface Subscription {
  readonly id: string
  readonly filter?: EventSubscriptionFilter
  readonly handler: EventSubscriber
}

export function isSwarmEventType(value: unknown): value is EventSwarmType {
  return typeof value === 'string' && VALID_EVENT_TYPES.has(value)
}

export function isEventSeverity(value: unknown): value is EventSeverity {
  return typeof value === 'string' && VALID_SEVERITIES.has(value)
}

function isEngineId(value: unknown): value is EngineId {
  return value === 'personal' || value === 'work'
}

function cloneEvent<TPayload>(event: SwarmEvent<TPayload>): SwarmEvent<TPayload> {
  return {
    ...event,
    payload:
      event.payload && typeof event.payload === 'object'
        ? (structuredCloneSafe(event.payload) as TPayload)
        : event.payload
  }
}

function structuredCloneSafe<T>(value: T): T {
  try {
    return structuredClone(value)
  } catch {
    return value
  }
}

function defaultDedupeKey(input: SwarmEventInput): string {
  const parts = [
    input.engine,
    input.type,
    input.source ?? 'system',
    input.workspaceId ?? '',
    input.agentId ?? '',
    input.parentRunId ?? ''
  ]
  return parts.join(':').toLowerCase()
}

function matchesFilter(event: SwarmEvent, filter?: EventSubscriptionFilter): boolean {
  if (!filter) return true
  if (filter.eventTypes && filter.eventTypes.length > 0) {
    if (!filter.eventTypes.includes(event.type)) return false
  }
  if (filter.engines && filter.engines.length > 0) {
    if (!filter.engines.includes(event.engine)) return false
  }
  if (filter.minSeverity !== undefined) {
    if (EVENT_SEVERITY_RANK[event.severity] < EVENT_SEVERITY_RANK[filter.minSeverity]) {
      return false
    }
  }
  return true
}

/**
 * Ring-buffered, backpressure-safe, subscriber-isolated async event bus.
 *
 * Guarantees:
 * - Fixed-size circular buffer retains the most recent `capacity` events.
 * - Bounded in-flight subscriber queue prevents memory exhaustion under bursty producers.
 * - Each subscriber runs inside isolation (sync throws, rejected promises, and
 *   timeouts are caught, counted, and never break sibling subscribers).
 */
export class EventBus {
  readonly capacity: number
  readonly maxQueueDepth: number
  readonly overflowStrategy: OverflowStrategy
  readonly subscriberTimeoutMs: number

  private readonly clock: () => number
  private readonly idFactory: (prefix: string) => string

  private readonly ring: Array<SwarmEvent | undefined>
  private ringHead = 0
  private ringSize = 0

  private readonly subscriptions = new Map<string, Subscription>()
  private readonly activeDeliveries = new Set<Promise<void>>()
  private pendingDeliveries = 0

  private disposed = false
  private published = 0
  private rejected = 0
  private evicted = 0
  private subscriberErrors = 0
  private subscriberTimeouts = 0

  constructor(options: EventBusOptions = {}) {
    this.capacity = Math.max(1, Math.floor(options.capacity ?? DEFAULT_CAPACITY))
    this.maxQueueDepth = Math.max(1, Math.floor(options.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH))
    this.overflowStrategy = options.overflowStrategy ?? 'drop_oldest'
    this.subscriberTimeoutMs = Math.max(
      0,
      Math.floor(options.subscriberTimeoutMs ?? DEFAULT_SUBSCRIBER_TIMEOUT_MS)
    )
    this.clock = options.clock ?? (() => Date.now())
    this.idFactory = options.idFactory ?? ((prefix) => `${prefix}_${randomUUID()}`)
    this.ring = new Array<SwarmEvent | undefined>(this.capacity)
  }

  /** Register a subscriber with optional type/engine/severity filters. */
  subscribe<TPayload = Record<string, unknown>>(
    handler: EventSubscriber<TPayload>,
    filter?: EventSubscriptionFilter
  ): () => void {
    if (this.disposed) {
      return () => undefined
    }
    const id = this.idFactory('sub')
    this.subscriptions.set(id, {
      id,
      filter,
      handler: handler as EventSubscriber
    })
    return () => {
      this.subscriptions.delete(id)
    }
  }

  /** Normalize, ring-buffer, and dispatch an event to matching subscribers. */
  async publish<TPayload = Record<string, unknown>>(
    input: SwarmEventInput<TPayload>
  ): Promise<EventBusPublishResult> {
    if (this.disposed) {
      this.rejected += 1
      return {
        accepted: false,
        reason: 'disposed',
        error: 'Event bus has been disposed.'
      }
    }

    const validationError = this.validateInput(input)
    if (validationError) {
      this.rejected += 1
      return {
        accepted: false,
        reason: 'invalid_event',
        error: validationError
      }
    }

    const matchedSubs: Subscription[] = []
    const event = this.normalizeEvent(input) as SwarmEvent
    for (const sub of this.subscriptions.values()) {
      if (matchesFilter(event, sub.filter)) matchedSubs.push(sub)
    }

    if (
      matchedSubs.length > 0 &&
      this.pendingDeliveries + matchedSubs.length > this.maxQueueDepth &&
      this.overflowStrategy === 'reject'
    ) {
      this.rejected += 1
      return {
        accepted: false,
        reason: 'backpressure',
        error: `Event bus queue depth limit reached (${this.pendingDeliveries}/${this.maxQueueDepth}).`
      }
    }

    // Under drop_oldest backpressure we still bound memory strictly: cap queued
    // subscriber deliveries by skipping dispatch slots when saturated.
    let droppedForBackpressure = false
    if (
      matchedSubs.length > 0 &&
      this.pendingDeliveries + matchedSubs.length > this.maxQueueDepth &&
      this.overflowStrategy === 'drop_oldest'
    ) {
      const available = Math.max(0, this.maxQueueDepth - this.pendingDeliveries)
      if (available < matchedSubs.length) {
        this.evicted += matchedSubs.length - available
        matchedSubs.length = available
        droppedForBackpressure = true
      }
    }

    const droppedFromRing = this.appendToRing(event)
    this.published += 1

    if (matchedSubs.length === 0) {
      return {
        accepted: true,
        event: cloneEvent(event),
        delivered: 0,
        failed: 0,
        droppedFromRing: droppedFromRing + (droppedForBackpressure ? 1 : 0)
      }
    }

    const frozen = Object.freeze(cloneEvent(event))
    let delivered = 0
    let failed = 0

    this.pendingDeliveries += matchedSubs.length
    const tasks = matchedSubs.map((sub) => {
      const task = this.invokeIsolated(sub, frozen)
        .then((ok) => {
          if (ok) delivered += 1
          else failed += 1
        })
        .finally(() => {
          this.pendingDeliveries = Math.max(0, this.pendingDeliveries - 1)
          this.activeDeliveries.delete(task)
        })
      this.activeDeliveries.add(task)
      return task
    })

    await Promise.all(tasks)

    return {
      accepted: true,
      event: cloneEvent(event),
      delivered,
      failed,
      droppedFromRing
    }
  }

  /** Return buffered events newest-first, optionally filtered. */
  getRecent(filter?: EventSubscriptionFilter & { limit?: number }): SwarmEvent[] {
    const limit =
      filter?.limit !== undefined && Number.isInteger(filter.limit) && filter.limit > 0
        ? Math.min(filter.limit, this.ringSize)
        : this.ringSize
    const out: SwarmEvent[] = []
    for (let offset = 0; offset < this.ringSize && out.length < limit; offset += 1) {
      const idx = (this.ringHead - 1 - offset + this.capacity * 2) % this.capacity
      const item = this.ring[idx]
      if (!item) continue
      if (!matchesFilter(item, filter)) continue
      out.push(cloneEvent(item))
    }
    return out
  }

  getById(id: string): SwarmEvent | undefined {
    for (let offset = 0; offset < this.ringSize; offset += 1) {
      const idx = (this.ringHead - 1 - offset + this.capacity * 2) % this.capacity
      const item = this.ring[idx]
      if (item && item.id === id) return cloneEvent(item)
    }
    return undefined
  }

  getStats(): EventBusStats {
    return {
      published: this.published,
      rejected: this.rejected,
      evicted: this.evicted,
      subscriberErrors: this.subscriberErrors,
      subscriberTimeouts: this.subscriberTimeouts,
      inFlightDeliveries: this.pendingDeliveries,
      ringSize: this.ringSize,
      capacity: this.capacity,
      subscriberCount: this.subscriptions.size
    }
  }

  /** Wait for all currently active subscriber invocations to finish. */
  async drain(): Promise<void> {
    if (this.activeDeliveries.size === 0) return
    await Promise.allSettled([...this.activeDeliveries])
  }

  /** Detach all subscribers and refuse future publishes. */
  dispose(): void {
    this.disposed = true
    this.subscriptions.clear()
  }

  private validateInput(input: SwarmEventInput<unknown>): string | null {
    if (!input || typeof input !== 'object') return 'Event input must be an object.'
    if (!isSwarmEventType(input.type)) {
      return `Unsupported event type "${String((input as { type?: unknown }).type)}".`
    }
    if (!isEngineId(input.engine)) {
      return `Invalid engine "${String((input as { engine?: unknown }).engine)}". Expected "personal" or "work".`
    }
    if (input.severity !== undefined && !isEventSeverity(input.severity)) {
      return `Invalid severity "${String(input.severity)}".`
    }
    if (
      input.depth !== undefined &&
      (!Number.isInteger(input.depth) || input.depth < 0)
    ) {
      return `Invalid depth "${String(input.depth)}". Expected a non-negative integer.`
    }
    return null
  }

  private normalizeEvent<TPayload>(input: SwarmEventInput<TPayload>): SwarmEvent<TPayload> {
    const at = typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : this.clock()
    const source =
      typeof input.source === 'string' && input.source.trim().length > 0
        ? input.source.trim()
        : 'system'
    const severity: EventSeverity = input.severity ?? 'info'
    const dedupeKey =
      typeof input.dedupeKey === 'string' && input.dedupeKey.trim().length > 0
        ? input.dedupeKey.trim()
        : defaultDedupeKey(input as SwarmEventInput)
    return {
      id: input.id && input.id.trim().length > 0 ? input.id.trim() : this.idFactory('evt'),
      type: input.type,
      engine: input.engine,
      source,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.tenantId ? { tenantId: input.tenantId } : {}),
      severity,
      dedupeKey,
      payload: (input.payload ?? ({} as TPayload)) as TPayload,
      at,
      ...(input.parentRunId !== undefined ? { parentRunId: input.parentRunId } : {}),
      ...(input.parentEventId !== undefined ? { parentEventId: input.parentEventId } : {}),
      ...(input.depth !== undefined ? { depth: input.depth } : {}),
      ...(input.permissionMode !== undefined ? { permissionMode: input.permissionMode } : {})
    }
  }

  private appendToRing(event: SwarmEvent): number {
    let dropped = 0
    if (this.ringSize === this.capacity) {
      dropped = 1
      this.evicted += 1
    } else {
      this.ringSize += 1
    }
    this.ring[this.ringHead] = cloneEvent(event)
    this.ringHead = (this.ringHead + 1) % this.capacity
    return dropped
  }

  private async invokeIsolated(sub: Subscription, event: Readonly<SwarmEvent>): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const result = Promise.resolve().then(() => sub.handler(event))
      if (this.subscriberTimeoutMs > 0) {
        const timeoutPromise = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            this.subscriberTimeouts += 1
            reject(new Error(`Subscriber ${sub.id} timed out after ${this.subscriberTimeoutMs}ms.`))
          }, this.subscriberTimeoutMs)
        })
        await Promise.race([result, timeoutPromise])
      } else {
        await result
      }
      return true
    } catch {
      this.subscriberErrors += 1
      return false
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
}
