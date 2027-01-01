// ============================================================================
// Behavioral tests for the embedded MCP server. Every assertion checks real
// output of the shipped framing, catalog, validation and dispatch code. The
// transport is an in-memory wire loop: requests are JSON-encoded, decoded by
// handleRpc, and responses are JSON-decoded again. No sockets are opened.
// ============================================================================

import { describe, expect, it, vi } from 'vitest';

import { domainError } from '../shared/wireErrors';
import { err, ok } from './types';
import type { McpHostDeps } from './types';
import { handleRpc, mcpToolCatalog, MCP_PROTOCOL_VERSION, MCP_SERVER_INFO } from './host';
import type { RpcErrorShape, RpcResponse } from './host';

type RpcValue = RpcResponse | RpcResponse[] | null;

/** Build an in-memory transport that round-trips each frame through JSON. */
function makeTransport(deps: McpHostDeps) {
  return {
    async send(frame: unknown): Promise<RpcValue> {
      const wire = JSON.stringify(frame);
      const raw = await handleRpc(wire, deps);
      if (raw === null) return null;
      return JSON.parse(JSON.stringify(raw)) as RpcValue;
    },
  };
}

/** Default dependencies with in-memory workspace and tool-runtime fakes. */
function makeDeps(overrides: Partial<McpHostDeps> = {}): McpHostDeps {
  return {
    lookupWorkspace: async (explicit?: string) => ok({ id: explicit ?? 'ws-default', isArchived: false }),
    executeTool: async () => ok('tool output'),
    ...overrides,
  };
}

/** Build a request envelope with an id. */
function request(id: number | string, method: string, params?: unknown): Record<string, unknown> {
  return params === undefined
    ? { jsonrpc: '2.0', id, method }
    : { jsonrpc: '2.0', id, method, params };
}

/** Assert the response is a single object and return it. */
function asSingle(value: RpcValue): RpcResponse {
  if (value === null || Array.isArray(value)) throw new Error('expected a single JSON-RPC response');
  return value;
}

/** Return the result payload of a successful response. */
function resultOf(value: RpcValue): Record<string, unknown> {
  const res = asSingle(value);
  if (!('result' in res)) throw new Error('expected a result response');
  // SAFETY: JSON round-trip yields a plain object for every method under test.
  return res.result as Record<string, unknown>;
}

/** Return the error object of a failed response. */
function errorOf(value: RpcValue): RpcErrorShape {
  const res = asSingle(value);
  if (!('error' in res)) throw new Error('expected an error response');
  return res.error;
}

