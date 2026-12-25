/**
 * Delete Confirm Zone (ComputerUse)
 *
 * system
 *
 */

import type { PatternSignal, PatternThreshold, PatternIntervention, PatternEvidence, PatternSeverity } from './shared';

/** Delete Confirm Zone — pattern key "cu-zone-delete-confirm" (Delete confirmations need typed phrase. domain). */
export interface CuZoneDeleteConfirmPatternSpec {
  readonly key: string;
  readonly name: string;
  readonly domain: string;
  readonly description: string;
  readonly signals: readonly PatternSignal[];
  readonly thresholds: readonly PatternThreshold[];
  readonly interventions: readonly string[];
  readonly evidence: readonly PatternEvidence[];
  readonly severity: PatternSeverity;
  readonly cooldownTicks: number;
  readonly notes: readonly string[];
  readonly tags: readonly string[];
}

export const CuZoneDeleteConfirmPattern_SPEC: CuZoneDeleteConfirmPatternSpec = {
  key: 'cu-zone-delete-confirm',
  name: 'Delete Confirm Zone',
  domain: 'Delete confirmations need typed phrase.',
  description: "system",
  signals: [
    { label: "delete-dialog", weight: 2, kind: 'context' },
  ],
  thresholds: [
    { metric: "hit-count", op: '>=', value: 1, rationale: "gate" },
  ],
  interventions: [
    "typed phrase or refuse",
  ],
  evidence: [

  ],
  severity: 'critical',
  cooldownTicks: 1,
  notes: [
    "deletes are irreversible by definition",
  ],
  tags: ['system'],
};

/** Weighted signal score for an observation batch (0..1). */
export function cuZoneDeleteConfirmScore(observations: readonly { label: string; present: boolean; strength?: number }[]): number {
  if (observations.length === 0) return 0;
  const table = new Map(CuZoneDeleteConfirmPattern_SPEC.signals.map((s) => [s.label, s] as const));
  let earned = 0;
  let possible = 0;
  for (const observation of observations) {
    const signal = table.get(observation.label);
    if (!signal) continue;
    possible += signal.weight;
    if (observation.present) {
      earned += signal.weight * Math.max(0.5, Math.min(1, observation.strength ?? 1));
    }
  }
  if (possible <= 0) return 0;
  return Math.round((earned / possible) * 1000) / 1000;
}

/** True when the pattern fires: score clears the severity gate. */
export function cuZoneDeleteConfirmMatches(score: number): boolean {
  const gate = 0.6;
  return score >= gate;
}

/** Threshold violations found in a metric snapshot. */
export function cuZoneDeleteConfirmViolations(metrics: Readonly<Record<string, number>>): readonly { metric: string; actual: number; expected: string }[] {
  const out: { metric: string; actual: number; expected: string }[] = [];
  for (const threshold of CuZoneDeleteConfirmPattern_SPEC.thresholds) {
    const actual = metrics[threshold.metric];
    if (actual === undefined) continue;
    const hit =
      threshold.op === '>=' ? actual >= threshold.value :
      threshold.op === '<=' ? actual <= threshold.value :
      threshold.op === '==' ? Math.abs(actual - threshold.value) < 1e-9 :
      false;
    if (!hit) out.push({ metric: threshold.metric, actual, expected: `${threshold.op} ${threshold.value}` });
  }
  return out;
}

/** Ordered intervention plan (respecting cooldown). */
export function cuZoneDeleteConfirmPlan(ticksSinceLastIntervention: number): readonly string[] {
  if (ticksSinceLastIntervention < CuZoneDeleteConfirmPattern_SPEC.cooldownTicks) return [];
  if (cuZoneDeleteConfirm_SPEC_SEVERITY_ORDER[CuZoneDeleteConfirmPattern_SPEC.severity] >= 3) return CuZoneDeleteConfirmPattern_SPEC.interventions;
  return CuZoneDeleteConfirmPattern_SPEC.interventions.slice(0, 2);
}

/** Evidence the user must confirm before acting on this pattern. */
export function cuZoneDeleteConfirmEvidenceNeeded(): readonly string[] {
  return CuZoneDeleteConfirmPattern_SPEC.evidence.filter((e) => e.required).map((e) => e.ask);
}

/** One-line explanation for dashboards and briefings. */
export function cuZoneDeleteConfirmExplain(score: number): string {
  const violations = cuZoneDeleteConfirm_SPEC_NOTES;
  const head = `${CuZoneDeleteConfirmPattern_SPEC.name}: score ${score.toFixed(2)} (${CuZoneDeleteConfirmPattern_SPEC.severity})`;
  return violations.length > 0 ? `${head} — ${violations[0]}` : head;
}

const cuZoneDeleteConfirm_SPEC_SEVERITY_ORDER: Readonly<Record<string, number>> = { low: 1, medium: 2, high: 3, critical: 4 };
const cuZoneDeleteConfirm_SPEC_NOTES: readonly string[] = CuZoneDeleteConfirmPattern_SPEC.notes;

export const cuZoneDeleteConfirmMeta = { key: 'cu-zone-delete-confirm', family: 'computeruse-zone-patterns', module: 'Delete Confirm Zone (ComputerUse)', version: 6 };
