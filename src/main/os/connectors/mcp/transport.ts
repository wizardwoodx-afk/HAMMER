/**
 * SelfImpulse OS — connectors/mcp/transport
 *
 * Two McpTransport implementations:
 *
 *   1. `InProcessTransport` — the sandbox transport. The "server" is an
 *      in-proc handler object (McpServerHandler) the provider implements
 *      directly; there is NO network. Provider mocks ride this transport,
 *      and elicitation is simulated by a bound channel that routes the
 *      server's question to the client's registered handler.
 *
 *   2. `StreamableHttpTransport` — the production transport. POSTs each
 *      JSON-RPC request to the provider's MCP endpoint with
 *      `Accept: application/json, text/event-stream`, parses both JSON
 *      bodies and SSE `data:` lines, captures the session header, and
 *      dispatches server-initiated requests (elicitation/create) back to
 *      the client's handler, answering them on the same endpoint.
 *
 * Both return the FULL JSON-RPC response envelope from `send`; the client
 * layer decides success/failure via `isRpcError`. `fetch` is injectable so
 * tests exercise the HTTP path without a network.
 */

import { OsError } from "@/main/os/kernel/errors";
import {
  RPC_ERROR_CODES,
  isRpcRequest,
  makeRpcIdSeq,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "./protocol";

/* ---------------------------------------------------------------- */
/* Transport contract                                                */
/* ---------------------------------------------------------------- */

/**
 * The transport surface `McpClient` programs against. `send` resolves with
 * the JSON-RPC response envelope for the sent id (or throws on transport
 * failures — timeouts, dead connections, unparsable bodies).
 */
export interface McpTransport {
  send(request: JsonRpcRequest): Promise<JsonRpcResponse>;
  /** Optional connection setup (handshake re-negotiation, socket open). */
  start?(): Promise<void>;
  close(): void;
  /**
   * Optional: register the handler server-initiated requests (chiefly
   * 'elicitation/create') are routed to. The handler's return value is the
   * JSON-RPC result the client answers with. Transports without reverse
   * requests never implement this.
   */
  onServerRequest?(handler: (request: JsonRpcRequest) => Promise<unknown>): void;
}

/**
 * The sandbox "server": providers implement this directly — one method
 * dispatch, params in, result out. No network, no sockets.
 */
export interface McpServerHandler {
  handle(method: string, params: Record<string, unknown>): Promise<unknown>;
}

/**
 * The reverse channel an elicitation-capable sandbox server uses to ask the
 * client a question mid-call. `elicit` resolves with the user's answer
 * (see protocol.ElicitationAnswer) once the client-side handler replies.
 */
export interface McpServerChannel {
  elicit(params: { message: string; requestedSchema: Record<string, unknown> }): Promise<unknown>;
}

/** A sandbox server that wants the elicitation channel implements this. */
export interface ElicitingServer {
  bind(channel: McpServerChannel): void;
}

/** True when a handler object opted into the elicitation channel. */
export function isElicitingServer(server: McpServerHandler): server is McpServerHandler & ElicitingServer {
  return typeof (server as Partial<ElicitingServer>).bind === "function";
}

/** Content-blind message for handler failures (never echoes content). */
function blindFailureMessage(error: unknown): string {
  if (error instanceof Error && "code" in error) {
    // OsError messages are content-blind by contract; keep code+message.
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? `${code}: ${error.message}` : error.message;
  }
  return "server handler failed";
}

/* ---------------------------------------------------------------- */
/* InProcessTransport (sandbox, no network)                          */
/* ---------------------------------------------------------------- */

/**
 * The sandbox transport: routes every JSON-RPC request into an in-proc
 * `McpServerHandler` and wraps its return value into a success envelope
 * (throws become JSON-RPC error envelopes with a content-blind message).
 * If the handler implements `ElicitingServer`, the transport binds a
 * channel that turns the server's questions into proper
 * 'elicitation/create' requests for the client's registered handler.
 */
export class InProcessTransport implements McpTransport {
  private closed = false;
  private serverRequestHandler?: (request: JsonRpcRequest) => Promise<unknown>;
  private readonly ids = makeRpcIdSeq();

  constructor(private readonly server: McpServerHandler) {
    if (isElicitingServer(server)) {
      server.bind({
        elicit: (params) => this.elicitFromClient(params),
      });
    }
  }

  async send(request: JsonRpcRequest): Promise<JsonRpcResponse> {
    this.assertOpen();
    try {
      const result = await this.server.handle(
        request.method,
        (request.params ?? {}) as Record<string, unknown>
      );
      return { jsonrpc: "2.0", id: request.id, result };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id: request.id,
        error: { code: RPC_ERROR_CODES.internal, message: blindFailureMessage(error) },
      };
    }
  }

  onServerRequest(handler: (request: JsonRpcRequest) => Promise<unknown>): void {
    this.serverRequestHandler = handler;
  }

  close(): void {
    this.closed = true;
  }

  /** Turn the server's elicitation question into a client dispatch. */
  private async elicitFromClient(
    params: { message: string; requestedSchema: Record<string, unknown> }
  ): Promise<unknown> {
    if (this.closed) {
      throw new OsError("connector_disconnected", "in-process transport is closed");
    }
    if (!this.serverRequestHandler) {
      throw new OsError("internal", "server elicited a form but the client registered no handler");
    }
    const request = rpcElicitation(this.ids(), params);
    return await this.serverRequestHandler(request);
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new OsError("connector_disconnected", "in-process transport is closed");
    }
  }
}

/** The JSON-RPC response body we POST back for an elicitation answer. */
function responseEnvelope(id: number | string, result: unknown): unknown {
  return { jsonrpc: "2.0" as const, id, result };
}

