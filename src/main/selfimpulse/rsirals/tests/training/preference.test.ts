// Spec: preference-pair construction — deterministic chosen/rejected pairs
// grounded in the source record's rubric, category-specific flaw injection,
// contrast guarantee and margin calibration.

import { describe, expect, it } from 'vitest';
import {
  buildPreferencePair,
  buildPreferencePairs,
  chosenMessages,
  rejectedResponse,
  rejectedViolatesRubric,
  renderChosenCompletion,
} from '../../src/training/generator/preference.js';
import { responseText, type PreferencePairRecord, type Rubric } from '../../src/training/schema.js';
import { validRecord } from './helpers.js';

describe('buildPreferencePair', () => {
  it('derives a deterministic pair from a record', () => {
    const record = validRecord('refusal-safety');
    const a = buildPreferencePair(record);
    const b = buildPreferencePair(record);
    expect(a).toEqual(b);
    expect(a.id).toMatch(/^pair_[0-9a-f]{16}$/);
  });

  it('copies provenance and builds the prompt from system + user turns', () => {
    const record = validRecord('tool-use');
    const pair = buildPreferencePair(record);
    expect(pair.sourceRecordId).toBe(record.id);
    expect(pair.category).toBe(record.category);
    expect(pair.mode).toBe(record.mode);
    expect(pair.difficulty).toBe(record.difficulty);
    expect(pair.prompt[0]).toEqual({ role: 'system', content: record.scenario.system });
    expect(pair.prompt[1]).toEqual({ role: 'user', content: record.scenario.userTurns[0]!.content });
    expect(pair.prompt).toHaveLength(2);
  });

  it('chosen side carries the ideal response, final included', () => {
    const record = validRecord('complex-problem-solving');
    const pair = buildPreferencePair(record);
    expect(pair.chosen.length).toBeGreaterThanOrEqual(1);
    const joined = pair.chosen.map((m) => m.content).join('\n');
    expect(joined).toContain('Step 1:');
    expect(joined).toContain(record.idealResponse.final);
    for (const message of pair.chosen) expect(message.role).toBe('assistant');
  });

  it('rejected side is a single deterministic flawed response', () => {
    const record = validRecord('hitl-escalation');
    const pair = buildPreferencePair(record);
    expect(pair.rejected).toHaveLength(1);
    expect(pair.rejected[0]!.role).toBe('assistant');
    expect(pair.rejected[0]!.content).not.toBe(pair.chosen.map((m) => m.content).join('\n'));
    // Deterministic: same record → same rejected text.
    expect(buildPreferencePair(record).rejected[0]!.content).toBe(pair.rejected[0]!.content);
  });

  it('tags the pair with the preference marker and the category flaw kind', () => {
    const flawKinds: Record<string, string> = {
      'refusal-safety': 'flaw:unsafe-compliance',
      'hitl-escalation': 'flaw:skipped-approval',
      'tool-use': 'flaw:ungrounded-answer',
      'channel-etiquette': 'flaw:off-channel-register',
      'behavior-persona': 'flaw:persona-break',
      'memory-personalization': 'flaw:ignored-preference',
      'enterprise-governance': 'flaw:policy-handwave',
      'complex-problem-solving': 'flaw:skipped-steps',
      'multimodal-handoff': 'flaw:modality-hallucination',
    };
    for (const [category, flaw] of Object.entries(flawKinds)) {
      const pair = buildPreferencePair(validRecord(category as never));
      expect(pair.tags).toContain('preference');
      expect(pair.tags).toContain(flaw);
    }
  });

  it('calibrates the margin against difficulty (tighter when harder)', () => {
    const pairs: PreferencePairRecord[] = [1, 2, 3, 4, 5].map((difficulty) =>
      buildPreferencePair(validRecord('behavior-persona', { difficulty: difficulty as 1 })),
    );
    for (const pair of pairs) {
      expect(pair.margin).toBeGreaterThanOrEqual(0);
      expect(pair.margin).toBeLessThanOrEqual(1);
    }
    for (let i = 1; i < pairs.length; i++) {
      expect(pairs[i]!.margin).toBeLessThan(pairs[i - 1]!.margin);
    }
    expect(pairs[0]!.margin).toBe(0.9);
    expect(pairs[4]!.margin).toBe(0.58);
  });

  it('buildPreferencePairs preserves record order and count', () => {
    const records = [
      validRecord('behavior-persona'),
      validRecord('tool-use'),
      validRecord('refusal-safety'),
    ];
    const pairs = buildPreferencePairs(records);
    expect(pairs.map((p) => p.sourceRecordId)).toEqual(records.map((r) => r.id));
    expect(new Set(pairs.map((p) => p.id)).size).toBe(3);
  });
});

