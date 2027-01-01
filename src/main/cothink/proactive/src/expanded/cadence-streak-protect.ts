/**
 * Streak Protect Cadence (Proactive)
 *
 * Streaks at risk get one nudge, early.
 *
 */

/** Streak Protect Cadence — policy key "cadence-streak-protect". */
export interface CadenceStreakProtectPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CadenceStreakProtectPolicy_SPEC: CadenceStreakProtectPolicySpec = {
  key: 'cadence-streak-protect',
  name: 'Streak Protect Cadence',
  description: "Streaks at risk get one nudge, early.",
  allows: ['streak-risk'],
  denies: [],
  weights: {
    'streakFit': 1.6,
  },
  rationale: "One early nudge beats three late ones.",
  notes: ["nudge at 60% of day elapsed"],
};

/** A candidate evaluated by this policy. */
export interface CadenceStreakProtectPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CadenceStreakProtectPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cadenceStreakProtectEvaluate(candidate: CadenceStreakProtectPolicyCandidate): CadenceStreakProtectPolicyVerdict {
  const reasons: string[] = [];
  if (CadenceStreakProtectPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cadence-streak-protect`] };
  }
  const deniedTag = candidate.tags.find((t) => CadenceStreakProtectPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cadence-streak-protect`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CadenceStreakProtectPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CadenceStreakProtectPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CadenceStreakProtectPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cadenceStreakProtectRank(candidates: readonly CadenceStreakProtectPolicyCandidate[]): readonly { readonly candidate: CadenceStreakProtectPolicyCandidate; readonly verdict: CadenceStreakProtectPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cadenceStreakProtectEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cadenceStreakProtectExplain(): string {
  return `Streak Protect Cadence: One early nudge beats three late ones.`;
}

export const cadenceStreakProtectMeta = { key: 'cadence-streak-protect', family: 'proactive-cadence-policies', module: 'Streak Protect Cadence (Proactive)', version: 6 };
