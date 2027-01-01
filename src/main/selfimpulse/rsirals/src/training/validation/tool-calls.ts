/**
 * Tool-call consistency: the rubric's expectedToolCalls must match the tool
 * invocations the ideal response actually makes — exact multiset (name ×
 * count). Missing calls, unexpected calls and count mismatches are issues.
 */
import { recordIdOf, type DatasetRecord, type DatasetRecordDraft, type IdealToolCall } from '../schema.js';
import type { ValidationIssue } from './types.js';

/** Group tool invocations by name (count multiset). */
export function actualToolCounts(record: DatasetRecord | DatasetRecordDraft): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  const collect = (calls: readonly IdealToolCall[]): void => {
    for (const call of calls) counts.set(call.name, (counts.get(call.name) ?? 0) + 1);
  };
  for (const turn of record.idealResponse.turns) collect(turn.toolCalls);
  return counts;
}

/** Group expected tool calls by name, honouring `times` (default 1). */
export function expectedToolCounts(record: DatasetRecord | DatasetRecordDraft): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const expected of record.rubric.expectedToolCalls) {
    counts.set(expected.name, (counts.get(expected.name) ?? 0) + Math.max(1, expected.times));
  }
  return counts;
}

/**
 * Compare expected vs actual tool-call multisets. Returns one issue per
 * mismatching tool name with a precise reason.
 */
export function checkToolCallConsistency(record: DatasetRecord | DatasetRecordDraft): readonly ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const expected = expectedToolCounts(record);
  const actual = actualToolCounts(record);
  const names = new Set([...expected.keys(), ...actual.keys()]);
  for (const name of [...names].sort()) {
    const want = expected.get(name) ?? 0;
    const got = actual.get(name) ?? 0;
    if (want > 0 && got === 0) {
      issues.push({
        check: 'tool-call-consistency',
        message: `rubric expects tool '${name}' (×${want}) but the response never calls it`,
        recordId: recordIdOf(record),
      });
    } else if (want === 0 && got > 0) {
      issues.push({
        check: 'tool-call-consistency',
        message: `response calls tool '${name}' (×${got}) which the rubric does not expect`,
        recordId: recordIdOf(record),
      });
    } else if (want !== got) {
      issues.push({
        check: 'tool-call-consistency',
        message: `tool '${name}' called ${got}× but rubric expects ${want}×`,
        recordId: recordIdOf(record),
      });
    }
  }
  return issues;
}
