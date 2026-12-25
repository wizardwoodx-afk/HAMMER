// The Gateway class: routing → guard → attempt chain → usage → events.
/**
 * The model gateway implementation (Spec §4.1 C1 + §5.5 U5).
 *
 * `Gateway` implements the {@link IGateway} contract from `shared/gateway.ts`
 * EXACTLY, plus the run-scoped and diagnostics surface the settings UI needs.
 * The `call` pipeline, in order:
 *
 * 1. **Validate** the request shape (programmer errors throw).
 * 2. **Embed short-circuit.** `modelClass: "embed"` NEVER routes to a
 *    transport — embeddings come from `shared/embeddings` (local,
 *    deterministic, free). Such calls fail with an explanatory
 *    `no_provider` failure.
 * 3. **Route** through the {@link RoutingTable} (exact class+task >
 *    wildcard > priority > insertion; escalation via the difficulty hint).
 * 4. **Budget guard BEFORE the call** (Spec §4.1: "throws BudgetExceeded
 *    BEFORE the call, not after") — projected cost/tokens vs the run's caps.
 * 5. **Attempt chain.** Primary provider under the retry policy → fallbacks
 *    in order → last resort: big routes degrade to the small-model rule
 *    once, with a `degraded_to_small` warning. Unready providers are
 *    skipped with warnings; aborts propagate immediately as `aborted`
 *    failures.
 * 6. **Structured output** via `structured.ts` when `req.schema` is present
 *    (JSON instruction → extract → validate → one repair round).
 * 7. **Usage + cost.** Provider-reported usage when present, else token
 *    estimates; cached input from the provider, else the prefix-stability
 *    estimate from `cache.ts`; cost from the accounting `CostModel`.
 * 8. **Record** the budget entry (spend-band warnings attach to this call).
 * 9. **Emit events** — `callStarted` before every transport attempt,
 *    `callCompleted` once on success, `callFailed` once on terminal failure
 *    (payload shapes match `events/schema.ts` exactly; the runtime wires the
 *    callbacks into the EventLedger).
 *
 * Contract decisions (documented deliberately):
 *
 * - **Fallbacks engage on ANY non-abort provider failure** — retryable
 *   (5xx/timeout/rate-limit) AND hard (4xx, invalid output). Rationale: a
 *   4xx is provider-relative (a model name unknown to provider A works on
 *   B; a prompt too long for A fits B's window), so availability wins.
 * - **Run scope.** `ModelCallRequest` carries no runId; the gateway accepts
 *   an optional `runId` through {@link GatewayCallRequest} (a structural
 *   widening — every `ModelCallRequest` remains valid). Unscoped calls are
 *   attributed to the synthetic `global` run (still guarded by the default
 *   budget).
 * - **Spend is spend.** Terminal `invalid_output` calls record their real
 *   reported usage; terminal `provider_error` calls record the conservative
 *   pre-call input estimate with zero output; aborted calls record nothing.
 */

import type {
  Budget,
  BudgetEntryRecord,
  BudgetSummary,
  IGateway,
  ModelCallFailure,
  ModelCallRequest,
  ModelCallResponse,
  ModelClass,
  ModelTask,
  ProviderInfo,
  RoutingRule,
  UsageReport,
} from "../shared/gateway";
import { AbortError, ValidationError } from "../shared/errors";
import { contentFingerprint } from "../shared/json";
import { estimateTokens } from "../shared/text";
import { opaqueId } from "../shared/ids";
import type { RandomBytes } from "../shared/ids";
import type { LlmTransport } from "../host/llm";
import type {
  AdapterRequest,
  CostModel,
  GatewayDeps,
  GatewayEvents,
  ModelCallCompletedPayload,
  ModelCallFailedPayload,
  ModelCallStartedPayload,
  ModelCostRates,
  ProviderAdapter,
  ProviderAttempt,
  ProviderKind,
  ProviderUsage,
  RetryOptions,
  TransportHealth,
} from "./types";
import {
  DEFAULT_COST_MODEL,
  DEFAULT_GATEWAY_RANDOM,
  GLOBAL_RUN_SCOPE,
  KNOWN_PROVIDER_IDS,
  bytesFromRng,
  computeCostUsd,
  lookupCostRates,
} from "./types";
import { RoutingTable, defaultRouting, providerKindForId, type ResolvedRoute } from "./router";
import { BudgetLedger, defaultBudget, estimateCallCost, type CostEstimate } from "./budget";
import { PromptCacheAccounting, type CacheEstimate } from "./cache";
import { callWithRetry, retryWarningFor } from "./retry";
import { completeWithSchema, type StructuredOutcome, type StructuredFailure } from "./structured";
import { AnthropicProvider } from "./providers/anthropic";
import { DeepSeekProvider } from "./providers/deepseek";
import { GoogleProvider } from "./providers/google";
import { OpenAiProvider } from "./providers/openai";
import { ZaiProvider } from "./providers/zai";

