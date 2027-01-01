/**
 * SelfImpulse OS — connectors/mcp/client
 *
 * `McpClient` — the MCP client half: initialize handshake with capability
 * negotiation (the server must expose BOTH `tools` and `elicitation` — we
 * only connect to servers that can ask the user structured questions
 * instead of guessing), tools/list mapping onto `ConnectorToolDescriptor`,
 * tools/call with content extraction (structuredContent passes through
 * untouched; text-only results come back joined), and elicitation routing
 * via `onElicitation`. `sessionFor` wraps a client into the frozen
 * `ConnectorSession` shape the provider adapters hand out.
 */

import { OsError } from "@/main/os/kernel/errors";
import { newId } from "@/main/os/kernel/ids";
import type { ConnectionProvider } from "@/main/os/schemas/shared";
import type { Space } from "@/main/os/kernel/space";
import type { ConnectorSession, ConnectorToolDescriptor } from "../types";
import type { McpTransport } from "./transport";
import {
  LATEST_MCP_PROTOCOL_VERSION,
  MCP_METHODS,
  MCP_PROTOCOL_VERSIONS,
  elicitationParamsOf,
  isRpcError,
  makeRpcIdSeq,
  rpcRequest,
  type InitializeResult,
  type McpCapabilities,
  type McpImplementationInfo,
  type ToolsCallResult,
  type ToolsListResult,
} from "./protocol";

/** Elicitation handler signature shared with `ConnectorSession`. */
export type ElicitationHandler = (
  req: { message: string; form: Record<string, unknown> }
) => Promise<Record<string, unknown>>;

/** Options for `McpClient` beyond its transport. */
export interface McpClientOpts {
  clientInfo?: McpImplementationInfo;
}

/**
 * The MCP client. One instance per connection: owns the JSON-RPC id
 * sequence, the negotiated capabilities and the elicitation handler.
 * Transport errors and JSON-RPC failures surface as thrown OsErrors —
 * message-blind, per the content-blind logging law.
 */
export class McpClient {
  private readonly ids = makeRpcIdSeq();
  private negotiated?: InitializeResult;
  private readonly clientInfo: McpImplementationInfo;

  constructor(
    readonly transport: McpTransport,
    opts: McpClientOpts = {}
  ) {
    this.clientInfo = opts.clientInfo ?? { name: "selfimpulse-os", version: "1.0.0" };
  }

  /**
   * MCP `initialize` handshake. Advertises the latest protocol revision we
   * support plus our elicitation capability, then negotiates down if the
   * server only speaks an older revision we know. Enforces the capability
   * contract: the server must expose `tools` AND `elicitation` — a server
   * that cannot ask the user questions cannot serve this OS safely.
   */
  async initialize(): Promise<InitializeResult> {
    const params = {
      protocolVersion: LATEST_MCP_PROTOCOL_VERSION,
      capabilities: {
        elicitation: {},
      },
      clientInfo: this.clientInfo,
    };
    const response = await this.send(MCP_METHODS.initialize, params);
    const result = response as InitializeResult;
    if (
      typeof result !== "object" ||
      result === null ||
      typeof result.protocolVersion !== "string" ||
      typeof result.capabilities !== "object" ||
      result.capabilities === null
    ) {
      throw new OsError("connector_disconnected", "MCP initialize result is malformed");
    }
    const caps: McpCapabilities = result.capabilities;
    if (caps.tools === undefined) {
      throw new OsError("connector_disconnected", "MCP server did not negotiate the tools capability");
    }
    if (caps.elicitation === undefined) {
      throw new OsError(
        "connector_disconnected",
        "MCP server did not negotiate the elicitation capability"
      );
    }
    // Negotiate the protocol revision: ours if the server speaks it, else
    // an older revision we support, else the server's claim is refused.
    if (!MCP_PROTOCOL_VERSIONS.includes(result.protocolVersion as (typeof MCP_PROTOCOL_VERSIONS)[number])) {
      throw new OsError(
        "connector_disconnected",
        `MCP server speaks unsupported protocol version '${result.protocolVersion}'`
      );
    }
    this.negotiated = result;
    return result;
  }

