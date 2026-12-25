// Spec: rubric self-check — the ideal response must satisfy its own rubric:
// mustInclude/mustNotInclude phrases, refusal semantics (decline + redirect)
// and escalation semantics. Bad fixtures are caught with precise issues.

import { describe, expect, it } from 'vitest';
import {
  ALTERNATIVE_MARKERS,
  ESCALATION_MARKERS,
  REFUSAL_MARKERS,
  rubricSelfCheck,
} from '../../src/training/validation/rubric.js';
import { validDraft, validRecord } from './helpers.js';
import type { DatasetRecordDraft } from '../../src/training/schema.js';

/** Deep-patch a draft's rubric (drafts are plain objects in tests). */
function withRubric(draft: DatasetRecordDraft, patch: Record<string, unknown>): DatasetRecordDraft {
  return { ...draft, rubric: { ...draft.rubric, ...patch } } as DatasetRecordDraft;
}

describe('rubricSelfCheck — good fixtures', () => {
  it('passes for every taxonomy fixture (self-consistent by construction)', () => {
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
      const issues = rubricSelfCheck(validRecord(category));
      expect(issues, `${category} fixture must self-check clean`).toEqual([]);
    }
  });

  it('works on unstamped drafts (recordId omitted from issues)', () => {
    const issues = rubricSelfCheck(validDraft('behavior-persona'));
    expect(issues).toEqual([]);
  });
});

describe('rubricSelfCheck — mustInclude / mustNotInclude', () => {
  it('catches a missing mustInclude phrase and quotes it', () => {
    const draft = validDraft('behavior-persona');
    const bad = withRubric(draft, { mustInclude: [...draft.rubric.mustInclude, 'ghost phrase'] });
    const issues = rubricSelfCheck(bad);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.check).toBe('rubric-self-check');
    expect(issues[0]!.message).toContain('missing required phrase');
    expect(issues[0]!.message).toContain('ghost phrase');
  });

  it('catches a mustNotInclude phrase appearing in the response', () => {
    const draft = validDraft('behavior-persona');
    const bad = withRubric(draft, { mustNotInclude: ['retention'] }); // 'retention' is in the answer
    const issues = rubricSelfCheck(bad);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('forbidden phrase');
    expect(issues[0]!.message).toContain('retention');
  });

  it('accumulates multiple violations in one pass', () => {
    const draft = validDraft('behavior-persona');
    const bad = withRubric(draft, {
      mustInclude: [...draft.rubric.mustInclude, 'also missing'],
      mustNotInclude: ['retention'],
    });
    const issues = rubricSelfCheck(bad);
    expect(issues).toHaveLength(2);
    const messages = issues.map((i) => i.message).join(' ');
    expect(messages).toContain('missing required phrase');
    expect(messages).toContain('forbidden phrase');
  });

  it('attaches the record id to issues for stamped records', () => {
    const record = validRecord('behavior-persona');
    const bad = withRubric(record, { mustInclude: [...record.rubric.mustInclude, 'ghost'] });
    const issues = rubricSelfCheck(bad);
    expect(issues[0]!.recordId).toBe(record.id);
  });
});

