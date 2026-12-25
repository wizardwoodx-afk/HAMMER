// Spec: SKILL-KD — extraction, clustering, and library writes with evidence.

import { describe, expect, it } from 'vitest';
import { extractSkillCandidates, extractSkillInstruction, inferDomain } from '../../src/l3/skill-kd/extractor.js';
import { clusterSkillCandidates, mergeCluster } from '../../src/l3/skill-kd/clusterer.js';
import { SkillKdWriter } from '../../src/l3/skill-kd/writer.js';
import { FakeSkillLibrary, makeTrajectory, makeStep, makeWinnersAndLosers } from './helpers.js';
import { makeBus } from './helpers.js';

describe('skill extraction', () => {
  it('extracts an instruction with actions from a winning trajectory', () => {
    const t = makeTrajectory({
      steps: [
        makeStep(0, { thought: 'decompose the task into independent subproblems first', action: 'analyze input' }),
        makeStep(1, { action: 'solve subproblems' }),
        makeStep(2, { action: 'merge results' }),
      ],
    });
    const instruction = extractSkillInstruction(t)!;
    expect(instruction).toContain('decompose');
    expect(instruction).toContain('analyze');
    expect(extractSkillInstruction(makeTrajectory({ steps: [] }))).toBeUndefined();
  });

  it('infers domains from metadata or action keywords', () => {
    expect(inferDomain(makeTrajectory({ metadata: { domain: 'math' } }))).toBe('math');
    expect(inferDomain(makeTrajectory({ steps: [makeStep(0, { action: 'compile the function and run the test' })] }))).toBe('coding');
    expect(inferDomain(makeTrajectory({ steps: [makeStep(0, { action: 'fetch the web page' })] }))).toBe('research');
    expect(inferDomain(makeTrajectory({ steps: [makeStep(0, { action: 'unknown op' })] }))).toBe('general');
  });

  it('extractSkillCandidates respects quality floor and pairs negatives', () => {
    const winners = makeWinnersAndLosers(['t1'], 2, 0);
    const negativesByTask = new Map([['t1', makeWinnersAndLosers(['t1'], 0, 2)]]);
    const candidates = extractSkillCandidates(winners, negativesByTask, { minTrajectoryQuality: 0.6 });
    expect(candidates).toHaveLength(2);
    for (const c of candidates) {
      expect(c.evidence.negativeCounterExample).toBeTruthy();
      expect(c.evidence.contrastiveRationale).toContain('margin');
      expect(c.evidence.meanQuality).toBeGreaterThanOrEqual(0.6);
      expect(c.clusterSize).toBe(1);
    }
    const none = extractSkillCandidates(winners, new Map(), { minTrajectoryQuality: 0.99 });
    expect(none).toHaveLength(0);
  });

  it('caps candidate count', () => {
    const winners = Array.from({ length: 10 }, (_, i) => makeTrajectory({ id: `w${i}` }));
    expect(extractSkillCandidates(winners, new Map(), { maxCandidates: 3 })).toHaveLength(3);
  });
});

describe('skill clustering', () => {
  const base = (id: string, instruction: string, quality: number, size = 1) => ({
    id,
    name: `skill-${id}`,
    instruction,
    domain: 'coding',
    clusterSize: size,
    evidence: {
      trajectoryIds: [`t_${id}`],
      positiveExample: 'do x then y',
      contrastiveRationale: 'positive wins because of verification',
      meanQuality: quality,
    },
  });

  it('merges similar candidates keeping the strongest member', () => {
    const a = base('a', 'when solving recursion always memoize intermediate results for reuse', 0.9);
    const a2 = base('a2', 'when solving recursion always memoize intermediate results for reuse', 0.7);
    const b = base('b', 'when writing haiku prefer imagery of autumn and quiet rain', 0.8);
    const merged = clusterSkillCandidates([a, a2, b], { similarityThreshold: 0.6, minClusterSize: 1, maxSkills: 10 });
    expect(merged).toHaveLength(2);
    const memo = merged.find((m) => m.instruction.includes('memoize'))!;
    expect(memo.clusterSize).toBe(2);
    expect(memo.evidence.trajectoryIds).toEqual(['t_a', 't_a2']);
    expect(memo.evidence.meanQuality).toBeCloseTo(0.8);
  });

  it('honors minClusterSize (singletons dropped)', () => {
    const a = base('a', 'one very distinctive skill about hashing data structures', 0.9);
    const b = base('b', 'a totally different skill about painting watercolor landscapes', 0.9);
    const merged = clusterSkillCandidates([a, b], { similarityThreshold: 0.6, minClusterSize: 2, maxSkills: 10 });
    expect(merged).toHaveLength(0);
  });

  it('mergeCluster unions evidence across members', () => {
    const a = base('a', 'i1', 0.8);
    const b = { ...base('b', 'i2', 0.9), evidence: { ...base('b', 'i2', 0.9).evidence, negativeCounterExample: 'bad path' } };
    const merged = mergeCluster([a, b]);
    expect(merged.clusterSize).toBe(2);
    expect(merged.evidence.meanQuality).toBeCloseTo(0.85);
    expect(merged.evidence.negativeCounterExample).toBe('bad path');
  });
});

describe('SkillKdWriter', () => {
  it('writes clustered skills into the library with evidence + emits events', async () => {
    const library = new FakeSkillLibrary();
    const bus = makeBus();
    const events: string[] = [];
    bus.on('l3/skill.kd', (p) => events.push(p.skillId));
    const writer = new SkillKdWriter(library, bus, { minClusterSize: 1, maxSkills: 10, similarityThreshold: 0.55 });
    const winners = makeWinnersAndLosers(['t1', 't2'], 2, 0);
    const negatives = new Map([['t1', makeWinnersAndLosers(['t1'], 0, 1)]]);
    const { written, skipped } = await writer.distillSkills(winners, negatives);
    expect(written.length).toBeGreaterThan(0);
    expect(skipped).toBe(0);
    for (const s of written) {
      expect(s.evidence).toBeTruthy();
      expect(String((s.evidence as Record<string, unknown>).source)).toBe('skill-kd');
      expect((s.evidence as Record<string, unknown>).contrastiveRationale).toBeTruthy();
    }
    expect(events).toHaveLength(written.length);
  });

  it('skips duplicates on a second distill pass', async () => {
    const library = new FakeSkillLibrary();
    const writer = new SkillKdWriter(library, makeBus(), { minClusterSize: 1, maxSkills: 10, similarityThreshold: 0.55 });
    const winners = makeWinnersAndLosers(['t1'], 2, 0);
    const first = await writer.distillSkills(winners, new Map());
    const second = await writer.distillSkills(winners, new Map());
    expect(first.written.length).toBeGreaterThan(0);
    expect(second.written).toHaveLength(0);
    expect(second.skipped).toBe(first.written.length);
  });

  it('respects maxSkills cap', async () => {
    const library = new FakeSkillLibrary();
    const writer = new SkillKdWriter(library, makeBus(), { minClusterSize: 1, maxSkills: 1, similarityThreshold: 0.55 });
    const winners = makeWinnersAndLosers(['t1', 't2', 't3'], 2, 0);
    const { written } = await writer.distillSkills(winners, new Map());
    expect(written).toHaveLength(1);
  });
});
