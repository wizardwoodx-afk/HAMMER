import type { SelfImpulseApi } from '../shared/types'
import type { SecurityShellBridge } from '../shared/ipc'
import type { MarketplaceAgentsBridge } from '../shared/marketplaceAgents'
import type { RecoverrBridge } from '../shared/recoverr'

/**
 * The sovereign plane is one fixed method per wire channel (see the preload's
 * `sovereign`), never a caller that takes an arbitrary channel name: a channel
 * the preload did not name cannot be reached from the renderer.
 */
export type SovereignBridge = Record<
  string,
  ((payload?: unknown) => Promise<unknown>) | undefined
>

declare global {
  interface Window {
    selfimpulse: SelfImpulseApi & {
      sovereign?: SovereignBridge
      /** The security shell's fixed doors (see shared/ipc SecurityShellBridge). */
      securityShell?: SecurityShellBridge
      /** Ready-made agents marketplace (see shared/marketplaceAgents). */
      marketplaceAgents: MarketplaceAgentsBridge
      /** RECOVERR durable-execution recovery (see shared/recoverr). */
      recoverr: RecoverrBridge
    }
  }
}

export {}
