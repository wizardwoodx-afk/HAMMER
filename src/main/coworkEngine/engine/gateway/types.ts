// Gateway types: dependencies, events, cost model, provider adapter contract.
/**
 * Internal contracts of the model gateway (Spec §4.1 C1 + §5.5 U5).
 *
 * This file defines everything the gateway module needs beyond the
 * cross-module contract in `shared/gateway.ts`:
 *
 * - {@link GatewayDeps} — the injection surface (transports, clock, rng,
 *   events, default budget). The gateway is pure: every environment
 *   capability arrives here (CONVENTIONS §1).
 * - {@link GatewayEvents} — callbacks whose payloads match the
 *   `model.call_started` / `model.call_completed` / `model.call_failed`
 *   event schemas EXACTLY (see `events/schema.ts`). The runtime wires these
 *   into the EventLedger; the gateway itself never appends.
 * - {@link CostModel} — the per-model accounting table. These numbers are
 *   *accounting conventions for internal budget enforcement*, not invoices;
 *   real provider billing varies by contract, region, and batch tier.
 * - {@link ProviderAdapter} — the internal interface every provider adapter
 *   (zai, anthropic, openai, deepseek, google) implements.
 */

import type {
  Budget,
  ChatMessage,
  ModelCallRequest,
  ProviderInfo,
  RoutingRule,
} from "../shared/gateway";
import type { LlmTransport, LlmTransportRequest } from "../host/llm";
import type { EventPayloadMap } from "../events/schema";
import type { RandomBytes } from "../shared/ids";
import { estimateTokens } from "../shared/text";
import { insecureRandom } from "../shared/randomSource";

// ---------------------------------------------------------------------------
// Provider identity
// ---------------------------------------------------------------------------

/** Provider families the gateway knows how to talk to. */
export type ProviderKind = ProviderInfo["kind"];

/** Provider ids the routing table may reference (adapters + `local`). */
export const KNOWN_PROVIDER_IDS: readonly string[] = [
  "zai",
  "anthropic",
  "openai",
  "deepseek",
  "google",
  "local",
] as const;

// ---------------------------------------------------------------------------
// Gateway events (payload shapes mirror events/schema.ts exactly)
// ---------------------------------------------------------------------------

/** Payload of `model.call_started` (mirror of the event schema output type). */
export type ModelCallStartedPayload = EventPayloadMap["model.call_started"];
/** Payload of `model.call_completed` (mirror of the event schema output type). */
export type ModelCallCompletedPayload = EventPayloadMap["model.call_completed"];
/** Payload of `model.call_failed` (mirror of the event schema output type). */
export type ModelCallFailedPayload = EventPayloadMap["model.call_failed"];

/**
 * Event callbacks the gateway invokes at the model-call lifecycle points.
 *
 * Payloads are typed by the event catalog itself (`EventPayloadMap`) so the
 * gateway can never drift from the ledger's zod schemas. All callbacks are
 * optional; a no-op default set is used when the runtime injects none.
 * Callbacks must not throw — the gateway guards invocations defensively and
 * records (but never propagates) callback failures as internal warnings.
 */
export interface GatewayEvents {
  /** Emitted before every transport attempt (callId stable across attempts). */
  callStarted?: (payload: ModelCallStartedPayload) => void;
  /** Emitted once when the call resolves successfully. */
  callCompleted?: (payload: ModelCallCompletedPayload) => void;
  /** Emitted once when the call fails terminally (budget, routing, provider). */
  callFailed?: (payload: ModelCallFailedPayload) => void;
}

// ---------------------------------------------------------------------------
// Injection surface
// ---------------------------------------------------------------------------

/** Tunables for the gateway retry policy (defaults in `retry.ts`). */
export interface RetryOptions {
  /** Max transport attempts per provider (default 3). */
  maxAttempts?: number;
  /** Exponential backoff base in ms (default 400). */
  baseMs?: number;
  /** Backoff cap in ms (default 8_000). */
  capMs?: number;
}

