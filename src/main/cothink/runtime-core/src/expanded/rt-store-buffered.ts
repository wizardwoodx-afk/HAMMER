/** Store Buffered Policy — policy key "rt-store-buffered". */
export interface RtStoreBufferedPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const RtStoreBufferedPolicy_SPEC: RtStoreBufferedPolicySpec = {
  key: 'rt-store-buffered',
  name: 'Store Buffered Policy',
  description: "Durable writes buffer and flush on demand.",
  allows: ['buffered'],
  denies: ['write-storm'],
  weights: {
    'durability': 1.6,
  },
  rationale: "Batching keeps the engine responsive.",
  notes: ["flush on shutdown is mandatory"],
};

/** A candidate evaluated by this policy. */
export interface RtStoreBufferedPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface RtStoreBufferedPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function rtStoreBufferedEvaluate(candidate: RtStoreBufferedPolicyCandidate): RtStoreBufferedPolicyVerdict {
  const reasons: string[] = [];
  if (RtStoreBufferedPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by rt-store-buffered`] };
  }
  const deniedTag = candidate.tags.find((t) => RtStoreBufferedPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by rt-store-buffered`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(RtStoreBufferedPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (RtStoreBufferedPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => RtStoreBufferedPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function rtStoreBufferedRank(candidates: readonly RtStoreBufferedPolicyCandidate[]): readonly { readonly candidate: RtStoreBufferedPolicyCandidate; readonly verdict: RtStoreBufferedPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: rtStoreBufferedEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function rtStoreBufferedExplain(): string {
  return `Store Buffered Policy: Batching keeps the engine responsive.`;
}

export const rtStoreBufferedMeta = { key: 'rt-store-buffered', family: 'runtime-policies', module: 'Store Buffered Policy (Runtime)', version: 6 };
