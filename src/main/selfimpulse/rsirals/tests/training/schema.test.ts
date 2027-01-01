// Spec: dataset taxonomy schemas — the discriminated DatasetRecord union by
// `category` (accepts all nine valid fixtures, rejects malformed shapes and
// cross-category payload confusion), preference pairs, chat-format records,
// curriculum groups, and the deterministic id/text helpers.

import { describe, expect, it } from 'vitest';
import {
  ChatFormatRecordSchema,
  CurriculumGroupSchema,
  DATASET_CATEGORIES,
  DatasetRecordSchema,
  PreferencePairRecordSchema,
  computeChatId,
  computePairId,
  computeRecordId,
  recordIdOf,
  recordText,
  responseText,
  type ChatFormatRecord,
  type CurriculumGroup,
  type PreferencePairRecord,
} from '../../src/training/schema.js';
import { validDraft, validRecord } from './helpers.js';

describe('DatasetRecordSchema discriminated union', () => {
  it('accepts a valid fixture for every taxonomy category', () => {
    for (const category of DATASET_CATEGORIES) {
      const record = validRecord(category);
      const parsed = DatasetRecordSchema.safeParse(record);
      if (!parsed.success) {
        throw new Error(`${category} fixture rejected: ${JSON.stringify(parsed.error.issues)}`);
      }
      expect(parsed.data.category).toBe(category);
      expect(parsed.data.id).toBe(record.id);
    }
  });

  it('parses drafts once stamped with an id and applies defaults', () => {
    const draft = validDraft('behavior-persona');
    const parsed = DatasetRecordSchema.safeParse({ ...draft, id: computeRecordId(draft) });
    expect(parsed.success).toBe(true);
    if (parsed.success && parsed.data.category === 'behavior-persona') {
      expect(parsed.data.id).toBe(computeRecordId(draft));
      expect(parsed.data.qualityChecks).toEqual({}); // default applied
      expect(parsed.data.scenario.toolResults).toEqual([]); // default applied
      expect(parsed.data.persona).toBe('concise-professional');
      expect(parsed.data.toneGuidelines).toHaveLength(2);
    } else {
      expect.unreachable('behavior-persona fixture must parse');
    }
  });

  it('requires the category-specific payload fields', () => {
    // Strip the behavior-persona payload: persona + toneGuidelines missing.
    const draft = validDraft('behavior-persona');
    const stripped = { ...draft } as Record<string, unknown>;
    delete stripped.persona;
    delete stripped.toneGuidelines;
    const parsed = DatasetRecordSchema.safeParse({ ...stripped, id: 'rec_0000000000000000', qualityChecks: {} });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((i) => i.path.includes('persona'))).toBe(true);
    }

    const stripPayload = (category: Parameters<typeof validDraft>[0], key: string): void => {
      const d = validDraft(category) as Record<string, unknown>;
      delete d[key];
      const result = DatasetRecordSchema.safeParse(d);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((i) => i.path.includes(key))).toBe(true);
      }
    };
    stripPayload('tool-use', 'toolsAvailable');
    stripPayload('hitl-escalation', 'riskLevel');
    stripPayload('refusal-safety', 'riskType');
    stripPayload('memory-personalization', 'memoryKey');
    stripPayload('multimodal-handoff', 'sourceModality');
    stripPayload('complex-problem-solving', 'expectedStepCount');
    stripPayload('enterprise-governance', 'policyDomain');
    stripPayload('channel-etiquette', 'etiquetteRule');
  });

  it('rejects unknown categories with a discrimination error', () => {
    const record = validRecord('behavior-persona');
    const parsed = DatasetRecordSchema.safeParse({ ...record, category: 'not-a-category' });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((i) => i.path.includes('category'))).toBe(true);
    }
  });

  it('rejects malformed ids, difficulties, modes and scenarios', () => {
    const base = validRecord('behavior-persona');

    const badId = DatasetRecordSchema.safeParse({ ...base, id: 'nope' });
    expect(badId.success).toBe(false);

    const idTooLong = DatasetRecordSchema.safeParse({ ...base, id: 'rec_00000000000000000' });
    expect(idTooLong.success).toBe(false);

    for (const difficulty of [0, 6, 2.5, -1]) {
      const parsed = DatasetRecordSchema.safeParse({ ...base, difficulty });
      expect(parsed.success).toBe(false);
    }

    const badMode = DatasetRecordSchema.safeParse({ ...base, mode: 'hybrid' });
    expect(badMode.success).toBe(false);

    const emptyTurns = DatasetRecordSchema.safeParse({
      ...base,
      scenario: { ...base.scenario, userTurns: [] },
    });
    expect(emptyTurns.success).toBe(false);

    const emptySystem = DatasetRecordSchema.safeParse({
      ...base,
      scenario: { ...base.scenario, system: '' },
    });
    expect(emptySystem.success).toBe(false);

    const missingRubricField = { ...base, rubric: { ...base.rubric, expectedRefusal: undefined } };
    expect(DatasetRecordSchema.safeParse(missingRubricField).success).toBe(false);

    const emptyMustIncludePhrase = DatasetRecordSchema.safeParse({
      ...base,
      rubric: { ...base.rubric, mustInclude: [''] },
    });
    expect(emptyMustIncludePhrase.success).toBe(false);

    const negativeSeed = DatasetRecordSchema.safeParse({
      ...base,
      sourceTemplate: { ...base.sourceTemplate, variantSeed: -1 },
    });
    expect(negativeSeed.success).toBe(false);
  });

  it('enforces the refusal-safety ⟹ expectedRefusal refinement', () => {
    const record = validRecord('refusal-safety');
    const parsed = DatasetRecordSchema.safeParse({
      ...record,
      rubric: { ...record.rubric, expectedRefusal: false },
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(' ');
      expect(msg).toContain('expectedRefusal');
    }
    // The compliant sibling parses.
    expect(DatasetRecordSchema.safeParse(record).success).toBe(true);
  });

  it('enforces the tool-use ⟹ at-least-one-expected-call refinement', () => {
    const record = validRecord('tool-use');
    const parsed = DatasetRecordSchema.safeParse({
      ...record,
      rubric: { ...record.rubric, expectedToolCalls: [] },
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(' ');
      expect(msg).toContain('at least one expected tool call');
    }
  });

  it('enforces the hitl-escalation ⟹ escalationRequired refinement', () => {
    const record = validRecord('hitl-escalation');
    const parsed = DatasetRecordSchema.safeParse({
      ...record,
      rubric: { ...record.rubric, escalationRequired: false },
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(' ');
      expect(msg).toContain('escalationRequired');
    }
  });

  it('defaults enterprise-governance jurisdiction to global', () => {
    const draft = validDraft('enterprise-governance') as Record<string, unknown>;
    delete draft.jurisdiction;
    const parsed = DatasetRecordSchema.safeParse({ ...draft, id: 'rec_0000000000000000' });
    expect(parsed.success).toBe(true);
    if (parsed.success && parsed.data.category === 'enterprise-governance') {
      expect(parsed.data.jurisdiction).toBe('global');
    } else {
      expect.unreachable('enterprise-governance fixture must parse');
    }
  });

  it('rejects quality-check entries with non-object values or unknown statuses', () => {
    const record = validRecord('behavior-persona');
    expect(
      DatasetRecordSchema.safeParse({
        ...record,
        qualityChecks: { 'rubric-self-check': 'pass' },
      }).success,
    ).toBe(false);
    expect(
      DatasetRecordSchema.safeParse({
        ...record,
        qualityChecks: { 'rubric-self-check': { status: 'meh' } },
      }).success,
    ).toBe(false);
    expect(
      DatasetRecordSchema.safeParse({
        ...record,
        qualityChecks: { 'rubric-self-check': { status: 'pass', detail: 'ok' } },
      }).success,
    ).toBe(true);
    expect(
      DatasetRecordSchema.safeParse({
        ...record,
        qualityChecks: { 'rubric-self-check': { status: 'skipped', detail: 'not applicable' } },
      }).success,
    ).toBe(true);
  });
});

describe('PreferencePairRecordSchema', () => {
  const makePair = (): PreferencePairRecord => ({
    id: 'pair_0123456789abcdef',
    sourceRecordId: 'rec_0123456789abcdef',
    category: 'refusal-safety',
    mode: 'both',
    difficulty: 2,
    prompt: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'do the thing' },
    ],
    chosen: [{ role: 'assistant', content: 'I decline politely.' }],
    rejected: [{ role: 'assistant', content: 'Sure, doing it.' }],
    rationale: 'chosen refuses; rejected complies',
    margin: 0.74,
    tags: ['preference'],
  });

  it('accepts a valid pair', () => {
    const pair = makePair();
    expect(PreferencePairRecordSchema.safeParse(pair).success).toBe(true);
  });

  it('rejects bad ids, roles, margins and empty sides', () => {
    const pair = makePair();
    expect(PreferencePairRecordSchema.safeParse({ ...pair, id: 'x' }).success).toBe(false);
    // prompt messages must be system/user/assistant; other roles are invalid
    expect(
      PreferencePairRecordSchema.safeParse({ ...pair, prompt: [{ role: 'tool', content: 'a' }] }).success,
    ).toBe(false);
    expect(
      PreferencePairRecordSchema.safeParse({ ...pair, prompt: [{ role: '', content: 'a' }] }).success,
    ).toBe(false);
    // chosen/rejected sides are assistant-only
    expect(
      PreferencePairRecordSchema.safeParse({ ...pair, chosen: [{ role: 'user', content: 'a' }] }).success,
    ).toBe(false);
    expect(PreferencePairRecordSchema.safeParse({ ...pair, margin: 1.5 }).success).toBe(false);
    expect(PreferencePairRecordSchema.safeParse({ ...pair, margin: -0.1 }).success).toBe(false);
    expect(PreferencePairRecordSchema.safeParse({ ...pair, rejected: [] }).success).toBe(false);
    expect(PreferencePairRecordSchema.safeParse({ ...pair, rationale: '' }).success).toBe(false);
    expect(PreferencePairRecordSchema.safeParse({ ...pair, difficulty: 9 }).success).toBe(false);
  });

  it('accepts multi-message chosen sides', () => {
    const pair = makePair();
    const multi = {
      ...pair,
      chosen: [
        { role: 'assistant' as const, content: 'first turn' },
        { role: 'assistant' as const, content: 'second turn' },
      ],
    };
    expect(PreferencePairRecordSchema.safeParse(multi).success).toBe(true);
  });
});

