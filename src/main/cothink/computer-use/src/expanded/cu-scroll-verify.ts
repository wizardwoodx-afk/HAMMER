/**
 * Scroll Verify Policy (ComputerUse)
 *
 * Long scrolls re-verify position before acting.
 *
 */

/** Scroll Verify Policy — policy key "cu-scroll-verify". */
export interface CuScrollVerifyPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CuScrollVerifyPolicy_SPEC: CuScrollVerifyPolicySpec = {
  key: 'cu-scroll-verify',
  name: 'Scroll Verify Policy',
  description: "Long scrolls re-verify position before acting.",
  allows: ['long-scroll'],
  denies: [],
  weights: {
    'accuracy': 1.6,
  },
  rationale: "Fast scrolling loses the anchor element.",
  notes: ["re-anchor before click"],
};

/** A candidate evaluated by this policy. */
export interface CuScrollVerifyPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CuScrollVerifyPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cuScrollVerifyEvaluate(candidate: CuScrollVerifyPolicyCandidate): CuScrollVerifyPolicyVerdict {
  const reasons: string[] = [];
  if (CuScrollVerifyPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cu-scroll-verify`] };
  }
  const deniedTag = candidate.tags.find((t) => CuScrollVerifyPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cu-scroll-verify`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CuScrollVerifyPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CuScrollVerifyPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CuScrollVerifyPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cuScrollVerifyRank(candidates: readonly CuScrollVerifyPolicyCandidate[]): readonly { readonly candidate: CuScrollVerifyPolicyCandidate; readonly verdict: CuScrollVerifyPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cuScrollVerifyEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cuScrollVerifyExplain(): string {
  return `Scroll Verify Policy: Fast scrolling loses the anchor element.`;
}

export const cuScrollVerifyMeta = { key: 'cu-scroll-verify', family: 'computeruse-policies-x', module: 'Scroll Verify Policy (ComputerUse)', version: 6 };
