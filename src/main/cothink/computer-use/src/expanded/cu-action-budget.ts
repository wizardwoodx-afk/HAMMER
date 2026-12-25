/**
 * Action Budget Policy (ComputerUse)
 *
 * Max actions per minute; bursts refused.
 *
 */

/** Action Budget Policy — policy key "cu-action-budget". */
export interface CuActionBudgetPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CuActionBudgetPolicy_SPEC: CuActionBudgetPolicySpec = {
  key: 'cu-action-budget',
  name: 'Action Budget Policy',
  description: "Max actions per minute; bursts refused.",
  allows: ['within-budget'],
  denies: ['over-budget'],
  weights: {
    'throttle': 2,
  },
  rationale: "Machines should not outpace comprehension.",
  notes: ["40/min default from options"],
};

/** A candidate evaluated by this policy. */
export interface CuActionBudgetPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CuActionBudgetPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cuActionBudgetEvaluate(candidate: CuActionBudgetPolicyCandidate): CuActionBudgetPolicyVerdict {
  const reasons: string[] = [];
  if (CuActionBudgetPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cu-action-budget`] };
  }
  const deniedTag = candidate.tags.find((t) => CuActionBudgetPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cu-action-budget`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CuActionBudgetPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CuActionBudgetPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CuActionBudgetPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cuActionBudgetRank(candidates: readonly CuActionBudgetPolicyCandidate[]): readonly { readonly candidate: CuActionBudgetPolicyCandidate; readonly verdict: CuActionBudgetPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cuActionBudgetEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cuActionBudgetExplain(): string {
  return `Action Budget Policy: Machines should not outpace comprehension.`;
}

export const cuActionBudgetMeta = { key: 'cu-action-budget', family: 'computeruse-policies-x', module: 'Action Budget Policy (ComputerUse)', version: 6 };