  /** `tools/list`, mapped onto the connector-layer descriptor shape. */
  async listTools(): Promise<ConnectorToolDescriptor[]> {
    const result = await this.send(MCP_METHODS.toolsList, {}) as ToolsListResult;
    const tools = Array.isArray(result?.tools) ? result.tools : [];
    return tools.map((tool) => ({
      remoteName: tool.name,
      title: tool.title ?? tool.name,
      description: tool.description ?? "",
      parameters: (tool.inputSchema ?? {}) as Record<string, unknown>,
    }));
  }

  /**
   * `tools/call` with content extraction: when the server answered with
   * `structuredContent` it is passed through verbatim (this is what the
   * bridge and memory layers consume, including the derivedUntil stamp);
   * otherwise the text content parts are joined with newlines. A tool that
   * answered `isError: true` throws connector_disconnected with a blind
   * message instead of leaking the error text.
   */
  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const params = { name, arguments: args };
    const result = await this.send(MCP_METHODS.toolsCall, params) as ToolsCallResult;
    if (result && typeof result === "object" && result.isError === true) {
      throw new OsError("connector_disconnected", `MCP tool '${name}' reported an error`);
    }
    if (result && typeof result === "object" && result.structuredContent !== undefined) {
      return result.structuredContent;
    }
    const parts = result?.content ?? [];
    return parts
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .filter((text) => text.length > 0)
      .join("\n");
  }

  /**
   * Raw method call — the `ConnectorSession.call` surface. `initialize`
   * must run first for anything other than initialize itself.
   */
  async call(method: string, params: Record<string, unknown>): Promise<unknown> {
    return await this.send(method, params);
  }

  /**
   * Register the elicitation handler. When the server sends an
   * 'elicitation/create' request (a form for the user), the handler's
   * answer object is returned to the server as the response — the user
   * answers, the tool call resumes. Non-elicitation server requests are
   * answered with a method-not-found error.
   */
  onElicitation(handler: ElicitationHandler): void {
    if (typeof this.transport.onServerRequest !== "function") {
      return; // transport cannot receive server-initiated requests
    }
    this.transport.onServerRequest(async (request) => {
      if (request.method !== MCP_METHODS.elicitationCreate) {
        throw new OsError("bad_request", `unexpected server request '${request.method}'`);
      }
      const { message, requestedSchema } = elicitationParamsOf(
        (request.params ?? {}) as Record<string, unknown>
      );
      return await handler({ message, form: requestedSchema });
    });
  }

  /** Close the underlying transport (idempotent by transport contract). */
  close(): void {
    this.transport.close();
  }

  /** The negotiated initialize result (null before the handshake ran). */
  negotiatedCapabilities(): InitializeResult | null {
    return this.negotiated ?? null;
  }

  /** Send one request envelope; throw on JSON-RPC failure envelopes. */
  private async send(method: string, params: Record<string, unknown>): Promise<unknown> {
    const request = rpcRequest(this.ids(), method, params);
    const response = await this.transport.send(request);
    if (isRpcError(response)) {
      const err = response.error;
      throw new OsError("connector_disconnected", `MCP rpc error ${err.code}: ${err.message}`, {
        detail: { rpcCode: err.code },
      });
    }
    return response.result;
  }
}

/** Options for wrapping an `McpClient` into a `ConnectorSession`. */
export interface SessionForOpts {
  id: string;
  provider: ConnectionProvider;
  space: Space;
  onElicitation?: ElicitationHandler;
}

/**
 * Wrap an `McpClient` into the frozen `ConnectorSession` shape: stamps the
 * connection identity (id/provider/space), delegates call/listTools/close,
 * and wires the optional elicitation handler through to the client.
 */
export function sessionFor(opts: SessionForOpts, client: McpClient): ConnectorSession {
  if (opts.onElicitation) client.onElicitation(opts.onElicitation);
  const session: ConnectorSession = {
    id: opts.id,
    provider: opts.provider,
    space: opts.space,
    async call(method: string, params: Record<string, unknown>): Promise<unknown> {
      return await client.call(method, params);
    },
    async listTools(): Promise<ConnectorToolDescriptor[]> {
      return await client.listTools();
    },
    close(): void {
      client.close();
    },
  };
  if (opts.onElicitation) {
    // The optional session surface mirrors the client handler one-to-one.
    (session as { onElicitation?: ElicitationHandler }).onElicitation = opts.onElicitation;
  }
  return session;
}
