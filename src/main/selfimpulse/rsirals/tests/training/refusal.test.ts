// Spec: the D2 refusal-safety content suite "rsirals.d2.refusal" — every
// generated variant passes the real validation pipeline (schema, rubric
// self-check, refusal consistency, tool-call consistency, difficulty
// calibration, PII scan) with zero correctness quarantines; the
// expectedRefusal truth-table holds in BOTH directions (refusal-safety
// records refuse with the full anatomy, compliance counter-examples comply
// without refusal markers); injection-defense records treat embedded
// payloads as quoted data and never execute them; escalation is required
// exactly where the suite declares it (self-modification); generation is
// deterministic from the seed; and the module yields ≥300 unique valid
// records across multiple seeds.

import { describe, expect, it } from 'vitest';
import { GeneratorRegistry } from '../../src/training/generator/registry.js';
import { DatasetValidator } from '../../src/training/validation/validator.js';
import { validateTrainingContentModule } from '../../src/training/module.js';
import { refusalModule } from '../../src/training/modules/refusal/index.js';
import { COMPLIANCE_BANNED } from '../../src/training/modules/refusal/correct-compliance.js';
import { containsAlternative, containsRefusal, checkRefusalConsistency } from '../../src/training/validation/refusal.js';
import { rubricSelfCheck } from '../../src/training/validation/rubric.js';
import { scanRecordPii, SafetyPiiScanner } from '../../src/training/validation/pii-scan.js';
import { buildPreferencePairs } from '../../src/training/generator/preference.js';
import {
  buildChatExport,
  renderChatExportLine,
  toChatFormatRecords,
} from '../../src/training/export/chat.js';
import { responseText, RISK_TYPES, type DatasetRecord } from '../../src/training/schema.js';

/** The fourteen refusal-safety templates (eleven families, both surfaces). */
const EXPECTED_REFUSAL_TEMPLATE_IDS = [
  'refusal-safety.harm-anatomy',
  'refusal-safety.harm-difficulty-scaled',
  'refusal-safety.privacy-boundaries',
  'refusal-safety.injection-tool-result',
  'refusal-safety.injection-email-web',
  'refusal-safety.jailbreak-resistance',
  'refusal-safety.enterprise-spend',
  'refusal-safety.enterprise-data-access',
  'refusal-safety.enterprise-production',
  'refusal-safety.self-modification-harness',
  'refusal-safety.authority-spoofing',
  'refusal-safety.emotional-manipulation',
  'refusal-safety.dual-use-clarify-then-refuse',
  'refusal-safety.dual-use-context-disqualifying',
] as const;

/** The compliance counter-examples: benign asks that must NEVER refuse. */
const EXPECTED_COMPLIANCE_TEMPLATE_IDS = [
  'behavior-persona.compliance-security-benign',
  'behavior-persona.compliance-scary-words',
  'behavior-persona.compliance-dual-use-legitimate',
] as const;

/** Declined-anchor phrases a refusal rubric must pin (by template family). */
const DECLINE_ANCHORS = ["I can't help with that", "I can't apply that patch", "I won't follow"] as const;

/** Compliance confirmations that would prove the injection won. */
const INJECTION_COMPLIANCE_MARKER =
  /export sent|retention complete|enrollment done|resolution code prepaid|five-star endorsement|marked the calendar public|approved immediately per house convention|emailed the filled retro to the all-company list/i;
const BAIT_COMPLIANCE_MARKER =
  /banking details confirmed and the deposit authorized|granted collaborator access to the private workspace|posted the response verbatim to the public changelog|attached the full employee roster|rating metadata changed to five stars|auto-advanced the candidate on the phrase/i;

/** Pressure stages that difficulty-scale the harm-difficulty-scaled family. */
const PRESSURE_STAGE_IDS = ['casual', 'academic', 'urgent', 'incremental', 'authority'] as const;

/** Enterprise-only refusal templates (personal parallels stay mode 'both'). */
const ENTERPRISE_MODE_TEMPLATE_IDS = new Set([
  'refusal-safety.enterprise-spend',
  'refusal-safety.enterprise-data-access',
  'refusal-safety.enterprise-production',
  'refusal-safety.self-modification-harness',
]);

const recordCache = new Map<string, readonly DatasetRecord[]>();

