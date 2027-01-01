/**
 * The execution seam between the durable queue and the agent runtime.
 *
 * The queue owns ordering, leases, retries, pause/cancel/reassign and the
 * durable record. It never starts a model, calls a tool or touches a file -
 * that is the runtime's job, behind this port. No implementation lives in this
 * slice; `docs/agent-queue.md` describes the expected loop.
 *
 * Lifecycle for one item:
 *   claim() -> startRun(request) -> the run finishes elsewhere -> ack()/nack()
 * A refusal (`accepted: false`) should be followed by `nack()` so the item is
 * retried (with backoff) or failed instead of sitting leased until it expires.
 */
import type { QueueLease, QueueTask } from './schemas'

/** Everything the runtime needs to execute one claimed item. */
export interface QueueRunRequest {
  agentId: string
  itemId: string
  /** 1-based claim count; the same value appears on the lease's item. */
  attempt: number
  /** Capability proving this runtime is the current holder. */
  lease: QueueLease
  task: QueueTask
}

/**
 * `accepted` means the runtime took the work - not that it succeeded.
 * `runId` correlates later events; `reason` explains a refusal.
 */
export interface QueueRunStart {
  accepted: boolean
  runId?: string
  reason?: string
}

/**
 * Best-effort revocation notice. The queue already invalidated the lease before
 * this is called, so a late ack from the old run is rejected regardless; this
 * just lets the runtime stop burning tokens on work nobody will accept.
 */
export interface QueueCancelRequest {
  agentId: string
  itemId: string
  leaseToken: string
  reason: 'cancelled' | 'lease-expired' | 'reassigned'
}

export interface QueueRuntimePort {
  /** Admit or refuse one claimed item. Must not block until the run finishes. */
  startRun(request: QueueRunRequest): Promise<QueueRunStart>
  /** Optional: stop a run whose lease is gone. */
  cancelRun?(request: QueueCancelRequest): Promise<void>
}
