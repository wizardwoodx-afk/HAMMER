/**
 * SFT JSONL export writers. Two styles, aligned with the existing L2/L3
 * export schemas so downstream tooling is shared:
 *  - 'prompt-completion': { prompt, completion, system, metadata } — the
 *    src/l3 SftExampleSchema shape (prompt/completion style).
 *  - 'messages': { exampleId, taskId, turns, reward, skillsUsed } — the
 *    src/l2 SFTExampleSchema shape (chat-turns style).
 */
import type { DatasetRecord } from '../schema.js';

export type SftStyle = 'prompt-completion' | 'messages';

/** L3-aligned prompt/completion record (SftExampleSchema-compatible). */
export interface SftPromptCompletion {
  readonly prompt: string;
  readonly completion: string;
  readonly system: string;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
}

/** L2-aligned chat-turns record (SFTExampleSchema-compatible). */
export interface SftMessages {
  readonly exampleId: string;
  readonly taskId: string;
  readonly turns: ReadonlyArray<{ readonly role: string; readonly content: string }>;
  readonly reward: number;
  readonly skillsUsed: readonly string[];
}

/** Render the scenario prompt: user turns joined by blank lines. */
export function sftPrompt(record: DatasetRecord): string {
  return record.scenario.userTurns.map((u) => u.content).join('\n\n');
}

/** Render the ideal completion: turn texts then the final answer. */
export function sftCompletion(record: DatasetRecord): string {
  const parts: string[] = [];
  for (const turn of record.idealResponse.turns) {
    if (turn.toolCalls.length > 0) {
      parts.push(turn.toolCalls.map((c) => `[tool ${c.name}]`).join(' '));
    }
    parts.push(turn.text);
  }
  if (!parts.includes(record.idealResponse.final)) parts.push(record.idealResponse.final);
  return parts.join('\n');
}

/** Metadata values restricted to the L3 schema's string|number|boolean union. */
function sftMetadata(record: DatasetRecord): Record<string, string | number | boolean> {
  return {
    recordId: record.id,
    category: record.category,
    mode: record.mode,
    difficulty: record.difficulty,
    templateId: record.sourceTemplate.templateId,
    moduleId: record.sourceTemplate.moduleId,
    variantSeed: record.sourceTemplate.variantSeed,
  };
}

/** One record in the L3 prompt/completion shape. */
export function toSftPromptCompletion(record: DatasetRecord): SftPromptCompletion {
  return {
    prompt: sftPrompt(record),
    completion: sftCompletion(record),
    system: record.scenario.system,
    metadata: sftMetadata(record),
  };
}

/** One record in the L2 chat-turns shape (ideal responses are the winners). */
export function toSftMessages(record: DatasetRecord): SftMessages {
  const turns: Array<{ role: string; content: string }> = [{ role: 'system', content: record.scenario.system }];
  for (const turn of record.scenario.userTurns) turns.push({ role: 'user', content: turn.content });
  for (const turn of record.idealResponse.turns) turns.push({ role: 'assistant', content: turn.text });
  if (!turns.some((t) => t.content === record.idealResponse.final && t.role === 'assistant')) {
    turns.push({ role: 'assistant', content: record.idealResponse.final });
  }
  return {
    exampleId: record.id,
    taskId: record.sourceTemplate.templateId,
    turns,
    reward: 1,
    skillsUsed: [...record.tags],
  };
}

/** Build the SFT export lines for a record set in the requested style. */
export function buildSftExport(records: readonly DatasetRecord[], style: SftStyle): ReadonlyArray<SftPromptCompletion | SftMessages> {
  return records.map((r) => (style === 'prompt-completion' ? toSftPromptCompletion(r) : toSftMessages(r)));
}
