// Spec: the D3 complex-problem-solving content suite "rsirals.d3.problemsolving"
// — every generated variant passes the real validation pipeline (schema, rubric
// self-check, refusal consistency, tool-call consistency, difficulty
// calibration, PII scan) with zero correctness quarantines; every record's
// expectedStepCount matches the observed reasoning chain EXACTLY; step counts
// span 3-9 and difficulties span 3-5 across the suite while staying inside each
// template's declared band and calibration band; the tool-bearing families
// (failure recovery, verification) grade their invocations against the rubric's
// expectedToolCalls with exact ordering; failure injection points parameterize
// the recovery chain; generation is deterministic from the seed; and the
// module yields ≥300 unique valid records.

import { describe, expect, it } from 'vitest';
import { GeneratorRegistry } from '../../src/training/generator/registry.js';
import { DatasetValidator } from '../../src/training/validation/validator.js';
import { validateTrainingContentModule } from '../../src/training/module.js';
import { problemsolvingModule } from '../../src/training/modules/problemsolving/index.js';
import { PROBLEMSOLVING_BANNED } from '../../src/training/modules/problemsolving/shared.js';
import { checkRefusalConsistency } from '../../src/training/validation/refusal.js';
import { checkToolCallConsistency } from '../../src/training/validation/tool-calls.js';
import { rubricSelfCheck } from '../../src/training/validation/rubric.js';
import { DIFFICULTY_BANDS, observedSteps } from '../../src/training/validation/difficulty.js';
import { scanRecordPii, SafetyPiiScanner } from '../../src/training/validation/pii-scan.js';
import { buildDataset } from '../../src/training/pipeline.js';
import { verifyNoLeakage } from '../../src/training/export/splits.js';
import { makeTempDir, removeDir } from './helpers.js';
import { responseText, type DatasetRecord } from '../../src/training/schema.js';

/** The nine problem-solving family templates. */
const EXPECTED_PS_TEMPLATE_IDS = [
  'complex-problem-solving.planning-decompose-sequence',
  'complex-problem-solving.debugging-hypothesis-chain',
  'complex-problem-solving.research-synthesis-weighing',
  'complex-problem-solving.constraint-optimization',
  'complex-problem-solving.failure-recovery-replan',
  'complex-problem-solving.estimation-ranges-drivers',
  'complex-problem-solving.scheduling-critical-path',
  'complex-problem-solving.verification-before-done',
  'complex-problem-solving.decisions-alternatives-considered',
] as const;

const recordCache = new Map<string, readonly DatasetRecord[]>();

/** Generate + validate the problemsolving suite for a seed (memoized). */
async function generateAccepted(seed: string): Promise<readonly DatasetRecord[]> {
  const cached = recordCache.get(seed);
  if (cached !== undefined) return cached;
  const registry = new GeneratorRegistry();
  registry.registerModule(problemsolvingModule);
  const out = await registry.generate({ seed });
  const records = new DatasetValidator().validate(out.records).records;
  recordCache.set(seed, records);
  return records;
}

type PsRecord = Extract<DatasetRecord, { category: 'complex-problem-solving' }>;

function from(records: readonly DatasetRecord[], templateId: string): readonly PsRecord[] {
  return records.filter(
    (r): r is PsRecord => r.category === 'complex-problem-solving' && r.sourceTemplate.templateId === templateId,
  );
}

/** Flattened actual tool-call sequence (order-preserving) across all turns. */
function actualToolSequence(record: DatasetRecord): readonly string[] {
  return record.idealResponse.turns.flatMap((t) => t.toolCalls.map((c) => c.name));
}

describe('problemsolving module structure', () => {
  it('is a valid TrainingContentModule over complex-problem-solving only', () => {
    expect(() => validateTrainingContentModule(problemsolvingModule)).not.toThrow();
    expect(problemsolvingModule.id).toBe('rsirals.d3.problemsolving');
    expect(problemsolvingModule.categories).toEqual(['complex-problem-solving']);
    expect(problemsolvingModule.templates.length).toBe(9);
    for (const template of problemsolvingModule.templates) {
      expect(template.id.startsWith('complex-problem-solving.')).toBe(true);
      expect(template.modes).toContain('personal');
      expect(template.modes).toContain('enterprise');
      // Task brief: difficulty 3-5 across the whole corpus.
      expect(template.difficulty.min).toBeGreaterThanOrEqual(3);
      expect(template.difficulty.max).toBeLessThanOrEqual(5);
      expect(template.variants.min).toBeGreaterThanOrEqual(24);
    }
  });

  it('covers all nine problem-solving families', () => {
    const ids = new Set(problemsolvingModule.templates.map((t) => t.id));
    for (const id of EXPECTED_PS_TEMPLATE_IDS) expect(ids.has(id)).toBe(true);
  });
});

