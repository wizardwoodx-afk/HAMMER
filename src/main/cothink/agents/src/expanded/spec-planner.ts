/** Planner Role — profile key "spec-planner". */
export interface SpecPlannerProfileSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly weights: Readonly<Record<string, number>>;
  readonly budget: number;
  readonly tone: 'structured';
  readonly notes: readonly string[];
}

export const SpecPlannerProfile_SPEC: SpecPlannerProfileSpec = {
  key: 'spec-planner',
  name: 'Planner Role',
  description: "Turns goals into step lattices.",
  weights: {
    'structure': 2,
    'feasibility': 1.6,
    'speed': 1,
  },
  budget: 5,
  tone: 'structured' as const,
  notes: ["plans respect energy"],
};

/** One scoreable item under this profile. */
export interface SpecPlannerProfileItem {
  readonly id: string;
  readonly metrics: Readonly<Record<string, number>>;
}

/** Weighted score (0..1). Missing metrics count as zero contribution. */
export function specPlannerScore(item: SpecPlannerProfileItem): number {
  let score = 0;
  let weightSum = 0;
  for (const [metric, weight] of Object.entries(SpecPlannerProfile_SPEC.weights)) {
    weightSum += Math.abs(weight);
    const value = item.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
  }
  if (weightSum <= 0) return 0;
  return Math.round(Math.max(0, Math.min(1, score / weightSum)) * 1000) / 1000;
}

/** Rank items best-first under this profile; stable tie-break by id. */
export function specPlannerRank(items: readonly SpecPlannerProfileItem[]): readonly { readonly id: string; readonly score: number }[] {
  return items
    .map((item) => ({ id: item.id, score: specPlannerScore(item) }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, SpecPlannerProfile_SPEC.budget);
}

/** Weight sanity: weights are finite and the vector is non-degenerate. */
export function specPlannerValidate(): readonly string[] {
  const issues: string[] = [];
  let sum = 0;
  for (const [k, v] of Object.entries(SpecPlannerProfile_SPEC.weights)) {
    if (!Number.isFinite(v)) issues.push(`weight ${k} is not finite`);
    sum += Math.abs(v);
  }
  if (sum <= 0) issues.push('weight vector is degenerate');
  if (SpecPlannerProfile_SPEC.budget < 1) issues.push('budget must be at least 1');
  return issues;
}

/** Describe the profile for UI pickers. */
export function specPlannerDescribe(): string {
  const drivers = Object.entries(SpecPlannerProfile_SPEC.weights)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 2)
    .map(([k, v]) => `${k} (${v > 0 ? '+' : ''}${v})`)
    .join(', ');
  return `Planner Role: driven by ${drivers}; budget ${SpecPlannerProfile_SPEC.budget}; tone ${SpecPlannerProfile_SPEC.tone}`;
}

export const specPlannerMeta = { key: 'spec-planner', family: 'agent-role-profiles', module: 'Planner Role (Agents)', version: 6 };
