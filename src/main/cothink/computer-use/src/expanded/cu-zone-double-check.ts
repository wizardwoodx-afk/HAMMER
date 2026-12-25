/**
 * Zone Double Check Policy (ComputerUse)
 *
 * Zone checks run pre-action AND pre-click.
 *
 */

/** Zone Double Check Policy — policy key "cu-zone-double-check". */
export interface CuZoneDoubleCheckPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CuZoneDoubleCheckPolicy_SPEC: CuZoneDoubleCheckPolicySpec = {
  key: 'cu-zone-double-check',
  name: 'Zone Double Check Policy',
  description: "Zone checks run pre-action AND pre-click.",
  allows: [],
  denies: [],
  weights: {
    'zones': 2.2,
  },
  rationale: "Two checks: intent and target.",
  notes: ["either hit aborts"],
};

/** A candidate evaluated by this policy. */
export interface CuZoneDoubleCheckPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CuZoneDoubleCheckPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cuZoneDoubleCheckEvaluate(candidate: CuZoneDoubleCheckPolicyCandidate): CuZoneDoubleCheckPolicyVerdict {
  const reasons: string[] = [];
  if (CuZoneDoubleCheckPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cu-zone-double-check`] };
  }
  const deniedTag = candidate.tags.find((t) => CuZoneDoubleCheckPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cu-zone-double-check`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CuZoneDoubleCheckPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CuZoneDoubleCheckPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CuZoneDoubleCheckPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cuZoneDoubleCheckRank(candidates: readonly CuZoneDoubleCheckPolicyCandidate[]): readonly { readonly candidate: CuZoneDoubleCheckPolicyCandidate; readonly verdict: CuZoneDoubleCheckPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cuZoneDoubleCheckEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cuZoneDoubleCheckExplain(): string {
  return `Zone Double Check Policy: Two checks: intent and target.`;
}

export const cuZoneDoubleCheckMeta = { key: 'cu-zone-double-check', family: 'computeruse-policies-x', module: 'Zone Double Check Policy (ComputerUse)', version: 6 };
