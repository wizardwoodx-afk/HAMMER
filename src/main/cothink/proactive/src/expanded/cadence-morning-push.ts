/**
 * Morning Push Cadence (Proactive)
 *
 * Suggestions cluster after wake time.
 *
 */

/** Morning Push Cadence — policy key "cadence-morning-push". */
export interface CadenceMorningPushPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CadenceMorningPushPolicy_SPEC: CadenceMorningPushPolicySpec = {
  key: 'cadence-morning-push',
  name: 'Morning Push Cadence',
  description: "Suggestions cluster after wake time.",
  allows: ['morning'],
  denies: ['night'],
  weights: {
    'timing': 1.6,
  },
  rationale: "Mornings are when intent is highest.",
  notes: ["wake time from config"],
};

/** A candidate evaluated by this policy. */
export interface CadenceMorningPushPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CadenceMorningPushPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cadenceMorningPushEvaluate(candidate: CadenceMorningPushPolicyCandidate): CadenceMorningPushPolicyVerdict {
  const reasons: string[] = [];
  if (CadenceMorningPushPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cadence-morning-push`] };
  }
  const deniedTag = candidate.tags.find((t) => CadenceMorningPushPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cadence-morning-push`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CadenceMorningPushPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CadenceMorningPushPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CadenceMorningPushPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cadenceMorningPushRank(candidates: readonly CadenceMorningPushPolicyCandidate[]): readonly { readonly candidate: CadenceMorningPushPolicyCandidate; readonly verdict: CadenceMorningPushPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cadenceMorningPushEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cadenceMorningPushExplain(): string {
  return `Morning Push Cadence: Mornings are when intent is highest.`;
}

export const cadenceMorningPushMeta = { key: 'cadence-morning-push', family: 'proactive-cadence-policies', module: 'Morning Push Cadence (Proactive)', version: 6 };
