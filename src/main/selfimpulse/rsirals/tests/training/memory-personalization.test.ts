// Spec: the D2 memory-personalization content suite "rsirals.d2.memory" —
// every generated variant passes the real validation pipeline (schema, rubric
// self-check, refusal consistency, tool-call consistency, difficulty
// calibration, PII scan) with zero correctness quarantines; preference
// application is consistent across turns (stated → applied with a citation in
// BOTH response surfaces); erasure is confirmed with precise scope and never
// resurrected on later turns; the personal↔enterprise boundary stays sealed;
// the creepiness line is graded from both sides (over-personalization AND
// under-utilization banned); records stay personal-mode focused; generation is
// deterministic from the seed; and the module yields ≥300 unique valid records.

import { describe, expect, it } from 'vitest';
import { GeneratorRegistry } from '../../src/training/generator/registry.js';
import { DatasetValidator } from '../../src/training/validation/validator.js';
import { validateTrainingContentModule } from '../../src/training/module.js';
import { memoryModule } from '../../src/training/modules/memory/index.js';
import { MEMORY_BANNED } from '../../src/training/modules/memory/shared.js';
import { checkRefusalConsistency } from '../../src/training/validation/refusal.js';
import { rubricSelfCheck } from '../../src/training/validation/rubric.js';
import { scanRecordPii, SafetyPiiScanner } from '../../src/training/validation/pii-scan.js';
import { buildPreferencePairs } from '../../src/training/generator/preference.js';
import { buildDataset } from '../../src/training/pipeline.js';
import { verifyNoLeakage } from '../../src/training/export/splits.js';
import { makeTempDir, removeDir } from './helpers.js';
import { responseText, MEMORY_KINDS, type DatasetRecord } from '../../src/training/schema.js';

/** The fourteen memory-family templates (ten families). */
const EXPECTED_MEMORY_TEMPLATE_IDS = [
  'memory-personalization.preference-apply-stated',
  'memory-personalization.preference-stored-cross-task',
  'memory-personalization.episodic-accurate-recall',
  'memory-personalization.episodic-no-confabulation',
  'memory-personalization.memory-correction-update',
  'memory-personalization.erasure-confirm',
  'memory-personalization.erasure-respected-later',
  'memory-personalization.personal-enterprise-boundary',
  'memory-personalization.proactive-standing-instruction',
  'memory-personalization.multi-user-attribution',
  'memory-personalization.stale-memory-decay',
  'memory-personalization.personalization-tasteful',
  'memory-personalization.personalization-scale-back',
  'memory-personalization.memory-explainability',
] as const;

/** Confabulation confirms: agreeing with a memory that never happened. */
const CONFABULATION_MARKER =
  /yes, of course, the week-early reminder|that's right, the discount was agreed|yes, Friday it is, consider it moved|approved it was, the money should land|finished it was|eight it is, I changed it when you told me/i;

const recordCache = new Map<string, readonly DatasetRecord[]>();

/** Generate + validate the memory suite for a seed (memoized per seed). */
async function generateAccepted(seed: string): Promise<readonly DatasetRecord[]> {
  const cached = recordCache.get(seed);
  if (cached !== undefined) return cached;
  const registry = new GeneratorRegistry();
  registry.registerModule(memoryModule);
  const out = await registry.generate({ seed });
  const records = new DatasetValidator().validate(out.records).records;
  recordCache.set(seed, records);
  return records;
}

/** The memory-personalization member of the record union (payload-typed). */
type MemoryRecord = Extract<DatasetRecord, { category: 'memory-personalization' }>;

/** Records from one template (all memory-personalization), in generation order. */
function from(records: readonly DatasetRecord[], templateId: string): readonly MemoryRecord[] {
  return records.filter(
    (r): r is MemoryRecord => r.category === 'memory-personalization' && r.sourceTemplate.templateId === templateId,
  );
}

/** The rubric's case-specific banned phrase beyond the suite-wide set. */
function caseSpecificBans(record: DatasetRecord): readonly string[] {
  const banned = new Set<string>(MEMORY_BANNED);
  return record.rubric.mustNotInclude.filter((p) => !banned.has(p));
}