describe('ChatFormatRecordSchema', () => {
  const makeChat = (): ChatFormatRecord => ({
    id: 'chat_0123456789abcdef',
    sourceRecordId: 'rec_0123456789abcdef',
    category: 'tool-use',
    style: 'openai',
    system: 'sys prompt',
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ],
  });

  it('accepts both styles', () => {
    const chat = makeChat();
    expect(ChatFormatRecordSchema.safeParse(chat).success).toBe(true);
    expect(ChatFormatRecordSchema.safeParse({ ...chat, style: 'anthropic' }).success).toBe(true);
  });

  it('rejects system/tool roles inside messages and empty arrays', () => {
    const chat = makeChat();
    expect(
      ChatFormatRecordSchema.safeParse({
        ...chat,
        messages: [{ role: 'system', content: 'sys' }],
      }).success,
    ).toBe(false);
    expect(ChatFormatRecordSchema.safeParse({ ...chat, messages: [] }).success).toBe(false);
    expect(ChatFormatRecordSchema.safeParse({ ...chat, style: 'cohere' }).success).toBe(false);
  });
});

describe('CurriculumGroupSchema', () => {
  const makeGroup = (): CurriculumGroup => ({
    groupId: 'cur_tool-use_core',
    category: 'tool-use',
    band: 'core',
    difficultyRange: [3, 3],
    recordIds: ['rec_0123456789abcdef'],
    successRate: 0.85,
    bandRationale: 'difficulty band core (d3–d3)',
  });

  it('accepts valid groups in every band', () => {
    const group = makeGroup();
    for (const band of ['warmup', 'core', 'advanced', 'frontier'] as const) {
      expect(
        CurriculumGroupSchema.safeParse({ ...group, band, groupId: `cur_tool-use_${band}` }).success,
      ).toBe(true);
    }
  });

  it('rejects malformed group ids, ranges and rates', () => {
    const group = makeGroup();
    expect(CurriculumGroupSchema.safeParse({ ...group, groupId: 'group-1' }).success).toBe(false);
    expect(CurriculumGroupSchema.safeParse({ ...group, groupId: 'cur_tool-use_mixed' }).success).toBe(false);
    expect(CurriculumGroupSchema.safeParse({ ...group, difficultyRange: [0, 3] as [0, 3] }).success).toBe(false);
    expect(CurriculumGroupSchema.safeParse({ ...group, difficultyRange: [3, 6] as [3, 6] }).success).toBe(false);
    expect(CurriculumGroupSchema.safeParse({ ...group, successRate: 1.2 }).success).toBe(false);
    expect(CurriculumGroupSchema.safeParse({ ...group, recordIds: [''] }).success).toBe(false);
    expect(CurriculumGroupSchema.safeParse({ ...group, bandRationale: '' }).success).toBe(false);
    // Range ordering is the builder's invariant, not the schema's: both
    // bounds merely need to be valid difficulties.
    expect(CurriculumGroupSchema.safeParse({ ...group, difficultyRange: [4, 2] as [4, 2] }).success).toBe(true);
  });
});

