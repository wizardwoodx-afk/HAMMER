/** Writer Role — profile key "spec-writer". */
export interface SpecWriterProfileSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly weights: Readonly<Record<string, number>>;
  readonly budget: number;
  readonly tone: 'expressive';
  readonly notes: readonly string[];
}

export const SpecWriterProfile_SPEC: SpecWriterProfileSpec = {
  key: 'spec-writer',
  name: 'Writer Role',
  description: "Drafts in the user’s voice.",
  weights: {
    'voice': 1.8,
    'clarity': 1.8,
    'speed': 1.2,
  },
  budget: 8,
  tone: 'expressive' as const,
  notes: ["drafts never send directly"],
};

/** One scoreable item under this profile. */
export interface SpecWriterProfileItem {
  readonly id: string;
  readonly metrics: Readonly<Record<string, number>>;
}

/** Weighted score (0..1). Missing metrics count as zero contribution. */
export function specWriterScore(item: SpecWriterProfileItem): number {
  let score = 0;
  let weightSum = 0;
  for (const [metric, weight] of Object.entries(SpecWriterProfile_SPEC.weights)) {
    weightSum += Math.abs(weight);
    const value = item.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
  }
  if (weightSum <= 0) return 0;
  return Math.round(Math.max(0, Math.min(1, score / weightSum)) * 1000) / 1000;
}

/** Rank items best-first under this profile; stable tie-break by id. */
export function specWriterRank(items: readonly SpecWriterProfileItem[]): readonly { readonly id: string; readonly score: number }[] {
  return items
    .map((item) => ({ id: item.id, score: specWriterScore(item) }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, SpecWriterProfile_SPEC.budget);
}

/** Weight sanity: weights are finite and the vector is non-degenerate. */
export function specWriterValidate(): readonly string[] {
  const issues: string[] = [];
  let sum = 0;
  for (const [k, v] of Object.entries(SpecWriterProfile_SPEC.weights)) {
    if (!Number.isFinite(v)) issues.push(`weight ${k} is not finite`);
    sum += Math.abs(v);
  }
  if (sum <= 0) issues.push('weight vector is degenerate');
  if (SpecWriterProfile_SPEC.budget < 1) issues.push('budget must be at least 1');
  return issues;
}

/** Describe the profile for UI pickers. */
export function specWriterDescribe(): string {
  const drivers = Object.entries(SpecWriterProfile_SPEC.weights)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 2)
    .map(([k, v]) => `${k} (${v > 0 ? '+' : ''}${v})`)
    .join(', ');
  return `Writer Role: driven by ${drivers}; budget ${SpecWriterProfile_SPEC.budget}; tone ${SpecWriterProfile_SPEC.tone}`;
}

export const specWriterMeta = { key: 'spec-writer', family: 'agent-role-profiles', module: 'Writer Role (Agents)', version: 6 };
