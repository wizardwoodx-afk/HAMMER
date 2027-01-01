/** Key Never Log Policy — policy key "rt-key-never-log". */
export interface RtKeyNeverLogPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const RtKeyNeverLogPolicy_SPEC: RtKeyNeverLogPolicySpec = {
  key: 'rt-key-never-log',
  name: 'Key Never Log Policy',
  description: "Credentials never enter logs, errors, or journals.",
  allows: [],
  denies: ['key-in-log'],
  weights: {
    'secrets': 2.2,
  },
  rationale: "One leak ruins the vault.",
  notes: ["redaction runs on every error path"],
};

/** A candidate evaluated by this policy. */
export interface RtKeyNeverLogPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface RtKeyNeverLogPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function rtKeyNeverLogEvaluate(candidate: RtKeyNeverLogPolicyCandidate): RtKeyNeverLogPolicyVerdict {
  const reasons: string[] = [];
  if (RtKeyNeverLogPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by rt-key-never-log`] };
  }
  const deniedTag = candidate.tags.find((t) => RtKeyNeverLogPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by rt-key-never-log`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(RtKeyNeverLogPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (RtKeyNeverLogPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => RtKeyNeverLogPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function rtKeyNeverLogRank(candidates: readonly RtKeyNeverLogPolicyCandidate[]): readonly { readonly candidate: RtKeyNeverLogPolicyCandidate; readonly verdict: RtKeyNeverLogPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: rtKeyNeverLogEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function rtKeyNeverLogExplain(): string {
  return `Key Never Log Policy: One leak ruins the vault.`;
}

export const rtKeyNeverLogMeta = { key: 'rt-key-never-log', family: 'runtime-policies', module: 'Key Never Log Policy (Runtime)', version: 6 };
