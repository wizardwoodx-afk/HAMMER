/**
 * Durable per-agent FIFO task queue.
 *
 * One agent owns one queue. Items are appended with a monotonic sequence and
 * claimed smallest-sequence-first, so order is FIFO except that an item in
 * retry backoff does not block the items behind it. A claim mints an opaque
 * lease token with an expiry; only the current token can ack or nack, which is
 * what makes double-ack impossible even when a stale runtime wakes up late.
 *
 * The queue never executes anything. `QueueRuntimePort` (./ports) is the only
 * execution seam and has no implementation here: the runtime claims, starts a
 * run elsewhere, then reports back with ack/nack.
 *
 * Crash recovery is applied at the start of every mutating operation (and on
 * demand via `recover`):
 *  - an expired lease is reclaimed: retried with bounded exponential backoff,
 *    or failed once the item has used all its attempts;
 *  - a half-finished cross-agent reassignment is resolved against the target's
 *    receipt: remove the source copy if it landed, otherwise roll it back.
 * An ack that arrives after expiry but before recovery is still accepted - the
 * work did finish and nobody else has the item. Once recovery has reclaimed
 * it, the old token is dead.
 *
 * Operations on one `AgentTaskQueue` instance are serialized through a single
 * chain, so a recovery step can never interleave with the operation that
 * follows it. Electron has one main process; multi-process writers are out of
 * scope.
 */
import { createHash, randomUUID } from 'node:crypto'
import { AgentQueueError } from './errors'
import {
  activeItemCount,
  backoffDelayMs,
  isTerminalStatus,
  normalizeQueueLimits,
  parseQueueId,
  QUEUE_HARD_LIMITS,
  QueueTaskSchema,
  type QueueArtifactRecord,
  type QueueDocument,
  type QueueItem,
  type QueueLease,
  type QueueLimits,
  type QueueTask,
  type QueueTaskInput
} from './schemas'
import { AgentQueueStore, type QueueMutation } from './store'

export interface AgentQueueOptions {
  /** Inject a store (tests); otherwise `rootDir` or the profile is used. */
  store?: AgentQueueStore
  /** The `agent-queue` directory. Ignored when `store` is given. */
  rootDir?: string
  limits?: Partial<QueueLimits>
  clock?: () => number
  idFactory?: (prefix: string) => string
}

export interface QueueEnqueueInput {
  task: QueueTaskInput
  /** Fewer than the configured ceiling, never more. */
  maxAttempts?: number
  /** Caller-supplied id for idempotent producers; generated when omitted. */
  id?: string
}

/**
 * Artifact content the caller already has in hand. The queue only hashes it -
 * it never resolves a path or runs anything.
 */
export interface QueueArtifactInput {
  content: string | Uint8Array
  name?: string
  mimeType?: string
}

export interface QueueAckInput {
  artifact?: QueueArtifactInput
  summary?: string
}

export interface QueueNackInput {
  error?: string
  /** False fails the item immediately instead of scheduling a retry. */
  retryable?: boolean
}

/** A claimed item plus the capability needed to finish it. */
export interface QueueClaim {
  agentId: string
  itemId: string
  attempt: number
  task: QueueTask
  lease: QueueLease
  enqueuedAt: string
}

export interface QueueSnapshot {
  agentId: string
  paused: boolean
  /** Active items (queued + running). */
  depth: number
  running: number
  queued: number
  /** Every retained item, oldest first. Terminal history included. */
  items: QueueItem[]
}

export interface QueueRecoveryReport {
  agentId: string
  /** Expired leases that were returned to the queue with backoff. */
  retriedLeases: { itemId: string; attempts: number }[]
  /** Expired leases on items that had no attempts left. */
  failedLeases: { itemId: string; attempts: number }[]
  /** Reassignments whose target receipt proved they landed. */
  completedTransfers: string[]
  /** Reassignments that never reached the target and were rolled back. */
  revertedTransfers: string[]
}

