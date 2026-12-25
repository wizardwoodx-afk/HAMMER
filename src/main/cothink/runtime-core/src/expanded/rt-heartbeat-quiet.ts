/** Heartbeat Quiet Policy — policy key "rt-heartbeat-quiet". */
export interface RtHeartbeatQuietPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const RtHeartbeatQuietPolicy_SPEC: RtHeartbeatQuietPolicySpec = {
  key: 'rt-heartbeat-quiet',
  name: 'Heartbeat Quiet Policy',
  description: "Ticks stretch 3x during quiet hours.",
  allows: [],
  denies: ['night-burst'],
  weights: {
    'quietFit': 1.8,
  },
  rationale: "Night ticks should barely breathe.",
  notes: ["catch-up runs once on resume"],
};

/** A candidate evaluated by this policy. */
export interface RtHeartbeatQuietPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface RtHeartbeatQuietPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function rtHeartbeatQuietEvaluate(candidate: RtHeartbeatQuietPolicyCandidate): RtHeartbeatQuietPolicyVerdict {
  const reasons: string[] = [];
  if (RtHeartbeatQuietPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by rt-heartbeat-quiet`] };
  }
  const deniedTag = candidate.tags.find((t) => RtHeartbeatQuietPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by rt-heartbeat-quiet`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(RtHeartbeatQuietPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (RtHeartbeatQuietPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => RtHeartbeatQuietPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function rtHeartbeatQuietRank(candidates: readonly RtHeartbeatQuietPolicyCandidate[]): readonly { readonly candidate: RtHeartbeatQuietPolicyCandidate; readonly verdict: RtHeartbeatQuietPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: rtHeartbeatQuietEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function rtHeartbeatQuietExplain(): string {
  return `Heartbeat Quiet Policy: Night ticks should barely breathe.`;
}

export const rtHeartbeatQuietMeta = { key: 'rt-heartbeat-quiet', family: 'runtime-policies', module: 'Heartbeat Quiet Policy (Runtime)', version: 6 };
