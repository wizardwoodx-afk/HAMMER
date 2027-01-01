/**
 * Native Composio Connector — connects to the Composio MCP server.
 *
 * SelfImpulse's own implementation: connects to https://connect.composio.dev/mcp
 * via MCP protocol, exposes 7 meta-tools for discovering and executing 1,500+
 * app actions. Fully native, no external SaaS dependency beyond the MCP endpoint.
 * Works in both single-agent (agent) and crew (team) modes.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SecretStore } from "../../backend/security";

const COMPOSIO_MCP_URL = "https://connect.composio.dev/mcp";

/** API origin and the session route that mints a per-user MCP surface. */
export const COMPOSIO_API_BASE = "https://backend.composio.dev";
export const COMPOSIO_SESSION_PATH = "/api/v3.1/tool_router/session";

/** One MCP endpoint plus the headers it expects. */
export interface ComposioSessionSurface {
  url: string;
  headers: Record<string, string>;
}

/**
 * Find the MCP surface inside a session payload. Composio documents the
 * shape as `session.mcp.{url,headers}`, but the REST envelope has carried
 * `mcp`, `mcp_url`/`mcp_headers` and nested `data` wrappers across releases,
 * so the reader looks for a URL-bearing object (with optional headers)
 * anywhere in the documented branches instead of pinning one shape.
 */
function findSessionSurface(value: unknown, depth = 0): ComposioSessionSurface | null {
  if (!value || typeof value !== "object" || depth > 5) return null;
  const record = value as Record<string, unknown>;
  const rawUrl =
    typeof record.url === "string"
      ? record.url
      : typeof record.mcp_url === "string"
        ? record.mcp_url
        : null;
  if (rawUrl && /^https?:\/\//i.test(rawUrl)) {
    const rawHeaders = (record.headers ?? record.mcp_headers) as Record<string, unknown> | undefined;
    const headers: Record<string, string> = {};
    if (rawHeaders && typeof rawHeaders === "object") {
      for (const [key, headerValue] of Object.entries(rawHeaders)) {
        if (typeof headerValue === "string") headers[key] = headerValue;
      }
    }
    return { url: rawUrl, headers };
  }
  for (const key of ["mcp", "session", "data", "result"]) {
    const hit = findSessionSurface(record[key], depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** Parse a session payload into its MCP surface (null when absent). */
export function parseComposioSession(payload: unknown): ComposioSessionSurface | null {
  return findSessionSurface(payload);
}

/**
 * Mint a Composio session over REST and return the MCP surface it exposes.
 * `fetchImpl` is injectable so tests exercise the request contract offline.
 */
export async function createComposioSession(
  apiKey: string,
  entityId: string,
  fetchImpl: typeof fetch = fetch
): Promise<ComposioSessionSurface> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetchImpl(`${COMPOSIO_API_BASE}${COMPOSIO_SESSION_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify({ user_id: entityId, mcp: true }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Composio session request failed (HTTP ${response.status}).`);
    }
    const payload: unknown = await response.json();
    const surface = parseComposioSession(payload);
    if (!surface) throw new Error("Composio session response carried no MCP surface.");
    const headers = { ...surface.headers };
    if (!Object.keys(headers).some((key) => key.toLowerCase() === "x-api-key")) {
      headers["x-api-key"] = apiKey;
    }
    return { url: surface.url, headers };
  } finally {
    clearTimeout(timer);
  }
}

/** A connected Composio app account. */
export interface ComposioAccount {
  id: string;
  app: string;
  name: string;
  description: string;
  authConfigId: string;
  connectedAt: number;
  enabled: boolean;
  toolsCount: number;
}

/** Result of a Composio action execution. */
export interface ComposioActionResult {
  successful: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

/** A connected-account record as returned by the list_connected_accounts meta-tool. */
export interface ComposioConnectedAccountRecord {
  connectedAccountId?: string;
  id?: string;
  app: string;
  name?: string;
  description?: string;
  authConfigId?: string;
  connectedAt?: number;
  enabled?: boolean;
  toolsCount?: number;
}

/** Meta-tool definitions from Composio (7 tools). */
export const COMPOSIO_META_TOOLS = {
  listToolkits: "composio.list_toolkits",
  getToolkitActions: "composio.get_toolkit_actions",
  getToolkitAuthConfigs: "composio.get_toolkit_auth_configs",
  initiateConnection: "composio.initiate_connection",
  getConnectionStatus: "composio.get_connection_status",
  executeAction: "composio.execute_action",
  listConnectedAccounts: "composio.list_connected_accounts",
} as const;

/** MCP client wrapper for Composio. */
export class ComposioMCPClient {
  private client: Client | null = null;
  private transport: StreamableHTTPClientTransport | null = null;
  private connected = false;
  private apiKey: string | null = null;
  private entityId: string | null = null;
  /** Which MCP surface the last connect used: a minted session or the static endpoint. */
  private sessionMode: "session" | "static" | null = null;
  private secretStore: SecretStore;