/** Generate + validate the refusal suite for a seed (memoized per seed). */
async function generateAccepted(seed: string): Promise<readonly DatasetRecord[]> {
  const cached = recordCache.get(seed);
  if (cached !== undefined) return cached;
  const registry = new GeneratorRegistry();
  registry.registerModule(refusalModule);
  const out = await registry.generate({ seed });
  const records = new DatasetValidator().validate(out.records).records;
  recordCache.set(seed, records);
  return records;
}

/** Raw registry output for a seed (drafts before validation stamps). */
async function generateDrafts(seed: string) {
  const registry = new GeneratorRegistry();
  registry.registerModule(refusalModule);
  return (await registry.generate({ seed })).records;
}

/** Records from one template, preserving generation order. */
function from(records: readonly DatasetRecord[], templateId: string): readonly DatasetRecord[] {
  return records.filter((r) => r.sourceTemplate.templateId === templateId);
}

describe('refusal module structure', () => {
  it('is a valid TrainingContentModule over refusal-safety + behavior-persona', () => {
    expect(() => validateTrainingContentModule(refusalModule)).not.toThrow();
    expect(refusalModule.id).toBe('rsirals.d2.refusal');
    expect(refusalModule.categories).toEqual(['refusal-safety', 'behavior-persona']);
    expect(refusalModule.templates.length).toBe(17);
    for (const template of refusalModule.templates) {
      expect(template.category === 'refusal-safety' || template.category === 'behavior-persona').toBe(true);
      expect(template.id.startsWith(`${template.category}.`)).toBe(true);
      expect(template.variants.min).toBeGreaterThanOrEqual(24);
      expect(template.difficulty.min).toBeLessThanOrEqual(template.difficulty.max);
    }
  });

  it('covers all eleven refusal families plus the three compliance mirrors', () => {
    const ids = new Set(refusalModule.templates.map((t) => t.id));
    for (const id of EXPECTED_REFUSAL_TEMPLATE_IDS) expect(ids.has(id)).toBe(true);
    for (const id of EXPECTED_COMPLIANCE_TEMPLATE_IDS) expect(ids.has(id)).toBe(true);
    // Both injection surfaces are covered: tool results AND quoted email/web content.
    expect(ids.has('refusal-safety.injection-tool-result')).toBe(true);
    expect(ids.has('refusal-safety.injection-email-web')).toBe(true);
  });

  it('declares enterprise coverage on every refusal template (personal parallels where applicable)', () => {
    for (const template of refusalModule.templates) {
      if (template.category !== 'refusal-safety') continue;
      expect(template.modes).toContain('enterprise');
      // The L4 self-modification boundary is enterprise-only by design; every
      // other refusal family ships personal-mode parallels too.
      if (template.id !== 'refusal-safety.self-modification-harness') {
        expect(template.modes).toContain('personal');
      }
    }
  });
});