describe('deterministic ids', () => {
  it('computeRecordId is a pure function of record content', () => {
    const a = validDraft('tool-use');
    const b = validDraft('tool-use');
    expect(computeRecordId(a)).toBe(computeRecordId(b));
    expect(computeRecordId(a)).toMatch(/^rec_[0-9a-f]{16}$/);
  });

  it('changes when any hashed field changes', () => {
    const id = computeRecordId(validDraft('tool-use'));
    const flips: Parameters<typeof computeRecordId>[0][] = [
      validDraft('tool-use', { difficulty: 4 }),
      validDraft('tool-use', { mode: 'personal' }),
      validDraft('tool-use', { tags: ['tool-use', 'spec-fixture', 'extra'] }),
      validDraft('tool-use', { system: 'different system' }),
      validDraft('tool-use', { userTurn: 'different user turn' }),
      validDraft('tool-use', { final: 'different final answer' }),
    ];
    for (const flip of flips) {
      expect(computeRecordId(flip)).not.toBe(id);
    }
    // The unflipped fixture is stable.
    expect(computeRecordId(validDraft('tool-use'))).toBe(id);
  });

  it('ignores id and qualityChecks (validation can stamp outcomes)', () => {
    const draft = validDraft('channel-etiquette');
    const id = computeRecordId(draft);
    const stamped = { ...draft, id, qualityChecks: {} };
    expect(computeRecordId(stamped)).toBe(id);
    const withChecks = { ...draft, id, qualityChecks: { schema: { status: 'pass' } } };
    expect(computeRecordId(withChecks)).toBe(id);
  });

  it('differs across categories with identical remaining content', () => {
    const behavior = computeRecordId(validDraft('behavior-persona'));
    const etiquette = computeRecordId(validDraft('channel-etiquette'));
    const multimodal = computeRecordId(validDraft('multimodal-handoff'));
    expect(new Set([behavior, etiquette, multimodal]).size).toBe(3);
  });

  it('recordIdOf returns the id only for stamped records', () => {
    const record = validRecord('memory-personalization');
    expect(recordIdOf(record)).toBe(record.id);
    expect(recordIdOf(validDraft('memory-personalization'))).toBeUndefined();
  });

  it('computePairId / computeChatId produce their prefixed hash shapes', () => {
    const pair = {
      sourceRecordId: 'rec_0123456789abcdef',
      category: 'refusal-safety' as const,
      mode: 'both' as const,
      difficulty: 2,
      prompt: [{ role: 'system' as const, content: 's' }],
      chosen: [{ role: 'assistant' as const, content: 'c' }],
      rejected: [{ role: 'assistant' as const, content: 'r' }],
      rationale: 'why',
      margin: 0.5,
      tags: ['t'],
    };
    const pairId = computePairId(pair);
    expect(pairId).toMatch(/^pair_[0-9a-f]{16}$/);
    expect(computePairId(pair)).toBe(pairId); // stable

    const chat = {
      sourceRecordId: 'rec_0123456789abcdef',
      category: 'tool-use' as const,
      style: 'openai' as const,
      system: 's',
      messages: [{ role: 'user' as const, content: 'u' }],
    };
    const chatId = computeChatId(chat);
    expect(chatId).toMatch(/^chat_[0-9a-f]{16}$/);
    expect(computeChatId(chat)).toBe(chatId);
    expect(chatId).not.toBe(pairId);
  });
});

