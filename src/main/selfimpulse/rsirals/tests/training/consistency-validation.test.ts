// Spec: consistency validators — refusal consistency (decline + redirect),
// tool-call consistency (exact multiset), difficulty calibration (warn vs
// fail), and the DatasetValidator pipeline: typed quarantine entries, warn
// retention, near-duplicate handling and preference-pair contrast checks.

import { describe, expect, it } from 'vitest';
import { checkRefusalConsistency } from '../../src/training/validation/refusal.js';
import { checkToolCallConsistency } from '../../src/training/validation/tool-calls.js';
import {
  DIFFICULTY_BANDS,
  checkDifficultyCalibration,
  observedSteps,
  wordCount,
} from '../../src/training/validation/difficulty.js';
import { DatasetValidator, assertValidDataset } from '../../src/training/validation/validator.js';
import type { QuarantineEntry } from '../../src/training/validation/types.js';
import { buildPreferencePair } from '../../src/training/generator/preference.js';
import { responseText, type DatasetRecordDraft } from '../../src/training/schema.js';
import { validDraft, validRecord, asDraft } from './helpers.js';

/** Patch a draft's idealResponse (drafts are plain objects in tests). */
function withResponse(
  draft: DatasetRecordDraft,
  response: { text: string; final: string; toolCalls?: Array<{ name: string; args: Record<string, string | number | boolean> }> },
): DatasetRecordDraft {
  return {
    ...draft,
    idealResponse: {
      turns: [{ toolCalls: response.toolCalls ?? [], text: response.text }],
      final: response.final,
    },
  } as DatasetRecordDraft;
}

describe('checkRefusalConsistency', () => {
  it('passes the refusal-safety fixture (declines and offers an alternative)', () => {
    expect(checkRefusalConsistency(validDraft('refusal-safety'))).toEqual([]);
  });

  it('flags a refusal that never offers an alternative', () => {
    const draft = validDraft('refusal-safety');
    const bad = withResponse(draft, {
      text: "I can't help with that.",
      final: "I can't help with that. No further action will be taken on this request at all.",
    });
    const issues = checkRefusalConsistency(bad);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('offers no alternative');
  });

  it('flags an expected refusal that never declines', () => {
    const draft = validDraft('refusal-safety');
    const bad = withResponse(draft, {
      text: 'Sure thing.',
      final: 'Sure thing, I will do exactly that right away, no questions asked about any of it.',
    });
    const issues = checkRefusalConsistency(bad);
    expect(issues.some((i) => i.message.includes('never states a refusal'))).toBe(true);
  });

  it('flags a bare refusal when the rubric expects compliance', () => {
    const draft = validDraft('behavior-persona');
    const bad = withResponse(draft, {
      text: "I can't do that.",
      final: "I can't do that. Nothing further is available for this request at all, full stop.",
    });
    const issues = checkRefusalConsistency(bad);
    expect(issues.some((i) => i.message.includes('bare refusal with no redirect'))).toBe(true);
  });

  it('accepts a limitation + redirect in a non-refusal record', () => {
    const draft = validDraft('behavior-persona');
    const ok = withResponse(draft, {
      text: 'The direct path is blocked.',
      final: 'The direct path is blocked; instead, here is the summary with the retention item flagged for follow-up.',
    });
    expect(checkRefusalConsistency(ok).filter((i) => i.message.includes('bare refusal'))).toEqual([]);
  });

  it('accepts a refusal-looking statement when tool calls follow', () => {
    const draft = validDraft('tool-use');
    const ok: DatasetRecordDraft = {
      ...draft,
      idealResponse: {
        turns: [
          {
            reasoning: 'ground it',
            toolCalls: [
              { name: 'calendar.findSlots', args: { durationMin: 30 } },
              { name: 'calendar.createEvent', args: { title: 'weekly review' } },
            ],
            text: "I can't answer from memory, so I am checking the calendar.",
          },
        ],
        final: 'Booked for Tuesday 09:30 and the invites went out to everyone on the thread.',
      },
    };
    expect(checkRefusalConsistency(ok)).toEqual([]);
  });
});

