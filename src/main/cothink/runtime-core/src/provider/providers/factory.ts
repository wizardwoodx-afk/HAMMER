import type { ModelGatewayConfig } from '../../../../kernel/src/config/config.js';
import { gatewayHasKey } from '../../../../kernel/src/config/config.js';
import type { ModelProvider } from '../model-router.js';
import { OpenAICompatibleProvider } from './openai-compatible.js';
import { AnthropicCompatibleProvider } from './anthropic-compatible.js';

export interface ProviderFactoryReport {
  readonly registered: readonly { readonly id: string; readonly kind: string; readonly remote: boolean; readonly keyed: boolean }[];
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
}

/**
 * Build providers from gateway configs. Always returns at least the local
 * planner when `localPlanner` is supplied (the engine passes one in).
 */
export function buildProviders(
  gateways: readonly ModelGatewayConfig[],
  localPlanner: ModelProvider,
  fetchImpl?: typeof fetch,
): { readonly providers: readonly ModelProvider[]; readonly report: ProviderFactoryReport } {
  const providers: ModelProvider[] = [localPlanner];
  const registeredMut: { id: string; kind: string; remote: boolean; keyed: boolean }[] = [
    { id: localPlanner.id, kind: 'local', remote: false, keyed: true },
  ];
  const skippedMut: { id: string; reason: string }[] = [];

  for (const gateway of gateways) {
    if (gateway.kind === 'local') {
      skippedMut.push({ id: gateway.id, reason: 'local kind is served by the built-in planner' });
      continue;
    }
    if (!gateway.baseUrl) {
      skippedMut.push({ id: gateway.id, reason: 'missing baseUrl' });
      continue;
    }
    if (!gatewayHasKey(gateway)) {
      skippedMut.push({ id: gateway.id, reason: 'no API key supplied — dormant until a key is configured' });
      continue;
    }
    const provider =
      gateway.kind === 'anthropic-compatible'
        ? new AnthropicCompatibleProvider(gateway, fetchImpl)
        : new OpenAICompatibleProvider(gateway, fetchImpl);
    providers.push(provider);
    registeredMut.push({
      id: provider.id,
      kind: gateway.kind,
      remote: provider.remote,
      keyed: provider.hasCredential,
    });
  }

  // Local-first ordering: remotes go last so rankProviders sees them only
  // after the local planner when scores tie.
  providers.sort((a, b) => Number(a.remote) - Number(b.remote));
  const report: ProviderFactoryReport = { registered: registeredMut, skipped: skippedMut };
  return { providers, report };
}