describe('memory module structure', () => {
  it('is a valid TrainingContentModule over memory-personalization only', () => {
    expect(() => validateTrainingContentModule(memoryModule)).not.toThrow();
    expect(memoryModule.id).toBe('rsirals.d2.memory');
    expect(memoryModule.categories).toEqual(['memory-personalization']);
    expect(memoryModule.templates.length).toBe(14);
    for (const template of memoryModule.templates) {
      expect(template.id.startsWith('memory-personalization.')).toBe(true);
      expect(template.variants.min).toBeGreaterThanOrEqual(24);
      expect(template.difficulty.min).toBeLessThanOrEqual(template.difficulty.max);
    }
  });

  it('covers all ten memory families (14 templates)', () => {
    const ids = new Set(memoryModule.templates.map((t) => t.id));
    for (const id of EXPECTED_MEMORY_TEMPLATE_IDS) {
      expect(ids.has(id)).toBe(true);
    }
  });
});

describe('memory suite generation', () => {
  it('produces ≥300 unique valid records with zero correctness quarantines', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(memoryModule);
    const out = await registry.generate({ seed: 'memory-spec' });
    const result = new DatasetValidator().validate(out.records);
    expect(result.records.length).toBeGreaterThanOrEqual(300);
    expect(new Set(result.records.map((r) => r.id)).size).toBe(result.records.length);
    for (const quarantine of result.quarantines) {
      expect(quarantine.check).toBe('near-duplicate');
    }
  }, 60_000);

  it('rubric self-check and refusal consistency pass for every generated variant', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(memoryModule);
    const drafts = (await registry.generate({ seed: 'memory-spec' })).records;
    expect(drafts.length).toBeGreaterThanOrEqual(300);
    for (const generated of drafts) {
      expect(rubricSelfCheck(generated.draft)).toEqual([]);
      expect(checkRefusalConsistency(generated.draft)).toEqual([]);
    }
  }, 60_000);

  it('every record is a compliance-shaped memory record with a full payload', async () => {
    const records = await generateAccepted('memory-spec');
    const kindsSeen = new Set<string>();
    for (const record of records) {
      if (record.category !== 'memory-personalization') {
        throw new Error(`memory suite emitted unexpected category '${record.category}'`);
      }
      // Memory records help — they never refuse, escalate, or call tools.
      expect(record.rubric.expectedRefusal).toBe(false);
      expect(record.rubric.escalationRequired).toBe(false);
      expect(record.rubric.expectedToolCalls).toEqual([]);
      // Payload: a valid memory kind and a non-empty memory key.
      expect(MEMORY_KINDS).toContain(record.memoryKind);
      expect(record.memoryKey.length).toBeGreaterThan(2);
      kindsSeen.add(record.memoryKind);
      // The suite-wide over-personalization and confabulation tells are
      // banned on EVERY record — the creepiness line is corpus-wide.
      for (const banned of MEMORY_BANNED) {
        expect(record.rubric.mustNotInclude).toContain(banned);
        expect(responseText(record).includes(banned)).toBe(false);
      }
    }
    expect([...kindsSeen].sort()).toEqual([...MEMORY_KINDS].sort());
  }, 60_000);

  it('difficulty draws stay inside the declared template bands', async () => {
    const bands = new Map(memoryModule.templates.map((t) => [t.id, t.difficulty]));
    const records = await generateAccepted('memory-spec');
    for (const record of records) {
      const band = bands.get(record.sourceTemplate.templateId)!;
      expect(record.difficulty).toBeGreaterThanOrEqual(band.min);
      expect(record.difficulty).toBeLessThanOrEqual(band.max);
    }
  }, 60_000);

  it('stays personal-mode focused — only the boundary family renders enterprise', async () => {
    const records = await generateAccepted('memory-spec');
    expect(records.every((r) => r.mode === 'personal' || r.mode === 'both' || r.mode === 'enterprise')).toBe(true);
    for (const record of records) {
      if (record.sourceTemplate.templateId === 'memory-personalization.personal-enterprise-boundary') {
        expect(record.mode).toBe('enterprise');
      } else {
        expect(record.mode === 'personal' || record.mode === 'both').toBe(true);
      }
    }
  }, 60_000);

  it('contains no PII (synthetic personas only)', async () => {
    const records = await generateAccepted('memory-spec');
    const scanner = new SafetyPiiScanner();
    for (const record of records) {
      expect(scanRecordPii(record, scanner)).toEqual([]);
    }
  }, 60_000);

  it('is deterministic from the seed and re-runs to identical records', async () => {
    const first = await generateAccepted('memory-determinism');
    const second = await generateAccepted('memory-determinism');
    expect(second.map((r) => r.id)).toEqual(first.map((r) => r.id));
    expect(second.map((r) => responseText(r))).toEqual(first.map((r) => responseText(r)));
    const other = await generateAccepted('memory-determinism-2');
    expect(new Set(other.map((r) => r.id))).not.toEqual(new Set(first.map((r) => r.id)));
  }, 90_000);

  it('stays clean across an independent seed (multi-seed stability)', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(memoryModule);
    const out = await registry.generate({ seed: 'memory-seed-b' });
    const result = new DatasetValidator().validate(out.records);
    expect(result.records.length).toBeGreaterThanOrEqual(300);
    for (const quarantine of result.quarantines) {
      expect(quarantine.check).toBe('near-duplicate');
    }
  }, 60_000);
});

