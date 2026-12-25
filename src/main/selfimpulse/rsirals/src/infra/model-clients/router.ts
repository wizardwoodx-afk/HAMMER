/**
 * Provider router: routes completion requests across configured clients.
 * Strategies:
 *  - fallback chain (ordered, first success wins; failure moves to next)
 *  - cost routing (cheapest healthy client first)
 *  - data-residency constraint routing (provider regions must include the
 *    requested jurisdiction, e.g. 'eu').
 */
import type { CompletionOptions, CompletionResult, ModelClient, ModelMessage } from '../../core/agent/ports.js';
import { ModelClientError } from '../../core/errors/index.js';
import { PRICING, completionCost } from './pricing.js';

export type RoutingStrategy = 'fallback' | 'cost' | 'residency';

export interface RouterOptions {
  /** Clients in priority order. */
  clients: ModelClient[];
  /** Provider region table (default: from PRICING). */
  regions?: Record<string, string[]>;
  /** Default strategy when options.routingStrategy is absent. */
  strategy?: RoutingStrategy;
  /** Client ids to exclude (e.g. circuit-broken). */
  exclude?: string[];
}

export interface RoutingOptions extends CompletionOptions {
  /** Per-request strategy override. */
  routingStrategy?: RoutingStrategy;
  /** Required residency jurisdiction, e.g. 'eu'. */
  residency?: string;
}

/** Result with which client served the call. */
export interface RoutedResult extends CompletionResult {
  clientId: string;
}

/** A routing attempt failure. */
export interface RouteAttempt {
  clientId: string;
  error: unknown;
  at: number;
}

/** Provider attribution: infer provider from providerName, else from the model id. */
function providerOf(client: ModelClient): string {
  const withProvider = client as { providerName?: string };
  if (typeof withProvider.providerName === 'string' && withProvider.providerName !== 'base') {
    return withProvider.providerName;
  }
  return providerFromModel(client.model);
}

/** Infer provider family from a model id prefix. */
function providerFromModel(model: string): string {
  if (model.startsWith('claude')) return 'anthropic';
  if (model.startsWith('gpt') || model.startsWith('o') || model.startsWith('text-embedding-3')) return 'openai';
  if (model.startsWith('gemini')) return 'google';
  if (model.startsWith('mistral')) return 'mistral';
  return 'unknown';
}

export class ProviderRouter {
  private readonly clients: ModelClient[];
  private readonly regions: Record<string, string[]>;
  private readonly strategy: RoutingStrategy;
  private readonly excluded = new Set<string>();
  /** Last routing attempts (for diagnostics/tests). */
  readonly lastAttempts: RouteAttempt[] = [];

  constructor(opts: RouterOptions) {
    this.clients = opts.clients;
    if (this.clients.length === 0) {
      throw new ModelClientError('ProviderRouter requires at least one client', { retryable: false });
    }
    this.regions = opts.regions ?? defaultRegions();
    this.strategy = opts.strategy ?? 'fallback';
    for (const id of opts.exclude ?? []) this.excluded.add(id);
  }

  /** Chain ordered per strategy. */
  private chain(options: RoutingOptions): ModelClient[] {
    const strategy = options.routingStrategy ?? this.strategy;
    const eligible = this.clients.filter((c) => !this.excluded.has(c.id));
    // Residency is a hard data-sovereignty constraint: when the caller asks
    // for a jurisdiction it applies regardless of which strategy orders the
    // chain (cost routing must never pick a provider outside the region).
    let candidates = eligible;
    if (options.residency) {
      candidates = eligible.filter((c) => this.regionsAllowForClient(c, options.residency!));
      if (candidates.length === 0) {
        throw new ModelClientError(
          `no client satisfies residency '${options.residency}'`,
          { details: { residency: options.residency, providers: eligible.map(providerOf) }, retryable: false },
        );
      }
    }
    if (strategy === 'cost') {
      return [...candidates].sort((a, b) => this.estimatedCost(a) - this.estimatedCost(b));
    }
    return candidates;
  }

  private regionsAllowForClient(client: ModelClient, residency: string): boolean {
    // 1. the client's own model lists the region; 2. any model of its provider does
    const own = this.regions[client.model];
    if (own?.includes(residency)) return true;
    return this.regionsAllow(providerOf(client), residency);
  }

  private regionsAllow(provider: string, residency: string): boolean {
    // A provider is allowed when ANY of its models lists the region.
    for (const [model, regions] of Object.entries(this.regions)) {
      void model;
      if (regions.includes(residency)) {
        if (providerMatchesModel(provider, model)) return true;
      }
    }
    return false;
  }

  private estimatedCost(client: ModelClient): number {
    const model = client.model;
    const usage = { inputTokens: 4000, outputTokens: 1000, cacheReadTokens: 0 };
    return completionCost(model, usage);
  }

  /**
   * Route a completion: try the chain in order; fail over on thrown errors.
   * Records attempts on `lastAttempts`.
   */
  async complete(messages: ModelMessage[], options?: RoutingOptions): Promise<RoutedResult> {
    const chain = this.chain(options ?? {});
    const attempts: RouteAttempt[] = [];
    let lastError: unknown;
    for (const client of chain) {
      try {
        const res = await client.complete(messages, options);
        this.lastAttempts.length = 0;
        this.lastAttempts.push(...attempts);
        return { ...res, clientId: client.id };
      } catch (e) {
        attempts.push({ clientId: client.id, error: e, at: Date.now() });
        lastError = e;
      }
    }
    this.lastAttempts.length = 0;
    this.lastAttempts.push(...attempts);
    throw lastError instanceof Error
      ? lastError
      : new ModelClientError('all routed clients failed', { details: { attempts: attempts.length }, retryable: false });
  }

  /** Metadata for diagnostics: strategy-ordered chain + per-client cost estimates. */
  describe(): Array<{ id: string; provider: string; model: string; estCostUsd: number }> {
    return this.chain({}).map((c) => ({
      id: c.id,
      provider: providerOf(c),
      model: c.model,
      estCostUsd: Number(this.estimatedCost(c).toFixed(6)),
    }));
  }

  /** Health-probe all clients concurrently. */
  async health(): Promise<Array<{ id: string; ok: boolean; detail?: string }>> {
    return Promise.all(
      this.clients.map(async (c) => ({ id: c.id, ...(await c.health()) })),
    );
  }
}

/** Build the default model→regions table from the pricing registry. */
function defaultRegions(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [model, p] of Object.entries(PRICING)) {
    if (p.regions) out[model] = p.regions;
  }
  return out;
}

function providerMatchesModel(provider: string, model: string): boolean {
  if (model.startsWith('claude')) return provider === 'anthropic';
  if (model.startsWith('gpt') || model.startsWith('o') || model.startsWith('text-embedding-3')) return provider === 'openai';
  if (model.startsWith('gemini')) return provider === 'google';
  if (model.startsWith('mistral')) return provider === 'mistral';
  return false;
}

/** Expose the pricing table for residency configuration convenience. */
export const providerPricingTable = PRICING;
