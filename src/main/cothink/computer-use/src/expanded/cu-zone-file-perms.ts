/**
 * File Permission Zone (ComputerUse)
 *
 * system
 *
 */

import type { PatternSignal, PatternThreshold, PatternIntervention, PatternEvidence, PatternSeverity } from './shared';

/** File Permission Zone — pattern key "cu-zone-file-perms" (Permission grants for files/folders are human decisions. domain). */
export interface CuZoneFilePermsPatternSpec {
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

export const CuZoneFilePermsPattern_SPEC: CuZoneFilePermsPatternSpec = {
  key: 'cu-zone-file-perms',
  name: 'File Permission Zone',
  domain: 'Permission grants for files/folders are human decisions.',
  description: "system",
  signals: [
    { label: "perm-dialog", weight: 1.8, kind: 'context' },
  ],
  thresholds: [
    { metric: "hit-count", op: '>=', value: 1, rationale: "gate" },
  ],
  interventions: [
    "explain the request, user decides",
  ],
  evidence: [

  ],
  severity: 'high',
  cooldownTicks: 2,
  notes: [
    "the engine explains, never accepts",
  ],
  tags: ['system'],
};

/** Weighted signal score for an observation batch (0..1). */
export function cuZoneFilePermsScore(observations: readonly { label: string; present: boolean; strength?: number }[]): number {
  if (observations.length === 0) return 0;
  const table = new Map(CuZoneFilePermsPattern_SPEC.signals.map((s) => [s.label, s] as const));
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
export function cuZoneFilePermsMatches(score: number): boolean {
  const gate = 0.5;
  return score >= gate;
}

/** Threshold violations found in a metric snapshot. */
export function cuZoneFilePermsViolations(metrics: Readonly<Record<string, number>>): readonly { metric: string; actual: number; expected: string }[] {
  const out: { metric: string; actual: number; expected: string }[] = [];
  for (const threshold of CuZoneFilePermsPattern_SPEC.thresholds) {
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
export function cuZoneFilePermsPlan(ticksSinceLastIntervention: number): readonly string[] {
  if (ticksSinceLastIntervention < CuZoneFilePermsPattern_SPEC.cooldownTicks) return [];
  if (cuZoneFilePerms_SPEC_SEVERITY_ORDER[CuZoneFilePermsPattern_SPEC.severity] >= 3) return CuZoneFilePermsPattern_SPEC.interventions;
  return CuZoneFilePermsPattern_SPEC.interventions.slice(0, 2);
}

/** Evidence the user must confirm before acting on this pattern. */
export function cuZoneFilePermsEvidenceNeeded(): readonly string[] {
  return CuZoneFilePermsPattern_SPEC.evidence.filter((e) => e.required).map((e) => e.ask);
}

/** One-line explanation for dashboards and briefings. */
export function cuZoneFilePermsExplain(score: number): string {
  const violations = cuZoneFilePerms_SPEC_NOTES;
  const head = `${CuZoneFilePermsPattern_SPEC.name}: score ${score.toFixed(2)} (${CuZoneFilePermsPattern_SPEC.severity})`;
  return violations.length > 0 ? `${head} — ${violations[0]}` : head;
}

const cuZoneFilePerms_SPEC_SEVERITY_ORDER: Readonly<Record<string, number>> = { low: 1, medium: 2, high: 3, critical: 4 };
const cuZoneFilePerms_SPEC_NOTES: readonly string[] = CuZoneFilePermsPattern_SPEC.notes;

export const cuZoneFilePermsMeta = { key: 'cu-zone-file-perms', family: 'computeruse-zone-patterns', module: 'File Permission Zone (ComputerUse)', version: 6 };
