/**
 * SelfImpulse OS — connectors/types
 *
 * MCP-based connector layer. Per-space OAuth grants: ONE account cannot be
 * linked to both spaces (the vault refuses same provider+account across
 * spaces). Tokens live in the secrets vault, NEVER in prompts. Google rules
 * (eff. 1 Feb 2027): derived data (indexes, profiles, embeddings) max 30
 * days, delete on disconnect, no training — enforced by expiry stamps.
 */

import type { ConnectionProvider } from "../schemas/shared";
import type { Space } from "../kernel/space";

export interface ConnectorToolDescriptor {
  /** MCP-flavoured tool name on the remote server. */
  remoteName: string;
  title: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ConnectorSession {
  readonly id: string;
  readonly provider: ConnectionProvider;
  readonly space: Space;
  /** JSON-RPC-ish transport: streamable HTTP MCP in production, in-proc here. */
  call(method: string, params: Record<string, unknown>): Promise<unknown>;
  listTools(): Promise<ConnectorToolDescriptor[]>;
  /** Elicitation (MCP form requests) forwarded to the user. */
  onElicitation?: (req: { message: string; form: Record<string, unknown> }) => Promise<Record<string, unknown>>;
  close(): void;
}

export interface ConnectorProviderAdapter {
  readonly provider: ConnectionProvider;
  readonly title: string;
  /** Narrowest scopes this provider needs. */
  readonly defaultScopes: readonly string[];
  /** True when the adapter can serve without real credentials (sandbox demo). */
  readonly sandboxCapable: boolean;
  /** OAuth entry URL (null when the provider uses local simulation). */
  authorizeUrl(opts: { redirectUri: string; state: string }): string | null;
  /** Build a live session for an existing connection (mock mode when no token). */
  connect(opts: ConnectorConnectOpts): Promise<ConnectorSession>;
}

export interface ConnectorConnectOpts {
  space: Space;
  tokenRef: string;
  scopes: string[];
  /** Vault handle resolution is done by the caller (vault never leaks). */
  resolveToken(handle: string): Promise<string | null>;
}

/** Token vault: encrypted, per-space, provider+account uniqueness enforced. */
export interface TokenVault {
  readonly space: Space;
  store(handle: string, secret: string, meta: { provider: ConnectionProvider; account: string }): Promise<void>;
  resolve(handle: string): Promise<string | null>;
  rotate(handle: string, newSecret: string): Promise<void>;
  /** One-click disconnect: removes token AND derived data expiry markers. */
  destroy(handle: string): Promise<void>;
  handles(): Promise<{ handle: string; provider: ConnectionProvider; account: string; storedAt: string }[]>;
}

export interface DerivedDataMarker {
  /** Which connector the data derived from. */
  provider: ConnectionProvider;
  space: Space;
  /** Enforced TTL for derived data (Google: 30 days max). */
  expiresAt: string;
  /** What derived artifacts expire: memory ids, embedding ids, caches. */
  scope: "memories" | "embeddings" | "caches" | "all";
  note: string;
}

/** Disconnect enforcement: delete tokens, derived data, derived indexes. */
export interface DisconnectSweep {
  for(provider: ConnectionProvider, space: Space): Promise<{ tokensRemoved: number; derivedExpired: number }>;
}
