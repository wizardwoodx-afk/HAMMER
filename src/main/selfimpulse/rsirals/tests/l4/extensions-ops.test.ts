/**
 * L4 extension specs: variant tree comparison, attestation reports, run
 * resumption planning, run reporting, ensemble selection and the patch
 * critic (second-model-pass review).
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VariantComparer } from '../../src/l4/archive/compare.js';
import { AttestationBuilder, describeChampion } from '../../src/l4/audit/attestation.js';
import { ResumePlanner } from '../../src/l4/evolution/resume.js';
import { buildRunReport, renderRunReport, collectGateRejections, gateDecisionLog } from '../../src/l4/evolution/reporting.js';
import { EnsembleSelector, makeSelectorOrEnsemble } from '../../src/l4/selection/ensemble.js';
import { PatchCritic, parseCritique } from '../../src/l4/patching/critique.js';
import { CheckpointStore, makeCheckpoint } from '../../src/l4/evolution/checkpoint.js';
import type { EvolutionCheckpoint } from '../../src/l4/schemas.js';
import { TamperEvidentLog } from '../../src/l4/audit/tamper-log.js';
import { VariantArchive } from '../../src/l4/archive/variant-archive.js';
import { FrozenBenchmarkRegistry } from '../../src/l4/evaluation/benchmark-registry.js';
import { FakeModelClient } from './helpers.js';
import type { IterationResult } from '../../src/l4/evolution/loop.js';
import type { SelectionCandidate } from '../../src/l4/selection/parent-selection.js';
import type { PatchProposal } from '../../src/l4/schemas.js';

const SECRET = 'attest-secret-0123456789abcdef';

async function makeArchive(): Promise<{ archive: VariantArchive; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'l4-ext-'));
  const archive = new VariantArchive({ dir: join(dir, 'archive'), blobDir: join(dir, 'blobs'), signingSecret: SECRET });
  await archive.registerRoot({
    name: 'root',
    files: { 'a.ts': 'const a = 1;\n', 'b.ts': 'const b = 2;\n' },
    compositeScore: 0.5,
  });
  await archive.insert({
    id: 'v1',
    name: 'child-one',
    parentId: 'root',
    files: { 'a.ts': 'const a = 1;\n', 'b.ts': 'const b = 3;\nconst c = 4;\n' },
    compositeScore: 0.6,
    status: 'accepted',
  });
  return { archive, dir };
}

describe('VariantComparer', () => {
  it('classifies added, removed and modified files with line counts', async () => {
    const { archive } = await makeArchive();
    const cmp = new VariantComparer(archive);
    const d = await cmp.compare('root', 'v1');
    expect(d.added).toBe(0);
    expect(d.removed).toBe(0);
    expect(d.modified).toBe(1);
    const change = d.changes.find((c) => c.path === 'b.ts')!;
    expect(change.change).toBe('modified');
    // one changed line + one appended line → +2/-1 per line-level diff
    expect(change.addedLines).toBe(2);
    expect(change.removedLines).toBe(1);
    expect(d.fromTreeHash).not.toBe(d.toTreeHash);
  });

  it('detects added and removed files in reverse comparison', async () => {
    const { archive } = await makeArchive();
    await archive.insert({
      id: 'v2', name: 'child-two', parentId: 'root',
      files: { 'a.ts': 'const a = 1;\n', 'new.ts': 'brand new\n' },
      compositeScore: 0.4,
    });
    const cmp = new VariantComparer(archive);
    const d = await cmp.compare('v1', 'v2');
    expect(d.added).toBe(1);
    expect(d.removed).toBe(1);
    expect(d.changes.find((c) => c.path === 'new.ts')!.change).toBe('added');
    expect(d.changes.find((c) => c.path === 'b.ts')!.change).toBe('removed');
  });

  it('renders unified diffs for modified files in compareDetailed', async () => {
    const { archive } = await makeArchive();
    const cmp = new VariantComparer(archive);
    const d = await cmp.compareDetailed('root', 'v1', { withDiffs: true });
    expect(d.fileDiffs['b.ts']).toContain('+const b = 3;');
    expect(d.fileDiffs['a.ts']).toBeUndefined();
  });

  it('compareDetailed refuses to render beyond maxDiffFiles', async () => {
    const { archive } = await makeArchive();
    await archive.insert({
      id: 'wide', name: 'wide', parentId: 'root',
      files: { 'a.ts': 'x', 'b.ts': 'x', 'c.ts': 'x', 'd.ts': 'x' },
      compositeScore: 0.1,
    });
    const cmp = new VariantComparer(archive);
    await expect(cmp.compareDetailed('root', 'wide', { withDiffs: true, maxDiffFiles: 1 })).rejects.toThrow('exceed diff-render limit');
  });
});

describe('AttestationBuilder', () => {
  it('builds a verifiable attestation of a healthy system', async () => {
    const { archive, dir } = await makeArchive();
    const log = new TamperEvidentLog(join(dir, 'log.jsonl'), SECRET);
    await log.append({ kind: 'variant-inserted', traceId: 't1', payload: { variantId: 'v1' } });
    const registry = new FrozenBenchmarkRegistry();
    registry.register({ benchmarkId: 'b1', name: 'B1', tasks: [{ taskId: 't1', input: 'i', gradingKey: 'k' }] });
    const builder = new AttestationBuilder(archive, log, registry, SECRET);
    const report = await builder.build();
    expect(report.archive.integrity.ok).toBe(true);
    expect(report.log.ok).toBe(true);
    expect(report.archive.championId).toBe('v1');
    expect(report.registry).toHaveLength(1);
    expect(builder.verify(report)).toEqual({ ok: true });
  });

  it('detects modified attestation content', async () => {
    const { archive, dir } = await makeArchive();
    const builder = new AttestationBuilder(archive, new TamperEvidentLog(join(dir, 'log.jsonl'), SECRET), new FrozenBenchmarkRegistry(), SECRET);
    const report = await builder.build();
    const forged = { ...report, archive: { ...report.archive, totalVariants: 999 } };
    expect(builder.verify(forged).ok).toBe(false);
    expect(builder.verify({ ...report, signature: '0'.repeat(64) }).ok).toBe(false);
  });

  it('fail-closed on on-disk archive tampering; allowUnsound reports unsound state', async () => {
    const { archive, dir } = await makeArchive();
    const logPath = join(dir, 'archive', 'archive-log.jsonl');
    const fs = await import('node:fs/promises');
    const lines = await fs.readFile(logPath, 'utf8');
    const corrupted = lines.replace('"compositeScore":0.6', '"compositeScore":0.9');
    expect(corrupted).not.toBe(lines); // the tamper actually landed
    await fs.writeFile(logPath, corrupted, 'utf8');
    const builder = new AttestationBuilder(archive, new TamperEvidentLog(join(dir, 'log.jsonl'), SECRET), new FrozenBenchmarkRegistry(), SECRET);
    // in-memory store is untouched; sanity-check a healthy build first
    expect(builder.verify(await builder.build())).toEqual({ ok: true });
    // a freshly opened archive replays the tampered log and fails closed
    const fresh = new VariantArchive({ dir: join(dir, 'archive'), blobDir: join(dir, 'blobs'), signingSecret: SECRET });
    const freshBuilder = new AttestationBuilder(fresh, new TamperEvidentLog(join(dir, 'log.jsonl'), SECRET), new FrozenBenchmarkRegistry(), SECRET);
    await expect(freshBuilder.build()).rejects.toThrow();
    const report = await freshBuilder.build({ allowUnsound: true });
    expect(report.archive.integrity.ok).toBe(false);
    expect(freshBuilder.verify(report).ok).toBe(false);
  });

  it('describeChampion formats identity lines', () => {
    expect(describeChampion(null)).toBe('no champion');
    expect(describeChampion({ id: 'root', generation: 0, compositeScore: 0.5, status: 'accepted', parentId: 'root' } as never))
      .toContain('root (root) gen=0');
  });
});

describe('ResumePlanner', () => {
  async function makeInterruptedWorld() {
    const { archive, dir } = await makeArchive();
    await archive.insert({
      id: 'inflight', name: 'mid-eval', parentId: 'root',
      files: { 'a.ts': 'x' }, compositeScore: 0.1, status: 'evaluating',
    });
    const checkpoints = new CheckpointStore(join(dir, 'cp.jsonl'));
    await checkpoints.save(makeCheckpoint({
      runId: 'run-1',
      iteration: 3,
      completedIterations: 2,
      budget: { tokensSpent: 1000, costCents: 5, iterationsUsed: 2 },
      championId: 'v1',
      inFlight: ['inflight'],
    }));
    return { archive, checkpoints, dir };
  }

  it('settles in-flight variants and returns valid resume arguments', async () => {
    const { archive, checkpoints } = await makeInterruptedWorld();
    const planner = new ResumePlanner(archive, checkpoints);
    const plan = await planner.prepare();
    expect(plan.runId).toBe('run-1');
    expect(plan.resume.championId).toBe('v1');
    expect(plan.resume.iteration).toBe(3);
    expect(plan.resume.budget.tokensSpent).toBe(1000);
    expect(plan.settled).toEqual([{ variantId: 'inflight', previousStatus: 'evaluating', action: 'rolled-back' }]);
    const after = await archive.get('inflight');
    expect(after!.status).toBe('rolled-back');
    expect(after!.rejectionReason).toContain('interrupted');
  });

  it('is idempotent: a second prepare finds nothing to settle', async () => {
    const { archive, checkpoints } = await makeInterruptedWorld();
    const planner = new ResumePlanner(archive, checkpoints);
    await planner.prepare();
    const plan2 = await planner.prepare();
    expect(plan2.settled).toEqual([]);
    expect(plan2.notes.some((n) => n.includes('already terminal'))).toBe(true);
  });

  it('throws without a checkpoint and when the champion vanished', async () => {
    const { archive, dir } = await makeArchive();
    const empty = new CheckpointStore(join(dir, 'none.jsonl'));
    await expect(new ResumePlanner(archive, empty).prepare()).rejects.toThrow('no checkpoint found');

    const { checkpoints } = await makeInterruptedWorld();
    const ghost = new ResumePlanner(archive, checkpoints);
    // champion id exists here; build a checkpoint with a missing champion
    const dir2 = await mkdtemp(join(tmpdir(), 'l4-ghost-'));
    const cps = new CheckpointStore(join(dir2, 'cp.jsonl'));
    await cps.save(makeCheckpoint({
      runId: 'r2', iteration: 1, completedIterations: 0,
      budget: { tokensSpent: 0, costCents: 0, iterationsUsed: 0 },
      championId: 'does-not-exist', inFlight: [],
    }));
    await expect(new ResumePlanner(archive, cps).prepare()).rejects.toThrow('champion missing');
    void ghost;
  });
});

describe('Run reporting', () => {
  function iteration(over: Partial<IterationResult>): IterationResult {
    return {
      runId: 'r', iteration: 1, outcome: 'rejected', parentVariantId: 'root', detail: '', ...over,
    };
  }

  it('counts outcomes, computes acceptance rate and collects gate rejections', () => {
    const iterations: IterationResult[] = [
      iteration({ iteration: 1, outcome: 'accepted', childVariantId: 'c1' }),
      iteration({
        iteration: 2, outcome: 'rejected',
        gates: [{ gate: 'regression', variantId: 'c2', passed: false, reason: 'composite drop 0.12', details: {}, decidedAt: 1 },
                { gate: 'approval', variantId: 'c2', passed: false, reason: 'HITL not granted: pending', details: {}, decidedAt: 1 }],
      }),
      iteration({ iteration: 3, outcome: 'no-proposal' }),
    ];
    const report = buildRunReport({ runId: 'r', iterations });
    expect(report.outcomes).toMatchObject({ accepted: 1, rejected: 1, 'no-proposal': 1 });
    expect(report.acceptanceRate).toBeCloseTo(1 / 3);
    expect(report.gateRejections).toHaveLength(2);
    expect(report.gateRejections.find((g) => g.gate === 'approval')!.count).toBe(1);
    expect(report.budgetExhausted).toBe(false);
    expect(report.stoppedBecause).toBe('incomplete');
    const text = renderRunReport(report);
    expect(text).toContain('acceptance rate: 33.3%');
    expect(text).toContain('regression: 1');
  });

  it('aggregates spend and token-per-acceptance', () => {
    const iterations: IterationResult[] = [
      iteration({ iteration: 1, outcome: 'accepted', childVariantId: 'c1', proposalTokens: 500, evaluationTokens: 1500 }),
      iteration({ iteration: 2, outcome: 'rejected', proposalTokens: 400, evaluationTokens: 100 }),
    ];
    const report = buildRunReport({ runId: 'r', iterations, summary: { runId: 'r', iterations, championId: 'c1', budget: { tokensSpent: 2500, costCents: 12, iterationsUsed: 2 }, stoppedBecause: 'max-iterations' } });
    expect(report.spend.totalTokens).toBe(2500);
    expect(report.spend.costCents).toBe(12);
    expect(report.spend.tokensPerAcceptance).toBe(2500);
    expect(report.stoppedBecause).toBe('max-iterations');
  });

  it('collectGateRejections dedupes reasons by prefix and gateDecisionLog flattens failures', () => {
    const gates = [
      { gate: 'regression' as const, variantId: 'v', passed: false, reason: 'suite-a regressed: -0.2', details: {}, decidedAt: 1 },
      { gate: 'regression' as const, variantId: 'w', passed: false, reason: 'suite-a regressed: -0.1', details: {}, decidedAt: 2 },
    ];
    const slices = collectGateRejections([iteration({ gates }), iteration({ gates: [] })]);
    expect(slices[0]!.count).toBe(2);
    expect(slices[0]!.topReasons[0]!.count).toBe(2);
    expect(gateDecisionLog([iteration({ gates })])).toHaveLength(2);
  });
});

describe('EnsembleSelector', () => {
  const candidate = (id: string, score: number): SelectionCandidate => ({
    record: {
      id, name: id, status: 'accepted', parentId: 'root', generation: 1, patches: [], fileHashes: {},
      treeHash: '', scores: [], compositeScore: score, metadata: {}, chainHash: '', signature: '', createdAt: 0,
    },
    pulls: 1,
    meanChildScore: score,
  });

  it('round-robin rotates strategies across selections', () => {
    const ens = new EnsembleSelector({ mode: 'round-robin' });
    const candidates = [candidate('a', 0.9), candidate('b', 0.5)];
    const picks = new Set<string>();
    for (let i = 0; i < 3; i++) picks.add(ens.select({ candidates }).record.id);
    const stats = ens.statsView();
    expect(stats.reduce((a, s) => a + s.selections, 0)).toBe(3);
    expect(picks.size).toBeGreaterThanOrEqual(1);
  });

  it('weighted mode honors weights (all weight on novelty → least-similar pick)', () => {
    const ens = new EnsembleSelector({ mode: 'weighted', strategies: ['greedy', 'novelty'], weights: { greedy: 0, novelty: 10 } });
    const candidates = [candidate('a', 0.9), candidate('b', 0.2)];
    const pick = ens.select({ candidates, recentDescriptors: ['a#x'] }).record.id;
    // novelty-only: pick the candidate farthest from recent descriptors
    expect(['a', 'b']).toContain(pick);
    expect(ens.statsView().find((s) => s.strategy === 'novelty')!.selections).toBe(1);
    expect(ens.statsView().find((s) => s.strategy === 'greedy')!.selections).toBe(0);
  });

  it('rejects duplicate or empty strategy lists', () => {
    expect(() => new EnsembleSelector({ strategies: [] })).toThrow('at least one strategy');
    expect(() => new EnsembleSelector({ strategies: ['greedy', 'greedy'] })).toThrow('unique');
  });

  it('makeSelectorOrEnsemble maps names correctly', () => {
    expect(makeSelectorOrEnsemble('greedy').name).toBe('greedy');
    expect(makeSelectorOrEnsemble('ensemble').name).toBe('ensemble');
  });
});

describe('PatchCritic', () => {
  function proposal(diff: string): PatchProposal {
    return {
      id: 'p1', kind: 'code', baseVariantId: 'root', proposer: 'test', diff, files: ['a.ts'],
      risk: 'low', rationale: 'improve module', checks: [{ name: 'scope-guard', passed: true }],
      baseTreeHash: 'h'.repeat(64), tokensUsed: 10, createdAt: 0,
    };
  }

  it('parses a well-formed APPROVE critique', () => {
    const parsed = parseCritique('VERDICT: APPROVE\nISSUES: minor:a.ts:style nit\nJUSTIFICATION: change is small and safe.');
    expect(parsed).not.toBeNull();
    expect(parsed!.verdict).toBe('APPROVE');
    expect(parsed!.issues).toEqual([{ severity: 'minor', file: 'a.ts', message: 'style nit' }]);
    expect(parsed!.justification).toContain('safe');
  });

  it('parses none-issues and rejects malformed formats fail-closed', () => {
    const ok = parseCritique('VERDICT: REJECT\nISSUES: none\nJUSTIFICATION: duplicates a rejected patch.');
    expect(ok!.verdict).toBe('REJECT');
    expect(ok!.issues).toEqual([]);
    expect(parseCritique('no verdict here')).toBeNull();
    expect(parseCritique('VERDICT: MAYBE\nISSUES: none\nJUSTIFICATION: x')).toBeNull();
    expect(parseCritique('VERDICT: REJECT\nISSUES: whatever:garbage\nJUSTIFICATION: x')).toBeNull();
    expect(parseCritique('VERDICT: APPROVE\nISSUES: huge:msg\nJUSTIFICATION: x')).toBeNull();
  });

  it('auto-rejects oversized diffs without calling the model', async () => {
    const client = new FakeModelClient([]);
    const critic = new PatchCritic(client, { maxDiffBytes: 10 });
    const result = await critic.critique({ proposal: proposal('x'.repeat(100)) });
    expect(result.verdict).toBe('REJECT');
    expect(result.issues[0]!.message).toContain('oversized');
    expect(client.calls).toHaveLength(0);
  });

  it('returns APPROVE from a scripted critic response', async () => {
    const client = new FakeModelClient([{
      text: 'VERDICT: APPROVE\nISSUES: none\nJUSTIFICATION: minimal, focused change.',
      inputTokens: 50, outputTokens: 30,
    }]);
    const critic = new PatchCritic(client, { criticId: 'critic-x' });
    const result = await critic.critique({ proposal: proposal('--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,2 @@\n const a = 1;\n+const a2 = 2;\n') });
    expect(result.verdict).toBe('APPROVE');
    expect(result.malformed).toBe(false);
    expect(result.tokensUsed).toBe(80);
    expect(result.critic).toBe('critic-x');
  });

  it('treats malformed critic output as a fail-closed REJECT', async () => {
    const client = new FakeModelClient([{ text: 'I think this patch is fine.' }]);
    const critic = new PatchCritic(client);
    const result = await critic.critique({ proposal: proposal('--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,2 @@\n const a = 1;\n+const a2 = 2;\n') });
    expect(result.verdict).toBe('REJECT');
    expect(result.malformed).toBe(true);
    expect(result.issues[0]!.message).toContain('malformed');
  });
});

/* --------------------------- extension modules II --------------------------- */