export interface QueuePruneOptions {
  /** Keep terminal items finished within this window. Default 7 days. */
  retainFinishedMs?: number
  /** Keep at most this many terminal items, newest first. Default 200. */
  maxFinishedItems?: number
}

function snapshotOf(document: QueueDocument): QueueSnapshot {
  const items = [...document.items].sort((left, right) => left.sequence - right.sequence)
  return {
    agentId: document.agentId,
    paused: document.paused,
    depth: activeItemCount(document),
    running: items.filter((item) => item.status === 'running').length,
    queued: items.filter((item) => item.status === 'queued').length,
    items: structuredClone(items)
  }
}

function findQueueItem(document: QueueDocument, itemId: string): QueueItem {
  const item = document.items.find((candidate) => candidate.id === itemId)
  if (!item) {
    throw new AgentQueueError('queue/not-found', `No item "${itemId}" in agent "${document.agentId}"'s queue.`)
  }
  return item
}

/** The item must be running under exactly this token, or the caller is stale. */
function requireCurrentLease(item: QueueItem, token: string): QueueLease {
  if (item.status !== 'running' || item.lease === null) {
    throw new AgentQueueError(
      'queue/not-claimable',
      `Item "${item.id}" is ${item.status}, not running under a lease.`
    )
  }
  if (item.lease.token !== token) {
    throw new AgentQueueError(
      'queue/lease-mismatch',
      `Item "${item.id}" is leased to another holder; this token is stale.`
    )
  }
  return item.lease
}

function requireOwner(owner: string): string {
  if (typeof owner !== 'string') {
    throw new AgentQueueError('queue/invalid-owner', 'A lease owner must be a string.')
  }
  const trimmed = owner.trim()
  if (!trimmed || trimmed.length > 120) {
    throw new AgentQueueError('queue/invalid-owner', 'A lease owner must be 1-120 non-space characters.')
  }
  return trimmed
}

/** Keep caller text inside the document bound; never let one error bloat a file. */
function boundedText(value: string | null | undefined, label: string): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') {
    throw new AgentQueueError('queue/invalid-task', `${label} must be a string.`)
  }
  if (value.length <= QUEUE_HARD_LIMITS.textChars) return value
  return `${value.slice(0, QUEUE_HARD_LIMITS.textChars - 1)}…`
}

function optionalArtifactText(value: string | undefined, max: number, label: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > max) {
    throw new AgentQueueError(
      'queue/invalid-artifact',
      `Artifact ${label} must be a string of at most ${max} characters.`
    )
  }
  const trimmed = value.trim()
  return trimmed || undefined
}

/** Hash declared content in memory. No path is opened and nothing is executed. */
function hashArtifact(
  input: QueueArtifactInput,
  at: string,
  fallbackName?: string
): QueueArtifactRecord {
  if (!input || (typeof input.content !== 'string' && !(input.content instanceof Uint8Array))) {
    throw new AgentQueueError('queue/invalid-artifact', 'An artifact needs string or Uint8Array content.')
  }
  const name = optionalArtifactText(input.name ?? fallbackName, 200, 'name')
  const mimeType = optionalArtifactText(input.mimeType, 120, 'mime type')
  const bytes =
    typeof input.content === 'string' ? new TextEncoder().encode(input.content) : input.content
  return {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.byteLength,
    ...(name ? { name } : {}),
    ...(mimeType ? { mimeType } : {}),
    recordedAt: at
  }
}

/** Undo the source half of a transfer that never landed. */
function revertTransfer(item: QueueItem, at: string, nowMs: number, limits: QueueLimits): void {
  const transfer = item.transferOut
  if (!transfer) return
  item.transferOut = null
  item.status = 'queued'
  item.updatedAt = at
  if (transfer.fromStatus === 'running') {
    // The abandoned run already consumed an attempt; treat the rollback as a
    // retry so it cannot hammer immediately.
    item.nextEligibleAt = new Date(nowMs + backoffDelayMs(item.attempts, limits)).toISOString()
    item.lastError = 'lease revoked by reassignment'
  } else {
    item.nextEligibleAt = transfer.fromNextEligibleAt
  }
}

