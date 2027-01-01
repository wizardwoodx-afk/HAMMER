/**
 * The tool contract — the agent-computer interface (Spec §3.2 / F2).
 *
 * A tool is a Zod schema plus a handler. Zod is the single source of truth:
 * JSON Schema for the model's function-calling surface, runtime validation
 * for arguments, TS types for the handler. Names use stable families
 * (`fs.`, `shell.`, `web.`, `git.`, `mcp.<server>.`, `explore.`).
 *
 * This file defines the CROSS-MODULE contract only. The concrete registry
 * lives in `tools/`; the permission gate consumes `ToolDefinition` here.
 */

import type { ZodType } from "zod";
import type { RiskLevel } from "./plan";

// ---------------------------------------------------------------------------
// Core types
// ---------------------------------------------------------------------------

/** Risk classification shown to the user in permission prompts. */
export type { RiskLevel };

/** Tool result envelope — the observation handed back to the executor. */
export interface ToolResult<R = unknown> {
  ok: boolean;
  /** The primary value (tool-specific shape described by the tool's result doc). */
  result?: R;
  /** Structured error when `ok === false`; user-actionable. */
  error?: { code: string; message: string; details?: Record<string, unknown> };
  /** Observational metadata: durations, sizes, truncated flags — never secrets. */
  meta?: ToolResultMeta;
}

export interface ToolResultMeta {
  durationMs?: number;
  bytesRead?: number;
  bytesWritten?: number;
  truncated?: boolean;
  /** Stable pointer into the run store for the full output (Spec §3.3). */
  fullOutputRef?: string;
  [key: string]: unknown;
}

/** Context handed to every tool execution. Provided by the runtime. */
export interface ToolContext {
  runId: string;
  workspaceRoot: string;
  /** Caller-provided principal for policy evaluation (F4). */
  principal: string;
  /** The permission decision that authorized this call — recorded in events. */
  authorization: ToolAuthorization;
  /** Structured logger (pre-redaction happens at the sink, not here). */
  log: ToolLogger;
  /** Cooperative cancellation for long tools. */
  signal?: AbortSignal;
}

export interface ToolAuthorization {
  mode: "readonly" | "policy" | "granted" | "denied_record";
  ruleId?: string;
  decidedAt: string;
}

