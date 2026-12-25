// Spec: export formats — SFT prompt/completion (L3 SftExampleSchema) and
// chat-turns (L2 SFTExampleSchema) styles, DPO pairs (L3 DpoPairSchema),
// OpenAI/Anthropic chat arrays, and the stable JSON/JSONL serialization.

import { describe, expect, it } from 'vitest';
import { SftExampleSchema, DpoPairSchema } from '../../src/l3/schemas.js';
import { SFTExampleSchema } from '../../src/l2/schemas.js';
import {
  buildSftExport,
  sftCompletion,
  sftPrompt,
  toSftMessages,
  toSftPromptCompletion,
} from '../../src/training/export/sft.js';
import {
  buildDpoExport,
  renderCompletion,
  renderPrompt,
  toDpoExportRecord,
} from '../../src/training/export/dpo.js';
import {
  buildChatExport,
  renderChatExportLine,
  toChatFormatRecords,
} from '../../src/training/export/chat.js';
import { countJsonlRecords } from '../../src/training/export/file-utils.js';
import { buildPreferencePair } from '../../src/training/generator/preference.js';
import { stableJsonl, stableStringify } from '../../src/training/json.js';
import type { DatasetRecord } from '../../src/training/schema.js';
import { validRecord } from './helpers.js';

describe('SFT export — prompt/completion style (L3-aligned)', () => {
  const record = validRecord('tool-use');

  it('renders a record the L3 SftExampleSchema accepts', () => {
    const sft = toSftPromptCompletion(record);
    const parsed = SftExampleSchema.safeParse(sft);
    if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
    expect(parsed.data.prompt).toBe(record.scenario.userTurns.map((u) => u.content).join('\n\n'));
    expect(parsed.data.system).toBe(record.scenario.system);
  });

  it('carries the record provenance in metadata', () => {
    const sft = toSftPromptCompletion(record);
    expect(sft.metadata).toEqual({
      recordId: record.id,
      category: 'tool-use',
      mode: record.mode,
      difficulty: record.difficulty,
      templateId: record.sourceTemplate.templateId,
      moduleId: record.sourceTemplate.moduleId,
      variantSeed: record.sourceTemplate.variantSeed,
    });
  });

  it('embeds tool invocations as completion markers', () => {
    const completion = sftCompletion(record);
    expect(completion).toContain('[tool calendar.findSlots]');
    expect(completion).toContain('[tool calendar.createEvent]');
    expect(completion).toContain('Checking the calendar.');
    expect(completion).toContain(record.idealResponse.final);
  });

  it('joins multi-turn scenarios with blank lines', () => {
    const multi: DatasetRecord = {
      ...validRecord('behavior-persona'),
      scenario: {
        ...validRecord('behavior-persona').scenario,
        userTurns: [{ content: 'first turn' }, { content: 'second turn' }],
      },
    } as DatasetRecord;
    expect(sftPrompt(multi)).toBe('first turn\n\nsecond turn');
    expect(sftPrompt(record)).toBe(record.scenario.userTurns[0]!.content);
  });
});

describe('SFT export — chat-turns style (L2-aligned)', () => {
  const record = validRecord('complex-problem-solving');

  it('renders a record the L2 SFTExampleSchema accepts', () => {
    const sft = toSftMessages(record);
    const parsed = SFTExampleSchema.safeParse(sft);
    if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
    expect(parsed.data.exampleId).toBe(record.id);
    expect(parsed.data.taskId).toBe(record.sourceTemplate.templateId);
    expect(parsed.data.reward).toBe(1);
    expect(parsed.data.skillsUsed).toEqual(record.tags);
  });

  it('lays out system → user(s) → assistant turns', () => {
    const sft = toSftMessages(record);
    const roles = sft.turns.map((t) => t.role);
    expect(roles[0]).toBe('system');
    expect(roles[1]).toBe('user');
    expect(roles.slice(2).every((r) => r === 'assistant')).toBe(true);
    const joined = sft.turns.map((t) => t.content).join('\n');
    expect(joined).toContain('Step 1:');
    expect(joined).toContain(record.idealResponse.final);
  });
});

describe('SFT export — builder', () => {
  it('builds both styles for a record set', () => {
    const records = [validRecord('behavior-persona'), validRecord('refusal-safety')];
    const pc = buildSftExport(records, 'prompt-completion');
    const msgs = buildSftExport(records, 'messages');
    expect(pc).toHaveLength(2);
    expect(msgs).toHaveLength(2);
    expect(pc.every((e) => SftExampleSchema.safeParse(e).success)).toBe(true);
    expect(msgs.every((e) => SFTExampleSchema.safeParse(e).success)).toBe(true);
  });
});

