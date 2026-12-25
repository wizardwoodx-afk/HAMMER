// Gateway factory: wire default providers, routing, ledger, noop events.
/**
 * The composition entry point for the model gateway (Spec §4.1 C1).
 *
 * `createGateway(deps)` wires the default deployment:
 *
 * - **Providers** — the ZAI adapter (the bundled home provider) plus the
 *   four external families (Anthropic, OpenAI, DeepSeek, Google). Externals
 *   report `ready() = false` until the shell registers their transports in
 *   the `transports` map — honest "not configured" behavior, never a
 *   crashing call.
 * - **Routing** — `defaultRouting(zaiModel)` (big → plan/critique/synthesize,
 *   small → reason/summarize/extract/grade/reflect, embed → local).
 * - **Budget** — a `BudgetLedger` with the shared schema defaults
 *   ($5 / 400k tokens / warn at 0.75) unless `deps.defaultBudget` overrides.
 * - **Events** — the injected callbacks when present, no-ops otherwise (the
 *   runtime wires `GatewayEvents` into the EventLedger).
 *
 * The returned `Gateway` implements `IGateway` exactly; the gateway-specific
 * extras (`transportHealth`, `routingHealth`, `cacheSnapshot`,
 * `spendByProvider`, ...) are on the concrete class for the settings UI.
 */

import type { GatewayDeps, GatewayEvents, ProviderAdapter } from "./types";
import { DEFAULT_COST_MODEL, GLOBAL_RUN_SCOPE } from "./types";
import type { BudgetSummary, ProviderInfo, RoutingRule } from "../shared/gateway";
import { ValidationError } from "../shared/errors";
import { defaultBudget } from "./budget";
import { defaultRouting } from "./router";
import { Gateway } from "./call";
import { describeRetryPolicy } from "./retry";
import { AnthropicProvider } from "./providers/anthropic";
import { DeepSeekProvider } from "./providers/deepseek";
import { GoogleProvider } from "./providers/google";
import { OpenAiProvider } from "./providers/openai";
import { ZaiProvider, ZAI_DEFAULT_MODEL } from "./providers/zai";

// ---------------------------------------------------------------------------
// Default wiring pieces
// ---------------------------------------------------------------------------

/**
 * Build the default provider adapter set over a transport map.
 *
 * Externals are constructed eagerly — they hold only the transport map, so
 * an unregistered provider id costs nothing and reports `ready() = false`.
 *
 * @param transports - transports by provider id (may be empty at boot)
 * @returns the five standard adapters
 */
export function defaultProviders(transports: GatewayDeps["transports"]): ProviderAdapter[] {
  return [
    new ZaiProvider(transports),
    new AnthropicProvider(transports),
    new OpenAiProvider(transports),
    new DeepSeekProvider(transports),
    new GoogleProvider(transports),
  ];
}

/** The no-op event set used when the runtime injects none. */
export function noopEvents(): GatewayEvents {
  return {
    callStarted: () => undefined,
    callCompleted: () => undefined,
    callFailed: () => undefined,
  };
}

/**
 * Validate gateway dependencies at composition time — fail fast, fail loud
 * (a mis-wired gateway discovered mid-run is a much worse failure mode).
 *
 * @param deps - the dependency bundle about to be wired
 * @throws {ValidationError} when transports or clock are missing/malformed
 */
export function validateGatewayDeps(deps: GatewayDeps): void {
  if (!(deps.transports instanceof Map)) {
    throw new ValidationError(
      "gateway.bad_deps",
      "GatewayDeps.transports must be a Map<string, LlmTransport> (register transports by provider id)",
      { got: typeof deps.transports },
    );
  }
  if (typeof deps.clock !== "function") {
    throw new ValidationError(
      "gateway.bad_deps",
      "GatewayDeps.clock must be a () => string ISO-8601 function (inject host.time.nowIso)",
      { got: typeof deps.clock },
    );
  }
  const probe = deps.clock();
  if (typeof probe !== "string" || Number.isNaN(Date.parse(probe))) {
    throw new ValidationError(
      "gateway.bad_deps",
      "GatewayDeps.clock must return a parseable ISO-8601 timestamp (durations derive from it)",
      { got: String(probe).slice(0, 40) },
    );
  }
  if (deps.rng !== undefined && typeof deps.rng !== "function") {
    throw new ValidationError(
      "gateway.bad_deps",
      "GatewayDeps.rng must be a () => number function in [0, 1)",
      { got: typeof deps.rng },
    );
  }
}

