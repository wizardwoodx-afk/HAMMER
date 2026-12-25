/**
 * Ports for LLM providers and tool execution (cross-module contract).
 * Domain logic (l1–l4, agent) depends ONLY on these interfaces; infra binds
 * them to real SDKs. MCP-style tool interfaces; no SDK imports allowed here.
 */

/** A single message in a model conversation. */
export interface ModelMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** For role 'tool': the tool call this responds to. */
  toolCallId?: string;
  /** For role 'assistant': parsed tool-use requests. */
  toolUses?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
}

/** Sampling + limits for one completion request. */
export interface CompletionOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  /** Stop sequences. */
  stopSequences?: string[];
  /** Injected tool descriptors (MCP-style). */
  tools?: Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>;
  /** Cancellation. */
  signal?: AbortSignal;
  /** Per-request metadata for telemetry (not sent to provider). */
  metadata?: Record<string, unknown>;
}

/** Completion response with usage accounting. */
export interface CompletionResult {
  text: string;
  /** Parsed tool calls the model requested. */
  toolUses: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
  stopReason: 'end-turn' | 'max-tokens' | 'tool-use' | 'stop-sequence' | 'aborted' | 'error';
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number };
  /** Model id actually used (provider may resolve aliases). */
  model: string;
  /** Raw latency in ms. */
  latencyMs: number;
}

/**
 * The ModelClient port. Implementations must:
 *  - apply their own rate limiting + retry for transient errors
 *  - throw ModelClientError (core/errors) with status/providerCode
 *  - honor `signal` cancellation
 */
export interface ModelClient {
  readonly id: string;
  /** Model name served by this client. */
  readonly model: string;
  complete(messages: ModelMessage[], options?: CompletionOptions): Promise<CompletionResult>;
  /** Count tokens cheaply (provider-specific estimator allowed). */
  countTokens(text: string): Promise<number>;
  /** Health probe for readiness checks. */
  health(): Promise<{ ok: boolean; detail?: string }>;
}

/** Tool execution port (implemented by infra/mcp + sandbox). */
export interface ToolExecutor {
  /** Descriptors for the tools this executor serves. */
  descriptors(): readonly import('../types/tools.js').ToolDescriptor[];
  /** Execute a validated call; must honor the sandbox contract. */
  execute(request: import('../types/tools.js').ToolCallRequest, signal?: AbortSignal): Promise<import('../types/tools.js').ToolCallResult>;
}

/** Sandbox port: isolate process/file/network access for tool calls. */
export interface Sandbox {
  /** Run a command inside the sandbox root. */
  run(command: string, opts: { timeoutMs: number; maxOutputBytes: number; signal?: AbortSignal }): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    killedByPolicy: boolean;
    durationMs: number;
  }>;
  /** Check whether a filesystem path is inside allowed roots. */
  pathAllowed(path: string): boolean;
}

/** Verifier port (safety): score a step/episode output in [0,1]. */
export interface Verifier {
  readonly id: string;
  /** What this verifier evaluates. */
  readonly appliesTo: 'tool-output' | 'episode' | 'patch';
  verify(input: { content: string; structured?: Record<string, unknown>; context?: Record<string, unknown> }): Promise<{
    score: number;
    passed: boolean;
    message?: string;
  }>;
}
