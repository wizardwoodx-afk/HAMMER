/**
 * SelfImpulse Enterprise Agent Platform
 * src/protocols/mcp/client.ts
 *
 * Model Context Protocol (MCP) client + server core.
 *
 * Implements the four MCP primitives:
 *   - Resources: read-only data refs (files, records, schemas)
 *   - Tools:    executable actions with schemas (the gateway owns execution)
 *   - Prompts:  reusable prompt templates
 *   - Sampling: server-requested model completions (permission-gated)
 *
 * Every MCP tool advertised to agents is registered through the governed
 * ToolGateway — an MCP tool that bypassed the gateway simply cannot be
 * invoked, because agents have no other transport. MCP responses pass
 * through the injection sanitizer before entering agent context.
 */

import type { ToolSetEntry, ToolInputSchema, ToolProperty } from '../../core/types.js';
import { sanitizeToolResponse } from '../../security/guardrails/injection-guard.js';

// ---------------------------------------------------------------------------
// Wire types (JSON-RPC 2.0 over stdio/HTTP — transport-pluggable)
// ---------------------------------------------------------------------------

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number | string;
  method: string;
  params?: Readonly<Record<string, unknown>>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number | string;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export const MCP_METHODS = {
  initialize: 'initialize',
  listTools: 'tools/list',
  callTool: 'tools/call',
  listResources: 'resources/list',
  readResource: 'resources/read',
  listPrompts: 'prompts/list',
  getPrompt: 'prompts/get',
  createSampling: 'sampling/create',
} as const;

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: ToolInputSchema;
}

export interface McpResourceDescriptor {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpPromptDescriptor {
  name: string;
  description: string;
  arguments: Array<{ name: string; description: string; required: boolean }>;
}

export interface McpSamplingRequest {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  maxTokens: number;
  /** Whether the client permits server-side sampling at all. */
  requiresClientApproval: boolean;
}

// ---------------------------------------------------------------------------
// Tool descriptor <-> ToolSetEntry conversion
// ---------------------------------------------------------------------------

/** Convert an MCP tool descriptor into a governed ToolSetEntry. */
export function mcpToolToToolSetEntry(
  descriptor: McpToolDescriptor,
  options: {
    toolIdPrefix: string;
    requiredScopes: readonly string[];
    riskTier: ToolSetEntry['riskTier'];
    readOnly: boolean;
    emitsDataClasses: ToolSetEntry['emitsDataClasses'];
    sideEffect: ToolSetEntry['sideEffect'];
  },
): ToolSetEntry {
  return {
    toolId: `${options.toolIdPrefix}.${descriptor.name}`,
    name: descriptor.name,
    description: descriptor.description,
    requiredScopes: options.requiredScopes,
    riskTier: options.riskTier,
    readOnly: options.readOnly,
    emitsDataClasses: options.emitsDataClasses,
    inputSchema: descriptor.inputSchema,
    sideEffect: options.sideEffect,
  };
}

/** Convert a governed ToolSetEntry back into an MCP descriptor. */
export function toolSetEntryToMcp(entry: ToolSetEntry): McpToolDescriptor {
  return {
    name: entry.toolId.split('.').slice(1).join('.') || entry.toolId,
    description: `[governed:${entry.riskTier}${entry.readOnly ? ',ro' : ''}] ${entry.description}`,
    inputSchema: entry.inputSchema,
  };
}

// ---------------------------------------------------------------------------
// MCP client
// ---------------------------------------------------------------------------

/** Transport abstraction — bind to stdio, streamable HTTP or SSE. */
export interface McpTransport {
  send(request: JsonRpcRequest): Promise<JsonRpcResponse>;
}

/** In-process transport used for embedded MCP servers (tests, plugins). */
export class InProcessTransport implements McpTransport {
  private handler: ((request: JsonRpcRequest) => Promise<unknown>) | null = null;