/** Minimal structured logger surface tools may use. */
export interface ToolLogger {
  debug(message: string, data?: Record<string, unknown>): void;
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

/**
 * A tool definition. `schema` validates args; `resultDoc` describes the
 * result shape FOR THE MODEL in the tool digest (descriptions are written
 * for the model, not the developer — Spec §3.2).
 */
export interface ToolDefinition<A = unknown, R = unknown> {
  /** `family.action`, e.g. `fs.read`, `mcp.github.create_issue`. */
  name: string;
  /** Semver of the schema contract; plans pin tool versions. */
  version: string;
  /** Written for the MODEL: what it does, when to use, when NOT, one example. */
  description: string;
  /** Result shape documentation shown in the registry digest. */
  resultDoc: string;
  riskLevel: RiskLevel;
  /** Read-only tools run without a permission prompt (still policy-checked). */
  readOnly: boolean;
  schema: ZodType<A>;
  execute(args: A, ctx: ToolContext): Promise<ToolResult<R>>;
  /** Optional JSON-schema hint for providers that want it (derived from zod when absent). */
  jsonSchemaHint?: Record<string, unknown>;
}

/** Narrowed type used by registries that don't care about A/R generics. */
export type AnyToolDefinition = ToolDefinition<never, never> | ToolDefinition<unknown, unknown>;

/**
 * Helper to satisfy TS structural typing when registering a concrete tool
 * against the generic registry slot.
 */
export function asTool<A, R>(tool: ToolDefinition<A, R>): ToolDefinition<unknown, unknown> {
  return tool as unknown as ToolDefinition<unknown, unknown>;
}

// ---------------------------------------------------------------------------
// Registry port
// ---------------------------------------------------------------------------

/** Registration outcome for duplicate/version conflicts. */
export type RegisterOutcome =
  | { kind: "registered"; previous: null }
  | { kind: "replaced"; previous: { name: string; version: string } }
  | { kind: "rejected"; reason: string };

/** Digest entry injected into planner prompts (compact, cache-stable). */
export interface ToolDigestEntry {
  name: string;
  version: string;
  description: string;
  resultDoc: string;
  riskLevel: RiskLevel;
  readOnly: boolean;
  /** Arg JSON schema, pruned to the fields the model must produce. */
  argShape: Record<string, unknown>;
}

/**
 * The registry port. Implemented by `tools/registry.ts`; consumed by the
 * planner (digest), validator (contract checks) and executor (invocation).
 */
export interface ToolRegistry {
  register(tool: ToolDefinition<unknown, unknown>): RegisterOutcome;
  unregister(name: string): boolean;
  get(name: string): ToolDefinition<unknown, unknown> | undefined;
  /** Exact-version lookup for plan validation against pinned versions. */
  getVersion(name: string, version: string): ToolDefinition<unknown, unknown> | undefined;
  list(): ToolDefinition<unknown, unknown>[];
  /** Compact digest for prompts; optionally filtered to a family. */
  digest(filter?: { family?: string; readOnlyOnly?: boolean }): ToolDigestEntry[];
  /** Dynamic search (harness pattern): rank by query affinity over the catalog. */
  search(query: string, limit?: number): ToolDigestEntry[];
  /** Families present, for the dynamic `tool.search` mode (Spec §3.2). */
  families(): string[];
  size(): number;
}

// ---------------------------------------------------------------------------
// Permission port (implemented in governance; typed here for tools/executor)
// ---------------------------------------------------------------------------

/** The four-option user answer (Spec §4.2 C2). */
export type PermissionChoice = "allow_once" | "allow_session" | "allow_always_rule" | "deny";

/** A question surfaced to the human just-in-time. */
export interface PermissionQuestion {
  questionId: string;
  runId: string;
  tool: string;
  argsPreview: Record<string, unknown>;
  riskLevel: RiskLevel;
  /** Human-oriented explanation of consequences. */
  consequence: string;
  options: PermissionChoice[];
}

export interface PermissionAnswer {
  questionId: string;
  choice: PermissionChoice;
  at: string;
  /** For allow_always_rule: the scoped rule the user effectively created. */
  ruleHint?: { tool: string; scope: string };
}

/** Result of a gate evaluation (Spec §3.4 F4). */
export type GateDecision =
  | { allow: true; mode: "readonly" | "policy" | "granted"; ruleId?: string }
  | { allow: false; reason: string; code: "policy_denied" | "user_denied" | "rule_mismatch" };

/**
 * The permission gate port. `askUser` is expected to surface a
 * `permission.requested` event and resolve when the human answers.
 */
export interface PermissionGate {
  decide(input: {
    tool: ToolDefinition<unknown, unknown>;
    args: unknown;
    runId: string;
    workspaceRoot: string;
    principal: string;
    signal?: AbortSignal;
  }): Promise<GateDecision>;
}

// ---------------------------------------------------------------------------
// Tool events (emitted through the ledger by the executor)
// ---------------------------------------------------------------------------

/** Span-level tool lifecycle event kinds (consumed by observability). */
export type ToolEventKind =
  | "tool.invoked"
  | "tool.succeeded"
  | "tool.failed"
  | "tool.denied"
  | "tool.retried";

export interface ToolEventPayload {
  kind: ToolEventKind;
  runId: string;
  stepId?: string;
  tool: string;
  attempt: number;
  durationMs?: number;
  message?: string;
  data?: Record<string, unknown>;
}

export type ToolEventSink = (event: ToolEventPayload) => void;
