// Skill-KD advanced tests: candidate merge, impact ranking, transfer map,
// usage metrics; plus checkpoint & artifact stores integrity.

import { describe, it, expect } from 'vitest';
import { mergeSkillCandidates } from '../../src/l3/skill-kd/merge.js';
import { rankSkillImpact, pruneSkills, evidenceForLibrarySkill, DEFAULT_IMPACT_WEIGHTS } from '../../src/l3/skill-kd/impact-rank.js';
import { buildTransferMap, renderSkillInjection, coverageStats } from '../../src/l3/skill-kd/transfer-map.js';
import { SkillMetrics, coverageGaps } from '../../src/l3/skill-kd/skill-metrics.js';
import { MemoryCheckpointStore, FileCheckpointStore } from '../../src/l3/checkpoints.js';
import { MemoryArtifactStore, FileArtifactStore } from '../../src/l3/distill/artifact-store.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SkillLibrary, LibrarySkill, SkillCandidateInput } from '../../src/l3/ports.js';
import type { SkillCandidate } from '../../src/l3/types.js';
import { makeTask } from './helpers.js';

function skill(overrides: Partial<SkillCandidate> = {}): SkillCandidate {
  return {
    id: overrides.id ?? 'skc_1',
    name: overrides.name ?? 'skill-coding',
    instruction: overrides.instruction ?? 'When facing coding tasks: read the failing test first, then fix minimally.',
    domain: overrides.domain ?? 'coding',
    clusterSize: overrides.clusterSize ?? 1,
    evidence: {
      trajectoryIds: overrides.evidence?.trajectoryIds ?? ['trj_1'],
      positiveExample: overrides.evidence?.positiveExample ?? 'read-test → patch → verify',
      negativeCounterExample: overrides.evidence?.negativeCounterExample,
      contrastiveRationale: overrides.evidence?.contrastiveRationale ?? 'winner verified the fix; loser patched blindly',
      meanQuality: overrides.evidence?.meanQuality ?? 0.8,
    },
  };
}

describe('skill candidate merge', () => {
  it('collapses near-identical skills and unions evidence', () => {
    const a = skill({ id: 's1', clusterSize: 2, evidence: { trajectoryIds: ['t1'], positiveExample: 'p1', contrastiveRationale: 'rationale A', meanQuality: 0.7 } });
    const b = skill({ id: 's2', instruction: 'When facing coding tasks: read the failing test first, then fix minimally.', clusterSize: 3, evidence: { trajectoryIds: ['t2'], positiveExample: 'p2', contrastiveRationale: 'rationale B', meanQuality: 0.9 } });
    const out = mergeSkillCandidates([a, b], [], { similarityThreshold: 0.9, conflictThreshold: 0.5, prefer: 'higher-quality' });
    expect(out.merged).toHaveLength(1);
    expect(out.collapsed).toBe(1);
    const merged = out.merged[0]!;
    expect(merged.clusterSize).toBe(5);
    expect([...merged.evidence.trajectoryIds].sort()).toEqual(['t1', 't2']);
    expect(merged.evidence.meanQuality).toBeCloseTo((0.7 * 2 + 0.9 * 3) / 5);
    expect(merged.evidence.contrastiveRationale).toContain('rationale A');
  });

  it('keeps distinct domains separate and flags library conflicts', () => {
    const lib: LibrarySkill[] = [{ id: 'lib1', name: 'existing', instruction: 'When facing coding tasks: write tests before the fix.', domain: 'coding' }];
    const near = skill({ instruction: 'When facing coding tasks: write tests before the fix and run them.' });
    const out = mergeSkillCandidates([near], lib, { similarityThreshold: 0.98, conflictThreshold: 0.4, prefer: 'newer' });
    expect(out.merged).toHaveLength(1);
    expect(out.conflicts).toHaveLength(1);
    expect(out.conflicts[0]!.against).toBe('lib1');
    const research = skill({ id: 'r1', domain: 'research', instruction: 'When facing research tasks: cross-check two independent sources.' });
    const out2 = mergeSkillCandidates([near, research], [], { similarityThreshold: 0.9, conflictThreshold: 0.5, prefer: 'newer' });
    expect(out2.merged).toHaveLength(2);
    expect(out2.conflicts).toHaveLength(0);
  });

  it('prefer newer keeps the newer evidence on merge', () => {
    const a = skill({ id: 'old', clusterSize: 1, evidence: { trajectoryIds: ['t1'], positiveExample: 'old-pos', contrastiveRationale: 'old', meanQuality: 0.95 } });
    const b = skill({ id: 'new', clusterSize: 1, evidence: { trajectoryIds: ['t2'], positiveExample: 'new-pos', contrastiveRationale: 'new', meanQuality: 0.5 } });
    const out = mergeSkillCandidates([a, b], [], { similarityThreshold: 0.9, conflictThreshold: 0.5, prefer: 'newer' });
    expect(out.merged[0]!.evidence.positiveExample).toBe('new-pos');
  });
});

