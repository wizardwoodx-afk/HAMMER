// Spec: distillation exporters — SFT JSONL, DPO preference pairs, EDGE
// guidance packs, manifests with checksums.

import { describe, expect, it } from 'vitest';
import { buildSftExport, dedupeSftExamples, trajectoryToSftExample, DEFAULT_PROMPT_TEMPLATE } from '../../src/l3/distill/sft-exporter.js';
import { buildDpoExport, contrastivePairToDpo, filterDpoByMargin } from '../../src/l3/distill/dpo-exporter.js';
import { buildGuidancePacks, guidancePackToPromptPrefix, trajectoryToGuidance } from '../../src/l3/distill/guidance-packs.js';
import { writeArtifact, verifyArtifact } from '../../src/l3/distill/manifest.js';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fromJsonl, sha256Hex } from '../../src/l3/util.js';
import { makeTrajectory, makeStep, makeTask, makeWinnersAndLosers } from './helpers.js';
import { buildContrastivePairs } from '../../src/l3/curation/contrastive.js';

describe('SFT exporter', () => {
  it('renders prompt→completion JSONL-able examples', () => {
    const t = makeTrajectory();
    const ex = trajectoryToSftExample('Solve the primes task', t, { includeTrace: true });
    expect(ex.prompt).toContain('Solve the primes task');
    expect(ex.prompt).toBe(DEFAULT_PROMPT_TEMPLATE.replace('{task}', 'Solve the primes task'));
    expect(ex.completion).toContain('Final answer:');
    expect(ex.completion).toContain('do-step-0');
    expect(ex.metadata.trajectoryId).toBe(t.id);
  });

  it('buildSftExport validates via Zod and covers all winners', () => {
    const winners = makeWinnersAndLosers(['a', 'b'], 1, 0);
    const descriptions = new Map([['a', 'task A description'], ['b', 'task B description']]);
    const examples = buildSftExport(winners, descriptions);
    expect(examples).toHaveLength(2);
    expect(examples[0].prompt).toContain('task A description');
  });

  it('dedupeSftExamples keeps the best completion per prompt', () => {
    const ex = (q: number, completion: string) => ({
      prompt: 'p', completion, metadata: { qualityScore: q },
    });
    const deduped = dedupeSftExamples([ex(0.4, 'meh'), ex(0.9, 'great'), ex(0.4, 'meh again')]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].completion).toBe('great');
  });
});

describe('DPO exporter', () => {
  it('builds chosen/rejected pairs from contrastive pairs', () => {
    const winners = makeWinnersAndLosers(['t1'], 1, 0);
    const losers = makeWinnersAndLosers(['t1'], 0, 1);
    const pairs = buildContrastivePairs(winners, losers);
    const tasks = [makeTask({ id: 't1', description: 'do the thing' })];
    const dpo = buildDpoExport(pairs, tasks);
    expect(dpo).toHaveLength(1);
    expect(dpo[0].prompt).toContain('do the thing');
    expect(dpo[0].chosen).not.toBe(dpo[0].rejected);
    expect(dpo[0].margin).toBeGreaterThan(0.2);
    expect(dpo[0].metadata.rationale).toBeTruthy();
  });

  it('filterDpoByMargin sorts by margin descending', () => {
    const mk = (m: number) => contrastivePairToDpo(
      { id: 'p', taskId: 't', margin: m, rationale: 'r', positive: makeTrajectory(), negative: makeTrajectory() },
      new Map([['t', 'desc']]),
    );
    const filtered = filterDpoByMargin([mk(0.3), mk(0.9), mk(0.1)], 0.2);
    expect(filtered.map((p) => p.margin)).toEqual([0.9, 0.3]);
  });
});

describe('EDGE guidance packs', () => {
  it('distills principles from thoughts and pitfalls from error observations', () => {
    const t = makeTrajectory({
      steps: [
        makeStep(0, { thought: 'always decompose the problem into independent subtasks first' }),
        makeStep(1, { action: 'run solver', observation: 'error: timeout on branch cut' }),
      ],
    });
    const g = trajectoryToGuidance(t, makeTask({ domain: 'math' }));
    expect(g.principles.some((p) => p.includes('decompose'))).toBe(true);
    expect(g.pitfalls.some((p) => p.toLowerCase().includes('run solver'))).toBe(true);
    expect(g.sketch).toContain('→');
  });

  it('buildGuidancePacks groups by domain and dedupes near-identical guidance', () => {
    const winner = (i: number, thought: string) => makeTrajectory({
      id: `w${i}`,
      steps: [makeStep(0, { thought })],
      metadata: {},
    });
    const tasks = [
      makeTask({ id: 'a1', domain: 'coding' }),
      makeTask({ id: 'a2', domain: 'coding' }),
    ];
    // pair trajectories with tasks via taskId
    const t1 = { ...winner(1, 'measure twice then cut once for coding tasks'), taskId: 'a1' };
    const t2 = { ...winner(2, 'measure twice then cut once for coding tasks'), taskId: 'a2' };
    const packs = buildGuidancePacks([t1, t2], tasks);
    expect(packs).toHaveLength(1); // same domain → one pack
    expect(packs[0].domain).toBe('coding');
    expect(packs[0].principles).toHaveLength(1); // near-duplicate guidance merged
    expect(packs[0].sourceTrajectoryIds).toEqual([t1.id, t2.id]);
    expect(packs[0].tokens).toBeGreaterThan(0);
  });

  it('renders a prompt prefix usable for exploration steering', () => {
    const t = makeTrajectory({ steps: [makeStep(0, { thought: 'check unit invariants before running the solver' })] });
    const packs = buildGuidancePacks([t], [makeTask({ id: 't', domain: 'math' })]);
    const prefix = guidancePackToPromptPrefix(packs[0]);
    expect(prefix).toContain('Guidance from prior successful experience:');
    expect(prefix.toLowerCase()).toContain('check unit invariants');
  });
});

describe('artifact manifests', () => {
  it('writes JSONL with sha256 checksum and verifies integrity', () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3art-'));
    const path = join(dir, 'sft.jsonl');
    const records = [{ prompt: 'p', completion: 'c' }];
    const { manifest } = writeArtifact(path, 'sft', records);
    expect(manifest.count).toBe(1);
    expect(manifest.sha256).toBe(sha256Hex(readFileSync(path, 'utf8')));
    expect(verifyArtifact(path, manifest).valid).toBe(true);
    expect(fromJsonl<{ prompt: string }>(readFileSync(path, 'utf8'))[0].prompt).toBe('p');
    rmSync(dir, { recursive: true, force: true });
  });

  it('detects tampering', () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3art-'));
    const path = join(dir, 'sft.jsonl');
    const { manifest } = writeArtifact(path, 'sft', [{ a: 1 }]);
    writeFileSync(path, '{"a":2}\n', 'utf8');
    expect(verifyArtifact(path, manifest).valid).toBe(false);
    expect(verifyArtifact(join(dir, 'missing.jsonl'), manifest).valid).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});