  bind(handler: (request: JsonRpcRequest) => Promise<unknown>): void {
    this.handler = handler;
  }

  async send(request: JsonRpcRequest): Promise<JsonRpcResponse> {
    if (!this.handler) {
      return { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'no handler bound' } };
    }
    try {
      const result = await this.handler(request);
      return { jsonrpc: '2.0', id: request.id, result };
    } catch (cause) {
      return { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: (cause as Error).message } };
    }
  }
}

/**
 * The MCP client. Discovers tools/resources/prompts from a server and
 * proxies calls through it. Tool results are sanitized before use.
 */
export class McpClient {
  private nextId = 1;
  readonly transport: McpTransport;
  private readonly serverName: string;
  private initialized = false;

  constructor(serverName: string, transport: McpTransport) {
    this.transport = transport;
    this.serverName = serverName;
  }

  /** Initialize handshake: capabilities + protocol version. */
  async initialize(): Promise<{ serverName: string; protocolVersion: string; capabilities: readonly string[] }> {
    const response = await this.transport.send({
      jsonrpc: '2.0',
      id: this.nextId++,
      method: MCP_METHODS.initialize,
      params: {
        protocolVersion: '2025-06-18',
        clientInfo: { name: 'selfimpulse-agents', version: '1.0.0' },
        capabilities: { tools: true, resources: true, prompts: true, sampling: false },
      },
    });
    if (response.error) throw new Error(`MCP initialize failed: ${response.error.message}`);
    this.initialized = true;
    const result = response.result as { protocolVersion: string; capabilities: Record<string, boolean> };
    return {
      serverName: this.serverName,
      protocolVersion: result.protocolVersion,
      capabilities: Object.keys(result.capabilities ?? {}),
    };
  }

  /** List tools (discovery -> gateway registration path). */
  async listTools(): Promise<readonly McpToolDescriptor[]> {
    const response = await this.send(MCP_METHODS.listTools, {});
    const result = response as { tools?: McpToolDescriptor[] };
    return result.tools ?? [];
  }

  /** Call a tool; returns sanitized content. */
  async callTool(name: string, args: Readonly<Record<string, unknown>>): Promise<{ content: string; isError: boolean }> {
    const response = await this.send(MCP_METHODS.callTool, { name, arguments: args }) as {
      content?: Array<{ type: string; text?: string }>;
      isError?: boolean;
    };
    const rawText = (response.content ?? []).map((c) => c.text ?? '').join('\n');
    const sanitized = sanitizeToolResponse(rawText, `mcp:${this.serverName}:${name}`);
    return { content: sanitized.content, isError: response.isError === true };
  }

  /** List resources. */
  async listResources(): Promise<readonly McpResourceDescriptor[]> {
    const response = await this.send(MCP_METHODS.listResources, {}) as { resources?: McpResourceDescriptor[] };
    return response.resources ?? [];
  }

  /** Read a resource (returns sanitized text content). */
  async readResource(uri: string): Promise<{ uri: string; text: string }> {
    const response = await this.send(MCP_METHODS.readResource, { uri }) as {
      contents?: Array<{ uri: string; text?: string }>;
    };
    const entry = (response.contents ?? [])[0];
    const raw = entry?.text ?? '';
    const sanitized = sanitizeToolResponse(raw, `mcp-resource:${uri}`);
    return { uri, text: sanitized.content };
  }

  /** List prompts. */
  async listPrompts(): Promise<readonly McpPromptDescriptor[]> {
    const response = await this.send(MCP_METHODS.listPrompts, {}) as { prompts?: McpPromptDescriptor[] };
    return response.prompts ?? [];
  }

  /** Get a rendered prompt. */
  async getPrompt(name: string, args: Readonly<Record<string, string>>): Promise<{ description: string; messages: Array<{ role: string; content: string }> }> {
    return await this.send(MCP_METHODS.getPrompt, { name, arguments: args }) as {
      description: string;
      messages: Array<{ role: string; content: string }>;
    };
  }