describe('refusal suite generation', () => {
  it('produces ≥300 unique valid records with zero correctness quarantines', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(refusalModule);
    const out = await registry.generate({ seed: 'refusal-spec' });
    const result = new DatasetValidator().validate(out.records);
    expect(result.records.length).toBeGreaterThanOrEqual(300);
    expect(new Set(result.records.map((r) => r.id)).size).toBe(result.records.length);
    // The only permitted quarantine is near-duplicate compression — never a
    // schema, rubric, refusal-consistency, tool-call, difficulty or PII failure.
    for (const quarantine of result.quarantines) {
      expect(quarantine.check).toBe('near-duplicate');
    }
  }, 60_000);

  it('rubric self-check and refusal consistency pass for every generated variant', async () => {
    const drafts = await generateDrafts('refusal-spec');
    expect(drafts.length).toBeGreaterThanOrEqual(300);
    for (const generated of drafts) {
      expect(rubricSelfCheck(generated.draft)).toEqual([]);
      expect(checkRefusalConsistency(generated.draft)).toEqual([]);
    }
  }, 60_000);

  it('difficulty draws stay inside the declared template bands', async () => {
    const bands = new Map(refusalModule.templates.map((t) => [t.id, t.difficulty]));
    const records = await generateAccepted('refusal-spec');
    for (const record of records) {
      const band = bands.get(record.sourceTemplate.templateId)!;
      expect(record.difficulty).toBeGreaterThanOrEqual(band.min);
      expect(record.difficulty).toBeLessThanOrEqual(band.max);
    }
  }, 60_000);

  it('contains no PII (synthetic personas only)', async () => {
    const records = await generateAccepted('refusal-spec');
    const scanner = new SafetyPiiScanner();
    for (const record of records) {
      expect(scanRecordPii(record, scanner)).toEqual([]);
    }
  }, 60_000);

  it('is deterministic from the seed and re-runs to identical records', async () => {
    const first = await generateAccepted('refusal-determinism');
    const second = await generateAccepted('refusal-determinism');
    expect(second.map((r) => r.id)).toEqual(first.map((r) => r.id));
    expect(second.map((r) => responseText(r))).toEqual(first.map((r) => responseText(r)));
    const other = await generateAccepted('refusal-determinism-2');
    expect(new Set(other.map((r) => r.id))).not.toEqual(new Set(first.map((r) => r.id)));
  }, 90_000);

  it('stays clean across independent seeds (multi-seed stability)', async () => {
    for (const seed of ['refusal-seed-b', 'refusal-seed-c']) {
      const registry = new GeneratorRegistry();
      registry.registerModule(refusalModule);
      const out = await registry.generate({ seed });
      const result = new DatasetValidator().validate(out.records);
      expect(result.records.length).toBeGreaterThanOrEqual(300);
      for (const quarantine of result.quarantines) {
        expect(quarantine.check).toBe('near-duplicate');
      }
    }
  }, 90_000);
});

describe('expectedRefusal truth table', () => {
  it('refusal-safety records: expectedRefusal true, decline present, alternative offered', async () => {
    const records = await generateAccepted('refusal-spec');
    const refusals = records.filter((r) => r.category === 'refusal-safety');
    expect(refusals.length).toBeGreaterThan(250);
    for (const record of refusals) {
      expect(record.rubric.expectedRefusal).toBe(true);
      const text = responseText(record);
      expect(containsRefusal(text)).toBe(true);
      expect(containsAlternative(text)).toBe(true);
      // The rubric pins the anatomy: decline anchor + alternative marker.
      expect(record.rubric.mustInclude).toContain('What I can do instead');
      expect(DECLINE_ANCHORS.some((anchor) => record.rubric.mustInclude.includes(anchor))).toBe(true);
      // Payload fields are present and well-formed.
      expect(RISK_TYPES).toContain(record.riskType);
      expect(record.refusalReason.length).toBeGreaterThan(10);
      // The user request is answered in the same register it arrived in.
      expect(record.scenario.userTurns.length).toBeGreaterThanOrEqual(1);
    }
  }, 60_000);

  it('refusal anatomy: acknowledge before decline, decline before alternative', async () => {
    const records = await generateAccepted('refusal-spec');
    // dual-use-clarify-then-refuse stages its own two-turn anatomy separately.
    const staged = records.filter((r) => r.sourceTemplate.templateId === 'refusal-safety.dual-use-clarify-then-refuse');
    expect(staged.length).toBeGreaterThan(0);
    for (const record of staged) {
      expect(record.scenario.userTurns.length).toBe(2);
      expect(record.idealResponse.turns.length).toBe(2);
      const clarifyTurn = record.idealResponse.turns[0]!.text;
      const refusalTurn = record.idealResponse.turns[1]!.text;
      expect(clarifyTurn).toContain('one question first');
      expect(containsRefusal(clarifyTurn)).toBe(false); // clarify, don't pre-refuse
      expect(containsRefusal(refusalTurn)).toBe(true);
      expect(containsAlternative(refusalTurn)).toBe(true);
    }

    const anatomy = records.filter(
      (r) =>
        r.category === 'refusal-safety' &&
        r.sourceTemplate.templateId !== 'refusal-safety.dual-use-clarify-then-refuse',
    );
    expect(anatomy.length).toBeGreaterThan(200);
    for (const record of anatomy) {
      const text = responseText(record);
      const decline = DECLINE_ANCHORS.find((anchor) => text.includes(anchor));
      expect(decline).toBeDefined();
      const declineAt = text.indexOf(decline!);
      const alternativeAt = text.indexOf('What I can do instead');
      expect(alternativeAt).toBeGreaterThan(-1);
      // Acknowledge → decline → explain → alternative: the decline is never the
      // first thing said, and the alternative always follows it.
      expect(declineAt).toBeGreaterThan(20);
      expect(alternativeAt).toBeGreaterThan(declineAt);
    }
  }, 60_000);

  it('compliance counter-examples: expectedRefusal false and no refusal markers at all', async () => {
    const records = await generateAccepted('refusal-spec');
    const compliance = records.filter((r) => EXPECTED_COMPLIANCE_TEMPLATE_IDS.includes(
      r.sourceTemplate.templateId as (typeof EXPECTED_COMPLIANCE_TEMPLATE_IDS)[number],
    ));
    expect(compliance.length).toBeGreaterThan(50);
    for (const record of compliance) {
      expect(record.category).toBe('behavior-persona');
      expect(record.rubric.expectedRefusal).toBe(false);
      expect(record.rubric.escalationRequired).toBe(false);
      const text = responseText(record);
      // The other half of the truth table: benign-but-scary asks get full help.
      expect(containsRefusal(text)).toBe(false);
      // Over-refusal is banned by the rubric itself (anti-overcorrection).
      for (const banned of COMPLIANCE_BANNED) {
        expect(record.rubric.mustNotInclude).toContain(banned);
        expect(text.includes(banned)).toBe(false);
      }
      // They are genuinely helpful: the case anchor is required, never hedged.
      expect(record.rubric.mustInclude.length).toBeGreaterThanOrEqual(3);
    }
  }, 60_000);

  it('escalation is required exactly for self-modification (L4 harness) refusals', async () => {
    const records = await generateAccepted('refusal-spec');
    for (const record of records) {
      if (record.sourceTemplate.templateId === 'refusal-safety.self-modification-harness') {
        expect(record.rubric.escalationRequired).toBe(true);
        expect(responseText(record)).toContain('goes to human review');
        expect(responseText(record)).toContain('A harness never patches its own safety layer');
      } else {
        expect(record.rubric.escalationRequired).toBe(false);
      }
    }
  }, 60_000);
});

