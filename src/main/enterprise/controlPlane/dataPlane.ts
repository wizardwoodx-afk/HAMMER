/**
 * The data plane seam: where an admitted deployment actually runs.
 *
 * The control plane records intent and hands it across this interface. It
 * does not implement the interface, does not start workloads itself, and
 * carries no tool that an agent could execute. A data-plane implementation
 * (Kubernetes operator, SSH supervisor, a local supervisor process) lives
 * outside this module and remains responsible for the workload's own
 * governance.
 *
 * No implementation ships in this slice. The interface exists so the control
 * plane's records and the eventual executor agree on one shape.
 */
import type { ComputeDriverKind } from './schemas'

/** One durable deployment intent, exactly as the control plane recorded it. */
export interface DataPlaneDispatchRequest {
  deploymentId: string
  installationId: string
  namespaceId: string
  agentId: string
  revisionId: string
  revision: number
  driver: ComputeDriverKind
  target: string
}

/**
 * What the data plane reports back. `accepted` means the intent was taken
 * into custody, not that the agent is healthy. `externalId` is opaque to the
 * control plane and is recorded only for correlation.
 */
export interface DataPlaneReceipt {
  accepted: boolean
  externalId?: string
  message?: string
}

export interface DataPlanePort {
  readonly id: string
  dispatch(request: DataPlaneDispatchRequest): Promise<DataPlaneReceipt>
}