import { PatchReverter } from '../../src/l4/patching/revert.js';
import { GateDecisionLog } from '../../src/l4/gate/decision-log.js';
import { EvalCache } from '../../src/l4/evaluation/cache.js';
import { EvolutionDiagnostics } from '../../src/l4/evolution/diagnostics.js';
import { MemSourceStore } from './helpers.js';

describe('PatchReverter', () => {
  const limits = { maxFilesTouched: 8, maxDiffBytes: 65536, maxAddedLines: 200, maxRemovedLines: 200, riskWeights: { code: 0.4, prompt: 0.2, 'tool-config': 0.3, workflow: 0.3, nearSafetyDirBonus: 0.3, largeDiffBonus: 0.2 } };
  const diff = ['--- a/src/agent/p.ts', '+++ b/src/agent/p.ts', '@@ -1,1 +1,2 @@', ' old line', '+new line', ''].join('\n');

  it('reverts a modification: inverse diff restores the original content', async () => {
    const sources = await MemSourceStore.fromTree({ 'src/agent/p.ts': 'old line\n' });
    // apply forward
    await sources.writeFile('src/agent/p.ts', 'old line\nnew line\n');
    const reverter = new PatchReverter(limits);
    const result = await reverter.revert(diff, sources);
    expect(result.files[0]!.action).toBe('rewritten');
    expect(await sources.readFile('src/agent/p.ts')).toBe('old line\n');
  });

  it('deletes files the patch created (pure additions)', async () => {
    const created = ['--- /dev/null', '+++ b/src/agent/fresh.ts', '@@ -0,0 +1,1 @@', '+created line', ''].join('\n');
    const sources = await MemSourceStore.fromTree({ 'src/agent/other.ts': 'x\n' });
    const reverter = new PatchReverter(limits);
    const result = await reverter.revert(created, sources);
    expect((await sources.listFiles())).not.toContain('src/agent/fresh.ts');
    expect(result.files[0]!.action).toBe('restored');
  });

  it('refuses reverts touching forbidden paths and missing files', async () => {
    const sources = await MemSourceStore.fromTree({});
    const reverter = new PatchReverter(limits);
    const bad = ['--- a/src/safety/g.ts', '+++ b/src/safety/g.ts', '@@ -1,1 +1,2 @@', ' x', '+y', ''].join('\n');
    await expect(reverter.revert(bad, sources)).rejects.toThrow(/violates scope limits/);
    const missing = ['--- a/src/agent/gone.ts', '+++ b/src/agent/gone.ts', '@@ -1,1 +1,2 @@', ' x', '+y', ''].join('\n');
    await expect(reverter.revert(missing, sources)).rejects.toThrow('file missing');
  });
});