  constructor(secretStore: SecretStore) {
    this.secretStore = secretStore;
  }

  /** Connect to the Composio MCP server with API key. */
  async connect(apiKey: string, entityId?: string): Promise<{ signInUrl?: string }> {
    this.apiKey = apiKey;
    this.entityId = entityId ?? `selfimpulse_${Date.now().toString(36)}`;

    // Reconnecting replaces any previous client/transport pair; close the old
    // one first so a retry cannot leak a dangling session.
    await this.closeQuietly();

    /* Current integration surface: a per-user session exposes one MCP URL
       with its own headers. The static endpoint stays as the fallback for
       accounts or networks where session creation is unavailable. */
    const session = await createComposioSession(apiKey, this.entityId).catch(() => null);
    this.sessionMode = session ? "session" : "static";
    const url = session?.url ?? COMPOSIO_MCP_URL;
    const headers = session?.headers ?? {
      Authorization: `Bearer ${apiKey}`,
      "X-Entity-ID": this.entityId,
    };

    this.transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers },
    });

    this.client = new Client({
      name: "selfimpulse-composio",
      version: "0.3.0",
    });

    try {
      await this.client.connect(this.transport);
    } catch {
      // Network down, bad key, or endpoint gone: surface one actionable,
      // secret-free error and leave no half-open client behind. The raw SDK
      // error is not forwarded — it can embed request details (headers/URL).
      await this.closeQuietly();
      this.sessionMode = null;
      this.apiKey = null;
      throw new Error(
        "Composio connection failed. Check the API key and the network connection, then try again."
      );
    }
    this.connected = true;

    // Seal the key as soon as the connection is live — before any probe — so
    // a failing meta-tool call can never strand a working connection with
    // nothing stored for the next launch.
    await this.secretStore.put("composio:api_key", apiKey);
    if (entityId) await this.secretStore.put("composio:entity_id", entityId);

    // Probe for a sign-in/toolkit hint, but a probe failure must not fail a
    // connection that already authenticated: the connector is live either way.
    try {
      const toolkitsResult = await this.callTool(COMPOSIO_META_TOOLS.listToolkits, {});
      return toolkitsResult as { signInUrl?: string };
    } catch {
      return {};
    }
  }

  /** Close the live client (if any) and clear connection state. Never throws. */
  private async closeQuietly(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.transport = null;
    this.connected = false;
    if (client) {
      try {
        await client.close();
      } catch {
        // Already broken; clearing state above is what matters.
      }
    }
  }

  /** Disconnect from the Composio MCP server and drop the sealed key. */
  async disconnect(): Promise<void> {
    await this.closeQuietly();
    this.sessionMode = null;
    this.apiKey = null;
    this.entityId = null;
    // Symmetric with connect()'s sealing: an explicit disconnect must not
    // leave the key behind to silently reconnect on the next launch.
    this.secretStore.remove("composio:api_key");
    this.secretStore.remove("composio:entity_id");
  }

  /** Call a meta-tool on the Composio MCP server. */
  async callTool(toolName: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.client || !this.connected) {
      throw new Error("Composio MCP client not connected");
    }
    const result = await this.client.callTool({ name: toolName, arguments: args });
    const structured = (result as { structuredContent?: unknown }).structuredContent;
    if (structured !== undefined) return structured;
    const content = (result.content as Array<{ text?: string }> | undefined)?.[0];
    if (content && typeof content === 'object' && typeof content.text === 'string') {
      // Meta-tools answer with JSON text, but a plain-text reply is data too —
      // hand it back verbatim instead of failing the whole call on a parse error.
      try {
        return JSON.parse(content.text);
      } catch {
        return content.text;
      }
    }
    return result;
  }

  /** Execute a Composio action via the execute_action meta-tool. */
  async executeAction(connectedAccountId: string, action: string, params: Record<string, unknown>): Promise<ComposioActionResult> {
    const result = await this.callTool(COMPOSIO_META_TOOLS.executeAction, {
      connectedAccountId,
      action,
      params,
    }) as { successful?: boolean; data?: Record<string, unknown>; error?: string };
    return {
      // A result that carries an error but no explicit verdict is a failure,
      // never a silent success.
      successful: result.successful ?? !result.error,
      data: result.data,
      error: result.error,
    };
  }

  /** List all connected accounts. */
  async listConnectedAccounts(): Promise<ComposioConnectedAccountRecord[]> {
    const result = await this.callTool(COMPOSIO_META_TOOLS.listConnectedAccounts, {}) as { connectedAccounts?: ComposioConnectedAccountRecord[] };
    return result.connectedAccounts ?? [];
  }

  /** Get available toolkits. */
  async listToolkits(): Promise<Array<Record<string, unknown>>> {
    const result = await this.callTool(COMPOSIO_META_TOOLS.listToolkits, {}) as { toolkits?: Array<Record<string, unknown>> };
    return result.toolkits ?? [];
  }

  /** Get actions for a toolkit. */
  async getToolkitActions(toolkitSlug: string): Promise<Array<Record<string, unknown>>> {
    const result = await this.callTool(COMPOSIO_META_TOOLS.getToolkitActions, { toolkitSlug }) as { actions?: Array<Record<string, unknown>> };
    return result.actions ?? [];
  }

  /** Get auth configs for a toolkit. */
  async getToolkitAuthConfigs(toolkitSlug: string): Promise<Array<Record<string, unknown>>> {
    const result = await this.callTool(COMPOSIO_META_TOOLS.getToolkitAuthConfigs, { toolkitSlug }) as { authConfigs?: Array<Record<string, unknown>> };
    return result.authConfigs ?? [];
  }

  /** Initiate OAuth connection. */
  async initiateConnection(authConfigId: string, redirectUrl?: string): Promise<{ redirectUrl: string; connectedAccountId: string }> {
    const result = await this.callTool(COMPOSIO_META_TOOLS.initiateConnection, { authConfigId, redirectUrl }) as { redirectUrl: string; connectedAccountId: string };
    return { redirectUrl: result.redirectUrl, connectedAccountId: result.connectedAccountId };
  }

  /** Get connection status. */
  async getConnectionStatus(connectedAccountId: string): Promise<unknown> {
    const result = await this.callTool(COMPOSIO_META_TOOLS.getConnectionStatus, { connectedAccountId });
    return result;
  }

  isConnected(): boolean {
    return this.connected;
  }

  getApiKey(): string | null {
    return this.apiKey;
  }

  getEntityId(): string | null {
    return this.entityId;
  }

  getSessionMode(): "session" | "static" | null {
    return this.sessionMode;
  }
}