/** Build the 'elicitation/create' JSON-RPC request envelope. */
function rpcElicitation(
  id: number,
  params: { message: string; requestedSchema: Record<string, unknown> }
): JsonRpcRequest {
  return {
    jsonrpc: "2.0",
    id,
    method: "elicitation/create",
    params: { message: params.message, requestedSchema: params.requestedSchema },
  };
}

/* ---------------------------------------------------------------- */
/* StreamableHttpTransport (production)                              */
/* ---------------------------------------------------------------- */

/** Structural subset of `Response` the transport needs from `fetch`. */
export interface FetchResponseLike {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

/** Injectable fetch (tests pass a mock; production passes global fetch). */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<FetchResponseLike>;

/** Options for the streamable HTTP MCP transport. */
export interface StreamableHttpTransportOpts {
  /** The provider's MCP endpoint URL. */
  url: string;
  /** Base headers (Authorization: Bearer …) merged into every request. */
  headers: Record<string, string>;
  /** Injectable fetch — tests use a mock; default is the global fetch. */
  fetchImpl?: FetchLike;
  /** Request timeout, default 30s. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** Header names we capture/replay for the MCP session (2026-07-28). */
const SESSION_HEADERS = ["mcp-session-id", "session"];

/**
 * The production MCP transport: JSON-RPC over streamable HTTP. Each request
 * is POSTed as JSON with `Accept: application/json, text/event-stream`;
 * responses are parsed whether they arrive as one JSON object or a stream
 * of SSE `data:` lines. The first response's session header is captured
 * and replayed on every later request. Server-initiated requests found in
 * a response stream are dispatched to the registered handler and answered
 * with a follow-up POST on this same endpoint. Requests time out at 30s.
 */
export class StreamableHttpTransport implements McpTransport {
  private closed = false;
  private serverRequestHandler?: (request: JsonRpcRequest) => Promise<unknown>;
  private sessionId: string | null = null;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(private readonly opts: StreamableHttpTransportOpts) {
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async send(request: JsonRpcRequest): Promise<JsonRpcResponse> {
    this.assertOpen();
    // Queue starts with the original request's messages; server-initiated
    // requests found in any response are answered and their follow-up
    // responses are appended, until the reply to OUR id shows up.
    const queue: unknown[] = await this.postAndParse(request);
    while (queue.length > 0) {
      const message = queue.shift()!;
      if (isRpcRequest(message)) {
        const answer = await this.answerServerRequest(message);
        queue.push(...(await this.postAndParse(responseEnvelope(message.id, answer))));
        continue;
      }
      if (message && typeof message === "object" && "id" in message) {
        const candidate = message as { id: unknown; error?: unknown };
        if (candidate.id === request.id) {
          return message as JsonRpcResponse;
        }
      }
    }
    throw new OsError(
      "connector_disconnected",
      `no JSON-RPC response for request id '${String(request.id)}'`
    );
  }

  onServerRequest(handler: (request: JsonRpcRequest) => Promise<unknown>): void {
    this.serverRequestHandler = handler;
  }

  close(): void {
    this.closed = true;
  }

  /** The captured MCP session id (test/diagnostic surface), if any. */
  capturedSessionId(): string | null {
    return this.sessionId;
  }

  /** POST one JSON-RPC body and parse every message out of the response. */
  private async postAndParse(body: unknown): Promise<unknown[]> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...this.opts.headers,
    };
    if (this.sessionId !== null) {
      headers["mcp-session-id"] = this.sessionId;
    }
    const response = await this.withTimeout(
      this.fetchImpl(this.opts.url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      })
    );
    if (!response.ok) {
      throw new OsError("connector_disconnected", `MCP endpoint HTTP ${response.status}`);
    }
    this.captureSession(response.headers);
    const raw = await response.text();
    return parseMessages(raw);
  }

  /** Dispatch a server-initiated request to the client's handler. */
  private async answerServerRequest(message: JsonRpcRequest): Promise<unknown> {
    if (!this.serverRequestHandler) {
      throw new OsError("internal", "MCP server sent a request but the client registered no handler");
    }
    return await this.serverRequestHandler(message);
  }

  /** Capture the session header the server handed out (either spelling). */
  private captureSession(headers: { get(name: string): string | null }): void {
    for (const name of SESSION_HEADERS) {
      const value = headers.get(name);
      if (value && value.length > 0) {
        this.sessionId = value;
        return;
      }
    }
  }

  /** Race a fetch promise against the transport timeout. */
  private async withTimeout(promise: Promise<FetchResponseLike>): Promise<FetchResponseLike> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new OsError("connector_disconnected", "MCP endpoint timed out")),
            this.timeoutMs
          );
          (timer as unknown as { unref?: () => void })?.unref?.();
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new OsError("connector_disconnected", "streamable HTTP transport is closed");
    }
  }
}

/**
 * Parse every JSON-RPC message out of a response body: a single JSON value
 * (object or array) when the endpoint answered `application/json`, or the
 * concatenation of all SSE `data:` lines when it answered a stream. Blank
 * data lines and SSE comments (`event:`/`id:`/keep-alives) are ignored.
 */
export function parseMessages(raw: string): unknown[] {
  const text = raw.trim();
  if (text.length === 0) return [];
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(text);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      throw new OsError("connector_disconnected", "MCP response body is not valid JSON");
    }
  }
  const out: unknown[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice("data:".length).trim();
    if (payload.length === 0) continue;
    try {
      out.push(JSON.parse(payload) as unknown);
    } catch {
      throw new OsError("connector_disconnected", "SSE data line is not valid JSON");
    }
  }
  return out;
}
