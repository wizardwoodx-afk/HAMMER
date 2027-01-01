/**
 * RECOVERR - durable-execution recovery contract.
 *
 * A run is durable because its steps are journaled before and after they run.
 * When the process dies mid-run, three durable records disagree: the
 * hash-chained step journal (what ran), Run Control (how the run ended up) and
 * the effect outbox (which consequential effects were staged but unresolved).
 * RECOVERR reconciles them: it verifies the chain, fences the task with its
 * lease, re-arms the durable wakes the journal says are still pending, and
 * reports staged effects - it never re-applies a committed effect and never
 * executes a staged one.
 *
 * These are the renderer-facing shapes; the service that produces them is
 * src/main/services/recoverr.ts. Nothing here carries task content beyond the
 * title the task store already shows in the rail.
 */
import { z } from 'zod'

/** Where one run stands, as RECOVERR classifies it. */
export type RecoverrRunState =
  /** Interrupted (open step, stale run, paused run or staged effect): recoverable now. */
  | 'recoverable'
  /** Suspended by RECOVERR (Run Control paused, optional wake time recorded). */
  | 'suspended'
  /** Running and fresh - nothing to recover. */
  | 'active'
  /** Run Control ended it, or nothing is pending: recovery refuses. */
  | 'terminal'
  /** The journal chain, a record shape, or a store is unreadable: recovery refuses. */
  | 'corrupt'

/** Why a run was listed. Typed so the UI can phrase each one honestly. */
export type RecoverrReason =
  | 'interrupted-step'
  | 'interrupted-run'
  | 'run-paused'
  | 'staged-effects'
  | 'recoverr-suspended'

/** One run as the Recovery tab and the status counts see it. */
export interface RecoverrRunView {
  taskId: string
  /** The task's title from the task store, or the id when the task is gone. */
  title: string
  /** The engine the task runs under ('personal' | 'work', or a legacy spelling). */
  engine: string
  state: RecoverrRunState
  reasons: RecoverrReason[]
  /** One dense sentence: the reasons plus any refusal, in words.
   *  Examples: "2 unfinished steps · run paused", "Journal chain is broken at step 4". */
  reason: string
  /** Run Control status of the newest non-terminal handle, when one exists. */
  runStatus: string | null
  /** Started journal steps with no terminal record. */
  openSteps: number
  /** Effects staged but unresolved for this task. */
  stagedEffects: number
  /** Timestamp of the newest journal step (or run/handle activity when none). */
  lastStepAt: string | null
  /** How long ago that was, in milliseconds. */
  ageMs: number
  /** Set while a RECOVERR suspension is recorded for the task. */
  suspendedUntil?: string
}

/** Aggregate counts over every run RECOVERR can see. */
export interface RecoverrStatusView {
  counts: Record<RecoverrRunState, number>
  total: number
  scannedAt: string
  /** Stores this scan could not read (named, never silently reset):
   *  'step-journal' | 'run-control' | 'effect-outbox' | 'recoverr'. */
  unreadable: string[]
}

/**
 * The outcome of one recovery attempt. Attempts are idempotent per run state:
 * the same journal tip returns the same attemptId (and `repeated: true`)
 * instead of doing the work twice.
 */
export interface RecoverrAttemptView {
  attemptId: string
  taskId: string
  at: string
  repeated: boolean
  /** Epoch of the task lease the attempt ran under (null on a pure replay). */
  leaseEpoch: number | null
  openSteps: number
  /** Open timer steps re-armed into the wake queue. */
  rearmedTimers: number
  /** Staged effect intent ids left untouched for reconciliation. */
  stagedEffects: string[]
  runIds: string[]
  /** Whether the attempt's audit record landed in the signed runtime ledger. */
  auditRecorded: boolean
}

/** The result of a suspend/resume/cancel: the action and the fresh classification. */
export interface RecoverrControlView {
  action: 'suspend' | 'resume' | 'cancel'
  at: string
  run: RecoverrRunView
}

/** The fixed methods the preload exposes as window.selfimpulse.recoverr. */
export interface RecoverrBridge {
  status: () => Promise<RecoverrStatusView>
  list: () => Promise<RecoverrRunView[]>
  recover: (input: { taskId: string }) => Promise<RecoverrAttemptView>
  suspend: (input: { taskId: string; until?: string }) => Promise<RecoverrControlView>
  resume: (input: { taskId: string }) => Promise<RecoverrControlView>
  cancel: (input: { taskId: string; reason?: string }) => Promise<RecoverrControlView>
}

/** Display labels for the state chips (sentence case, ui vocabulary). */
export const RECOVERR_STATE_LABELS: Record<RecoverrRunState, string> = {
  recoverable: 'Recoverable',
  suspended: 'Suspended',
  active: 'Running',
  terminal: 'Settled',
  corrupt: 'Needs repair'
}

/* ── IPC boundary schemas ─────────────────────────────────────────────────
   The renderer sends only ids and bounded text; every handler parses with
   one of these before touching state. */

export const RecoverrTaskInputSchema = z.object({
  taskId: z.string().trim().min(1).max(200)
})

export const RecoverrSuspendInputSchema = z.object({
  taskId: z.string().trim().min(1).max(200),
  /** ISO instant after which the suspension should wake; must be in the future. */
  until: z.iso.datetime({ offset: true }).optional()
})

export const RecoverrCancelInputSchema = z.object({
  taskId: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(500).optional()
})

/** status/list take no argument at all. */
export const RecoverrNoArgSchema = z.undefined()

export type RecoverrTaskInput = z.infer<typeof RecoverrTaskInputSchema>
export type RecoverrSuspendInput = z.infer<typeof RecoverrSuspendInputSchema>
export type RecoverrCancelInput = z.infer<typeof RecoverrCancelInputSchema>
