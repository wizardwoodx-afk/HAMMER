/**
 * The durable per-agent task queue's typed document.
 *
 * Each agent owns one JSON document (`<profile>/agent-queue/<agentId>-<hash>.json`)
 * holding its FIFO of task items, a pause flag, a monotonic sequence counter and
 * the receipts that make a cross-agent reassignment crash-safe. The document is
 * the whole state: the queue class is a set of transitions over it, and the
 * store is the only code that touches the filesystem.
 *
 * Isolation is structural, not a filter: an operation is always addressed to
 * one agent id, the store opens only that agent's file, and a document whose
 * `agentId` disagrees with the file it was read from is refused. An item also
 * repeats its `agentId`, so a copied item cannot be acked through the wrong
 * queue.
 *
 * Everything here is pure data and pure validation - no I/O, no clock.
 */
import { z } from 'zod'
import { AgentQueueError } from './errors'

export const QUEUE_DOCUMENT_VERSION = 1

/** Ceilings that keep one document bounded no matter how it is configured. */
export const QUEUE_HARD_LIMITS = {
  itemsPerAgent: 10_000,
  transferReceipts: 512,
  maxAttempts: 100,
  maxDepth: 10_000,
  leaseMs: 86_400_000,
  idLength: 120,
  textChars: 2_000
} as const

/** ISO-8601 with an offset (`Z` included), the same shape the trigger manifest uses. */
export const QueueIsoDateSchema = z.iso.datetime({ offset: true })

/**
 * One path-safe identifier: also a file-name component for agent ids, so it is
 * restricted to letters, digits, `.`, `_` and `-`, must start alphanumeric and
 * may not be `.`/`..`.
 */
export const QueueIdSchema = z
  .string()
  .min(1)
  .max(QUEUE_HARD_LIMITS.idLength)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
    'must be a path-safe identifier (letters, digits, ".", "_", "-")'
  )
  .refine((value) => value !== '.' && value !== '..', 'must not be a dot segment')
export type QueueId = z.infer<typeof QueueIdSchema>

export type QueueIdErrorCode = 'queue/invalid-agent' | 'queue/invalid-item'

/** Parse an id or throw the caller's typed error. */
export function parseQueueId(value: string, label: string, code: QueueIdErrorCode): string {
  const parsed = QueueIdSchema.safeParse(value)
  if (!parsed.success) {
    throw new AgentQueueError(
      code,
      `"${String(value)}" is not a valid ${label} id: ${parsed.error.issues[0]?.message ?? 'invalid'}`
    )
  }
  return parsed.data
}

/** What a caller declares when enqueuing. Opaque to the queue. */
export const QueueTaskSchema = z
  .object({
    /** Caller-defined label, e.g. "summarize-inbox" or "shell". */
    kind: z.string().trim().min(1).max(120),
    title: z.string().trim().max(300).optional(),
    /** JSON-safe input handed to the runtime unchanged. */
    input: z.record(z.string(), z.unknown()).default({}),
    /** Declared artifact label, used when an ack omits its own name. */
    artifactName: z.string().trim().max(200).optional()
  })
  .strict()
export type QueueTaskInput = z.input<typeof QueueTaskSchema>
export type QueueTask = z.output<typeof QueueTaskSchema>

export const QueueLeaseSchema = z
  .object({
    /** Opaque capability: only the holder can ack or nack this item. */
    token: z.string().min(1).max(160),
    /** The runtime/worker that claimed it. */
    owner: z.string().min(1).max(120),
    claimedAt: QueueIsoDateSchema,
    expiresAt: QueueIsoDateSchema
  })
  .strict()
export type QueueLease = z.infer<typeof QueueLeaseSchema>

/**
 * Integrity record for a completed item. The queue hashes the artifact content
 * it was handed; it never reads or executes a file.
 */
export const QueueArtifactRecordSchema = z
  .object({
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number().int().min(0),
    name: z.string().max(200).optional(),
    mimeType: z.string().max(120).optional(),
    recordedAt: QueueIsoDateSchema
  })
  .strict()
export type QueueArtifactRecord = z.infer<typeof QueueArtifactRecordSchema>

/** Reassignment bookkeeping left on the source item while the move is in flight. */
export const QueueTransferOutSchema = z
  .object({
    id: z.string().min(1).max(160),
    toAgentId: QueueIdSchema,
    at: QueueIsoDateSchema,
    /** How the item looked before the transfer, so a rollback is faithful. */
    fromStatus: z.enum(['queued', 'running']),
    fromNextEligibleAt: QueueIsoDateSchema.nullable()
  })
  .strict()
export type QueueTransferOut = z.infer<typeof QueueTransferOutSchema>

export const QueueTransferInSchema = z
  .object({
    id: z.string().min(1).max(160),
    fromAgentId: QueueIdSchema,
    at: QueueIsoDateSchema
  })
  .strict()
export type QueueTransferIn = z.infer<typeof QueueTransferInSchema>

/** Target-side proof that a transfer landed, kept even if the item is pruned. */
export const QueueTransferReceiptSchema = z
  .object({
    itemId: QueueIdSchema,
    at: QueueIsoDateSchema
  })
  .strict()
export type QueueTransferReceipt = z.infer<typeof QueueTransferReceiptSchema>

export const QUEUE_ITEM_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const
export const QueueItemStatusSchema = z.enum(QUEUE_ITEM_STATUSES)
export type QueueItemStatus = z.infer<typeof QueueItemStatusSchema>

