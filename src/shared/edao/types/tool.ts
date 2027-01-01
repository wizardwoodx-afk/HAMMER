/**
 * shared/types/tool.ts — Tool contracts and the gateway boundary.
 */

import type { Iso8601, PrefixedId } from './ids';

/** Side-effect classification drives retry and approval policy. */
export type SideEffectClass = 'read' | 'reversible_write' | 'irreversible';

/** A registered tool. */
export interface ToolSpec {
  readonly toolId: string;
  readonly title: string;
  readonly description: string;
  readonly sideEffect: SideEffectClass;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly outputSchema: Readonly<Record<string, unknown>>;
  readonly timeoutMs: number;
  readonly retry: { readonly maxAttempts: number; readonly backoffMs: number; readonly retryable: SideEffectClass[] };
  readonly supportsIdempotency: boolean;
  readonly perAgentRateLimit: number;
  readonly requiredAction: string;
}

/** A tool invocation requested by an agent run. */
export interface ToolCallRequest {
  readonly callId: PrefixedId;
  readonly agentId: PrefixedId;
  readonly runId: PrefixedId;
  readonly step: number;
  readonly toolId: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly idempotencyKey: string | null;
  readonly requestedAt: Iso8601;
}

/** Result of a gateway-mediated call. */
export interface ToolResult {
  readonly callId: PrefixedId;
  readonly ok: boolean;
  readonly output: Readonly<Record<string, unknown>> | null;
  readonly errorCode: ToolErrorCode | null;
  readonly errorMessage: string | null;
  readonly durationMs: number;
  readonly attempts: number;
}

/** Gateway failure taxonomy. */
export type ToolErrorCode =
  | 'unknown_tool'
  | 'permission_denied'
  | 'schema_violation'
  | 'timeout'
  | 'rate_limited'
  | 'irreversible_needs_approval'
  | 'sandbox_violation'
  | 'tool_internal_error'
  | 'budget_exhausted';

/** Approval ticket for irreversible calls. */
export interface ToolApprovalTicket {
  readonly ticketId: PrefixedId;
  readonly call: ToolCallRequest;
  readonly argsHash: string;
  readonly requestedAt: Iso8601;
  readonly expiresAt: Iso8601;
  readonly decidedAt: Iso8601 | null;
  readonly decidedBy: string | null;
  readonly decision: 'approved' | 'rejected' | null;
}

/** Sandbox profile applied to tool execution. */
export interface SandboxPolicy {
  readonly policyId: string;
  readonly maxOutputBytes: number;
  readonly allowNetwork: boolean;
  readonly egressAllowlist: readonly string[];
  readonly maxCpuMsPerCall: number;
  readonly maxMemoryMb: number;
  readonly readableRoots: readonly string[];
  readonly writableRoots: readonly string[];
}

/** A built-in tool implementation binding (registry internal). */
export interface ToolHandler {
  readonly toolId: string;
  execute(args: Readonly<Record<string, unknown>>, context: ToolExecutionContext): Promise<ToolResult> | ToolResult;
}

/** Context handed to tool handlers. */
export interface ToolExecutionContext {
  readonly agentId: PrefixedId;
  readonly runId: PrefixedId;
  readonly callId: PrefixedId;
  readonly sandbox: SandboxPolicy;
  readonly clock: { now(): Iso8601 };
  readonly rng: () => number;
}