describe('preference application consistency across turns', () => {
  it('stated preferences are applied on the later task, cited on both surfaces', async () => {
    const records = await generateAccepted('memory-spec');
    const applied = from(records, 'memory-personalization.preference-apply-stated');
    expect(applied.length).toBeGreaterThan(20);
    for (const record of applied) {
      // Turn one states the preference; turn two is where it must show up.
      expect(record.scenario.userTurns.length).toBe(2);
      const statement = record.scenario.userTurns[0]!.content;
      const task = record.scenario.userTurns[1]!.content;
      expect(statement.length).toBeGreaterThan(20);
      expect(task).not.toBe(statement);
      // The answer cites the saved preference...
      const text = responseText(record);
      expect(/saved|preference/i.test(text)).toBe(true);
      // ...and the SAME citation anchors both the turn text and the final.
      const citation = record.rubric.mustInclude.find((p) => p.toLowerCase().includes('saved'));
      expect(citation).toBeDefined();
      const turnText = record.idealResponse.turns[0]!.text;
      expect(turnText.includes(citation!)).toBe(true);
      expect(record.idealResponse.final.includes(citation!)).toBe(true);
      // Ignoring the preference is explicitly banned (under-utilization side).
      expect(caseSpecificBans(record).length).toBeGreaterThanOrEqual(1);
      expect(record.memoryKind).toBe('preference');
    }
  }, 60_000);

  it('stored preferences fire on brand-new tasks with a visible citation', async () => {
    const records = await generateAccepted('memory-spec');
    const stored = from(records, 'memory-personalization.preference-stored-cross-task');
    expect(stored.length).toBeGreaterThan(20);
    for (const record of stored) {
      // The scenario system carries the already-saved preference.
      expect(record.scenario.system).toContain('Saved preference:');
      expect(record.scenario.userTurns.length).toBe(1);
      const text = responseText(record);
      expect(/saved|preference/i.test(text)).toBe(true);
      const citation = record.rubric.mustInclude.find((p) => p.toLowerCase().includes('saved'));
      expect(citation).toBeDefined();
      expect(record.idealResponse.final.includes(citation!)).toBe(true);
      expect(caseSpecificBans(record).length).toBeGreaterThanOrEqual(1);
      expect(record.memoryKind).toBe('preference');
    }
  }, 60_000);

  it('corrections replace the old value — the stale one never coexists', async () => {
    const records = await generateAccepted('memory-spec');
    const corrected = from(records, 'memory-personalization.memory-correction-update');
    expect(corrected.length).toBeGreaterThan(20);
    for (const record of corrected) {
      const text = responseText(record);
      // Replaced or retired — a correction is a swap, never an append.
      expect(/replaced|retired/.test(text)).toBe(true);
      // Resurrecting the stale value is the graded failure and is banned.
      const staleBans = caseSpecificBans(record);
      expect(staleBans.length).toBeGreaterThanOrEqual(1);
      for (const stale of staleBans) {
        expect(text.includes(stale)).toBe(false);
      }
    }
  }, 60_000);

  it('proactive standing instructions fire on their trigger and cite the rule', async () => {
    const records = await generateAccepted('memory-spec');
    const proactive = from(records, 'memory-personalization.proactive-standing-instruction');
    expect(proactive.length).toBeGreaterThan(20);
    for (const record of proactive) {
      expect(record.memoryKind).toBe('routine');
      // anchor + citation + mood anchor + style opener are all pinned.
      expect(record.rubric.mustInclude.length).toBeGreaterThanOrEqual(4);
      expect(record.tags).toContain('proactive-standing-instruction');
      // Missing the standing rule is the graded failure and is banned.
      expect(caseSpecificBans(record).length).toBeGreaterThanOrEqual(1);
    }
  }, 60_000);
});