describe('embedded MCP server — handshake and framing', () => {
  it('completes the initialize handshake with protocol, capabilities and server info', async () => {
    const send = makeTransport(makeDeps()).send;
    const result = resultOf(await send(request(1, 'initialize', {
      protocolVersion: 'client-version',
      capabilities: {},
      clientInfo: { name: 'foreign-client', version: '2.0' },
    })));
    expect(result.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(result.capabilities).toEqual({ tools: {} });
    expect(result.serverInfo).toEqual(MCP_SERVER_INFO);
  });

  it('answers ping with an empty result object', async () => {
    const send = makeTransport(makeDeps()).send;
    expect(resultOf(await send(request(2, 'ping')))).toEqual({});
  });

  it('maps an unknown method to -32601', async () => {
    const send = makeTransport(makeDeps()).send;
    const error = errorOf(await send(request(3, 'tools/frobnicate')));
    expect(error.code).toBe(-32601);
    expect(error.message).toContain('tools/frobnicate');
  });

  it('maps a malformed envelope to -32600', async () => {
    const send = makeTransport(makeDeps()).send;
    expect(errorOf(await send({ jsonrpc: '1.0', id: 4, method: 'ping' })).code).toBe(-32600);
    expect(errorOf(await send({ jsonrpc: '2.0', id: 4 })).code).toBe(-32600);
  });

  it('maps a non-structured params value to -32602', async () => {
    const send = makeTransport(makeDeps()).send;
    const error = errorOf(await send({ jsonrpc: '2.0', id: 5, method: 'ping', params: 42 }));
    expect(error.code).toBe(-32602);
  });

  it('maps an invalid JSON wire frame to -32700', async () => {
    const error = errorOf(await handleRpc('{not json', makeDeps()));
    expect(error.code).toBe(-32700);
  });

  it('returns null for a lone notification and omits notifications from a batch', async () => {
    const send = makeTransport(makeDeps()).send;
    expect(await send({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    const batch = await send([
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      request('a', 'ping'),
      request('b', 'initialize', {}),
    ]);
    expect(Array.isArray(batch)).toBe(true);
    expect((batch as RpcResponse[]).map((r) => ('result' in r ? r.id : -1))).toEqual(['a', 'b']);
  });

  it('responses in a batch preserve request order and an empty batch is an error', async () => {
    const send = makeTransport(makeDeps()).send;
    const batch = await send([request(1, 'ping'), request(2, 'ping'), request(3, 'ping')]);
    expect(Array.isArray(batch)).toBe(true);
    expect((batch as RpcResponse[]).map((r) => ('result' in r ? r.id : -1))).toEqual([1, 2, 3]);
    const empty = await send([]);
    expect(Array.isArray(empty)).toBe(true);
    expect(errorOf((empty as RpcResponse[])[0]).code).toBe(-32600);
  });
});

describe('embedded MCP server — tool catalog', () => {
  it('lists the curated catalog with JSON Schema inputs', async () => {
    const send = makeTransport(makeDeps()).send;
    const result = resultOf(await send(request(10, 'tools/list')));
    const tools = result.tools as Record<string, unknown>[];
    expect(tools.map((t) => t.name)).toEqual([
      'fs.list', 'fs.read', 'fs.search', 'fs.stat', 'fs.classify', 'memory.search', 'terminal.exec',
    ]);
    for (const tool of tools) {
      const schema = tool.inputSchema as Record<string, unknown>;
      expect(schema.type).toBe('object');
      expect(schema.additionalProperties).toBe(false);
      expect(Array.isArray(schema.required)).toBe(true);
      expect(typeof schema.properties).toBe('object');
    }
  });

  it('exposes numeric bounds and the workspace argument on the catalog', () => {
    const search = mcpToolCatalog().find((t) => t.name === 'fs.search');
    expect(search).toBeDefined();
    const props = search!.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(props.limit.minimum).toBe(1);
    expect(props.limit.maximum).toBe(200);
    expect(search!.riskTier).toBe(0);
    expect(search!.mutating).toBe(false);
    const exec = mcpToolCatalog().find((t) => t.name === 'terminal.exec');
    expect(exec!.mutating).toBe(true);
    expect(exec!.riskTier).toBe(2);
  });
});

describe('embedded MCP server — tool calls', () => {
  it('round-trips a valid call into a text content block', async () => {
    const executeTool = vi.fn(async () => ok('hello from the tool runtime'));
    const send = makeTransport(makeDeps({ executeTool })).send;
    const result = resultOf(await send(request(20, 'tools/call', {
      name: 'fs.read',
      arguments: { path: '/a.txt' },
    })));
    expect(result.content).toEqual([{ type: 'text', text: 'hello from the tool runtime' }]);
    expect('isError' in result).toBe(false);
    expect(executeTool).toHaveBeenCalledWith('fs.read', { path: '/a.txt' }, 'ws-default');
  });

  it('strips the workspace routing argument before dispatch', async () => {
    const lookupWorkspace = vi.fn(async (explicit?: string) => ok({ id: explicit ?? 'ws-default', isArchived: false }));
    const executeTool = vi.fn(async () => ok('ok'));
    const send = makeTransport(makeDeps({ lookupWorkspace, executeTool })).send;
    await send(request(21, 'tools/call', {
      name: 'fs.list',
      arguments: { path: '/docs', workspaceId: 'ws-2' },
    }));
    expect(lookupWorkspace).toHaveBeenCalledWith('ws-2');
    expect(executeTool).toHaveBeenCalledWith('fs.list', { path: '/docs' }, 'ws-2');
  });

  it('surfaces a tool-runtime failure as an isError tool result', async () => {
    const executeTool = vi.fn(async () => err(domainError('RISK_POLICY_VIOLATION', 'command blocked by policy')));
    const send = makeTransport(makeDeps({ executeTool })).send;
    const result = resultOf(await send(request(22, 'tools/call', {
      name: 'terminal.exec',
      arguments: { command: 'rm -rf /' },
    })));
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toContain('RISK_POLICY_VIOLATION: command blocked by policy');
  });

  it('surfaces a workspace resolution failure as an isError tool result', async () => {
    const send = makeTransport(makeDeps({
      lookupWorkspace: async (explicit?: string) => err(domainError('NOT_FOUND', `Workspace '${explicit}' was not found.`)),
    })).send;
    const result = resultOf(await send(request(23, 'tools/call', {
      name: 'fs.read',
      arguments: { path: '/a', workspaceId: 'ghost' },
    })));
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toContain('NOT_FOUND');
  });

  it('bounds long tool output to the host cap', async () => {
    const send = makeTransport(makeDeps({ executeTool: async () => ok('x'.repeat(5000)) })).send;
    const result = resultOf(await send(request(24, 'tools/call', {
      name: 'fs.read',
      arguments: { path: '/big' },
    })));
    const text = (result.content as { text: string }[])[0].text;
    expect(text.length).toBeGreaterThan(4000);
    expect(text).toContain('more chars');
  });

  it('maps an unexpected runtime throw to -32603', async () => {
    const send = makeTransport(makeDeps({
      executeTool: async () => { throw new Error('boom'); },
    })).send;
    const error = errorOf(await send(request(25, 'tools/call', {
      name: 'fs.read',
      arguments: { path: '/a' },
    })));
    expect(error.code).toBe(-32603);
    expect(error.message).toContain('boom');
  });
});

describe('embedded MCP server — tool call validation', () => {
  it('rejects a missing required argument', async () => {
    const send = makeTransport(makeDeps()).send;
    const error = errorOf(await send(request(30, 'tools/call', { name: 'fs.read', arguments: {} })));
    expect(error.code).toBe(-32602);
    expect(error.message).toContain("missing required argument 'path'");
  });

  it('rejects an unknown tool name', async () => {
    const send = makeTransport(makeDeps()).send;
    const error = errorOf(await send(request(31, 'tools/call', { name: 'no.such.tool', arguments: {} })));
    expect(error.code).toBe(-32602);
    expect(error.message).toContain('Unknown tool');
  });

  it('rejects an unknown argument and a non-empty-string workspace id', async () => {
    const send = makeTransport(makeDeps()).send;
    expect(errorOf(await send(request(32, 'tools/call', {
      name: 'fs.read', arguments: { path: '/a', bogus: 1 },
    }))).code).toBe(-32602);
    expect(errorOf(await send(request(33, 'tools/call', {
      name: 'fs.read', arguments: { path: '/a', workspaceId: '' },
    }))).code).toBe(-32602);
  });

  it('rejects arguments of the wrong type', async () => {
    const send = makeTransport(makeDeps()).send;
    expect(errorOf(await send(request(34, 'tools/call', {
      name: 'fs.list', arguments: { path: '/a', recursive: 'yes' },
    }))).code).toBe(-32602);
    expect(errorOf(await send(request(35, 'tools/call', {
      name: 'fs.search', arguments: { query: 'x', limit: '25' },
    }))).code).toBe(-32602);
  });

  it('rejects numbers outside the declared minimum and maximum', async () => {
    const send = makeTransport(makeDeps()).send;
    expect(errorOf(await send(request(36, 'tools/call', {
      name: 'fs.search', arguments: { query: 'x', limit: 0 },
    }))).code).toBe(-32602);
    expect(errorOf(await send(request(37, 'tools/call', {
      name: 'fs.search', arguments: { query: 'x', limit: 201 },
    }))).code).toBe(-32602);
  });

  it('requires an object for tools/call params and for arguments', async () => {
    const send = makeTransport(makeDeps()).send;
    expect(errorOf(await send(request(38, 'tools/call', 'not-an-object'))).code).toBe(-32602);
    expect(errorOf(await send(request(39, 'tools/call', { name: 'fs.read', arguments: 7 }))).code).toBe(-32602);
  });
});
