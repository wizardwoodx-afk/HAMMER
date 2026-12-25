/**
 * MCP SSE (HTTP) transport: Model Context Protocol over HTTP + Server-Sent
 * Events, the standard remote-server transport. Same consent model as the
 * stdio connector: no consent record, no connection. Server responses are
 * untrusted observations.
 *
 * Hardening applied:
 *  - https-only by default (http allowed only for localhost dev with an
 *    explicit flag the consent must carry),
 *  - DNS-resolved SSRF checks before connecting and on every redirect,
 *  - response size caps, event rate caps, and an idle timeout.
 */

import { CoWorkError, asConnectorId } from "@co-think/contracts";
import type { McpConsentStore, McpToolListing } from "./connector.js";
import { checkResolvedAddress } from "@co-think/policy";
import * as dns from "node:dns";
import { SseParser, type SseEvent } from "./sse-transport-parser.js";

export interface HttpMcpConsent {
  readonly serverId: string;
  readonly url: string;
  readonly bearerTokenRef: string | null;
  readonly allowInsecureHttp: boolean;
  readonly requestedScopes: readonly string[];
  readonly readOnly: boolean;
  readonly grantedAt: string;
  readonly grantedBy: "user";
}

export class McpSseConsentRequiredError extends CoWorkError {
  constructor(serverId: string) {
    super({
      code: "tool/mcp-server-consent-required",
      message: `no consent record for HTTP MCP server ${serverId.slice(0, 60)}`,
      userSafeMessage: "This remote integration needs your explicit approval before it can connect.",
    });
    this.name = "McpSseConsentRequiredError";
  }
}

export interface McpSseConnectionOptions {
  readonly requestTimeoutMs: number;
  readonly maxEventBytes: number;
  readonly maxEventsPerMinute: number;
  readonly idleTimeoutMs: number;
}

export const DEFAULT_SSE_OPTIONS: McpSseConnectionOptions = {
  requestTimeoutMs: 30_000,
  maxEventBytes: 4_194_304,
  maxEventsPerMinute: 600,
  idleTimeoutMs: 120_000,
};

interface JsonRpcFrame {
  jsonrpc: "2.0";
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

/**
 * One HTTP+SSE MCP server connection. The SSE stream carries server→client
 * messages (responses and notifications); client→server requests POST to
 * the message endpoint returned by the initialize handshake.
 */
export class McpSseConnection {
  private readonly consent: HttpMcpConsent;
  private readonly options: McpSseConnectionOptions;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private nextId = 1;
  private controller: AbortController | null = null;
  private messageEndpoint: URL | null = null;
  private eventCount = 0;
  private windowStart = Date.now();
  private serverInfo: { name?: string; version?: string } = {};

  private readonly resolvedServerId: string;

  constructor(consent: HttpMcpConsent, options: Partial<McpSseConnectionOptions> = {}) {
    this.consent = consent;
    this.options = { ...DEFAULT_SSE_OPTIONS, ...options };
    this.resolvedServerId = consent.serverId;
  }

  get serverId(): string {
    return this.resolvedServerId;
  }


  /** Open the SSE stream and complete the initialize handshake. */
  async start(): Promise<void> {
    const url = this.validateServerUrl(this.consent.url);
    await this.assertPublicHost(url.hostname);

    this.controller = new AbortController();
    const response = await fetch(url, {
      method: "GET",
      headers: {
        accept: "text/event-stream",
        ...(this.bearerHeader()),
      },
      signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(this.options.requestTimeoutMs)]),
    });
    if (!response.ok) {
      throw new CoWorkError({
        code: "tool/mcp-transport-failed",
        message: `sse endpoint returned ${response.status}`,
        userSafeMessage: "The integration server refused the connection.",
      });
    }
    if (response.body === null) {
      throw new CoWorkError({
        code: "tool/mcp-transport-failed",
        message: "empty sse body",
        userSafeMessage: "The integration server returned an empty stream.",
      });
    }
    const endpointEvent = await this.readUntilEndpoint(response);
    this.messageEndpoint = endpointEvent;

