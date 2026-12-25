/**
 * Tests for the hybrid SkillRetriever: embedding+BM25 fusion, eligibility
 * filters, lexical-only fallback, MMR diversification.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillRegistry } from '../../src/l1/skill-library/registry.js';
import { MemorySkillStore } from '../../src/l1/skill-library/store.js';
import { SkillRetriever, diversify } from '../../src/l1/skill-library/retrieval.js';
import { RetrievalFailedError } from '../../src/l1/errors.js';
import { SkillCandidateSchema } from '../../src/l1/schemas/reflection.js';
import { candidateJson, FakeEmbeddingProvider } from './fakes.js';

async function seedSkill(registry: SkillRegistry, overrides: Record<string, unknown>) {
  const parsed = SkillCandidateSchema.safeParse(candidateJson(overrides));
  const entry = await registry.createFromCandidate(parsed.data!, ['ep_1']);
  await registry.setStatus(entry.id, 'active');
  return entry;
}

describe('SkillRetriever', () => {
  let registry: SkillRegistry;
  let embeddings: FakeEmbeddingProvider;

  beforeEach(async () => {
    embeddings = new FakeEmbeddingProvider();
    registry = new SkillRegistry(new MemorySkillStore(), embeddings as never);
    await seedSkill(registry, { name: 'retry-http-with-backoff' });
    await seedSkill(registry, { name: 'parse-html-tables' });
    await seedSkill(registry, {
      name: 'deprecated-old-skill',
    }).then(async (e) => registry.setStatus(e.id, 'deprecated', 'x'));
  });

  it('retrieves relevant skills with fused scores', async () => {
    const retriever = new SkillRetriever(registry, embeddings as never);
    const matches = await retriever.retrieve({ text: 'HTTP request fails with 429', limit: 3 });
    expect(matches.length).toBeGreaterThan(0);
    expect(matches[0].skillId).not.toBe(matches[1]?.skillId ?? '');
    const top = await registry.find(matches[0].skillId);
    expect(top!.metadata.name).toBe('retry-http-with-backoff');
    expect(matches[0].score).toBeGreaterThanOrEqual(0);
    expect(matches[0].score).toBeLessThanOrEqual(1);
  });

  it('excludes deprecated skills by default and includes them on request', async () => {
    const retriever = new SkillRetriever(registry, embeddings as never);
    const q = { text: 'retry http backoff parse tables', limit: 10 };
    const strict = await retriever.retrieve(q);
    const ids = new Set(strict.map((m) => m.skillId));
    const deprecated = [...(await registry.list())].find((e) => e.metadata.name === 'deprecated-old-skill')!;
    expect(ids.has(deprecated.id)).toBe(false);
    const loose = await retriever.retrieve({ ...q, includeDeprecated: true });
    expect(new Set(loose.map((m) => m.skillId)).has(deprecated.id)).toBe(true);
  });

  it('filters by task type', async () => {
    const retriever = new SkillRetriever(registry, embeddings as never);
    const matches = await retriever.retrieve({
      text: 'parse html',
      taskType: 'web-scrape',
      limit: 5,
    });
    for (const m of matches) {
      const e = await registry.find(m.skillId);
      expect(e!.metadata.taskType === undefined || e!.metadata.taskType === 'web-scrape').toBe(true);
    }
  });

  it('enforces minSuccessRate floor for active skills', async () => {
    const target = (await registry.byName('retry-http-with-backoff'))!;
    const updated = {
      ...target,
      usage: { ...target.usage, applications: 8, successes: 0, failures: 8, decayedSuccessRate: 0.1 },
    };
    await registry.put(updated);
    const retriever = new SkillRetriever(registry, embeddings as never);
    const matches = await retriever.retrieve({ text: 'http retry', limit: 10, minSuccessRate: 0.5 });
    expect(new Set(matches.map((m) => m.skillId)).has(target.id)).toBe(false);
  });

  it('falls back to lexical-only retrieval when embeddings fail repeatedly', async () => {
    embeddings.failNext = 99;
    const retriever = new SkillRetriever(registry, embeddings as never, { maxEmbeddingFailures: 2 });
    const m1 = await retriever.retrieve({ text: 'http 429 retry', limit: 3 });
    expect(m1.length).toBeGreaterThan(0);
    expect(retriever.isLexicalOnly).toBe(true);
    const lexical = await retriever.retrieveLexical({ text: 'http 429 retry', limit: 3 });
    expect(lexical.every((m) => m.semanticScore === 0)).toBe(true);
    expect(() => retriever.requireSemantic()).toThrow(RetrievalFailedError);
  });

  it('retrieves meta skills only when explicitly requested', async () => {
    await registry.createManual(
      {
        name: 'meta-filter-skill',
        description: 'Filters low-quality candidates during save.',
        trigger: 'When running save policy',
        tags: ['meta'],
        isMeta: true,
        metaOperation: 'filter',
        subskillIds: [],
        mergedFrom: [],
      },
      '# Meta\nFilter candidates.',
    );
    const retriever = new SkillRetriever(registry, embeddings as never);
    const plain = await retriever.retrieve({ text: 'filter candidates save policy', limit: 10 });
    const withMeta = await retriever.retrieve({ text: 'filter candidates save policy', limit: 10, includeMeta: true });
    const metaId = (await registry.byName('meta-filter-skill'))!.id;
    expect(new Set(plain.map((m) => m.skillId)).has(metaId)).toBe(false);
    expect(new Set(withMeta.map((m) => m.skillId)).has(metaId)).toBe(true);
  });
});

describe('diversify (MMR)', () => {
  function mk(name: string, score: number) {
    const entry = {
      metadata: { name, tags: name.split('-') },
    } as never;
    return { match: { skillId: name, score, semanticScore: score, lexicalScore: 0, version: 1 }, entry };
  }

  it('keeps top scorer then picks diverse items', () => {
    const items = [mk('retry-http-backoff', 0.9), mk('retry-http-backoff-2', 0.85), mk('parse-html-tables', 0.7)];
    const picked = diversify(items, 0.7, 2);
    expect(picked[0].entry.metadata.name).toBe('retry-http-backoff');
    expect(picked[1].entry.metadata.name).toBe('parse-html-tables');
  });

  it('respects the limit', () => {
    const items = [mk('a-b-c', 0.9), mk('d-e-f', 0.8), mk('g-h-i', 0.7)];
    expect(diversify(items, 1, 2)).toHaveLength(2);
  });
});
