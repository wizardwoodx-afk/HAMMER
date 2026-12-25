/** ProviderRouter: fallback, cost routing, residency constraints. */
import { describe, expect, it } from 'vitest';
import { ProviderRouter } from '../../src/infra/model-clients/router.js';
import { FakeModelClient } from '../../src/infra/model-clients/fake.js';
import type { ModelClient, ModelMessage } from '../../src/core/agent/ports.js';

const MSG: ModelMessage[] = [{ role: 'user', content: 'hi' }];

/** Scripted failing client. */
class FlakyClient implements ModelClient {
  readonly id: string;
  readonly model: string;
  constructor(id: string, model: string, private fails: number) {
    this.id = id;
    this.model = model;
  }
  async complete(_messages: ModelMessage[]): Promise<Awaited<ReturnType<ModelClient['complete']>>> {
    if (this.fails > 0) {
      this.fails--;
      throw new Error(`${this.id} overloaded`);
    }
    return {
      text: `from:${this.id}`,
      toolUses: [],
      stopReason: 'end-turn',
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0 },
      model: this.model,
      latencyMs: 1,
    };
  }
  async countTokens(): Promise<number> {
    return 1;
  }
  async health(): Promise<{ ok: boolean; detail?: string }> {
    return { ok: true };
  }
}

describe('ProviderRouter', () => {
  it('falls back through the chain on failure and attributes the client', async () => {
    const a = new FlakyClient('a', 'm-a', 1);
    const b = new FlakyClient('b', 'm-b', 0);
    const router = new ProviderRouter({ clients: [a, b] });
    const res = await router.complete(MSG);
    expect(res.text).toBe('from:b');
    expect(res.clientId).toBe('b');
    expect(router.lastAttempts.map((x) => x.clientId)).toEqual(['a']);
    expect((router.lastAttempts[0]!.error as Error).message).toContain('overloaded');
  });

  it('throws the last error when the whole chain fails', async () => {
    const router = new ProviderRouter({
      clients: [new FlakyClient('a', 'm', 1), new FlakyClient('b', 'm', 1)],
    });
    await expect(router.complete(MSG)).rejects.toThrow('b overloaded');
    expect(router.lastAttempts.length).toBe(2);
  });

  it('cost routing orders cheap models first', async () => {
    const expensive = new FakeModelClient({ id: 'opus', model: 'claude-opus-4-1' });
    const cheap = new FakeModelClient({ id: 'haiku', model: 'claude-haiku-4' });
    const router = new ProviderRouter({ clients: [expensive, cheap], strategy: 'cost' });
    expect(router.describe().map((d) => d.id)).toEqual(['haiku', 'opus']);
    const res = await router.complete(MSG);
    expect(res.clientId).toBe('haiku');
  });

  it('residency routing filters providers by region', async () => {
    const usOnly = new FakeModelClient({ id: 'us', model: 'claude-opus-4-1' });
    const euOk = new FakeModelClient({ id: 'eu', model: 'mistral-large-2411' });
    const router = new ProviderRouter({ clients: [usOnly, euOk] });
    const res = await router.complete(MSG, { routingStrategy: 'residency', residency: 'eu' });
    expect(res.clientId).toBe('eu');
    // an unsatisfiable jurisdiction throws typed error
    await expect(
      router.complete(MSG, { routingStrategy: 'residency', residency: 'mars' }),
    ).rejects.toThrow(/no client satisfies residency/);
  });

  it('honors residency under every strategy, not only the residency one', async () => {
    const usOnly = new FakeModelClient({ id: 'us', model: 'claude-opus-4-1' });
    const euOk = new FakeModelClient({ id: 'eu', model: 'mistral-large-2411' });
    const router = new ProviderRouter({ clients: [usOnly, euOk], strategy: 'cost' });
    // Cost routing would prefer neither here, but residency must still exclude US-only.
    const res = await router.complete(MSG, { residency: 'eu' });
    expect(res.clientId).toBe('eu');
    const costRouter = new ProviderRouter({ clients: [usOnly], strategy: 'cost' });
    await expect(costRouter.complete(MSG, { residency: 'eu' })).rejects.toThrow(/no client satisfies residency/);
  });

  it('exclude skips configured clients', async () => {
    const router = new ProviderRouter({
      clients: [new FlakyClient('a', 'm', 0), new FlakyClient('b', 'm', 0)],
      exclude: ['a'],
    });
    const res = await router.complete(MSG);
    expect(res.clientId).toBe('b');
  });

  it('health-probes all clients', async () => {
    const router = new ProviderRouter({ clients: [new FakeModelClient({ id: 'f1' })] });
    const results = await router.health();
    expect(results).toEqual([{ id: 'f1', ok: true, detail: 'fake client always healthy' }]);
  });
});
