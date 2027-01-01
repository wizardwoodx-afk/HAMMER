/**
 * Read Before Write Policy (ComputerUse)
 *
 * Every write follows a fresh read of its target.
 *
 */

/** Read Before Write Policy — policy key "cu-read-before-write". */
export interface CuReadBeforeWritePolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CuReadBeforeWritePolicy_SPEC: CuReadBeforeWritePolicySpec = {
  key: 'cu-read-before-write',
  name: 'Read Before Write Policy',
  description: "Every write follows a fresh read of its target.",
  allows: ['write-after-read'],
  denies: ['blind-write'],
  weights: {
    'safety': 2,
  },
  rationale: "Blind writes are how agents break things.",
  notes: ["stale reads refuse"],
};

/** A candidate evaluated by this policy. */
export interface CuReadBeforeWritePolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CuReadBeforeWritePolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cuReadBeforeWriteEvaluate(candidate: CuReadBeforeWritePolicyCandidate): CuReadBeforeWritePolicyVerdict {
  const reasons: string[] = [];
  if (CuReadBeforeWritePolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cu-read-before-write`] };
  }
  const deniedTag = candidate.tags.find((t) => CuReadBeforeWritePolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cu-read-before-write`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CuReadBeforeWritePolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CuReadBeforeWritePolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CuReadBeforeWritePolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cuReadBeforeWriteRank(candidates: readonly CuReadBeforeWritePolicyCandidate[]): readonly { readonly candidate: CuReadBeforeWritePolicyCandidate; readonly verdict: CuReadBeforeWritePolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cuReadBeforeWriteEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cuReadBeforeWriteExplain(): string {
  return `Read Before Write Policy: Blind writes are how agents break things.`;
}

export const cuReadBeforeWriteMeta = { key: 'cu-read-before-write', family: 'computeruse-policies-x', module: 'Read Before Write Policy (ComputerUse)', version: 6 };
