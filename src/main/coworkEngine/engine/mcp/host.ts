// ============================================================================
// MCP HOST — embedded Model Context Protocol server over JSON-RPC 2.0
// ----------------------------------------------------------------------------
// A curated, in-process MCP server that exposes the read-side workspace tools
// plus terminal.exec to foreign clients through a JSON-RPC 2.0 surface:
//
//   initialize  -> protocol handshake (capabilities + serverInfo)
//   tools/list  -> the curated catalog with JSON Schema inputs
//   tools/call  -> validated dispatch into the injected tool runtime
//   ping        -> liveness
//
// Every failure maps to the JSON-RPC error space (-32600/-32601/-32602/
// -32603), and a lone notification returns null. Nothing throws across the
// boundary. Batch arrays are supported; notifications produce no response.
// Workspace lookup and tool execution are injected so the server stays free of
// persistence and process bindings.
// ============================================================================

import { isToolName, TOOL_REGISTRY } from '../shared/domainConstants';
import type { RiskTier, ToolName } from '../shared/domainConstants';
import { domainError } from '../shared/wireErrors';
import { err, ok } from './types';
import type { McpHostDeps, Result } from './types';

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 vocabulary
// ---------------------------------------------------------------------------

/** A JSON-RPC 2.0 request envelope. A missing id marks a notification. */
export interface RpcRequest {
  readonly jsonrpc: '2.0';
  readonly id?: number | string | null;
  readonly method: string;
  readonly params?: unknown;
}

/** JSON-RPC 2.0 error object. */
export interface RpcErrorShape {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

/** Either a successful or a failed JSON-RPC 2.0 response. */
export type RpcResponse =
  | { readonly jsonrpc: '2.0'; readonly id: number | string | null; readonly result: unknown }
  | { readonly jsonrpc: '2.0'; readonly id: number | string | null; readonly error: RpcErrorShape };

/** Protocol revision reported by the initialize handshake. */
export const MCP_PROTOCOL_VERSION = '2025-06-18';

/** Identity reported by the initialize handshake. */
export const MCP_SERVER_INFO = { name: 'cowork-engine', version: '1.0.0' } as const;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

/** Default bound on a single tool result's text so payloads stay bounded. */
const OUTPUT_CAP = 4_000;

/** Build a successful JSON-RPC response. */
function rpcOk(id: number | string | null, result: unknown): RpcResponse {
  return { jsonrpc: '2.0', id, result };
}

/** Build a failed JSON-RPC response. */
function rpcErr(id: number | string | null, code: number, message: string, data?: unknown): RpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

// ---------------------------------------------------------------------------
// Tool catalog (JSON Schema inputs derived from the shared tool registry)
// ---------------------------------------------------------------------------

type JsonSchemaType = 'string' | 'boolean' | 'number';

interface JsonProperty {
  readonly type: JsonSchemaType;
  readonly description: string;
  readonly minimum?: number;
  readonly maximum?: number;
}

interface McpToolSpec {
  readonly name: string;
  readonly description: string;
  readonly properties: Readonly<Record<string, JsonProperty>>;
  readonly required: readonly string[];
}

const MCP_TOOLS: ReadonlyArray<McpToolSpec> = [
  {
    name: 'fs.list',
    description: TOOL_REGISTRY['fs.list'].description,
    properties: {
      path: { type: 'string', description: 'Absolute path inside the workspace mount (starts with /).' },
      recursive: { type: 'boolean', description: 'Recurse into subdirectories (default false).' },
    },
    required: ['path'],
  },
  {
    name: 'fs.read',
    description: TOOL_REGISTRY['fs.read'].description,
    properties: {
      path: { type: 'string', description: 'Absolute file path to read.' },
    },
    required: ['path'],
  },
  {
    name: 'fs.search',
    description: TOOL_REGISTRY['fs.search'].description,
    properties: {
      query: { type: 'string', description: 'Search query over file names (and content when contentSearch).' },
      contentSearch: { type: 'boolean', description: 'Also match file content (default false).' },
      limit: { type: 'number', description: 'Maximum results (1..200, default 25).', minimum: 1, maximum: 200 },
    },
    required: ['query'],
  },
  {
    name: 'fs.stat',
    description: TOOL_REGISTRY['fs.stat'].description,
    properties: {
      path: { type: 'string', description: 'Absolute path of the node to inspect.' },
    },
    required: ['path'],
  },
  {
    name: 'fs.classify',
    description: TOOL_REGISTRY['fs.classify'].description,
    properties: {
      path: { type: 'string', description: 'Absolute file path to classify.' },
    },
    required: ['path'],
  },
  {
    name: 'memory.search',
    description: TOOL_REGISTRY['memory.search'].description,
    properties: {
      query: { type: 'string', description: 'Hybrid search query over facts, glossary and constraints.' },
    },
    required: ['query'],
  },
  {
    name: 'terminal.exec',
    description: `${TOOL_REGISTRY['terminal.exec'].description} Tier-2 gated: commands outside trusted patterns require human approval and cannot be resolved over MCP.`,
    properties: {
      command: { type: 'string', description: 'The command line to execute in the sandboxed terminal.' },
    },
    required: ['command'],
  },
];

/** Host-level routing argument accepted (and stripped) from any tool call. */
const WORKSPACE_ARG = 'workspaceId';

/** Translate one catalog property into a JSON Schema fragment. */
function propertySchema(prop: JsonProperty): Record<string, unknown> {
  const schema: Record<string, unknown> = { type: prop.type, description: prop.description };
  if (prop.minimum !== undefined) schema.minimum = prop.minimum;
  if (prop.maximum !== undefined) schema.maximum = prop.maximum;
  return schema;
}

/** Build the JSON Schema object for one tool's arguments. */
function toolInputSchema(spec: McpToolSpec): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(spec.properties)) {
    properties[key] = propertySchema(prop);
  }
  return {
    type: 'object',
    properties,
    required: [...spec.required],
    additionalProperties: false,
  };
}