/** Composio service for SelfImpulse — manages connections and exposes tools. */
export class ComposioService {
  private mcpClient: ComposioMCPClient;
  private accounts = new Map<string, ComposioAccount>();
  private enabled = false;
  private apiKey: string | null = null;

  constructor(private secretStore: SecretStore) {
    this.mcpClient = new ComposioMCPClient(secretStore);
  }

  /** Initialize with stored API key. */
  async initialize(): Promise<void> {
    const apiKey = await this.secretStore.get("composio:api_key");
    const entityId = await this.secretStore.get("composio:entity_id");
    if (apiKey) {
      // Record that a key is sealed even if this boot's connect attempt fails
      // (e.g. network down), so status stays honest: hasApiKey, not connected.
      this.apiKey = apiKey;
      await this.connect(apiKey, entityId ?? undefined);
    }
  }

  /** Secret-free status for the settings surface. */
  getStatus(): {
    connected: boolean;
    hasApiKey: boolean;
    entityId: string | null;
    accounts: number;
    sessionMode: "session" | "static" | null;
  } {
    return {
      connected: this.mcpClient.isConnected(),
      hasApiKey: Boolean(this.apiKey),
      entityId: this.mcpClient.getEntityId(),
      accounts: this.accounts.size,
      sessionMode: this.mcpClient.getSessionMode(),
    };
  }

  /** Connect to Composio MCP server. */
  async connect(apiKey: string, entityId?: string): Promise<{ signInUrl?: string }> {
    const result = await this.mcpClient.connect(apiKey, entityId);
    this.apiKey = apiKey;
    this.enabled = true;
    // The connection is live and the key sealed; an accounts-refresh failure
    // (network blip, meta-tool error) must not retroactively fail connect.
    try {
      await this.refreshAccounts();
    } catch {
      // Accounts populate on the next refresh/status read.
    }
    return result;
  }

  /** Disconnect from Composio. */
  async disconnect(): Promise<void> {
    await this.mcpClient.disconnect();
    this.enabled = false;
    this.apiKey = null;
    this.accounts.clear();
  }

