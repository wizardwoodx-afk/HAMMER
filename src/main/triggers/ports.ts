/**
 * The seam between the trigger engine and the agent runtime.
 *
 * The engine decides *that* an authenticated, filtered, deduplicated event may
 * run and hands out a lease. It never starts a model, calls a tool or approves
 * anything. The runtime implements this port; every run it starts still
 * crosses Nomos and the approval broker like any other agent action.
 *
 * No implementation lives in this slice. The expected lifecycle is:
 *   lease() -> startRun() -> (run finishes elsewhere) -> ack()
 * and `release()` when the runtime refuses to start the run, so the event can
 * be retried instead of being stuck until its lease expires.
 */
import type { ModelRef } from './schemas'

/** What the runtime needs to know about the agent being woken. */
export interface TriggerAgentView {
  id: string
  name: string
  model: ModelRef
  skills: readonly string[]
  /** Manifest instructions plus the trigger's prompt, already composed. */
  instructions: string
}

export interface TriggerRunRequest {
  tenantId: string
  workspaceId: string
  /** Queued event id; the runtime reports it back with the run outcome. */
  eventId: string
  triggerId: string
  agent: TriggerAgentView
  /** The admitted event payload, for templating and tool input. */
  payload: Record<string, unknown>
  /** Lease the run holds. Ack or release with exactly this id and owner. */
  lease: {
    id: string
    owner: string
    expiresAt: string
  }
}

/**
 * `accepted` means a run was admitted or queued by the runtime - not that it
 * succeeded. `runId` identifies it for later correlation; `reason` explains a
 * refusal.
 */
export interface TriggerRunStart {
  accepted: boolean
  runId?: string
  reason?: string
}

export interface TriggerRuntimePort {
  startRun(request: TriggerRunRequest): Promise<TriggerRunStart>
}
