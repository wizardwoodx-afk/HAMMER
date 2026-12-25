/**
 * Typing Integrity Policy (ComputerUse)
 *
 * Typed text verified field-by-field.
 *
 */

/** Typing Integrity Policy — policy key "cu-typing-integrity". */
export interface CuTypingIntegrityPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CuTypingIntegrityPolicy_SPEC: CuTypingIntegrityPolicySpec = {
  key: 'cu-typing-integrity',
  name: 'Typing Integrity Policy',
  description: "Typed text verified field-by-field.",
  allows: ['typed-field'],
  denies: [],
  weights: {
    'accuracy': 1.8,
  },
  rationale: "Autocorrect is the enemy of intent.",
  notes: ["secrets typed via system vault only"],
};

/** A candidate evaluated by this policy. */
export interface CuTypingIntegrityPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CuTypingIntegrityPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cuTypingIntegrityEvaluate(candidate: CuTypingIntegrityPolicyCandidate): CuTypingIntegrityPolicyVerdict {
  const reasons: string[] = [];
  if (CuTypingIntegrityPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cu-typing-integrity`] };
  }
  const deniedTag = candidate.tags.find((t) => CuTypingIntegrityPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cu-typing-integrity`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CuTypingIntegrityPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CuTypingIntegrityPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CuTypingIntegrityPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cuTypingIntegrityRank(candidates: readonly CuTypingIntegrityPolicyCandidate[]): readonly { readonly candidate: CuTypingIntegrityPolicyCandidate; readonly verdict: CuTypingIntegrityPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cuTypingIntegrityEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cuTypingIntegrityExplain(): string {
  return `Typing Integrity Policy: Autocorrect is the enemy of intent.`;
}

export const cuTypingIntegrityMeta = { key: 'cu-typing-integrity', family: 'computeruse-policies-x', module: 'Typing Integrity Policy (ComputerUse)', version: 6 };