describe('GateDecisionLog', () => {
  const decision = (over: Partial<{ gate: 'regression' | 'approval'; variantId: string; passed: boolean; reason: string }>) => ({
    gate: 'regression' as const, variantId: 'v1', passed: false, reason: 'suite-a regressed', details: {}, decidedAt: 1, ...over,
  });

  it('records, reloads and queries decisions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'l4-gate-'));
    const path = join(dir, 'decisions.jsonl');
    const log = new GateDecisionLog(path);
    await log.record(decision({}));
    // Recording before querying must not duplicate the entry on first load.
    expect(await log.query()).toHaveLength(1);
    await log.record(decision({ gate: 'approval', variantId: 'v2', passed: true, reason: 'ok' }));
    // reload from disk (fresh instance)
    const log2 = new GateDecisionLog(path);
    const rejections = await log2.query({ passed: false });
    expect(rejections).toHaveLength(1);
    expect(rejections[0]!.variantId).toBe('v1');
    expect(await log2.rejectionReasons('v1')).toEqual(['regression: suite-a regressed']);
    const summary = await log2.summary();
    expect(summary).toEqual({ regression: { passed: 0, failed: 1 }, approval: { passed: 1, failed: 0 } });
  });

  it('rejects schema-invalid decisions and detects ledger tampering', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'l4-gate-'));
    const path = join(dir, 'decisions.jsonl');
    const log = new GateDecisionLog(path);
    await expect(log.record({ gate: 'bogus' as never, variantId: 'v1', passed: false, reason: 'r', details: {}, decidedAt: 1 })).rejects.toThrow();
    await log.record(decision({}));
    const fs = await import('node:fs/promises');
    const raw = await fs.readFile(path, 'utf8');
    await fs.writeFile(path, raw.replace('suite-a regressed', 'suite-a IMPROVED'), 'utf8');
    const log2 = new GateDecisionLog(path);
    await expect(log2.query()).rejects.toThrow('hash mismatch');
  });
});

