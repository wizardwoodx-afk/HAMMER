/**
 * Client factory: builds typed provider clients from `ModelClientConfig`
 * entries (core config schema) and assembles a ProviderRouter.
 */
import type { ModelClient } from '../../core/agent/ports.js';
import type { ModelClientConfig } from '../../core/config/index.js';
import { ConfigError } from '../../core/errors/index.js';
import type { MetricsRegistry } from '../../core/metrics/index.js';
import { BaseClientOptions } from './base.js';
import { AnthropicClient } from './anthropic.js';
import { OpenAiStyleClient, MistralClient } from './openai.js';
import { GoogleClient } from './google.js';
import { FakeModelClient } from './fake.js';
import { CostLedger } from './pricing.js';
import { ProviderRouter } from './router.js';

export interface ClientFactoryOptions {
  ledger?: CostLedger;
  metrics?: MetricsRegistry;
  /** 'fake' provider clients are built as FakeModelClient with echo fallback. */
  fetchFn?: typeof fetch;
}

/**
 * Build one client from config. Providers: anthropic | openai | google |
 * mistral | local | fake. The 'local'/'fake' kinds map to FakeModelClient
 * (offline, deterministic) so the rest of the system runs without keys.
 */
export function buildModelClient(
  config: ModelClientConfig,
  factoryOpts: ClientFactoryOptions = {},
): ModelClient {
  const opts: BaseClientOptions = {
    config,
    ledger: factoryOpts.ledger,
    metrics: factoryOpts.metrics,
    fetchFn: factoryOpts.fetchFn,
  };
  switch (config.provider) {
    case 'anthropic':
      return new AnthropicClient(opts);
    case 'openai':
      return new OpenAiStyleClient(opts);
    case 'google':
      return new GoogleClient(opts);
    case 'mistral':
      return new MistralClient(opts);
    case 'local':
      return new FakeModelClient({ id: config.id, model: config.model, ledger: factoryOpts.ledger });
    default: {
      // exhaustive guard: config.provider is a closed enum at runtime
      throw new ConfigError(`unknown model provider '${String((config as { provider: string }).provider)}'`, {
        clientId: config.id,
      });
    }
  }
}

/** Build all clients from a config list; ids must be unique. */
export function buildAllClients(
  configs: ModelClientConfig[],
  factoryOpts: ClientFactoryOptions = {},
): { clients: ModelClient[]; byId: Map<string, ModelClient> } {
  const byId = new Map<string, ModelClient>();
  const clients: ModelClient[] = [];
  for (const c of configs) {
    if (byId.has(c.id)) {
      throw new ConfigError(`duplicate model client id '${c.id}'`, {});
    }
    const client = buildModelClient(c, factoryOpts);
    byId.set(c.id, client);
    clients.push(client);
  }
  return { clients, byId };
}

/** Assemble a router over built clients. */
export function buildRouter(clients: ModelClient[], strategy: 'fallback' | 'cost' | 'residency' = 'fallback'): ProviderRouter {
  return new ProviderRouter({ clients, strategy });
}