describe('impact ranking + pruning', () => {
  const skills = [
    skill({ id: 'big', clusterSize: 8, evidence: { trajectoryIds: [], positiveExample: 'p', negativeCounterExample: 'n', contrastiveRationale: 'r', meanQuality: 0.9 } }),
    skill({ id: 'small', clusterSize: 1, evidence: { trajectoryIds: [], positiveExample: 'p', contrastiveRationale: 'r', meanQuality: 0.5 } }),
  ];

  it('ranks by weighted impact with usage lifts', () => {
    const ranked = rankSkillImpact(skills, { big: 0.9, small: 0.1 });
    expect(ranked[0]!.skillId).toBe('big');
    expect(ranked[0]!.impact).toBeGreaterThan(ranked[1]!.impact);
    expect(ranked[0]!.usageLift).toBeCloseTo(0.9);
    const rankedNoUsage = rankSkillImpact(skills, {}, DEFAULT_IMPACT_WEIGHTS);
    expect(rankedNoUsage[0]!.skillId).toBe('big');
  });

  it('unverified skills are discounted', () => {
    const verified = skill({ id: 'v', clusterSize: 1, evidence: { trajectoryIds: [], positiveExample: 'p', negativeCounterExample: 'n', contrastiveRationale: 'r', meanQuality: 0.8 } });
    const unverified = skill({ id: 'u', clusterSize: 1, evidence: { trajectoryIds: [], positiveExample: 'p', contrastiveRationale: 'r', meanQuality: 0.8 } });
    const ranked = rankSkillImpact([verified, unverified]);
    expect(ranked.find((r) => r.skillId === 'v')!.impact).toBeGreaterThan(ranked.find((r) => r.skillId === 'u')!.impact);
  });

  it('prunes below floor but keeps domain-sole skills', () => {
    const ranked = rankSkillImpact([skill({ id: 's1', domain: 'rare', evidence: { trajectoryIds: [], positiveExample: 'p', contrastiveRationale: 'r', meanQuality: 0.1 } })]);
    const decision = pruneSkills(ranked, { maxKeep: 0, minImpact: 0.9 });
    expect(decision.keep).toEqual(['s1']); // sole in domain survives
    const many = rankSkillImpact([
      skill({ id: 'k1', clusterSize: 5, evidence: { trajectoryIds: [], positiveExample: 'p', negativeCounterExample: 'n', contrastiveRationale: 'r', meanQuality: 0.9 } }),
      skill({ id: 'k2', clusterSize: 5, evidence: { trajectoryIds: [], positiveExample: 'p', negativeCounterExample: 'n', contrastiveRationale: 'r', meanQuality: 0.9 } }),
      skill({ id: 'k3', clusterSize: 1, evidence: { trajectoryIds: [], positiveExample: 'p', contrastiveRationale: 'r', meanQuality: 0.3 } }),
    ]);
    const d2 = pruneSkills(many, { maxKeep: 2, minImpact: 0.5 });
    expect([...d2.keep].sort()).toEqual(['k1', 'k2']);
    expect(d2.prune.map((p) => p.skillId)).toEqual(['k3']);
  });

  it('evidenceForLibrarySkill shapes port payloads', () => {
    const ev = evidenceForLibrarySkill(skill()) as Record<string, unknown>;
    expect(ev['source']).toBe('skill-kd');
    expect(ev['clusterSize']).toBe(1);
  });
});

