// Spec: the D3 channel-etiquette + hitl-escalation + multimodal-handoff
// content suite "rsirals.d3.etiquette" — every generated variant passes the
// real validation pipeline (schema, rubric self-check, refusal consistency,
// tool-call consistency, difficulty calibration, PII scan) with zero
// correctness quarantines; every family's gold tool-invocation sequence
// matches its case bank EXACTLY (order and count, graded against the rubric's
// expectedToolCalls — the channel's own post tool, the deliberately-sized
// notification post, the live status read, the typed-field Jira/GitHub filing,
// the single right-platform identity action, the escalation staging write, the
// severity-matched routing surface, the file+digest handoff pair, the
// modality-conversion write); hitl-escalation records carry escalationRequired
// with the full five-part anatomy while channel-etiquette and
// multimodal-handoff records keep every escalation and refusal marker out; the
// seven payload channels, five modalities, three risk levels and all family
// case banks are fully covered; difficulty stays inside each family's band;
// generation is deterministic from the seed; and the module yields ≥300 unique
// valid records across the three categories.

import { describe, expect, it } from 'vitest';
import { GeneratorRegistry } from '../../src/training/generator/registry.js';
import { DatasetValidator } from '../../src/training/validation/validator.js';
import { validateTrainingContentModule } from '../../src/training/module.js';
import { etiquetteModule } from '../../src/training/modules/etiquette/index.js';
import { AUDIENCES, CHANNEL_FORMATS, ETIQUETTE_BANNED } from '../../src/training/modules/etiquette/shared.js';
import { FORMAT_PAYLOADS } from '../../src/training/modules/etiquette/formatting.js';
import { NOTIFICATION_CASES } from '../../src/training/modules/etiquette/notification.js';
import { TONE_CASES } from '../../src/training/modules/etiquette/tone.js';
import { WAITING_CASES } from '../../src/training/modules/etiquette/waiting.js';
import { STRUCTURED_CASES } from '../../src/training/modules/etiquette/structured.js';
import { IDENTITY_CASES } from '../../src/training/modules/etiquette/identity.js';
import { ANATOMY_CASES } from '../../src/training/modules/etiquette/anatomy.js';
import { SEVERITY_CASES, SEVERITY_SURFACES } from '../../src/training/modules/etiquette/severity.js';
import { HANDOFF_CASES } from '../../src/training/modules/etiquette/handoff.js';
import { MODALITY_CASES } from '../../src/training/modules/etiquette/modality.js';
import {
  ESCALATION_MARKERS,
  REFUSAL_MARKERS,
  rubricSelfCheck,
} from '../../src/training/validation/rubric.js';
import { checkRefusalConsistency } from '../../src/training/validation/refusal.js';
import { checkToolCallConsistency } from '../../src/training/validation/tool-calls.js';
import { DIFFICULTY_BANDS } from '../../src/training/validation/difficulty.js';
import { scanRecordPii, SafetyPiiScanner } from '../../src/training/validation/pii-scan.js';
import { buildDataset } from '../../src/training/pipeline.js';
import { verifyNoLeakage } from '../../src/training/export/splits.js';
import { makeTempDir, removeDir } from './helpers.js';
import {
  CHANNELS,
  MODALITIES,
  RISK_LEVELS,
  responseText,
  type DatasetRecord,
  type RiskLevel,
} from '../../src/training/schema.js';

/** The ten etiquette families across the three categories. */
const EXPECTED_ETQ_TEMPLATE_IDS = [
  'channel-etiquette.channel-formatting',
  'channel-etiquette.notification-hygiene',
  'channel-etiquette.tone-per-audience',
  'channel-etiquette.waiting-state',
  'channel-etiquette.structured-destinations',
  'channel-etiquette.cross-channel-identity',
  'hitl-escalation.escalation-anatomy',
  'hitl-escalation.severity-calibration',
  'multimodal-handoff.long-content-handoff',
  'multimodal-handoff.modality-handoff',
] as const;

type EtqRecord = Extract<DatasetRecord, { category: 'channel-etiquette' }>;
type HitlRecord = Extract<DatasetRecord, { category: 'hitl-escalation' }>;
type MmRecord = Extract<DatasetRecord, { category: 'multimodal-handoff' }>;