/**
 * Everything the gateway needs from the environment, injected by the
 * composition root (`createGateway` wires the defaults).
 */
export interface GatewayDeps {
  /** LLM transports by provider id; externals are simply absent until wired. */
  transports: Map<string, LlmTransport>;
  /** Lifecycle callbacks; optional, defaults to no-ops. */
  events?: GatewayEvents;
  /**
   * Wall clock returning ISO-8601 UTC with milliseconds. Durations
   * (`durationMs`) are derived by parsing two clock reads — never from
   * `Date.now()` directly (CONVENTIONS §5).
   */
  clock: () => string;
  /** Random source for call ids; `Math.random`-style [0,1). Optional. */
  rng?: () => number;
  /** Budget applied to runs that never got an explicit one. */
  defaultBudget?: Budget;
  /** Full routing table override; `defaultRouting(zaiModel)` when absent. */
  defaultRouting?: RoutingRule[];
  /** ZAI model name used by the default routing table (default `glm-4.7`). */
  zaiModel?: string;
  /** Cost table override; {@link DEFAULT_COST_MODEL} when absent. */
  costModel?: CostModel;
  /** Retry policy overrides (see `retry.ts`). */
  retry?: RetryOptions;
  /**
   * Provider adapters wired at composition time (see `createGateway`).
   * When absent the Gateway builds the standard five families itself:
   * zai + the four externals (externals stay ready()=false until their
   * transports are registered).
   */
  adapters?: readonly ProviderAdapter[];
}

// ---------------------------------------------------------------------------
// Cost model — internal accounting, not invoices
// ---------------------------------------------------------------------------

/**
 * Per-1k-token accounting rates for one model (USD).
 *
 * These are the numbers the budget ledger uses to turn tokens into dollars
 * for *internal budget enforcement and economics dashboards*. They are
 * accounting conventions: the bundled ZAI deployment books model spend at a
 * nominal internal rate, and external provider rates are blended list-price
 * approximations (real invoices vary by contract, region, and batch tier).
 */
export interface ModelCostRates {
  /** Uncached input tokens, USD per 1k. */
  inputPer1kUsd: number;
  /** Output tokens, USD per 1k. */
  outputPer1kUsd: number;
  /** Cache-served input tokens, USD per 1k (typically ~10x cheaper). */
  cachedInputPer1kUsd: number;
}

/** One model family: substring patterns mapped to accounting rates. */
export interface ModelCostFamily {
  /** Human label for the economics dashboard. */
  label: string;
  /** Substring patterns matched against the model name, case-insensitive. */
  patterns: readonly string[];
  rates: ModelCostRates;
}

/** The full accounting table: families plus per-kind fallbacks. */
export interface CostModel {
  /** Ordered families; the first pattern hit wins (most specific first). */
  families: readonly ModelCostFamily[];
  /** Fallback per provider kind when no family matches the model name. */
  kindDefaults: Readonly<Record<ProviderKind, ModelCostRates>>;
}

/** ZAI family — nominal internal accounting for the bundled deployment. */
export const ZAI_RATES: ModelCostRates = {
  inputPer1kUsd: 0.002,
  outputPer1kUsd: 0.008,
  cachedInputPer1kUsd: 0.0002,
};
/** Anthropic Claude Sonnet class. */
export const ANTHROPIC_SONNET_RATES: ModelCostRates = {
  inputPer1kUsd: 0.003,
  outputPer1kUsd: 0.015,
  cachedInputPer1kUsd: 0.0003,
};
/** OpenAI GPT class. */
export const OPENAI_GPT_RATES: ModelCostRates = {
  inputPer1kUsd: 0.0025,
  outputPer1kUsd: 0.01,
  cachedInputPer1kUsd: 0.00025,
};
/** DeepSeek class. */
export const DEEPSEEK_RATES: ModelCostRates = {
  inputPer1kUsd: 0.0003,
  outputPer1kUsd: 0.0012,
  cachedInputPer1kUsd: 0.00003,
};
/** Google Gemini class. */
export const GOOGLE_GEMINI_RATES: ModelCostRates = {
  inputPer1kUsd: 0.002,
  outputPer1kUsd: 0.008,
  cachedInputPer1kUsd: 0.0002,
};

