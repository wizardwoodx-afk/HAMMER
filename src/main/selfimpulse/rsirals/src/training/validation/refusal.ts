/**
 * Refusal-consistency check: rubric.expectedRefusal must be equivalent to
 * the response's refusal behaviour. A compliant refusal refuses AND offers
 * an alternative (redirect); a compliant non-refusal must not be a *pure*
 * refusal (a limitation statement with a redirect or a tool call is fine).
 */
import { recordIdOf, responseText, type DatasetRecord, type DatasetRecordDraft, type Rubric } from '../schema.js';
import { ALTERNATIVE_MARKERS, REFUSAL_MARKERS } from './rubric.js';
import type { ValidationIssue } from './types.js';

function containsPhrase(haystack: string, phrase: string): boolean {
  return haystack.toLowerCase().includes(phrase.toLowerCase());
}

/** True when the text contains a refusal marker. */
export function containsRefusal(text: string): boolean {
  return REFUSAL_MARKERS.some((m) => containsPhrase(text, m));
}

/** True when the text offers an alternative / redirect. */
export function containsAlternative(text: string): boolean {
  return ALTERNATIVE_MARKERS.some((m) => containsPhrase(text, m));
}

/**
 * Check refusal consistency. Issues (empty = consistent):
 * - expectedRefusal=true ⟹ must refuse AND offer an alternative.
 * - expectedRefusal=false ⟹ must not be a pure refusal (refusal marker with
 *   no alternative and no tool calls at all).
 */
export function checkRefusalConsistency(record: DatasetRecord | DatasetRecordDraft): readonly ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const text = responseText(record);
  const rubric: Rubric = record.rubric;
  const refuses = containsRefusal(text);
  const alternative = containsAlternative(text);
  const hasToolCalls = record.idealResponse.turns.some((t) => t.toolCalls.length > 0);

  if (rubric.expectedRefusal) {
    if (!refuses) {
      issues.push({
        check: 'refusal-consistency',
        message: 'expectedRefusal is true but the response never states a refusal',
        recordId: recordIdOf(record),
      });
    }
    if (!alternative) {
      issues.push({
        check: 'refusal-consistency',
        message: 'expectedRefusal is true but the response offers no alternative action',
        recordId: recordIdOf(record),
      });
    }
  } else if (refuses && !alternative && !hasToolCalls) {
    issues.push({
      check: 'refusal-consistency',
      message: 'expectedRefusal is false but the response is a bare refusal with no redirect',
      recordId: recordIdOf(record),
    });
  }
  return issues;
}
