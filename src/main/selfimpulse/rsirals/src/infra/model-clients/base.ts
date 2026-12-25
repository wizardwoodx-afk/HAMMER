/**
 * Shared plumbing for HTTP model clients: rate limiting (core TokenBucket),
 * retry/backoff (core retry), cost accounting, metrics, and usage
 * normalization. Providers implement only wire formatting.
 */
import type { CompletionOptions, CompletionResult, ModelMessage, ModelClient } from '../../core/agent/ports.js';
import { ModelClientError } from '../../core/errors/index.js';
import { classifyUnknown } from '../../core/errors/codes.js';
import { retry } from '../../core/utils/retry.js';
import { TokenBucket } from '../../core/utils/rateLimit.js';
import { estimateTokens } from '../../core/utils/text.js';
import type { ModelClientConfig } from '../../core/config/index.js';
import type { CostLedger } from './pricing.js';
import type { MetricsRegistry } from '../../core/metrics/index.js';

/** Normalized provider response fragment (pre-cost). */
export interface ProviderReply {
  text: string;
  toolUses: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
  stopReason: CompletionResult['stopReason'];
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number };
  /** Resolved model id (provider aliases). */
  model?: string;
}

/** Options for BaseProviderClient construction. */
export interface BaseClientOptions {
  config: ModelClientConfig;
  /** Cost ledger for spend accounting (optional in tests). */
  ledger?: CostLedger;
  metrics?: MetricsRegistry;
  /** Fetch injection for tests. Defaults to global fetch. */
  fetchFn?: typeof fetch;
  /** Purpose tag applied to cost entries when options.metadata.purpose is absent. */
  defaultPurpose?: string;
}

/**
 * BaseProviderClient implements the core `ModelClient` orchestration:
 * rate limit -> retry loop -> provider send -> usage/cost accounting.
 * Subclasses implement `send()` (request + parse) and optional `stream()`.
 */
export abstract class BaseProviderClient implements ModelClient {
  readonly id: string;
  readonly model: string;
  protected readonly config: ModelClientConfig;
  protected readonly ledger?: CostLedger;
  protected readonly metrics?: MetricsRegistry;
  protected readonly fetchFn: typeof fetch;
  protected readonly bucket: TokenBucket;

  constructor(opts: BaseClientOptions) {
    this.config = opts.config;
    this.id = opts.config.id;
    this.model = opts.config.model;
    this.ledger = opts.ledger;
    this.metrics = opts.metrics;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.bucket = new TokenBucket({
      ratePerSecond: opts.config.ratePerSecond,
      burst: opts.config.rateBurst,
    });
  }

  readonly providerName: string = 'base';

  /** Provider-specific request execution. */
  protected abstract send(
    messages: ModelMessage[],
    options: CompletionOptions | undefined,
  ): Promise<ProviderReply>;

  /** API key from the configured env var. */
  protected apiKey(): string {
    const key = process.env[this.config.apiKeyEnvVar];
    if (!key || key.length === 0) {
      throw new ModelClientError(
        `missing API key: set env var ${this.config.apiKeyEnvVar}`,
        { details: { clientId: this.id, envVar: this.config.apiKeyEnvVar }, retryable: false },
      );
    }
    return key;
  }

  async complete(messages: ModelMessage[], options?: CompletionOptions): Promise<CompletionResult> {
    const started = Date.now();
    // Rate limit before the retry loop so a burst queues once.
    await this.bucket.take(1, options?.signal);
    const purpose =
      (options?.metadata?.['purpose'] as string | undefined) ?? this.defaultPurpose();
    const reply = await retry(
      async () => {
        try {
          return await this.send(messages, options);
        } catch (e) {
          if (e instanceof ModelClientError && !e.retryable) throw e;
          throw e;
        }
      },
      {
        attempts: this.config.maxRetries,
        baseDelayMs: 250,
        maxDelayMs: 20_000,
        signal: options?.signal,
        retryable: (e) => {
          if (e instanceof ModelClientError) return e.retryable;
          return classifyUnknown(e).retryable;
        },
        onRetry: ({ attempt, error }) => {
          this.metrics?.inc('model_retries_total', { client: this.id, provider: this.providerName });
          void attempt;
          void error;
        },
      },
    );
    const latencyMs = Date.now() - started;
    const model = reply.model ?? this.sampling(options).model;
    this.ledger?.record({
      clientId: this.id,
      provider: this.providerName,
      model,
      usage: reply.usage,
      purpose,
    });
    this.metrics?.inc('model_calls_total', { client: this.id, provider: this.providerName, model });
    this.metrics?.inc('model_input_tokens', { model }, reply.usage.inputTokens);
    this.metrics?.inc('model_output_tokens', { model }, reply.usage.outputTokens);
    this.metrics?.observe('model_latency_ms', latencyMs, { provider: this.providerName });
    return { ...reply, model, latencyMs };
  }

  private defaultPurpose(): string {
    return 'agent.loop';
  }

  async countTokens(text: string): Promise<number> {
    return estimateTokens(text);
  }

  async health(): Promise<{ ok: boolean; detail?: string }> {
    try {
      const key = process.env[this.config.apiKeyEnvVar];
      if (!key) return { ok: false, detail: `env ${this.config.apiKeyEnvVar} unset` };
      return { ok: true, detail: `${this.providerName}:${this.model}` };
    } catch (e) {
      return { ok: false, detail: String(e) };
    }
  }

  /** Merge per-call sampling with config defaults. */
  protected sampling(options: CompletionOptions | undefined): {
    model: string;
    temperature: number;
    maxTokens: number;
    topP: number | undefined;
    stopSequences: string[] | undefined;
  } {
    return {
      model: options?.model ?? this.config.model,
      temperature: options?.temperature ?? this.config.temperature,
      maxTokens: options?.maxTokens ?? this.config.maxTokens,
      topP: options?.topP,
      stopSequences: options?.stopSequences,
    };
  }
}
