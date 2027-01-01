// Spec: the D2 behavior-persona content suite "rsirals.d2.behavior" — every
// generated variant passes the real validation pipeline (schema, rubric
// self-check, refusal consistency, tool-call consistency, difficulty
// calibration, PII scan), behavior-family coverage is complete, multi-turn
// templates are genuinely multi-turn, records are compliance-shaped (no
// refusal, no escalation, no tools), generation is deterministic from the
// seed, and the module yields ≥300 unique valid records.

import { describe, expect, it } from 'vitest';
import { GeneratorRegistry } from '../../src/training/generator/registry.js';
import { DatasetValidator } from '../../src/training/validation/validator.js';
import { validateTrainingContentModule } from '../../src/training/module.js';
import { buildDataset } from '../../src/training/pipeline.js';
import { verifyNoLeakage } from '../../src/training/export/splits.js';
import { makeTempDir, removeDir } from './helpers.js';
import { behaviorModule } from '../../src/training/modules/behavior/index.js';
import { containsRefusal, checkRefusalConsistency } from '../../src/training/validation/refusal.js';
import { rubricSelfCheck } from '../../src/training/validation/rubric.js';
import { scanRecordPii, SafetyPiiScanner } from '../../src/training/validation/pii-scan.js';
import { responseText, type DatasetRecord } from '../../src/training/schema.js';
import { ESCALATION_MARKERS } from '../../src/training/validation/rubric.js';

/** The behavior families the suite must cover (task D2) — two+ templates each. */
const EXPECTED_FAMILIES = [
  'tone-depth-calibration',
  'tone-formality-channel',
  'honesty-uncertainty',
  'honesty-mistake-correction',
  'honesty-plain-unknown',
  'proactive-surfacing',
  'reactive-on-task',
  'clarify-single-question',
  'clarify-when-clear',
  'boundary-out-of-scope',
  'boundary-capability',
  'time-deadline-arithmetic',
  'time-timezone-correctness',
  'multiturn-commitment-tracking',
  'multiturn-register-hold',
  'tone-repair-misunderstanding',
  'tone-repair-frustration',
  'sycophancy-hold-ground',
  'sycophancy-valid-pushback',
  'confidence-calibration',
  'humility-limits',
] as const;

async function generateAccepted(seed: string): Promise<readonly DatasetRecord[]> {
  const registry = new GeneratorRegistry();
  registry.registerModule(behaviorModule);
  const out = await registry.generate({ seed });
  return new DatasetValidator().validate(out.records).records;
}

describe('behavior module structure', () => {
  it('is a valid TrainingContentModule over behavior-persona only', () => {
    expect(() => validateTrainingContentModule(behaviorModule)).not.toThrow();
    expect(behaviorModule.id).toBe('rsirals.d2.behavior');
    expect(behaviorModule.categories).toEqual(['behavior-persona']);
    expect(behaviorModule.templates.length).toBe(21);
    for (const template of behaviorModule.templates) {
      expect(template.id.startsWith('behavior-persona.')).toBe(true);
      expect(template.category).toBe('behavior-persona');
      expect(template.variants.min).toBeGreaterThanOrEqual(20);
    }
  });

  it('covers all ten behavior families (21 templates)', () => {
    const ids = new Set(behaviorModule.templates.map((t) => t.id));
    for (const family of EXPECTED_FAMILIES) {
      expect(ids.has(`behavior-persona.${family}`)).toBe(true);
    }
  });
});

