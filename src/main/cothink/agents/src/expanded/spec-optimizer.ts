/** Optimizer Role — profile key "spec-optimizer". */
export interface SpecOptimizerProfileSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly weights: Readonly<Record<string, number>>;
  readonly budget: number;
  readonly tone: 'pragmatic';
  readonly notes: readonly string[];
}

export const SpecOptimizerProfile_SPEC: SpecOptimizerProfileSpec = {
  key: 'spec-optimizer',
  name: 'Optimizer Role',
  description: "Finds cheaper/faster paths to the same outcome.",
  weights: {
    'efficiency': 2,
    'risk': 1.3,
    'speed': 1,
  },
  budget: 5,
  tone: 'pragmatic' as const,
  notes: ["never trades correctness for speed"],
};

/** One scoreable item under this profile. */
export interface SpecOptimizerProfileItem {
  readonly id: string;
  readonly metrics: Readonly<Record<string, number>>;
}

/** Weighted score (0..1). Missing metrics count as zero contribution. */
export function specOptimizerScore(item: SpecOptimizerProfileItem): number {
  let score = 0;
  let weightSum = 0;
  for (const [metric, weight] of Object.entries(SpecOptimizerProfile_SPEC.weights)) {
    weightSum += Math.abs(weight);
    const value = item.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
  }
  if (weightSum <= 0) return 0;
  return Math.round(Math.max(0, Math.min(1, score / weightSum)) * 1000) / 1000;
}

/** Rank items best-first under this profile; stable tie-break by id. */
export function specOptimizerRank(items: readonly SpecOptimizerProfileItem[]): readonly { readonly id: string; readonly score: number }[] {
  return items
    .map((item) => ({ id: item.id, score: specOptimizerScore(item) }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, SpecOptimizerProfile_SPEC.budget);
}

/** Weight sanity: weights are finite and the vector is non-degenerate. */
export function specOptimizerValidate(): readonly string[] {
  const issues: string[] = [];
  let sum = 0;
  for (const [k, v] of Object.entries(SpecOptimizerProfile_SPEC.weights)) {
    if (!Number.isFinite(v)) issues.push(`weight ${k} is not finite`);
    sum += Math.abs(v);
  }
  if (sum <= 0) issues.push('weight vector is degenerate');
  if (SpecOptimizerProfile_SPEC.budget < 1) issues.push('budget must be at least 1');
  return issues;
}

/** Describe the profile for UI pickers. */
export function specOptimizerDescribe(): string {
  const drivers = Object.entries(SpecOptimizerProfile_SPEC.weights)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 2)
    .map(([k, v]) => `${k} (${v > 0 ? '+' : ''}${v})`)
    .join(', ');
  return `Optimizer Role: driven by ${drivers}; budget ${SpecOptimizerProfile_SPEC.budget}; tone ${SpecOptimizerProfile_SPEC.tone}`;
}

export const specOptimizerMeta = { key: 'spec-optimizer', family: 'agent-role-profiles', module: 'Optimizer Role (Agents)', version: 6 };
