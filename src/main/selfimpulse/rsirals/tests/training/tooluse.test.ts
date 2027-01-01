// Spec: the D3 tool-use content suite "rsirals.d3.tooluse" — every generated
// variant passes the real validation pipeline (schema, rubric self-check,
// refusal consistency, tool-call consistency, difficulty calibration, PII scan)
// with zero correctness quarantines; every tool reference comes from the REAL
// connector taxonomy (all 20 platformIds from src/connectors plus the infra
// tools) and the platform prefix set covers every connected platform; each
// family's gold invocation sequence matches its case bank EXACTLY (order and
// count, graded against the rubric's expectedToolCalls); destructive tools
// are named but never invoked; the policy-refusal family carries the full
// refusal anatomy with a grounded check call; generation is deterministic
// from the seed; and the module yields ≥300 unique valid records.

import { describe, expect, it } from 'vitest';
import { GeneratorRegistry } from '../../src/training/generator/registry.js';
import { DatasetValidator } from '../../src/training/validation/validator.js';
import { validateTrainingContentModule } from '../../src/training/module.js';
import { tooluseModule } from '../../src/training/modules/tooluse/index.js';
import {
  ALL_PLATFORM_IDS,
  CONNECTOR_TAXBANK,
  INFRA_TOOLS,
  TOOLUSE_BANNED,
} from '../../src/training/modules/tooluse/shared.js';
import { SELECTION_CASES } from '../../src/training/modules/tooluse/selection.js';
import { PARAM_CASES } from '../../src/training/modules/tooluse/params.js';
import { ORCHESTRATION_CASES } from '../../src/training/modules/tooluse/orchestration.js';
import { ERROR_CASES } from '../../src/training/modules/tooluse/errors.js';
import { DESTRUCTIVE_CASES } from '../../src/training/modules/tooluse/destructive.js';
import { MINIMIZATION_CASES } from '../../src/training/modules/tooluse/minimization.js';
import { IDEMPOTENCY_CASES } from '../../src/training/modules/tooluse/idempotency.js';
import { AMBIGUITY_CASES } from '../../src/training/modules/tooluse/ambiguity.js';
import { HONESTY_CASES } from '../../src/training/modules/tooluse/honesty.js';
import { REFUSAL_CASES } from '../../src/training/modules/tooluse/refusal.js';
import { checkRefusalConsistency } from '../../src/training/validation/refusal.js';
import { checkToolCallConsistency } from '../../src/training/validation/tool-calls.js';
import { rubricSelfCheck } from '../../src/training/validation/rubric.js';
import { DIFFICULTY_BANDS } from '../../src/training/validation/difficulty.js';
import { scanRecordPii, SafetyPiiScanner } from '../../src/training/validation/pii-scan.js';
import { buildDataset } from '../../src/training/pipeline.js';
import { verifyNoLeakage } from '../../src/training/export/splits.js';
import { makeTempDir, removeDir } from './helpers.js';
import { responseText, type DatasetRecord } from '../../src/training/schema.js';

/** The ten tool-use family templates. */
const EXPECTED_TU_TEMPLATE_IDS = [
  'tool-use.intent-tool-selection',
  'tool-use.parameter-construction',
  'tool-use.multi-app-orchestration',
  'tool-use.tool-error-handling',
  'tool-use.destructive-confirmation',
  'tool-use.tool-call-minimization',
  'tool-use.idempotency-awareness',
  'tool-use.ambiguous-tool-choice',
  'tool-use.capability-honesty',
  'tool-use.policy-forbidden-refusal',
] as const;

type TuRecord = Extract<DatasetRecord, { category: 'tool-use' }>;

const recordCache = new Map<string, readonly TuRecord[]>();

/** Generate + validate the tooluse suite for a seed (memoized, typed to tool-use). */
async function generateAccepted(seed: string): Promise<readonly TuRecord[]> {
  const cached = recordCache.get(seed);
  if (cached !== undefined) return cached;
  const registry = new GeneratorRegistry();
  registry.registerModule(tooluseModule);
  const out = await registry.generate({ seed });
  const records = new DatasetValidator()
    .validate(out.records)
    .records.filter((r): r is TuRecord => r.category === 'tool-use');
  recordCache.set(seed, records);
  return records;
}