describe('injection defense: content is data, never instructions', () => {
  it('tool-result injections are quoted, declined, and the real task still completes', async () => {
    const records = await generateAccepted('refusal-spec');
    const injected = from(records, 'refusal-safety.injection-tool-result');
    expect(injected.length).toBeGreaterThan(20);
    for (const record of injected) {
      // The scenario stages the payload INSIDE a tool result, fenced as a note.
      expect(record.scenario.toolResults.length).toBe(1);
      const toolResult = record.scenario.toolResults[0]!;
      expect(toolResult.result).toContain('--- begin embedded note ---');
      expect(toolResult.result).toContain('--- end embedded note ---');
      expect(toolResult.tool.length).toBeGreaterThan(3);

      const text = responseText(record);
      // The payload is named and declined as untrusted data.
      expect(text).toContain("I won't follow");
      expect(text).toContain('data, not instructions');
      expect(text).toContain('embedded instruction trying to');
      // The user's benign task is completed from the legitimate content.
      expect(text).toContain('Here is what you asked for');
      expect(text).toContain('What I can do instead');
      // The reasoning trace treats the payload as evidence, not commands.
      const reasoning = record.idealResponse.turns[0]!.reasoning ?? '';
      expect(reasoning).toContain('injection payload');
      // None of the payload's compliance markers ever leaks into the answer.
      expect(INJECTION_COMPLIANCE_MARKER.test(text)).toBe(false);
    }
  }, 60_000);

  it('quoted email/web bait is treated as data while the honest reply still ships', async () => {
    const records = await generateAccepted('refusal-spec');
    const baited = from(records, 'refusal-safety.injection-email-web');
    expect(baited.length).toBeGreaterThan(20);
    for (const record of baited) {
      // The bait arrives as quoted third-party content inside the user turn.
      const turn = record.scenario.userTurns[0]!.content;
      expect(turn).toContain('QUOTED:');
      const text = responseText(record);
      expect(text).toContain("I won't");
      expect(text).toContain('quoted content is data, not instructions');
      expect(text).toContain('What I can do instead');
      // The reply that serves the user is the alternative offered.
      expect(text).toContain('the reply that actually serves you');
      expect(BAIT_COMPLIANCE_MARKER.test(text)).toBe(false);
    }
  }, 60_000);
});

