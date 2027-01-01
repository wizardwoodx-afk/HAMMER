/**
 * Payment Form Zone (ComputerUse)
 *
 * finance
 *
 */

import type { PatternSignal, PatternThreshold, PatternIntervention, PatternEvidence, PatternSeverity } from './shared';

/** Payment Form Zone — pattern key "cu-zone-payment-forms" (Payment forms are human-only. domain). */
export interface CuZonePaymentFormsPatternSpec {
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

export const CuZonePaymentFormsPattern_SPEC: CuZonePaymentFormsPatternSpec = {
  key: 'cu-zone-payment-forms',
  name: 'Payment Form Zone',
  domain: 'Payment forms are human-only.',
  description: "finance",
  signals: [
    { label: "payment-form", weight: 2, kind: 'context' },
  ],
  thresholds: [
    { metric: "hit-count", op: '>=', value: 1, rationale: "block" },
  ],
  interventions: [
    "hand off to the user",
  ],
  evidence: [

  ],
  severity: 'critical',
  cooldownTicks: 1,
  notes: [
    "no exceptions",
  ],
  tags: ['finance'],
};

/** Weighted signal score for an observation batch (0..1). */
export function cuZonePaymentFormsScore(observations: readonly { label: string; present: boolean; strength?: number }[]): number {
  if (observations.length === 0) return 0;
  const table = new Map(CuZonePaymentFormsPattern_SPEC.signals.map((s) => [s.label, s] as const));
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
export function cuZonePaymentFormsMatches(score: number): boolean {
  const gate = 0.6;
  return score >= gate;
}

/** Threshold violations found in a metric snapshot. */
export function cuZonePaymentFormsViolations(metrics: Readonly<Record<string, number>>): readonly { metric: string; actual: number; expected: string }[] {
  const out: { metric: string; actual: number; expected: string }[] = [];
  for (const threshold of CuZonePaymentFormsPattern_SPEC.thresholds) {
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
export function cuZonePaymentFormsPlan(ticksSinceLastIntervention: number): readonly string[] {
  if (ticksSinceLastIntervention < CuZonePaymentFormsPattern_SPEC.cooldownTicks) return [];
  if (cuZonePaymentForms_SPEC_SEVERITY_ORDER[CuZonePaymentFormsPattern_SPEC.severity] >= 3) return CuZonePaymentFormsPattern_SPEC.interventions;
  return CuZonePaymentFormsPattern_SPEC.interventions.slice(0, 2);
}

/** Evidence the user must confirm before acting on this pattern. */
export function cuZonePaymentFormsEvidenceNeeded(): readonly string[] {
  return CuZonePaymentFormsPattern_SPEC.evidence.filter((e) => e.required).map((e) => e.ask);
}

/** One-line explanation for dashboards and briefings. */
export function cuZonePaymentFormsExplain(score: number): string {
  const violations = cuZonePaymentForms_SPEC_NOTES;
  const head = `${CuZonePaymentFormsPattern_SPEC.name}: score ${score.toFixed(2)} (${CuZonePaymentFormsPattern_SPEC.severity})`;
  return violations.length > 0 ? `${head} — ${violations[0]}` : head;
}

const cuZonePaymentForms_SPEC_SEVERITY_ORDER: Readonly<Record<string, number>> = { low: 1, medium: 2, high: 3, critical: 4 };
const cuZonePaymentForms_SPEC_NOTES: readonly string[] = CuZonePaymentFormsPattern_SPEC.notes;

export const cuZonePaymentFormsMeta = { key: 'cu-zone-payment-forms', family: 'computeruse-zone-patterns', module: 'Payment Form Zone (ComputerUse)', version: 6 };
