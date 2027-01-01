/**
 * JSON-RPC 2.0 framing for MCP transports (Spec §3.2 / §4.3).
 *
 * MCP speaks JSON-RPC 2.0 over two transports: stdio (newline-delimited
 * JSON, one message per line) and streamable HTTP (one POST per message).
 * This module provides the transport-agnostic pieces:
 *
 * - message types (`JsonRpcRequest/Response/Notification`) and parsers;
 * - the {@link InteractiveProcess} / {@link McpTransportHost} ports —
 *   **THE LOUD DOCUMENTATION**: `HostProcess.spawn` waits for process
 *   exit, which fundamentally cannot serve a long-lived request/response
 *   session. The application shell therefore implements
 *   `McpTransportHost.spawnInteractive` on top of `child_process` and
 *   injects it through `ToolDeps.mcpTransportHost`. The engine stays pure
 *   — it never spawns an unmanaged child (CONVENTIONS §1).
 * - {@link McpStdioConnection}: correlation of request ids to pending
 *   promises, notification fan-out, timeout handling, close semantics;
 * - the initialize-handshake constants every MCP client uses.
 */

import { deferred } from "../../shared/async";
import type { Deferred } from "../../shared/async";
import { withTimeout } from "../../shared/async";
import type { SpawnRequest, SpawnResult } from "../../host/types";

// ---------------------------------------------------------------------------
// Protocol constants
// ---------------------------------------------------------------------------

/** MCP protocol version this client speaks (2024-11-05 spec revision). */
export const MCP_PROTOCOL_VERSION = "2024-11-05";

/** Client identity sent in the initialize handshake. */
export const MCP_CLIENT_INFO = { name: "cowork-engine", version: "1.0.0" } as const;

/** Default per-request timeout for MCP calls (tools can be slow). */
export const MCP_DEFAULT_TIMEOUT_MS = 60_000;

// ---------------------------------------------------------------------------
// Interactive process ports (implemented by the SHELL, not the engine)
// ---------------------------------------------------------------------------

/**
 * A long-lived child process the engine can write lines to and read lines
 * from — the shape `HostProcess.spawn` cannot express (it resolves only at
 * exit). The shell implements this over `child_process`:
 *
 * - `write(line)` — sends one line (the connection appends `\n`);
 * - `onLine(cb)` — registers the stdout line listener (lines are complete,
 *   newline-stripped, UTF-8);
 * - `kill()` — terminates the process (SIGTERM, then SIGKILL by the shell);
 * - `exited` — resolves with the final {@link SpawnResult} once dead.
 */
export interface InteractiveProcess {
  write(line: string): void;
  onLine(cb: (line: string) => void): void;
  kill(): void;
  exited: Promise<SpawnResult>;
}

/**
 * The host capability that spawns interactive processes. Injected as
 * `ToolDeps.mcpTransportHost`. Returning `null` means "stdio transport
 * unavailable in this environment" (e.g. a restricted sandbox) — MCP HTTP
 * servers still work; stdio servers fail fast with an actionable error.
 */
export interface McpTransportHost {
  spawnInteractive(req: SpawnRequest): InteractiveProcess | null;
}

// ---------------------------------------------------------------------------
// JSON-RPC message types
// ---------------------------------------------------------------------------

/** A JSON-RPC 2.0 error object. */
export interface JsonRpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

/** Client → server request. */
export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown;
}

/** Server → client notification (no id, no reply expected). */
export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

/** Server → client response (exactly one of result/error). */
export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: JsonRpcErrorShape;
}

/** Anything a server line can decode to. */
export type JsonRpcInbound = JsonRpcResponse | JsonRpcNotification | JsonRpcRequest;

/**
 * Parse one inbound line. Returns `null` for blank/garbage lines (they are
 * logged by the connection, never thrown — a chatty server must not crash
 * the session).
 */
