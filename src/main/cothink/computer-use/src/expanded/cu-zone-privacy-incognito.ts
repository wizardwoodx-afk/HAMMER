/**
 * Incognito Zone (ComputerUse)
 *
 * privacy
 *
 */

import type { PatternSignal, PatternThreshold, PatternIntervention, PatternEvidence, PatternSeverity } from './shared';

/** Incognito Zone — pattern key "cu-zone-privacy-incognito" (Incognito windows are untouched. domain). */
export interface CuZonePrivacyIncognitoPatternSpec {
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

export const CuZonePrivacyIncognitoPattern_SPEC: CuZonePrivacyIncognitoPatternSpec = {
  key: 'cu-zone-privacy-incognito',
  name: 'Incognito Zone',
  domain: 'Incognito windows are untouched.',
  description: "privacy",
  signals: [
    { label: "incognito", weight: 2, kind: 'context' },
  ],
  thresholds: [
    { metric: "hit-count", op: '>=', value: 1, rationale: "skip" },
  ],
  interventions: [
    "skip silently",
  ],
  evidence: [

  ],
  severity: 'critical',
  cooldownTicks: 1,
  notes: [
    "private means private",
  ],
  tags: ['privacy'],
};

/** Weighted signal score for an observation batch (0..1). */
export function cuZonePrivacyIncognitoScore(observations: readonly { label: string; present: boolean; strength?: number }[]): number {
  if (observations.length === 0) return 0;
  const table = new Map(CuZonePrivacyIncognitoPattern_SPEC.signals.map((s) => [s.label, s] as const));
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
export function cuZonePrivacyIncognitoMatches(score: number): boolean {
  const gate = 0.6;
  return score >= gate;
}

/** Threshold violations found in a metric snapshot. */
export function cuZonePrivacyIncognitoViolations(metrics: Readonly<Record<string, number>>): readonly { metric: string; actual: number; expected: string }[] {
  const out: { metric: string; actual: number; expected: string }[] = [];
  for (const threshold of CuZonePrivacyIncognitoPattern_SPEC.thresholds) {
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
export function cuZonePrivacyIncognitoPlan(ticksSinceLastIntervention: number): readonly string[] {
  if (ticksSinceLastIntervention < CuZonePrivacyIncognitoPattern_SPEC.cooldownTicks) return [];
  if (cuZonePrivacyIncognito_SPEC_SEVERITY_ORDER[CuZonePrivacyIncognitoPattern_SPEC.severity] >= 3) return CuZonePrivacyIncognitoPattern_SPEC.interventions;
  return CuZonePrivacyIncognitoPattern_SPEC.interventions.slice(0, 2);
}

/** Evidence the user must confirm before acting on this pattern. */
export function cuZonePrivacyIncognitoEvidenceNeeded(): readonly string[] {
  return CuZonePrivacyIncognitoPattern_SPEC.evidence.filter((e) => e.required).map((e) => e.ask);
}

/** One-line explanation for dashboards and briefings. */
export function cuZonePrivacyIncognitoExplain(score: number): string {
  const violations = cuZonePrivacyIncognito_SPEC_NOTES;
  const head = `${CuZonePrivacyIncognitoPattern_SPEC.name}: score ${score.toFixed(2)} (${CuZonePrivacyIncognitoPattern_SPEC.severity})`;
  return violations.length > 0 ? `${head} — ${violations[0]}` : head;
}

const cuZonePrivacyIncognito_SPEC_SEVERITY_ORDER: Readonly<Record<string, number>> = { low: 1, medium: 2, high: 3, critical: 4 };
const cuZonePrivacyIncognito_SPEC_NOTES: readonly string[] = CuZonePrivacyIncognitoPattern_SPEC.notes;

export const cuZonePrivacyIncognitoMeta = { key: 'cu-zone-privacy-incognito', family: 'computeruse-zone-patterns', module: 'Incognito Zone (ComputerUse)', version: 6 };
