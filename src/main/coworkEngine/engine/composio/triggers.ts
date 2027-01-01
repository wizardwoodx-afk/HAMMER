/**
 * Trigger subscriptions and queued event processing.
 *
 * Subscriptions are matched against inbound events by toolkit, event type and
 * an optional list of payload predicates. Firing creates an event with both a
 * raw and a masked payload copy; processing moves it through a small state
 * machine with bounded retries and an injectable delivery hook.
 */

import { redactRecord } from './redact'
import {
  COMPOSIO_TRIGGER_EVENT_STATUSES,
  COMPOSIO_TRIGGER_STATUSES,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
  domainError,
  err,
  ok,
  type ComposioTriggerEventStatus,
  type ComposioTriggerStatus,
  type CreateTriggerInput,
  type Result,
  type TriggerEventInput,
  type TriggerEventState,
  type TriggerFilter,
  type TriggerState,
  type TriggerView,
} from './types'

const MAX_EVENT_ATTEMPTS = 3
const MAX_DRAIN_BATCH = 100
const EVENT_TYPE_RE = /^[a-z0-9_]{3,80}$/
const MAX_NAME_CHARS = 160
const MAX_DESCRIPTION_CHARS = 500
const MAX_ERROR_CHARS = 500

/** Delivery bridge; receives the masked payload only. */
export type MissionHook = (
  missionId: string,
  eventType: string,
  payload: Record<string, unknown>,
) => Promise<void>

/** Minimal persistence port for subscriptions. */
export interface TriggerStore {
  get(id: string): TriggerState | undefined
  list(): ReadonlyArray<TriggerState>
  put(state: TriggerState): void
  remove(id: string): void
}

/** Minimal persistence port for queued events. */
export interface EventStore {
  get(id: string): TriggerEventState | undefined
  list(): ReadonlyArray<TriggerEventState>
  put(event: TriggerEventState): void
}

/** Collaborators required by trigger operations. */
export interface TriggerDeps {
  readonly clock: () => number
  readonly ids: () => string
  readonly triggers: TriggerStore
  readonly events: EventStore
  readonly enqueue?: MissionHook
}

/** In-memory subscription store. */
export function createTriggerStore(): TriggerStore {
  const rows = new Map<string, TriggerState>()
  return {
    get: (id) => rows.get(id),
    list: () => [...rows.values()],
    put: (state) => {
      rows.set(state.id, state)
    },
    remove: (id) => {
      rows.delete(id)
    },
  }
}

/** In-memory event store. */
export function createEventStore(): EventStore {
  const rows = new Map<string, TriggerEventState>()
  return {
    get: (id) => rows.get(id),
    list: () => [...rows.values()],
    put: (event) => {
      rows.set(event.id, event)
    },
  }
}

/** True when the value matches the event-type slug grammar. */
export function isValidEventType(value: string): boolean {
  return EVENT_TYPE_RE.test(value)
}

/** True when the value is a declared trigger status. */
export function isValidStatus(value: string): value is ComposioTriggerStatus {
  return (COMPOSIO_TRIGGER_STATUSES as readonly string[]).includes(value)
}

/** True when the value is a declared event status. */
export function isValidEventStatus(value: string): value is ComposioTriggerEventStatus {
  return (COMPOSIO_TRIGGER_EVENT_STATUSES as readonly string[]).includes(value)
}

function iso(timestamp: number | null): string | null {
  return timestamp === null ? null : new Date(timestamp).toISOString()
}

/** Map a stored subscription to its secret-free view. */
export function toView(state: TriggerState): TriggerView {
  return {
    id: state.id,
    toolkitSlug: state.toolkitSlug,
    eventType: state.eventType,
    name: state.name,
    description: state.description,
    status: state.status,
    missionId: state.missionId,
    fireCount: state.fireCount,
    lastFiredAt: iso(state.lastFiredAt),
    connectionId: state.connectionId,
  }
}