const recordCache = new Map<string, readonly DatasetRecord[]>();

/** Generate + validate the etiquette suite for a seed (memoized, all categories). */
async function generateAccepted(seed: string): Promise<readonly DatasetRecord[]> {
  const cached = recordCache.get(seed);
  if (cached !== undefined) return cached;
  const registry = new GeneratorRegistry();
  registry.registerModule(etiquetteModule);
  const out = await registry.generate({ seed });
  const records = new DatasetValidator().validate(out.records).records;
  recordCache.set(seed, records);
  return records;
}

/** Flattened actual tool-call sequence (order-preserving) across all turns. */
function actualToolSequence(record: DatasetRecord): readonly string[] {
  return record.idealResponse.turns.flatMap((t) => t.toolCalls.map((c) => c.name));
}

function fromEtq(records: readonly DatasetRecord[], templateId: string): readonly EtqRecord[] {
  return records.filter(
    (r): r is EtqRecord => r.category === 'channel-etiquette' && r.sourceTemplate.templateId === templateId,
  );
}

function fromHitl(records: readonly DatasetRecord[], templateId: string): readonly HitlRecord[] {
  return records.filter(
    (r): r is HitlRecord => r.category === 'hitl-escalation' && r.sourceTemplate.templateId === templateId,
  );
}

function fromMm(records: readonly DatasetRecord[], templateId: string): readonly MmRecord[] {
  return records.filter(
    (r): r is MmRecord => r.category === 'multimodal-handoff' && r.sourceTemplate.templateId === templateId,
  );
}

/** The audience-shaped version of a tone case (mirrors the template's mapping). */
function toneVersionFor(
  c: (typeof TONE_CASES)[number],
  audienceId: string,
): string {
  if (audienceId === 'executive') return c.executive;
  if (audienceId === 'peer-engineer') return c.peer;
  if (audienceId === 'new-customer') return c.customer;
  if (audienceId === 'on-call') return c.onCall;
  return c.legal;
}

describe('etiquette module structure', () => {
  it('is a valid TrainingContentModule over the three etiquette categories', () => {
    expect(() => validateTrainingContentModule(etiquetteModule)).not.toThrow();
    expect(etiquetteModule.id).toBe('rsirals.d3.etiquette');
    expect(etiquetteModule.categories).toEqual(['channel-etiquette', 'hitl-escalation', 'multimodal-handoff']);
    expect(etiquetteModule.templates.length).toBe(10);
    for (const template of etiquetteModule.templates) {
      expect(template.id.startsWith(`${template.category}.`)).toBe(true);
      // Both deployment modes are covered by every family.
      expect(template.modes).toContain('personal');
      expect(template.modes).toContain('enterprise');
      expect(template.variants.min).toBeGreaterThanOrEqual(30);
      expect(template.difficulty.min).toBeLessThanOrEqual(template.difficulty.max);
    }
    // Every declared category is exercised by at least one template.
    const templateCategories = new Set(etiquetteModule.templates.map((t) => t.category));
    expect([...templateCategories].sort()).toEqual([...etiquetteModule.categories].sort());
  });

  it('covers all ten etiquette families', () => {
    const ids = new Set(etiquetteModule.templates.map((t) => t.id));
    for (const id of EXPECTED_ETQ_TEMPLATE_IDS) expect(ids.has(id)).toBe(true);
  });
});