// ---------------------------------------------------------------------------
// Diagnostics for the settings UI
// ---------------------------------------------------------------------------

/** A compact gateway self-description for settings/diagnostics surfaces. */
export interface GatewayDescription {
  /** Wired provider rows (adapter readiness + transport wiring). */
  providers: ProviderInfo[];
  /** Routing rule count by model class (e.g. `{ big: 5, small: 7 }`). */
  routingRuleCounts: Record<string, number>;
  /** The default budget applied to unseen runs. */
  defaultBudget: BudgetSummary;
  /** Retry policy description (see `describeRetryPolicy`). */
  retryPolicy: string;
  /** The ZAI model the default routing table names. */
  zaiModel: string;
  /** Cost-model family labels in match order (accounting conventions). */
  costFamilies: string[];
}

/**
 * Describe a wired gateway — everything the settings UI needs for its
 * "Model Gateway" panel in one call. Pure read; never mutates state.
 *
 * @param gateway - a wired Gateway instance
 * @param zaiModel - the ZAI model the table was built with (default
 *        `ZAI_DEFAULT_MODEL`)
 */
export function describeGateway(gateway: Gateway, zaiModel = ZAI_DEFAULT_MODEL): GatewayDescription {
  const counts: Record<string, number> = {};
  for (const rule of gateway.routing() as readonly RoutingRule[]) {
    counts[rule.modelClass] = (counts[rule.modelClass] ?? 0) + 1;
  }
  const budget = defaultBudget();
  return {
    providers: gateway.providers(),
    routingRuleCounts: counts,
    defaultBudget: {
      spentUsd: 0,
      spentTokens: 0,
      maxCostUsd: budget.maxCostUsd,
      maxTokens: budget.maxTokens,
      remainingRatio: 1,
    },
    retryPolicy: describeRetryPolicy(),
    zaiModel,
    costFamilies: DEFAULT_COST_MODEL.families.map((f) => f.label),
  };
}

// ---------------------------------------------------------------------------
// The factory
// ---------------------------------------------------------------------------

/**
 * Create the model gateway with the default wiring.
 *
 * @param deps - transports (the shell registers providers as they
 *        configure), clock, optional events/rng/budget/routing overrides
 * @returns the wired `Gateway` (implements `IGateway` exactly)
 * @throws {ValidationError} when deps are malformed (see
 *         {@link validateGatewayDeps})
 * @example
 * ```ts
 * const transports = new Map<string, LlmTransport>();
 * transports.set("zai", shellZaiTransport); // the bundled deployment
 * const gateway = createGateway({ transports, clock: () => new Date().toISOString() });
 * const res = await gateway.call({
 *   runId, modelClass: "big", task: "plan",
 *   messages: [{ role: "user", content: "Plan a landing-page build" }],
 *   schema: PlanSchema,
 * });
 * ```
 */
export function createGateway(deps: GatewayDeps): Gateway {
  validateGatewayDeps(deps);
  const zaiModel = deps.zaiModel ?? ZAI_DEFAULT_MODEL;
  return new Gateway({
    ...deps,
    adapters: deps.adapters ?? defaultProviders(deps.transports),
    defaultRouting: deps.defaultRouting ?? defaultRouting(zaiModel),
    defaultBudget: deps.defaultBudget ?? defaultBudget(),
    costModel: deps.costModel ?? DEFAULT_COST_MODEL,
    events: deps.events ?? noopEvents(),
  });
}

/** The synthetic run scope unscoped calls are attributed to (re-export). */
export { GLOBAL_RUN_SCOPE };
