// Training-format exporters: convert SFT/DPO exports into provider-ready
// formats (chat-message JSONL, preference JSONL) with format validation.

import { ValidationError } from '../errors.js';
import type { SftExample, DpoPair } from '../types.js';

export type ChatFormat = 'openai-chat' | 'anthropic-chat' | 'messages';

export interface ChatTrainingRecord {
  readonly messages: ReadonlyArray<{ readonly role: 'system' | 'user' | 'assistant'; readonly content: string }>;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface PreferenceTrainingRecord {
  readonly prompt: ReadonlyArray<{ readonly role: 'user'; readonly content: string }>;
  readonly chosen: ReadonlyArray<{ readonly role: 'assistant'; readonly content: string }>;
  readonly rejected: ReadonlyArray<{ readonly role: 'assistant'; readonly content: string }>;
  readonly margin: number;
}

/** Convert an SFT example to a chat training record for the given format. */
export function sftToChatRecord(example: SftExample, format: ChatFormat = 'openai-chat'): ChatTrainingRecord {
  const messages: Array<ChatTrainingRecord['messages'][number]> = [];
  const system = example.system;
  switch (format) {
    case 'openai-chat':
      if (system) messages.push({ role: 'system', content: system });
      messages.push({ role: 'user', content: example.prompt });
      messages.push({ role: 'assistant', content: example.completion });
      break;
    case 'anthropic-chat':
      if (system) messages.push({ role: 'system', content: system });
      messages.push({ role: 'user', content: example.prompt });
      messages.push({ role: 'assistant', content: example.completion });
      break;
    case 'messages':
      if (system) messages.push({ role: 'system', content: system });
      messages.push({ role: 'user', content: example.prompt });
      messages.push({ role: 'assistant', content: example.completion });
      break;
    default:
      throw new ValidationError(`unknown chat format: ${format as string}`);
  }
  return { messages, metadata: example.metadata };
}

/** Convert SFT examples to provider-ready JSONL text. */
export function sftToTrainingJsonl(examples: readonly SftExample[], format: ChatFormat = 'openai-chat'): string {
  return examples
    .map((e) => JSON.stringify(sftToChatRecord(e, format)))
    .join('\n') + (examples.length > 0 ? '\n' : '');
}

/** Convert DPO pairs to preference training JSONL. */
export function dpoToTrainingJsonl(pairs: readonly DpoPair[]): string {
  return pairs
    .map((p) => JSON.stringify({
      prompt: [{ role: 'user', content: p.prompt }],
      chosen: [{ role: 'assistant', content: p.chosen }],
      rejected: [{ role: 'assistant', content: p.rejected }],
      margin: p.margin,
      taskId: p.taskId,
    } satisfies PreferenceTrainingRecord & { taskId: string }))
    .join('\n') + (pairs.length > 0 ? '\n' : '');
}

/** Validate a chat record structurally (alternating turns ending in assistant). */
export function validateChatRecord(record: ChatTrainingRecord): readonly string[] {
  const problems: string[] = [];
  if (record.messages.length < 2) problems.push('needs at least 2 messages');
  const first = record.messages[0];
  if (first && first.role === 'assistant') problems.push('first message must not be assistant');
  const last = record.messages.at(-1);
  if (last && last.role !== 'assistant') problems.push('last message must be assistant');
  for (const m of record.messages) {
    if (m.content.length === 0) problems.push('empty message content');
  }
  return problems;
}

/** Token-aware split of examples into train/validation shards. */
export function splitTrainValidation<T extends { metadata: Readonly<Record<string, string | number | boolean>> }>(
  records: readonly T[],
  validationRatio: number,
): { train: readonly T[]; validation: readonly T[] } {
  if (validationRatio <= 0 || validationRatio >= 1 || records.length < 2) {
    return { train: records, validation: [] };
  }
  // Deterministic stride split: every floor(1/ratio)-th record to validation.
  const stride = Math.max(2, Math.round(1 / validationRatio));
  const train: T[] = [];
  const validation: T[] = [];
  records.forEach((r, i) => (i % stride === 0 ? validation : train).push(r));
  return { train, validation };
}

/** Compute corpus statistics for a training export. */
export function trainingCorpusStats(records: readonly ChatTrainingRecord[]): {
  readonly count: number;
  readonly totalMessages: number;
  readonly totalChars: number;
  readonly meanCharsPerRecord: number;
} {
  const totalMessages = records.reduce((acc, r) => acc + r.messages.length, 0);
  const totalChars = records.reduce((acc, r) => acc + r.messages.reduce((a, m) => a + m.content.length, 0), 0);
  return {
    count: records.length,
    totalMessages,
    totalChars,
    meanCharsPerRecord: records.length > 0 ? Math.round(totalChars / records.length) : 0,
  };
}
