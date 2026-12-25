/**
 * Provider gateway contracts (blueprint Â§16.3).
 *
 * A capability matrix per adapter; message formats stay behind the adapter.
 * Usage is counted from provider reports when available and marked as an
 * estimate otherwise. Incomplete streamed tool calls must never execute.
 */

import { z } from "zod/v3";
import type { ContextManifest } from "./context.js";
import type { PlanGeneration } from "./plan.js";
import { ActionProposalSchema, type ActionProposal } from "./action.js";

export const PROVIDER_IDS = ["anthropic", "openai", "openai-compatible", "fake"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const ModelConfigSchema = z
  .object({
    provider: z.enum(PROVIDER_IDS),
    model: z.string().min(1).max(200),
    apiKeyRef: z.string().min(1).max(300).nullable(),
    baseUrl: z.string().url().max(500).nullable(),
    temperature: z.number().min(0).max(2).nullable(),
    maxOutputTokens: z.number().int().positive().max(200_000).default(4096),
    timeoutMs: z.number().int().positive().max(600_000).default(120_000),
    maxRetries: z.number().int().min(0).max(10).default(2),
    dataPolicy: z
      .object({
        sendFileContents: z.boolean().default(true),
        redactionLevel: z.enum(["none", "minimal", "standard", "strict"]).default("standard"),
      })
      .strict()
      .default({ sendFileContents: true, redactionLevel: "standard" }),
  })
  .strict();
export type ModelConfig = z.infer<typeof ModelConfigSchema>;

export const ProviderCapabilityMatrixSchema = z
  .object({
    provider: z.enum(PROVIDER_IDS),
    structuredOutput: z.boolean(),
    toolCalling: z.boolean(),
    streaming: z.boolean(),
    imageInput: z.boolean(),
    contextWindowTokens: z.number().int().positive(),
    maxOutputTokens: z.number().int().positive(),
    supportsUsageReports: z.boolean(),
    supportsStopSequences: z.boolean(),
  })
  .strict();
export type ProviderCapabilityMatrix = z.infer<typeof ProviderCapabilityMatrixSchema>;

export const DEFAULT_CAPABILITY_MATRIX: Record<ProviderId, ProviderCapabilityMatrix> = {
  anthropic: {
    provider: "anthropic",
    structuredOutput: true,
    toolCalling: true,
    streaming: true,
    imageInput: true,
    contextWindowTokens: 200_000,
    maxOutputTokens: 8192,
    supportsUsageReports: true,
    supportsStopSequences: true,
  },
  openai: {
    provider: "openai",
    structuredOutput: true,
    toolCalling: true,
    streaming: true,
    imageInput: true,
    contextWindowTokens: 128_000,
    maxOutputTokens: 16_384,
    supportsUsageReports: true,
    supportsStopSequences: true,
  },
  "openai-compatible": {
    provider: "openai-compatible",
    structuredOutput: true,
    toolCalling: true,
    streaming: true,
    imageInput: false,
    contextWindowTokens: 32_000,
    maxOutputTokens: 8192,
    supportsUsageReports: false,
    supportsStopSequences: true,
  },
  fake: {
    provider: "fake",
    structuredOutput: true,
    toolCalling: true,
    streaming: true,
    imageInput: false,
    contextWindowTokens: 32_000,
    maxOutputTokens: 4096,
    supportsUsageReports: false,
    supportsStopSequences: false,
  },
};

export const ToolCatalogEntrySchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1).max(200),
    purpose: z.string().min(1).max(2000),
    risk: z.enum(["read", "reversible-write", "external-write", "destructive"]),
    inputShape: z.string().min(1).max(4000),
    supportsDryRun: z.boolean(),
  })
  .strict();
export type ToolCatalogEntry = z.infer<typeof ToolCatalogEntrySchema>;

export interface PlanningInput {
  readonly goal: string;
  readonly manifest: ContextManifest;
  readonly toolCatalog: readonly ToolCatalogEntry[];
  readonly budget: { readonly maxToolCalls: number; readonly maxModelCalls: number; readonly maxWallTimeSeconds: number };
  readonly workspaceScopes: readonly string[];
  readonly schemaDescription: string;
}

export interface PlanProposal {
  readonly plan: PlanGeneration;
  readonly rationaleSummary: string;
  readonly rawText: string | null;
}