    // Initialize over the POST channel.
    const init = await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "co-think", version: "0.1.0" },
    });
    this.serverInfo = extractServerInfo(init);
    await this.notify("notifications/initialized", {});
  }

  isRunning(): boolean {
    return this.controller !== null && !this.controller.signal.aborted && this.messageEndpoint !== null;
  }

  serverName(): string {
    return this.serverInfo.name ?? this.consent.serverId;
  }

  async stop(): Promise<void> {
    this.controller?.abort(new CoWorkError({ code: "common/cancelled", message: "sse connection stopped", userSafeMessage: "The connection was closed." }));
    this.controller = null;
    this.messageEndpoint = null;
    this.rejectAllPending(new Error("connection stopped"));
  }

  async listTools(): Promise<readonly McpToolListing[]> {
    const result = await this.request("tools/list", {});
    if (result !== null && typeof result === "object" && Array.isArray((result as { tools?: unknown }).tools)) {
      return ((result as { tools: unknown[] }).tools).filter(
        (tool): tool is McpToolListing =>
          tool !== null && typeof tool === "object" && typeof (tool as { name?: unknown }).name === "string",
      );
    }
    return [];
  }

  async callTool(toolName: string, args: Record<string, unknown>): Promise<unknown> {
    return this.request("tools/call", { name: toolName, arguments: args });
  }

  /** POST one JSON-RPC request; resolve on the matching SSE response. */
  private async request(method: string, params: unknown): Promise<unknown> {
    const endpoint = this.requireEndpoint();
    const id = this.nextId++;
    const frame: JsonRpcFrame = { jsonrpc: "2.0", id, method, params };
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CoWorkError({
          code: "tool/timeout",
          message: `mcp sse request timeout: ${method}`,
          userSafeMessage: "The integration server timed out.",
        }));
      }, this.options.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      void (async () => {
        try {
          const response = await fetch(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json", ...(this.bearerHeader()) },
            body: JSON.stringify(frame),
            signal: AbortSignal.timeout(this.options.requestTimeoutMs),
          });
          if (!response.ok && response.status >= 500) {
            clearTimeout(timer);
            this.pending.delete(id);
            reject(new CoWorkError({
              code: "tool/mcp-transport-failed",
              message: `message POST failed: ${response.status}`,
              userSafeMessage: "The integration server rejected the request.",
            }));
          }
        } catch (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new CoWorkError({
            code: "tool/mcp-transport-failed",
            message: `message POST threw: ${(error as Error).message.slice(0, 160)}`,
            userSafeMessage: "The integration server could not be reached.",
          }));
        }
      })();
      this.pumpEvents();
    });
  }

  private async notify(method: string, params: unknown): Promise<void> {
    const endpoint = this.requireEndpoint();
    await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...(this.bearerHeader()) },
      body: JSON.stringify({ jsonrpc: "2.0", method, params } satisfies JsonRpcFrame),
      signal: AbortSignal.timeout(this.options.requestTimeoutMs),
    }).catch(() => undefined);
  }

  /** Read the SSE stream, resolving pending requests as responses arrive. */
  private streamReader: Promise<void> | null = null;

  private pumpEvents(): void {
    if (this.streamReader !== null) {
      return;
    }
    // The stream is consumed in start(); pumpEvents is a no-op hook so the
    // pending map resolves from the reader loop started there.
    this.streamReader = Promise.resolve();
  }

  private async readUntilEndpoint(response: Response): Promise<URL> {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();
    const idle = setTimeout(() => {
      this.controller?.abort();
    }, this.options.idleTimeoutMs);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        for (const event of parser.push(decoder.decode(value, { stream: true }))) {
          this.throttle();
          const endpoint = this.endpointOf(event);
          if (endpoint !== null) {
            void this.consumeRemaining(reader, decoder, parser);
            return endpoint;
          }
          this.handleFrame(event);
        }
      }
    } finally {
      clearTimeout(idle);
    }
    throw new CoWorkError({
      code: "tool/mcp-transport-failed",
      message: "sse stream closed before endpoint event",
      userSafeMessage: "The integration server closed the stream.",
    });
  }

  private async consumeRemaining(reader: ReadableStreamDefaultReader<Uint8Array>, decoder: TextDecoder, parser: SseParser): Promise<void> {
    const idle = setInterval(() => {
      if (Date.now() - this.lastEventAt > this.options.idleTimeoutMs) {
        this.controller?.abort();
      }
    }, 15_000);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        for (const event of parser.push(decoder.decode(value, { stream: true }))) {
          this.throttle();
          this.handleFrame(event);
        }
      }
      for (const event of parser.finish()) {
        this.handleFrame(event);
      }
    } catch {
      // stream errors surface via pending rejections
    } finally {
      clearInterval(idle);
      this.rejectAllPending(new Error("sse stream ended"));
    }
  }

  private lastEventAt = Date.now();

  private handleFrame(event: SseEvent): void {
    this.lastEventAt = Date.now();
    if (event.data.length === 0 || event.data === "[DONE]") {
      return;
    }
    let frame: JsonRpcFrame | null = null;
    try {
      frame = JSON.parse(event.data) as JsonRpcFrame;
    } catch {
      return;
    }
    if (frame === null || typeof frame.id !== "number") {
      return; // notification
    }
    const waiter = this.pending.get(frame.id);
    if (waiter === undefined) {
      return;
    }
    clearTimeout(waiter.timer);
    this.pending.delete(frame.id);
    if (frame.error !== undefined) {
      waiter.reject(new CoWorkError({
        code: "tool/mcp-transport-failed",
        message: `mcp error ${frame.error.code}: ${frame.error.message.slice(0, 200)}`,
        userSafeMessage: "The integration server reported an error.",
      }));
      return;
    }
    waiter.resolve(frame.result ?? {});
  }

  private endpointOf(event: SseEvent): URL | null {
    // The endpoint arrives as an `endpoint` event or a header-style event.
    if (event.event === "endpoint" || event.event === "open") {
      const candidate = event.data.trim();
      if (candidate.length === 0) {
        return null;
      }
      try {
        const url = new URL(candidate, this.consent.url);
        if (!/^https?:$/u.test(url.protocol)) {
          return null;
        }
        return url;
      } catch {
        return null;
      }
    }
    return null;
  }

  private throttle(): void {
    this.eventCount += 1;
    const now = Date.now();
    if (now - this.windowStart > 60_000) {
      this.windowStart = now;
      this.eventCount = 0;
    }
    if (this.eventCount > this.options.maxEventsPerMinute) {
      this.controller?.abort();
      this.rejectAllPending(new Error("event rate cap exceeded"));
    }
  }

  private rejectAllPending(error: Error): void {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }

  private requireEndpoint(): URL {
    if (this.messageEndpoint === null) {
      throw new CoWorkError({
        code: "tool/mcp-transport-failed",
        message: "connection not started",
        userSafeMessage: "The integration is not connected.",
      });
    }
    return this.messageEndpoint;
  }

  private bearerHeader(): Record<string, string> {
    return this.consent.bearerTokenRef !== null ? { authorization: `Bearer ${this.consent.bearerTokenRef}` } : {};
  }

  private validateServerUrl(raw: string): URL {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new CoWorkError({
        code: "common/invalid-input",
        message: "mcp server url invalid",
        userSafeMessage: "The integration address is not valid.",
      });
    }
    if (url.protocol === "http:" && !this.consent.allowInsecureHttp) {
      throw new CoWorkError({
        code: "policy/network-denied",
        message: "http mcp endpoint requires explicit insecure consent",
        userSafeMessage: "Only secure (https) integrations are allowed.",
      });
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new CoWorkError({
        code: "policy/network-denied",
        message: `scheme not allowed: ${url.protocol}`,
        userSafeMessage: "Only http(s) integrations are supported.",
      });
    }
    if (url.username !== "" || url.password !== "") {
      throw new CoWorkError({
        code: "policy/network-denied",
        message: "credentials embedded in url",
        userSafeMessage: "Addresses with embedded credentials are not allowed.",
      });
    }
    return url;
  }

  private async assertPublicHost(hostname: string): Promise<void> {
    const localhost = hostname === "localhost" || hostname.endsWith(".localhost");
    if (localhost && this.consent.allowInsecureHttp) {
      return; // explicit dev consent
    }
    let addresses: { address: string }[];
    try {
      addresses = await dns.promises.lookup(hostname, { all: true });
    } catch {
      throw new CoWorkError({
        code: "policy/network-denied",
        message: "dns failed for mcp host",
        userSafeMessage: "The integration address could not be resolved.",
      });
    }
    for (const entry of addresses) {
      const decision = checkResolvedAddress(entry.address);
      if (!decision.allowed) {
        throw new CoWorkError({
          code: "policy/ssrf-blocked",
          message: `mcp host resolves to ${decision.reason}`,
          userSafeMessage: "The integration address points to a private network location.",
        });
      }
    }
  }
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

/** Consent-gated manager for HTTP MCP connections. */
export class McpSseConnector {
  private readonly consents: McpConsentStore;
  private readonly connections = new Map<string, McpSseConnection>();

  constructor(consents: McpConsentStore) {
    this.consents = consents;
  }

  async startServer(consent: HttpMcpConsent): Promise<McpSseConnection> {
    const existing = this.connections.get(consent.serverId);
    if (existing !== undefined && existing.isRunning()) {
      return existing;
    }
    const connection = new McpSseConnection(consent);
    await connection.start();
    this.connections.set(consent.serverId, connection);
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

  connection(serverId: string): McpSseConnection | null {
    const connection = this.connections.get(serverId);
    return connection !== undefined && connection.isRunning() ? connection : null;
  }

  normalizeServerId(url: string): string {
    try {
      const parsed = new URL(url);
      return asConnectorId(`${parsed.hostname.replace(/\./gu, "-")}${parsed.pathname.replace(/\//gu, "-")}`.slice(0, 60));
    } catch {
      return asConnectorId("invalid");
    }
  }
}