function fetchTrigger(deps: TriggerDeps, id: string): Result<TriggerState> {
  const state = deps.triggers.get(id)
  if (state === undefined) {
    return err(domainError('TRIGGER_NOT_FOUND', `Trigger '${id}' was not found.`, { details: { id } }))
  }
  return ok(state)
}

function readField(payload: Record<string, unknown>, path: string): unknown {
  let current: unknown = payload
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

/** Evaluate one declarative predicate against an event payload. */
export function matchesFilter(payload: Record<string, unknown>, filter: TriggerFilter): boolean {
  if (filter.field.length === 0) return false
  const actual = readField(payload, filter.field)
  if (filter.op === 'exists') return actual !== undefined && actual !== null
  if (actual === undefined || actual === null) return false
  const actualText = String(actual)
  if (filter.op === 'eq') return actualText === String(filter.value ?? '')
  if (filter.op === 'neq') return actualText !== String(filter.value ?? '')
  if (filter.op === 'contains') return actualText.includes(String(filter.value ?? ''))
  const allowed = Array.isArray(filter.value) ? filter.value : [filter.value ?? '']
  return allowed.some((entry) => String(entry) === actualText)
}

/**
 * Return active subscriptions whose toolkit, event type and predicates all
 * match. Input order is preserved so callers get deterministic dispatch.
 */
export function matchTriggers(
  states: ReadonlyArray<TriggerState>,
  event: TriggerEventInput,
): ReadonlyArray<TriggerState> {
  return states.filter(
    (state) =>
      state.status === 'active' &&
      (state.toolkitSlug === '' || state.toolkitSlug === event.toolkitSlug) &&
      state.eventType === event.eventType &&
      state.filters.every((filter) => matchesFilter(event.payload, filter)),
  )
}

/** Create a subscription, short-circuiting when the same pair already exists. */
export function createTrigger(input: CreateTriggerInput, deps: TriggerDeps): Result<TriggerView> {
  if (!isValidEventType(input.eventType)) {
    return err(
      domainError('INVALID_INPUT', 'Event type must be 3-80 chars of lowercase letters, digits or underscores.', {
        details: { field: 'eventType' },
      }),
    )
  }
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    return err(domainError('INVALID_INPUT', 'Name must be a non-empty string.', { details: { field: 'name' } }))
  }
  const existing = deps.triggers
    .list()
    .find((s) => s.toolkitSlug === input.toolkitSlug && s.eventType === input.eventType)
  if (existing !== undefined) return ok(toView(existing))

  const state: TriggerState = {
    id: deps.ids(),
    toolkitSlug: input.toolkitSlug,
    eventType: input.eventType,
    name: input.name.trim().slice(0, MAX_NAME_CHARS),
    description: (input.description ?? '').slice(0, MAX_DESCRIPTION_CHARS),
    status: 'active',
    missionId: input.missionId ?? null,
    connectionId: input.connectionId ?? null,
    filters: input.filters ?? [],
    fireCount: 0,
    lastFiredAt: null,
    createdAt: deps.clock(),
  }
  deps.triggers.put(state)
  return ok(toView(state))
}

/** Pause a subscription so it cannot fire. */
export function pauseTrigger(id: string, deps: TriggerDeps): Result<TriggerView> {
  const fetched = fetchTrigger(deps, id)
  if (!fetched.ok) return fetched
  if (fetched.value.status === 'paused') return ok(toView(fetched.value))
  const next: TriggerState = { ...fetched.value, status: 'paused' }
  deps.triggers.put(next)
  return ok(toView(next))
}

/** Resume a paused or failed subscription. */
export function resumeTrigger(id: string, deps: TriggerDeps): Result<TriggerView> {
  const fetched = fetchTrigger(deps, id)
  if (!fetched.ok) return fetched
  if (fetched.value.status === 'active') return ok(toView(fetched.value))
  const next: TriggerState = { ...fetched.value, status: 'active' }
  deps.triggers.put(next)
  return ok(toView(next))
}

/** Delete a subscription. */
export function removeTrigger(id: string, deps: TriggerDeps): Result<{ removed: true }> {
  const fetched = fetchTrigger(deps, id)
  if (!fetched.ok) return fetched
  deps.triggers.remove(id)
  return ok({ removed: true as const })
}

