/**
 * Session Timeout Policy (ComputerUse)
 *
 * Computer sessions end after N minutes idle.
 *
 */

/** Session Timeout Policy — policy key "cu-session-timeout". */
export interface CuSessionTimeoutPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CuSessionTimeoutPolicy_SPEC: CuSessionTimeoutPolicySpec = {
  key: 'cu-session-timeout',
  name: 'Session Timeout Policy',
  description: "Computer sessions end after N minutes idle.",
  allows: [],
  denies: [],
  weights: {
    'hygiene': 1.5,
  },
  rationale: "Abandoned sessions release the screen.",
  notes: ["default 10 minutes"],
};

/** A candidate evaluated by this policy. */
export interface CuSessionTimeoutPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CuSessionTimeoutPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cuSessionTimeoutEvaluate(candidate: CuSessionTimeoutPolicyCandidate): CuSessionTimeoutPolicyVerdict {
  const reasons: string[] = [];
  if (CuSessionTimeoutPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cu-session-timeout`] };
  }
  const deniedTag = candidate.tags.find((t) => CuSessionTimeoutPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cu-session-timeout`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CuSessionTimeoutPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CuSessionTimeoutPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CuSessionTimeoutPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cuSessionTimeoutRank(candidates: readonly CuSessionTimeoutPolicyCandidate[]): readonly { readonly candidate: CuSessionTimeoutPolicyCandidate; readonly verdict: CuSessionTimeoutPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cuSessionTimeoutEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cuSessionTimeoutExplain(): string {
  return `Session Timeout Policy: Abandoned sessions release the screen.`;
}

export const cuSessionTimeoutMeta = { key: 'cu-session-timeout', family: 'computeruse-policies-x', module: 'Session Timeout Policy (ComputerUse)', version: 6 };