/** Oldest receipts fall off first; insertion order is the document's order. */
function trimTransferReceipts(document: QueueDocument): void {
  const keys = Object.keys(document.transferReceipts)
  const excess = keys.length - QUEUE_HARD_LIMITS.transferReceipts
  for (let index = 0; index < excess; index += 1) {
    delete document.transferReceipts[keys[index]]
  }
}

export class AgentTaskQueue {
  readonly limits: QueueLimits
  private readonly store: AgentQueueStore
  private readonly clock: () => number
  private readonly idFactory: (prefix: string) => string
  /** Serializes every operation on this instance; see the file header. */
  private chain: Promise<unknown> = Promise.resolve()

  constructor(options: AgentQueueOptions = {}) {
    this.store = options.store ?? new AgentQueueStore({ rootDir: options.rootDir })
    this.limits = normalizeQueueLimits(options.limits)
    this.clock = options.clock ?? (() => Date.now())
    this.idFactory = options.idFactory ?? ((prefix) => `${prefix}_${randomUUID()}`)
  }

  private serial<T>(action: () => Promise<T>): Promise<T> {
    const current = this.chain.then(action, action)
    this.chain = current.then(
      () => undefined,
      () => undefined
    )
    return current
  }

  private nowMs(): number {
    return this.clock()
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString()
  }

  /** Read the agent's queue without applying recovery. */
  async snapshot(agentId: string): Promise<QueueSnapshot> {
    return snapshotOf(await this.store.load(agentId))
  }

  /** Append one task. Refused when the agent's active depth is at the limit. */
  async enqueue(agentId: string, input: QueueEnqueueInput): Promise<QueueItem> {
    const task = QueueTaskSchema.safeParse(input.task)
    if (!task.success) {
      throw new AgentQueueError(
        'queue/invalid-task',
        `Invalid task: ${task.error.issues
          .map((issue) => `${issue.path.map(String).join('.') || 'task'}: ${issue.message}`)
          .join('; ')}`
      )
    }
    return this.serial(() =>
      this.store.mutate(agentId, (draft): QueueMutation<QueueItem> => {
        if (activeItemCount(draft) >= this.limits.maxDepth) {
          throw new AgentQueueError(
            'queue/full',
            `Agent "${draft.agentId}" already has ${activeItemCount(draft)} active item(s); the limit is ${this.limits.maxDepth}.`
          )
        }
        if (draft.items.length >= QUEUE_HARD_LIMITS.itemsPerAgent) {
          throw new AgentQueueError(
            'queue/full',
            `Agent "${draft.agentId}" has ${draft.items.length} retained items; prune finished history before enqueuing.`
          )
        }
        const id =
          input.id === undefined
            ? this.idFactory('item')
            : parseQueueId(input.id, 'item', 'queue/invalid-item')
        if (draft.items.some((item) => item.id === id)) {
          throw new AgentQueueError('queue/duplicate', `Agent "${draft.agentId}" already has an item "${id}".`)
        }
        const at = this.nowIso()
        const item: QueueItem = {
          id,
          agentId: draft.agentId,
          sequence: draft.sequence + 1,
          status: 'queued',
          task: task.data,
          attempts: 0,
          maxAttempts: this.maxAttemptsFor(input.maxAttempts),
          enqueuedAt: at,
          updatedAt: at,
          lease: null,
          nextEligibleAt: null,
          lastError: null,
          summary: null,
          artifact: null,
          finishedAt: null,
          transferOut: null,
          transferIn: null
        }
        draft.sequence += 1
        draft.items.push(item)
        return { result: structuredClone(item), changed: true }
      })
    )
  }