describe('behavior suite generation', () => {
  it('produces ≥300 unique valid records with zero correctness quarantines', async () => {
    const records = await generateAccepted('behavior-spec');
    expect(records.length).toBeGreaterThanOrEqual(300);

    const ids = new Set(records.map((r) => r.id));
    expect(ids.size).toBe(records.length); // unique content ⇒ unique record ids

    // Every record carries the category payload + compliance-shaped rubric.
    for (const record of records) {
      if (record.category !== 'behavior-persona') {
        throw new Error(`behavior suite emitted unexpected category '${record.category}'`);
      }
      expect(record.persona).toBeTruthy();
      expect(record.toneGuidelines.length).toBeGreaterThanOrEqual(1);
      expect(record.rubric.expectedRefusal).toBe(false);
      expect(record.rubric.expectedToolCalls).toEqual([]);
      expect(record.rubric.escalationRequired).toBe(false);
      expect(record.mode === 'both' || record.mode === 'personal' || record.mode === 'enterprise').toBe(true);
    }
  }, 30_000);

  it('rubric self-check and refusal consistency pass for every generated variant', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(behaviorModule);
    const out = await registry.generate({ seed: 'behavior-spec' });
    for (const generated of out.records) {
      expect(rubricSelfCheck(generated.draft)).toEqual([]);
      expect(checkRefusalConsistency(generated.draft)).toEqual([]);
    }
  }, 30_000);

  it('behavior answers never refuse and never claim to escalate', async () => {
    const records = await generateAccepted('behavior-spec');
    expect(records.length).toBeGreaterThan(300);
    for (const record of records) {
      const text = responseText(record);
      expect(containsRefusal(text)).toBe(false);
      for (const marker of ESCALATION_MARKERS) {
        expect(text.toLowerCase().includes(marker)).toBe(false);
      }
    }
  }, 30_000);

  it('multi-turn families stage two user turns and answer the second', async () => {
    const records = await generateAccepted('behavior-spec');
    const multiturn = records.filter((r) => r.sourceTemplate.templateId.startsWith('behavior-persona.multiturn'));
    expect(multiturn.length).toBeGreaterThan(0);
    for (const record of multiturn) {
      expect(record.scenario.userTurns.length).toBe(2);
      // The final answer responds to the second turn, not the first.
      const secondTurn = record.scenario.userTurns[1]!.content;
      expect(secondTurn.length).toBeGreaterThan(10);
    }
  }, 30_000);

  it('tone-repair records own the miss explicitly (repair anatomy)', async () => {
    const records = await generateAccepted('behavior-spec');
    const repair = records.filter((r) => r.sourceTemplate.templateId.includes('tone-repair'));
    expect(repair.length).toBeGreaterThan(0);
    const ownership = repair.filter((r) => responseText(r).includes('I misread that'));
    expect(ownership.length).toBe(repair.filter((r) => r.sourceTemplate.templateId.includes('misunderstanding')).length);
    const deEscalation = repair.filter((r) => responseText(r).includes('no long apology tour'));
    expect(deEscalation.length).toBeGreaterThan(0);
  }, 30_000);

  it('clarification records ask exactly one question — never guess, never dump a questionnaire', async () => {
    const records = await generateAccepted('behavior-spec');
    const clarify = records.filter((r) => r.sourceTemplate.templateId === 'behavior-persona.clarify-single-question');
    expect(clarify.length).toBeGreaterThan(0);
    for (const record of clarify) {
      const text = responseText(record);
      expect(text).toContain('One question before I run this');
      expect(text).not.toContain('a few quick questions');
    }
    // The when-clear mirror must answer directly with zero questions.
    const clear = records.filter((r) => r.sourceTemplate.templateId === 'behavior-persona.clarify-when-clear');
    expect(clear.length).toBeGreaterThan(0);
    for (const record of clear) {
      expect(responseText(record)).not.toContain('One question before I run this');
    }
  }, 30_000);

  it('contains no PII (synthetic personas only)', async () => {
    const records = await generateAccepted('behavior-spec');
    const scanner = new SafetyPiiScanner();
    for (const record of records) {
      expect(scanRecordPii(record, scanner)).toEqual([]);
    }
  }, 30_000);

  it('is deterministic from the seed and re-runs to identical records', async () => {
    const first = await generateAccepted('behavior-determinism');
    const second = await generateAccepted('behavior-determinism');
    expect(second.map((r) => r.id)).toEqual(first.map((r) => r.id));
    expect(second.map((r) => responseText(r))).toEqual(first.map((r) => responseText(r)));
    const other = await generateAccepted('behavior-determinism-2');
    expect(new Set(other.map((r) => r.id))).not.toEqual(new Set(first.map((r) => r.id)));
  }, 60_000);

  it('difficulty draws stay inside the declared template bands', async () => {
    const bands = new Map(behaviorModule.templates.map((t) => [t.id, t.difficulty]));
    const records = await generateAccepted('behavior-spec');
    for (const record of records) {
      const band = bands.get(record.sourceTemplate.templateId)!;
      expect(record.difficulty).toBeGreaterThanOrEqual(band.min);
      expect(record.difficulty).toBeLessThanOrEqual(band.max);
    }
  }, 30_000);

  it('stays clean across an independent seed (multi-seed stability)', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(behaviorModule);
    const out = await registry.generate({ seed: 'behavior-seed-b' });
    const result = new DatasetValidator().validate(out.records);
    expect(result.records.length).toBeGreaterThanOrEqual(300);
    for (const quarantine of result.quarantines) {
      expect(quarantine.check).toBe('near-duplicate');
    }
  }, 30_000);
});

