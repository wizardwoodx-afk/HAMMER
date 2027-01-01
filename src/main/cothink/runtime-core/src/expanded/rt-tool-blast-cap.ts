/** Tool Blast Cap Policy — policy key "rt-tool-blast-cap". */
export interface RtToolBlastCapPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const RtToolBlastCapPolicy_SPEC: RtToolBlastCapPolicySpec = {
  key: 'rt-tool-blast-cap',
  name: 'Tool Blast Cap Policy',
  description: "Tools above the blast ceiling escalate.",
  allows: ['single-blast'],
  denies: ['shared-blast', 'irreversible-blast'],
  weights: {
    'safety': 1.9,
  },
  rationale: "Escalation is a feature.",
  notes: ["ceiling from runner options"],
};

/** A candidate evaluated by this policy. */
export interface RtToolBlastCapPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface RtToolBlastCapPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function rtToolBlastCapEvaluate(candidate: RtToolBlastCapPolicyCandidate): RtToolBlastCapPolicyVerdict {
  const reasons: string[] = [];
  if (RtToolBlastCapPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by rt-tool-blast-cap`] };
  }
  const deniedTag = candidate.tags.find((t) => RtToolBlastCapPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by rt-tool-blast-cap`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(RtToolBlastCapPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (RtToolBlastCapPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => RtToolBlastCapPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function rtToolBlastCapRank(candidates: readonly RtToolBlastCapPolicyCandidate[]): readonly { readonly candidate: RtToolBlastCapPolicyCandidate; readonly verdict: RtToolBlastCapPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: rtToolBlastCapEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function rtToolBlastCapExplain(): string {
  return `Tool Blast Cap Policy: Escalation is a feature.`;
}

export const rtToolBlastCapMeta = { key: 'rt-tool-blast-cap', family: 'runtime-policies', module: 'Tool Blast Cap Policy (Runtime)', version: 6 };