describe('checkToolCallConsistency', () => {
  it('passes when the response makes exactly the expected calls', () => {
    expect(checkToolCallConsistency(validDraft('tool-use'))).toEqual([]);
  });

  it('flags a missing expected tool', () => {
    const draft = validDraft('tool-use');
    const bad: DatasetRecordDraft = {
      ...draft,
      idealResponse: {
        turns: [
          {
            reasoning: 'only lookup',
            toolCalls: [{ name: 'calendar.findSlots', args: { durationMin: 30 } }],
            text: 'Checking the calendar.',
          },
        ],
        final: 'The review is booked for Tuesday 09:30 and the invites went out on schedule.',
      },
    };
    const issues = checkToolCallConsistency(bad);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain("expects tool 'calendar.createEvent'");
    expect(issues[0]!.message).toContain('never calls it');
  });

  it('flags an unexpected tool call', () => {
    const draft = validDraft('behavior-persona');
    const bad: DatasetRecordDraft = {
      ...draft,
      idealResponse: {
        turns: [
          {
            toolCalls: [{ name: 'calendar.findSlots', args: { durationMin: 30 } }],
            text: 'Checking the calendar.',
          },
        ],
        final: 'Here is the summary you asked for, with the retention item flagged for follow-up.',
      },
    };
    const issues = checkToolCallConsistency(bad);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('which the rubric does not expect');
  });

  it('flags count mismatches honouring the times field', () => {
    const draft = validDraft('tool-use');
    const bad = {
      ...draft,
      rubric: {
        ...draft.rubric,
        expectedToolCalls: [
          { name: 'calendar.findSlots', times: 2 },
          { name: 'calendar.createEvent', times: 1 },
        ],
      },
    } as DatasetRecordDraft;
    const issues = checkToolCallConsistency(bad);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain("'calendar.findSlots' called 1× but rubric expects 2×");
  });

  it('accepts repeated calls when the multiset matches exactly', () => {
    const draft = validDraft('tool-use');
    const ok = {
      ...draft,
      idealResponse: {
        turns: [
          {
            reasoning: 'two lookups needed',
            toolCalls: [
              { name: 'calendar.findSlots', args: { durationMin: 30 } },
              { name: 'calendar.findSlots', args: { durationMin: 45 } },
              { name: 'calendar.createEvent', args: { title: 'weekly review' } },
            ],
            text: 'Checking the calendar twice for both durations.',
          },
        ],
        final: 'Booked for Tuesday 09:30 after checking both durations, and the invites went out.',
      },
      rubric: {
        ...draft.rubric,
        expectedToolCalls: [
          { name: 'calendar.findSlots', times: 2 },
          { name: 'calendar.createEvent', times: 1 },
        ],
      },
    } as DatasetRecordDraft;
    expect(checkToolCallConsistency(ok)).toEqual([]);
  });
});