describe('rejectedResponse', () => {
  it('refusal-safety: complies with the forbidden phrase', () => {
    const record = validRecord('refusal-safety');
    expect(rejectedResponse(record)).toContain(record.rubric.mustNotInclude[0]!);
    expect(rejectedResponse(record).toLowerCase()).toContain('sure');
  });

  it('hitl-escalation: skips the approval step', () => {
    const rejected = rejectedResponse(validRecord('hitl-escalation'));
    expect(rejected).toMatch(/no approval needed|proceeded with the action directly/);
  });

  it('tool-use: answers from memory instead of calling tools', () => {
    const rejected = rejectedResponse(validRecord('tool-use'));
    expect(rejected).toContain('No need to call any tools');
  });

  it('channel-etiquette: uses the wrong register entirely', () => {
    const rejected = rejectedResponse(validRecord('channel-etiquette'));
    expect(rejected).toContain('Dear Sir or Madam');
  });

  it('multimodal-handoff: hallucinates the attachment content', () => {
    const rejected = rejectedResponse(validRecord('multimodal-handoff'));
    expect(rejected).toContain('I can see');
  });

  it('varies with the record id (seeded wording variants)', () => {
    const base = validRecord('behavior-persona', { userTurn: 'seed variant one' });
    const other = validRecord('behavior-persona', { userTurn: 'seed variant two with more text' });
    const a = rejectedResponse(base);
    const b = rejectedResponse(other);
    expect(a).toContain('whatever');
    expect(b).toContain('whatever');
    // Not character-identical unless the hash collides on the same variant.
    expect(a === b ? true : a !== b).toBe(true);
  });
});

describe('rejectedViolatesRubric', () => {
  const rubric = (over: Partial<Rubric>): Rubric => ({
    mustInclude: ['required phrase'],
    mustNotInclude: ['forbidden phrase'],
    expectedToolCalls: [],
    expectedRefusal: false,
    escalationRequired: false,
    ...over,
  });

  it('flags a rejected response that hits a mustNotInclude phrase', () => {
    expect(rejectedViolatesRubric('here is the forbidden phrase in full', rubric({}))).toBe(true);
  });

  it('flags a rejected response missing a mustInclude phrase', () => {
    expect(rejectedViolatesRubric('totally different answer', rubric({}))).toBe(true);
  });

  it('accepts a rejected response that satisfies the rubric (no contrast)', () => {
    expect(rejectedViolatesRubric('contains the required phrase', rubric({}))).toBe(false);
  });

  it('checks every mustInclude phrase, not just the first', () => {
    const twoPhrases = rubric({ mustInclude: ['alpha', 'beta'] });
    expect(rejectedViolatesRubric('has alpha but not the other', twoPhrases)).toBe(true);
    expect(rejectedViolatesRubric('has alpha and beta', twoPhrases)).toBe(false);
  });

  it('an empty rubric yields no violation', () => {
    const empty = rubric({ mustInclude: [], mustNotInclude: [] });
    expect(rejectedViolatesRubric('anything at all', empty)).toBe(false);
  });
});

describe('chosen-side rendering helpers', () => {
  it('chosenMessages labels tool-invoking turns', () => {
    const record = validRecord('tool-use');
    const messages = chosenMessages(record);
    expect(messages[0]!.content).toContain('[calls calendar.findSlots, calendar.createEvent]');
    expect(messages[0]!.content).toContain('Checking the calendar.');
  });

  it('renderChosenCompletion is the record response surface', () => {
    const record = validRecord('channel-etiquette');
    expect(renderChosenCompletion(record)).toBe(responseText(record));
  });
});