// ---------------------------------------------------------------------------
// Public result types
// ---------------------------------------------------------------------------

/**
 * A gateway call request: the shared {@link ModelCallRequest} (which since the
 * runtime composition carries the optional `runId` used for budget/cache
 * attribution) — redeclared here for documentation continuity. Every plain
 * `ModelCallRequest` is a valid `GatewayCallRequest` (structural widening —
 * the shared contract stays minimal for feature modules).
 */
export interface GatewayCallRequest<Out = unknown> extends ModelCallRequest<Out> {
  /** Run id for budget/cache attribution; defaults to `global`. */
  runId?: string;
}

/** The result of {@link Gateway.call} — exactly the IGateway shape. */
export type GatewayCallResult<Out> =
  | { ok: true; response: ModelCallResponse<Out> }
  | { ok: false; failure: ModelCallFailure };

// ---------------------------------------------------------------------------
// Internal pipeline types
// ---------------------------------------------------------------------------

/** One provider hop of the attempt chain. */
interface ChainHop {
  provider: string;
  model: string;
  /** Effective model class for this hop (post-escalation / degradation). */
  modelClass: ModelClass;
  /** Adapter when the provider id maps to a wired adapter family. */
  adapter?: ProviderAdapter;
  /** True for the big→small last-resort hop. */
  degraded: boolean;
}

/** What one hop produced: success, or an invalid-output value (throws are errors). */
type HopOutcome<Out> =
  | { kind: "success"; attempt: ProviderAttempt; structured?: StructuredOutcome<Out> }
  | { kind: "invalid_output"; outcome: StructuredFailure; hop: ChainHop };

/** The retry-wrapped execution of one hop (schema pipeline or raw attempt). */
type HopExecution<Out> =
  | { schema: true; result: StructuredOutcome<Out> }
  | { schema: false; result: ProviderAttempt };

/** Optional terminal-failure details for the internal fail path. */
interface FailDetail {
  /** (class, task) for no_provider failures; defaults to the request's. */
  noProvider?: { modelClass: ModelClass; task: ModelTask };
  /** Pre-computed budget summary for budget_exceeded failures. */
  budgetSummary?: BudgetSummary;
  /** Raw model output for invalid_output failures. */
  raw?: string;
  /** Last transport error for provider_error failures. */
  lastError?: string;
  /** Usage that was billed despite the failure (warning bookkeeping). */
  spentUsage?: UsageReport;
}

// ---------------------------------------------------------------------------
// The Gateway
// ---------------------------------------------------------------------------

/**
 * The model gateway — the single choke point for all model calls.
 *
 * `call` throws only for programmer errors (malformed requests); operational
 * failures return `{ ok: false, failure }` so callers can replan/degrade
 * deliberately (Spec §4.1).
 */
export class Gateway implements IGateway {
  private readonly transports: Map<string, LlmTransport>;
  private readonly events: GatewayEvents;
  private readonly clock: () => string;
  private readonly randomBytes: RandomBytes;
  private readonly costModel: CostModel;
  private readonly retryOptions: RetryOptions;
  private readonly adapters = new Map<string, ProviderAdapter>();
  private readonly router: RoutingTable;
  private readonly ledger: BudgetLedger;
  private readonly cache = new PromptCacheAccounting();
  private lastRoutingValidation: { ok: boolean; warnings: string[] } | null = null;

  constructor(deps: GatewayDeps) {
    this.transports = deps.transports;
    this.events = deps.events ?? {};
    this.clock = deps.clock;
    this.randomBytes = deps.rng ? bytesFromRng(deps.rng) : DEFAULT_GATEWAY_RANDOM;
    this.costModel = deps.costModel ?? DEFAULT_COST_MODEL;
    this.retryOptions = deps.retry ?? {};

    // Wire provider adapters: an injected set wins; otherwise the standard
    // five families (zai + the externals, ready()=false until transports are
    // registered — createGateway performs the same wiring explicitly).
    const adapters =
      deps.adapters ??
      [
        new ZaiProvider(this.transports),
        new AnthropicProvider(this.transports),
        new OpenAiProvider(this.transports),
        new DeepSeekProvider(this.transports),
        new GoogleProvider(this.transports),
      ];
    for (const adapter of adapters) {
      if (this.adapters.has(adapter.id)) {
        throw new ValidationError(
          "gateway.duplicate_adapter",
          `Two adapters registered for provider id "${adapter.id}"`,
          { provider: adapter.id },
        );
      }
      this.adapters.set(adapter.id, adapter);
    }

    this.router = new RoutingTable(
      deps.defaultRouting ?? defaultRouting(deps.zaiModel ?? "glm-4.7"),
    );
    this.ledger = new BudgetLedger(deps.defaultBudget ?? defaultBudget());
  }