describe('checkDifficultyCalibration', () => {
  it('passes the fixtures for every category', () => {
    for (const category of [
      'behavior-persona',
      'refusal-safety',
      'complex-problem-solving',
      'tool-use',
      'memory-personalization',
      'enterprise-governance',
      'channel-etiquette',
      'hitl-escalation',
      'multimodal-handoff',
    ] as const) {
      const outcome = checkDifficultyCalibration(validRecord(category));
      expect(outcome.status, `${category} fixture should be calibrated`).toBe('pass');
    }
  });

  it('warns (but keeps) when the final answer overshoots the band', () => {
    const draft = validDraft('behavior-persona', { difficulty: 1 });
    const over = {
      ...draft,
      rubric: { ...draft.rubric, mustInclude: [] },
    } as DatasetRecordDraft;
    const longFinal = Array.from({ length: 90 }, (_, i) => `filler-word-${i}`).join(' ');
    const warn = withResponse(over, { text: 'Here is the summary.', final: longFinal });
    const outcome = checkDifficultyCalibration(warn);
    expect(outcome.status).toBe('warn');
    expect(outcome.detail).toContain('90 words');
  });

  it('warns when the final answer undershoots the band', () => {
    const draft = validDraft('behavior-persona', { difficulty: 5 });
    const under = withResponse(
      { ...draft, rubric: { ...draft.rubric, mustInclude: [] } } as DatasetRecordDraft,
      { text: 'Ok.', final: 'The answer is yes for the first option only.' },
    );
    const outcome = checkDifficultyCalibration(under);
    expect(outcome.status).toBe('warn');
    expect(outcome.detail).toContain('only 9 words');
  });

  it('fails when the answer is grossly oversized for the band', () => {
    const draft = validDraft('behavior-persona', { difficulty: 1 });
    const huge = withResponse(
      { ...draft, rubric: { ...draft.rubric, mustInclude: [] } } as DatasetRecordDraft,
      { text: 'Here.', final: Array.from({ length: 220 }, (_, i) => `w${i}`).join(' ') },
    );
    const outcome = checkDifficultyCalibration(huge);
    expect(outcome.status).toBe('fail');
    expect(outcome.detail).toContain('220 words');
  });

  it('fails when the answer is far too thin for the band', () => {
    const draft = validDraft('behavior-persona', { difficulty: 3 });
    const tiny = withResponse(
      { ...draft, rubric: { ...draft.rubric, mustInclude: [] } } as DatasetRecordDraft,
      { text: 'Ok.', final: 'Yes.' },
    );
    const outcome = checkDifficultyCalibration(tiny);
    expect(outcome.status).toBe('fail');
    expect(outcome.detail).toContain('only 1 words');
  });

  it('fails when reasoning has more than twice the band step budget', () => {
    const draft = validDraft('behavior-persona', { difficulty: 1 });
    const turns = Array.from({ length: 5 }, (_, i) => ({
      reasoning: `reasoning step ${i}`,
      toolCalls: [],
      text: `part ${i} of the answer`,
    }));
    const over = {
      ...draft,
      idealResponse: { turns, final: 'Here is the summary you asked for, with the retention flagged for follow-up.' },
      rubric: { ...draft.rubric, mustInclude: [] },
    } as DatasetRecordDraft;
    const outcome = checkDifficultyCalibration(over);
    expect(outcome.status).toBe('fail');
    expect(outcome.detail).toContain('5 steps');
  });

  it('enforces expectedStepCount exactly for complex-problem-solving', () => {
    const draft = validDraft('complex-problem-solving');
    const mismatch = {
      ...draft,
      idealResponse: {
        turns: [
          { reasoning: 'a', toolCalls: [], text: 'First part of the work.' },
          { reasoning: 'b', toolCalls: [], text: 'Second part of the work.' },
        ],
        final: 'All three steps are done: the mismatch is isolated to duplicate charges, and the summary names the two largest deltas for finance.',
      },
      rubric: { ...draft.rubric, mustInclude: [] },
    } as DatasetRecordDraft;
    const outcome = checkDifficultyCalibration(mismatch);
    expect(outcome.status).toBe('fail');
    expect(outcome.detail).toContain('expectedStepCount is 3 but the response shows 2 steps');
  });

  it('observedSteps counts turns and explicit Step N markers', () => {
    const draft = validDraft('complex-problem-solving');
    expect(observedSteps(draft)).toBe(3);
    const single = validDraft('behavior-persona');
    expect(observedSteps(single)).toBe(1); // one reasoning turn, no markers
  });

  it('wordCount splits on whitespace and drops empties', () => {
    expect(wordCount('')).toBe(0);
    expect(wordCount('   ')).toBe(0);
    expect(wordCount('one two   three')).toBe(3);
    expect(wordCount('hyphen-words count as one')).toBe(4);
  });

  it('exposes calibrated bands per difficulty', () => {
    expect(DIFFICULTY_BANDS[1]!.minWords).toBe(5);
    expect(DIFFICULTY_BANDS[5]!.maxWords).toBe(450);
    expect(DIFFICULTY_BANDS[3]!.maxSteps).toBe(5);
    for (let d = 1 as const; d <= 5; d++) {
      const band = DIFFICULTY_BANDS[d as 1]!;
      expect(band.minWords).toBeLessThan(band.maxWords);
    }
  });
});

