// Gateway module barrel — the public surface of the model gateway (C1).
/**
 * The model gateway (Spec §4.1 C1, §5.5 U5): provider-agnostic routing,
 * retries with backoff, cross-provider fallbacks, per-run budget enforcement
 * BEFORE the call, structured output with one repair round, and cached-vs-
 * uncached token accounting.
 *
 * Consumers import from here exclusively (CONVENTIONS §2/§8):
 *
 * ```ts
 * import { createGateway } from "@cowork/engine/gateway";
 * ```
 *
 * The `IGateway` contract itself lives in `shared/gateway.ts` (cross-module);
 * everything below is the concrete module surface.
 */

// -- The gateway -----------------------------------------------------------------
export { Gateway } from "./call";
export type { GatewayCallRequest, GatewayCallResult } from "./call";
export { createGateway, defaultProviders, describeGateway, noopEvents, validateGatewayDeps } from "./createGateway";
export type { GatewayDescription } from "./createGateway";

// -- Contracts & cost model --------------------------------------------------------
export type {
  AdapterRequest,
  CostModel,
  GatewayDeps,
  GatewayEvents,
  GatewayTransportRequest,
  ModelCostFamily,
  ModelCostRates,
  ModelCallCompletedPayload,
  ModelCallFailedPayload,
  ModelCallStartedPayload,
  ProviderAdapter,
  ProviderAttempt,
  ProviderKind,
  ProviderUsage,
  RetryOptions,
  TransportHealth,
  UsageSource,
} from "./types";
export {
  DEFAULT_COST_MODEL,
  DEFAULT_ESTIMATED_OUTPUT_TOKENS,
  GLOBAL_RUN_SCOPE,
  KNOWN_PROVIDER_IDS,
  ZAI_RATES,
  ANTHROPIC_SONNET_RATES,
  OPENAI_GPT_RATES,
  DEEPSEEK_RATES,
  GOOGLE_GEMINI_RATES,
  bytesFromRng,
  computeCostUsd,
  estimateInputTokens,
  estimateOutputTokens,
  lookupCostRates,
} from "./types";

// -- Routing --------------------------------------------------------------------
export { RoutingTable, defaultRouting, validateRouting } from "./router";
export type { ResolvedRoute, RoutingGap, RoutingIssue, RoutingValidation } from "./router";
export { ALL_MODEL_CLASSES, ALL_MODEL_TASKS, DEFAULT_BIG_TASKS, DEFAULT_SMALL_TASKS, isModelTask, providerKindForId } from "./router";

// -- Budget ledger ----------------------------------------------------------------
export {
  BudgetLedger,
  BUDGET_WARN_BANDS,
  defaultBudget,
  effectiveWarnBands,
  estimateCallCost,
  normalizeBudget,
} from "./budget";
export type { CostEstimate, GuardResult, SpendBreakdown } from "./budget";

// -- Cache accounting ----------------------------------------------------------------
export { CACHE_RING_SIZE, DEFAULT_CACHE_GROUP, PromptCacheAccounting, stablePrefix } from "./cache";
export type { CacheEstimate, CacheGroupStats, CacheSnapshot, RecentPrefixView } from "./cache";

// -- Retry policy -----------------------------------------------------------------
export {
  DEFAULT_RETRY_ATTEMPTS,
  DEFAULT_RETRY_BASE_MS,
  DEFAULT_RETRY_CAP_MS,
  RATE_LIMIT_PATTERN,
  RETRYABLE_PATTERN,
  callWithRetry,
  classifyTransportError,
  describeRetryPolicy,
  gatewayRetryPolicy,
  isRetryableTransportError,
  retryWarningFor,
} from "./retry";
export type { TransportErrorClass } from "./retry";

// -- Structured output ------------------------------------------------------------------
export {
  extractJsonCandidate,
  formatValidationIssues,
  schemaToInstruction,
  shapeFragment,
  stripCodeFences,
  completeWithSchema,
} from "./structured";
export type { StructuredFailure, StructuredOutcome, StructuredSuccess } from "./structured";

// -- Provider adapters (settings UI / composition roots may inspect them) ----------------
export { AnthropicProvider, ANTHROPIC_DEFAULT_MODEL, ANTHROPIC_TRANSPORT_ID } from "./providers/anthropic";
export { DeepSeekProvider, DEEPSEEK_DEFAULT_MODEL, DEEPSEEK_TRANSPORT_ID } from "./providers/deepseek";
export { GoogleProvider, GOOGLE_DEFAULT_MODEL, GOOGLE_TRANSPORT_ID } from "./providers/google";
export { OpenAiProvider, OPENAI_DEFAULT_MODEL, OPENAI_TRANSPORT_ID } from "./providers/openai";
export { ZaiProvider, ZAI_DEFAULT_MODEL, ZAI_TRANSPORT_ID } from "./providers/zai";
