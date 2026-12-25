/**
 * SelfImpulse Cowork Engine.
 *
 * The single gateway implementation lives in
 * `src/main/backend/gateway/index.ts` (CoworkGateway), including the
 * cowork surface: initialize() runtime
 * wiring, bridged channel adapters (startConfiguredChannels /
 * configureChannel / disconnectChannel), program sessions
 * (createCoworkSession et al.) and their HTTP routes.
 *
 * SelfImpulseCoworkEngine remains as a subclass so existing construction
 * sites (`new SelfImpulseCoworkEngine({ storeFile })` in backend/index.ts)
 * and the `pluginRegistry` field name its lifecycle tests drive keep
 * working unchanged. One implementation, two construction idioms.
 */
import { CoworkGateway, type GatewayOptions } from "../../backend/gateway/index";

export type { TurnRunner } from "../../backend/gateway/index";
export type {
  CoworkRuntimeConfig,
  CoworkRunOptions,
  CoworkEngineEvent,
  CoworkSessionInfo
} from "../../backend/gateway/index";

/** Cowork construction options: the gateway options plus the legacy
 *  workspaceRoot hint (accepted for compatibility; the runtime workspace
 *  arrives via initialize()). */
export type CoworkEngineOptions = GatewayOptions & {
  workspaceRoot?: string;
};

export class SelfImpulseCoworkEngine extends CoworkGateway {
  /** Compat alias: the former engine named its plugin registry
   *  `pluginRegistry`; lifecycle tests and host code drive it by that name. */
  readonly pluginRegistry = this.channelPlugins;

  constructor(options: CoworkEngineOptions) {
    super(options);
  }
}

export { createChannelRegistry as createAdapterRegistry, createWebhookChannel, createConsoleChannel } from "../../backend/gateway/channelAdapters";
export { resolveAgentRoute, pickFirstExistingAgentId } from "../../backend/gateway/routing";
export { buildAgentSessionKey, buildAgentPeerSessionKey, sanitizeAgentId } from "../../backend/gateway/sessionKey";
export { GatewayStore, emptyState } from "../../backend/gateway/store";
export { nextRunAt } from "../../backend/gateway/automations";
export * from "../../backend/gateway/plugins";
