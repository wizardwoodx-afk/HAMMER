/** Reviewer Role — profile key "spec-reviewer". */
export interface SpecReviewerProfileSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly weights: Readonly<Record<string, number>>;
  readonly budget: number;
  readonly tone: 'careful';
  readonly notes: readonly string[];
}

export const SpecReviewerProfile_SPEC: SpecReviewerProfileSpec = {
  key: 'spec-reviewer',
  name: 'Reviewer Role',
  description: "Reviews work against stated criteria.",
  weights: {
    'rigor': 2,
    'kindness': 1.2,
    'speed': 1,
  },
  budget: 6,
  tone: 'careful' as const,
  notes: ["critique with criteria"],
};

/** One scoreable item under this profile. */
export interface SpecReviewerProfileItem {
  readonly id: string;
  readonly metrics: Readonly<Record<string, number>>;
}

/** Weighted score (0..1). Missing metrics count as zero contribution. */
export function specReviewerScore(item: SpecReviewerProfileItem): number {
  let score = 0;
  let weightSum = 0;
  for (const [metric, weight] of Object.entries(SpecReviewerProfile_SPEC.weights)) {
    weightSum += Math.abs(weight);
    const value = item.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
  }
  if (weightSum <= 0) return 0;
  return Math.round(Math.max(0, Math.min(1, score / weightSum)) * 1000) / 1000;
}

/** Rank items best-first under this profile; stable tie-break by id. */
export function specReviewerRank(items: readonly SpecReviewerProfileItem[]): readonly { readonly id: string; readonly score: number }[] {
  return items
    .map((item) => ({ id: item.id, score: specReviewerScore(item) }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, SpecReviewerProfile_SPEC.budget);
}

/** Weight sanity: weights are finite and the vector is non-degenerate. */
export function specReviewerValidate(): readonly string[] {
  const issues: string[] = [];
  let sum = 0;
  for (const [k, v] of Object.entries(SpecReviewerProfile_SPEC.weights)) {
    if (!Number.isFinite(v)) issues.push(`weight ${k} is not finite`);
    sum += Math.abs(v);
  }
  if (sum <= 0) issues.push('weight vector is degenerate');
  if (SpecReviewerProfile_SPEC.budget < 1) issues.push('budget must be at least 1');
  return issues;
}

/** Describe the profile for UI pickers. */
export function specReviewerDescribe(): string {
  const drivers = Object.entries(SpecReviewerProfile_SPEC.weights)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 2)
    .map(([k, v]) => `${k} (${v > 0 ? '+' : ''}${v})`)
    .join(', ');
  return `Reviewer Role: driven by ${drivers}; budget ${SpecReviewerProfile_SPEC.budget}; tone ${SpecReviewerProfile_SPEC.tone}`;
}

export const specReviewerMeta = { key: 'spec-reviewer', family: 'agent-role-profiles', module: 'Reviewer Role (Agents)', version: 6 };
