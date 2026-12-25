/**
 * The durable trigger workspace state: admitted events, leases, dedupe
 * fingerprints, cooldowns and consumed webhook nonces.
 *
 * One document per workspace is the isolation boundary, so every record
 * carries tenant and workspace ids and the store refuses a file that disagrees
 * with its directory. Keeping all of this in one document means one atomic
 * write covers "record the nonce, dedupe the event, reserve the lease slot and
 * enqueue it" - a crash can lose the tail but can never half-apply it.
 */
import { z } from 'zod'
import { TRIGGER_LIMITS, TriggerIdSchema, TriggerIsoDateSchema } from './schemas'
import { TRIGGER_DELIVERY_KINDS } from './events'

export const TRIGGER_STATE_VERSION = 1

export const TriggerLeaseSchema = z
  .object({
    id: z.string().min(1).max(120),
    owner: z.string().min(1).max(120),
    expiresAt: TriggerIsoDateSchema
  })
  .strict()
export type TriggerLease = z.infer<typeof TriggerLeaseSchema>

export const QueuedTriggerEventSchema = z
  .object({
    id: z.string().min(1).max(120),
    sequence: z.number().int().positive(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    triggerId: TriggerIdSchema,
    agentId: TriggerIdSchema,
    kind: z.enum(TRIGGER_DELIVERY_KINDS),
    sourceEventId: z.string().max(200).nullable(),
    payload: z.record(z.string(), z.unknown()),
    enqueuedAt: TriggerIsoDateSchema,
    status: z.enum(['pending', 'leased', 'done']),
    attempts: z.number().int().min(0).max(1000),
    lease: TriggerLeaseSchema.nullable(),
    ackedAt: TriggerIsoDateSchema.nullable(),
    outcome: z.string().max(500).nullable()
  })
  .strict()
export type QueuedTriggerEvent = z.infer<typeof QueuedTriggerEventSchema>

export const TriggerStateSchema = z
  .object({
    version: z.literal(TRIGGER_STATE_VERSION),
    tenantId: TriggerIdSchema,
    workspaceId: TriggerIdSchema,
    /** Monotonic event counter; also the queue's insertion order. */
    sequence: z.number().int().min(0),
    queue: z.array(QueuedTriggerEventSchema).max(TRIGGER_LIMITS.queueEvents),
    /** fingerprint -> expiry. */
    dedupe: z.record(z.string().regex(/^[a-f0-9]{64}$/), TriggerIsoDateSchema),
    /** trigger id -> last admitted instant. */
    cooldowns: z.record(z.string().min(1).max(200), TriggerIsoDateSchema),
    /** `${triggerId}:${nonce}` -> expiry. */
    webhookNonces: z.record(z.string().min(1).max(200), TriggerIsoDateSchema)
  })
  .strict()
export type TriggerState = z.infer<typeof TriggerStateSchema>

export function emptyTriggerState(tenantId: string, workspaceId: string): TriggerState {
  return {
    version: TRIGGER_STATE_VERSION,
    tenantId,
    workspaceId,
    sequence: 0,
    queue: [],
    dedupe: {},
    cooldowns: {},
    webhookNonces: {}
  }
}

export const TRIGGER_LOG_KINDS = [
  'admitted',
  'rejected',
  'leased',
  'acked',
  'released',
  'lease-expired'
] as const
export type TriggerLogKind = (typeof TRIGGER_LOG_KINDS)[number]

export const TriggerLogEntrySchema = z
  .object({
    id: z.string().min(1).max(120),
    at: TriggerIsoDateSchema,
    kind: z.enum(TRIGGER_LOG_KINDS),
    triggerId: TriggerIdSchema.nullable(),
    eventId: z.string().min(1).max(120).nullable(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    reason: z.string().max(120).nullable(),
    detail: z.string().max(500).nullable()
  })
  .strict()
export type TriggerLogEntry = z.infer<typeof TriggerLogEntrySchema>

/** What a caller supplies; the store stamps id and time. */
export type TriggerLogInput = Omit<TriggerLogEntry, 'id' | 'at'>

/** Leases that are still unexpired, counted per trigger. */
export function countActiveLeases(state: TriggerState, now: number): Map<string, number> {
  const counts = new Map<string, number>()
  for (const event of state.queue) {
    if (event.status !== 'leased' || event.lease === null) continue
    if (Date.parse(event.lease.expiresAt) <= now) continue
    counts.set(event.triggerId, (counts.get(event.triggerId) ?? 0) + 1)
  }
  return counts
}

/**
 * Return expired leases to the pending pool. The attempt counter is kept:
 * a retry is visibly a retry. Returns the events that were reclaimed so the
 * caller can log them.
 */
export function reclaimExpiredLeases(state: TriggerState, now: number): QueuedTriggerEvent[] {
  const reclaimed: QueuedTriggerEvent[] = []
  for (const event of state.queue) {
    if (event.status !== 'leased' || event.lease === null) continue
    if (Date.parse(event.lease.expiresAt) > now) continue
    reclaimed.push(structuredClone(event))
    event.status = 'pending'
    event.lease = null
  }
  return reclaimed
}

/** How long a finished event stays readable in the queue document. */
const DONE_EVENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** Drop expired dedupe fingerprints, webhook nonces and old finished events. */
export function pruneTriggerState(state: TriggerState, now: number): boolean {
  let changed = false
  for (const [fingerprint, expiresAt] of Object.entries(state.dedupe)) {
    if (Date.parse(expiresAt) <= now) {
      delete state.dedupe[fingerprint]
      changed = true
    }
  }
  for (const [nonce, expiresAt] of Object.entries(state.webhookNonces)) {
    if (Date.parse(expiresAt) <= now) {
      delete state.webhookNonces[nonce]
      changed = true
    }
  }
  // Finished events are audit history for the queue, not forever. The dedupe
  // fingerprint outlives them, so a repeat is still refused after they go.
  const retained = state.queue.filter(
    (event) =>
      event.status !== 'done' ||
      event.ackedAt === null ||
      Date.parse(event.ackedAt) > now - DONE_EVENT_RETENTION_MS
  )
  if (retained.length !== state.queue.length) {
    state.queue = retained
    changed = true
  }
  return changed
}