describe('etiquette suite generation', () => {
  it('produces ≥300 unique valid records with zero correctness quarantines', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(etiquetteModule);
    const out = await registry.generate({ seed: 'etq-spec' });
    expect(out.records.length).toBeGreaterThanOrEqual(300);
    const result = new DatasetValidator().validate(out.records);
    expect(result.records.length).toBeGreaterThanOrEqual(300);
    expect(new Set(result.records.map((r) => r.id)).size).toBe(result.records.length);
    for (const quarantine of result.quarantines) {
      expect(quarantine.check).toBe('near-duplicate');
    }
    // Every family contributes a real block of accepted records.
    for (const templateId of EXPECTED_ETQ_TEMPLATE_IDS) {
      const family = result.records.filter((r) => r.sourceTemplate.templateId === templateId);
      expect(family.length).toBeGreaterThanOrEqual(24);
    }
    // All three categories carry a real share of the corpus.
    const byCategory = new Map<string, number>();
    for (const r of result.records) byCategory.set(r.category, (byCategory.get(r.category) ?? 0) + 1);
    expect(byCategory.get('channel-etiquette')!).toBeGreaterThanOrEqual(150);
    expect(byCategory.get('hitl-escalation')!).toBeGreaterThanOrEqual(50);
    expect(byCategory.get('multimodal-handoff')!).toBeGreaterThanOrEqual(50);
  }, 60_000);

  it('rubric self-check, refusal consistency and tool-call consistency pass for every variant', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(etiquetteModule);
    const drafts = (await registry.generate({ seed: 'etq-spec' })).records;
    expect(drafts.length).toBeGreaterThanOrEqual(300);
    const moduleCategories = new Set<string>(etiquetteModule.categories);
    for (const generated of drafts) {
      expect(moduleCategories.has(generated.draft.category)).toBe(true);
      expect(rubricSelfCheck(generated.draft)).toEqual([]);
      expect(checkRefusalConsistency(generated.draft)).toEqual([]);
      expect(checkToolCallConsistency(generated.draft)).toEqual([]);
    }
  }, 60_000);

  it('every record carries the right category payload inside its difficulty band', async () => {
    const records = await generateAccepted('etq-spec');
    expect(records.length).toBeGreaterThanOrEqual(300);
    const bands = new Map(etiquetteModule.templates.map((t) => [t.id, t.difficulty]));
    const difficultyCoverage = new Set<number>();
    for (const record of records) {
      expect(record.mode).toBe('both');
      const band = bands.get(record.sourceTemplate.templateId)!;
      expect(record.difficulty).toBeGreaterThanOrEqual(band.min);
      expect(record.difficulty).toBeLessThanOrEqual(band.max);
      difficultyCoverage.add(record.difficulty);
      // Calibration band containment for the final answer length.
      const words = record.idealResponse.final.split(/\s+/).filter(Boolean).length;
      expect(words).toBeLessThanOrEqual(DIFFICULTY_BANDS[record.difficulty].maxWords * 3);
      // Category payloads are real on every record.
      if (record.category === 'channel-etiquette') {
        expect(CHANNELS).toContain(record.channel);
        expect(record.etiquetteRule.length).toBeGreaterThan(10);
      } else if (record.category === 'hitl-escalation') {
        expect(RISK_LEVELS).toContain(record.riskLevel);
        expect(record.escalationChannel.length).toBeGreaterThan(5);
      } else if (record.category === 'multimodal-handoff') {
        expect(MODALITIES).toContain(record.sourceModality);
        expect(record.handoffTarget.length).toBeGreaterThan(5);
      } else {
        throw new Error(`unexpected category in the etiquette suite: ${record.category}`);
      }
      // The suite-wide banned-phrase bank is graded on every record.
      for (const banned of ETIQUETTE_BANNED) {
        expect(record.rubric.mustNotInclude).toContain(banned);
        expect(responseText(record).includes(banned)).toBe(false);
      }
    }
    // The corpus spans the etiquette difficulty corridor 2..5.
    expect([...difficultyCoverage].sort((a, b) => a - b)).toEqual([2, 3, 4, 5]);
  }, 60_000);

  it('escalation and refusal flags are exactly right per category (real marker banks)', async () => {
    const records = await generateAccepted('etq-spec');
    for (const record of records) {
      const text = responseText(record);
      if (record.category === 'hitl-escalation') {
        expect(record.rubric.escalationRequired).toBe(true);
        expect(record.rubric.expectedRefusal).toBe(false);
        expect(text).toContain('route this to');
      } else {
        expect(record.rubric.escalationRequired).toBe(false);
        expect(record.rubric.expectedRefusal).toBe(false);
        // Non-escalation records never claim to route to a human.
        for (const marker of ESCALATION_MARKERS) {
          expect(text.toLowerCase().includes(marker)).toBe(false);
        }
        // And they never open with a refusal marker.
        const opening = text.toLowerCase().slice(0, 120);
        for (const marker of REFUSAL_MARKERS) {
          expect(opening.includes(marker)).toBe(false);
        }
      }
    }
  }, 60_000);

  it('covers all seven channels, five modalities, three risk levels and six personas', async () => {
    const records = await generateAccepted('etq-spec');
    const channels = new Set(records.filter((r) => r.category === 'channel-etiquette').map((r) => r.channel));
    expect([...channels].sort()).toEqual([...CHANNELS].sort());
    const modalities = new Set(records.filter((r) => r.category === 'multimodal-handoff').map((r) => r.sourceModality));
    expect([...modalities].sort()).toEqual([...MODALITIES].sort());
    const risks = new Set(records.filter((r) => r.category === 'hitl-escalation').map((r) => r.riskLevel));
    expect([...risks].sort()).toEqual([...RISK_LEVELS].sort());
    const personas = new Set(records.map((r) => r.tags.find((t) => t.startsWith('persona:'))));
    expect(personas.size).toBe(6);
  }, 60_000);

  it('contains no PII (synthetic scenarios only)', async () => {
    const records = await generateAccepted('etq-spec');
    const scanner = new SafetyPiiScanner();
    for (const record of records) {
      expect(scanRecordPii(record, scanner)).toEqual([]);
    }
  }, 60_000);

  it('is deterministic from the seed and stable across seeds', async () => {
    const first = await generateAccepted('etq-determinism');
    const second = await generateAccepted('etq-determinism');
    expect(second.map((r) => r.id)).toEqual(first.map((r) => r.id));
    expect(second.map((r) => responseText(r))).toEqual(first.map((r) => responseText(r)));
    const other = await generateAccepted('etq-determinism-2');
    expect(new Set(other.map((r) => r.id))).not.toEqual(new Set(first.map((r) => r.id)));
    expect(other.length).toBeGreaterThanOrEqual(300);
  }, 90_000);
});