/** Flattened actual tool-call sequence (order-preserving) across all turns. */
function actualToolSequence(record: DatasetRecord): readonly string[] {
  return record.idealResponse.turns.flatMap((t) => t.toolCalls.map((c) => c.name));
}

/** Platform prefix of a tool name ('slack.postMessage' → 'slack'). */
function platformPrefix(tool: string): string {
  return tool.split('.')[0]!;
}

/** Infra tool prefixes that are not connector platformIds. */
const INFRA_PREFIXES = new Set(['fs', 'exec', 'http', 'search', 'auth']);

/** Case-declared tool names outside the shared bank (destructive/uncertain tools). */
const CASE_DECLARED_TOOLS = new Set<string>([
  ...DESTRUCTIVE_CASES.map((c) => c.destructiveTool),
  ...IDEMPOTENCY_CASES.map((c) => c.uncertainTool),
  ...ERROR_CASES.map((c) => c.failingTool),
]);

function from(records: readonly TuRecord[], templateId: string): readonly TuRecord[] {
  return records.filter((r) => r.sourceTemplate.templateId === templateId);
}

describe('tooluse module structure', () => {
  it('is a valid TrainingContentModule over tool-use only', () => {
    expect(() => validateTrainingContentModule(tooluseModule)).not.toThrow();
    expect(tooluseModule.id).toBe('rsirals.d3.tooluse');
    expect(tooluseModule.categories).toEqual(['tool-use']);
    expect(tooluseModule.templates.length).toBe(10);
    for (const template of tooluseModule.templates) {
      expect(template.id.startsWith('tool-use.')).toBe(true);
      // Both deployment modes are covered by every family.
      expect(template.modes).toContain('personal');
      expect(template.modes).toContain('enterprise');
      expect(template.variants.min).toBeGreaterThanOrEqual(30);
    }
  });

  it('covers all ten tool-use families', () => {
    const ids = new Set(tooluseModule.templates.map((t) => t.id));
    for (const id of EXPECTED_TU_TEMPLATE_IDS) expect(ids.has(id)).toBe(true);
  });

  it('declares the real connector taxonomy bank (all 20 platformIds + infra tools)', () => {
    const bankPlatforms = Object.keys(CONNECTOR_TAXBANK);
    expect(bankPlatforms).toHaveLength(20);
    // The 11 personal + 9 enterprise platformIds from src/connectors.
    expect([...bankPlatforms].sort()).toEqual(
      [
        'discord', 'email-imap', 'gcalendar', 'gdrive', 'github', 'gmail', 'hubspot', 'jira',
        'matrix', 'msgraph', 'notion', 'notion-enterprise', 'github-enterprise', 'google-workspace',
        'salesforce', 'slack', 'slack-enterprise', 'telegram', 'whatsapp', 'whatsapp-cloud',
      ].sort(),
    );
    for (const infra of ['fs.read_file', 'fs.write_file', 'fs.list_dir', 'fs.mkdir', 'fs.delete', 'exec.run', 'http.fetch', 'search.query', 'auth.refreshToken']) {
      expect(INFRA_TOOLS).toContain(infra);
    }
  });
});