  // -- IGateway: the call pipeline --------------------------------------------

  /**
   * Execute one model call end-to-end (see the module doc for the pipeline).
   *
   * @param req - the call request (schema optional; runId optional)
   * @returns success with a typed response, or a typed failure
   * @throws {ValidationError} for programmer errors (empty messages, bad
   *         sampling params) — never for operational provider failures
   */
  async call<Out>(req: GatewayCallRequest<Out>): Promise<GatewayCallResult<Out>> {
    const callId = opaqueId("call", this.randomBytes);
    const runId = req.runId ?? GLOBAL_RUN_SCOPE;
    const warnings: string[] = [];
    const startedAt = this.nowMs();
    this.validateRequest(req, callId);

    // -- Abort check: cancelled before we began --------------------------------
    if (req.signal?.aborted) {
      return this.fail(callId, "aborted", "Call aborted before start", 0, warnings, req, startedAt);
    }

    // -- Embed short-circuit (never routes to a transport) ---------------------
    if (req.modelClass === "embed") {
      return this.fail(
        callId,
        "no_provider",
        "Embed-class calls never route to a transport: use the local deterministic " +
          "embeddings in shared/embeddings (free, replay-safe). The routing table's " +
          "embed row exists for settings-UI rendering only.",
        0,
        warnings,
        req,
        startedAt,
        { noProvider: { modelClass: "embed", task: req.task } },
      );
    }

    // -- Route -------------------------------------------------------------------
    const route = this.router.resolve(req.modelClass, req.task, req.difficulty ?? "default");
    if (!route) {
      return this.fail(
        callId,
        "no_provider",
        `No routing rule for (modelClass "${req.modelClass}", task "${req.task}") — ` +
          `add a rule or a class wildcard to the routing table`,
        0,
        warnings,
        req,
        startedAt,
        { noProvider: { modelClass: req.modelClass, task: req.task } },
      );
    }
    if (route.escalated) {
      warnings.push("difficulty_escalated_to_big");
    }

    // -- Budget guard BEFORE the call (Spec §4.1) --------------------------------
    const kind = this.providerKind(route.provider);
    const rates = lookupCostRates(this.costModel, route.model, kind);
    const estimate = estimateCallCost(rates, req.messages, req.maxTokens);
    const guard = this.ledger.guard(runId, estimate.costUsd, estimate.totalTokens);
    if (!guard.ok) {
      return this.fail(
        callId,
        "budget_exceeded",
        guard.failure.message,
        0,
        warnings,
        req,
        startedAt,
        { budgetSummary: guard.failure.budget },
      );
    }

    // -- Cache accounting (cached-share estimate for unreported providers) -------
    const cacheEstimate = this.cache.observe(runId, req.cacheGroup, req.messages);

    // -- Attempt chain ------------------------------------------------------------
    const chain = this.buildChain(route, req, warnings);
    const baseAdapterRequest = this.adapterRequest(req, route);

    let transportCalls = 0;
    let lastError = "";
    let lastInvalid: StructuredFailure | null = null;
    let lastInvalidHop: ChainHop | null = null;
    let lastAttemptedHop: ChainHop | null = null;

    for (const hop of chain) {
      if (hop.degraded) {
        warnings.push("degraded_to_small");
      }
      if (!hop.adapter) {
        // Chain construction already warned why this hop is a phantom.
        lastError = lastError || `provider "${hop.provider}" has no adapter configured`;
        continue;
      }
      const transport = this.transports.get(hop.provider);
      if (!transport) {
        warnings.push(`provider_transport_missing:${hop.provider}`);
        lastError = lastError || `no transport registered for provider "${hop.provider}"`;
        continue;
      }
      if (!hop.adapter.ready()) {
        warnings.push(`provider_not_ready:${hop.provider}`);
        lastError =
          lastError || `provider "${hop.provider}" is wired but not ready (credential/config)`;
        continue;
      }
      lastAttemptedHop = hop;

      this.emitStarted(callId, hop, req, warnings);
      const adapter = this.countingAdapter(hop.adapter, () => {
        transportCalls += 1;
      });

      try {
        const outcome = await this.runHop<Out>(adapter, transport, baseAdapterRequest, hop, req, warnings);
        if (outcome.kind === "success") {
          // -- Success: usage, cost, budget entry, events, response ------------
          return this.succeed<Out>(
            callId,
            runId,
            req,
            hop,
            outcome.attempt,
            outcome.structured,
            rates,
            estimate,
            cacheEstimate,
            transportCalls,
            warnings,
            startedAt,
          );
        }
        // invalid_output from the structured pipeline: remember it and try
        // the next provider — a different model may produce valid JSON.
        lastInvalid = outcome.outcome;
        lastInvalidHop = outcome.hop;
        lastError = lastError || outcome.outcome.failure.message;
      } catch (error) {
        if (error instanceof AbortError) {
          return this.fail(
            callId,
            "aborted",
            `Call aborted during provider "${hop.provider}": ${error.message}`,
            transportCalls,
            warnings,
            req,
            startedAt,
          );
        }
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`provider_attempt_failed:${hop.provider}:${oneLine(message)}`);
        lastError = message;
        // Continue to the next hop — fallbacks engage on ANY non-abort
        // provider failure (module doc, contract decisions).
      }
    }

