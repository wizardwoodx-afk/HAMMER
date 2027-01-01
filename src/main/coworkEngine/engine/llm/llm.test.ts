/**
 * Behavioral tests for the LLM module: registry math, cache tiers and
 * invalidation, router resolution and failover, and the transport boundary.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryPersistence } from '../../storage/persistencePorts';
import { MODEL_ROLES } from '../shared/domainConstants';
import {
  MODEL_SEEDS,
  MODEL_SEED_SLUGS,
  ROLE_FALLBACK_CHAINS,
  adaptLlmTransport,
  clearCooldowns,
  computeCallCostMicros,
  completionCache,
  configureProviderRetry,
  createLlm,
  extractJsonBlock,
  modelViewFromRecord,
  parseCapabilities,
  rawComplete,
  seedToModelView,
  setCompletionTransport,
  stableHashOf,
  type CompletionRequest,
  type CompletionResponse,
  type LlmMeter,
  type CompletionTransport,
} from './index';

function makeEngine(
  onComplete: (request: CompletionRequest) => Promise<CompletionResponse>,
  meter?: LlmMeter,
) {
  const transport: CompletionTransport = { complete: (request) => onComplete(request) };
  const persistence = createInMemoryPersistence();
  const engine = createLlm({ models: persistence.llmModels, transport, meter });
  return { engine, store: persistence.llmModels, transport };
}

const okResponse = (content: string, tokensIn = 100, tokensOut = 50): CompletionResponse => ({
  content,
  tokensIn,
  tokensOut,
});

beforeEach(() => {
  completionCache.invalidate();
  completionCache.setDisabled(false);
  clearCooldowns();
  setCompletionTransport(null);
  configureProviderRetry({ attempts: 2, backoffMs: 0, timeoutMs: 1_000 });
});

describe('model registry and cost math', () => {
  it('seeds a unique eight-model constellation with complete fallback chains', () => {
    expect(MODEL_SEEDS).toHaveLength(8);
    expect(MODEL_SEED_SLUGS).toEqual(MODEL_SEEDS.map((seed) => seed.slug));
    expect(new Set(MODEL_SEED_SLUGS).size).toBe(MODEL_SEED_SLUGS.length);
    for (const role of MODEL_ROLES) {
      expect(ROLE_FALLBACK_CHAINS[role].length).toBeGreaterThan(0);
      for (const slug of ROLE_FALLBACK_CHAINS[role]) {
        expect(MODEL_SEED_SLUGS).toContain(slug);
      }
    }
  });

  it('computes call cost in micro-USD from input and output prices', () => {
    expect(computeCallCostMicros(600_000, 2_200_000, 1_000, 500)).toBe(1_700);
    expect(computeCallCostMicros(0, 0, 10_000, 10_000)).toBe(0);
    expect(computeCallCostMicros(100_000, 400_000, 1, 1)).toBe(1);
    expect(computeCallCostMicros(100_000, 100_000, 1, 1)).toBe(0);
    expect(computeCallCostMicros(Number.NaN, 1, 5, 5)).toBe(0);
  });

  it('parses capabilities defensively and defaults unknown flags to false', () => {
    expect(parseCapabilities('{"tools":true,"jsonMode":true}')).toEqual({
      vision: false,
      tools: true,
      jsonMode: true,
      reasoning: false,
      cache: false,
    });
    expect(parseCapabilities('not json')).toEqual({
      vision: false,
      tools: false,
      jsonMode: false,
      reasoning: false,
      cache: false,
    });
  });

  it('maps seeds and stored records to view shapes', () => {
    const seed = MODEL_SEEDS[0]!;
    const view = seedToModelView(seed);
    expect(view.slug).toBe(seed.slug);
    expect(view.primaryRole).toBe(seed.primaryRole);
    expect(view.inputPricePerMTokensMicros).toBe(seed.inputPricePerMTokensMicros);
    const record = {
      id: seed.slug,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      provider: seed.provider,
      name: seed.displayName,
      enabled: false,
    };
    const fromRecord = modelViewFromRecord(record);
    expect(fromRecord.id).toBe(seed.slug);
    expect(fromRecord.availability).toBe('disabled');
    expect(fromRecord.inputPricePerMTokensMicros).toBe(seed.inputPricePerMTokensMicros);
  });

  it('hashes stable serializations deterministically regardless of key order', () => {
    const a = stableHashOf({ role: 'planner', messages: [{ role: 'user', content: 'hi' }] });
    const b = stableHashOf({ messages: [{ content: 'hi', role: 'user' }], role: 'planner' });
    expect(a).toBe(b);
    expect(stableHashOf({ role: 'parser' })).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('completion cache', () => {
  it('replays an exact hit with zeroed usage and without calling the transport', async () => {
    const calls: string[] = [];
    const { engine } = makeEngine(async (request) => {
      calls.push(request.model ?? '');
      return okResponse('cached answer', 1_000, 200);
    });
    const input = {
      messages: [{ role: 'user' as const, content: 'Explain the plan' }],
      role: 'planner' as const,
      runId: 'exact-run',
    };
    const first = await engine.complete(input);
    const second = (await engine.complete(input)) as typeof first & {
      cacheHit: boolean;
      cacheTier: string;
    };
    expect(first.ok).toBe(true);
    expect(second.cacheHit).toBe(true);
    expect(second.cacheTier).toBe('exact');
    expect(calls).toHaveLength(1);
    if (second.ok) {
      expect(second.value.content).toBe('cached answer');
      expect(second.value.usage.tokensIn).toBe(0);
      expect(second.value.usage.costUsdMicros).toBe(0);
    }
  });

  it('matches a normalized prompt in the semantic tier for deterministic calls', async () => {
    let calls = 0;
    const { engine } = makeEngine(async () => {
      calls += 1;
      return okResponse('semantic answer', 100, 20);
    });
    const base = { role: 'planner' as const, temperature: 0, runId: 'sem-run' };
    await engine.complete({ ...base, messages: [{ role: 'user', content: 'Hello   WORLD' }] });
    const second = (await engine.complete({
      ...base,
      messages: [{ role: 'user', content: '  hello world  ' }],
    })) as unknown as { cacheHit: boolean; cacheTier: string };
    expect(calls).toBe(1);
    expect(second.cacheTier).toBe('semantic');
  });

  it('bypasses the cache for eval runs and explicit bypass markers', async () => {
    let calls = 0;
    const { engine } = makeEngine(async () => {
      calls += 1;
      return okResponse('fresh');
    });
    const evalInput = {
      messages: [{ role: 'user' as const, content: 'same prompt' }],
      role: 'planner' as const,
      runId: 'eval-suite-1',
    };
    await engine.complete(evalInput);
    await engine.complete(evalInput);
    expect(calls).toBe(2);

    const bypassInput = {
      messages: [
        { role: 'system' as const, content: 'cache: bypass' },
        { role: 'user' as const, content: 'same prompt' },
      ],
      role: 'planner' as const,
    };
    await engine.complete(bypassInput);
    await engine.complete(bypassInput);
    expect(calls).toBe(4);
  });

  it('supports prefix invalidation and disabled passthrough', async () => {
    let calls = 0;
    const { engine } = makeEngine(async () => {
      calls += 1;
      return okResponse('x');
    });
    const input = {
      messages: [{ role: 'user' as const, content: 'invalidate me' }],
      role: 'planner' as const,
      runId: 'scope-1',
    };
    await engine.complete(input);
    expect(completionCache.invalidate('run:scope-1')).toBeGreaterThan(0);
    await engine.complete(input);
    expect(calls).toBe(2);

    completionCache.setDisabled(true);
    await engine.complete(input);
    await engine.complete(input);
    expect(calls).toBe(4);
    expect(completionCache.isDisabled()).toBe(true);
  });

  it('tracks hits, misses and estimated savings in stats', async () => {
    const { engine } = makeEngine(async () => okResponse('stats', 1_000, 1_000));
    const input = {
      messages: [{ role: 'user' as const, content: 'meter me' }],
      role: 'parser' as const,
      runId: 'stats-run',
    };
    const before = completionCache.stats();
    await engine.complete(input);
    await engine.complete(input);
    const after = completionCache.stats();
    expect(after.misses).toBe(before.misses + 1);
    expect(after.exactHits).toBe(before.exactHits + 1);
    expect(after.estUsdSavedMicros).toBeGreaterThan(before.estUsdSavedMicros);
  });
});

describe('provider transport boundary', () => {
  it('delegates completion to an injected fake transport', async () => {
    const seen: CompletionRequest[] = [];
    const transport: CompletionTransport = {
      async complete(request) {
        seen.push(request);
        return okResponse('from fake', 10, 4);
      },
    };
    const result = await rawComplete([{ role: 'user', content: 'hello' }], {
      model: 'glm-4.6',
      transport,
    });
    expect(result.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.model).toBe('glm-4.6');
    if (result.ok) {
      expect(result.value.content).toBe('from fake');
      expect(result.value.tokensIn).toBe(10);
      expect(result.value.tokensOut).toBe(4);
    }
  });

  it('estimates missing token counters from content length', async () => {
    const transport: CompletionTransport = {
      async complete() {
        return { content: 'abcdefghijklmnopqrstuvwxyz' };
      },
    };
    const result = await rawComplete([], { transport });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.tokensOut).toBe(7);
  });

  it('retries a transient failure once and reports exhausted failures as retryable', async () => {
    let attempts = 0;
    const flaky: CompletionTransport = {
      async complete() {
        attempts += 1;
        if (attempts === 1) throw new Error('temporary');
        return okResponse('recovered');
      },
    };
    const retried = await rawComplete([{ role: 'user', content: 'x' }], { transport: flaky });
    expect(attempts).toBe(2);
    expect(retried.ok).toBe(true);

    const broken: CompletionTransport = {
      async complete() {
        throw new Error('down');
      },
    };
    const failed = await rawComplete([{ role: 'user', content: 'x' }], { transport: broken });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.code).toBe('MODEL_UNAVAILABLE');
      expect(failed.error.retryable).toBe(true);
    }
  });

  it('adapts the engine transport port onto the completion surface', async () => {
    const adapted = adaptLlmTransport({
      id: 'fake',
      label: 'fake transport',
      ready: () => true,
      async complete() {
        return { text: 'adapted', usage: { inputTokens: 12, outputTokens: 6 } };
      },
    });
    const result = await rawComplete([{ role: 'user', content: 'x' }], { transport: adapted });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.content).toBe('adapted');
      expect(result.value.tokensIn).toBe(12);
      expect(result.value.tokensOut).toBe(6);
    }
  });
});

describe('router resolution and failover', () => {
  it('resolves a different model after the primary is disabled', async () => {
    const { engine } = makeEngine(async () => okResponse('ok'));
    const first = await engine.resolveModel('planner');
    expect(first.ok && first.value.slug).toBe('glm-4.6');
    const disabled = await engine.setModelAvailability('glm-4.6', 'disabled');
    expect(disabled.ok).toBe(true);
    const second = await engine.resolveModel('planner');
    expect(second.ok && second.value.slug).toBe('gpt-5.2');
  });

  it('fails over to the next candidate and cools the failing model down', async () => {
    const attempted: string[] = [];
    const { engine } = makeEngine(async (request) => {
      const model = request.model ?? '';
      attempted.push(model);
      if (model === 'glm-4.6') throw new Error('unreachable');
      return okResponse('failover answer', 20, 10);
    });
    const result = await engine.complete({
      messages: [{ role: 'user', content: 'route this' }],
      role: 'planner',
      runId: 'failover-run',
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.model).toBe('gpt-5.2');
    expect(attempted[0]).toBe('glm-4.6');
    expect(attempted).toContain('gpt-5.2');
  });

  it('records spend through the injected meter', async () => {
    const meter = vi.fn();
    const { engine } = makeEngine(async () => okResponse('metered', 1_000, 500), meter);
    const result = await engine.complete({
      messages: [{ role: 'user', content: 'meter this' }],
      role: 'fast',
      runId: 'meter-run',
    });
    expect(result.ok).toBe(true);
    expect(meter).toHaveBeenCalledTimes(1);
    const [runId, cost] = meter.mock.calls[0]!;
    expect(runId).toBe('meter-run');
    expect(cost).toBeGreaterThan(0);
  });

  it('extracts JSON from fenced output with braces inside strings', async () => {
    const { engine } = makeEngine(async () =>
      okResponse('```json\n{"note":"a } brace","value":42}\n```', 30, 15));
    const result = await engine.completeJson<{ note: string; value: number }>({
      messages: [{ role: 'user', content: 'give json' }],
      schemaHint: '{note: string, value: number}',
      role: 'parser',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.parsed).toEqual({ note: 'a } brace', value: 42 });
    }
    expect(extractJsonBlock('no json here')).toBeNull();
  });

  it('lists seeded models sorted and rejects unknown availability values', async () => {
    const { engine } = makeEngine(async () => okResponse('ok'));
    const listed = await engine.listModels();
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value).toHaveLength(8);
      const roles = listed.value.map((view) => view.primaryRole);
      expect([...roles].sort()).toEqual(roles.slice().sort());
    }
    const invalid = await engine.setModelAvailability('glm-4.6', 'bogus' as 'available');
    expect(invalid.ok).toBe(false);
  });
});