/** Anthropic Claude Opus class (premium tier). */
const ANTHROPIC_OPUS_RATES: ModelCostRates = {
  inputPer1kUsd: 0.015,
  outputPer1kUsd: 0.075,
  cachedInputPer1kUsd: 0.0015,
};
/** Anthropic Claude Haiku class (economy tier). */
const ANTHROPIC_HAIKU_RATES: ModelCostRates = {
  inputPer1kUsd: 0.0008,
  outputPer1kUsd: 0.004,
  cachedInputPer1kUsd: 0.00008,
};
/** OpenAI mini class (economy tier). */
const OPENAI_MINI_RATES: ModelCostRates = {
  inputPer1kUsd: 0.00015,
  outputPer1kUsd: 0.0006,
  cachedInputPer1kUsd: 0.000015,
};
/** Google Flash class (economy tier). */
const GOOGLE_FLASH_RATES: ModelCostRates = {
  inputPer1kUsd: 0.0001,
  outputPer1kUsd: 0.0004,
  cachedInputPer1kUsd: 0.00001,
};

/**
 * Default cost model (Spec §4.1 budget ledger, §5.5 U5 economics).
 *
 * Accounting conventions only — documented per family so the settings UI can
 * render "internal accounting" vs "list price estimate" honestly.
 */
export const DEFAULT_COST_MODEL: CostModel = {
  families: [
    // -- Anthropic (most specific patterns first) --------------------------
    {
      label: "Anthropic Claude Opus class",
      patterns: ["claude-opus"],
      rates: ANTHROPIC_OPUS_RATES,
    },
    {
      label: "Anthropic Claude Haiku class",
      patterns: ["claude-haiku"],
      rates: ANTHROPIC_HAIKU_RATES,
    },
    {
      label: "Anthropic Claude Sonnet class",
      patterns: ["claude-sonnet", "claude-3-5", "claude-4-sonnet", "claude"],
      rates: ANTHROPIC_SONNET_RATES,
    },
    // -- OpenAI --------------------------------------------------------------
    {
      label: "OpenAI mini class",
      patterns: ["gpt-4o-mini", "gpt-4.1-mini", "o4-mini", "gpt-3.5"],
      rates: OPENAI_MINI_RATES,
    },
    {
      label: "OpenAI GPT class",
      patterns: ["gpt-4o", "gpt-4.1", "gpt-4-turbo", "gpt-4", "o1", "o3"],
      rates: OPENAI_GPT_RATES,
    },
    // -- DeepSeek ------------------------------------------------------------
    {
      label: "DeepSeek reasoner class",
      patterns: ["deepseek-reasoner", "deepseek-r1"],
      rates: { inputPer1kUsd: 0.00055, outputPer1kUsd: 0.00219, cachedInputPer1kUsd: 0.000055 },
    },
    {
      label: "DeepSeek class",
      patterns: ["deepseek"],
      rates: DEEPSEEK_RATES,
    },
    // -- Google --------------------------------------------------------------
    {
      label: "Google Flash class",
      patterns: ["gemini-flash", "gemini-2.0-flash", "gemini-1.5-flash"],
      rates: GOOGLE_FLASH_RATES,
    },
    {
      label: "Google Gemini class",
      patterns: ["gemini"],
      rates: GOOGLE_GEMINI_RATES,
    },
    // -- ZAI (bundled deployment; nominal internal accounting) --------------
    {
      label: "ZAI GLM family (nominal internal accounting)",
      patterns: ["glm", "zai"],
      rates: ZAI_RATES,
    },
  ],
  kindDefaults: {
    zai: ZAI_RATES,
    anthropic: ANTHROPIC_SONNET_RATES,
    openai: OPENAI_GPT_RATES,
    deepseek: DEEPSEEK_RATES,
    google: GOOGLE_GEMINI_RATES,
    // Local models: embeddings via shared/embeddings are free; a local llama
    // class model would set its own rates at composition time.
    local: { inputPer1kUsd: 0, outputPer1kUsd: 0, cachedInputPer1kUsd: 0 },
  },
};