    // -- Terminal failure ----------------------------------------------------------
    const attributionHop = lastInvalidHop ?? lastAttemptedHop;
    if (lastInvalid) {
      // Real reported usage from the failed structured attempts — spend is
      // spend even when the content did not validate.
      const usage = lastInvalid.usage;
      const inputTokens = Math.max(0, usage.inputTokens ?? estimate.inputTokens);
      const outputTokens = Math.max(0, usage.outputTokens ?? estimateTokens(lastInvalid.text));
      const cachedInputTokens = clampCached(
        usage.cachedInputTokens ?? cacheEstimate.cachedInputTokens,
        inputTokens,
      );
      const costUsd = computeCostUsd(rates, inputTokens, outputTokens, cachedInputTokens);
      this.recordEntry(
        runId,
        req,
        attributionHop?.modelClass ?? route.modelClass,
        attributionHop?.model ?? route.model,
        attributionHop?.provider ?? route.provider,
        usage,
        rates,
        estimate,
        cacheEstimate,
      );
      return this.fail(
        callId,
        "invalid_output",
        lastInvalid.failure.message,
        transportCalls,
        warnings,
        req,
        startedAt,
        {
          raw: lastInvalid.failure.raw,
          spentUsage: { inputTokens, outputTokens, cachedInputTokens, costUsd },
        },
      );
    }

