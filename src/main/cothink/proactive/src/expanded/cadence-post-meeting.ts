/**
 * Post Meeting Cadence (Proactive)
 *
 * Suggestions right after calendar gaps.
 *
 */

/** Post Meeting Cadence — policy key "cadence-post-meeting". */
export interface CadencePostMeetingPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CadencePostMeetingPolicy_SPEC: CadencePostMeetingPolicySpec = {
  key: 'cadence-post-meeting',
  name: 'Post Meeting Cadence',
  description: "Suggestions right after calendar gaps.",
  allows: ['post-meeting'],
  denies: ['mid-meeting'],
  weights: {
    'timing': 1.5,
  },
  rationale: "Meeting exits are natural pause points.",
  notes: ["needs calendar grant"],
};

/** A candidate evaluated by this policy. */
export interface CadencePostMeetingPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CadencePostMeetingPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cadencePostMeetingEvaluate(candidate: CadencePostMeetingPolicyCandidate): CadencePostMeetingPolicyVerdict {
  const reasons: string[] = [];
  if (CadencePostMeetingPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cadence-post-meeting`] };
  }
  const deniedTag = candidate.tags.find((t) => CadencePostMeetingPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cadence-post-meeting`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CadencePostMeetingPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CadencePostMeetingPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CadencePostMeetingPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cadencePostMeetingRank(candidates: readonly CadencePostMeetingPolicyCandidate[]): readonly { readonly candidate: CadencePostMeetingPolicyCandidate; readonly verdict: CadencePostMeetingPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cadencePostMeetingEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cadencePostMeetingExplain(): string {
  return `Post Meeting Cadence: Meeting exits are natural pause points.`;
}

export const cadencePostMeetingMeta = { key: 'cadence-post-meeting', family: 'proactive-cadence-policies', module: 'Post Meeting Cadence (Proactive)', version: 6 };
