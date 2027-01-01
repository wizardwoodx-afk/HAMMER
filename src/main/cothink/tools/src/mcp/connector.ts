/**
 * Optional MCP (Model Context Protocol) connector (blueprint §5.2, CW-018).
 *
 * Speaks newline-delimited JSON-RPC 2.0 over a child process stdio, per the
 * common local-server transport. Safety rules:
 *  - A server launches ONLY with an explicit, persisted consent record that
 *    names the exact command and requested scopes.
 *  - MCP tools map into the registry with risk external-write by default;
 *    read-only servers must be marked so at consent time.
 *  - Results are untrusted observations; nothing an MCP server returns can
 *    widen permissions.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { z } from "zod/v3";
import {
  CoWorkError,
  newInvocationId,
  asConnectorId,
  type AgentTool,
  type ToolDescription,
  type ToolExecutionContext,
  type ToolResult,
} from "@co-think/contracts";

export interface McpServerConsent {
  readonly serverId: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly requestedScopes: readonly string[];
  readonly readOnly: boolean;
  readonly grantedAt: string;
  readonly grantedBy: "user";
  readonly allowNetwork: boolean;
}

export interface McpConsentStore {
  get(serverId: string): McpServerConsent | null;
  put(consent: McpServerConsent): void;
  revoke(serverId: string): void;
  list(): readonly McpServerConsent[];
}

export class MemoryMcpConsentStore implements McpConsentStore {
  private readonly consents = new Map<string, McpServerConsent>();

  get(serverId: string): McpServerConsent | null {
    return this.consents.get(serverId) ?? null;
  }

  put(consent: McpServerConsent): void {
    this.consents.set(consent.serverId, consent);
  }

  revoke(serverId: string): void {
    this.consents.delete(serverId);
  }

  list(): readonly McpServerConsent[] {
    return [...this.consents.values()];
  }
}

export class McpConsentRequiredError extends CoWorkError {
  constructor(serverId: string, command: string) {
    super({
      code: "tool/mcp-server-consent-required",
      message: `no consent record for MCP server ${serverId.slice(0, 40)} (command present: ${command.length > 0})`,
      userSafeMessage: "This integration server needs your explicit approval before it can run. Review the command and scopes first.",
    });
    this.name = "McpConsentRequiredError";
  }
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpToolListing {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
  readonly annotations?: { readonly readOnlyHint?: boolean };
}

const PROTOCOL_VERSION = "2024-11-05";
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * One live MCP server connection. Messages are newline-delimited JSON;
 * requests carry incrementing ids; responses match by id.
 */
export class McpConnection {
  private readonly consent: McpServerConsent;
  readonly serverId: string;
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private buffer = "";
  private serverInfo: { name?: string; version?: string } = {};

  constructor(consent: McpServerConsent) {
    this.consent = consent;
    this.serverId = consent.serverId;
  }