    // provider_error: record the conservative pre-call estimate (input only,
    // zero output) so failed chains never vanish from the ledger.
    this.recordEntry(
      runId,
      req,
      attributionHop?.modelClass ?? route.modelClass,
      attributionHop?.model ?? route.model,
      attributionHop?.provider ?? route.provider,
      undefined,
      rates,
      estimate,
      cacheEstimate,
    );
    const message =
      transportCalls === 0
        ? `No provider could be attempted for (modelClass "${req.modelClass}", task "${req.task}"): ` +
          `${lastError || "all providers unconfigured"}`
        : `All providers failed after ${transportCalls} attempt(s); last error: ${lastError}`;
    return this.fail(callId, "provider_error", message, transportCalls, warnings, req, startedAt, {
      lastError,
    });
  }

  // -- IGateway: budget --------------------------------------------------------

  /** Current budget summary for a run (undefined when never seen). */
  budget(runId: string): BudgetSummary | undefined {
    return this.ledger.summary(runId);
  }

  /** Set/replace the budget for a run (ideally before the first call). */
  setBudget(runId: string, budget: Budget): void {
    this.ledger.setBudget(runId, budget);
  }

  // -- IGateway: routing ---------------------------------------------------------

  /** Current routing rules (defensive copy). */
  routing(): RoutingRule[] {
    return [...this.router.rules];
  }

  /**
   * Hot-swap the routing table. Validation runs first; errors throw
   * (programmer error — a bad table must never degrade routing silently)
   * and the previous table stays installed.
   */
  setRouting(rules: RoutingRule[]): void {
    const validation = this.router.replace(rules, this.knownProviderIds());
    this.lastRoutingValidation = {
      ok: validation.ok,
      warnings: validation.warnings.map((w) => w.message),
    };
  }

  /** Provider rows for the settings UI (adapters + the synthetic local row). */
  providers(): ProviderInfo[] {
    const rows: ProviderInfo[] = [];
    for (const adapter of this.adapters.values()) {
      rows.push({
        id: adapter.id,
        kind: adapter.kind,
        label: adapter.label,
        enabled: true,
        ready: adapter.ready(),
      });
    }
    rows.push({
      id: "local",
      kind: "local",
      label: "Local embeddings (shared/embeddings — never a transport)",
      enabled: true,
      ready: true,
    });
    return rows;
  }

  // -- IGateway: cache + usage -----------------------------------------------------

  /** Cache hit-rate over a run's recorded calls (the U5 SLO source). */
  cacheHitRate(runId: string): { cached: number; total: number; ratio: number } | undefined {
    return this.ledger.cacheHitRate(runId);
  }

  /**
   * Append a usage record (called by the gateway itself; exposed for replay
   * — replaying a run's budget entries reproduces its economics exactly).
   */
  recordUsage(entry: BudgetEntryRecord): void {
    this.ledger.record(entry);
  }

  // -- Gateway-specific surface (settings UI) ----------------------------------------

  /**
   * Transport wiring health for the settings UI: every provider family with
   * its adapter readiness, the underlying transport's own readiness, label,
   * and how many routing rules reference it.
   */
  transportHealth(): TransportHealth[] {
    const rows: TransportHealth[] = [];
    const ruleCount = (providerId: string): number =>
      this.router.rules.filter(
        (r) => r.provider === providerId || r.fallbacks.includes(providerId),
      ).length;

    for (const adapter of this.adapters.values()) {
      const transport = this.transports.get(adapter.id) ?? null;
      rows.push({
        id: adapter.id,
        kind: adapter.kind,
        label: adapter.label,
        enabled: true,
        ready: adapter.ready(),
        transportReady: transport ? safeTransportReady(transport) : null,
        transportLabel: transport?.label ?? null,
        referencedByRules: ruleCount(adapter.id),
      });
    }
    rows.push({
      id: "local",
      kind: "local",
      label: "Local embeddings (shared/embeddings)",
      enabled: true,
      ready: true,
      transportReady: null,
      transportLabel: null,
      referencedByRules: ruleCount("local"),
    });
    return rows;
  }

  /** The estimate-based cache view for a run (provider-unreported share). */
  cacheSnapshot(runId: string): ReturnType<PromptCacheAccounting["snapshot"]> {
    return this.cache.snapshot(runId);
  }

  /** Per-cacheGroup estimate aggregates (economics dashboard columns). */
  cacheGroups(runId: string): ReturnType<PromptCacheAccounting["groups"]> {
    return this.cache.groups(runId);
  }

  /** Digest-only ring contents for a run (prompt-diff tooling). */
  recentPrefixes(runId: string): ReturnType<PromptCacheAccounting["recentPrefixes"]> {
    return this.cache.recentPrefixes(runId);
  }

  /** Spend grouped by provider ("where did the money go" dashboard view). */
  spendByProvider(runId: string): ReturnType<BudgetLedger["spendByProvider"]> {
    return this.ledger.spendByProvider(runId);
  }

  /** Spend grouped by task (the Economics Governor's phase-burn view). */
  spendByTask(runId: string): ReturnType<BudgetLedger["spendByTask"]> {
    return this.ledger.spendByTask(runId);
  }

  /** Recent budget entries for a run (newest last). */
  recentUsage(runId: string, limit?: number): readonly BudgetEntryRecord[] {
    return this.ledger.recentEntries(runId, limit);
  }

  /** Last routing-table validation outcome (warnings from setRouting). */
  routingValidation(): { ok: boolean; warnings: string[] } | null {
    return this.lastRoutingValidation;
  }

  /** Routing-table health gaps (settings-UI advisor cards). */
  routingHealth(): ReturnType<RoutingTable["healthCheck"]> {
    return this.router.healthCheck([...this.adapters.keys()]);
  }

  // -- Internals: request validation ----------------------------------------------

  /** Defensive request validation (programmer errors throw). */
  private validateRequest<Out>(req: GatewayCallRequest<Out>, callId: string): void {
    if (!Array.isArray(req.messages) || req.messages.length === 0) {
      throw new ValidationError(
        "gateway.empty_messages",
        `Call ${callId} (${req.modelClass}/${req.task}) has no messages`,
        { callId, modelClass: req.modelClass, task: req.task },
      );
    }
    for (const [i, msg] of req.messages.entries()) {
      if (typeof msg?.content !== "string") {
        throw new ValidationError(
          "gateway.bad_message",
          `Call ${callId} message ${i} has non-string content`,
          { callId, index: i },
        );
      }
    }
    if (req.maxTokens !== undefined && (!Number.isFinite(req.maxTokens) || req.maxTokens <= 0)) {
      throw new ValidationError(
        "gateway.bad_max_tokens",
        `maxTokens must be a positive number (got ${String(req.maxTokens)})`,
        { callId, maxTokens: req.maxTokens },
      );
    }
    if (
      req.temperature !== undefined &&
      (!Number.isFinite(req.temperature) || req.temperature < 0 || req.temperature > 2)
    ) {
      throw new ValidationError(
        "gateway.bad_temperature",
        `temperature must be in [0, 2] (got ${String(req.temperature)})`,
        { callId, temperature: req.temperature },
      );
    }
  }

  // -- Internals: chain construction -----------------------------------------------

  /**
   * Build the attempt chain: primary hop, fallback hops (model resolved from
   * the routing table or the adapter's family default), and the big→small
   * last-resort hop. Phantom hops (provider with no adapter) are kept with
   * `adapter: undefined` plus a warning — the loop skips them.
   */
  private buildChain<Out>(
    route: ResolvedRoute,
    req: GatewayCallRequest<Out>,
    warnings: string[],
  ): ChainHop[] {
    const chain: ChainHop[] = [];
    const seen = new Set<string>();

    const push = (provider: string, model: string, modelClass: ModelClass, degraded: boolean): void => {
      // Dedupe key includes the class: the big→small last-resort hop may
      // legitimately reuse the same provider+model when a deployment has one
      // model wired — it is still "the small rule tried once" (a fresh
      // structured attempt with the small-tier framing), and a genuine tier
      // downgrade whenever the table configures a distinct small model.
      const key = `${provider}|${model}|${modelClass}`;
      if (seen.has(key)) return;
      seen.add(key);
      const adapter = this.adapters.get(provider);
      if (!adapter) {
        warnings.push(
          degraded
            ? `degradation_provider_not_configured:${provider}`
            : `provider_not_configured:${provider}`,
        );
      }
      chain.push({ provider, model, modelClass, adapter, degraded });
    };

    // Primary.
    push(route.provider, route.model, route.modelClass, false);

    // Fallbacks: model from the table when it knows this provider for the
    // class/task, else the adapter's family default (adapters are the
    // family experts).
    for (const fb of route.fallbacks) {
      const adapter = this.adapters.get(fb);
      if (!adapter) {
        warnings.push(`fallback_provider_not_configured:${fb}`);
        continue;
      }
      const model =
        this.router.modelForProvider(fb, route.modelClass, req.task) ?? adapter.defaultModel;
      push(fb, model, route.modelClass, false);
    }

    // Last resort: degrade a big route to the small-model rule once.
    if (route.modelClass === "big") {
      const smallRoute = this.router.resolve("small", req.task, "default");
      if (smallRoute) {
        push(smallRoute.provider, smallRoute.model, "small", true);
      }
    }
    return chain;
  }

  /** Build the provider-agnostic adapter request from the gateway call. */
  private adapterRequest<Out>(req: GatewayCallRequest<Out>, route: ResolvedRoute): AdapterRequest {
    return {
      modelClass: route.modelClass,
      task: req.task,
      messages: req.messages,
      jsonMode: req.schema !== undefined,
      model: route.model,
      maxTokens: req.maxTokens,
      temperature: req.temperature,
      difficulty: req.difficulty,
      cacheGroup: req.cacheGroup,
      idempotencyKey: req.idempotencyKey,
      signal: req.signal,
      note: req.note,
    };
  }

  /** Wrap an adapter so every transport call bumps the attempt counter. */
  private countingAdapter(adapter: ProviderAdapter, onCall: () => void): ProviderAdapter {
    return {
      id: adapter.id,
      kind: adapter.kind,
      label: adapter.label,
      defaultModel: adapter.defaultModel,
      ready: () => adapter.ready(),
      complete: async (req: AdapterRequest, transport: LlmTransport) => {
        onCall();
        return adapter.complete(req, transport);
      },
    };
  }

  // -- Internals: hop execution ------------------------------------------------------

  /**
   * Run one hop under the gateway retry policy. Structured requests run the
   * full schema pipeline; plain requests return the raw attempt. Transport
   * errors propagate (the retry policy already handled them); content
   * failures come back as values.
   */
  private async runHop<Out>(
    adapter: ProviderAdapter,
    transport: LlmTransport,
    baseReq: AdapterRequest,
    hop: ChainHop,
    req: GatewayCallRequest<Out>,
    warnings: string[],
  ): Promise<HopOutcome<Out>> {
    // The hop's model may differ from the primary (fallbacks/degradation).
    const adapterReq: AdapterRequest = { ...baseReq, model: hop.model, modelClass: hop.modelClass };

    const executed = await callWithRetry<HopExecution<Out>>(
      async () => {
        if (req.schema) {
          const result = await completeWithSchema<Out>(adapter, transport, adapterReq, req.schema);
          return { schema: true, result };
        }
        const result = await adapter.complete(adapterReq, transport);
        return { schema: false, result };
      },
      this.retryOptions,
      (error, attempt) => {
        warnings.push(retryWarningFor(hop.provider, attempt, error));
      },
    );

    if (executed.schema) {
      if (executed.result.ok) {
        return {
          kind: "success",
          attempt: {
            provider: hop.provider,
            model: hop.model,
            text: executed.result.text,
            usage: executed.result.usage,
          },
          structured: executed.result,
        };
      }
      return { kind: "invalid_output", outcome: executed.result, hop };
    }
    return { kind: "success", attempt: executed.result };
  }

  // -- Internals: success path ----------------------------------------------------------

  /** Build the success response: usage, cost, budget entry, events. */
  private succeed<Out>(
    callId: string,
    runId: string,
    req: GatewayCallRequest<Out>,
    hop: ChainHop,
    attempt: ProviderAttempt,
    structured: StructuredOutcome<Out> | undefined,
    rates: ModelCostRates,
    estimate: CostEstimate,
    cacheEstimate: CacheEstimate,
    transportCalls: number,
    warnings: string[],
    startedAt: number,
  ): GatewayCallResult<Out> {
    const text = attempt.text;
    const usage = attempt.usage;

    // Usage finalization: provider numbers first, estimates fill the gaps;
    // the cached share comes from the provider, else the prefix-stability
    // estimate (Spec §5.5 U5 cache accounting).
    const inputTokens = Math.max(0, usage.inputTokens ?? estimate.inputTokens);
    const outputTokens = Math.max(0, usage.outputTokens ?? estimateTokens(text));
    const cachedInputTokens = clampCached(
      usage.cachedInputTokens ?? cacheEstimate.cachedInputTokens,
      inputTokens,
    );
    const costUsd = computeCostUsd(rates, inputTokens, outputTokens, cachedInputTokens);
    const usageReport: UsageReport = { inputTokens, outputTokens, cachedInputTokens, costUsd };

    if (usage.source === "estimated") {
      warnings.push("usage_estimated:no_provider_report");
    }
    if (structured?.ok) {
      warnings.push(...structured.warnings);
    }

    // Budget entry: spend-band warnings queue in the ledger and are drained
    // into THIS completed call's warnings (this also surfaces warnings queued
    // earlier through `recordUsage` — the documented "emit on next completed
    // call" behavior of the warn bands).
    this.recordEntry(
      runId,
      req,
      hop.modelClass,
      hop.model,
      hop.provider,
      usage,
      rates,
      estimate,
      cacheEstimate,
    );
    warnings.push(...this.ledger.takeWarnings(runId));

    const durationMs = this.elapsedMs(startedAt);
    this.emitCompleted(callId, hop, req, usageReport, transportCalls, warnings, durationMs);

    // SAFETY: without a schema, Out is the raw string — the shared contract's
    // `output: Out` defaults to unknown; schema callers get the parsed value.
    const output = structured?.ok ? structured.value : (text as Out);

    return {
      ok: true,
      response: {
        output,
        text,
        usage: usageReport,
        model: hop.model,
        provider: hop.provider,
        attempts: Math.max(1, transportCalls),
        warnings,
        durationMs,
      },
    };
  }

  // -- Internals: failure path ------------------------------------------------------------

  /**
   * Terminal failure: emit `model.call_failed` and build the typed failure
   * value. Details (`FailDetail`) carry the per-kind specifics.
   */
  private fail<Out>(
    callId: string,
    kind: ModelCallFailure["kind"],
    message: string,
    attempts: number,
    warnings: string[],
    req: GatewayCallRequest<Out>,
    startedAt: number,
    detail: FailDetail = {},
  ): GatewayCallResult<Out> {
    this.emitSafe(
      (payload: ModelCallFailedPayload) => this.events.callFailed?.(payload),
      { callId, kind, message, attempts },
      warnings,
      "call_failed",
    );

    let failure: ModelCallFailure;
    switch (kind) {
      case "budget_exceeded": {
        const summary =
          detail.budgetSummary ?? this.ledger.summary(req.runId ?? GLOBAL_RUN_SCOPE) ?? defaultSummary();
        failure = { kind: "budget_exceeded", message, budget: summary };
        break;
      }
      case "no_provider":
        failure = {
          kind: "no_provider",
          message,
          modelClass: detail.noProvider?.modelClass ?? req.modelClass,
          task: detail.noProvider?.task ?? req.task,
        };
        break;
      case "aborted":
        failure = { kind: "aborted", message };
        break;
      case "invalid_output":
        failure = { kind: "invalid_output", message, raw: detail.raw ?? "" };
        break;
      case "provider_error":
        failure = {
          kind: "provider_error",
          message,
          attempts: Math.max(0, attempts),
          lastError: detail.lastError ?? message,
        };
        break;
      default: {
        // Exhaustiveness: every ModelCallFailure kind is handled above.
        const exhaustive: never = kind;
        throw new ValidationError(
          "gateway.unknown_failure_kind",
          `Unhandled failure kind ${String(exhaustive)}`,
        );
      }
    }

    // Spend bookkeeping: tokens burned despite the failure stay visible.
    if (detail.spentUsage) {
      const spent = detail.spentUsage;
      warnings.push(
        `spent_despite_failure:$${spent.costUsd.toFixed(6)}:${spent.inputTokens}in/${spent.outputTokens}out`,
      );
    }

    return { ok: false, failure };
  }

  // -- Internals: budget entries ------------------------------------------------------------

  /**
   * Record the budget entry for a call. Success/invalid_output paths pass
   * real usage; the provider_error path passes `undefined` and the
   * conservative pre-call estimate is booked (input only, zero output).
   *
   * @returns the spend-band warnings queued by this entry
   */
  private recordEntry<Out>(
    runId: string,
    req: GatewayCallRequest<Out>,
    modelClass: ModelClass,
    model: string,
    provider: string,
    usage: ProviderUsage | undefined,
    rates: ModelCostRates,
    estimate: CostEstimate,
    cacheEstimate: CacheEstimate,
  ): string[] {
    const inputTokens = Math.max(0, usage?.inputTokens ?? estimate.inputTokens);
    const outputTokens = Math.max(0, usage?.outputTokens ?? 0);
    const cachedInputTokens = clampCached(
      usage?.cachedInputTokens ?? cacheEstimate.cachedInputTokens,
      inputTokens,
    );
    const costUsd = computeCostUsd(rates, inputTokens, outputTokens, cachedInputTokens);
    const entry: BudgetEntryRecord = {
      runId,
      at: this.clock(),
      task: req.task,
      modelClass,
      model,
      provider,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      costUsd,
    };
    return this.ledger.record(entry);
  }

  // -- Internals: events ----------------------------------------------------------------------

  /** Emit `model.call_started` before a transport attempt (never throws). */
  private emitStarted<Out>(
    callId: string,
    hop: ChainHop,
    req: GatewayCallRequest<Out>,
    warnings: string[],
  ): void {
    const payload: ModelCallStartedPayload = {
      callId,
      modelClass: hop.modelClass,
      task: req.task,
      model: hop.model,
      provider: hop.provider,
      ...(req.cacheGroup !== undefined ? { cacheGroup: req.cacheGroup } : {}),
    };
    this.emitSafe((p) => this.events.callStarted?.(p), payload, warnings, "call_started");
  }

  /** Emit `model.call_completed` once per successful call (never throws). */
  private emitCompleted<Out>(
    callId: string,
    hop: ChainHop,
    req: GatewayCallRequest<Out>,
    usage: UsageReport,
    attempts: number,
    warnings: string[],
    durationMs: number,
  ): void {
    const payload: ModelCallCompletedPayload = {
      callId,
      model: hop.model,
      provider: hop.provider,
      attempts,
      durationMs,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedInputTokens: usage.cachedInputTokens,
      costUsd: usage.costUsd,
      warnings: [...warnings],
      promptDigest: contentFingerprint(req.messages),
    };
    this.emitSafe((p) => this.events.callCompleted?.(p), payload, warnings, "call_completed");
  }

  /** Invoke an event callback defensively; callback throws become warnings. */
  private emitSafe<T>(
    emit: (payload: T) => void,
    payload: T,
    warnings: string[],
    label: string,
  ): void {
    try {
      emit(payload);
    } catch (error) {
      warnings.push(
        `event_callback_failed:${label}:${oneLine(error instanceof Error ? error.message : String(error))}`,
      );
    }
  }

  // -- Internals: misc --------------------------------------------------------------------------

  /** Provider kind for a provider id (adapters first, then id echo). */
  private providerKind(providerId: string): ProviderKind {
    return this.adapters.get(providerId)?.kind ?? providerKindForId(providerId);
  }

  /** All provider ids valid for routing validation (adapters + known ids). */
  private knownProviderIds(): string[] {
    return [...new Set<string>([...this.adapters.keys(), ...KNOWN_PROVIDER_IDS])];
  }

  /** Wall-clock ms from the injected clock (0 when unparseable). */
  private nowMs(): number {
    const t = Date.parse(this.clock());
    return Number.isFinite(t) ? t : 0;
  }

  /** Elapsed ms since `startedAt` (0 when the clock is unparseable). */
  private elapsedMs(startedAt: number): number {
    const now = this.nowMs();
    return now > 0 && startedAt > 0 ? Math.max(0, now - startedAt) : 0;
  }
}

// ---------------------------------------------------------------------------
// Module-level helpers
// ---------------------------------------------------------------------------

/** Clamp cached tokens into [0, inputTokens]. */
function clampCached(cached: number, inputTokens: number): number {
  return Math.max(0, Math.min(Math.floor(cached), Math.floor(inputTokens)));
}

/** Collapse a message to one line (warnings must stay readable). */
function oneLine(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length <= 160 ? collapsed : `${collapsed.slice(0, 159)}…`;
}

/** Transport readiness that never throws (health surfaces, not errors). */
function safeTransportReady(transport: LlmTransport): boolean {
  try {
    return transport.ready();
  } catch {
    return false;
  }
}

/** Zero-spend summary used when a budget failure outpaces any recording. */
function defaultSummary(): BudgetSummary {
  const budget = defaultBudget();
  return {
    spentUsd: 0,
    spentTokens: 0,
    maxCostUsd: budget.maxCostUsd,
    maxTokens: budget.maxTokens,
    remainingRatio: 1,
  };
}
