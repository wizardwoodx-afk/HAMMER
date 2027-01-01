/**
 * SelfImpulse OS — connectors/providers/support
 *
 * Shared plumbing every provider adapter is built from — the same pattern
 * eight times over would be noise, so this module owns:
 *
 *   - `MockMcpServer` — the sandbox MCP "server": providers register canned
 *     tools; it answers initialize/tools-list/tools-call and stamps every
 *     structured result with `meta.derivedUntil = now + 30d` (the Google
 *     derived-data rule baked into every response, whatever the provider).
 *     Optional elicitation rides the `ElicitingServer` channel.
 *   - `BaseProviderAdapter` — the `ConnectorProviderAdapter` skeleton:
 *     sandbox mode (InProcessTransport over the provider's mock) when no
 *     token resolves, real mode (StreamableHttpTransport to the provider's
 *     MCP endpoint, URL from env override) when it does, plus the
 *     `derivedMarkers()` registry the disconnect sweep consumes.
 */

import { isoPlusDays, systemClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { newId } from "@/main/os/kernel/ids";
import type { ConnectionProvider } from "@/main/os/schemas/shared";
import type { Space } from "@/main/os/kernel/space";
import type {
  ConnectorConnectOpts,
  ConnectorProviderAdapter,
  ConnectorSession,
  DerivedDataMarker,
} from "../types";
import { McpClient, sessionFor } from "../mcp/client";
import { InProcessTransport } from "../mcp/transport";
import type {
  ElicitingServer,
  McpServerChannel,
  McpServerHandler,
} from "../mcp/transport";
import { StreamableHttpTransport } from "../mcp/transport";
import { LATEST_MCP_PROTOCOL_VERSION } from "../mcp/protocol";

/** Default derived-data TTL stamped on every connector response (days). */
export const DERIVED_DATA_TTL_DAYS = 30;

/* ---------------------------------------------------------------- */
/* MockMcpServer — the sandbox MCP server                            */
/* ---------------------------------------------------------------- */

/** One canned tool a mock server serves. */
export interface MockTool {
  name: string;
  title: string;
  description: string;
  /** JSON-Schema-ish parameters surface in tools/list. */
  parameters: Record<string, unknown>;
  /**
   * The canned body. Returns the data object; MockMcpServer wraps it into
   * a tools/call result (content text + structuredContent + derivedUntil
   * meta). When the tool needs the user's input, use `ask` instead.
   */
  run(args: Record<string, unknown>): unknown;
  /**
   * Elicitation variant of `run`: the tool asks the user a form first, then
   * produces its answer. Only one of run/ask is set per tool.
   */
  ask?(args: Record<string, unknown>, channel: McpServerChannel): Promise<unknown>;
}

/** Options for constructing a mock MCP server. */
export interface MockMcpServerOpts {
  serverInfo: { name: string; version: string };
  tools: MockTool[];
  clock?: Clock;
  /** Provider name stamped into every response meta. */
  provider: ConnectionProvider;
  /** Derived-data TTL in days (default 30 — the Google rule, all providers). */
  derivedTtlDays?: number;
}

/**
 * The sandbox MCP server: in-proc handler that speaks enough MCP for
 * `McpClient` — initialize handshake (tools + elicitation capabilities,
 * matching what this OS requires), tools/list, tools/call with canned
 * data. Every structured result carries `meta.derivedUntil` = now + TTL
 * so downstream caches/indexes can self-expire. Implements
 * `ElicitingServer` so tools with `ask` can route questions to the
 * client's elicitation handler.
 */
export class MockMcpServer implements McpServerHandler, ElicitingServer {
  private readonly tools: MockTool[];
  private readonly serverInfo: { name: string; version: string };
  private readonly clock: Clock;
  private readonly provider: ConnectionProvider;
  private readonly derivedTtlDays: number;
  private channel: McpServerChannel | null = null;

  constructor(opts: MockMcpServerOpts) {
    this.tools = opts.tools;
    this.serverInfo = opts.serverInfo;
    this.clock = opts.clock ?? systemClock;
    this.provider = opts.provider;
    this.derivedTtlDays = opts.derivedTtlDays ?? DERIVED_DATA_TTL_DAYS;
  }

  /** Bound by InProcessTransport when the server opts into elicitation. */
  bind(channel: McpServerChannel): void {
    this.channel = channel;
  }

  /** The sandbox server has served data — surfaced for diagnostics/tests. */
  servedToolNames(): string[] {
    return this.tools.map((tool) => tool.name);
  }

  async handle(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === "initialize") {
      return {
        protocolVersion: LATEST_MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false }, elicitation: {} },
        serverInfo: this.serverInfo,
      };
    }
    if (method === "tools/list") {
      return {
        tools: this.tools.map((tool) => ({
          name: tool.name,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.parameters,
        })),
      };
    }
    if (method === "tools/call") {
      const name = typeof params.name === "string" ? params.name : "";
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const tool = this.tools.find((candidate) => candidate.name === name);
      if (tool === undefined) {
        throw new Error(`unknown tool: ${name}`);
      }
      const data = tool.ask
        ? await tool.ask(args, this.channel ?? refusedChannel())
        : tool.run(args);
      return this.wrapToolResult(tool, data);
    }
    throw new Error(`unknown method: ${method}`);
  }

  /** Wrap canned data into a tools/call result with the derivedUntil stamp. */
  private wrapToolResult(tool: MockTool, data: unknown): unknown {
    const structured =
      data !== null && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : { value: data };
    const stamped: Record<string, unknown> = {
      ...structured,
      meta: {
        provider: this.provider,
        derivedUntil: isoPlusDays(this.clock.iso(), this.derivedTtlDays),
      },
    };
    return {
      content: [
        {
          type: "text",
          text: `${tool.name} returned ${Array.isArray(data) ? data.length : "a"} result (sandbox)`,
        },
      ],
      structuredContent: stamped,
    };
  }
}

