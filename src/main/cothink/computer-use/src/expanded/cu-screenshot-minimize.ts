/**
 * Screenshot Minimize Policy (ComputerUse)
 *
 * Screenshots only when needed, zone-masked.
 *
 */

/** Screenshot Minimize Policy — policy key "cu-screenshot-minimize". */
export interface CuScreenshotMinimizePolicySpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly allows: readonly string[];
  readonly denies: readonly string[];
  readonly weights: Readonly<Record<string, number>>;
  readonly rationale: string;
  readonly notes: readonly string[];
}

export const CuScreenshotMinimizePolicy_SPEC: CuScreenshotMinimizePolicySpec = {
  key: 'cu-screenshot-minimize',
  name: 'Screenshot Minimize Policy',
  description: "Screenshots only when needed, zone-masked.",
  allows: ['needed'],
  denies: ['gratuitous'],
  weights: {
    'privacy': 1.8,
  },
  rationale: "Every screenshot is sensitive data.",
  notes: ["masks apply before storage"],
};

/** A candidate evaluated by this policy. */
export interface CuScreenshotMinimizePolicyCandidate {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly metrics: Readonly<Record<string, number>>;
}

/** Policy verdict for one candidate. */
export interface CuScreenshotMinimizePolicyVerdict {
  readonly allowed: boolean;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Evaluate one candidate: allow/deny + weighted score. */
export function cuScreenshotMinimizeEvaluate(candidate: CuScreenshotMinimizePolicyCandidate): CuScreenshotMinimizePolicyVerdict {
  const reasons: string[] = [];
  if (CuScreenshotMinimizePolicy_SPEC.denies.includes(candidate.kind)) {
    return { allowed: false, score: 0, reasons: [`kind "${candidate.kind}" is denied by cu-screenshot-minimize`] };
  }
  const deniedTag = candidate.tags.find((t) => CuScreenshotMinimizePolicy_SPEC.denies.includes(t));
  if (deniedTag) {
    return { allowed: false, score: 0, reasons: [`tag "${deniedTag}" is denied by cu-screenshot-minimize`] };
  }
  let score = 0;
  let weightUsed = 0;
  for (const [metric, weight] of Object.entries(CuScreenshotMinimizePolicy_SPEC.weights)) {
    const value = candidate.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
    weightUsed += Math.abs(weight);
  }
  const normalized = weightUsed > 0 ? Math.max(0, Math.min(1, score / weightUsed)) : 0;
  if (CuScreenshotMinimizePolicy_SPEC.allows.includes(candidate.kind)) reasons.push(`kind "${candidate.kind}" explicitly allowed`);
  const tagOverlap = candidate.tags.filter((t) => CuScreenshotMinimizePolicy_SPEC.allows.includes(t));
  if (tagOverlap.length > 0) reasons.push(`tag affinity: ${tagOverlap.join(', ')}`);
  if (normalized >= 0.6) reasons.push('weighted score clears the 0.6 gate');
  return { allowed: normalized >= 0.25, score: Math.round(normalized * 1000) / 1000, reasons };
}

/** Rank candidates best-first; stable tie-break on id. */
export function cuScreenshotMinimizeRank(candidates: readonly CuScreenshotMinimizePolicyCandidate[]): readonly { readonly candidate: CuScreenshotMinimizePolicyCandidate; readonly verdict: CuScreenshotMinimizePolicyVerdict }[] {
  return candidates
    .map((candidate) => ({ candidate, verdict: cuScreenshotMinimizeEvaluate(candidate) }))
    .sort((a, b) => b.verdict.score - a.verdict.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** Human-readable policy explanation. */
export function cuScreenshotMinimizeExplain(): string {
  return `Screenshot Minimize Policy: Every screenshot is sensitive data.`;
}

export const cuScreenshotMinimizeMeta = { key: 'cu-screenshot-minimize', family: 'computeruse-policies-x', module: 'Screenshot Minimize Policy (ComputerUse)', version: 6 };