export function parseJsonRpcLine(line: string): JsonRpcInbound | null {
  const trimmed = line.trim();
  if (trimmed === "") return null;
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (obj["jsonrpc"] !== "2.0") return null;
  if (typeof obj["method"] === "string") {
    // Request (has id) or notification (no id).
    if (obj["id"] !== undefined && obj["id"] !== null) {
      return { jsonrpc: "2.0", id: obj["id"] as number | string, method: obj["method"], params: obj["params"] };
    }
    return { jsonrpc: "2.0", method: obj["method"], params: obj["params"] };
  }
  if (obj["result"] !== undefined || obj["error"] !== undefined) {
    return {
      jsonrpc: "2.0",
      id: (obj["id"] ?? null) as number | string | null,
      result: obj["result"],
      error: obj["error"] as JsonRpcErrorShape | undefined,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Connection interface (uniform over stdio and HTTP)
// ---------------------------------------------------------------------------

/** Request outcome: result value or a mapped protocol error. */
export type JsonRpcCallResult<T> =
  | { ok: true; result: T }
  | { ok: false; error: JsonRpcErrorShape };

/** The transport-agnostic connection every MCP client method uses. */
export interface JsonRpcConnection {
  /** Send a request and await its correlated response (with timeout). */
  request<T = unknown>(
    method: string,
    params?: unknown,
    options?: { timeoutMs?: number },
  ): Promise<JsonRpcCallResult<T>>;
  /** Fire-and-forget notification. */
  notify(method: string, params?: unknown): void;
  /** Terminate the connection (kill process / drop session). */
  close(): Promise<void>;
  /** True once the underlying transport is gone. */
  isClosed(): boolean;
}

// ---------------------------------------------------------------------------
// Stdio connection
// ---------------------------------------------------------------------------

export interface McpStdioConnectionOptions {
  /** Per-request timeout (default {@link MCP_DEFAULT_TIMEOUT_MS}). */
  timeoutMs?: number;
  /** Observer for unparseable lines and notifications (logging). */
  onGarbageLine?: (line: string) => void;
  /** Observer for server-initiated notifications (e.g. tools/list_changed). */
  onNotification?: (notification: JsonRpcNotification) => void;
  /** Observer for server-initiated requests (e.g. sampling). */
  onServerRequest?: (request: JsonRpcRequest) => void;
}

/**
 * JSON-RPC over a newline-delimited stdio child process.
 *
 * Correlation: every `request` allocates a monotonically increasing id,
 * parks a {@link Deferred} in a map, and writes the JSON line. The single
 * line reader resolves/rejects pending entries, fans notifications out to
 * observers, and ignores server requests we cannot answer (observed, not
 * silently dropped). On `close()`, every pending request rejects with a
 * transport-closed error and the process is killed.
 */
export class McpStdioConnection implements JsonRpcConnection {
  private readonly proc: InteractiveProcess;
  private readonly options: McpStdioConnectionOptions;
  private nextId = 1;
  private readonly pending = new Map<number | string, Deferred<JsonRpcCallResult<unknown>>>();
  private closed = false;

  constructor(proc: InteractiveProcess, options: McpStdioConnectionOptions = {}) {
    this.proc = proc;
    this.options = options;
    proc.onLine((line) => this.handleLine(line));
    // Process death resolves `exited`; convert it to a close signal so no
    // request waits forever on a dead server.
    void proc.exited.then(() => {
      this.failAllPending("transport_closed", "The MCP server process exited");
    }).catch(() => {
      this.failAllPending("transport_closed", "The MCP server process crashed");
    });
  }

  /** Spawn via a transport host — convenience factory. */
  static spawn(
    host: McpTransportHost,
    req: SpawnRequest,
    options?: McpStdioConnectionOptions,
  ): McpStdioConnection | null {
    const proc = host.spawnInteractive(req);
    if (!proc) return null;
    return new McpStdioConnection(proc, options);
  }

  async request<T = unknown>(
    method: string,
    params?: unknown,
    options?: { timeoutMs?: number },
  ): Promise<JsonRpcCallResult<T>> {
    if (this.closed) {
      return { ok: false, error: { code: -32000, message: "Connection is closed" } };
    }
    const id = this.nextId++;
    const waiter = deferred<JsonRpcCallResult<unknown>>();
    this.pending.set(id, waiter);
    const message: JsonRpcRequest = { jsonrpc: "2.0", id, method, params };
    try {
      this.proc.write(JSON.stringify(message));
    } catch (e) {
      this.pending.delete(id);
      return {
        ok: false,
        error: { code: -32000, message: `Failed to write to MCP server: ${String(e)}` },
      };
    }
    const timeoutMs = options?.timeoutMs ?? this.options.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS;
    try {
      // WHY withTimeout: a hung server must not hang the agent loop; the
      // waiter stays parked but its timeout abandons the caller.
      return await withTimeout(waiter.promise, timeoutMs, `MCP ${method}`) as JsonRpcCallResult<T>;
    } catch {
      this.pending.delete(id);
      return {
        ok: false,
        error: { code: -32001, message: `MCP request "${method}" timed out after ${timeoutMs}ms` },
      };
    }
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    const message: JsonRpcNotification = { jsonrpc: "2.0", method, params };
    try {
      this.proc.write(JSON.stringify(message));
    } catch {
      // Notifications are fire-and-forget; a dead pipe surfaces via close().
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.failAllPending("transport_closed", "Connection closed by client");
    try {
      this.proc.kill();
      await this.proc.exited;
    } catch {
      // Already dead — nothing to await.
    }
  }

  isClosed(): boolean {
    return this.closed;
  }

  /** Route one inbound line to its destination. */
  private handleLine(line: string): void {
    const message = parseJsonRpcLine(line);
    if (message === null) {
      this.options.onGarbageLine?.(line);
      return;
    }
    if ("method" in message && "id" in message) {
      // Server-initiated REQUEST (e.g. roots/list, sampling) — the engine
      // implements no server capabilities, so it is observed and declined.
      this.options.onServerRequest?.(message);
      this.declineServerRequest(message);
      return;
    }
    if ("method" in message) {
      this.options.onNotification?.(message);
      return;
    }
    if (message.id === null) {
      // A response without id cannot be correlated — observed, not fatal.
      this.options.onGarbageLine?.(line);
      return;
    }
    const waiter = this.pending.get(message.id);
    if (!waiter) return; // late response to an already-timed-out request
    this.pending.delete(message.id);
    if (message.error !== undefined) {
      waiter.resolve({ ok: false, error: message.error });
    } else {
      // SAFETY: MCP results are untyped at the transport boundary; the
      // client layer validates with zod before use.
      waiter.resolve({ ok: true, result: message.result });
    }
  }

  /** Politely decline a server request with a method-not-found error. */
  private declineServerRequest(request: JsonRpcRequest): void {
    try {
      const response: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: request.id,
        error: { code: -32601, message: `Method not supported by cowork-engine client: ${request.method}` },
      };
      this.proc.write(JSON.stringify(response));
    } catch {
      // Dead pipe — close() will surface it.
    }
  }

  private failAllPending(code: string, message: string): void {
    for (const [, waiter] of this.pending) {
      waiter.resolve({ ok: false, error: { code: -32000, message: `${message} (${code})` } });
    }
    this.pending.clear();
  }
}
