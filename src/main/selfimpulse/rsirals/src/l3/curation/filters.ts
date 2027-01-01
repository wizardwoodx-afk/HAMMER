// Curation filters (SKILL-KD / MASS data curation): success, verifier-pass,
// and quality-score gates with per-trajectory rejection reasons.

import type { Task, Trajectory } from '../base.js';
import type { Verifier } from '../ports.js';
import type { CurationFilterResult } from '../types.js';

export interface FilterCriteria {
  readonly requireSuccess?: boolean;
  readonly requireVerifierPass?: boolean;
  readonly minQualityScore?: number; // 0..1, uses outcome.qualityScore
  readonly minScore?: number; // outcome.score floor
  readonly minSteps?: number;
  readonly maxSteps?: number;
  readonly minTokens?: number;
  readonly maxTokens?: number;
  readonly requireThoughts?: boolean; // every step must carry reasoning
}

export const DEFAULT_FILTER_CRITERIA: Readonly<FilterCriteria> = {
  requireSuccess: true,
  requireVerifierPass: true,
  minQualityScore: 0.6,
  minScore: 0.5,
  minSteps: 2,
  maxSteps: 64,
};

/** Stateless criteria check (no verifier I/O). */
export function checkCriteria(t: Trajectory, criteria: FilterCriteria): string[] {
  const reasons: string[] = [];
  if (criteria.requireSuccess && !t.outcome.success) reasons.push('outcome:not-success');
  if (criteria.requireVerifierPass && t.outcome.verifierPass === false) reasons.push('verifier:fail');
  if (criteria.minQualityScore !== undefined && (t.outcome.qualityScore ?? 0) < criteria.minQualityScore) {
    reasons.push(`quality:${(t.outcome.qualityScore ?? 0).toFixed(2)}<${criteria.minQualityScore}`);
  }
  if (criteria.minScore !== undefined && t.outcome.score < criteria.minScore) {
    reasons.push(`score:${t.outcome.score.toFixed(2)}<${criteria.minScore}`);
  }
  if (criteria.minSteps !== undefined && t.steps.length < criteria.minSteps) reasons.push(`steps:${t.steps.length}<${criteria.minSteps}`);
  if (criteria.maxSteps !== undefined && t.steps.length > criteria.maxSteps) reasons.push(`steps:${t.steps.length}>${criteria.maxSteps}`);
  if (criteria.minTokens !== undefined && t.tokensSpent < criteria.minTokens) reasons.push('tokens:too-few');
  if (criteria.maxTokens !== undefined && t.tokensSpent > criteria.maxTokens) reasons.push('tokens:too-many');
  if (criteria.requireThoughts && t.steps.some((s) => !s.thought || s.thought.trim().length === 0)) {
    reasons.push('thoughts:missing');
  }
  return reasons;
}

/** Async filter pass including live verifier calls for trajectories whose
 * verifierPass is unknown. Verifier failures mark the trajectory rejected. */
export async function applyFilters(
  trajectories: readonly Trajectory[],
  tasks: ReadonlyMap<string, Task>,
  criteria: FilterCriteria,
  verifier?: Verifier,
): Promise<readonly CurationFilterResult[]> {
  const results: CurationFilterResult[] = [];
  for (const t of trajectories) {
    const reasons = checkCriteria(t, criteria);
    if (reasons.length === 0 && criteria.requireVerifierPass && t.outcome.verifierPass === undefined) {
      const task = tasks.get(t.taskId);
      if (verifier && task) {
        const verdict = await verifier.verify(task, t);
        if (!verdict.pass) reasons.push(`verifier:${verdict.reason ?? 'fail'}`);
      } else {
        // A required verifier pass that cannot be established is a rejection,
        // never a silent pass.
        reasons.push(task ? 'verifier:unavailable' : 'verifier:no-task-context');
      }
    }
    results.push({ trajectory: t, passed: reasons.length === 0, reasons });
  }
  return results;
}

/** Heuristic quality scorer used when trajectories lack a qualityScore:
 * rewards multi-step reasoning, tool diversity, and terse successful traces. */
export function heuristicQualityScore(t: Trajectory): number {
  if (t.steps.length === 0) return 0;
  const thoughtRatio = t.steps.filter((s) => s.thought && s.thought.length > 10).length / t.steps.length;
  const distinctActions = new Set(t.steps.map((s) => s.action)).size / t.steps.length;
  const tokenEfficiency = Math.min(1, 500 / Math.max(1, t.tokensSpent / t.steps.length));
  const base = t.outcome.success ? 0.5 : 0.1;
  return Math.min(1, base + 0.2 * thoughtRatio + 0.15 * distinctActions + 0.15 * tokenEfficiency);
}

/** Backfill missing qualityScore fields with the heuristic scorer. */
export function withHeuristicQuality(trajectories: readonly Trajectory[]): Trajectory[] {
  return trajectories.map((t) =>
    t.outcome.qualityScore === undefined
      ? { ...t, outcome: { ...t.outcome, qualityScore: heuristicQualityScore(t) } }
      : t,
  );
}
