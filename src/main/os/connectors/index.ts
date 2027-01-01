/**
 * SelfImpulse OS — connectors/index
 *
 * The connector layer's public surface: MCP protocol/transports/client, the
 * OAuth token vault, the provider registry, the elicitation bridge, the
 * disconnect sweep — plus `connectorLayer(space)`, the memoised per-space
 * bundle (vault + providers + sweep) over one store handle. Everything is
 * space-bound: one layer per space, one vault per space, one sweep per
 * space; the only sanctioned cross-space touch is the vault's read-only
 * uniqueness check (see oauth/vault.ts header).
 */

import { osConfig } from "@/main/os/kernel/config";
import type { Clock } from "@/main/os/kernel/clock";
import { isSpace } from "@/main/os/kernel/space";
import type { Space } from "@/main/os/kernel/space";
import { openStore } from "@/main/os/storage";
import type { SpaceStore } from "@/main/os/storage/types";
import { VaultTokenVault } from "./oauth/vault";
import { DisconnectSweepImpl } from "./disconnect";
import { PROVIDERS, providerFor } from "./providers";

/* Contract re-exports (never redefined — see CONTRACTS.md). */
export type {
  ConnectorSession,
  ConnectorProviderAdapter,
  ConnectorToolDescriptor,
  ConnectorConnectOpts,
  DerivedDataMarker,
  DisconnectSweep,
  TokenVault,
} from "./types";

/* MCP wire layer. */
export {
  MCP_PROTOCOL_VERSIONS,
  LATEST_MCP_PROTOCOL_VERSION,
  MCP_METHODS,
  RPC_ERROR_CODES,
  rpcRequest,
  isRpcError,
  isRpcRequest,
  isRpcSuccess,
  makeRpcIdSeq,
  elicitationParamsOf,
} from "./mcp/protocol";
export type {
  JsonRpcRequest,
  JsonRpcResponse,
  JsonRpcSuccess,
  JsonRpcFailure,
  JsonRpcErrorObject,
  JsonRpcMessage,
  McpProtocolVersion,
  McpImplementationInfo,
  McpCapabilities,
  InitializeParams,
  InitializeResult,
  McpToolDescriptor,
  ToolsListResult,
  ToolsCallParams,
  ToolsCallResult,
  McpContentPart,
  ElicitationCreateParams,
  ElicitationAnswer,
} from "./mcp/protocol";

export {
  InProcessTransport,
  StreamableHttpTransport,
  parseMessages,
  isElicitingServer,
} from "./mcp/transport";
export type {
  McpTransport,
  McpServerHandler,
  McpServerChannel,
  ElicitingServer,
  StreamableHttpTransportOpts,
  FetchLike,
  FetchResponseLike,
} from "./mcp/transport";

export { McpClient, sessionFor } from "./mcp/client";
export type { McpClientOpts, SessionForOpts, ElicitationHandler } from "./mcp/client";

/* Vault. */
export { VaultTokenVault, derivedUntilStamp } from "./oauth/vault";
export type { VaultTokenVaultOpts } from "./oauth/vault";

/* Providers. */
export { PROVIDERS, providerFor } from "./providers";
export {
  GoogleWorkspaceAdapter,
  GoogleMockServer,
  GOOGLE_DEFAULT_SCOPES,
  GOOGLE_MCP_URL_DEFAULT,
} from "./providers/google";
export { SlackAdapter, SlackMockServer, SLACK_DEFAULT_SCOPES } from "./providers/slack";
export { GithubAdapter, GithubMockServer, GITHUB_DEFAULT_SCOPES } from "./providers/github";
export {
  MicrosoftAdapter,
  MicrosoftMockServer,
  MICROSOFT_DEFAULT_SCOPES,
} from "./providers/microsoft";
export { NotionAdapter, NotionMockServer, NOTION_DEFAULT_SCOPES } from "./providers/notion";
export { TravelAdapter, TravelMockServer, TRAVEL_DEFAULT_SCOPES, KYOTO_SPRING_FARE_BAND } from "./providers/travel";
export { BankAdapter, BankMockServer, BANK_DEFAULT_SCOPES } from "./providers/bank";
export { MailAdapter, MailMockServer, MAIL_DEFAULT_SCOPES } from "./providers/mail";
export { DERIVED_DATA_TTL_DAYS } from "./providers/support";

/* Elicitation + disconnect. */
export { ElicitationBridge, ELICITATION_TIMEOUT_MS } from "./elicitation";
export type { ElicitationBridgeOpts } from "./elicitation";
export { DisconnectSweepImpl, sweepDerived } from "./disconnect";
export type { DisconnectSweepOpts, DisconnectCounts, SweepCounts } from "./disconnect";

/* Internal row shapes (vault + sweep consumers). */
export type { SecretRow, DerivedMarkerRow } from "./internal";

/* ---------------------------------------------------------------- */
/* Per-space layer                                                   */
/* ---------------------------------------------------------------- */

/** One space's connector layer: vault + provider registry + sweep. */
export interface ConnectorLayer {
  readonly space: Space;
  readonly vault: VaultTokenVault;
  readonly providers: typeof PROVIDERS;
  readonly sweep: DisconnectSweepImpl;
  /** The store handle the layer owns (space-bound, engine-checked). */
  readonly store: SpaceStore;
}

/** Options for `connectorLayer` — any override skips memoisation. */
export interface ConnectorLayerOpts {
  store?: SpaceStore;
  clock?: Clock;
  rootSecret?: string;
  /** Read-only other-space handle for the vault's uniqueness check. */
  openOther?: (space: Space) => Promise<SpaceStore>;
}

const layers = new Map<Space, ConnectorLayer>();

/**
 * The memoised per-space connector bundle over `openStore(space)` (or an
 * injected store for tests). Memoisation applies only to the no-opts form
 * — production calls `connectorLayer('home')` and gets one layer for the
 * process; tests pass their own store/clock/openOther and get a fresh,
 * unpolluted layer every time.
 */
export async function connectorLayer(
  space: Space,
  opts: ConnectorLayerOpts = {}
): Promise<ConnectorLayer> {
  if (!isSpace(space)) {
    throw new Error("connectorLayer requires space 'home'|'desk'");
  }
  const memoised = layers.get(space);
  if (memoised !== undefined && Object.keys(opts).length === 0) {
    return memoised;
  }
  const store = opts.store ?? (await openStore(space));
  const rootSecret = opts.rootSecret ?? osConfig().keySecret;
  const vault = new VaultTokenVault(space, {
    store,
    clock: opts.clock,
    rootSecret,
    openOther: opts.openOther,
  });
  const sweep = new DisconnectSweepImpl({
    vault,
    store,
    clock: opts.clock,
    providers: PROVIDERS,
  });
  const layer: ConnectorLayer = {
    space,
    vault,
    providers: PROVIDERS,
    sweep,
    store,
  };
  if (Object.keys(opts).length === 0) {
    layers.set(space, layer);
  }
  return layer;
}

/** Test affordance: drop the memoised layers (isolation between suites). */
export function resetConnectorLayersForTests(): void {
  layers.clear();
}