describe('transfer map', () => {
  const skills = [
    skill({ id: 'c1', domain: 'coding', instruction: 'read failing tests first, patch minimally, verify result' }),
    skill({ id: 'r1', domain: 'research', instruction: 'cross-check two independent sources before concluding' }),
    skill({ id: 'g1', domain: 'general', instruction: 'state assumptions explicitly before solving' }),
  ];

  it('indexes by domain and retrieves by domain', () => {
    const map = buildTransferMap(skills);
    expect(map.domains()).toEqual(['coding', 'general', 'research']);
    expect(map.forDomain('coding')).toHaveLength(1);
    expect(map.forDomain('nonexistent')).toHaveLength(0);
    expect(coverageStats(map)).toEqual({ domains: 3, skills: 3, emptyDomains: 0 });
  });

  it('ranks skills for a task by lexical relevance', () => {
    const map = buildTransferMap(skills);
    const hits = map.forTask('Fix the failing test in the payment module by reading tests first', 2);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.skill.id).toBe('c1');
    expect(hits[0]!.relevance).toBeGreaterThan(0);
    expect(map.forTask('totally unrelated gardening question', 3).length).toBeLessThan(hits.length);
  });

  it('renders injection fragments under char budget', () => {
    const map = buildTransferMap(skills);
    const frag = renderSkillInjection(map.forTask('Fix the failing test in the payment module by reading tests first', 3), 200);
    expect(frag).toContain('Relevant distilled skills');
    expect(frag.length).toBeLessThanOrEqual(200);
    expect(renderSkillInjection([], 100)).toBe('');
  });
});

describe('skill metrics', () => {
  const lib: LibrarySkill[] = [
    { id: 'sk1', name: 'a', instruction: 'i1' },
    { id: 'sk2', name: 'b', instruction: 'i2' },
  ];

  it('computes usage stats, help rate and co-activation', () => {
    const m = new SkillMetrics();
    m.recordMany([
      { skillId: 'sk1', taskId: 't1', rolloutId: 'r1', helped: true },
      { skillId: 'sk1', taskId: 't2', rolloutId: 'r2', helped: false },
      { skillId: 'sk2', taskId: 't1', rolloutId: 'r1', helped: true },
    ]);
    const rep = m.report(lib);
    expect(rep.trackedSkills).toBe(2);
    expect(rep.activeSkills).toBe(2);
    expect(rep.perSkill[0]!.skillId).toBe('sk1');
    expect(rep.perSkill[0]!.helpRate).toBeCloseTo(0.5);
    expect(rep.coActivation[0]).toEqual({ a: 'sk1', b: 'sk2', count: 1 });
    expect(m.eventCount()).toBe(3);
  });

  it('usageLifts use judged help rate or frequency proxy', () => {
    const m = new SkillMetrics();
    m.record({ skillId: 'judged', taskId: 't', rolloutId: 'r', helped: true });
    m.record({ skillId: 'frequent', taskId: 't', rolloutId: 'r' });
    for (let i = 0; i < 12; i++) m.record({ skillId: 'frequent', taskId: 't', rolloutId: `r${i}` });
    const lifts = m.usageLifts();
    expect(lifts['judged']).toBe(1);
    expect(lifts['frequent']).toBe(1); // 13 uses, capped at 1
  });

  it('coverageGaps finds domains without skills', () => {
    const lib2: LibrarySkill[] = [{ id: 's', name: 's', instruction: 'i', domain: 'coding' }];
    expect(coverageGaps(lib2, [makeTask({ domain: 'coding' }), makeTask({ domain: 'writing' })])).toEqual(['writing']);
  });
});

