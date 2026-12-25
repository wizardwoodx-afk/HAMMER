/**
 * The seam between the company control plane and the agent runtime.
 *
 * The company service decides *who should wake and why*. It never starts a
 * run, never calls a tool and never decides an approval. An implementation of
 * `CompanyRuntimePort` lives in the runtime layer, and every action it takes
 * on a heartbeat still crosses Nomos (`govern()`) and the approval broker the
 * same way any other agent action does. A refusal or an approval is reported
 * back here as data; the company model only records it.
 */
import type { HeartbeatTrigger } from './schemas'

/** What the runtime needs to know about the agent it is waking. */
export interface HeartbeatAgentView {
  id: string
  name: string
  role: string
  title: string
  capabilities: string[]
}

export interface HeartbeatDispatchRequest {
  organizationId: string
  heartbeatId: string
  agent: HeartbeatAgentView
  trigger: HeartbeatTrigger
  /** External cause: a task, comment or approval id. Opaque here. */
  triggerRef: string | null
  detail: string | null
}

/**
 * The runtime answers one request. `accepted` means a run was admitted (or a
 * wake was queued by it) - not that the work succeeded. `approvalId` is set
 * when the run parked behind an approval; resolving that approval is the
 * approval surface's job, and the resolution comes back as a new heartbeat
 * with trigger `approval-resolution`.
 */
export interface HeartbeatDispatchResult {
  accepted: boolean
  runId?: string
  approvalId?: string
  reason?: string
}

export interface CompanyRuntimePort {
  dispatchHeartbeat(request: HeartbeatDispatchRequest): Promise<HeartbeatDispatchResult>
}
