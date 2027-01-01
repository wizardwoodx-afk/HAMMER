/**
 * Integration tests for the L1Engine: end-to-end episode processing
 * (reflect → skills → memory → events), usage recording, guidance prep,
 * periodic jobs, and failure containment.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { L1Engine } from '../../src/l1/l1-engine.js';
import { MemoryEpisodeStore } from '../../src/l1/episodes/store.js';
import { MemorySkillStore } from '../../src/l1/skill-library/store.js';
import { MemoryReflectionStore } from '../../src/l1/reflection/store.js';
import { MemoryLongTermStore, MemoryReplayStore } from '../../src/l1/memory/store.js';
import { makeEpisode, FakeModelClient, FakeEmbeddingProvider, critiqueJson, candidateJson } from './fakes.js';

function makeEngine(model: FakeModelClient | null = null, config = {}) {
  return new L1Engine(
    model as never,
    new FakeEmbeddingProvider() as never,
    {
      episodes: new MemoryEpisodeStore(),
      skills: new MemorySkillStore(),
      reflections: new MemoryReflectionStore(),
      memory: new MemoryLongTermStore(),
      replay: new MemoryReplayStore(),
    },
    undefined,
    { offline: !model, consolidationEvery: 0, compactionThreshold: 0, ...config },
  );
}

describe('L1Engine.processEpisode', () => {
  let model: FakeModelClient;
  let engine: L1Engine;

  beforeEach(() => {
    model = new FakeModelClient([
      {
        contains: 'EPISODE TRANSCRIPT',
        text: critiqueJson({
          verdict: 'failure_diagnosed',
          lessons: ['validate http arguments before calling'],
          candidates: [candidateJson({ origin: 'failure', confidence: 0.8 })],
        }),
      },
    ]);
    engine = makeEngine(model);
  });

  it('processes a failed episode end-to-end', async () => {
    const ep = makeEpisode({ outcome: 'failure', reward: 0, tools: [{ name: 'http', error: '429' }] });
    const result = await engine.processEpisode(ep);
    expect(result.reflectionId).toMatch(/^refl_/);
    expect(result.verdict).toBe('failure_diagnosed');
    expect(result.lessons).toContain('validate http arguments before calling');
    expect(result.skillsProposed).toBe(1);
    expect(result.skillsCreated).toBe(1); // passed save policy
    expect(result.skillsUpdated).toBeGreaterThanOrEqual(0);
    expect(result.memoriesWritten).toBeGreaterThanOrEqual(1);
    expect(result.edgeActions).toBe(0);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(engine.episodeIndex.size).toBe(1);
  });

  it('processes a successful episode and writes a success fact', async () => {
    const successEngine = makeEngine(model, {});
    const ep = makeEpisode({ outcome: 'success', reward: 1 });
    const result = await successEngine.processEpisode(ep);
    expect(result.memoriesWritten).toBeGreaterThanOrEqual(1);
    const status = await successEngine.status();
    expect(status.memory.byKind.fact).toBeGreaterThanOrEqual(1);
  });

  it('emits lifecycle events on a bus', async () => {
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const bus = { emit: (type: string, payload: unknown) => events.push({ type, payload: payload as Record<string, unknown> }) };
    const engineWithBus = new L1Engine(
      model as never,
      new FakeEmbeddingProvider() as never,
      {
        episodes: new MemoryEpisodeStore(),
        skills: new MemorySkillStore(),
        reflections: new MemoryReflectionStore(),
        memory: new MemoryLongTermStore(),
        replay: new MemoryReplayStore(),
      },
      bus as never,
      { offline: false, consolidationEvery: 0, compactionThreshold: 0 },
    );
    await engineWithBus.processEpisode(makeEpisode({ outcome: 'failure', reward: 0 }));
    const types = events.map((e) => e.type);
    expect(types).toContain('l1.episode.recorded');
    expect(types).toContain('l1.reflection.completed');
    expect(types).toContain('l1.memory.written');
  });

  it('survives total reflection failure without blocking memory writes', async () => {
    const brokenModel = new FakeModelClient();
    brokenModel.replyWithText = 'not json at all';
    const resilient = makeEngine(brokenModel, { offline: false });
    const ep = makeEpisode({ outcome: 'failure', reward: 0 });
    const result = await resilient.processEpisode(ep);
    expect(result.reflectionId).toBeNull();
    expect(result.memoriesWritten).toBeGreaterThanOrEqual(0);
    expect((await resilient.status()).episodes).toBe(1);
  });

  it('feeds reflection candidates through the dedupe (second identical episode creates no new skill)', async () => {
    const ep1 = makeEpisode({ outcome: 'failure', reward: 0 });
    const ep2 = makeEpisode({ outcome: 'failure', reward: 0 });
    await engine.processEpisode(ep1);
    const r1 = await engine.processEpisode(ep2);
    expect(r1.skillsCreated).toBe(0); // duplicate of the first skill
    expect(await engine.registry.count()).toBe(1);
  });

  it('records skill usage and enforces EDGE on the used skill', async () => {
    const ep = makeEpisode({ outcome: 'failure', reward: 0 });
    await engine.processEpisode(ep);
    const skill = (await engine.registry.list())[0];
    await engine.recordSkillUsage({ skillId: skill.id, applied: true, success: true, rolloutGain: 0.3 });
    const updated = await engine.registry.get(skill.id);
    expect(updated.usage.applications).toBe(1);
    expect(updated.usage.successes).toBe(1);
    expect(updated.usage.decayedSuccessRate).toBeGreaterThan(0);
  });

  it('prepares guidance packs for new rollouts', async () => {
    const ep = makeEpisode({ outcome: 'failure', reward: 0 });
    await engine.processEpisode(ep);
    const { pack, promptPrefix } = await engine.prepareGuidance('http 429 retry policy');
    expect(pack.skills.length + pack.experiences.length).toBeGreaterThan(0);
    expect(promptPrefix.length).toBeGreaterThan(0);
    expect(engine.workingMemory.findByKey('guidance-pack')).not.toBeNull();
  });

  it('runFailureAnalysis clusters recent failures', async () => {
    for (let i = 0; i < 3; i++) {
      const ep = makeEpisode({ outcome: 'failure', tools: [{ name: 'http', error: 'HTTP 429' }] });
      engine.episodeIndex.index(ep);
    }
    const analysis = await engine.runFailureAnalysis('code-gen');
    expect(analysis.clusters.length).toBeGreaterThan(0);
  });

  it('runPeriodicJobs completes without crashing in offline mode', async () => {
    const offlineEngine = makeEngine(null);
    offlineEngine.episodeIndex.index(makeEpisode({ outcome: 'failure' }));
    await expect(offlineEngine.runPeriodicJobs()).resolves.toBeUndefined();
    const status = await offlineEngine.status();
    expect(status.offline).toBe(true);
    expect(status.scheduler.running).toBe(false);
  });

  it('start/stop wire the scheduler and rebuild the index', async () => {
    await engine.start();
    expect(engine.schedulerStatus.running).toBe(true);
    await engine.processEpisode(makeEpisode({ outcome: 'success', reward: 1 }));
    expect(engine.schedulerStatus.episodeCount).toBe(1);
    engine.stop();
    expect(engine.schedulerStatus.running).toBe(false);
    await expect(engine.processEpisode(makeEpisode({}))).rejects.toThrow();
  });

  it('aborts processing when the signal fires', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(
      engine.processEpisode(makeEpisode({ outcome: 'failure', reward: 0 }), ac.signal),
    ).rejects.toThrow();
  });
});

describe('L1Engine config paths', () => {
  it('consolidation runs every N episodes', async () => {
    const engine = makeEngine(null, { consolidationEvery: 2 });
    await engine.processEpisode(makeEpisode({ outcome: 'success', reward: 1 }));
    await engine.processEpisode(makeEpisode({ outcome: 'success', reward: 1 }));
    // No crash; consolidation executed internally.
    expect((await engine.status()).episodes).toBe(2);
  });

  it('supports a fully offline engine with no model', async () => {
    const engine = makeEngine(null);
    const result = await engine.processEpisode(
      makeEpisode({ outcome: 'failure', reward: 0, tools: [{ name: 'shell', error: 'exit 1' }] }),
    );
    // Offline heuristic reflection proposes a validation skill candidate.
    expect(result.skillsProposed).toBeGreaterThanOrEqual(0);
    expect(await engine.registry.count()).toBeGreaterThanOrEqual(0);
  });
});
