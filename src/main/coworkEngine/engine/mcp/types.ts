// ============================================================================
// MCP HOST — local type adapters and runtime injection seams
// ----------------------------------------------------------------------------
// The embedded server keeps its Result error channel on the wire-level
// DomainError default. This adapter re-pins that default while delegating the
// runtime helpers to the shared implementation; it adds no behavior of its own.
// The ports below are the only routes through which the server reaches the
// workspace store and the policy-enforcing tool runtime.
// ============================================================================

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';

/** Result envelope whose error channel defaults to `DomainError`. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export type { Err, Ok } from '../shared/result';

/** A workspace reference the server resolves before dispatching a tool call. */
export interface WorkspaceRef {
  readonly id: string;
  readonly isArchived: boolean;
}

/** Injection seams the embedded server uses to reach the engine runtime. */
export interface McpHostDeps {
  /**
   * Resolve the workspace a call targets. An explicit id that does not exist
   * returns an error; no explicit id selects the default workspace, and a
   * null value means no workspace has been bootstrapped yet.
   */
  lookupWorkspace(explicit?: string): Promise<Result<WorkspaceRef | null>>;
  /**
   * Execute one catalogued tool with already-validated arguments. The runtime
   * is responsible for policy enforcement and audit; a failure is surfaced to
   * the caller as an `isError` tool result, never as a JSON-RPC error.
   */
  executeTool(toolName: string, args: Record<string, unknown>, workspaceId: string): Promise<Result<string>>;
}