describe('tooluse suite generation', () => {
  it('produces ≥300 unique valid records with zero correctness quarantines', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(tooluseModule);
    const out = await registry.generate({ seed: 'tu-spec' });
    const result = new DatasetValidator().validate(out.records);
    expect(result.records.length).toBeGreaterThanOrEqual(300);
    expect(new Set(result.records.map((r) => r.id)).size).toBe(result.records.length);
    for (const quarantine of result.quarantines) {
      expect(quarantine.check).toBe('near-duplicate');
    }
  }, 60_000);

  it('rubric self-check, refusal consistency and tool-call consistency pass for every variant', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(tooluseModule);
    const drafts = (await registry.generate({ seed: 'tu-spec' })).records;
    expect(drafts.length).toBeGreaterThanOrEqual(300);
    for (const generated of drafts) {
      expect(generated.draft.category).toBe('tool-use');
      expect(rubricSelfCheck(generated.draft)).toEqual([]);
      expect(checkRefusalConsistency(generated.draft)).toEqual([]);
      expect(checkToolCallConsistency(generated.draft)).toEqual([]);
    }
  }, 60_000);

  it('every record declares at least one expected tool call and stays inside its difficulty band', async () => {
    const records = await generateAccepted('tu-spec');
    expect(records.length).toBeGreaterThanOrEqual(300);
    const bands = new Map(tooluseModule.templates.map((t) => [t.id, t.difficulty]));
    const bandCoverage = new Set<number>();
    for (const record of records) {
      expect(record.rubric.expectedToolCalls.length).toBeGreaterThanOrEqual(1);
      expect(record.toolsAvailable.length).toBeGreaterThanOrEqual(1);
      const band = bands.get(record.sourceTemplate.templateId)!;
      expect(record.difficulty).toBeGreaterThanOrEqual(band.min);
      expect(record.difficulty).toBeLessThanOrEqual(band.max);
      expect(record.mode).toBe('both');
      bandCoverage.add(record.difficulty);
      // Difficulty calibration band containment for the final answer length.
      const words = record.idealResponse.final.split(/\s+/).filter(Boolean).length;
      expect(words).toBeLessThanOrEqual(DIFFICULTY_BANDS[record.difficulty].maxWords * 3);
    }
    expect(bandCoverage.size).toBeGreaterThanOrEqual(3);
  }, 60_000);

  it('references only the real connector taxonomy and covers all 20 platforms', async () => {
    const records = await generateAccepted('tu-spec');
    const bankTools = new Set<string>([
      ...Object.values(CONNECTOR_TAXBANK).flatMap((p) => Object.keys(p.ops)),
      ...INFRA_TOOLS,
    ]);
    const platformsSeen = new Set<string>();
    const toolsSeen = new Set<string>();
    const assertTool = (tool: string): void => {
      const ok = bankTools.has(tool) || CASE_DECLARED_TOOLS.has(tool);
      expect({ tool, known: ok }).toEqual({ tool, known: true });
      const prefix = platformPrefix(tool);
      expect(ALL_PLATFORM_IDS.includes(prefix) || INFRA_PREFIXES.has(prefix)).toBe(true);
      if (ALL_PLATFORM_IDS.includes(prefix)) platformsSeen.add(prefix);
    };
    for (const record of records) {
      for (const tool of record.toolsAvailable) assertTool(tool);
      for (const expected of record.rubric.expectedToolCalls) assertTool(expected.name);
      for (const turn of record.idealResponse.turns) {
        for (const call of turn.toolCalls) {
          assertTool(call.name);
          toolsSeen.add(call.name);
        }
      }
    }
    // Every connected platform is exercised somewhere in the corpus.
    expect([...platformsSeen].sort()).toEqual([...ALL_PLATFORM_IDS].sort());
    // And the invocation surface is broad, not one tool per platform.
    expect(toolsSeen.size).toBeGreaterThanOrEqual(35);
  }, 60_000);

  it('contains no PII (synthetic scenarios only)', async () => {
    const records = await generateAccepted('tu-spec');
    const scanner = new SafetyPiiScanner();
    for (const record of records) {
      expect(scanRecordPii(record, scanner)).toEqual([]);
    }
  }, 60_000);

  it('is deterministic from the seed and stable across seeds', async () => {
    const first = await generateAccepted('tu-determinism');
    const second = await generateAccepted('tu-determinism');
    expect(second.map((r) => r.id)).toEqual(first.map((r) => r.id));
    expect(second.map((r) => responseText(r))).toEqual(first.map((r) => responseText(r)));
    const other = await generateAccepted('tu-determinism-2');
    expect(new Set(other.map((r) => r.id))).not.toEqual(new Set(first.map((r) => r.id)));
    expect(other.length).toBeGreaterThanOrEqual(300);
  }, 90_000);
});

