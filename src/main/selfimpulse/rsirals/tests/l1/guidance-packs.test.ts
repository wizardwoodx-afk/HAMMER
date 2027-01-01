/**
 * Tests for the GuidancePackBuilder (EDGE retrieval-to-guidance) and pack
 * rendering: skills + experiences + memories fused into prompt prefixes.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillRegistry } from '../../src/l1/skill-library/registry.js';
import { MemorySkillStore } from '../../src/l1/skill-library/store.js';
import { SkillRetriever } from '../../src/l1/skill-library/retrieval.js';
import { ExperienceReplayBuffer } from '../../src/l1/memory/replay.js';
import { LongTermMemory } from '../../src/l1/memory/longterm.js';
import { MemoryReplayStore, MemoryLongTermStore } from '../../src/l1/memory/store.js';
import { GuidancePackBuilder, isUsablePack, normalizePackScores, tokensOf } from '../../src/l1/memory/guidance.js';
import { SkillCandidateSchema } from '../../src/l1/schemas/reflection.js';
import { candidateJson, makeEpisode, FakeEmbeddingProvider } from './fakes.js';

describe('GuidancePackBuilder', () => {
  let registry: SkillRegistry;
  let replay: ExperienceReplayBuffer;
  let ltm: LongTermMemory;
  let builder: GuidancePackBuilder;

  beforeEach(async () => {
    const embeddings = new FakeEmbeddingProvider();
    registry = new SkillRegistry(new MemorySkillStore(), embeddings as never);
    const parsed = SkillCandidateSchema.safeParse(candidateJson({ name: 'retry-http-with-backoff' }));
    const entry = await registry.createFromCandidate(parsed.data!, ['ep_1']);
    await registry.setStatus(entry.id, 'active');
    replay = new ExperienceReplayBuffer(new MemoryReplayStore());
    await replay.push(makeEpisode({ outcome: 'failure', reward: 0, tools: [{ name: 'http', error: '429' }] }));
    ltm = new LongTermMemory(new MemoryLongTermStore());
    await ltm.write({ kind: 'lesson', content: 'HTTP 429 requires exponential backoff before retrying' });
    builder = new GuidancePackBuilder(
      new SkillRetriever(registry, embeddings as never),
      registry,
      replay,
      ltm,
    );
  });

  it('builds a pack combining skills, experiences and memories', async () => {
    const pack = await builder.build('HTTP request failing with 429 rate limit');
    expect(pack.skills.length).toBeGreaterThan(0);
    expect(pack.skills[0].name).toBe('retry-http-with-backoff');
    expect(pack.experiences.length).toBeGreaterThan(0);
    expect(pack.memories.length).toBeGreaterThan(0);
    expect(pack.estimatedTokens).toBeGreaterThan(0);
    expect(pack.id).toMatch(/^gp_/);
    expect(isUsablePack(pack)).toBe(true);
  });

  it('renders a prompt prefix within the token budget', async () => {
    const { pack, promptPrefix } = await builder.buildAndRender('HTTP 429 rate limited retry');
    expect(promptPrefix).toContain('## Applicable skills');
    expect(promptPrefix).toContain('retry-http-with-backoff');
    expect(promptPrefix).toContain('## Relevant knowledge');
    expect(promptPrefix).toContain('## Relevant past experience');
    expect(tokensOf(promptPrefix)).toBeLessThanOrEqual(3000);
    expect(pack.skills[0].bodyExcerpt).toContain('Detect 429');
  });

  it('includes instructive failure experiences with lessons', async () => {
    const { pack, promptPrefix } = await builder.buildAndRender('http retry');
    expect(pack.experiences.some((e) => e.outcome === 'failure')).toBe(true);
    expect(promptPrefix).toContain('[failure]');
  });

  it('excludes failures when includeFailures=false', async () => {
    const strict = new GuidancePackBuilder(
      new SkillRetriever(registry),
      registry,
      replay,
      ltm,
      { includeFailures: false },
    );
    const pack = await strict.build('http retry');
    expect(pack.experiences.every((e) => e.outcome !== 'failure')).toBe(true);
  });

  it('produces an empty-but-valid pack on unrelated queries', async () => {
    const pack = await builder.build('quantum chromodynamics lattice simulation');
    expect(pack.skills).toHaveLength(0);
    expect(isUsablePack(pack)).toBe(false);
  });

  it('works with all subsystems disabled', async () => {
    const bare = new GuidancePackBuilder(new SkillRetriever(new SkillRegistry(new MemorySkillStore())), new SkillRegistry(new MemorySkillStore()), null, null);
    const pack = await bare.build('anything');
    expect(pack.skills).toEqual([]);
    expect(pack.experiences).toEqual([]);
    expect(pack.memories).toEqual([]);
  });

  it('normalizePackScores rescales skill scores to the max', async () => {
    const pack = await builder.build('HTTP 429');
    const normalized = normalizePackScores(pack);
    if (normalized.skills.length > 0) {
      expect(normalized.skills[0].score).toBeCloseTo(1, 1);
    }
  });
});
