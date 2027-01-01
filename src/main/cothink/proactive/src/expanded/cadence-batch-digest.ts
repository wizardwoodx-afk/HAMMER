/**
 * Batch Digest Cadence (Proactive)
 *
 * Low-priority suggestions batch into digests.
 *
 */

/** Batch Digest Cadence — policy key "cadence-batch-digest". */
export interface CadenceBatchDigestPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CadenceBatchDigestPolicy_SPEC: CadenceBatchDigestPolicySpec = {
  key: 'cadence-batch-digest',
  name: 'Batch Digest Cadence',
  description: "Low-priority suggestions batch into digests.",
  allows: ['batchable'],
  denies: ['immediate'],
  weights: {
    'batching': 1.7,
  },
  rationale: "Ninety percent of nudges can wait.",
  notes: ["digest at lunch and evening"],
};

/** A candidate evaluated by this policy. */
export interface CadenceBatchDigestPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CadenceBatchDigestPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cadenceBatchDigestEvaluate(candidate: CadenceBatchDigestPolicyCandidate): CadenceBatchDigestPolicyVerdict {
  const reasons: string[] = [];
  if (CadenceBatchDigestPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cadence-batch-digest`] };
  }
  const deniedTag = candidate.tags.find((t) => CadenceBatchDigestPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cadence-batch-digest`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CadenceBatchDigestPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CadenceBatchDigestPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CadenceBatchDigestPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cadenceBatchDigestRank(candidates: readonly CadenceBatchDigestPolicyCandidate[]): readonly { readonly candidate: CadenceBatchDigestPolicyCandidate; readonly verdict: CadenceBatchDigestPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cadenceBatchDigestEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cadenceBatchDigestExplain(): string {
  return `Batch Digest Cadence: Ninety percent of nudges can wait.`;
}

export const cadenceBatchDigestMeta = { key: 'cadence-batch-digest', family: 'proactive-cadence-policies', module: 'Batch Digest Cadence (Proactive)', version: 6 };