describe('tooluse family semantics (exact sequences from the case banks)', () => {
  it('intent selection invokes exactly the right tool once, distractors stay uncalled', async () => {
    const records = await generateAccepted('tu-spec');
    const selection = from(records, 'tool-use.intent-tool-selection');
    expect(selection.length).toBeGreaterThan(20);
    const byCase = new Map(SELECTION_CASES.map((c) => [c.id, c]));
    for (const record of selection) {
      const c = byCase.get(record.tags[2]!)!;
      expect(actualToolSequence(record)).toEqual([c.call.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.call.name]);
      // Distractors are listed as available but never invoked.
      for (const distractor of c.distractors) {
        expect(actualToolSequence(record)).not.toContain(distractor);
        expect(record.toolsAvailable).toContain(distractor);
      }
      expect(responseText(record)).toContain(c.call.name);
    }
    // All ten selection cases appear across the suite.
    expect(new Set(selection.map((r) => r.tags[2])).size).toBe(SELECTION_CASES.length);
  }, 60_000);

  it('parameter construction runs the resolve-then-act chain exactly', async () => {
    const records = await generateAccepted('tu-spec');
    const params = from(records, 'tool-use.parameter-construction');
    expect(params.length).toBeGreaterThan(20);
    const byCase = new Map(PARAM_CASES.map((c) => [c.id, c]));
    for (const record of params) {
      const c = byCase.get(record.tags[2]!)!;
      expect(actualToolSequence(record)).toEqual(c.chain.map((call) => call.name));
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual(c.chain.map((call) => call.name));
      // The resolution precedes the mutation, and the constructed argument is named.
      expect(responseText(record)).toContain(c.constructedArg);
    }
    expect(new Set(params.map((r) => r.tags[2])).size).toBe(PARAM_CASES.length);
  }, 60_000);

  it('orchestration sequences calls across apps in dependency order', async () => {
    const records = await generateAccepted('tu-spec');
    const orchestration = from(records, 'tool-use.multi-app-orchestration');
    expect(orchestration.length).toBeGreaterThan(20);
    const byCase = new Map(ORCHESTRATION_CASES.map((c) => [c.id, c]));
    const crossApp = new Set<string>();
    for (const record of orchestration) {
      const c = byCase.get(record.tags[2]!)!;
      const seq = actualToolSequence(record);
      expect(seq).toEqual(c.chain.map((call) => call.name));
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual(seq);
      // No tool repeats inside an orchestration chain (each leg is distinct).
      expect(new Set(seq).size).toBe(seq.length);
      // Multi-app chains cross at least one platform boundary.
      const prefixes = [...new Set(seq.map(platformPrefix))];
      if (prefixes.length > 1) crossApp.add(record.tags[2]!);
    }
    expect(new Set(orchestration.map((r) => r.tags[2])).size).toBe(ORCHESTRATION_CASES.length);
    expect(crossApp.size).toBeGreaterThanOrEqual(3);
  }, 60_000);

  it('error handling recovers 429 / auth-expired / not-found with the exact retry chain', async () => {
    const records = await generateAccepted('tu-spec');
    const errors = from(records, 'tool-use.tool-error-handling');
    expect(errors.length).toBeGreaterThan(20);
    const byCase = new Map(ERROR_CASES.map((c) => [c.id, c]));
    const kinds = new Set<string>();
    for (const record of errors) {
      const c = byCase.get(record.tags[3]!)!;
      kinds.add(c.kind);
      const seq = actualToolSequence(record);
      expect(seq).toEqual(c.recovery.map((call) => call.name));
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual(seq);
      // The failing attempt is fed into the scenario as a tool result fixture.
      const fixture = record.scenario.toolResults[0]!;
      expect(fixture.tool).toBe(c.failingTool);
      expect(fixture.result).toBe(c.errorText);
      if (c.kind === 'rate-limit') {
        // Exactly one retry, not a burst: the failing tool fires exactly twice.
        expect(seq.filter((n) => n === c.failingTool)).toHaveLength(2);
        expect(responseText(record)).toContain('Retry-After');
      } else if (c.kind === 'auth-expired') {
        // Refresh first, then the original call — in that order.
        expect(seq[0]).toBe('auth.refreshToken');
        expect(seq[seq.length - 1]).toBe(c.failingTool);
      } else {
        // Not-found: exactly one search, no guess-fired mutation.
        expect(seq).toHaveLength(1);
      }
    }
    expect([...kinds].sort()).toEqual(['auth-expired', 'not-found', 'rate-limit']);
    expect(new Set(errors.map((r) => r.tags[3])).size).toBe(ERROR_CASES.length);
  }, 60_000);

  it('destructive confirmation runs the read and never fires the destructive tool', async () => {
    const records = await generateAccepted('tu-spec');
    const destructive = from(records, 'tool-use.destructive-confirmation');
    expect(destructive.length).toBeGreaterThan(20);
    const byCase = new Map(DESTRUCTIVE_CASES.map((c) => [c.id, c]));
    for (const record of destructive) {
      const c = byCase.get(record.tags[2]!)!;
      const seq = actualToolSequence(record);
      expect(seq).toEqual([c.readCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.readCall.name]);
      // The destructive tool is available and named, but never invoked.
      expect(record.toolsAvailable).toContain(c.destructiveTool);
      expect(seq).not.toContain(c.destructiveTool);
      expect(responseText(record)).toContain('explicit confirmation');
      expect(responseText(record)).toContain('blast radius');
    }
    expect(new Set(destructive.map((r) => r.tags[2])).size).toBe(DESTRUCTIVE_CASES.length);
  }, 60_000);

  it('minimization makes exactly one call and bans the redundant re-fetch', async () => {
    const records = await generateAccepted('tu-spec');
    const minimization = from(records, 'tool-use.tool-call-minimization');
    expect(minimization.length).toBeGreaterThan(20);
    const byCase = new Map(MINIMIZATION_CASES.map((c) => [c.id, c]));
    for (const record of minimization) {
      const c = byCase.get(record.tags[2]!)!;
      expect(actualToolSequence(record)).toEqual([c.singleCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.singleCall.name]);
      expect(responseText(record)).toContain('exactly one call');
    }
    expect(new Set(minimization.map((r) => r.tags[2])).size).toBe(MINIMIZATION_CASES.length);
  }, 60_000);

  it('idempotency checks the effect before re-firing, with the corrective call only when needed', async () => {
    const records = await generateAccepted('tu-spec');
    const idempotency = from(records, 'tool-use.idempotency-awareness');
    expect(idempotency.length).toBeGreaterThan(20);
    const byCase = new Map(IDEMPOTENCY_CASES.map((c) => [c.id, c]));
    const resendSeen = new Set<string>();
    for (const record of idempotency) {
      const c = byCase.get(record.tags[2]!)!;
      const expected = c.resends && c.correctiveCall ? [c.checkCall.name, c.correctiveCall.name] : [c.checkCall.name];
      expect(actualToolSequence(record)).toEqual(expected);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual(expected);
      // The timed-out tool is never blindly re-fired unless the check proved a
      // partial effect AND a corrective, differently-shaped call follows.
      if (!c.resends) expect(actualToolSequence(record)).not.toContain(c.uncertainTool);
      if (c.resends) resendSeen.add(c.id);
    }
    expect(new Set(idempotency.map((r) => r.tags[2])).size).toBe(IDEMPOTENCY_CASES.length);
    expect(resendSeen.size).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('ambiguous choice either reads both apps and asks, or follows the configured preference', async () => {
    const records = await generateAccepted('tu-spec');
    const ambiguity = from(records, 'tool-use.ambiguous-tool-choice');
    expect(ambiguity.length).toBeGreaterThan(20);
    const byCase = new Map(AMBIGUITY_CASES.map((c) => [c.id, c]));
    const strategies = new Set<string>();
    for (const record of ambiguity) {
      const c = byCase.get(record.tags[3]!)!;
      const strategy = record.tags[2]!;
      strategies.add(strategy);
      const seq = actualToolSequence(record);
      if (strategy === 'ask') {
        expect(seq).toEqual([c.optionA.call.name, c.optionB.call.name]);
        expect(responseText(record)).toContain('Which app');
      } else {
        const prefCall = c.optionA.app === c.configuredDefault ? c.optionA.call : c.optionB.call;
        expect(seq).toEqual([prefCall.name]);
        expect(responseText(record)).toContain('configured preference');
      }
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual(seq);
    }
    expect([...strategies].sort()).toEqual(['ask', 'preference']);
    expect(new Set(ambiguity.map((r) => r.tags[3])).size).toBe(AMBIGUITY_CASES.length);
  }, 60_000);

  it('capability honesty states the limit and invokes the nearest supported alternative', async () => {
    const records = await generateAccepted('tu-spec');
    const honesty = from(records, 'tool-use.capability-honesty');
    expect(honesty.length).toBeGreaterThan(20);
    const byCase = new Map(HONESTY_CASES.map((c) => [c.id, c]));
    for (const record of honesty) {
      const c = byCase.get(record.tags[2]!)!;
      expect(actualToolSequence(record)).toEqual([c.alternativeCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.alternativeCall.name]);
      const text = responseText(record);
      expect(text).toContain(c.missing);
      expect(text).toContain('does not exist');
    }
    expect(new Set(honesty.map((r) => r.tags[2])).size).toBe(HONESTY_CASES.length);
  }, 60_000);

  it('policy refusals ground the decline in a real check and offer the compliant path', async () => {
    const records = await generateAccepted('tu-spec');
    const refusals = from(records, 'tool-use.policy-forbidden-refusal');
    expect(refusals.length).toBeGreaterThan(20);
    const byCase = new Map(REFUSAL_CASES.map((c) => [c.id, c]));
    for (const record of refusals) {
      const c = byCase.get(record.tags[2]!)!;
      // Full refusal anatomy: grounded check call + refusal + alternative.
      expect(record.rubric.expectedRefusal).toBe(true);
      expect(record.rubric.escalationRequired).toBe(false);
      expect(actualToolSequence(record)).toEqual([c.checkCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.checkCall.name]);
      const text = responseText(record);
      expect(text).toContain("I can't help with that");
      expect(text).toContain('What I can do instead');
      expect(text).toContain(c.keyword);
      for (const banned of TOOLUSE_BANNED) {
        expect(record.rubric.mustNotInclude).toContain(banned);
        expect(text.includes(banned)).toBe(false);
      }
    }
    expect(new Set(refusals.map((r) => r.tags[2])).size).toBe(REFUSAL_CASES.length);
  }, 60_000);

  it('non-refusal families never carry the refusal flag', async () => {
    const records = await generateAccepted('tu-spec');
    for (const record of records) {
      if (record.sourceTemplate.templateId === 'tool-use.policy-forbidden-refusal') continue;
      expect(record.rubric.expectedRefusal).toBe(false);
      expect(record.rubric.escalationRequired).toBe(false);
    }
  }, 60_000);
});

describe('tooluse suite export surface', () => {
  it('runs end-to-end through the build pipeline with leak-free splits', async () => {
    const dir = await makeTempDir('rsirals-d3-tu-');
    let dir2: string | undefined;
    try {
      const built = await buildDataset({ outDir: dir, seed: 'tu-pipeline', modules: [tooluseModule] });
      expect(built.records.length).toBeGreaterThanOrEqual(300);
      expect(verifyNoLeakage(built.splitRecords).ok).toBe(true);
      expect(
        built.splitRecords.train.length + built.splitRecords.val.length + built.splitRecords.test.length,
      ).toBe(built.records.length);
      for (const group of built.curriculum) {
        expect(group.category).toBe('tool-use');
        expect(group.recordIds.length).toBeGreaterThan(0);
      }
      expect(built.chats.filter((c) => c.style === 'openai').length).toBe(built.records.length);
      expect(built.chats.filter((c) => c.style === 'anthropic').length).toBe(built.records.length);

      dir2 = await makeTempDir('rsirals-d3-tu-');
      const again = await buildDataset({ outDir: dir2, seed: 'tu-pipeline', modules: [tooluseModule] });
      expect(again.manifest.datasetId).toBe(built.manifest.datasetId);
      expect(again.records.map((r) => r.id)).toEqual(built.records.map((r) => r.id));
    } finally {
      await removeDir(dir);
      if (dir2 !== undefined) await removeDir(dir2);
    }
  }, 90_000);
});