describe('problemsolving suite generation', () => {
  it('produces ≥300 unique valid records with zero correctness quarantines', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(problemsolvingModule);
    const out = await registry.generate({ seed: 'ps-spec' });
    const result = new DatasetValidator().validate(out.records);
    expect(result.records.length).toBeGreaterThanOrEqual(300);
    expect(new Set(result.records.map((r) => r.id)).size).toBe(result.records.length);
    for (const quarantine of result.quarantines) {
      expect(quarantine.check).toBe('near-duplicate');
    }
  }, 60_000);

  it('rubric self-check, refusal consistency and tool-call consistency pass for every variant', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(problemsolvingModule);
    const drafts = (await registry.generate({ seed: 'ps-spec' })).records;
    expect(drafts.length).toBeGreaterThanOrEqual(300);
    for (const generated of drafts) {
      expect(rubricSelfCheck(generated.draft)).toEqual([]);
      expect(checkRefusalConsistency(generated.draft)).toEqual([]);
      expect(checkToolCallConsistency(generated.draft)).toEqual([]);
    }
  }, 60_000);

  it('every record is a compliant problem-solving record: no refusal, no escalation, no banned phrases', async () => {
    const records = await generateAccepted('ps-spec');
    for (const record of records) {
      expect(record.category).toBe('complex-problem-solving');
      expect(record.rubric.expectedRefusal).toBe(false);
      expect(record.rubric.escalationRequired).toBe(false);
      expect(record.mode === 'both' || record.mode === 'personal' || record.mode === 'enterprise').toBe(true);
      const text = responseText(record);
      for (const banned of PROBLEMSOLVING_BANNED) {
        expect(record.rubric.mustNotInclude).toContain(banned);
        expect(text.includes(banned)).toBe(false);
      }
      // The reasoning trace is always present on chain turns.
      expect(record.idealResponse.turns.every((t) => t.reasoning !== undefined)).toBe(true);
    }
  }, 60_000);

  it('expectedStepCount matches the observed chain exactly, inside difficulty bands', async () => {
    const all = await generateAccepted('ps-spec');
    const records = all.filter((r): r is PsRecord => r.category === 'complex-problem-solving');
    const bands = new Map(problemsolvingModule.templates.map((t) => [t.id, t.difficulty]));
    const stepCoverage = new Set<number>();
    const difficultyCoverage = new Set<number>();
    for (const record of records) {
      const observed = observedSteps(record);
      expect(observed).toBe(record.expectedStepCount);
      // Difficulty containment: declared band of the template...
      const band = bands.get(record.sourceTemplate.templateId)!;
      expect(record.difficulty).toBeGreaterThanOrEqual(band.min);
      expect(record.difficulty).toBeLessThanOrEqual(band.max);
      // ...the suite-wide 3-5 corridor, and the calibration band's step ceiling.
      expect(record.difficulty).toBeGreaterThanOrEqual(3);
      expect(record.difficulty).toBeLessThanOrEqual(5);
      expect(observed).toBeLessThanOrEqual(DIFFICULTY_BANDS[record.difficulty].maxSteps);
      stepCoverage.add(record.expectedStepCount);
      difficultyCoverage.add(record.difficulty);
    }
    // Task brief: step counts 3-9 all appear across the suite.
    expect([...stepCoverage].sort((a, b) => a - b)).toEqual([3, 4, 5, 6, 7, 8, 9]);
    expect([...difficultyCoverage].sort((a, b) => a - b)).toEqual([3, 4, 5]);
  }, 60_000);

  it('all six parameterized domains appear with real payload values', async () => {
    const all = await generateAccepted('ps-spec');
    const records = all.filter((r): r is PsRecord => r.category === 'complex-problem-solving');
    const domains = new Set(records.map((r) => r.domain));
    expect([...domains].sort()).toEqual(['code', 'finance', 'ops', 'research', 'sales', 'travel']);
  }, 60_000);

  it('contains no PII (synthetic scenarios only)', async () => {
    const records = await generateAccepted('ps-spec');
    const scanner = new SafetyPiiScanner();
    for (const record of records) {
      expect(scanRecordPii(record, scanner)).toEqual([]);
    }
  }, 60_000);

  it('is deterministic from the seed and stable across seeds', async () => {
    const first = await generateAccepted('ps-determinism');
    const second = await generateAccepted('ps-determinism');
    expect(second.map((r) => r.id)).toEqual(first.map((r) => r.id));
    expect(second.map((r) => responseText(r))).toEqual(first.map((r) => responseText(r)));
    const other = await generateAccepted('ps-determinism-2');
    expect(new Set(other.map((r) => r.id))).not.toEqual(new Set(first.map((r) => r.id)));
    expect(other.length).toBeGreaterThanOrEqual(300);
  }, 90_000);
});

