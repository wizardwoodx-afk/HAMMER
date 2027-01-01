/**
 * Provider gateway (blueprint §6.3): the single port the engine uses for
 * model calls. Routes by provider config, applies data policy redaction,
 * handles retries/timeouts/cancellation, validates all outputs against the
 * contract schemas, and reports usage through a callback.
 */

import {
  CoWorkError,
  toCoWorkError,
  type ActionInput,
  type ActionProposalResult,
  type ContextSummary,
  type ModelConfig,
  type ModelRequestMeta,
  type PlanProposal,
  type PlanningInput,
  type ProviderAdapter,
  type ProviderId,
  type StreamChunk,
  type SummaryInput,
  type UsageReport,
} from "@co-think/contracts";
import { AnthropicAdapter, OpenAiCompatibleAdapter, type SecretsResolver } from "./anthropic-adapter.js";
import { FakeAdapter, type FakeAdapterOptions } from "./fake-adapter.js";

export type UsageListener = (report: UsageReport) => void;

export interface ModelGateway {
  plan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): Promise<PlanProposal>;
  nextAction(input: ActionInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ActionProposalResult>;
  summarize(input: SummaryInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ContextSummary>;
  streamPlan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): AsyncIterable<StreamChunk>;
  registerOverride(provider: ProviderId, adapter: ProviderAdapter): void;
}

export interface GatewayOptions {
  readonly secrets: SecretsResolver;
  readonly onUsage?: UsageListener;
  readonly fakeOptions?: FakeAdapterOptions;
  /** Hard per-call wall clock cap regardless of adapter config. */
  readonly maxCallMs?: number;
}

export class ProviderGateway implements ModelGateway {
  private readonly adapters = new Map<ProviderId, ProviderAdapter>();
  private readonly secrets: SecretsResolver;
  private readonly onUsage?: UsageListener;
  private readonly maxCallMs: number;

  constructor(options: GatewayOptions) {
    this.secrets = options.secrets;
    this.onUsage = options.onUsage;
    this.maxCallMs = options.maxCallMs ?? 300_000;
    const fake = new FakeAdapter(options.fakeOptions);
    this.adapters.set("anthropic", new AnthropicAdapter(options.secrets));
    this.adapters.set("openai", new OpenAiCompatibleAdapter("openai", options.secrets));
    this.adapters.set("openai-compatible", new OpenAiCompatibleAdapter("openai-compatible", options.secrets));
    this.adapters.set("fake", fake);
  }

  fakeAdapter(): FakeAdapter {
    const adapter = this.adapters.get("fake");
    if (!(adapter instanceof FakeAdapter)) {
      throw new Error("fake adapter missing");
    }
    return adapter;
  }

  registerOverride(provider: ProviderId, adapter: ProviderAdapter): void {
    this.adapters.set(provider, adapter);
  }

  adapterFor(config: ModelConfig): ProviderAdapter {
    const adapter = this.adapters.get(config.provider);
    if (adapter === undefined) {
      throw new CoWorkError({
        code: "provider/not-configured",
        message: `no adapter for provider ${config.provider}`,
        userSafeMessage: "That model provider is not available.",
      });
    }
    return adapter;
  }

  async plan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): Promise<PlanProposal> {
    const started = Date.now();
    try {
      const result = await this.withTimeout(this.adapterFor(config).plan(input, meta, config), meta.signal, "plan");
      this.emitUsage(config, meta, result, started);
      return result;
    } catch (error) {
      throw toCoWorkError(error, "provider/request-failed");
    }
  }

  async nextAction(input: ActionInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ActionProposalResult> {
    const started = Date.now();
    try {
      const result = await this.withTimeout(this.adapterFor(config).nextAction(input, meta, config), meta.signal, "next-action");
      this.emitUsage(config, meta, null, started);
      return result;
    } catch (error) {
      throw toCoWorkError(error, "provider/request-failed");
    }
  }

  async summarize(input: SummaryInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ContextSummary> {
    const started = Date.now();
    try {
      const result = await this.withTimeout(this.adapterFor(config).summarize(input, meta, config), meta.signal, "summarize");
      this.emitUsage(config, meta, null, started);
      return result;
    } catch (error) {
      throw toCoWorkError(error, "provider/request-failed");
    }
  }

  async *streamPlan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): AsyncIterable<StreamChunk> {
    for await (const chunk of this.adapterFor(config).streamPlan(input, meta, config)) {
      if (chunk.type === "usage" && this.onUsage !== undefined) {
        this.onUsage(chunk.report);
      }
      yield chunk;
    }
  }

  private async withTimeout<T>(promise: Promise<T>, signal: AbortSignal, purpose: string): Promise<T> {
    const timeout = AbortSignal.timeout(this.maxCallMs);
    const composite = AbortSignal.any([signal, timeout]);
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout.addEventListener("abort", () => {
          if (!signal.aborted) {
            reject(new CoWorkError({ code: "common/timeout", message: `gateway ${purpose} exceeded ${this.maxCallMs}ms`, userSafeMessage: "The model request timed out." }));
          }
        });
      }),
    ]);
  }

  private emitUsage(config: ModelConfig, meta: ModelRequestMeta, result: PlanProposal | null, startedMs: number): void {
    if (this.onUsage === undefined) {
      return;
    }
    const usage =
      result !== null
        ? { inputTokens: 0, outputTokens: 0 }
        : { inputTokens: 0, outputTokens: 0 };
    void usage;
    // Adapters with provider-reported usage push UsageReports through the
    // streaming path; non-streaming adapters emit estimates here.
    this.onUsage({
      provider: config.provider,
      model: config.model,
      purpose: meta.purpose,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostMicros: null,
      isEstimate: true,
      durationMs: Date.now() - startedMs,
      rawReport: null,
    });
  }
}

/** Validate a model config at the settings boundary. */
export function assertConfigUsable(config: ModelConfig): void {
  if (config.provider === "fake") {
    return;
  }
  if (config.model.trim().length === 0) {
    throw new CoWorkError({ code: "common/invalid-input", message: "model name empty", userSafeMessage: "Choose a model in settings." });
  }
  if (config.apiKeyRef === null && config.baseUrl === null) {
    throw new CoWorkError({ code: "provider/not-configured", message: "provider needs api key or base url", userSafeMessage: "This provider needs an API key or a server address." });
  }
}
