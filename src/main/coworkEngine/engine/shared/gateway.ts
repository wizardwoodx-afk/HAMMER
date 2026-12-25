/**
 * The model gateway contract (Spec §4.1 / C1 + U5).
 *
 * The gateway is the single choke point for all model calls. It routes by
 * task class and difficulty, retries with backoff, falls back across
 * providers, enforces budgets BEFORE the call, and records cached vs
 * uncached tokens (the numbers the Economics Governor optimizes).
 *
 * This file defines the CROSS-MODULE contract. The concrete implementation
 * is `gateway/` (router, providers, budget ledger). Consumers here:
 * planner, executor reasoning, verifier, skills capture, compaction.
 */

import { z } from "zod";
import type { ZodType } from "zod";

// ---------------------------------------------------------------------------
// Model classes / tasks
// ---------------------------------------------------------------------------

/** Routing tiers — not specific models (Spec §4.1). */
export const ModelClassSchema = z.enum(["big", "small", "embed"]);
export type ModelClass = z.infer<typeof ModelClassSchema>;

/** What the call is for — routing tables key on class+task. */
export const ModelTaskSchema = z.enum([
  "plan",
  "critique",
  "reason",
  "summarize",
  "extract",
  "grade",
  "synthesize",
  "embed",
  "reflect",
]);
export type ModelTask = z.infer<typeof ModelTaskSchema>;

// ---------------------------------------------------------------------------
// Requests / responses
// ---------------------------------------------------------------------------

/** A chat message as the gateway sees it (provider-agnostic). */
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Difficulty escalation path a consumer may request (Spec §4.1). */
export type DifficultyHint = "default" | "escalated";

export interface ModelCallRequest<Out = unknown> {
  modelClass: ModelClass;
  task: ModelTask;
  messages: ChatMessage[];
  /** Structured output target; the gateway validates and repairs once. */
  schema?: ZodType<Out>;
  maxTokens?: number;
  temperature?: number;
  /** Provider-reported usage lands here after the call (Spec §4.1 cache accounting). */
  difficulty?: DifficultyHint;
  /** Stable prefix marker: calls in the same cacheGroup share a prefix budget. */
  cacheGroup?: string;
  /** Idempotency key for safe retries. */
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** Free-form routing hint honored by the routing table. */
  note?: string;
  /**
   * Run scope for budget guard, cache accounting and spend attribution
   * (Spec §4.1). Optional: calls without a runId are attributed to the
   * synthetic `global` scope by the gateway. The runtime composition adds it
   * so tool-level model consumers (`llm.reason`) can charge the run they
   * execute in — see `runtime/INTEGRATION.md`.
   */
  runId?: string;
}

/** Usage as reported after a call — the cache-hit-rate source of truth. */
export interface UsageReport {
  inputTokens: number;
  outputTokens: number;
  /** Tokens served from provider cache — ~10x cheaper (Spec §5.5 U5). */
  cachedInputTokens: number;
  costUsd: number;
}

export interface ModelCallResponse<Out = unknown> {
  /** The validated output: plain text or parsed structured value. */
  output: Out;
  text: string;
  usage: UsageReport;
  model: string;
  provider: string;
  /** Attempt number that succeeded (1 = no retry). */
  attempts: number;
  /** Warnings (fallback engaged, repair applied, etc.). */
  warnings: string[];
  durationMs: number;
}

/** Failure detail for consumers that need branch-on-cause behavior. */
export type ModelCallFailure =
  | { kind: "budget_exceeded"; message: string; budget: BudgetSummary }
  | { kind: "no_provider"; message: string; modelClass: ModelClass; task: ModelTask }
  | { kind: "provider_error"; message: string; attempts: number; lastError: string }
  | { kind: "aborted"; message: string }
  | { kind: "invalid_output"; message: string; raw: string };

// ---------------------------------------------------------------------------
// Budget
// ---------------------------------------------------------------------------

export const BudgetSchema = z.object({
  /** Maximum total spend for the run, USD. */
  maxCostUsd: z.number().positive().default(5),
  /** Maximum total tokens (in+out) for the run. */
  maxTokens: z.number().int().positive().default(400_000),
  /** Warn threshold ratio [0..1]; emits context.budget_warning. */
  warnAtRatio: z.number().min(0.1).max(1).default(0.75),
});
export type Budget = z.infer<typeof BudgetSchema>;

export interface BudgetSummary {
  spentUsd: number;
  spentTokens: number;
  maxCostUsd: number;
  maxTokens: number;
  /** Remaining ratio clamped to [0,1]; hits 0 exactly at cap. */
  remainingRatio: number;
}

/** A recorded ledger entry (storage `budgetEntries`). */
export interface BudgetEntryRecord {
  runId: string;
  at: string;
  task: ModelTask;
  modelClass: ModelClass;
  model: string;
  provider: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

/** One row of the hot-reloadable routing table. */
export interface RoutingRule {
  modelClass: ModelClass;
  task: ModelTask | "*";
  /** Provider id from the provider registry. */
  provider: string;
  /** Provider-side model name (transport may ignore for single-model providers). */
  model: string;
  /** Fallback chain tried in order when the primary fails. */
  fallbacks: string[];
  priority: number;
}

export interface ProviderInfo {
  id: string;
  kind: "zai" | "anthropic" | "openai" | "deepseek" | "google" | "local";
  /** Human label for settings UI. */
  label: string;
  enabled: boolean;
  /** Whether a usable credential/transport is wired. */
  ready: boolean;
}

// ---------------------------------------------------------------------------
// The gateway port
// ---------------------------------------------------------------------------

/**
 * The gateway interface consumed by every model-touching module.
 * `call` throws only for programmer errors; operational failures return
 * `{ ok: false, failure }` so callers can replan/degrade deliberately.
 */
export interface IGateway {
  call<Out>(req: ModelCallRequest<Out>): Promise<
    | { ok: true; response: ModelCallResponse<Out> }
    | { ok: false; failure: ModelCallFailure }
  >;
  /** Current budget summary for a run (economics dashboards). */
  budget(runId: string): BudgetSummary | undefined;
  /** Set/replace the budget for a run (before first call ideally). */
  setBudget(runId: string, budget: Budget): void;
  /** Routing table access for the settings UI. */
  routing(): RoutingRule[];
  setRouting(rules: RoutingRule[]): void;
  providers(): ProviderInfo[];
  /** Cache-hit-rate over a run's calls — U5 SLO source. */
  cacheHitRate(runId: string): { cached: number; total: number; ratio: number } | undefined;
  /** Append a usage record (called by the gateway itself; exposed for replay). */
  recordUsage(entry: BudgetEntryRecord): void;
}