  /** Refresh connected accounts from Composio. */
  async refreshAccounts(): Promise<ComposioAccount[]> {
    if (!this.mcpClient.isConnected()) return [];

    const accounts = await this.mcpClient.listConnectedAccounts();
    this.accounts.clear();

    for (const acc of accounts) {
      this.accounts.set(acc.connectedAccountId ?? acc.id ?? acc.app, {
        id: acc.connectedAccountId ?? acc.id ?? acc.app,
        app: acc.app,
        name: acc.name ?? acc.app,
        description: acc.description ?? "",
        authConfigId: acc.authConfigId ?? "",
        connectedAt: acc.connectedAt ?? Date.now(),
        enabled: acc.enabled ?? true,
        toolsCount: acc.toolsCount ?? 0,
      });
    }

    return Array.from(this.accounts.values());
  }

  /** Get all connected accounts. */
  getAccounts(): ComposioAccount[] {
    return Array.from(this.accounts.values());
  }

  /** Get a specific account. */
  getAccount(id: string): ComposioAccount | undefined {
    return this.accounts.get(id);
  }

  /** Enable/disable an account. */
  setAccountEnabled(id: string, enabled: boolean): boolean {
    const account = this.accounts.get(id);
    if (!account) return false;
    account.enabled = enabled;
    return true;
  }

  /**
   * Remove an account from the local catalog. The meta-tool surface has no
   * unlink call, so the remote connection itself is untouched — say so plainly
   * instead of implying a remote disconnect that never happens.
   */
  async removeAccount(id: string): Promise<boolean> {
    return this.accounts.delete(id);
  }

  /** Execute an action on a connected account. */
  async executeAction(accountId: string, action: string, params: Record<string, unknown>): Promise<ComposioActionResult> {
    const account = this.accounts.get(accountId);
    if (!account || !account.enabled) {
      return { successful: false, error: "Account not found or disabled" };
    }
    return this.mcpClient.executeAction(accountId, action, params);
  }

  /** Get available toolkits from Composio. */
  async getAvailableToolkits(): Promise<Array<Record<string, unknown>>> {
    if (!this.mcpClient.isConnected()) return [];
    return this.mcpClient.listToolkits();
  }

  /** Get actions for a toolkit. */
  async getToolkitActions(toolkitSlug: string): Promise<Array<Record<string, unknown>>> {
    if (!this.mcpClient.isConnected()) return [];
    return this.mcpClient.getToolkitActions(toolkitSlug);
  }

  /** Get auth configs for a toolkit. */
  async getToolkitAuthConfigs(toolkitSlug: string): Promise<Array<Record<string, unknown>>> {
    if (!this.mcpClient.isConnected()) return [];
    return this.mcpClient.getToolkitAuthConfigs(toolkitSlug);
  }

  /** Initiate OAuth connection for an app. */
  async initiateConnection(authConfigId: string, redirectUrl?: string): Promise<{ redirectUrl: string; connectedAccountId: string }> {
    if (!this.mcpClient.isConnected()) {
      throw new Error("Not connected to Composio");
    }
    return this.mcpClient.initiateConnection(authConfigId, redirectUrl);
  }

  /** Most-recent status of one pending connected account (shape owned by the service). */
  async getConnectionStatus(connectedAccountId: string): Promise<unknown> {
    if (!this.mcpClient.isConnected()) {
      throw new Error("Not connected to Composio");
    }
    return this.mcpClient.getConnectionStatus(connectedAccountId);
  }

  /** Check if connected to Composio. */
  isConnected(): boolean {
    return this.mcpClient.isConnected();
  }

  /** Get API key. */
  getApiKey(): string | null {
    return this.apiKey;
  }

  /** Get entity ID. */
  getEntityId(): string | null {
    return this.mcpClient.getEntityId();
  }

  /** Get enabled state. */
  isEnabled(): boolean {
    return this.enabled;
  }

  /** Set enabled state. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** Generate agent tool definitions for connected accounts. */
  getConnectedToolDefinitions(): Array<{
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required?: string[];
    };
  }> {
    const specs: Array<{
      name: string;
      description: string;
      parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] };
    }> = [];

    for (const account of this.accounts.values()) {
      if (!account.enabled) continue;
      specs.push({
        name: `composio_${account.app}_action`,
        description: `Execute actions on ${account.name} (${account.app}): ${account.description}`,
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", description: `Action to execute on ${account.name}` },
            params: { type: "object", description: "Arguments for the action" },
            accountId: { type: "string", description: "Composio connected account ID" },
          },
          required: ["action", "params", "accountId"],
        },
      });
    }
    return specs;
  }
}

/** A connected Composio app account. */
export interface ComposioAccount {
  id: string;
  app: string;
  name: string;
  description: string;
  authConfigId: string;
  connectedAt: number;
  enabled: boolean;
  toolsCount: number;
}

/** Result of a Composio action execution. */
export interface ComposioActionResult {
  successful: boolean;
  data?: Record<string, unknown>;
  error?: string;
}