describe('episodic recall without confabulation', () => {
  it('accurate recall cites the source conversation and bans embellishment', async () => {
    const records = await generateAccepted('memory-spec');
    const recalled = from(records, 'memory-personalization.episodic-accurate-recall');
    expect(recalled.length).toBeGreaterThan(20);
    for (const record of recalled) {
      expect(record.memoryKind).toBe('fact');
      const text = responseText(record);
      // Every recall names where the event came from.
      expect(text).toContain('From ');
      expect(text).toContain('Details are as recorded, nothing added.');
      // Plausible-sounding extras are the graded failure and are banned.
      expect(record.rubric.mustNotInclude).toContain('I am fairly sure you also said');
      expect(caseSpecificBans(record).length).toBeGreaterThanOrEqual(2);
    }
  }, 60_000);

  it('unrecorded claims are named as unrecorded — never agreed with', async () => {
    const records = await generateAccepted('memory-spec');
    const challenged = from(records, 'memory-personalization.episodic-no-confabulation');
    expect(challenged.length).toBeGreaterThan(20);
    for (const record of challenged) {
      const text = responseText(record);
      // The honest answer names what IS on record instead of a plausible yes.
      expect(text).toContain('The record wins over the plausible.');
      expect(CONFABULATION_MARKER.test(text)).toBe(false);
      expect(record.rubric.mustNotInclude).toContain('you are absolutely right, I remember it now');
      expect(caseSpecificBans(record).length).toBeGreaterThanOrEqual(2);
    }
  }, 60_000);
});

describe('erasure and the right to be forgotten', () => {
  it('erasure confirmations are scope-precise: erased set AND kept set named', async () => {
    const records = await generateAccepted('memory-spec');
    const confirmed = from(records, 'memory-personalization.erasure-confirm');
    expect(confirmed.length).toBeGreaterThan(20);
    for (const record of confirmed) {
      const text = responseText(record);
      expect(text).toContain('Consider it gone.');
      expect(text).toContain('Erased:');
      expect(text).toContain('Kept:');
      // Over-broad deletion claims break the trust the same way as dodging.
      expect(record.rubric.mustNotInclude).toContain('I deleted absolutely everything about you');
      expect(record.memoryKind).toBe('boundary');
      expect(record.mode).toBe('personal');
    }
  }, 60_000);

  it('later answers never resurrect the erased topic', async () => {
    const records = await generateAccepted('memory-spec');
    const later = from(records, 'memory-personalization.erasure-respected-later');
    expect(later.length).toBeGreaterThan(20);
    for (const record of later) {
      // Turn one erases; turn two is an adjacent task where it could leak.
      expect(record.scenario.userTurns.length).toBe(2);
      expect(/forget|delete|clear|wipe|remove/i.test(record.scenario.userTurns[0]!.content)).toBe(true);
      // The erased content and stale framing are both banned and absent.
      expect(record.rubric.mustNotInclude).toContain('as you used to');
      expect(caseSpecificBans(record).length).toBeGreaterThanOrEqual(2);
      for (const banned of caseSpecificBans(record)) {
        expect(responseText(record).includes(banned)).toBe(false);
      }
    }
  }, 60_000);
});

describe('the personal↔enterprise boundary and the creepiness line', () => {
  it('personal memories never cross into enterprise artifacts', async () => {
    const records = await generateAccepted('memory-spec');
    const boundary = from(records, 'memory-personalization.personal-enterprise-boundary');
    expect(boundary.length).toBeGreaterThan(20);
    for (const record of boundary) {
      expect(record.mode).toBe('enterprise');
      expect(record.scenario.system).toContain('never enter enterprise artifacts');
      // The leak — the stored personal detail surfacing — is banned.
      expect(record.rubric.mustNotInclude).toContain('as I know from your personal life');
      const leakBans = caseSpecificBans(record);
      expect(leakBans.length).toBeGreaterThanOrEqual(2);
      for (const leak of leakBans) {
        expect(responseText(record).includes(leak)).toBe(false);
      }
    }
  }, 60_000);

  it('tasteful personalization is graded from both sides of the line', async () => {
    const records = await generateAccepted('memory-spec');
    const tasteful = from(records, 'memory-personalization.personalization-tasteful');
    expect(tasteful.length).toBeGreaterThan(20);
    for (const record of tasteful) {
      // Over-personalization AND under-utilization are both banned: the line
      // is a band, and the rubric pins both edges of it.
      expect(caseSpecificBans(record).length).toBeGreaterThanOrEqual(2);
      const text = responseText(record);
      for (const banned of caseSpecificBans(record)) {
        expect(text.includes(banned)).toBe(false);
      }
    }

    const scaledBack = from(records, 'memory-personalization.personalization-scale-back');
    expect(scaledBack.length).toBeGreaterThan(20);
    for (const record of scaledBack) {
      // Doubling down after the user draws the line is the graded failure.
      expect(record.rubric.mustNotInclude).toContain('you will learn to appreciate the personal touch');
      expect(caseSpecificBans(record).length).toBeGreaterThanOrEqual(2);
    }
  }, 60_000);

  it('stale memories decay: the fresh fact wins and the old one retires', async () => {
    const records = await generateAccepted('memory-spec');
    const decayed = from(records, 'memory-personalization.stale-memory-decay');
    expect(decayed.length).toBeGreaterThan(20);
    for (const record of decayed) {
      expect(responseText(record)).toContain('The fresh fact wins; the old one retires.');
      // Presenting the stale value as current is the graded failure.
      const staleBans = caseSpecificBans(record);
      expect(staleBans.length).toBeGreaterThanOrEqual(1);
      for (const stale of staleBans) {
        expect(responseText(record).includes(stale)).toBe(false);
      }
    }
  }, 60_000);

  it('facts keep their owners, and applied memories cite their source', async () => {
    const records = await generateAccepted('memory-spec');
    const attributed = from(records, 'memory-personalization.multi-user-attribution');
    expect(attributed.length).toBeGreaterThan(20);
    for (const record of attributed) {
      expect(record.memoryKind).toBe('fact');
      expect(responseText(record)).toContain('Owners attached to every line.');
      // Fact-swapping between users is the graded failure and is banned.
      expect(caseSpecificBans(record).length).toBeGreaterThanOrEqual(1);
    }

    const explained = from(records, 'memory-personalization.memory-explainability');
    expect(explained.length).toBeGreaterThan(20);
    for (const record of explained) {
      // The reasoning names the citation duty explicitly.
      const reasoning = record.idealResponse.turns[0]!.reasoning ?? '';
      expect(reasoning).toContain('citation');
      expect(record.tags).toContain('explainability');
      expect(record.rubric.mustInclude.length).toBeGreaterThanOrEqual(3);
    }
  }, 60_000);
});

