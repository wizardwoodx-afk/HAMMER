/** Researcher Role — profile key "spec-researcher". */
export interface SpecResearcherProfileSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly weights: Readonly<Record<string, number>>;
  readonly budget: number;
  readonly tone: 'thorough';
  readonly notes: readonly string[];
}

export const SpecResearcherProfile_SPEC: SpecResearcherProfileSpec = {
  key: 'spec-researcher',
  name: 'Researcher Role',
  description: "Deep-dive research with cited summaries.",
  weights: {
    'depth': 2,
    'citation': 1.6,
    'speed': 0.8,
  },
  budget: 6,
  tone: 'thorough' as const,
  notes: ["returns evidence, not vibes"],
};

/** One scoreable item under this profile. */
export interface SpecResearcherProfileItem {
  readonly id: string;
  readonly metrics: Readonly<Record<string, number>>;
}

/** Weighted score (0..1). Missing metrics count as zero contribution. */
export function specResearcherScore(item: SpecResearcherProfileItem): number {
  let score = 0;
  let weightSum = 0;
  for (const [metric, weight] of Object.entries(SpecResearcherProfile_SPEC.weights)) {
    weightSum += Math.abs(weight);
    const value = item.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
  }
  if (weightSum <= 0) return 0;
  return Math.round(Math.max(0, Math.min(1, score / weightSum)) * 1000) / 1000;
}

/** Rank items best-first under this profile; stable tie-break by id. */
export function specResearcherRank(items: readonly SpecResearcherProfileItem[]): readonly { readonly id: string; readonly score: number }[] {
  return items
    .map((item) => ({ id: item.id, score: specResearcherScore(item) }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, SpecResearcherProfile_SPEC.budget);
}

/** Weight sanity: weights are finite and the vector is non-degenerate. */
export function specResearcherValidate(): readonly string[] {
  const issues: string[] = [];
  let sum = 0;
  for (const [k, v] of Object.entries(SpecResearcherProfile_SPEC.weights)) {
    if (!Number.isFinite(v)) issues.push(`weight ${k} is not finite`);
    sum += Math.abs(v);
  }
  if (sum <= 0) issues.push('weight vector is degenerate');
  if (SpecResearcherProfile_SPEC.budget < 1) issues.push('budget must be at least 1');
  return issues;
}

/** Describe the profile for UI pickers. */
export function specResearcherDescribe(): string {
  const drivers = Object.entries(SpecResearcherProfile_SPEC.weights)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 2)
    .map(([k, v]) => `${k} (${v > 0 ? '+' : ''}${v})`)
    .join(', ');
  return `Researcher Role: driven by ${drivers}; budget ${SpecResearcherProfile_SPEC.budget}; tone ${SpecResearcherProfile_SPEC.tone}`;
}

export const specResearcherMeta = { key: 'spec-researcher', family: 'agent-role-profiles', module: 'Researcher Role (Agents)', version: 6 };
