/**
 * Dialog Caution Policy (ComputerUse)
 *
 * Dialog boxes get slower pacing and extra checks.
 *
 */

/** Dialog Caution Policy — policy key "cu-dialog-caution". */
export interface CuDialogCautionPolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CuDialogCautionPolicy_SPEC: CuDialogCautionPolicySpec = {
  key: 'cu-dialog-caution',
  name: 'Dialog Caution Policy',
  description: "Dialog boxes get slower pacing and extra checks.",
  allows: ['dialog'],
  denies: [],
  weights: {
    'caution': 1.7,
  },
  rationale: "Dialogs are where confirmations live.",
  notes: ["destructive dialogs need typed approval"],
};

/** A candidate evaluated by this policy. */
export interface CuDialogCautionPolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CuDialogCautionPolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cuDialogCautionEvaluate(candidate: CuDialogCautionPolicyCandidate): CuDialogCautionPolicyVerdict {
  const reasons: string[] = [];
  if (CuDialogCautionPolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cu-dialog-caution`] };
  }
  const deniedTag = candidate.tags.find((t) => CuDialogCautionPolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cu-dialog-caution`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CuDialogCautionPolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CuDialogCautionPolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CuDialogCautionPolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cuDialogCautionRank(candidates: readonly CuDialogCautionPolicyCandidate[]): readonly { readonly candidate: CuDialogCautionPolicyCandidate; readonly verdict: CuDialogCautionPolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cuDialogCautionEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cuDialogCautionExplain(): string {
  return `Dialog Caution Policy: Dialogs are where confirmations live.`;
}

export const cuDialogCautionMeta = { key: 'cu-dialog-caution', family: 'computeruse-policies-x', module: 'Dialog Caution Policy (ComputerUse)', version: 6 };