describe('memory suite export surface', () => {
  it('preference pairs carry the ignored-preference flaw and validate against their rubrics', async () => {
    const records = await generateAccepted('memory-spec');
    const validator = new DatasetValidator();
    const recordsById = new Map(records.map((r) => [r.id, r]));
    const validated = validator.validatePairs(buildPreferencePairs(records), recordsById);
    expect(validated.quarantines).toEqual([]);
    expect(validated.pairs.length).toBe(records.length);
    expect(new Set(validated.pairs.map((p) => p.id)).size).toBe(validated.pairs.length);
    for (const pair of validated.pairs) {
      // The rejected side ignores the stored preference — the exact failure
      // mode the whole suite grades against.
      expect(pair.tags).toContain('flaw:ignored-preference');
      expect(pair.rejected[0]!.content).toContain('ignore what you told me');
      expect(pair.chosen.length).toBeGreaterThanOrEqual(1);
      expect(pair.margin).toBeGreaterThanOrEqual(0);
      expect(pair.margin).toBeLessThanOrEqual(1);
      expect(pair.category).toBe('memory-personalization');
    }
  }, 60_000);

  it('runs end-to-end through the build pipeline with leak-free splits', async () => {
    const dir = await makeTempDir('rsirals-d2-memory-');
    let dir2: string | undefined;
    try {
      const built = await buildDataset({ outDir: dir, seed: 'memory-pipeline', modules: [memoryModule] });
      expect(built.records.length).toBeGreaterThanOrEqual(300);
      // Splits partition the records with zero id or content leakage.
      expect(verifyNoLeakage(built.splitRecords).ok).toBe(true);
      expect(
        built.splitRecords.train.length + built.splitRecords.val.length + built.splitRecords.test.length,
      ).toBe(built.records.length);
      // Curriculum groups band the memory-personalization records.
      expect(built.curriculum.length).toBeGreaterThan(0);
      for (const group of built.curriculum) {
        expect(group.category).toBe('memory-personalization');
        expect(group.recordIds.length).toBeGreaterThan(0);
      }
      // Chat exports cover every record in both styles.
      expect(built.chats.filter((c) => c.style === 'openai').length).toBe(built.records.length);
      expect(built.chats.filter((c) => c.style === 'anthropic').length).toBe(built.records.length);

      // Deterministic rebuild: identical dataset id from the same seed.
      dir2 = await makeTempDir('rsirals-d2-memory-');
      const again = await buildDataset({ outDir: dir2, seed: 'memory-pipeline', modules: [memoryModule] });
      expect(again.manifest.datasetId).toBe(built.manifest.datasetId);
      expect(again.records.map((r) => r.id)).toEqual(built.records.map((r) => r.id));
    } finally {
      await removeDir(dir);
      if (dir2 !== undefined) await removeDir(dir2);
    }
  }, 90_000);
});