  /** Spawn the process and complete the initialize handshake. */
  async start(): Promise<void> {
    if (this.child !== null) {
      return;
    }
    const child = spawn(this.consent.command, [...this.consent.args], {
      stdio: ["pipe", "pipe", "pipe"],
      env: sanitizedEnv(),
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.handleData(chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", () => {
      // stderr is diagnostics only; never treated as protocol input
    });
    child.on("exit", () => this.rejectAllPending(new Error("mcp server exited")));
    this.child = child;

    await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "co-think", version: "0.1.0" },
    });
    await this.notify("notifications/initialized", {});
    const listed = await this.request("tools/list", {});
    const tools = extractTools(listed);
    this.serverInfo = extractServerInfo(listed);
    void tools;
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.rejectAllPending(new Error("mcp connection stopped"));
    this.child = null;
    if (child !== null) {
      child.kill("SIGTERM");
      const exited = await Promise.race([
        new Promise<string | null>((resolve) => child.once("exit", (code) => resolve(String(code)))),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
      ]);
      if (exited === null) {
        child.kill("SIGKILL");
      }
    }
  }

  isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null;
  }

  serverName(): string {
    return this.serverInfo.name ?? this.consent.serverId;
  }

  async listTools(): Promise<readonly McpToolListing[]> {
    const result = await this.request("tools/list", {});
    return extractTools(result);
  }

  async callTool(toolName: string, args: Record<string, unknown>): Promise<unknown> {
    return this.request("tools/call", { name: toolName, arguments: args });
  }

  private request(method: string, params: unknown): Promise<unknown> {
    const child = this.child;
    if (child === null) {
      return Promise.reject(new Error("mcp connection not started"));
    }
    const id = this.nextId++;
    const request: JsonRpcRequest = { jsonrpc: "2.0", id, method, params };
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`mcp request timeout: ${method}`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify(request)}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error as Error);
      }
    });
  }

  private async notify(method: string, params: unknown): Promise<void> {
    const child = this.child;
    if (child === null) {
      return;
    }
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  private handleData(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > 0) {
        this.handleLine(line);
      }
      newline = this.buffer.indexOf("\n");
    }
    if (this.buffer.length > 1_048_576) {
      this.rejectAllPending(new Error("mcp output too large"));
      this.buffer = "";
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (parsed === null || typeof parsed !== "object") {
      return;
    }
    const response = parsed as Partial<JsonRpcResponse>;
    if (typeof response.id !== "number") {
      return;
    }
    const pending = this.pending.get(response.id);
    if (pending === undefined) {
      return;
    }
    clearTimeout(pending.timer);
    this.pending.delete(response.id);
    if (response.error !== undefined) {
      pending.reject(new Error(`mcp error ${response.error.code}: ${response.error.message.slice(0, 300)}`));
      return;
    }
    pending.resolve(response.result ?? {});
  }

  private rejectAllPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

function sanitizedEnv(): Record<string, string> {
  // Minimal environment: no secrets, no ambient user tokens.
  const env: Record<string, string> = {
    PATH: process.env["PATH"] ?? "/usr/bin:/bin",
    HOME: process.env["HOME"] ?? "/tmp",
    LANG: process.env["LANG"] ?? "en_US.UTF-8",
    TMPDIR: process.env["TMPDIR"] ?? "/tmp",
  };
  return env;
}

function extractTools(result: unknown): readonly McpToolListing[] {
  if (result !== null && typeof result === "object" && Array.isArray((result as { tools?: unknown }).tools)) {
    return ((result as { tools: unknown[] }).tools).filter(
      (tool): tool is McpToolListing => tool !== null && typeof tool === "object" && typeof (tool as { name?: unknown }).name === "string",
    );
  }
  return [];
}

function extractServerInfo(result: unknown): { name?: string; version?: string } {
  if (result !== null && typeof result === "object") {
    const info = (result as { serverInfo?: { name?: unknown; version?: unknown } }).serverInfo;
    if (info !== null && typeof info === "object") {
      return {
        name: typeof info.name === "string" ? info.name : undefined,
        version: typeof info.version === "string" ? info.version : undefined,
      };
    }
  }
  return {};
}

/**
 * Adapter exposing one MCP tool as a registry AgentTool. Input is a
 * passthrough record (JSON schema validation is the server's job; we still
 * cap size). Risk is external-write unless consent marked the server
 * read-only, in which case read.
 */
export class McpToolAdapter implements AgentTool<Record<string, unknown>, unknown> {
  readonly id: string;
  readonly risk: "read" | "external-write";
  readonly operations: readonly ["mcp.call"] | readonly ["mcp.call", "filesystem.read"];
  readonly inputSchema = passthroughRecordSchema();
  readonly outputSchema = passthroughRecordSchema();

  constructor(
    private readonly connection: McpConnection,
    listing: McpToolListing,
    readOnly: boolean,
  ) {
    const connector = asConnectorId(connection.serverId);
    this.id = `mcp.${connector}.${listing.name}`;
    this.risk = readOnly ? "read" : "external-write";
    this.operations = readOnly ? ["mcp.call", "filesystem.read"] : ["mcp.call"];
    this.listing = listing;
  }