describe('checkpoint stores', () => {
  it('memory store save/load/list/prune with integrity', () => {
    const store = new MemoryCheckpointStore();
    for (let i = 0; i < 3; i++) store.save('kind', `id${i}`, { i });
    expect(store.list('kind')).toHaveLength(3);
    const loaded = store.load('kind', 'id1');
    expect(loaded!.payload).toEqual({ i: 1 });
    expect(store.latest('kind')!.id).toBe('id2');
    expect(store.prune('kind', 1)).toBe(2);
    expect(store.list('kind')).toHaveLength(1);
  });

  it('file store validates checksums and survives reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3-ckpt-'));
    const store = new FileCheckpointStore(dir);
    store.save('search', 'gen0', { population: ['a', 'b'] });
    const ok = store.load('search', 'gen0');
    expect(ok).toBeDefined();
    const reopened = new FileCheckpointStore(dir);
    expect(reopened.load('search', 'gen0')).toBeDefined();
    expect(reopened.latest('search')!.payload).toEqual({ population: ['a', 'b'] });
    // corrupt the file → load returns undefined
    writeFileSync(join(dir, 'search__gen0.json'), '{"id":"gen0","kind":"search","createdAt":1,"payload":{"x":1},"sha256":"bad"}', 'utf8');
    expect(store.load('search', 'gen0')).toBeUndefined();
    // pruning by count
    reopened.save('search', 'gen1', { p: 1 });
    reopened.save('search', 'gen2', { p: 2 });
    expect(reopened.prune('search', 1)).toBe(1);
  });
});

describe('artifact stores', () => {
  it('memory store round-trips records with checksums', () => {
    const store = new MemoryArtifactStore();
    const rec = store.write('sft', 'v1', [{ prompt: 'p', completion: 'c' }]);
    expect(rec.manifest.count).toBe(1);
    expect(store.verify(rec).valid).toBe(true);
    expect(store.read(rec.path)).toEqual([{ prompt: 'p', completion: 'c' }]);
    expect(store.list('sft')).toHaveLength(1);
    expect(store.list('dpo')).toHaveLength(0);
    expect(store.delete('sft', 'v1')).toBe(true);
    expect(store.verify(rec).valid).toBe(false);
    expect(() => store.read(rec.path)).toThrow(/not found/);
    expect(store.delete('sft', 'v1')).toBe(false);
  });

  it('file store writes, verifies, and rebuilds the index', () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3-art-'));
    const store = new FileArtifactStore(dir);
    const rec = store.write('guidance', 'v1', [{ id: 'g1' }, { id: 'g2' }]);
    expect(store.verify(rec).valid).toBe(true);
    const reopened = new FileArtifactStore(dir);
    expect(reopened.list('guidance')).toHaveLength(1);
    expect(reopened.read(rec.path)).toHaveLength(2);
    expect(reopened.delete('guidance', 'v1')).toBe(true);
    expect(reopened.list('guidance')).toHaveLength(0);
  });
});

/** Minimal in-memory skill library for integration sanity. */
class TinyLibrary implements SkillLibrary {
  private n = 0;
  private readonly map = new Map<string, LibrarySkill>();
  async list() { return [...this.map.values()]; }
  async get(id: string) { return this.map.get(id); }
  async upsert(input: SkillCandidateInput) {
    const skill: LibrarySkill = { id: `lib_${++this.n}`, name: input.name, instruction: input.instruction, domain: input.domain, evidence: input.evidence };
    this.map.set(skill.id, skill);
    return skill;
  }
}

describe('library port compatibility', () => {
  it('accepts evidence payloads produced by impact-rank', async () => {
    const lib = new TinyLibrary();
    const ev = evidenceForLibrarySkill(skill()) as SkillCandidateInput['evidence'];
    const saved = await lib.upsert({ name: 'n', instruction: 'i', domain: 'coding', evidence: ev });
    expect(saved.id).toBe('lib_1');
    expect((await lib.list())).toHaveLength(1);
  });
});
