import { clamp, engineError, err, ErrorCode, ok, type Result } from '../../../kernel/src/foundation.js';

/** Capability tags the router can select on. */
export const ModelCapability = {
  Fast: 'fast',
  Deep: 'deep',
  Vision: 'vision',
  Audio: 'audio',
  LongContext: 'long_context',
  Cheap: 'cheap',
} as const;

export type ModelCapabilityValue = (typeof ModelCapability)[keyof typeof ModelCapability];

/** A chat message in provider-neutral form. */
export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

/** A completion request. */
export interface CompletionRequest {
  readonly messages: readonly ChatMessage[];
  readonly capabilities?: readonly ModelCapabilityValue[];
  /** 0..1 sampling temperature hint. */
  readonly temperature?: number;
  /** Max tokens the response may consume. */
  readonly maxTokens?: number;
}

/** A completion response. */
export interface CompletionResponse {
  readonly text: string;
  readonly providerId: string;
  /** Tokens reported (or estimated) for the request. */
  readonly requestTokens: number;
  readonly responseTokens: number;
  readonly latencyMs: number;
  /** True when served by a fallback provider rather than the preferred one. */
  readonly viaFallback: boolean;
}

/** A provider binding. */
export interface ModelProvider {
  readonly id: string;
  readonly capabilities: readonly ModelCapabilityValue[];
  /** Relative cost per 1k tokens (used for budget steering). */
  readonly costPerKiloToken: number;
  /** Mean latency expectation in ms. */
  readonly expectedLatencyMs: number;
  /** Whether this provider can leave the machine (local-first guard). */
  readonly remote: boolean;
  complete(request: CompletionRequest): Promise<Result<string>>;
}

/** Router configuration. */
export interface RouterOptions {
  /** Reject remote providers entirely when true. */
  readonly localOnly: boolean;
  /** Soft budget per hour in abstract cost units. */
  readonly hourlyCostBudget: number;
}

const DEFAULT_ROUTER_OPTIONS: RouterOptions = {
  localOnly: true,
  hourlyCostBudget: 500,
};

/** Provider health tracked by the router. */
interface ProviderHealth {
  consecutiveFailures: number;
  totalCalls: number;
  totalFailures: number;
  windowCost: number;
  cooldownUntil: number;
}

/**
 * ModelRouter: capability-based selection with deterministic fallback.
 */
export class ModelRouter {
  private readonly providers = new Map<string, ModelProvider>();
  private readonly health = new Map<string, ProviderHealth>();
  private readonly options: RouterOptions;
  private readonly windowOpenedAt = Date.now();

  constructor(options?: Partial<RouterOptions>) {
    this.options = { ...DEFAULT_ROUTER_OPTIONS, ...options };
  }

  /** Register a provider. */
  register(provider: ModelProvider): void {
    this.providers.set(provider.id, provider);
    this.health.set(provider.id, {
      consecutiveFailures: 0,
      totalCalls: 0,
      totalFailures: 0,
      windowCost: 0,
      cooldownUntil: 0,
    });
  }

  /** List registered provider ids. */
  providerIds(): readonly string[] {
    return [...this.providers.keys()];
  }

