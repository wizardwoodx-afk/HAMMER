/** Gateway Fallback Policy — policy key "rt-gateway-fallback". */
export interface RtGatewayFallbackPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const RtGatewayFallbackPolicy_SPEC: RtGatewayFallbackPolicySpec = {
  key: 'rt-gateway-fallback',
  name: 'Gateway Fallback Policy',
  description: "Remote failures fall back to local deterministically.",
  allows: ['local-fallback'],
  denies: ['remote-stuck'],
  weights: {
    'resilience': 2,
  },
  rationale: "The engine always answers.",
  notes: ["cooldown after 3 consecutive failures"],
};

/** A candidate evaluated by this policy. */
export interface RtGatewayFallbackPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface RtGatewayFallbackPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function rtGatewayFallbackEvaluate(candidate: RtGatewayFallbackPolicyCandidate): RtGatewayFallbackPolicyVerdict {
  const reasons: string[] = [];
  if (RtGatewayFallbackPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by rt-gateway-fallback`] };
  }
  const deniedTag = candidate.tags.find((t) => RtGatewayFallbackPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by rt-gateway-fallback`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(RtGatewayFallbackPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (RtGatewayFallbackPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => RtGatewayFallbackPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function rtGatewayFallbackRank(candidates: readonly RtGatewayFallbackPolicyCandidate[]): readonly { readonly candidate: RtGatewayFallbackPolicyCandidate; readonly verdict: RtGatewayFallbackPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: rtGatewayFallbackEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function rtGatewayFallbackExplain(): string {
  return `Gateway Fallback Policy: The engine always answers.`;
}

export const rtGatewayFallbackMeta = { key: 'rt-gateway-fallback', family: 'runtime-policies', module: 'Gateway Fallback Policy (Runtime)', version: 6 };