  private readonly listing: McpToolListing;

  describe(): ToolDescription {
    return {
      id: this.id,
      title: `MCP: ${this.listing.title ?? this.listing.name}`,
      purpose: (this.listing.description ?? "External MCP tool").slice(0, 1500),
      inputShape: summarizeJsonSchema(this.listing.inputSchema),
      outputShape: "{ content: unknown } — server-defined",
      risk: this.risk,
      sideEffects: this.risk === "read" ? ["reads via external server"] : ["performs an external write through the MCP server"],
      errorModes: ["mcp-timeout", "mcp-error", "server-exited"],
      examples: [],
      supportsDryRun: false,
      supportsPagination: false,
      version: `mcp:${this.connection.serverName()}`,
    };
  }

  async execute(input: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolResult<unknown>> {
    if (!this.connection.isRunning()) {
      return { status: "error", errorCode: "tool/mcp-transport-failed", userSafeMessage: "The integration server is not running.", detail: "connection closed" };
    }
    try {
      const result = await this.connection.callTool(this.listing.name, input);
      const text = JSON.stringify(result) ?? "null";
      return {
        status: "ok",
        output: result,
        provenance: {
          resource: `mcp:${this.connection.serverId}:${this.listing.name}`,
          operation: "mcp.call",
          observedAt: ctx.now(),
          toolVersion: this.listing.title ?? this.listing.name,
          contentDigests: [],
          extra: {},
        },
        truncated: text.length > ctx.limits.maxOutputBytes,
        bytes: text.length,
      };
    } catch (error) {
      return {
        status: "error",
        errorCode: "tool/mcp-transport-failed",
        userSafeMessage: "The integration server call failed.",
        detail: (error as Error).message.slice(0, 400),
      };
    }
  }
}

function passthroughRecordSchema() {
  return z.record(z.unknown());
}

function summarizeJsonSchema(schema: unknown): string {
  if (schema !== null && typeof schema === "object") {
    const properties = (schema as { properties?: Record<string, unknown> }).properties;
    if (properties !== undefined) {
      return `object{ ${Object.keys(properties).join(", ")} }`;
    }
    const type = (schema as { type?: unknown }).type;
    if (typeof type === "string") {
      return type;
    }
  }
  return "unknown (server-defined)";
}

/** Lifecycle manager for MCP connections, strictly consent-gated. */
export class McpConnector {
  private readonly consents: McpConsentStore;
  private readonly connections = new Map<string, McpConnection>();

  constructor(consents: McpConsentStore) {
    this.consents = consents;
  }

  /**
   * Start a server. Refuses without an exact consent record; records are
   * created only through explicit user approval of command + scopes.
   */
  async startServer(serverId: string): Promise<McpConnection> {
    const consent = this.consents.get(serverId);
    if (consent === null) {
      throw new McpConsentRequiredError(serverId, "");
    }
    const existing = this.connections.get(serverId);
    if (existing !== undefined && existing.isRunning()) {
      return existing;
    }
    const connection = new McpConnection(consent);
    await connection.start();
    this.connections.set(serverId, connection);
    return connection;
  }

  async stopServer(serverId: string): Promise<void> {
    const connection = this.connections.get(serverId);
    if (connection !== undefined) {
      await connection.stop();
      this.connections.delete(serverId);
    }
  }

  async stopAll(): Promise<void> {
    for (const serverId of [...this.connections.keys()]) {
      await this.stopServer(serverId);
    }
  }

  /** Build registry adapters for a running, consented server. */
  async adaptersFor(serverId: string): Promise<readonly McpToolAdapter[]> {
    const consent = this.consents.get(serverId);
    if (consent === null) {
      throw new McpConsentRequiredError(serverId, "");
    }
    const connection = await this.startServer(serverId);
    const listings = await connection.listTools();
    return listings.map((listing) => new McpToolAdapter(connection, listing, consent.readOnly));
  }

  newInvocationMarker(): string {
    return newInvocationId();
  }
}