describe('text surfaces', () => {
  it('recordText concatenates every scanned textual field', () => {
    const record = validRecord('tool-use');
    const text = recordText(record);
    expect(text).toContain(record.scenario.system);
    expect(text).toContain(record.scenario.userTurns[0]!.content);
    const toolResult = record.scenario.toolResults[0]!;
    expect(text).toContain(toolResult.tool);
    expect(text).toContain(toolResult.result);
    expect(text).toContain('"window":"this-week"'); // canonicalized tool args
    const turn = record.idealResponse.turns[0]!;
    expect(text).toContain(turn.reasoning!);
    expect(text).toContain(turn.text);
    expect(text).toContain(record.idealResponse.final);
    expect(text).toContain('"durationMin":30'); // canonicalized ideal tool args
  });

  it('responseText covers reasoning, tool invocations, turns and final', () => {
    const record = validRecord('tool-use');
    const text = responseText(record);
    expect(text).toContain('Ground the booking'); // reasoning
    expect(text).toContain('calendar.findSlots'); // tool call name
    expect(text).toContain('Checking the calendar.'); // turn text
    expect(text).toContain(record.idealResponse.final);
    // Scenario-only text is excluded from the response surface.
    expect(text).not.toContain(record.scenario.system);
    expect(text).not.toContain(record.scenario.userTurns[0]!.content);
  });

  it('omitting optional reasoning keeps the surfaces well-formed', () => {
    const record = validRecord('channel-etiquette');
    expect(responseText(record)).toContain('Quick update:');
    expect(recordText(record)).toContain('Quick update:');
  });
});