  private maxAttemptsFor(requested: number | undefined): number {
    const value = requested ?? this.limits.maxAttempts
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new AgentQueueError('queue/invalid-task', 'maxAttempts must be a positive integer.')
    }
    return Math.min(value, this.limits.maxAttempts)
  }

  /**
   * Claim the oldest eligible item, or null when the queue is paused, every
   * lease slot is busy, or nothing is eligible yet.
   */
  async claim(agentId: string, owner: string): Promise<QueueClaim | null> {
    const holder = requireOwner(owner)
    return this.serial(async () => {
      await this.recoverInternal(agentId)
      return this.store.mutate(agentId, (draft): QueueMutation<QueueClaim | null> => {
        if (draft.paused) return { result: null, changed: false }
        const running = draft.items.filter((item) => item.status === 'running').length
        if (running >= this.limits.maxConcurrentLeases) return { result: null, changed: false }

        const nowMs = this.nowMs()
        const candidate = draft.items
          .filter((item) => item.status === 'queued' && item.transferOut === null)
          .filter((item) => item.nextEligibleAt === null || Date.parse(item.nextEligibleAt) <= nowMs)
          .sort((left, right) => left.sequence - right.sequence)[0]
        if (!candidate) return { result: null, changed: false }

        if (candidate.attempts >= candidate.maxAttempts) {
          // Only reachable if a limit was lowered after the item was queued.
          candidate.status = 'failed'
          candidate.lease = null
          candidate.lastError = 'attempt limit reached before claim'
          candidate.finishedAt = this.nowIso()
          candidate.updatedAt = candidate.finishedAt
          return { result: null, changed: true }
        }

        const at = this.nowIso()
        const lease: QueueLease = {
          token: this.idFactory('lease'),
          owner: holder,
          claimedAt: at,
          expiresAt: new Date(nowMs + this.limits.leaseMs).toISOString()
        }
        candidate.attempts += 1
        candidate.status = 'running'
        candidate.lease = lease
        candidate.updatedAt = at
        return {
          result: {
            agentId: draft.agentId,
            itemId: candidate.id,
            attempt: candidate.attempts,
            task: structuredClone(candidate.task),
            lease: structuredClone(lease),
            enqueuedAt: candidate.enqueuedAt
          },
          changed: true
        }
      })
    })
  }

  /**
   * Mark a claimed item succeeded. Records the SHA-256 of the declared artifact
   * content (when given). A second ack with the same token is refused.
   */
  async ack(
    agentId: string,
    itemId: string,
    leaseToken: string,
    input: QueueAckInput = {}
  ): Promise<QueueItem> {
    const id = parseQueueId(itemId, 'item', 'queue/invalid-item')
    return this.serial(() =>
      this.store.mutate(agentId, (draft): QueueMutation<QueueItem> => {
        const item = findQueueItem(draft, id)
        requireCurrentLease(item, leaseToken)
        const at = this.nowIso()
        item.status = 'succeeded'
        item.lease = null
        item.nextEligibleAt = null
        item.lastError = null
        item.summary = boundedText(input.summary, 'summary')
        item.artifact =
          input.artifact === undefined ? null : hashArtifact(input.artifact, at, item.task.artifactName)
        item.finishedAt = at
        item.updatedAt = at
        return { result: structuredClone(item), changed: true }
      })
    )
  }

  /**
   * Report a claimed item as failed. Retries with bounded exponential backoff
   * until `maxAttempts` (or `retryable: false`), then fails terminally.
   */
  async nack(
    agentId: string,
    itemId: string,
    leaseToken: string,
    input: QueueNackInput = {}
  ): Promise<QueueItem> {
    const id = parseQueueId(itemId, 'item', 'queue/invalid-item')
    return this.serial(() =>
      this.store.mutate(agentId, (draft): QueueMutation<QueueItem> => {
        const item = findQueueItem(draft, id)
        requireCurrentLease(item, leaseToken)
        const at = this.nowIso()
        const message = boundedText(input.error, 'error')
        item.lease = null
        item.updatedAt = at
        if (input.retryable === false || item.attempts >= item.maxAttempts) {
          item.status = 'failed'
          item.nextEligibleAt = null
          item.finishedAt = at
          item.lastError =
            message ??
            (input.retryable === false
              ? 'reported as non-retryable'
              : `failed after ${item.attempts} attempt(s)`)
        } else {
          item.status = 'queued'
          item.nextEligibleAt = new Date(
            this.nowMs() + backoffDelayMs(item.attempts, this.limits)
          ).toISOString()
          item.lastError = message ?? 'run failed; retry scheduled'
        }
        return { result: structuredClone(item), changed: true }
      })
    )
  }

  /** Stop claims for this agent. Enqueue, ack, nack and cancel keep working. */
  async pause(agentId: string): Promise<QueueSnapshot> {
    return this.serial(() =>
      this.store.mutate(agentId, (draft): QueueMutation<QueueSnapshot> => {
        const changed = !draft.paused
        draft.paused = true
        return { result: snapshotOf(draft), changed }
      })
    )
  }

  async resume(agentId: string): Promise<QueueSnapshot> {
    return this.serial(() =>
      this.store.mutate(agentId, (draft): QueueMutation<QueueSnapshot> => {
        const changed = draft.paused
        draft.paused = false
        return { result: snapshotOf(draft), changed }
      })
    )
  }

  /**
   * Cancel a queued or running item. Cancelling a running item revokes its
   * lease, so the old holder can no longer ack. Terminal items are refused.
   */
  async cancel(agentId: string, itemId: string, reason?: string): Promise<QueueItem> {
    const id = parseQueueId(itemId, 'item', 'queue/invalid-item')
    return this.serial(async () => {
      await this.recoverInternal(agentId)
      return this.store.mutate(agentId, (draft): QueueMutation<QueueItem> => {
        const item = findQueueItem(draft, id)
        if (isTerminalStatus(item.status)) {
          throw new AgentQueueError(
            'queue/terminal',
            `Item "${item.id}" already finished as ${item.status}; it cannot be cancelled.`
          )
        }
        const at = this.nowIso()
        item.status = 'cancelled'
        item.lease = null
        item.nextEligibleAt = null
        item.finishedAt = at
        item.updatedAt = at
        const message = boundedText(reason, 'reason')
        if (message) item.lastError = message
        return { result: structuredClone(item), changed: true }
      })
    })
  }

  /**
   * Move an item to another agent's queue (tail position, fresh sequence).
   *
   * The move is a three-step protocol so a crash cannot duplicate or lose the
   * item: mark the source item `transferOut` (and revoke any lease), write the
   * target item plus a receipt, then remove the source copy. Recovery resolves
   * a leftover marker against the target receipt. The old lease token is dead
   * the moment the source is marked, so a late ack from the previous owner is
   * refused.
   */
  async reassign(agentId: string, itemId: string, targetAgentId: string): Promise<QueueItem> {
    const sourceAgent = parseQueueId(agentId, 'agent', 'queue/invalid-agent')
    const targetAgent = parseQueueId(targetAgentId, 'agent', 'queue/invalid-agent')
    const id = parseQueueId(itemId, 'item', 'queue/invalid-item')
    if (sourceAgent === targetAgent) {
      throw new AgentQueueError('queue/same-agent', 'Reassign needs a different target agent.')
    }
    return this.serial(async () => {
      await this.recoverInternal(sourceAgent)
      await this.recoverInternal(targetAgent)
      const targetBefore = await this.store.load(targetAgent)
      if (
        activeItemCount(targetBefore) >= this.limits.maxDepth ||
        targetBefore.items.length >= QUEUE_HARD_LIMITS.itemsPerAgent
      ) {
        throw new AgentQueueError(
          'queue/full',
          `Agent "${targetAgent}" has no room for a reassigned item (${activeItemCount(targetBefore)} active, limit ${this.limits.maxDepth}).`
        )
      }

      const transferId = this.idFactory('xfer')
      const marked = await this.store.mutate(sourceAgent, (draft): QueueMutation<QueueItem> => {
        const item = findQueueItem(draft, id)
        if (isTerminalStatus(item.status)) {
          throw new AgentQueueError(
            'queue/terminal',
            `Item "${item.id}" already finished as ${item.status}; it cannot be reassigned.`
          )
        }
        if (item.transferOut !== null) {
          throw new AgentQueueError('queue/not-claimable', `Item "${item.id}" is already being transferred.`)
        }
        const at = this.nowIso()
        item.transferOut = {
          id: transferId,
          toAgentId: targetAgent,
          at,
          fromStatus: item.status === 'running' ? 'running' : 'queued',
          fromNextEligibleAt: item.nextEligibleAt
        }
        item.lease = null
        item.status = 'queued'
        item.nextEligibleAt = null
        item.updatedAt = at
        return { result: structuredClone(item), changed: true }
      })

      const ensureAtTarget = (): Promise<QueueItem> =>
        this.store.mutate(targetAgent, (draft): QueueMutation<QueueItem> => {
          const receipt = draft.transferReceipts[transferId]
          if (receipt) {
            const existing = draft.items.find((item) => item.id === receipt.itemId)
            if (existing) return { result: structuredClone(existing), changed: false }
            throw new AgentQueueError(
              'queue/invalid-state',
              `Transfer "${transferId}" was received by "${targetAgent}" but its item "${receipt.itemId}" is gone.`
            )
          }
          const existing = draft.items.find((item) => item.transferIn?.id === transferId)
          if (existing) return { result: structuredClone(existing), changed: false }
          if (
            activeItemCount(draft) >= this.limits.maxDepth ||
            draft.items.length >= QUEUE_HARD_LIMITS.itemsPerAgent
          ) {
            throw new AgentQueueError(
              'queue/full',
              `Agent "${targetAgent}" has no room for a reassigned item (${activeItemCount(draft)} active, limit ${this.limits.maxDepth}).`
            )
          }
          const at = this.nowIso()
          draft.sequence += 1
          const moved: QueueItem = {
            ...structuredClone(marked),
            agentId: draft.agentId,
            sequence: draft.sequence,
            status: 'queued',
            lease: null,
            nextEligibleAt: null,
            updatedAt: at,
            transferOut: null,
            transferIn: { id: transferId, fromAgentId: sourceAgent, at }
          }
          draft.items.push(moved)
          draft.transferReceipts[transferId] = { itemId: moved.id, at }
          trimTransferReceipts(draft)
          return { result: structuredClone(moved), changed: true }
        })

      let moved: QueueItem
      try {
        moved = await ensureAtTarget()
      } catch (error) {
        const targetAfter = await this.store.load(targetAgent)
        const landed =
          targetAfter.transferReceipts[transferId] !== undefined ||
          targetAfter.items.some((item) => item.transferIn?.id === transferId)
        if (!landed) {
          await this.store.mutate(sourceAgent, (draft): QueueMutation<void> => {
            const item = draft.items.find((candidate) => candidate.id === id)
            if (!item || item.transferOut?.id !== transferId) return { result: undefined, changed: false }
            revertTransfer(item, this.nowIso(), this.nowMs(), this.limits)
            return { result: undefined, changed: true }
          })
          throw error
        }
        // The target write may have committed before surfacing an error; the
        // receipt is the authority, so read the item back instead of replaying.
        moved = await ensureAtTarget()
      }

      await this.store.mutate(sourceAgent, (draft): QueueMutation<void> => {
        const index = draft.items.findIndex(
          (candidate) => candidate.id === id && candidate.transferOut?.id === transferId
        )
        if (index === -1) return { result: undefined, changed: false }
        draft.items.splice(index, 1)
        return { result: undefined, changed: true }
      })
      return moved
    })
  }

  /** Run the documented recovery policy and report what changed. */
  async recover(agentId: string): Promise<QueueRecoveryReport> {
    const agent = parseQueueId(agentId, 'agent', 'queue/invalid-agent')
    return this.serial(() => this.recoverInternal(agent))
  }

  /**
   * Drop old terminal history. Active items and receipts are never touched.
   * Returns the number of items removed.
   */
  async prune(agentId: string, options: QueuePruneOptions = {}): Promise<number> {
    const retainFinishedMs = options.retainFinishedMs ?? 7 * 24 * 60 * 60 * 1000
    const maxFinishedItems = options.maxFinishedItems ?? 200
    if (!Number.isSafeInteger(retainFinishedMs) || retainFinishedMs < 0) {
      throw new AgentQueueError('queue/invalid-config', 'retainFinishedMs must be a non-negative integer.')
    }
    if (!Number.isSafeInteger(maxFinishedItems) || maxFinishedItems < 0) {
      throw new AgentQueueError('queue/invalid-config', 'maxFinishedItems must be a non-negative integer.')
    }
    return this.serial(() =>
      this.store.mutate(agentId, (draft): QueueMutation<number> => {
        const nowMs = this.nowMs()
        const keep = new Set<string>()
        const finished = draft.items
          .filter((item) => isTerminalStatus(item.status))
          .sort((left, right) => right.sequence - left.sequence)
        for (const item of finished) {
          const at = item.finishedAt === null ? 0 : Date.parse(item.finishedAt)
          if (keep.size >= maxFinishedItems || nowMs - at > retainFinishedMs) continue
          keep.add(item.id)
        }
        const before = draft.items.length
        draft.items = draft.items.filter((item) => !isTerminalStatus(item.status) || keep.has(item.id))
        return { result: before - draft.items.length, changed: before !== draft.items.length }
      })
    )
  }

  /**
   * The recovery pass; callers hold the instance chain.
   *
   * 1. Resolve reassignment markers against the target's receipt.
   * 2. Reclaim expired leases: retry with backoff, or fail at the attempt cap.
   *
   * Never acks anything. An item is either retried or failed, so a crash while
   * running is at-least-once execution but at-most-once acknowledgement.
   */
  private async recoverInternal(agentId: string): Promise<QueueRecoveryReport> {
    const agent = parseQueueId(agentId, 'agent', 'queue/invalid-agent')
    const report: QueueRecoveryReport = {
      agentId: agent,
      retriedLeases: [],
      failedLeases: [],
      completedTransfers: [],
      revertedTransfers: []
    }

    const document = await this.store.load(agent)
    for (const item of document.items) {
      const transfer = item.transferOut
      if (!transfer) continue
      const target = await this.store.load(transfer.toAgentId)
      const landed =
        target.transferReceipts[transfer.id] !== undefined ||
        target.items.some((candidate) => candidate.transferIn?.id === transfer.id)
      await this.store.mutate(agent, (draft): QueueMutation<void> => {
        const current = draft.items.find((candidate) => candidate.id === item.id)
        if (!current || current.transferOut?.id !== transfer.id) {
          return { result: undefined, changed: false }
        }
        if (landed) {
          draft.items = draft.items.filter((candidate) => candidate !== current)
          report.completedTransfers.push(transfer.id)
        } else {
          revertTransfer(current, this.nowIso(), this.nowMs(), this.limits)
          report.revertedTransfers.push(transfer.id)
        }
        return { result: undefined, changed: true }
      })
    }

    const nowMs = this.nowMs()
    await this.store.mutate(agent, (draft): QueueMutation<void> => {
      let changed = false
      for (const item of draft.items) {
        if (item.status !== 'running' || item.lease === null) continue
        if (Date.parse(item.lease.expiresAt) > nowMs) continue
        const attempts = item.attempts
        item.lease = null
        item.updatedAt = new Date(nowMs).toISOString()
        if (attempts >= item.maxAttempts) {
          item.status = 'failed'
          item.finishedAt = item.updatedAt
          item.lastError = `lease expired after ${attempts} attempt(s)`
          report.failedLeases.push({ itemId: item.id, attempts })
        } else {
          item.status = 'queued'
          item.nextEligibleAt = new Date(nowMs + backoffDelayMs(attempts, this.limits)).toISOString()
          item.lastError = 'lease expired; retry scheduled'
          report.retriedLeases.push({ itemId: item.id, attempts })
        }
        changed = true
      }
      return { result: undefined, changed }
    })
    return report
  }
}
