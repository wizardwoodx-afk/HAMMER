/**
 * Tool layer contracts.
 *
 * Tools are narrow, typed, schema-validated units of capability. They never
 * choose their own authorization; execution happens inside a context that
 * carries only the capabilities policy issued for this specific invocation.
 */

import { z } from "zod/v3";
import type { OperationClass, RiskClass } from "./risk.js";
import type { Capability } from "./policy.js";

export const ToolRiskSchema = z.enum(["read", "reversible-write", "external-write", "destructive"]);
export type ToolRisk = z.infer<typeof ToolRiskSchema>;

export const ToolDescriptionSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/u),
    title: z.string().min(1).max(200),
    purpose: z.string().min(1).max(2000),
    inputShape: z.string().min(1).max(4000),
    outputShape: z.string().min(1).max(4000),
    risk: ToolRiskSchema,
    sideEffects: z.array(z.string().min(1).max(500)).max(20),
    errorModes: z.array(z.string().min(1).max(200)).max(20),
    examples: z.array(z.string().min(1).max(1500)).max(5),
    supportsDryRun: z.boolean(),
    supportsPagination: z.boolean(),
    version: z.string().min(1).max(40),
  })
  .strict();
export type ToolDescription = z.infer<typeof ToolDescriptionSchema>;

export const ToolExecutionLimitsSchema = z
  .object({
    timeoutMs: z.number().int().positive().max(600_000),
    maxOutputBytes: z.number().int().positive().max(134_217_728),
    maxOutputItems: z.number().int().positive().max(100_000),
    maxDepth: z.number().int().positive().max(64),
  })
  .strict();
export type ToolExecutionLimits = z.infer<typeof ToolExecutionLimitsSchema>;

export const DEFAULT_TOOL_LIMITS: ToolExecutionLimits = {
  timeoutMs: 30_000,
  maxOutputBytes: 262_144,
  maxOutputItems: 5_000,
  maxDepth: 16,
};

export interface ToolAuditSink {
  /** Persist a structured audit note attached to the current invocation. */
  note(event: { kind: string; detail: string; digest?: string }): void;
}

/**
 * Scoped execution context handed to every tool invocation. It carries no
 * ambient authority: only the capabilities policy issued for this action.
 */
export interface ToolExecutionContext {
  readonly runId: string;
  readonly stepId: string;
  readonly actionId: string;
  readonly invocationId: string;
  readonly idempotencyKey: string;
  readonly capabilities: readonly Capability[];
  readonly limits: ToolExecutionLimits;
  readonly signal: AbortSignal;
  readonly now: () => string;
  readonly audit: ToolAuditSink;
  /** Scratch space for staging, on the same filesystem as granted roots. */
  readonly stagingRoot: string | null;
  /**
   * Dry-run mode: tools that support previews (writes) must stage or
   * describe the change and return preview output WITHOUT committing.
   * The coordinator sets this; it is not part of action arguments, so the
   * approval digest stays stable between preview and commit.
   */
  readonly dryRun: boolean;
}

export const ToolProvenanceSchema = z
  .object({
    resource: z.string().min(1),
    operation: z.string().min(1),
    observedAt: z.string().min(1),
    toolVersion: z.string().min(1),
    contentDigests: z.array(z.string().min(1)).max(200),
    extra: z.record(z.union([z.string(), z.number(), z.boolean()])).default({}),
  })
  .strict();
export type ToolProvenance = z.infer<typeof ToolProvenanceSchema>;

export const ToolErrorCodeSchema = z.enum([
  "tool/invalid-arguments",
  "tool/invalid-result",
  "tool/execution-failed",
  "tool/timeout",
  "tool/cancelled",
  "tool/target-missing",
  "tool/target-changed",
  "tool/output-limit-exceeded",
  "tool/reconciliation-needed",
  "tool/mcp-transport-failed",
  "policy/no-grant",
  "policy/path-escapes-root",
  "policy/network-denied",
  "policy/ssrf-blocked",
]);
export type ToolErrorCode = z.infer<typeof ToolErrorCodeSchema>;

export const ToolResultEnvelopeSchema = z
  .object({
    status: z.enum(["ok", "error", "partial"]),
    output: z.unknown().nullable(),
    errorCode: ToolErrorCodeSchema.nullable(),
    userSafeMessage: z.string().max(4000).nullable(),
    provenance: ToolProvenanceSchema.nullable(),
    truncated: z.boolean(),
    bytes: z.number().int().nonnegative(),
  })
  .strict();
export type ToolResultEnvelope = z.infer<typeof ToolResultEnvelopeSchema>;

export interface ToolOk<I, O> {
  readonly status: "ok";
  readonly output: O;
  readonly provenance: ToolProvenance | null;
  readonly truncated: boolean;
  readonly bytes: number;
}

export interface ToolFailure {
  readonly status: "error";
  readonly errorCode: ToolErrorCode;
  readonly userSafeMessage: string;
  readonly detail: string;
}

export interface ToolPartial<I, O> {
  readonly status: "partial";
  readonly output: O;
  readonly provenance: ToolProvenance | null;
  readonly truncated: true;
  readonly bytes: number;
  readonly warning: string;
}

export type ToolResult<O> = ToolOk<never, O> | ToolFailure | ToolPartial<never, O>;

export interface ToolMarker {
  readonly kind: "tool";
}

/** The engine-side interface every tool implements. */
export interface AgentTool<I, O> {
  readonly id: string;
  readonly risk: RiskClass;
  readonly operations: readonly OperationClass[];
  readonly inputSchema: z.ZodType<I, z.ZodTypeDef, unknown>;
  readonly outputSchema: z.ZodType<O, z.ZodTypeDef, unknown>;
  describe(): ToolDescription;
  execute(input: I, ctx: ToolExecutionContext): Promise<ToolResult<O>>;
  /** Optional reconciliation for results that ended up `uncertain`. */
  reconcile?(ctx: ToolExecutionContext, intent: ReconciliationIntent): Promise<ReconciliationOutcome>;
}

export interface ReconciliationIntent {
  readonly args: Record<string, unknown>;
  readonly recordedState: Record<string, unknown>;
}

export type ReconciliationOutcome =
  | { readonly outcome: "succeeded"; readonly detail: string; readonly digest?: string }
  | { readonly outcome: "failed"; readonly detail: string; readonly errorCode: ToolErrorCode }
  | { readonly outcome: "needs-user-review"; readonly detail: string }
  | { readonly outcome: "no-side-effect"; readonly detail: string };

export interface ToolCatalogItem {
  readonly id: string;
  readonly title: string;
  readonly purpose: string;
  readonly risk: RiskClass;
  readonly inputShape: string;
  readonly supportsDryRun: boolean;
}

export function toolCatalogItem(description: ToolDescription): ToolCatalogItem {
  return {
    id: description.id,
    title: description.title,
    purpose: description.purpose,
    risk: description.risk,
    inputShape: description.inputShape,
    supportsDryRun: description.supportsDryRun,
  };
}

/** Pagination envelope for list-shaped outputs. */
export const PageTokenSchema = z
  .object({
    offset: z.number().int().nonnegative(),
    cursorHash: z.string().max(128).nullable(),
  })
  .strict();
export type PageToken = z.infer<typeof PageTokenSchema>;

export const PAGINATION_DEFAULTS = {
  defaultPageSize: 200,
  maxPageSize: 1000,
  maxLineLength: 2000,
  maxFileBytesForRead: 10_485_760,
  maxTotalOutputBytes: 262_144,
};