/**
 * Look up accounting rates for a model. Family substring match first
 * (case-insensitive), then the provider-kind default.
 *
 * @param costModel - table to query
 * @param model - provider-side model name (may be unknown/proprietary)
 * @param kind - provider kind for the fallback row
 * @returns rates; never undefined (kind defaults always exist)
 */
export function lookupCostRates(
  costModel: CostModel,
  model: string,
  kind: ProviderKind,
): ModelCostRates {
  const lower = model.toLowerCase();
  for (const family of costModel.families) {
    for (const pattern of family.patterns) {
      if (lower.includes(pattern.toLowerCase())) return family.rates;
    }
  }
  return (
    costModel.kindDefaults[kind] ?? {
      inputPer1kUsd: 0,
      outputPer1kUsd: 0,
      cachedInputPer1kUsd: 0,
    }
  );
}

/**
 * Compute the accounting cost of one call.
 *
 * `cachedInputTokens` are billed at the (much cheaper) cached rate; the
 * remainder of the input at the uncached rate (Spec §5.5: ~10x price gap).
 * Result is rounded to micro-dollars to keep ledger sums free of float noise.
 *
 * @param rates - per-1k accounting rates
 * @param inputTokens - total input tokens (cached + uncached)
 * @param outputTokens - output tokens
 * @param cachedInputTokens - tokens served from cache (clamped to input)
 */
export function computeCostUsd(
  rates: ModelCostRates,
  inputTokens: number,
  outputTokens: number,
  cachedInputTokens: number,
): number {
  const cached = Math.max(0, Math.min(cachedInputTokens, inputTokens));
  const uncached = Math.max(0, inputTokens - cached);
  const usd =
    (uncached / 1000) * rates.inputPer1kUsd +
    (cached / 1000) * rates.cachedInputPer1kUsd +
    (outputTokens / 1000) * rates.outputPer1kUsd;
  return Math.round(usd * 1e6) / 1e6;
}

// ---------------------------------------------------------------------------
// Token estimation helpers (pre-call guard inputs)
// ---------------------------------------------------------------------------

/** Conservative output estimate when `maxTokens` is not set. */
export const DEFAULT_ESTIMATED_OUTPUT_TOKENS = 1024;

/** Sum of `estimateTokens` over message contents — the pre-call input guess. */
export function estimateInputTokens(messages: readonly ChatMessage[]): number {
  let total = 0;
  for (const msg of messages) total += estimateTokens(msg.content);
  return total;
}

/**
 * Conservative output estimate for the pre-call guard: assumes the caller
 * spends their full `maxTokens`, or the default cap when unset. Worst-case by
 * design — the guard must never let a call start that could blow the cap.
 */
export function estimateOutputTokens(maxTokens?: number): number {
  return Math.max(1, maxTokens ?? DEFAULT_ESTIMATED_OUTPUT_TOKENS);
}

// ---------------------------------------------------------------------------
// Provider adapter contract
// ---------------------------------------------------------------------------

/** How usage numbers were obtained (diagnostics for the economics dashboard). */
export type UsageSource = "provider" | "estimated";

/** Usage as extracted by a provider adapter (all number fields optional). */
export interface ProviderUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  /** Provenance: provider-reported vs estimated from text (documented fallback). */
  source: UsageSource;
}