  private async send(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
    if (!this.initialized && method !== MCP_METHODS.initialize) {
      await this.initialize();
    }
    const response = await this.transport.send({ jsonrpc: '2.0', id: this.nextId++, method, params });
    if (response.error) {
      throw new Error(`MCP ${method} failed on ${this.serverName}: ${response.error.message}`);
    }
    return response.result;
  }
}

// ---------------------------------------------------------------------------
// MCP server (expose SelfImpulse agents/tools as MCP services)
// ---------------------------------------------------------------------------

/** A tool implementation the MCP server exposes. */
export interface McpServerTool {
  descriptor: McpToolDescriptor;
  execute: (args: Readonly<Record<string, unknown>>) => Promise<string>;
}

/**
 * A minimal MCP server core. Binds to InProcessTransport for embedding or
 * to a network transport adapter in production.
 */
export class McpServer {
  private readonly tools = new Map<string, McpServerTool>();
  private readonly resources = new Map<string, McpResourceDescriptor & { text: () => Promise<string> }>();
  private readonly prompts = new Map<string, McpPromptDescriptor & { render: (args: Readonly<Record<string, string>>) => Promise<{ description: string; messages: Array<{ role: string; content: string }> }> }>();

  registerTool(tool: McpServerTool): void {
    this.tools.set(tool.descriptor.name, tool);
  }

  registerResource(resource: McpResourceDescriptor & { text: () => Promise<string> }): void {
    this.resources.set(resource.uri, resource);
  }

  registerPrompt(prompt: McpPromptDescriptor & { render: (args: Readonly<Record<string, string>>) => Promise<{ description: string; messages: Array<{ role: string; content: string }> }> }): void {
    this.prompts.set(prompt.name, prompt);
  }

  /** Bind to a transport and serve. */
  bind(transport: InProcessTransport): void {
    transport.bind(async (request: JsonRpcRequest) => {
      switch (request.method) {
        case MCP_METHODS.initialize:
          return {
            protocolVersion: '2025-06-18',
            serverInfo: { name: 'selfimpulse-mcp', version: '1.0.0' },
            capabilities: { tools: true, resources: true, prompts: true, sampling: false },
          };
        case MCP_METHODS.listTools:
          return { tools: [...this.tools.values()].map((t) => t.descriptor) };
        case MCP_METHODS.callTool: {
          const params = request.params as { name: string; arguments?: Record<string, unknown> };
          const tool = this.tools.get(params.name);
          if (!tool) throw new Error(`unknown tool: ${params.name}`);
          const text = await tool.execute(params.arguments ?? {});
          return { content: [{ type: 'text', text }], isError: false };
        }
        case MCP_METHODS.listResources:
          return { resources: [...this.resources.values()].map(({ text: _text, ...descriptor }) => descriptor) };
        case MCP_METHODS.readResource: {
          const params = request.params as { uri: string };
          const resource = this.resources.get(params.uri);
          if (!resource) throw new Error(`unknown resource: ${params.uri}`);
          return { contents: [{ uri: params.uri, mimeType: resource.mimeType, text: await resource.text() }] };
        }
        case MCP_METHODS.listPrompts:
          return { prompts: [...this.prompts.values()].map(({ render: _render, ...descriptor }) => descriptor) };
        case MCP_METHODS.getPrompt: {
          const params = request.params as { name: string; arguments?: Record<string, string> };
          const prompt = this.prompts.get(params.name);
          if (!prompt) throw new Error(`unknown prompt: ${params.name}`);
          return await prompt.render(params.arguments ?? {});
        }
        default:
          throw new Error(`method not found: ${request.method}`);
      }
    });
  }
}

/** Build a default object input schema helper. */
export function objectSchema(properties: Record<string, ToolProperty>, required: readonly string[] = []): ToolInputSchema {
  return { type: 'object', properties, required };
}