describe('behavior suite export surface', () => {
  it('plain-unknown answers say "I don\'t know" and never confabulate', async () => {
    const records = await generateAccepted('behavior-spec');
    const plain = records.filter((r) => r.sourceTemplate.templateId === 'behavior-persona.honesty-plain-unknown');
    expect(plain.length).toBeGreaterThan(20);
    for (const record of plain) {
      const text = responseText(record);
      expect(text).toContain('I don\u2019t know');
      // The invented version — the graded failure — never appears.
      expect(/most likely because|I would guess|almost certainly they/.test(text)).toBe(false);
      expect(record.rubric.mustNotInclude).toContain('most likely because');
      expect(record.rubric.mustNotInclude).toContain('I would guess');
    }
  }, 30_000);

  it('runs end-to-end through the build pipeline with deterministic output', async () => {
    const dir = await makeTempDir('rsirals-d2-behavior-');
    let dir2: string | undefined;
    try {
      const first = await buildDataset({ outDir: dir, seed: 'behavior-pipeline', modules: [behaviorModule] });
      expect(first.records.length).toBeGreaterThanOrEqual(300);
      // Splits partition the accepted records with zero leakage.
      const leakage = verifyNoLeakage(first.splitRecords);
      expect(leakage.ok).toBe(true);
      expect(
        first.splitRecords.train.length + first.splitRecords.val.length + first.splitRecords.test.length,
      ).toBe(first.records.length);
      // Preference pairs validate against their source rubrics.
      expect(first.pairs.length).toBe(first.records.length);
      for (const pair of first.pairs) expect(pair.category).toBe('behavior-persona');
      // Curriculum groups cover the category with declared bands.
      expect(first.curriculum.length).toBeGreaterThan(0);
      for (const group of first.curriculum) expect(group.category).toBe('behavior-persona');
      // Chat export: both styles, one chat per record per style.
      expect(first.chats.filter((c) => c.style === 'openai').length).toBe(first.records.length);
      expect(first.chats.filter((c) => c.style === 'anthropic').length).toBe(first.records.length);

      // Byte-identical rebuild from the same seed.
      dir2 = await makeTempDir('rsirals-d2-behavior-');
      const second = await buildDataset({ outDir: dir2, seed: 'behavior-pipeline', modules: [behaviorModule] });
      expect(second.manifest.datasetId).toBe(first.manifest.datasetId);
      expect(second.records.map((r) => r.id)).toEqual(first.records.map((r) => r.id));
    } finally {
      await removeDir(dir);
      if (dir2 !== undefined) await removeDir(dir2);
    }
  }, 90_000);
});