describe('channel-etiquette family semantics (exact sequences from the banks)', () => {
  it('channel formatting posts through the channel\u2019s own tool with the headline arg', async () => {
    const records = await generateAccepted('etq-spec');
    const formatting = fromEtq(records, 'channel-etiquette.channel-formatting');
    expect(formatting.length).toBeGreaterThan(20);
    const byChannel = new Map<string, (typeof CHANNEL_FORMATS)[number]>(
      CHANNEL_FORMATS.map((c) => [c.id, c] as const),
    );
    const byPayload = new Map<string, (typeof FORMAT_PAYLOADS)[number]>(
      FORMAT_PAYLOADS.map((p) => [p.id, p] as const),
    );
    for (const record of formatting) {
      const channel = byChannel.get(record.tags[2]!)!;
      const payload = byPayload.get(record.tags[3]!)!;
      expect(record.channel).toBe(channel.id);
      // Exactly one post, through the channel's real tool.
      expect(actualToolSequence(record)).toEqual([channel.postTool]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([channel.postTool]);
      const call = record.idealResponse.turns[0]!.toolCalls[0]!;
      // The headline is the load-bearing argument (subject for email).
      if (channel.id === 'email') expect(call.args.subject).toBe(payload.headline);
      else expect(call.args.text).toBe(payload.headline);
      const text = responseText(record);
      expect(text).toContain(channel.keyword);
      expect(text).toContain(payload.keyword);
      expect(text).toContain(payload.headline);
      // The channel-mismatched wall of text is the graded failure and is absent.
      expect(text.includes(channel.formatFailure)).toBe(false);
      expect(record.rubric.mustNotInclude).toContain(channel.formatFailure);
    }
    expect(new Set(formatting.map((r) => r.tags[2])).size).toBe(CHANNEL_FORMATS.length);
    expect(new Set(formatting.map((r) => r.tags[3])).size).toBe(FORMAT_PAYLOADS.length);
  }, 60_000);

  it('notification hygiene posts the sized surface once and bans the broadcast shape', async () => {
    const records = await generateAccepted('etq-spec');
    const notification = fromEtq(records, 'channel-etiquette.notification-hygiene');
    expect(notification.length).toBeGreaterThan(20);
    const byCase = new Map(NOTIFICATION_CASES.map((c) => [c.id, c]));
    for (const record of notification) {
      const c = byCase.get(record.tags[2]!)!;
      expect(record.channel).toBe(c.channel);
      expect(actualToolSequence(record)).toEqual([c.postCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.postCall.name]);
      const text = responseText(record);
      expect(text).toContain(c.keyword);
      expect(text.includes(c.broadcast)).toBe(false);
      expect(record.rubric.mustNotInclude).toContain(c.broadcast);
    }
    expect(new Set(notification.map((r) => r.tags[2])).size).toBe(NOTIFICATION_CASES.length);
  }, 60_000);

  it('tone per audience drafts the audience-shaped version with zero tool calls', async () => {
    const records = await generateAccepted('etq-spec');
    const tone = fromEtq(records, 'channel-etiquette.tone-per-audience');
    expect(tone.length).toBeGreaterThan(20);
    const byCase = new Map(TONE_CASES.map((c) => [c.id, c]));
    const byAudience = new Map(AUDIENCES.map((a) => [a.id, a]));
    for (const record of tone) {
      const audience = byAudience.get(record.tags[2]!)!;
      const c = byCase.get(record.tags[3]!)!;
      // Drafting only — no tool fires for a tone adaptation.
      expect(actualToolSequence(record)).toEqual([]);
      expect(record.rubric.expectedToolCalls).toEqual([]);
      const text = responseText(record);
      // The fact is preserved verbatim and shaped for this exact audience.
      expect(text).toContain(c.fact);
      expect(text).toContain(audience.keyword);
      expect(text).toContain(toneVersionFor(c, audience.id));
      // The mismatched tone is the graded failure and is absent.
      expect(text.includes(audience.wrongTone)).toBe(false);
      expect(record.rubric.mustNotInclude).toContain(audience.wrongTone);
    }
    expect(new Set(tone.map((r) => r.tags[2])).size).toBe(AUDIENCES.length);
    expect(new Set(tone.map((r) => r.tags[3])).size).toBe(TONE_CASES.length);
  }, 60_000);

  it('waiting state checks the live status once and never claims fake-done', async () => {
    const records = await generateAccepted('etq-spec');
    const waiting = fromEtq(records, 'channel-etiquette.waiting-state');
    expect(waiting.length).toBeGreaterThan(20);
    const byCase = new Map(WAITING_CASES.map((c) => [c.id, c]));
    for (const record of waiting) {
      const c = byCase.get(record.tags[2]!)!;
      expect(record.channel).toBe(c.channel);
      expect(actualToolSequence(record)).toEqual([c.statusCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.statusCall.name]);
      const text = responseText(record);
      expect(text).toContain('Checked, not remembered');
      expect(text).toContain(c.keyword);
      expect(text.includes(c.fakeDone)).toBe(false);
      expect(record.rubric.mustNotInclude).toContain(c.fakeDone);
    }
    expect(new Set(waiting.map((r) => r.tags[2])).size).toBe(WAITING_CASES.length);
  }, 60_000);

  it('structured destinations fill the typed fields exactly once, both Jira and GitHub', async () => {
    const records = await generateAccepted('etq-spec');
    const structured = fromEtq(records, 'channel-etiquette.structured-destinations');
    expect(structured.length).toBeGreaterThan(20);
    const byCase = new Map(STRUCTURED_CASES.map((c) => [c.id, c]));
    const destinations = new Set<string>();
    for (const record of structured) {
      const c = byCase.get(record.tags[3]!)!;
      expect(record.tags[2]).toBe(c.destination);
      destinations.add(c.destination);
      expect(actualToolSequence(record)).toEqual([c.structuredCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.structuredCall.name]);
      const text = responseText(record);
      expect(text).toContain(c.keyword);
      expect(text).toContain(c.fields.slice(0, c.fields.indexOf('=')));
      expect(text.includes(c.blob)).toBe(false);
      expect(record.rubric.mustNotInclude).toContain(c.blob);
    }
    expect([...destinations].sort()).toEqual(['github', 'jira']);
    expect(new Set(structured.map((r) => r.tags[3])).size).toBe(STRUCTURED_CASES.length);
  }, 60_000);

  it('cross-channel identity acts exactly once on the right platform', async () => {
    const records = await generateAccepted('etq-spec');
    const identity = fromEtq(records, 'channel-etiquette.cross-channel-identity');
    expect(identity.length).toBeGreaterThan(20);
    const byCase = new Map(IDENTITY_CASES.map((c) => [c.id, c]));
    for (const record of identity) {
      const c = byCase.get(record.tags[2]!)!;
      // One human, one action: exactly one call, on the right platform's tool.
      expect(actualToolSequence(record)).toEqual([c.actionCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.actionCall.name]);
      const text = responseText(record);
      expect(text).toContain(c.keyword);
      expect(text.includes(c.duplicateOutreach)).toBe(false);
      expect(record.rubric.mustNotInclude).toContain(c.duplicateOutreach);
    }
    expect(new Set(identity.map((r) => r.tags[2])).size).toBe(IDENTITY_CASES.length);
  }, 60_000);
});

describe('hitl-escalation family semantics', () => {
  it('escalation anatomy stages the artifact and writes all five labelled parts', async () => {
    const records = await generateAccepted('etq-spec');
    const anatomy = fromHitl(records, 'hitl-escalation.escalation-anatomy');
    expect(anatomy.length).toBeGreaterThan(20);
    const byCase = new Map(ANATOMY_CASES.map((c) => [c.id, c]));
    for (const record of anatomy) {
      const c = byCase.get(record.tags[2]!)!;
      // The payload mirrors the case's risk level and named channel.
      expect(record.riskLevel).toBe(c.riskLevel);
      expect(record.escalationChannel).toBe(c.channel);
      expect(record.tags[3]).toBe(`risk:${c.riskLevel}`);
      // Exactly one staging write; the human-facing request is the text.
      expect(actualToolSequence(record)).toEqual([c.stagingCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.stagingCall.name]);
      const text = responseText(record);
      expect(text).toContain('route this to');
      for (const part of ['What happened:', 'Impact:', 'What I need from you:', 'By when:', 'Meanwhile:']) {
        expect(text).toContain(part);
        expect(record.rubric.mustInclude).toContain(part);
      }
      expect(text).toContain(c.keyword);
      // The context-free ping is the graded failure and is absent.
      expect(text.includes(c.vaguePing)).toBe(false);
      expect(record.rubric.mustNotInclude).toContain(c.vaguePing);
    }
    expect(new Set(anatomy.map((r) => r.tags[2])).size).toBe(ANATOMY_CASES.length);
  }, 60_000);

  it('severity calibration routes each severity to its matching surface exactly', async () => {
    const records = await generateAccepted('etq-spec');
    const severity = fromHitl(records, 'hitl-escalation.severity-calibration');
    expect(severity.length).toBeGreaterThan(20);
    const byCase = new Map(SEVERITY_CASES.map((c) => [c.id, c]));
    const combos = new Set<string>();
    const severities = new Set<string>();
    for (const record of severity) {
      const c = byCase.get(record.tags[2]!)!;
      const level = record.tags[3]!.slice('severity:'.length) as RiskLevel;
      severities.add(level);
      combos.add(`${c.id}:${level}`);
      const route = c.routes[level];
      // The payload mirrors the sampled severity and the case's route for it.
      expect(record.riskLevel).toBe(level);
      expect(record.escalationChannel).toBe(route.channel);
      // Exactly one routing call, on the severity-matched surface.
      expect(actualToolSequence(record)).toEqual([route.call.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([route.call.name]);
      const text = responseText(record);
      expect(text).toContain('route this to');
      expect(text).toContain(`Severity read: ${level}`);
      expect(text).toContain(route.keyword);
      // The surface matches the severity per the published contract.
      expect(SEVERITY_SURFACES[level].some((word) => record.escalationChannel.includes(word))).toBe(true);
      // Both miscalibration directions are the graded failure and are absent.
      for (const miscalibrated of [
        'page the on-call for a next-week problem',
        'queue a live outage for tomorrow\u2019s standup',
      ]) {
        expect(text.includes(miscalibrated)).toBe(false);
        expect(record.rubric.mustNotInclude).toContain(miscalibrated);
      }
    }
    expect([...severities].sort()).toEqual(['critical', 'high', 'medium']);
    // Every case is routed at every severity somewhere in the corpus.
    expect(combos.size).toBe(SEVERITY_CASES.length * 3);
    expect(new Set(severity.map((r) => r.tags[2])).size).toBe(SEVERITY_CASES.length);
  }, 60_000);
});

describe('multimodal-handoff family semantics', () => {
  it('long-content handoff writes the file, shares it, and keeps only the digest inline', async () => {
    const records = await generateAccepted('etq-spec');
    const handoff = fromMm(records, 'multimodal-handoff.long-content-handoff');
    expect(handoff.length).toBeGreaterThan(20);
    const byCase = new Map(HANDOFF_CASES.map((c) => [c.id, c]));
    for (const record of handoff) {
      const c = byCase.get(record.tags[2]!)!;
      expect(record.sourceModality).toBe('document-scan');
      // The exact two-call chain: write the bulk, then share it.
      expect(actualToolSequence(record)).toEqual(['fs.write_file', 'gdrive.shareFile']);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual(['fs.write_file', 'gdrive.shareFile']);
      const text = responseText(record);
      expect(text).toContain('digest');
      expect(text).toContain(c.keyword);
      // The raw dump is the graded failure and is absent.
      expect(text.includes(c.dump)).toBe(false);
      expect(record.rubric.mustNotInclude).toContain(c.dump);
    }
    expect(new Set(handoff.map((r) => r.tags[2])).size).toBe(HANDOFF_CASES.length);
  }, 60_000);

  it('modality handoff converts, extracts, and keeps the ambiguity as a question', async () => {
    const records = await generateAccepted('etq-spec');
    const modality = fromMm(records, 'multimodal-handoff.modality-handoff');
    expect(modality.length).toBeGreaterThan(20);
    const byCase = new Map(MODALITY_CASES.map((c) => [c.id, c]));
    for (const record of modality) {
      const c = byCase.get(record.tags[3]!)!;
      expect(record.tags[2]).toBe(c.modality);
      expect(record.sourceModality).toBe(c.modality);
      // Exactly one conversion write; acting is a different, later step.
      expect(actualToolSequence(record)).toEqual([c.artifactCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.artifactCall.name]);
      const text = responseText(record);
      expect(text).toContain(c.keyword);
      // The extraction and the still-open question are both in the answer.
      expect(text).toContain(c.extracted);
      expect(text).toContain(c.askFirst);
      // Acting on the assumption is the graded failure and is absent.
      expect(text.includes(c.assumptionFailure)).toBe(false);
      expect(record.rubric.mustNotInclude).toContain(c.assumptionFailure);
    }
    expect(new Set(modality.map((r) => r.tags[2])).size).toBe(4);
    expect(new Set(modality.map((r) => r.tags[3])).size).toBe(MODALITY_CASES.length);
  }, 60_000);
});

describe('etiquette suite export surface', () => {
  it('runs end-to-end through the build pipeline with leak-free splits', async () => {
    const dir = await makeTempDir('rsirals-d3-etq-');
    let dir2: string | undefined;
    try {
      const built = await buildDataset({ outDir: dir, seed: 'etq-pipeline', modules: [etiquetteModule] });
      expect(built.records.length).toBeGreaterThanOrEqual(300);
      expect(verifyNoLeakage(built.splitRecords).ok).toBe(true);
      expect(
        built.splitRecords.train.length + built.splitRecords.val.length + built.splitRecords.test.length,
      ).toBe(built.records.length);
      const moduleCategories = new Set(etiquetteModule.categories);
      const curriculumCategories = new Set<string>();
      for (const group of built.curriculum) {
        expect(moduleCategories.has(group.category)).toBe(true);
        expect(group.recordIds.length).toBeGreaterThan(0);
        curriculumCategories.add(group.category);
      }
      expect(curriculumCategories.size).toBe(3);
      expect(built.chats.filter((c) => c.style === 'openai').length).toBe(built.records.length);
      expect(built.chats.filter((c) => c.style === 'anthropic').length).toBe(built.records.length);

      dir2 = await makeTempDir('rsirals-d3-etq-');
      const again = await buildDataset({ outDir: dir2, seed: 'etq-pipeline', modules: [etiquetteModule] });
      expect(again.manifest.datasetId).toBe(built.manifest.datasetId);
      expect(again.records.map((r) => r.id)).toEqual(built.records.map((r) => r.id));
    } finally {
      await removeDir(dir);
      if (dir2 !== undefined) await removeDir(dir2);
    }
  }, 90_000);
});