/** One entry in the catalog exposed by tools/list. */
export interface McpToolCatalogEntry {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly riskTier: RiskTier;
  readonly mutating: boolean;
}

/** Return the curated catalog used by tools/list and UI display. */
export function mcpToolCatalog(): McpToolCatalogEntry[] {
  return MCP_TOOLS.map((spec) => ({
    name: spec.name,
    description: spec.description,
    inputSchema: toolInputSchema(spec),
    riskTier: TOOL_REGISTRY[spec.name as ToolName].riskTier,
    mutating: TOOL_REGISTRY[spec.name as ToolName].mutating,
  }));
}

// ---------------------------------------------------------------------------
// Argument validation (-32602)
// ---------------------------------------------------------------------------

/** Narrow an unknown value to a plain object, or null. */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** Return a human-readable validation failure for a tool call, or null. */
function validateArguments(spec: McpToolSpec, args: Record<string, unknown>): string | null {
  for (const key of spec.required) {
    if (!(key in args)) return `missing required argument '${key}' for tool '${spec.name}'.`;
  }
  for (const [key, value] of Object.entries(args)) {
    if (key === WORKSPACE_ARG) {
      if (typeof value !== 'string' || value.length === 0) {
        return `'${WORKSPACE_ARG}' must be a non-empty string.`;
      }
      continue;
    }
    const prop = spec.properties[key];
    if (prop === undefined) {
      return `unknown argument '${key}' for tool '${spec.name}' (allowed: ${[...Object.keys(spec.properties), WORKSPACE_ARG].join(', ')}).`;
    }
    if (value === null || value === undefined) continue;
    if (prop.type === 'string' && typeof value !== 'string') return `argument '${key}' must be a string.`;
    if (prop.type === 'boolean' && typeof value !== 'boolean') return `argument '${key}' must be a boolean.`;
    if (prop.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) return `argument '${key}' must be a number.`;
      if (prop.minimum !== undefined && value < prop.minimum) return `argument '${key}' must be >= ${prop.minimum}.`;
      if (prop.maximum !== undefined && value > prop.maximum) return `argument '${key}' must be <= ${prop.maximum}.`;
    }
  }
  for (const key of spec.required) {
    if (typeof args[key] !== 'string' || (args[key] as string).length === 0) {
      if (spec.properties[key]?.type === 'string') return `argument '${key}' must be a non-empty string.`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Workspace resolution + output helpers
// ---------------------------------------------------------------------------

/** Resolve a call's target workspace through the injected store. */
async function resolveWorkspaceId(explicit: string | undefined, deps: McpHostDeps): Promise<Result<string>> {
  const found = await deps.lookupWorkspace(explicit);
  if (!found.ok) return err(found.error);
  if (explicit !== undefined) {
    if (found.value === null) {
      return err(domainError('NOT_FOUND', `Workspace '${explicit}' was not found.`, { details: { workspaceId: explicit } }));
    }
    if (found.value.isArchived) {
      return err(domainError('WORKSPACE_ARCHIVED', `Workspace '${explicit}' is archived.`, { details: { workspaceId: explicit } }));
    }
    return ok(explicit);
  }
  if (found.value === null) {
    return err(domainError('INVALID_INPUT', 'No workspaces exist yet; bootstrap the engine first.', {}));
  }
  return ok(found.value.id);
}

/** Bound a text payload to the host's output cap. */
function cap(text: string, max = OUTPUT_CAP): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}… (${text.length - max + 1} more chars)`;
}

/** Render a domain error as a stable `CODE: message` string. */
function domainMessage(result: Result<unknown>): string {
  if (result.ok) return '';
  return `${result.error.code}: ${result.error.message}`;
}

// ---------------------------------------------------------------------------
// Tool dispatch (thin validated delegation into the tool runtime)
// ---------------------------------------------------------------------------

interface ToolCallOutcome {
  readonly text: string;
  readonly isError: boolean;
}

/** Dispatch one validated tool call and render its text outcome. */
async function dispatchTool(
  spec: McpToolSpec,
  rawArgs: Record<string, unknown>,
  deps: McpHostDeps,
): Promise<ToolCallOutcome> {
  if (!isToolName(spec.name)) {
    return { text: `Tool '${spec.name}' is not registered.`, isError: true };
  }
  const toolName = spec.name as ToolName;
  const workspaceIdRaw = typeof rawArgs[WORKSPACE_ARG] === 'string' ? (rawArgs[WORKSPACE_ARG] as string) : undefined;
  const args: Record<string, unknown> = { ...rawArgs };
  delete args[WORKSPACE_ARG];

  const workspace = await resolveWorkspaceId(workspaceIdRaw, deps);
  if (!workspace.ok) {
    return { text: `workspace resolution failed — ${domainMessage(workspace)}`, isError: true };
  }
  const outcome = await deps.executeTool(toolName, args, workspace.value);
  if (!outcome.ok) {
    return { text: domainMessage(outcome), isError: true };
  }
  return { text: cap(outcome.value), isError: false };
}

// ---------------------------------------------------------------------------
// Method handlers
// ---------------------------------------------------------------------------

/** Handle one in-process JSON-RPC method. */
async function dispatchMethod(
  id: number | string | null,
  method: string,
  params: unknown,
  deps: McpHostDeps,
): Promise<RpcResponse> {
  if (method === 'initialize') {
    return rpcOk(id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { ...MCP_SERVER_INFO },
    });
  }
  if (method === 'ping') {
    return rpcOk(id, {});
  }
  if (method === 'tools/list') {
    return rpcOk(id, {
      tools: mcpToolCatalog().map((entry) => ({
        name: entry.name,
        description: entry.description,
        inputSchema: entry.inputSchema,
      })),
    });
  }
  if (method === 'tools/call') {
    const rec = asRecord(params);
    if (rec === null) {
      return rpcErr(id, INVALID_PARAMS, 'tools/call params must be an object like { name, arguments }.');
    }
    const name = rec.name;
    if (typeof name !== 'string' || name.length === 0) {
      return rpcErr(id, INVALID_PARAMS, "tools/call requires a non-empty string 'name'.");
    }
    const spec = MCP_TOOLS.find((tool) => tool.name === name);
    if (spec === undefined) {
      return rpcErr(id, INVALID_PARAMS, `Unknown tool '${name}' (catalog: ${MCP_TOOLS.map((tool) => tool.name).join(', ')}).`);
    }
    const argsRec = rec.arguments === undefined ? {} : asRecord(rec.arguments);
    if (argsRec === null) {
      return rpcErr(id, INVALID_PARAMS, "'arguments' must be an object.");
    }
    const invalid = validateArguments(spec, argsRec);
    if (invalid !== null) {
      return rpcErr(id, INVALID_PARAMS, invalid);
    }
    try {
      const outcome = await dispatchTool(spec, argsRec, deps);
      return rpcOk(id, {
        content: [{ type: 'text', text: outcome.text }],
        ...(outcome.isError ? { isError: true } : {}),
      });
    } catch (thrown) {
      return rpcErr(
        id,
        INTERNAL_ERROR,
        `tool execution crashed: ${thrown instanceof Error ? thrown.message : String(thrown)}`,
      );
    }
  }
  return rpcErr(id, METHOD_NOT_FOUND, `Method '${method}' is not implemented by this host.`);
}

// ---------------------------------------------------------------------------
// Envelope normalization + handleRpc
// ---------------------------------------------------------------------------

/** True when a request has no id and therefore expects no response. */
function isNotification(request: RpcRequest): boolean {
  return request.id === undefined;
}

/** Normalize an unknown value into a request envelope, or null if malformed. */
function normalizeRequest(value: unknown): RpcRequest | null {
  const rec = asRecord(value);
  if (rec === null) return null;
  if (typeof rec.method !== 'string' || rec.method.length === 0) return null;
  if ('jsonrpc' in rec && rec.jsonrpc !== '2.0') return null;
  if ('id' in rec && rec.id !== null && typeof rec.id !== 'number' && typeof rec.id !== 'string') return null;
  return {
    jsonrpc: '2.0',
    id: 'id' in rec ? (rec.id as number | string | null) : undefined,
    method: rec.method,
    params: rec.params,
  };
}

/** Handle an already-decoded JSON-RPC value (single request or batch). */
async function handleValue(
  request: RpcRequest | RpcRequest[] | unknown,
  deps: McpHostDeps,
): Promise<RpcResponse | RpcResponse[] | null> {
  if (Array.isArray(request)) {
    if (request.length === 0) {
      return [rpcErr(null, INVALID_REQUEST, 'Empty batch.')];
    }
    const responses: RpcResponse[] = [];
    for (const entry of request) {
      const response = await handleValue(entry, deps);
      if (response !== null && !Array.isArray(response)) responses.push(response);
    }
    return responses;
  }

  const normalized = normalizeRequest(request);
  if (normalized === null) {
    const maybeId = asRecord(request)?.id;
    const id = typeof maybeId === 'number' || typeof maybeId === 'string' ? maybeId : null;
    return rpcErr(id, INVALID_REQUEST, 'Request must be a JSON-RPC 2.0 object { jsonrpc, method, params?, id? }.');
  }
  if (isNotification(normalized)) return null;
  const id = normalized.id ?? null;
  if (normalized.params !== undefined && typeof normalized.params !== 'object') {
    return rpcErr(id, INVALID_PARAMS, 'params must be a structured value (object or array).');
  }
  try {
    return await dispatchMethod(id, normalized.method, normalized.params, deps);
  } catch (thrown) {
    return rpcErr(
      id,
      INTERNAL_ERROR,
      `internal error: ${thrown instanceof Error ? thrown.message : String(thrown)}`,
    );
  }
}

/**
 * Handle one JSON-RPC request or a batch array. A string input is treated as a
 * wire frame and parsed first. Notifications produce no response entry; a lone
 * notification returns null so the caller can answer with an empty body.
 */
export async function handleRpc(
  request: string | RpcRequest | RpcRequest[] | unknown,
  deps: McpHostDeps,
): Promise<RpcResponse | RpcResponse[] | null> {
  if (typeof request === 'string') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(request);
    } catch {
      return rpcErr(null, PARSE_ERROR, 'Parse error: invalid JSON.');
    }
    return handleValue(parsed, deps);
  }
  return handleValue(request, deps);
}