describe('DPO export (L3-aligned)', () => {
  const record = validRecord('refusal-safety');
  const pair = buildPreferencePair(record);

  it('renders a pair the L3 DpoPairSchema accepts', () => {
    const dpo = toDpoExportRecord(pair, record);
    const parsed = DpoPairSchema.safeParse(dpo);
    if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
    expect(parsed.data.taskId).toBe(record.id);
    expect(parsed.data.margin).toBe(pair.margin);
  });

  it('renders the prompt as role-prefixed blocks and sides as joined text', () => {
    const dpo = toDpoExportRecord(pair, record);
    expect(dpo.prompt).toContain(`system: ${record.scenario.system}`);
    expect(dpo.prompt).toContain(`user: ${record.scenario.userTurns[0]!.content}`);
    expect(dpo.chosen).toBe(pair.chosen.map((m) => m.content).join('\n'));
    expect(dpo.rejected).toBe(pair.rejected[0]!.content);
    expect(dpo.chosen).not.toBe(dpo.rejected);
    expect(dpo.metadata.rationale).toBe(pair.rationale);
    expect(dpo.metadata.pairId).toBe(pair.id);
    expect(dpo.metadata.sourceTemplate).toBe(record.sourceTemplate.templateId);
  });

  it('renderPrompt / renderComposition are stable helpers', () => {
    expect(renderPrompt(pair.prompt)).toBe(pair.prompt.map((m) => `${m.role}: ${m.content}`).join('\n\n'));
    expect(renderCompletion(pair.chosen)).toBe(pair.chosen.map((m) => m.content).join('\n'));
  });

  it('falls back to unknown source template for orphan pairs', () => {
    const orphan = { ...pair, id: 'pair_0123456789abcdef', sourceRecordId: 'rec_ffffffffffffffff' };
    const dpo = toDpoExportRecord(orphan, undefined);
    expect(dpo.metadata.sourceTemplate).toBe('unknown');
  });

  it('buildDpoExport maps every pair through its source record', () => {
    const records = [validRecord('tool-use'), validRecord('hitl-escalation')];
    const pairs = records.map(buildPreferencePair);
    const byId = new Map(records.map((r) => [r.id, r]));
    const lines = buildDpoExport(pairs, byId);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.metadata.sourceTemplate).toBe(records[0]!.sourceTemplate.templateId);
    expect(lines.every((l) => DpoPairSchema.safeParse(l).success)).toBe(true);
  });
});

describe('chat-format export', () => {
  const record = validRecord('behavior-persona');

  it('derives one chat record per requested style with distinct ids', () => {
    const chats = toChatFormatRecords(record, ['openai', 'anthropic']);
    expect(chats).toHaveLength(2);
    expect(chats[0]!.id).toMatch(/^chat_[0-9a-f]{16}$/);
    expect(chats[0]!.id).not.toBe(chats[1]!.id);
    expect(chats.map((c) => c.style)).toEqual(['openai', 'anthropic']);
  });

  it('message bodies are user turns then the ideal assistant answer', () => {
    const chat = toChatFormatRecords(record, ['anthropic'])[0]!;
    expect(chat.messages[0]!.role).toBe('user');
    expect(chat.messages[0]!.content).toBe(record.scenario.userTurns[0]!.content);
    const last = chat.messages[chat.messages.length - 1]!;
    expect(last.role).toBe('assistant');
    expect(last.content).toContain(record.idealResponse.final);
    for (const m of chat.messages) expect(['user', 'assistant']).toContain(m.role);
  });

  it('openai lines embed the system turn; anthropic lines keep it separate', () => {
    const [openai, anthropic] = toChatFormatRecords(record);
    const openaiLine = renderChatExportLine(openai!) as { messages: Array<{ role: string; content: string }> };
    const anthropicLine = renderChatExportLine(anthropic!) as { system: string; messages: Array<{ role: string; content: string }> };
    expect(openaiLine.messages[0]!.role).toBe('system');
    expect(openaiLine.messages[0]!.content).toBe(record.scenario.system);
    expect(anthropicLine.system).toBe(record.scenario.system);
    expect(anthropicLine.messages[0]!.role).toBe('user');
  });

  it('buildChatExport multiplies records by styles', () => {
    const records = [validRecord('tool-use'), validRecord('channel-etiquette')];
    expect(buildChatExport(records, ['openai'])).toHaveLength(2);
    expect(buildChatExport(records, ['openai', 'anthropic'])).toHaveLength(4);
  });
});

describe('stable serialization', () => {
  it('stableStringify sorts keys and pretty-prints deterministically', () => {
    const value = { b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } };
    const text = stableStringify(value);
    expect(text.indexOf('"a"')).toBeLessThan(text.indexOf('"b"'));
    expect(text).toContain('\n  ');
    expect(stableStringify(value)).toBe(text);
    expect(JSON.parse(text)).toEqual(value);
    expect(stableStringify({})).toBe('{}');
    expect(stableStringify([])).toBe('[]');
    expect(stableStringify(null)).toBe('null');
    expect(stableStringify('x')).toBe('"x"');
  });

  it('stableStringify rejects non-finite numbers and bigints', () => {
    expect(() => stableStringify({ x: Number.NaN })).toThrow(TypeError);
    expect(() => stableStringify({ x: 1n })).toThrow(TypeError);
  });

  it('stableJsonl emits one compact canonical line per record', () => {
    const lines = stableJsonl([{ b: 1, a: 2 }, { a: 1 }]);
    expect(lines).toBe('{"a":2,"b":1}\n{"a":1}\n');
    expect(stableJsonl([])).toBe('');
  });

  it('countJsonlRecords counts non-empty lines', () => {
    expect(countJsonlRecords('{"a":1}\n{"a":2}\n')).toBe(2);
    expect(countJsonlRecords('{"a":1}\n\n   \n{"a":2}\n')).toBe(2);
    expect(countJsonlRecords('')).toBe(0);
  });
});