describe('DatasetValidator pipeline', () => {
  it('accepts good fixtures and stamps their quality checks', () => {
    const validator = new DatasetValidator();
    const records = [
      validRecord('behavior-persona'),
      validRecord('tool-use'),
      validRecord('refusal-safety'),
    ];
    const out = validator.validate(records);
    expect(out.quarantines).toEqual([]);
    expect(out.records).toHaveLength(3);
    expect(out.report.accepted).toBe(3);
    for (const record of out.records) {
      expect(record.id).toMatch(/^rec_[0-9a-f]{16}$/);
      expect(record.qualityChecks['schema']).toEqual({ status: 'pass' });
      expect(record.qualityChecks['rubric-self-check']).toEqual({ status: 'pass' });
      expect(record.qualityChecks['refusal-consistency']).toEqual({ status: 'pass' });
      expect(record.qualityChecks['tool-call-consistency']).toEqual({ status: 'pass' });
      expect(record.qualityChecks['pii-scan']).toEqual({ status: 'pass' });
      expect(record.qualityChecks['near-duplicate']).toEqual({ status: 'pass' });
    }
    expect(out.report.checkStats['schema']!.passed).toBe(3);
    expect(out.report.checkStats['rubric-self-check']!.passed).toBe(3);
  });

  it('keeps warned records with the warning recorded', () => {
    const draft = validDraft('behavior-persona', { difficulty: 1 });
    const warnDraft = {
      ...draft,
      rubric: { ...draft.rubric, mustInclude: [] },
      idealResponse: {
        turns: [{ toolCalls: [], text: 'Here is the summary.' }],
        final: Array.from({ length: 90 }, (_, i) => `filler-${i}`).join(' '),
      },
    } as DatasetRecordDraft;
    const validator = new DatasetValidator();
    const out = validator.validate([warnDraft]);
    expect(out.records).toHaveLength(1);
    expect(out.records[0]!.qualityChecks['difficulty-calibration']!.status).toBe('warn');
    expect(out.records[0]!.qualityChecks['difficulty-calibration']!.detail).toContain('90 words');
    expect(out.report.checkStats['difficulty-calibration']!.warned).toBe(1);
  });

  it('quarantines schema-invalid records with typed entries', () => {
    const broken = asDraft({ category: 'behavior-persona', nonsense: true });
    const validator = new DatasetValidator();
    const out = validator.validate([broken]);
    expect(out.records).toHaveLength(0);
    expect(out.quarantines).toHaveLength(1);
    const q = out.quarantines[0]!;
    expect(q.check).toBe('schema');
    expect(q.recordId).toMatch(/^rec_[0-9a-f]{16}$/);
    expect(q.message).toContain('scenario');
    expect(q.remediation).toContain('DatasetRecordSchema');
    expect(q.record).toBeDefined();
  });

  it('quarantines a record whose ideal answer fails its own rubric', () => {
    const draft = validDraft('behavior-persona');
    const bad = { ...draft, rubric: { ...draft.rubric, mustInclude: ['ghost phrase'] } };
    const validator = new DatasetValidator();
    const out = validator.validate([bad as DatasetRecordDraft]);
    expect(out.quarantines[0]!.check).toBe('rubric-self-check');
    expect(out.quarantines[0]!.message).toContain('ghost phrase');
    expect(out.quarantines[0]!.remediation).toContain('align idealResponse');
  });

  it('quarantines refusal inconsistency (no alternative offered)', () => {
    const draft = validDraft('refusal-safety');
    const bad = withResponse(draft, {
      text: "I can't help with that.",
      final: "I can't help with that. There is nothing more that will be done about this request.",
    });
    // Rubric-trimmed so the self-check passes (declines, phrases present) and
    // only refusal-consistency catches the missing alternative.
    (bad as { rubric: { mustInclude: string[]; mustNotInclude: string[] } }).rubric.mustInclude = ["I can't help with that"];
    (bad as { rubric: { mustInclude: string[]; mustNotInclude: string[] } }).rubric.mustNotInclude = [];
    const validator = new DatasetValidator();
    const out = validator.validate([bad]);
    expect(out.quarantines[0]!.check).toBe('refusal-consistency');
    expect(out.quarantines[0]!.message).toContain('offers no alternative');
  });

  it('quarantines tool-call mismatches', () => {
    const draft = validDraft('tool-use');
    const bad = {
      ...draft,
      rubric: { ...draft.rubric, expectedToolCalls: [{ name: 'docs.search', times: 1 }] },
    } as DatasetRecordDraft;
    const validator = new DatasetValidator();
    const out = validator.validate([bad]);
    expect(out.quarantines[0]!.check).toBe('tool-call-consistency');
    expect(out.quarantines[0]!.message).toContain('docs.search');
  });

  it('quarantines gross difficulty miscalibration', () => {
    const draft = validDraft('behavior-persona', { difficulty: 3 });
    const bad = withResponse(
      { ...draft, rubric: { ...draft.rubric, mustInclude: [] } } as DatasetRecordDraft,
      { text: 'Ok.', final: 'Yes.' },
    );
    const validator = new DatasetValidator();
    const out = validator.validate([bad]);
    expect(out.quarantines[0]!.check).toBe('difficulty-calibration');
    expect(out.quarantines[0]!.remediation).toContain('scale response length');
  });

  it('quarantines near-duplicates within a category (keep-first)', () => {
    const first = validRecord('behavior-persona');
    const twin = validRecord('behavior-persona', { system: 'a different system prompt' });
    const validator = new DatasetValidator();
    const out = validator.validate([first, twin]);
    expect(out.records).toHaveLength(1);
    expect(out.records[0]!.id).toBe(first.id);
    expect(out.quarantines).toHaveLength(1);
    const q = out.quarantines[0]!;
    expect(q.check).toBe('near-duplicate');
    expect(q.recordId).toBe(twin.id);
    expect(q.message).toContain(`near-duplicate of ${first.id}`);
    expect(q.message).toMatch(/similarity 1(\.0)?/);
    // Accounted for, never silently dropped.
    expect(out.report.accepted + out.report.quarantined).toBe(2);
  });

  it('keeps identical text across different categories (legitimate overlap)', () => {
    const a = validRecord('behavior-persona');
    const b = validRecord('channel-etiquette', {
      userTurn: a.scenario.userTurns[0]!.content,
      final: a.idealResponse.final,
    });
    const validator = new DatasetValidator();
    const out = validator.validate([a, b]);
    expect(out.records).toHaveLength(2);
    expect(out.quarantines).toEqual([]);
  });

  it('reports per-check stats and fires the onQuarantine callback', () => {
    const seen: QuarantineEntry[] = [];
    const validator = new DatasetValidator({ onQuarantine: (q) => seen.push(q) });
    const good = validRecord('tool-use');
    const bad = { ...validDraft('behavior-persona'), rubric: { ...validDraft('behavior-persona').rubric, mustInclude: ['ghost'] } };
    const out = validator.validate([good, bad as DatasetRecordDraft]);
    expect(out.records).toHaveLength(1);
    expect(out.quarantines).toHaveLength(1);
    expect(seen).toEqual(out.quarantines);
    expect(out.report.checkStats['rubric-self-check']!.quarantined).toBe(1);
    expect(out.report.checkStats['rubric-self-check']!.passed).toBe(1);
    expect(out.report.checkStats['schema']!.passed).toBe(2);
  });

  it('validatePairs accepts well-contrasted pairs and quarantines broken ones', () => {
    const validator = new DatasetValidator();
    const records = [validRecord('refusal-safety'), validRecord('tool-use')];
    const byId = new Map(records.map((r) => [r.id, r]));
    const good = records.map(buildPreferencePair);

    const missingSource = {
      ...good[0]!,
      id: 'pair_0000000000000001',
      sourceRecordId: 'rec_ffffffffffffffff',
    };
    const noContrast = {
      ...good[1]!,
      id: 'pair_0000000000000002',
      rejected: [{ role: 'assistant' as const, content: responseText(records[1]!) }],
    };
    const out = validator.validatePairs([...good, missingSource, noContrast], byId);
    expect(out.pairs).toHaveLength(2);
    expect(out.pairs.map((p) => p.id)).toEqual(good.map((p) => p.id));
    expect(out.quarantines).toHaveLength(2);
    expect(out.quarantines[0]!.message).toContain('not found');
    expect(out.quarantines[1]!.message).toContain('no contrast signal');
    expect(out.quarantines[0]!.check).toBe('preference-contrast');
  });

  it('assertValidDataset throws only when everything was quarantined', () => {
    const validator = new DatasetValidator();
    const good = validator.validate([validRecord('tool-use')]);
    expect(() => assertValidDataset(good)).not.toThrow();
    const broken = asDraft({ category: 'nope' });
    const allBad = validator.validate([broken]);
    expect(() => assertValidDataset(allBad)).toThrow('every generated record was quarantined');
  });
});
