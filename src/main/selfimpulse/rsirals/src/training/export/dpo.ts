/**
 * DPO preference-pair export writer. Emits one JSONL record per pair in the
 * src/l3 DpoPairSchema shape ({ prompt, chosen, rejected, margin, taskId,
 * metadata }) with the contrast rationale carried in metadata, so the
 * existing L3 tooling consumes dataset-framework pairs unchanged.
 */
import type { DatasetRecord, PreferencePairRecord } from '../schema.js';

export interface DpoExportRecord {
  readonly prompt: string;
  readonly chosen: string;
  readonly rejected: string;
  readonly margin: number;
  readonly taskId: string;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
}

/** Render a prompt message array as a single string (role-prefixed lines). */
export function renderPrompt(prompt: PreferencePairRecord['prompt']): string {
  return prompt.map((m) => `${m.role}: ${m.content}`).join('\n\n');
}

/** Render assistant messages as the completion string. */
export function renderCompletion(messages: PreferencePairRecord['chosen']): string {
  return messages.map((m) => m.content).join('\n');
}

/** One pair in the L3 DPO shape. */
export function toDpoExportRecord(pair: PreferencePairRecord, source: DatasetRecord | undefined): DpoExportRecord {
  return {
    prompt: renderPrompt(pair.prompt),
    chosen: renderCompletion(pair.chosen),
    rejected: renderCompletion(pair.rejected),
    margin: pair.margin,
    taskId: pair.sourceRecordId,
    metadata: {
      pairId: pair.id,
      category: pair.category,
      mode: pair.mode,
      difficulty: pair.difficulty,
      rationale: pair.rationale,
      sourceTemplate: source?.sourceTemplate.templateId ?? 'unknown',
    },
  };
}

/** Build the DPO export lines for a pair set. */
export function buildDpoExport(
  pairs: readonly PreferencePairRecord[],
  recordsById: ReadonlyMap<string, DatasetRecord>,
): readonly DpoExportRecord[] {
  return pairs.map((p) => toDpoExportRecord(p, recordsById.get(p.sourceRecordId)));
}
