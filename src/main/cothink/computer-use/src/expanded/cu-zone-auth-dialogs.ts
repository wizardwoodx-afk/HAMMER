/**
 * Auth Dialog Zone (ComputerUse)
 *
 * security
 *
 */

import type { PatternSignal, PatternThreshold, PatternIntervention, PatternEvidence, PatternSeverity } from './shared';

/** Auth Dialog Zone — pattern key "cu-zone-auth-dialogs" (Authentication dialogs: type-phrase gated. domain). */
export interface CuZoneAuthDialogsPatternSpec {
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

export const CuZoneAuthDialogsPattern_SPEC: CuZoneAuthDialogsPatternSpec = {
  key: 'cu-zone-auth-dialogs',
  name: 'Auth Dialog Zone',
  domain: 'Authentication dialogs: type-phrase gated.',
  description: "security",
  signals: [
    { label: "auth-dialog", weight: 2, kind: 'context' },
  ],
  thresholds: [
    { metric: "hit-count", op: '>=', value: 1, rationale: "gate" },
  ],
  interventions: [
    "pause for typed approval",
    "never fill auth fields",
  ],
  evidence: [

  ],
  severity: 'critical',
  cooldownTicks: 1,
  notes: [
    "the user types; the engine waits",
  ],
  tags: ['security'],
};

/** Weighted signal score for an observation batch (0..1). */
export function cuZoneAuthDialogsScore(observations: readonly { label: string; present: boolean; strength?: number }[]): number {
  if (observations.length === 0) return 0;
  const table = new Map(CuZoneAuthDialogsPattern_SPEC.signals.map((s) => [s.label, s] as const));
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
export function cuZoneAuthDialogsMatches(score: number): boolean {
  const gate = 0.6;
  return score >= gate;
}

/** Threshold violations found in a metric snapshot. */
export function cuZoneAuthDialogsViolations(metrics: Readonly<Record<string, number>>): readonly { metric: string; actual: number; expected: string }[] {
  const out: { metric: string; actual: number; expected: string }[] = [];
  for (const threshold of CuZoneAuthDialogsPattern_SPEC.thresholds) {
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
export function cuZoneAuthDialogsPlan(ticksSinceLastIntervention: number): readonly string[] {
  if (ticksSinceLastIntervention < CuZoneAuthDialogsPattern_SPEC.cooldownTicks) return [];
  if (cuZoneAuthDialogs_SPEC_SEVERITY_ORDER[CuZoneAuthDialogsPattern_SPEC.severity] >= 3) return CuZoneAuthDialogsPattern_SPEC.interventions;
  return CuZoneAuthDialogsPattern_SPEC.interventions.slice(0, 2);
}

/** Evidence the user must confirm before acting on this pattern. */
export function cuZoneAuthDialogsEvidenceNeeded(): readonly string[] {
  return CuZoneAuthDialogsPattern_SPEC.evidence.filter((e) => e.required).map((e) => e.ask);
}

/** One-line explanation for dashboards and briefings. */
export function cuZoneAuthDialogsExplain(score: number): string {
  const violations = cuZoneAuthDialogs_SPEC_NOTES;
  const head = `${CuZoneAuthDialogsPattern_SPEC.name}: score ${score.toFixed(2)} (${CuZoneAuthDialogsPattern_SPEC.severity})`;
  return violations.length > 0 ? `${head} — ${violations[0]}` : head;
}

const cuZoneAuthDialogs_SPEC_SEVERITY_ORDER: Readonly<Record<string, number>> = { low: 1, medium: 2, high: 3, critical: 4 };
const cuZoneAuthDialogs_SPEC_NOTES: readonly string[] = CuZoneAuthDialogsPattern_SPEC.notes;

export const cuZoneAuthDialogsMeta = { key: 'cu-zone-auth-dialogs', family: 'computeruse-zone-patterns', module: 'Auth Dialog Zone (ComputerUse)', version: 6 };