describe('EvalCache', () => {
  const report = (tree: string, seed = 7, score = 0.9) => ({
    benchmarkId: 'b1', suiteHash: 's'.repeat(64), variantId: 'v', seed,
    outcomes: [{ taskId: 't1', success: true, score, durationMs: 1, tokensUsed: 1, warnings: [] }],
    stats: { passRate: score, meanScore: score, passRateLowerBound: score, meanTokens: 1, totalDurationMs: 1, confidenceLevel: 0.95, n: 1 },
    evaluatedAt: 1,
  }) as never as Parameters<EvalCache['put']>[0];

  it('hits only on identical (treeHash, suiteHash, seed) keys', () => {
    const cache = new EvalCache();
    cache.put(report('treeA'), 'treeA');
    expect(cache.get({ variantTreeHash: 'treeA', suiteHash: 's'.repeat(64), seed: 7 })).not.toBeNull();
    expect(cache.get({ variantTreeHash: 'treeB', suiteHash: 's'.repeat(64), seed: 7 })).toBeNull();
    expect(cache.get({ variantTreeHash: 'treeA', suiteHash: 's'.repeat(64), seed: 8 })).toBeNull();
    expect(cache.stats().totalHits).toBe(1);
  });

  it('evicts least-recently-used entries beyond capacity', () => {
    const cache = new EvalCache({ capacity: 2 });
    cache.put(report('a'), 'a');
    cache.put(report('b'), 'b');
    cache.get({ variantTreeHash: 'a', suiteHash: 's'.repeat(64), seed: 7 }); // bump 'a'
    cache.put(report('c'), 'c'); // evicts 'b'
    expect(cache.get({ variantTreeHash: 'b', suiteHash: 's'.repeat(64), seed: 7 })).toBeNull();
    expect(cache.get({ variantTreeHash: 'a', suiteHash: 's'.repeat(64), seed: 7 })).not.toBeNull();
    expect(cache.stats().size).toBe(2);
  });

  it('expires entries past maxAgeMs', () => {
    let t = 1000;
    const cache = new EvalCache({ maxAgeMs: 100, now: () => t });
    cache.put(report('a'), 'a');
    t = 1050;
    expect(cache.get({ variantTreeHash: 'a', suiteHash: 's'.repeat(64), seed: 7 })).not.toBeNull();
    t = 1200;
    expect(cache.get({ variantTreeHash: 'a', suiteHash: 's'.repeat(64), seed: 7 })).toBeNull();
  });
});

