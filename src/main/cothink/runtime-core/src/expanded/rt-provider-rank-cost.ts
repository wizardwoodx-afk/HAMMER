/** Provider Rank Cost Policy — policy key "rt-provider-rank-cost". */
export interface RtProviderRankCostPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const RtProviderRankCostPolicy_SPEC: RtProviderRankCostPolicySpec = {
  key: 'rt-provider-rank-cost',
  name: 'Provider Rank Cost Policy',
  description: "Cost ranks providers when capability ties.",
  allows: ['cheap-capable'],
  denies: ['expensive-equivalent'],
  weights: {
    'cost': 1.7,
  },
  rationale: "Equal quality, lower price wins.",
  notes: ["budget penalty doubles when exhausted"],
};

/** A candidate evaluated by this policy. */
export interface RtProviderRankCostPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface RtProviderRankCostPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function rtProviderRankCostEvaluate(candidate: RtProviderRankCostPolicyCandidate): RtProviderRankCostPolicyVerdict {
  const reasons: string[] = [];
  if (RtProviderRankCostPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by rt-provider-rank-cost`] };
  }
  const deniedTag = candidate.tags.find((t) => RtProviderRankCostPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by rt-provider-rank-cost`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(RtProviderRankCostPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (RtProviderRankCostPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => RtProviderRankCostPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function rtProviderRankCostRank(candidates: readonly RtProviderRankCostPolicyCandidate[]): readonly { readonly candidate: RtProviderRankCostPolicyCandidate; readonly verdict: RtProviderRankCostPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: rtProviderRankCostEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function rtProviderRankCostExplain(): string {
  return `Provider Rank Cost Policy: Equal quality, lower price wins.`;
}

export const rtProviderRankCostMeta = { key: 'rt-provider-rank-cost', family: 'runtime-policies', module: 'Provider Rank Cost Policy (Runtime)', version: 6 };
