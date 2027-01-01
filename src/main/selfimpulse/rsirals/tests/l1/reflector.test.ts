/**
 * Tests for the PostEpisodeReflector: model-driven self-critique, JSON
 * validation, retries, offline heuristic mode, and record persistence.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { PostEpisodeReflector, heuristicBatch } from '../../src/l1/reflection/reflector.js';
import { MemoryReflectionStore } from '../../src/l1/reflection/store.js';
import { ReflectionFailedError } from '../../src/l1/errors.js';
import { makeEpisode, FakeModelClient, critiqueJson, candidateJson } from './fakes.js';

describe('PostEpisodeReflector', () => {
  let store: MemoryReflectionStore;
  beforeEach(() => {
    store = new MemoryReflectionStore();
  });

  it('parses a valid model critique into a record + batch', async () => {
    const model = new FakeModelClient([
      {
        contains: 'EPISODE TRANSCRIPT',
        text: critiqueJson({
          verdict: 'failure_diagnosed',
          lessons: ['check tool args'],
          candidates: [candidateJson({ origin: 'failure' })],
        }),
      },
    ]);
    const reflector = new PostEpisodeReflector(model as never, store);
    const ep = makeEpisode({ outcome: 'failure', tools: [{ name: 'http', error: '429' }] });
    const { record, batch } = await reflector.reflect(ep, 'failure');
    expect(record.verdict).toBe('failure_diagnosed');
    expect(record.kind).toBe('post_episode');
    expect(record.trigger).toBe('failure');
    expect(record.lessons).toContain('check tool args');
    expect(record.skillCandidates).toEqual(['retry-http-with-backoff']);
    expect(record.blamedSteps).toContain(2);
    expect(record.tokensUsed).toBe(320);
    expect(batch.candidates).toHaveLength(1);
    expect(await store.count()).toBe(1);
    expect((await store.byEpisode(ep.id))[0].id).toBe(record.id);
    expect(model.callCount).toBe(1);
  });

  it('retries on transient model errors then succeeds', async () => {
    const model = new FakeModelClient([{ contains: 'EPISODE', text: critiqueJson() }]);
    model.failNext = 1;
    const reflector = new PostEpisodeReflector(model as never, store);
    const { record } = await reflector.reflect(makeEpisode({}));
    expect(record.verdict).toBe('success_confirmed');
    expect(model.callCount).toBe(2);
  });

  it('throws ReflectionFailedError after exhausting retries on bad JSON', async () => {
    const model = new FakeModelClient([{ contains: 'EPISODE', text: 'no json here at all' }]);
    const reflector = new PostEpisodeReflector(model as never, store);
    await expect(reflector.reflect(makeEpisode({}))).rejects.toBeInstanceOf(ReflectionFailedError);
    expect(model.callCount).toBe(2); // 1 attempt + 1 retry
  });

  it('rejects schema-invalid batches with a typed error', async () => {
    const model = new FakeModelClient([
      { contains: 'EPISODE', text: critiqueJson({ candidates: [{ name: 'Bad Name!', description: 'x' }] }) },
    ]);
    const reflector = new PostEpisodeReflector(model as never, store);
    await expect(reflector.reflect(makeEpisode({}))).rejects.toBeInstanceOf(ReflectionFailedError);
  });

  it('offline mode produces deterministic heuristic critique without model calls', async () => {
    const model = new FakeModelClient();
    const reflector = new PostEpisodeReflector(model as never, store, { offline: true });
    const ep = makeEpisode({ outcome: 'failure', tools: [{ name: 'shell', error: 'exit 1' }] });
    const { record, batch } = await reflector.reflect(ep, 'failure');
    expect(model.callCount).toBe(0);
    expect(batch.candidates[0].name).toBe('validate-shell-args');
    expect(record.critique).toContain('failure_diagnosed');
    expect((await store.count()) === 1).toBe(true);
  });

  it('heuristicBatch proposes success-pattern candidates for successful episodes', () => {
    const ep = makeEpisode({ tools: [{ name: 'read' }, { name: 'write' }] });
    const batch = heuristicBatch(ep);
    expect(batch.verdict).toBe('success_confirmed');
    expect(batch.candidates[0].origin).toBe('success');
    expect(batch.candidates[0].tags).toContain('read');
    expect(batch.lessons.join(' ')).toContain('read -> write');
  });

  it('credit propagation: failure candidates blame evidence steps', async () => {
    const model = new FakeModelClient([
      { contains: 'EPISODE', text: critiqueJson({ candidates: [candidateJson({ origin: 'success', evidenceSteps: [0, 3] })] }) },
    ]);
    const reflector = new PostEpisodeReflector(model as never, store);
    const { record } = await reflector.reflect(makeEpisode({}));
    expect(record.creditedSteps).toEqual([0, 3]);
    expect(record.blamedSteps).toEqual([]);
  });

  it('stores recent records retrievable by kind', async () => {
    const reflector = new PostEpisodeReflector(null, store, { offline: true });
    await reflector.reflect(makeEpisode({}));
    await reflector.reflect(makeEpisode({}));
    expect(await store.count()).toBe(2);
    expect(await store.recent(1)).toHaveLength(1);
    expect(await store.byKind('post_episode', 10)).toHaveLength(2);
  });
});