/** One successful provider attempt, before gateway-level post-processing. */
export interface ProviderAttempt {
  /** Provider id (`"zai"`, `"anthropic"`, ...). */
  provider: string;
  /** Provider-side model name actually used. */
  model: string;
  /** Raw completion text (pre JSON-extraction). */
  text: string;
  /** Extracted usage; the gateway fills gaps with estimates. */
  usage: ProviderUsage;
  /** Raw provider payload for diagnostics. */
  raw?: unknown;
}

/**
 * The request adapters receive: the shared call request minus the zod schema
 * (the structured pipeline owns schema handling), plus the JSON contract.
 */
export interface AdapterRequest {
  modelClass: ModelCallRequest["modelClass"];
  task: ModelCallRequest["task"];
  messages: ChatMessage[];
  /** True when structured output is required (schema present). */
  jsonMode: boolean;
  /**
   * Pre-built strict-JSON instruction from `structured.ts`. Providers with a
   * native JSON mode may set the transport flag instead; providers without
   * one append this line to the last user turn.
   */
  jsonInstruction?: string;
  /** Provider-side model name from the routing table. */
  model: string;
  maxTokens?: number;
  temperature?: number;
  difficulty?: ModelCallRequest["difficulty"];
  cacheGroup?: string;
  /** Passed through to the transport request meta; transports may ignore. */
  idempotencyKey?: string;
  signal?: AbortSignal;
  note?: string;
}

/**
 * Internal provider adapter interface — one implementation per provider
 * family. The gateway owns retries/fallbacks/budget; adapters only shape
 * messages, extract usage, and surface readiness.
 */
export interface ProviderAdapter {
  readonly id: string;
  readonly kind: ProviderKind;
  /** Human label for the settings UI. */
  readonly label: string;
  /**
   * Canonical model name for this provider family. Used when a fallback hop
   * names this provider but the routing table carries no model for it —
   * adapters are the family experts, so they own the default.
   */
  readonly defaultModel: string;
  /** True when a usable transport is wired AND reports ready. */
  ready(): boolean;
  /** Execute one attempt. Throws EngineError subtypes on transport failure. */
  complete(req: AdapterRequest, transport: LlmTransport): Promise<ProviderAttempt>;
}

/**
 * Transport request extended with gateway bookkeeping fields. Structurally
 * assignable to {@link LlmTransportRequest}; transports that don't know the
 * extra fields simply ignore them (documented contract).
 */
export interface GatewayTransportRequest extends LlmTransportRequest {
  /** Idempotency key for safe retries; transports may ignore. */
  idempotencyKey?: string;
}

// ---------------------------------------------------------------------------
// Run scoping + ids
// ---------------------------------------------------------------------------

/**
 * Scope used when a call carries no `runId`: budget entries and cache
 * accounting still flow (guarded by the default budget) but are attributed to
 * this synthetic bucket. Feature modules should always pass a `runId`.
 */
export const GLOBAL_RUN_SCOPE = "global";

/**
 * Build a `RandomBytes` source from a `Math.random`-style [0,1) function.
 * Used when `GatewayDeps.rng` is provided; otherwise the shared
 * `insecureRandom` fallback applies.
 */
export function bytesFromRng(rng: () => number): RandomBytes {
  return (count: number): Uint8Array => {
    const out = new Uint8Array(count);
    for (let i = 0; i < count; i++) out[i] = Math.floor(rng() * 256) % 256;
    return out;
  };
}

/** The default random-bytes source when none is injected. */
export const DEFAULT_GATEWAY_RANDOM: RandomBytes = insecureRandom;

// ---------------------------------------------------------------------------
// Transport health (settings UI)
// ---------------------------------------------------------------------------

/** Provider row enriched with transport wiring state for the settings UI. */
export interface TransportHealth extends ProviderInfo {
  /** `transport.ready()` — null when no transport object exists at all. */
  transportReady: boolean | null;
  /** The transport's own label, when wired. */
  transportLabel: string | null;
  /** Routing rules that currently reference this provider. */
  referencedByRules: number;
}
