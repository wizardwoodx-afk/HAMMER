/**
 * Selection spec: greedy / UCB / novelty parent selection, archive insertion
 * policy (novelty OR improvement), stagnation detection + escape planning.
 */
import { describe, expect, it } from 'vitest';
import {
  GreedyBestSelector,
  UCBSelector,
  NoveltySelector,
  makeSelector,
  descriptorOf,
  descriptorSimilarity,
  type SelectionCandidate,
} from '../../src/l4/selection/parent-selection.js';
import { ArchiveInsertionPolicy } from '../../src/l4/selection/insertion-policy.js';
import { StagnationDetector, planEscape } from '../../src/l4/selection/stagnation.js';
import { VariantRecordSchema, type VariantRecord } from '../../src/l4/schemas.js';
import { ValidationError } from '../../src/core/errors/index.js';
import { EvolutionLoopError } from '../../src/l4/errors.js';

function record(overrides: Partial<VariantRecord>): VariantRecord {
  return VariantRecordSchema.parse({
    id: 'v',
    name: 'variant',
    status: 'accepted',
    parentId: 'root',
    generation: 1,
    patches: [],
    fileHashes: { 'src/a.ts': 'h'.repeat(64) },
    treeHash: 't'.repeat(64),
    scores: [],
    compositeScore: 0.5,
    metadata: {},
    chainHash: 'c'.repeat(64),
    signature: 's'.repeat(64),
    createdAt: 0,
    ...overrides,
  });
}

function candidate(id: string, score: number, pulls = 0, meanChild = score, meta: Record<string, string | number | boolean> = {}): SelectionCandidate {
  return { record: record({ id, name: `n-${id}`, compositeScore: score, metadata: meta }), pulls, meanChildScore: meanChild };
}

describe('parent selection strategies', () => {
  it('greedy-best always picks the highest score; falls back on empty', () => {
    const s = new GreedyBestSelector();
    const pick = s.select({ candidates: [candidate('a', 0.4), candidate('b', 0.9), candidate('c', 0.6)] });
    expect(pick.record.id).toBe('b');
    expect(() => s.select({ candidates: [] })).toThrow(ValidationError);
  });

  it('UCB tries untried arms first, then balances exploration/exploitation', () => {
    const s = new UCBSelector(1.414);
    // untried arm wins immediately
    const withUntried = s.select({
      candidates: [candidate('a', 0.9, 10, 0.9), candidate('fresh', 0.1, 0)],
    });
    expect(withUntried.record.id).toBe('fresh');
    // tried arms: higher mean wins when pulls equal
    const tried = s.select({
      candidates: [candidate('a', 0.5, 5, 0.3), candidate('b', 0.5, 5, 0.7)],
    });
    expect(tried.record.id).toBe('b');
    // exploration bonus pulls under-sampled arms despite lower mean
    const explore = s.select({
      candidates: [candidate('a', 0.9, 20, 0.9), candidate('b', 0.9, 1, 0.5)],
    });
    expect(explore.record.id).toBe('b');
  });

  it('novelty selection avoids recently used descriptors', () => {
    const s = new NoveltySelector();
    const candidates = [candidate('a', 0.8, 0, 0.8, { style: 'prompt-tuning' }), candidate('b', 0.75, 0, 0.75, { style: 'tool-reorg' })];
    const pick = s.select({ candidates, recentDescriptors: [descriptorOf(candidates[0]!.record)] });
    expect(pick.record.id).toBe('b');
  });

  it('makeSelector dispatches by config name', () => {
    expect(makeSelector('greedy').name).toBe('greedy');
    expect(makeSelector('ucb').name).toBe('ucb');
    expect(makeSelector('novelty').name).toBe('novelty');
  });

  it('descriptor similarity is Jaccard-based and bounded', () => {
    expect(descriptorSimilarity('a b c', 'a b c')).toBe(1);
    expect(descriptorSimilarity('a b', 'x y')).toBe(0);
    const sim = descriptorSimilarity('prompt tuning fast', 'prompt tuning slow');
    expect(sim).toBeGreaterThan(0);
    expect(sim).toBeLessThan(1);
  });
});