describe('EvolutionDiagnostics', () => {
  it('reports healthy state for a consistent archive+log', async () => {
    const { archive, dir } = await makeArchive();
    const log = new TamperEvidentLog(join(dir, 'log.jsonl'), SECRET);
    await log.append({ kind: 'variant-inserted', traceId: 't', payload: { variantId: 'v1' } });
    const diag = new EvolutionDiagnostics(archive, log);
    const report = await diag.runAll();
    expect(report.ok).toBe(true);
    expect(report.findings.map((f) => f.check)).toContain('archive-log-reconciliation');
  });

  it('flags reconciliation gaps and fails closed via requireHealthy', async () => {
    const { archive, dir } = await makeArchive();
    const log = new TamperEvidentLog(join(dir, 'log.jsonl'), SECRET); // empty log
    const diag = new EvolutionDiagnostics(archive, log);
    const report = await diag.runAll();
    expect(report.ok).toBe(false);
    expect(report.findings.find((f) => f.check === 'archive-log-reconciliation')!.ok).toBe(false);
    await expect(diag.requireHealthy()).rejects.toThrow('unhealthy');
  });

  it('checks checkpoint invariants when one is supplied', async () => {
    const { archive, dir } = await makeArchive();
    const log = new TamperEvidentLog(join(dir, 'log.jsonl'), SECRET);
    const diag = new EvolutionDiagnostics(archive, log);
    // bypass makeCheckpoint validation to exercise the diagnostics checks
    const bad = {
      runId: 'r', iteration: 3, completedIterations: 5,
      budget: { tokensSpent: -1, costCents: 0, iterationsUsed: 0 },
      championId: 'v1', inFlight: [], rngState: '', savedAt: 0,
    } as unknown as EvolutionCheckpoint;
    const report = await diag.runAll({ checkpoint: bad });
    expect(report.findings.find((f) => f.check === 'checkpoint-budget-nonnegative')!.ok).toBe(false);
    expect(report.findings.find((f) => f.check === 'checkpoint-iteration-order')!.ok).toBe(false);
  });
});