/** Exponential backoff for a requeued event, capped at the shared ceiling. */
export function backoffMs(attemptCount: number): number {
  return Math.min(RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attemptCount), RETRY_MAX_DELAY_MS)
}

function parkFailed(deps: TriggerDeps, event: TriggerEventState, nextAttempt: number, message: string): void {
  const status: ComposioTriggerEventStatus =
    nextAttempt < MAX_EVENT_ATTEMPTS ? 'pending' : 'failed'
  deps.events.put({
    ...event,
    status,
    attemptCount: nextAttempt,
    processAfter: status === 'pending' ? deps.clock() + backoffMs(nextAttempt) : event.processAfter,
    errorText: message.slice(0, MAX_ERROR_CHARS),
  })
}

/** Claim and process one queued event. Returns true only when it reached processed. */
export async function processEvent(event: TriggerEventState, deps: TriggerDeps): Promise<boolean> {
  if (event.status !== 'pending') return false
  const claimed: TriggerEventState = { ...event, status: 'processing' }
  deps.events.put(claimed)
  try {
    const trigger = deps.triggers.get(event.triggerId)
    if (trigger === undefined) throw new Error(`Trigger '${event.triggerId}' disappeared during processing`)
    if (trigger.missionId !== null && trigger.missionId.length > 0 && deps.enqueue !== undefined) {
      await deps.enqueue(trigger.missionId, trigger.eventType, { ...event.redactedPayload })
    }
    deps.events.put({ ...claimed, status: 'processed', errorText: '' })
    return true
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown)
    parkFailed(deps, claimed, event.attemptCount + 1, message)
    return false
  }
}

/**
 * Fire a subscription: persist a masked event, bump counters, then attempt one
 * inline processing pass. A failed pass leaves the event pending for draining.
 */
export async function fireTrigger(
  id: string,
  payload: Record<string, unknown>,
  deps: TriggerDeps,
): Promise<Result<{ eventId: string; processed: boolean }>> {
  const fetched = fetchTrigger(deps, id)
  if (!fetched.ok) return fetched
  const trigger = fetched.value
  if (trigger.status !== 'active') {
    return err(
      domainError('TRIGGER_PAUSED', `Trigger '${trigger.name}' cannot fire from '${trigger.status}'.`, {
        details: { id, status: trigger.status },
      }),
    )
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return err(domainError('INVALID_INPUT', 'Payload must be a JSON object.', { details: { field: 'payload' } }))
  }

  const now = deps.clock()
  const event: TriggerEventState = {
    id: deps.ids(),
    triggerId: trigger.id,
    rawPayload: { ...payload },
    redactedPayload: redactRecord(payload),
    status: 'pending',
    attemptCount: 0,
    processAfter: now,
    createdAt: now,
    errorText: '',
  }
  deps.events.put(event)
  deps.triggers.put({ ...trigger, fireCount: trigger.fireCount + 1, lastFiredAt: now })

  const processed = await processEvent(event, deps)
  return ok({ eventId: event.id, processed })
}

/** Drain up to `limit` due pending events in FIFO order. */
export async function drainEvents(
  limit: number,
  deps: TriggerDeps,
): Promise<Result<{ processed: number; failed: number }>> {
  const batch = Math.min(Math.max(limit, 1), MAX_DRAIN_BATCH)
  const now = deps.clock()
  const due = deps.events
    .list()
    .filter((event) => event.status === 'pending' && event.processAfter <= now)
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, batch)

  let processed = 0
  let failed = 0
  for (const event of due) {
    if (await processEvent(event, deps)) processed += 1
    else failed += 1
  }
  return ok({ processed, failed })
}

export const triggers = {
  createTrigger,
  pauseTrigger,
  resumeTrigger,
  removeTrigger,
  fireTrigger,
  drainEvents,
  processEvent,
  matchTriggers,
  matchesFilter,
  backoffMs,
  createTriggerStore,
  createEventStore,
} as const
