/**
 * Low Energy Hush (Proactive)
 *
 * Fewer suggestions below energy 4.
 *
 */

/** Low Energy Hush — policy key "cadence-low-energy-hush". */
export interface CadenceLowEnergyHushPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CadenceLowEnergyHushPolicy_SPEC: CadenceLowEnergyHushPolicySpec = {
  key: 'cadence-low-energy-hush',
  name: 'Low Energy Hush',
  description: "Fewer suggestions below energy 4.",
  allows: [],
  denies: [],
  weights: {
    'gentleness': 1.8,
  },
  rationale: "Low energy deserves quiet, not nudges.",
  notes: ["keeps one daily essential"],
};

/** A candidate evaluated by this policy. */
export interface CadenceLowEnergyHushPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CadenceLowEnergyHushPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cadenceLowEnergyHushEvaluate(candidate: CadenceLowEnergyHushPolicyCandidate): CadenceLowEnergyHushPolicyVerdict {
  const reasons: string[] = [];
  if (CadenceLowEnergyHushPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cadence-low-energy-hush`] };
  }
  const deniedTag = candidate.tags.find((t) => CadenceLowEnergyHushPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cadence-low-energy-hush`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CadenceLowEnergyHushPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CadenceLowEnergyHushPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CadenceLowEnergyHushPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cadenceLowEnergyHushRank(candidates: readonly CadenceLowEnergyHushPolicyCandidate[]): readonly { readonly candidate: CadenceLowEnergyHushPolicyCandidate; readonly verdict: CadenceLowEnergyHushPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cadenceLowEnergyHushEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cadenceLowEnergyHushExplain(): string {
  return `Low Energy Hush: Low energy deserves quiet, not nudges.`;
}

export const cadenceLowEnergyHushMeta = { key: 'cadence-low-energy-hush', family: 'proactive-cadence-policies', module: 'Low Energy Hush (Proactive)', version: 6 };
