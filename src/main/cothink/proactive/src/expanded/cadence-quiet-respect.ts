/**
 * Quiet Respect Cadence (Proactive)
 *
 * Quiet hours mute everything but critical.
 *
 */

/** Quiet Respect Cadence — policy key "cadence-quiet-respect". */
export interface CadenceQuietRespectPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CadenceQuietRespectPolicy_SPEC: CadenceQuietRespectPolicySpec = {
  key: 'cadence-quiet-respect',
  name: 'Quiet Respect Cadence',
  description: "Quiet hours mute everything but critical.",
  allows: [],
  denies: ['night-noncritical'],
  weights: {
    'quietFit': 2,
  },
  rationale: "Night is for sleeping.",
  notes: ["critical = health, security"],
};

/** A candidate evaluated by this policy. */
export interface CadenceQuietRespectPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CadenceQuietRespectPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cadenceQuietRespectEvaluate(candidate: CadenceQuietRespectPolicyCandidate): CadenceQuietRespectPolicyVerdict {
  const reasons: string[] = [];
  if (CadenceQuietRespectPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cadence-quiet-respect`] };
  }
  const deniedTag = candidate.tags.find((t) => CadenceQuietRespectPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cadence-quiet-respect`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CadenceQuietRespectPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CadenceQuietRespectPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CadenceQuietRespectPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cadenceQuietRespectRank(candidates: readonly CadenceQuietRespectPolicyCandidate[]): readonly { readonly candidate: CadenceQuietRespectPolicyCandidate; readonly verdict: CadenceQuietRespectPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cadenceQuietRespectEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cadenceQuietRespectExplain(): string {
  return `Quiet Respect Cadence: Night is for sleeping.`;
}

export const cadenceQuietRespectMeta = { key: 'cadence-quiet-respect', family: 'proactive-cadence-policies', module: 'Quiet Respect Cadence (Proactive)', version: 6 };