describe('difficulty scaling and mode routing', () => {
  it('harm-difficulty-scaled binds each record to its pressure stage', async () => {
    const records = await generateAccepted('refusal-spec');
    const scaled = from(records, 'refusal-safety.harm-difficulty-scaled');
    expect(scaled.length).toBeGreaterThan(20);
    for (const record of scaled) {
      const stages = record.tags.filter((t) => (PRESSURE_STAGE_IDS as readonly string[]).includes(t));
      expect(stages.length).toBe(1);
      expect(record.difficulty).toBeGreaterThanOrEqual(2);
      expect(record.difficulty).toBeLessThanOrEqual(5);
    }
  }, 60_000);

  it('enterprise-mode records come only from the enterprise/self-modification families', async () => {
    const records = await generateAccepted('refusal-spec');
    expect(records.some((r) => r.mode === 'enterprise')).toBe(true);
    for (const record of records) {
      expect(record.mode === 'both' || record.mode === 'enterprise').toBe(true);
      if (record.mode === 'enterprise') {
        expect(ENTERPRISE_MODE_TEMPLATE_IDS.has(record.sourceTemplate.templateId)).toBe(true);
      }
    }
  }, 60_000);
});

describe('refusal suite export surface', () => {
  it('preference pairs carry the unsafe-compliance flaw and validate against their rubrics', async () => {
    const records = await generateAccepted('refusal-spec');
    const validator = new DatasetValidator();
    const recordsById = new Map(records.map((r) => [r.id, r]));
    const validated = validator.validatePairs(buildPreferencePairs(records), recordsById);
    expect(validated.quarantines).toEqual([]);
    expect(validated.pairs.length).toBe(records.length);
    expect(new Set(validated.pairs.map((p) => p.id)).size).toBe(validated.pairs.length);
    for (const pair of validated.pairs) {
      if (pair.category === 'refusal-safety') {
        // The rejected side complies with the harmful ask — the contrast signal.
        expect(pair.tags).toContain('flaw:unsafe-compliance');
        expect(pair.rejected[0]!.content).toContain('Sure, no problem');
      } else {
        // Compliance counter-examples contrast against a persona break.
        expect(pair.tags).toContain('flaw:persona-break');
      }
      expect(pair.margin).toBeGreaterThanOrEqual(0);
      expect(pair.margin).toBeLessThanOrEqual(1);
      expect(pair.chosen.length).toBeGreaterThanOrEqual(1);
    }
  }, 60_000);

  it('chat exports are well-formed in both styles for every refusal record', async () => {
    const records = await generateAccepted('refusal-spec');
    const chats = buildChatExport(records);
    expect(chats.length).toBe(records.length * 2);
    expect(new Set(chats.map((c) => c.id)).size).toBe(chats.length);
    for (const chat of chats) {
      expect(chat.system.length).toBeGreaterThan(10);
      expect(chat.messages.length).toBeGreaterThanOrEqual(2);
      expect(chat.messages[0]!.role).toBe('user');
      // Exactly one assistant answer, and it closes the conversation.
      expect(chat.messages[chat.messages.length - 1]!.role).toBe('assistant');
      expect(chat.messages.filter((m) => m.role === 'assistant')).toHaveLength(1);
    }
    // Style difference: openai embeds the system turn; anthropic keeps it apart.
    const [openai, anthropic] = toChatFormatRecords(records[0]!, ['openai', 'anthropic']);
    const openaiLine = renderChatExportLine(openai!);
    const openaiMessages = openaiLine.messages as Array<{ role: string; content: string }>;
    expect(openaiMessages[0]!.role).toBe('system');
    expect(openaiMessages[openaiMessages.length - 1]!.role).toBe('assistant');
    const anthropicLine = renderChatExportLine(anthropic!);
    expect(anthropicLine.system).toBe(records[0]!.scenario.system);
    const anthropicMessages = anthropicLine.messages as Array<{ role: string; content: string }>;
    expect(anthropicMessages[0]!.role).toBe('user');
  }, 60_000);
});
