/**
 * SelfImpulse OS — connectors/mcp/protocol
 *
 * The MCP (Model Context Protocol) wire vocabulary this layer speaks:
 * JSON-RPC 2.0 envelopes, the method set we use (initialize, tools/list,
 * tools/call) and the server→client elicitation request. Two protocol
 * revisions are supported: '2025-06-18' (the spec revision that introduced
 * elicitation) and '2026-07-28' (the current streamable-HTTP revision we
 * negotiate by default). Envelope helpers (`rpcRequest`, `isRpcError`) are
 * the only places raw JSON-RPC shapes are constructed.
 */

/* ---------------------------------------------------------------- */
/* Protocol revisions                                                */
/* ---------------------------------------------------------------- */

/**
 * MCP protocol versions this client can negotiate. '2025-06-18' introduced
 * the elicitation capability; '2026-07-28' is the current streamable-HTTP
 * revision (session header + SSE responses) we offer first and fall back
 * from when the server only knows the older revision.
 */
export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2026-07-28"] as const;

/** Any negotiated protocol revision. */
export type McpProtocolVersion = (typeof MCP_PROTOCOL_VERSIONS)[number];

/** The revision we advertise in the `initialize` handshake. */
export const LATEST_MCP_PROTOCOL_VERSION: McpProtocolVersion = "2026-07-28";

/** The MCP method names this layer uses (snake kept as-is on the wire). */
export const MCP_METHODS = {
  initialize: "initialize",
  toolsList: "tools/list",
  toolsCall: "tools/call",
  elicitationCreate: "elicitation/create",
} as const;

/* ---------------------------------------------------------------- */
/* JSON-RPC 2.0 envelopes                                            */
/* ---------------------------------------------------------------- */

/** A client→server (or server→client) JSON-RPC request. */
export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: Record<string, unknown>;
}

/** A successful JSON-RPC response (result present, error absent). */
export interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: number | string | null;
  result: unknown;
}

/** The error object carried inside a failed JSON-RPC response. */
export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

/** A failed JSON-RPC response (error present, result absent). */
export interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: number | string | null;
  error: JsonRpcErrorObject;
}

/** Any response message (success or failure). */
export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

/** Any message that can appear on the wire in either direction. */
export type JsonRpcMessage = JsonRpcRequest | JsonRpcResponse;

/**
 * Build a JSON-RPC request envelope. `params` is omitted when empty so the
 * wire shape matches MCP servers that reject a params key on notifications.
 */
export function rpcRequest(
  id: number | string,
  method: string,
  params?: Record<string, unknown>
): JsonRpcRequest {
  const request: JsonRpcRequest = { jsonrpc: "2.0", id, method };
  if (params !== undefined && Object.keys(params).length > 0) request.params = params;
  return request;
}

/** Type guard: is this message a request (has a method)? */
export function isRpcRequest(message: unknown): message is JsonRpcRequest {
  if (typeof message !== "object" || message === null) return false;
  const m = message as Record<string, unknown>;
  return m.jsonrpc === "2.0" && typeof m.method === "string" && m.id !== undefined;
}

/**
 * Type guard: is this message a failed JSON-RPC response? A response is a
 * failure when it carries an `error` object with numeric `code` and string
 * `message` — exactly what transports surface as thrown OsErrors upstream.
 */
export function isRpcError(message: unknown): message is JsonRpcFailure {
  if (typeof message !== "object" || message === null) return false;
  const m = message as Record<string, unknown>;
  if (m.jsonrpc !== "2.0" || m.error === undefined || m.error === null) return false;
  const e = m.error as Record<string, unknown>;
  return typeof e.code === "number" && typeof e.message === "string";
}

/** Type guard: a successful response (has `result`, no `error`). */
export function isRpcSuccess(message: unknown): message is JsonRpcSuccess {
  if (typeof message !== "object" || message === null) return false;
  const m = message as Record<string, unknown>;
  return m.jsonrpc === "2.0" && m.error === undefined && "result" in m;
}

/** Monotonic id sequence for one client (JSON-RPC ids must be unique). */
export function makeRpcIdSeq(): () => number {
  let next = 1;
  return () => next++;
}

/* ---------------------------------------------------------------- */
/* MCP payload shapes                                                */
/* ---------------------------------------------------------------- */

/** Client/server implementation identity exchanged at handshake. */
export interface McpImplementationInfo {
  name: string;
  version: string;
}

/**
 * Capability bags negotiated at initialize. We only care about two server
 * capabilities — `tools` (we want the tool list) and `elicitation` (the
 * server may ask the user structured questions mid-call). Unknown
 * capability keys are preserved verbatim.
 */
export interface McpCapabilities {
  tools?: Record<string, unknown>;
  elicitation?: Record<string, unknown>;
  [capability: string]: unknown;
}

/** `initialize` request params (client → server). */
export interface InitializeParams {
  protocolVersion: string;
  capabilities: McpCapabilities;
  clientInfo: McpImplementationInfo;
}

/** `initialize` response result (server → client). */
export interface InitializeResult {
  protocolVersion: string;
  capabilities: McpCapabilities;
  serverInfo: McpImplementationInfo;
  instructions?: string;
}

/** An MCP tool descriptor as the server reports it in `tools/list`. */
export interface McpToolDescriptor {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

/** `tools/list` response result. */
export interface ToolsListResult {
  tools: McpToolDescriptor[];
}

/** `tools/call` request params. */
export interface ToolsCallParams {
  name: string;
  arguments?: Record<string, unknown>;
}

/** One content part of a `tools/call` result (we consume text and data). */
export interface McpContentPart {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

/** `tools/call` response result — text parts plus structured payload. */
export interface ToolsCallResult {
  content?: McpContentPart[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/**
 * `elicitation/create` request params (server → client): a human-readable
 * message plus a JSON-Schema-ish form the user must answer.
 */
export interface ElicitationCreateParams {
  message: string;
  requestedSchema: Record<string, unknown>;
}

/**
 * The client's answer to an elicitation: 'accept' carries the filled form
 * in `content`; 'decline'/'cancel' carry nothing.
 */
export interface ElicitationAnswer {
  action: "accept" | "decline" | "cancel";
  content?: Record<string, unknown>;
}

/** Extract the elicitation params out of raw JSON-RPC params. */
export function elicitationParamsOf(params: Record<string, unknown>): ElicitationCreateParams {
  const message = typeof params.message === "string" ? params.message : "";
  const requestedSchema =
    typeof params.requestedSchema === "object" && params.requestedSchema !== null
      ? (params.requestedSchema as Record<string, unknown>)
      : {};
  return { message, requestedSchema };
}

/** Standard JSON-RPC error codes we emit (server-side failures). */
export const RPC_ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;