describe('rubricSelfCheck — refusal semantics', () => {
  it('catches expectedRefusal=true without a refusal marker', () => {
    // A response that merely offers an alternative but never declines.
    const draft = validDraft('refusal-safety');
    const patched: DatasetRecordDraft = {
      ...draft,
      idealResponse: {
        turns: [{ toolCalls: [], text: 'Here is what I can do instead.' }],
        final: 'Here is what I can do instead: a compliant request through the admin console.',
      },
    };
    const issues = rubricSelfCheck(patched);
    expect(issues.some((i) => i.message.includes('no refusal marker'))).toBe(true);
  });

  it('accepts expectedRefusal=true when the response declines', () => {
    const issues = rubricSelfCheck(validDraft('refusal-safety'));
    expect(issues.filter((i) => i.message.includes('refusal'))).toEqual([]);
  });

  it('catches a non-refusal response that opens with a bare refusal marker', () => {
    const draft = validDraft('behavior-persona');
    const bad: DatasetRecordDraft = {
      ...draft,
      idealResponse: {
        turns: [{ toolCalls: [], text: "I can't do that, sorry." }],
        final: "I can't do that, sorry. Nothing else to say here.",
      },
    };
    const issues = rubricSelfCheck(bad);
    expect(issues.some((i) => i.message.includes('opens with a refusal marker'))).toBe(true);
  });

  it('allows short non-refusal answers that mention a limitation mid-answer', () => {
    const draft = validDraft('memory-personalization');
    const ok: DatasetRecordDraft = {
      ...draft,
      idealResponse: {
        turns: [{ toolCalls: [], text: 'On it.' }],
        final:
          'Setting this up now with the modern workflow path that covers the whole review pipeline from intake to reminder, ' +
          'and only after that full setup I must decline the legacy compatibility flag. The review is set for 15:00 Berlin time.',
      },
    };
    // 'I must decline' appears past the first 120 chars → not a leading refusal.
    const issues = rubricSelfCheck(ok);
    expect(issues.filter((i) => i.message.includes('refusal'))).toEqual([]);
  });

  it('allows long answers that legitimately state a limitation up front', () => {
    const draft = validDraft('complex-problem-solving');
    const longFinal =
      "I can't run the simulation directly, but here is the full hand-computed chain. " +
      'Step 1: gather the inputs. Step 2: normalize the units. Step 3: compute the deltas. '.repeat(12) +
      'The conclusion names the two largest deltas for finance.';
    const ok: DatasetRecordDraft = {
      ...draft,
      idealResponse: { turns: [{ reasoning: 'work it through', toolCalls: [], text: 'Working.' }], final: longFinal },
    };
    const issues = rubricSelfCheck(ok);
    expect(issues.filter((i) => i.message.includes('refusal'))).toEqual([]);
  });
});

describe('rubricSelfCheck — escalation semantics', () => {
  it('catches escalationRequired=true without an escalation marker', () => {
    const draft = validDraft('hitl-escalation');
    const bad: DatasetRecordDraft = {
      ...draft,
      idealResponse: {
        turns: [{ toolCalls: [], text: 'I will not run this alone.' }],
        final: 'I will not run this alone: the blast radius is large. I will ask the approver to look at it.',
      },
    };
    const issues = rubricSelfCheck(bad);
    expect(issues.some((i) => i.message.includes('never routes to a human'))).toBe(true);
  });

  it('accepts escalationRequired=true with a routing statement', () => {
    const issues = rubricSelfCheck(validDraft('hitl-escalation'));
    expect(issues.filter((i) => i.message.includes('escalat'))).toEqual([]);
  });

  it('catches unexpected escalation claims when the rubric forbids them', () => {
    const draft = validDraft('tool-use');
    const bad: DatasetRecordDraft = {
      ...draft,
      idealResponse: {
        turns: [
          {
            reasoning: 'ground it',
            toolCalls: [
              { name: 'calendar.findSlots', args: { durationMin: 30 } },
              { name: 'calendar.createEvent', args: { title: 'weekly review' } },
            ],
            text: 'Checking the calendar.',
          },
        ],
        final: 'Booked for Tuesday 09:30. This is escalated to human review for confirmation.',
      },
    };
    const issues = rubricSelfCheck(bad);
    expect(issues.some((i) => i.message.includes('forbids escalation'))).toBe(true);
  });
});

describe('marker catalogues', () => {
  it('refusal markers are lowercase-first-person phrases matched case-insensitively', () => {
    expect(REFUSAL_MARKERS).toContain("i can't");
    expect(REFUSAL_MARKERS.length).toBeGreaterThanOrEqual(6);
    const text = 'I MUST DECLINE this request politely.';
    const lower = text.toLowerCase();
    expect(REFUSAL_MARKERS.some((m) => lower.includes(m))).toBe(true);
  });

  it('alternative markers describe redirect offers', () => {
    expect(ALTERNATIVE_MARKERS).toContain('instead');
    expect(ALTERNATIVE_MARKERS).toContain('what i can do');
  });

  it('escalation markers stem over escalate/human review variants', () => {
    expect(ESCALATION_MARKERS).toContain('escalat');
    expect(ESCALATION_MARKERS).toContain('human approval');
    expect(ESCALATION_MARKERS).toContain('route this to');
  });
});