/** Channel used when no elicitation handler was bound — refuses politely. */
function refusedChannel(): McpServerChannel {
  return {
    elicit: () => {
      throw new Error("elicitation requested but no client handler is bound");
    },
  };
}

/* ---------------------------------------------------------------- */
/* BaseProviderAdapter — the adapter skeleton                        */
/* ---------------------------------------------------------------- */

/** Options every provider adapter passes into the shared skeleton. */
export interface BaseAdapterOpts {
  provider: ConnectionProvider;
  title: string;
  /** Narrowest scopes this provider needs (documented per provider). */
  defaultScopes: readonly string[];
  /** OAuth authorize base URL, or null for locally simulated providers. */
  authorizeBaseUrl: string | null;
  /** Env var that overrides the production MCP endpoint URL. */
  mcpUrlEnv: string;
  /** Default production MCP endpoint URL. */
  mcpUrlDefault: string;
  /** Builds the sandbox mock server (clock injected for determinism). */
  mockServer: (clock: Clock) => McpServerHandler;
  clock?: Clock;
}

/**
 * The shared `ConnectorProviderAdapter` skeleton. `connect()` picks the
 * transport by token presence: no resolved token → sandbox mode over
 * `InProcessTransport(mock)` (providers implement the handler directly,
 * NO network); token present → `StreamableHttpTransport` against the
 * provider's real MCP endpoint (env override first). Every connect
 * records a derived-data marker (`derivedMarkers()`) so the disconnect
 * sweep knows what the link has produced.
 */
export class BaseProviderAdapter implements ConnectorProviderAdapter {
  readonly provider: ConnectionProvider;
  readonly title: string;
  readonly defaultScopes: readonly string[];
  readonly sandboxCapable = true;
  private readonly opts: BaseAdapterOpts;
  private readonly clock: Clock;
  private readonly markers: DerivedDataMarker[] = [];

  constructor(opts: BaseAdapterOpts) {
    this.provider = opts.provider;
    this.title = opts.title;
    this.defaultScopes = opts.defaultScopes;
    this.opts = opts;
    this.clock = opts.clock ?? systemClock;
  }

  /** OAuth entry URL with redirect/state, or null when locally simulated. */
  authorizeUrl(opts: { redirectUri: string; state: string }): string | null {
    if (this.opts.authorizeBaseUrl === null) return null;
    const scope = this.defaultScopes.join(" ");
    const url = new URL(this.opts.authorizeBaseUrl);
    url.searchParams.set("redirect_uri", opts.redirectUri);
    url.searchParams.set("state", opts.state);
    url.searchParams.set("scope", scope);
    return url.toString();
  }

  /**
   * Build a live session for an existing connection. Token resolution is
   * the caller's job (the vault never leaks into here): null token means
   * sandbox mode — the in-proc mock server, no network — while a token
   * means the real streamable-HTTP MCP endpoint with a Bearer header.
   */
  async connect(opts: ConnectorConnectOpts): Promise<ConnectorSession> {
    const token = await opts.resolveToken(opts.tokenRef);
    const transport =
      token === null
        ? this.sandboxTransport()
        : this.liveTransport(token);
    const client = new McpClient(transport, {
      clientInfo: { name: "selfimpulse-os-connector", version: "1.0.0" },
    });
    this.noteDerivedMarker(opts.space);
    return sessionFor(
      { id: newId.connectionId(), provider: this.provider, space: opts.space },
      client
    );
  }

  /**
   * Derived-data markers recorded for every session this adapter built
   * (one per connect, 30-day cap). The disconnect sweep consumes these to
   * stamp durable expired rows; the in-memory list is per-process only.
   */
  derivedMarkers(space?: Space): DerivedDataMarker[] {
    return this.markers
      .filter((marker) => (space === undefined ? true : marker.space === space))
      .map((marker) => ({ ...marker }));
  }

  /** Record one marker for a served session (content-blind note). */
  private noteDerivedMarker(space: Space): void {
    this.markers.push({
      provider: this.provider,
      space,
      expiresAt: isoPlusDays(this.clock.iso(), DERIVED_DATA_TTL_DAYS),
      scope: "all",
      note: "connector session established; derived data capped at 30 days",
    });
  }

  /** Sandbox transport: the provider's in-proc mock server. */
  private sandboxTransport() {
    return new InProcessTransport(this.opts.mockServer(this.clock));
  }

  /** Live transport: streamable HTTP to the provider's MCP endpoint. */
  private liveTransport(token: string) {
    const url = process.env[this.opts.mcpUrlEnv]?.trim() || this.opts.mcpUrlDefault;
    return new StreamableHttpTransport({
      url,
      headers: { authorization: `Bearer ${token}` },
    });
  }
}