export interface ActionInput {
  readonly goal: string;
  readonly planSnapshotText: string;
  readonly stepId: string;
  readonly stepObjective: string;
  readonly allowedTools: readonly string[];
  /** Canonical granted roots for this run; absolute paths are the only usable scopes. */
  readonly workspaceScopes?: readonly string[];
  readonly manifest: ContextManifest;
  readonly toolCatalog: readonly ToolCatalogEntry[];
  readonly recentObservations: readonly { readonly toolId: string; readonly summary: string }[];
  readonly instructions: string;
}

export interface ActionProposalResult {
  readonly proposal: ActionProposal;
  readonly rawText: string | null;
}

export interface SummaryInput {
  readonly goal: string;
  readonly items: readonly { readonly id: string; readonly trustClass: string; readonly text: string }[];
  readonly maxSummaryTokens: number;
}

export interface ContextSummary {
  readonly text: string;
  readonly preservedSourceIds: readonly string[];
  readonly tokenEstimate: number;
}

export const UsageReportSchema = z
  .object({
    provider: z.enum(PROVIDER_IDS),
    model: z.string().min(1),
    purpose: z.enum(["plan", "next-action", "summarize", "review"]),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    estimatedCostMicros: z.number().int().nonnegative().nullable(),
    isEstimate: z.boolean(),
    durationMs: z.number().int().nonnegative(),
    rawReport: z.unknown().nullable(),
  })
  .strict();
export type UsageReport = z.infer<typeof UsageReportSchema>;

export type StreamChunk =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "tool_call_delta"; readonly index: number; readonly nameFragment: string; readonly argsFragment: string }
  | { readonly type: "usage"; readonly report: UsageReport }
  | { readonly type: "error"; readonly errorCode: string; readonly message: string }
  | { readonly type: "done" };

export interface ModelRequestMeta {
  readonly runId: string;
  readonly purpose: "plan" | "next-action" | "summarize" | "review";
  readonly signal: AbortSignal;
  readonly maxOutputTokens: number;
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilityMatrix;
  plan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): Promise<PlanProposal>;
  nextAction(input: ActionInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ActionProposalResult>;
  summarize(input: SummaryInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ContextSummary>;
  /**
   * Stream raw chunks for UI progress display. Adapters must ensure that a
   * broken stream mid-tool-call surfaces as an error, never as an executed
   * partial call.
   */
  streamPlan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): AsyncIterable<StreamChunk>;
  estimateCostMicros(model: string, inputTokens: number, outputTokens: number): number | null;
}

/** Schema-violation recovery: one bounded repair attempt is allowed. */
export interface StructuredParseResult<T> {
  readonly value: T | null;
  readonly issues: readonly string[];
  readonly repaired: boolean;
}

export const MODEL_MESSAGE_ROLE = ["system", "user", "assistant", "tool"] as const;
export type ModelMessageRole = (typeof MODEL_MESSAGE_ROLE)[number];

export interface ModelMessage {
  readonly role: ModelMessageRole;
  readonly content: string;
  readonly toolCallId?: string;
  readonly name?: string;
}

/** Parse the model's proposal JSON into the validated discriminated union. */
export function parseActionProposalJson(text: string): { ok: true; proposal: ActionProposal } | { ok: false; issues: string[] } {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch (error) {
    return { ok: false, issues: [`json: ${(error as Error).message}`] };
  }
  const result = ActionProposalSchema.safeParse(parsedJson);
  if (result.success) {
    return { ok: true, proposal: result.data };
  }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
  };
}

/**
 * Extract the outermost JSON object from text that may contain prose or
 * code fences around it. Used as a fallback when providers wrap output.
 */
export function extractJsonObject(text: string): string | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/u.exec(text);
  const candidate = fenced !== null ? fenced[1]! : text;
  const start = candidate.indexOf("{");
  if (start < 0) {
    return null;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i += 1) {
    const ch = candidate[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return candidate.slice(start, i + 1);
      }
    }
  }
  return null;
}

export const PRICE_TABLE_MICROS_PER_TOKEN: Record<string, { input: number; output: number }> = {
  "claude-default": { input: 3000, output: 15000 },
  "gpt-default": { input: 2500, output: 10000 },
  "fake": { input: 0, output: 0 },
};