  /** Primary completion entrypoint. */
  async complete(request: CompletionRequest): Promise<Result<CompletionResponse>> {
    const ranked = this.rankProviders(request.capabilities ?? []);
    if (ranked.length === 0) {
      return err(
        engineError('router', ErrorCode.Unavailable, 'no provider satisfies the request'),
      );
    }

    let lastError: string = 'unavailable';
    for (let i = 0; i < ranked.length; i++) {
      const provider = ranked[i];
      const providerHealth = this.health.get(provider.id);
      if (!providerHealth) continue;
      if (provider.remote && this.options.localOnly) {
        lastError = `provider "${provider.id}" is remote and localOnly is set`;
        continue;
      }
      if (Date.now() < providerHealth.cooldownUntil) {
        lastError = `provider "${provider.id}" is in cooldown`;
        continue;
      }

      const startedAt = Date.now();
      providerHealth.totalCalls++;
      const result = await provider.complete(request);
      const latencyMs = Date.now() - startedAt;

      if (result.ok) {
        providerHealth.consecutiveFailures = 0;
        const responseTokens = Math.ceil(result.value.length / 4);
        providerHealth.windowCost += (responseTokens / 1000) * provider.costPerKiloToken;
        return ok({
          text: result.value,
          providerId: provider.id,
          requestTokens: estimateRequestTokens(request),
          responseTokens,
          latencyMs,
          viaFallback: i > 0,
        });
      }

      providerHealth.consecutiveFailures++;
      providerHealth.totalFailures++;
      if (providerHealth.consecutiveFailures >= 3) {
        providerHealth.cooldownUntil = Date.now() + 60_000;
        providerHealth.consecutiveFailures = 0;
      }
      lastError = result.error.message;
    }

    return err(engineError('router', ErrorCode.Unavailable, `all providers failed; last: ${lastError}`));
  }

  /** Rank providers for a capability set: capable first, then cheap, then fast. */
  private rankProviders(capabilities: readonly ModelCapabilityValue[]): readonly ModelProvider[] {
    const now = Date.now();
    const candidates: { provider: ModelProvider; score: number }[] = [];
    for (const provider of this.providers.values()) {
      const providerHealth = this.health.get(provider.id);
      if (!providerHealth) continue;
      if (provider.remote && this.options.localOnly) continue;
      if (now < providerHealth.cooldownUntil) continue;

      const capable = capabilities.every((cap) => provider.capabilities.includes(cap));
      if (!capable) continue;

      const healthPenalty = clamp(providerHealth.consecutiveFailures * 10, 0, 50);
      const budgetPenalty = this.windowBudgetExceeded()
        ? provider.costPerKiloToken * 2
        : provider.costPerKiloToken;
      const score =
        100 -
        budgetPenalty -
        provider.expectedLatencyMs / 1000 -
        healthPenalty;
      candidates.push({ provider, score });
    }
    return candidates
      .sort((a, b) => b.score - a.score)
      .map((c) => c.provider);
  }

  /** True when the rolling hourly cost budget is exhausted. */
  private windowBudgetExceeded(): boolean {
    if (Date.now() - this.windowOpenedAt > 3_600_000) return false;
    let cost = 0;
    for (const h of this.health.values()) cost += h.windowCost;
    return cost > this.options.hourlyCostBudget;
  }

  /** Health snapshot for dashboards. */
  snapshot(): Record<string, { calls: number; failures: number; cooldown: boolean }> {
    const out: Record<string, { calls: number; failures: number; cooldown: boolean }> = {};
    for (const [id, h] of this.health) {
      out[id] = {
        calls: h.totalCalls,
        failures: h.totalFailures,
        cooldown: Date.now() < h.cooldownUntil,
      };
    }
    return out;
  }
}

/** Estimate request tokens from messages. */
function estimateRequestTokens(request: CompletionRequest): number {
  let chars = 0;
  for (const message of request.messages) {
    chars += message.content.length;
  }
  return Math.ceil(chars / 4);
}

/**
 * A deterministic echo provider used in verification and local-only
 * deployments without a model backend. It never pretends to be intelligent;
 * it formats the request back so downstream logic paths are exercised.
 */
export class EchoProvider implements ModelProvider {
  readonly id: string;
  readonly capabilities: readonly ModelCapabilityValue[];
  readonly costPerKiloToken = 0;
  readonly expectedLatencyMs = 1;
  readonly remote = false;

  constructor(id = 'echo') {
    this.id = id;
    this.capabilities = [
      ModelCapability.Fast,
      ModelCapability.Cheap,
      ModelCapability.LongContext,
    ];
  }

  async complete(request: CompletionRequest): Promise<Result<string>> {
    const last = request.messages[request.messages.length - 1];
    return ok(`[echo:${this.id}] ${last?.content ?? ''}`);
  }
}