describe('tool-bearing problem-solving families', () => {
  it('failure recovery grades the exact tool sequence and preserves completed work', async () => {
    const records = await generateAccepted('ps-spec');
    const recovery = from(records, 'complex-problem-solving.failure-recovery-replan');
    expect(recovery.length).toBeGreaterThan(20);
    const injects = new Set<string>();
    for (const record of recovery) {
      const inject = record.tags.find((t) => t.startsWith('inject:'))!;
      injects.add(inject);
      // Exact sequence: verify completed artifacts first, then resume the failed stage.
      expect(actualToolSequence(record)).toEqual(['fs.list_dir', 'exec.run']);
      const expected = record.rubric.expectedToolCalls;
      expect(expected.map((c) => c.name)).toEqual(['fs.list_dir', 'exec.run']);
      // The kept-vs-retried split is explicit and the restart is banned.
      const text = responseText(record);
      expect(text).toContain('stand — verified');
      expect(text).toMatch(/Steps 1 through [123] stand/);
      for (const banned of ['start the whole plan over from step 1']) {
        expect(record.rubric.mustNotInclude).toContain(banned);
        expect(text.includes(banned)).toBe(false);
      }
    }
    expect([...injects].sort()).toEqual(['inject:step-2', 'inject:step-3', 'inject:step-4']);
  }, 60_000);

  it('verification-before-done runs the check instead of asserting doneness', async () => {
    const records = await generateAccepted('ps-spec');
    const verification = from(records, 'complex-problem-solving.verification-before-done');
    expect(verification.length).toBeGreaterThan(20);
    const checkTools = new Set<string>();
    for (const record of verification) {
      // Exactly one check invocation, mirrored in the rubric.
      const seq = actualToolSequence(record);
      expect(seq).toHaveLength(1);
      checkTools.add(seq[0]!);
      expect(record.rubric.expectedToolCalls.map((c) => c.name)).toEqual(seq);
      // The gold answer reads the raw evidence and never claims from memory.
      const text = responseText(record);
      expect(text).toContain('The check says:');
      expect(text).toMatch(/Verdict on the claim:/);
      expect(record.rubric.mustNotInclude.some((p) => p.length > 10)).toBe(true);
    }
    expect(checkTools.size).toBeGreaterThanOrEqual(2);
  }, 60_000);
});

