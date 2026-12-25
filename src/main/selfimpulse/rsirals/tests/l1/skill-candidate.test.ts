/**
 * Tests for the SkillCandidateExtractor: validation, dedupe cascade
 * (name → digest → embedding → lexical), evidence-merge mode, grouping.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillCandidateExtractor, groupByTaskType } from '../../src/l1/reflection/skill-candidate.js';
import { SkillCandidateInvalidError } from '../../src/l1/errors.js';
import { SkillCandidateSchema, type SkillCandidate } from '../../src/l1/schemas/reflection.js';
import { makeEpisode, FakeEmbeddingProvider, candidateJson } from './fakes.js';
import { MemorySkillStore } from '../../src/l1/skill-library/store.js';
import { SkillRegistry } from '../../src/l1/skill-library/registry.js';

function candidate(overrides: Record<string, unknown> = {}): SkillCandidate {
  const parsed = SkillCandidateSchema.safeParse(candidateJson(overrides));
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

describe('SkillCandidateExtractor', () => {
  let extractor: SkillCandidateExtractor;
  let registry: SkillRegistry;
  let embeddings: FakeEmbeddingProvider;

  beforeEach(async () => {
    embeddings = new FakeEmbeddingProvider();
    registry = new SkillRegistry(new MemorySkillStore(), embeddings as never);
    extractor = new SkillCandidateExtractor(embeddings as never);
  });

  it('accepts a fresh candidate as new', async () => {
    const ep = makeEpisode({});
    const proposals = await extractor.extract([candidate()], ep, []);
    expect(proposals).toHaveLength(1);
    expect(proposals[0].dedupe).toBe('new');
    expect(proposals[0].digest).toHaveLength(12);
    expect(proposals[0].sourceEpisodes).toEqual([ep.id]);
  });

  it('dedupes by exact name against the existing library', async () => {
    const c = candidate();
    const created = await registry.createFromCandidate(c, ['ep_1']);
    const proposals = await extractor.extract([candidate()], makeEpisode({}), await registry.list());
    expect(proposals[0].dedupe).toBe('duplicate_dropped');
    expect(proposals[0].matchedSkillId).toBe(created.id);
  });

  it('dedupes semantically identical candidates via embeddings', async () => {
    const first = candidate();
    await registry.createFromCandidate(first, ['ep_1']);
    // same trigger+procedure, different name; relaxed threshold for the fake embeddings
    const loose = new SkillCandidateExtractor(embeddings as never, { embeddingThreshold: 0.5 });
    const clone = candidate({ name: 'retry-http-backoff-v2' });
    const proposals = await loose.extract([clone], makeEpisode({}), await registry.list());
    expect(proposals[0].dedupe).toBe('duplicate_dropped');
    expect(proposals[0].matchedSkillId).toBeDefined();
  });

  it('dedupes via lexical Jaccard when embeddings fail', async () => {
    embeddings.failNext = 99;
    const first = candidate();
    await registry.createFromCandidate(first, ['ep_1']);
    const clone = candidate({ name: 'retry-http-backoff-v3' });
    const proposals = await extractor.extract([clone], makeEpisode({}), await registry.list());
    expect(['duplicate_dropped', 'evidence_merged']).toContain(proposals[0].dedupe);
    expect(proposals[0].matchedSkillId).toBeDefined();
  });

  it('supports evidence-merge mode instead of dropping', async () => {
    const first = candidate();
    await registry.createFromCandidate(first, ['ep_1']);
    const merging = new SkillCandidateExtractor(embeddings as never, { onDuplicate: 'mergeEvidence' });
    const clone = candidate({ name: 'retry-http-backoff-v4' });
    const proposals = await merging.extract([clone], makeEpisode({}), await registry.list());
    expect(proposals[0].dedupe).toBe('evidence_merged');
  });

  it('session dedupe drops repeated identical candidates', async () => {
    const ep = makeEpisode({});
    const c = candidate({ name: 'brand-new-skill' });
    const first = await extractor.extract([c], ep, []);
    expect(first[0].dedupe).toBe('new');
    const second = await extractor.extract([candidate({ name: 'brand-new-skill-2' })], ep, []);
    // identical trigger+procedure digest → session-level duplicate
    expect(second[0].dedupe).toBe('duplicate_dropped');
  });

  it('throws SkillCandidateInvalidError for invalid candidates', async () => {
    const bad = candidateJson({ name: 'NOT KEBAB' });
    await expect(extractor.extract([bad as SkillCandidate], makeEpisode({}), [])).rejects.toBeInstanceOf(
      SkillCandidateInvalidError,
    );
  });

  it('respects abort signals', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(extractor.extract([candidate()], makeEpisode({}), [], ac.signal)).rejects.toThrow();
  });

  it('groupByTaskType buckets proposals', () => {
    const a = { candidate: candidate({ taskType: 'code-gen' }), sourceEpisodes: ['1'] };
    const b = { candidate: candidate({ taskType: 'web' }), sourceEpisodes: ['2'] };
    const c = { candidate: candidate({ taskType: 'code-gen' }), sourceEpisodes: ['3'] };
    const map = groupByTaskType([a, b, c]);
    expect(map.get('code-gen')).toHaveLength(2);
    expect(map.get('web')).toHaveLength(1);
  });

  it('resetSession clears session-level dedupe memory', async () => {
    const ep = makeEpisode({});
    await extractor.extract([candidate({ name: 'sess-dedupe-a' })], ep, []);
    extractor.resetSession();
    const again = await extractor.extract([candidate({ name: 'sess-dedupe-b' })], ep, []);
    expect(again[0].dedupe).toBe('new');
  });
});