describe('ArchiveInsertionPolicy', () => {
  const existing = [
    { id: 'v1', descriptor: 'prompt|files=src/agent/prompt.ts|score improvement', compositeScore: 0.6 },
    { id: 'v2', descriptor: 'tool-config|files=configs/tools.json|tool manifest reorder', compositeScore: 0.7 },
  ];

  it('accepts improvement over the parent', () => {
    const policy = new ArchiveInsertionPolicy({ mode: 'either', improvementEpsilon: 0.01, noveltyThreshold: 0.5, noveltyK: 3 });
    const d = policy.evaluate({
      child: { id: 'c', compositeScore: 0.7, descriptor: 'prompt|files=src/agent/prompt.ts|score improvement' },
      parentScore: 0.6,
      existing,
    });
    expect(d.accepted).toBe(true);
    expect(d.improved).toBe(true);
  });

  it('accepts novelty when no improvement (anti-stagnation)', () => {
    const policy = new ArchiveInsertionPolicy({ mode: 'either', improvementEpsilon: 0.01, noveltyThreshold: 0.2, noveltyK: 3 });
    const d = policy.evaluate({
      child: { id: 'c', compositeScore: 0.6, descriptor: 'completely different approach here entirely' },
      parentScore: 0.6,
      existing,
    });
    expect(d.novel).toBe(true);
    expect(d.accepted).toBe(true);
  });

  it('rejects neither-nor candidates with a reason', () => {
    const policy = new ArchiveInsertionPolicy({ mode: 'either', improvementEpsilon: 0.01, noveltyThreshold: 0.9, noveltyK: 3 });
    const d = policy.evaluate({
      child: { id: 'c', compositeScore: 0.6, descriptor: 'prompt|files=src/agent/prompt.ts|score improvement' },
      parentScore: 0.6,
      existing,
    });
    expect(d.accepted).toBe(false);
    expect(d.reason).toContain('neither improvement');
  });

  it("'both' mode requires both conditions", () => {
    const policy = new ArchiveInsertionPolicy({ mode: 'both', improvementEpsilon: 0.01, noveltyThreshold: 0.9, noveltyK: 3 });
    const d = policy.evaluate({
      child: { id: 'c', compositeScore: 0.9, descriptor: 'prompt|files=src/agent/prompt.ts|score improvement' },
      parentScore: 0.6,
      existing,
    });
    expect(d.improved).toBe(true);
    expect(d.novel).toBe(false);
    expect(d.accepted).toBe(false);
  });
});

describe('stagnation detection + escape', () => {
  it('flags stagnation after a full window without acceptance', () => {
    const det = new StagnationDetector(3);
    det.record({ iteration: 1, accepted: false, compositeScore: 0.5, variantId: 'a' });
    expect(det.assess().stagnant).toBe(false);
    det.record({ iteration: 2, accepted: false, compositeScore: 0.5, variantId: 'a' });
    det.record({ iteration: 3, accepted: false, compositeScore: 0.5, variantId: 'a' });
    const state = det.assess();
    expect(state.stagnant).toBe(true);
    expect(state.iterationsSinceAcceptance).toBe(3);
  });

  it('resets the clock when a variant is accepted', () => {
    const det = new StagnationDetector(2);
    det.record({ iteration: 1, accepted: false, compositeScore: 0.5, variantId: 'a' });
    det.record({ iteration: 2, accepted: false, compositeScore: 0.5, variantId: 'a' });
    expect(det.assess().stagnant).toBe(true);
    det.record({ iteration: 3, accepted: true, compositeScore: 0.8, variantId: 'b' });
    expect(det.assess().stagnant).toBe(false);
    expect(det.assess().bestInWindow).toBe(0.8);
  });

  it('escape prefers branching from the best healthy ancestor', () => {
    const plan = planEscape({
      ancestry: [
        { id: 'root', generation: 0, compositeScore: 0.5, status: 'accepted' },
        { id: 'v1', generation: 1, compositeScore: 0.6, status: 'accepted' },
        { id: 'v2', generation: 2, compositeScore: 0.55, status: 'accepted' },
        { id: 'v3', generation: 3, compositeScore: 0.5, status: 'accepted' },
      ],
      currentBestScore: 0.55,
      options: { escapeAncestorDepth: 3 },
    });
    expect(plan.strategy).toBe('branch-from-ancestor');
    expect(plan.branchFromId).toBe('root');
    expect(plan.reason).toContain('escape');
  });

  it('excludes rejected ancestors from escape branching', () => {
    const plan = planEscape({
      ancestry: [
        { id: 'root', generation: 0, compositeScore: 0.2, status: 'rejected' },
        { id: 'v1', generation: 1, compositeScore: 0.6, status: 'accepted' },
        { id: 'v2', generation: 2, compositeScore: 0.55, status: 'accepted' },
        { id: 'v3', generation: 3, compositeScore: 0.5, status: 'accepted' },
      ],
      currentBestScore: 0.55,
      options: { escapeAncestorDepth: 3 },
    });
    expect(plan.branchFromId).toBe('v1');
  });

  it('falls back to novelty-mode then raise-exploration on shallow lineage', () => {
    const shallow = planEscape({
      ancestry: [{ id: 'root', generation: 0, compositeScore: 0.5, status: 'accepted' }, { id: 'v1', generation: 1, compositeScore: 0.5, status: 'accepted' }],
      currentBestScore: 0.5,
      options: { escapeAncestorDepth: 5 },
    });
    expect(shallow.strategy).toBe('novelty-mode');
    expect(shallow.forceNovelty).toBe(true);
    const tiny = planEscape({
      ancestry: [{ id: 'root', generation: 0, compositeScore: 0.5, status: 'accepted' }],
      currentBestScore: 0.5,
      options: { escapeAncestorDepth: 5 },
    });
    expect(tiny.strategy).toBe('raise-exploration');
    expect(tiny.extraTemperature).toBeGreaterThan(0);
  });

  it('rejects degenerate window sizes and empty ancestry', () => {
    expect(() => new StagnationDetector(1)).toThrow(EvolutionLoopError);
    expect(() => planEscape({ ancestry: [], currentBestScore: 0, options: { escapeAncestorDepth: 1 } })).toThrow(EvolutionLoopError);
  });
});