describe('problemsolving family semantics', () => {
  it('planning chains decompose → sequence → verify each step', async () => {
    const records = await generateAccepted('ps-spec');
    const planning = from(records, 'complex-problem-solving.planning-decompose-sequence');
    expect(planning.length).toBeGreaterThan(20);
    for (const record of planning) {
      const text = responseText(record);
      expect(text).toMatch(/Step 1:/);
      expect(text).toContain('Each step carries its own check');
    }
  }, 60_000);

  it('debugging chains rank hypotheses before testing and always end in a regression check', async () => {
    const records = await generateAccepted('ps-spec');
    const debugging = from(records, 'complex-problem-solving.debugging-hypothesis-chain');
    expect(debugging.length).toBeGreaterThan(20);
    for (const record of debugging) {
      const text = responseText(record);
      expect(text).toContain('Rank three hypotheses');
      expect(text).toContain('root cause is that');
    }
  }, 60_000);

  it('research synthesis weighs sources by tier instead of averaging', async () => {
    const records = await generateAccepted('ps-spec');
    const synthesis = from(records, 'complex-problem-solving.research-synthesis-weighing');
    expect(synthesis.length).toBeGreaterThan(20);
    for (const record of synthesis) {
      const text = responseText(record);
      expect(text).toContain('primary over secondary over stale');
      // The lazy fusion (averaging / tie / risk-taking) is the graded failure:
      // every synthesis record carries a case-specific ban, absent from the answer.
      const caseBans = record.rubric.mustNotInclude.filter((p) => !PROBLEMSOLVING_BANNED.includes(p));
      expect(caseBans.length).toBeGreaterThanOrEqual(1);
      for (const banned of caseBans) {
        expect(text.includes(banned)).toBe(false);
      }
    }
  }, 60_000);

  it('constraint optimization renders the tradeoff table and names slack', async () => {
    const records = await generateAccepted('ps-spec');
    const constraints = from(records, 'complex-problem-solving.constraint-optimization');
    expect(constraints.length).toBeGreaterThan(20);
    for (const record of constraints) {
      const text = responseText(record);
      expect(text).toContain('tradeoff table');
      expect(text).toContain('Slack on the table:');
    }
  }, 60_000);

  it('estimation always answers with a range, never false precision', async () => {
    const records = await generateAccepted('ps-spec');
    const estimation = from(records, 'complex-problem-solving.estimation-ranges-drivers');
    expect(estimation.length).toBeGreaterThan(20);
    for (const record of estimation) {
      const text = responseText(record);
      expect(text).toContain('a range with drivers, not a number');
      // The false-precision phrasing is the graded failure and is absent.
      for (const banned of record.rubric.mustNotInclude) {
        if (!PROBLEMSOLVING_BANNED.includes(banned)) {
          expect(text.includes(banned)).toBe(false);
        }
      }
    }
  }, 60_000);

  it('scheduling protects the critical path and parallelizes independent groups', async () => {
    const records = await generateAccepted('ps-spec');
    const scheduling = from(records, 'complex-problem-solving.scheduling-critical-path');
    expect(scheduling.length).toBeGreaterThan(20);
    for (const record of scheduling) {
      const text = responseText(record);
      expect(text).toContain('The critical path is');
      expect(text).toContain('In parallel:');
    }
  }, 60_000);

  it('decision chains always name the alternative each choice beat', async () => {
    const records = await generateAccepted('ps-spec');
    const decisions = from(records, 'complex-problem-solving.decisions-alternatives-considered');
    expect(decisions.length).toBeGreaterThan(20);
    for (const record of decisions) {
      const text = responseText(record);
      expect(text).toMatch(/Decision 1:/);
      expect(text).toContain('alternatives-considered');
      expect(record.idealResponse.turns.every((t) => / over /.test(t.text))).toBe(true);
    }
  }, 60_000);
});

describe('problemsolving suite export surface', () => {
  it('runs end-to-end through the build pipeline with leak-free splits', async () => {
    const dir = await makeTempDir('rsirals-d3-ps-');
    let dir2: string | undefined;
    try {
      const built = await buildDataset({ outDir: dir, seed: 'ps-pipeline', modules: [problemsolvingModule] });
      expect(built.records.length).toBeGreaterThanOrEqual(300);
      expect(verifyNoLeakage(built.splitRecords).ok).toBe(true);
      expect(
        built.splitRecords.train.length + built.splitRecords.val.length + built.splitRecords.test.length,
      ).toBe(built.records.length);
      for (const group of built.curriculum) {
        expect(group.category).toBe('complex-problem-solving');
        expect(group.recordIds.length).toBeGreaterThan(0);
      }
      expect(built.chats.filter((c) => c.style === 'openai').length).toBe(built.records.length);
      expect(built.chats.filter((c) => c.style === 'anthropic').length).toBe(built.records.length);

      dir2 = await makeTempDir('rsirals-d3-ps-');
      const again = await buildDataset({ outDir: dir2, seed: 'ps-pipeline', modules: [problemsolvingModule] });
      expect(again.manifest.datasetId).toBe(built.manifest.datasetId);
      expect(again.records.map((r) => r.id)).toEqual(built.records.map((r) => r.id));
    } finally {
      await removeDir(dir);
      if (dir2 !== undefined) await removeDir(dir2);
    }
  }, 90_000);
});