export const QueueItemSchema = z
  .object({
    id: QueueIdSchema,
    /** Owner at rest. Reassignment rewrites this together with the sequence. */
    agentId: QueueIdSchema,
    /** Monotonic enqueue order; FIFO is "smallest eligible sequence first". */
    sequence: z.number().int().positive(),
    status: QueueItemStatusSchema,
    task: QueueTaskSchema,
    /** Claims so far, including the one currently leased. */
    attempts: z.number().int().min(0).max(QUEUE_HARD_LIMITS.maxAttempts),
    maxAttempts: z.number().int().min(1).max(QUEUE_HARD_LIMITS.maxAttempts),
    enqueuedAt: QueueIsoDateSchema,
    updatedAt: QueueIsoDateSchema,
    lease: QueueLeaseSchema.nullable(),
    /** Earliest instant a retry may be claimed; null means immediately. */
    nextEligibleAt: QueueIsoDateSchema.nullable(),
    lastError: z.string().max(QUEUE_HARD_LIMITS.textChars).nullable(),
    summary: z.string().max(QUEUE_HARD_LIMITS.textChars).nullable(),
    artifact: QueueArtifactRecordSchema.nullable(),
    finishedAt: QueueIsoDateSchema.nullable(),
    transferOut: QueueTransferOutSchema.nullable(),
    transferIn: QueueTransferInSchema.nullable()
  })
  .strict()
export type QueueItem = z.infer<typeof QueueItemSchema>

export const QueueDocumentSchema = z
  .object({
    version: z.literal(QUEUE_DOCUMENT_VERSION),
    agentId: QueueIdSchema,
    /** Pausing stops claims; enqueue, ack, nack and cancel still work. */
    paused: z.boolean(),
    sequence: z.number().int().min(0),
    items: z.array(QueueItemSchema).max(QUEUE_HARD_LIMITS.itemsPerAgent),
    /** transfer id -> proof the target accepted it. */
    transferReceipts: z.record(z.string().max(160), QueueTransferReceiptSchema)
  })
  .strict()
export type QueueDocument = z.infer<typeof QueueDocumentSchema>

export function emptyQueueDocument(agentId: string): QueueDocument {
  return {
    version: QUEUE_DOCUMENT_VERSION,
    agentId,
    paused: false,
    sequence: 0,
    items: [],
    transferReceipts: {}
  }
}

/** Items that still occupy a queue slot: waiting or leased. */
export function activeItemCount(document: QueueDocument): number {
  return document.items.filter((item) => item.status === 'queued' || item.status === 'running').length
}

export function isTerminalStatus(status: QueueItemStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled'
}

/**
 * Bounded exponential backoff for a retry after `attempts` claims:
 * `base * 2^(attempts-1)`, capped at `backoffMaxMs`. Deterministic (no jitter)
 * so a caller can predict the next eligible instant, and the exponent is
 * clamped so a large attempt count cannot overflow.
 */
export function backoffDelayMs(
  attempts: number,
  limits: Pick<QueueLimits, 'backoffBaseMs' | 'backoffMaxMs'>
): number {
  if (!Number.isFinite(attempts) || attempts <= 0) return 0
  const exponent = Math.min(Math.floor(attempts) - 1, 30)
  return Math.min(limits.backoffBaseMs * 2 ** exponent, limits.backoffMaxMs)
}

export interface QueueLimits {
  /** Active (queued + running) items per agent. */
  maxDepth: number
  /** Default per-item attempt ceiling; an item may ask for fewer. */
  maxAttempts: number
  /** How long one claim stays valid. */
  leaseMs: number
  backoffBaseMs: number
  backoffMaxMs: number
  /** Concurrent leases per agent. */
  maxConcurrentLeases: number
}

export const DEFAULT_QUEUE_LIMITS: QueueLimits = {
  maxDepth: 100,
  maxAttempts: 3,
  leaseMs: 120_000,
  backoffBaseMs: 1_000,
  backoffMaxMs: 60_000,
  maxConcurrentLeases: 1
}

export const QUEUE_LIMIT_BOUNDS = {
  maxDepth: { min: 1, max: QUEUE_HARD_LIMITS.maxDepth },
  maxAttempts: { min: 1, max: QUEUE_HARD_LIMITS.maxAttempts },
  leaseMs: { min: 1_000, max: QUEUE_HARD_LIMITS.leaseMs },
  backoffBaseMs: { min: 0, max: QUEUE_HARD_LIMITS.leaseMs },
  backoffMaxMs: { min: 0, max: QUEUE_HARD_LIMITS.leaseMs },
  maxConcurrentLeases: { min: 1, max: 64 }
} as const satisfies Record<keyof QueueLimits, { min: number; max: number }>

/** Merge caller overrides onto the defaults and refuse nonsense. */
export function normalizeQueueLimits(overrides: Partial<QueueLimits> = {}): QueueLimits {
  const merged: QueueLimits = { ...DEFAULT_QUEUE_LIMITS, ...overrides }
  for (const key of Object.keys(QUEUE_LIMIT_BOUNDS) as (keyof QueueLimits)[]) {
    const value = merged[key]
    const bounds = QUEUE_LIMIT_BOUNDS[key]
    if (!Number.isSafeInteger(value) || value < bounds.min || value > bounds.max) {
      throw new AgentQueueError(
        'queue/invalid-config',
        `Queue limit "${key}" must be an integer in [${bounds.min}, ${bounds.max}], got ${String(value)}.`
      )
    }
  }
  if (merged.backoffMaxMs < merged.backoffBaseMs) {
    throw new AgentQueueError(
      'queue/invalid-config',
      `Queue backoffMaxMs (${merged.backoffMaxMs}) must be at least backoffBaseMs (${merged.backoffBaseMs}).`
    )
  }
  return merged
}
