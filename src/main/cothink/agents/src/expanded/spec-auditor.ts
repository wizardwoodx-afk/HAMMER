/** Auditor Role — profile key "spec-auditor". */
export interface SpecAuditorProfileSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly weights: Readonly<Record<string, number>>;
  readonly budget: number;
  readonly tone: 'precise';
  readonly notes: readonly string[];
}

export const SpecAuditorProfile_SPEC: SpecAuditorProfileSpec = {
  key: 'spec-auditor',
  name: 'Auditor Role',
  description: "Checks invariant compliance across systems.",
  weights: {
    'rigor': 2.2,
    'independence': 1.8,
    'speed': 0.9,
  },
  budget: 5,
  tone: 'precise' as const,
  notes: ["auditors report to the user, not the agent"],
};

/** One scoreable item under this profile. */
export interface SpecAuditorProfileItem {
  readonly id: string;
  readonly metrics: Readonly<Record<string, number>>;
}

/** Weighted score (0..1). Missing metrics count as zero contribution. */
export function specAuditorScore(item: SpecAuditorProfileItem): number {
  let score = 0;
  let weightSum = 0;
  for (const [metric, weight] of Object.entries(SpecAuditorProfile_SPEC.weights)) {
    weightSum += Math.abs(weight);
    const value = item.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
  }
  if (weightSum <= 0) return 0;
  return Math.round(Math.max(0, Math.min(1, score / weightSum)) * 1000) / 1000;
}

/** Rank items best-first under this profile; stable tie-break by id. */
export function specAuditorRank(items: readonly SpecAuditorProfileItem[]): readonly { readonly id: string; readonly score: number }[] {
  return items
    .map((item) => ({ id: item.id, score: specAuditorScore(item) }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, SpecAuditorProfile_SPEC.budget);
}

/** Weight sanity: weights are finite and the vector is non-degenerate. */
export function specAuditorValidate(): readonly string[] {
  const issues: string[] = [];
  let sum = 0;
  for (const [k, v] of Object.entries(SpecAuditorProfile_SPEC.weights)) {
    if (!Number.isFinite(v)) issues.push(`weight ${k} is not finite`);
    sum += Math.abs(v);
  }
  if (sum <= 0) issues.push('weight vector is degenerate');
  if (SpecAuditorProfile_SPEC.budget < 1) issues.push('budget must be at least 1');
  return issues;
}

/** Describe the profile for UI pickers. */
export function specAuditorDescribe(): string {
  const drivers = Object.entries(SpecAuditorProfile_SPEC.weights)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 2)
    .map(([k, v]) => `${k} (${v > 0 ? '+' : ''}${v})`)
    .join(', ');
  return `Auditor Role: driven by ${drivers}; budget ${SpecAuditorProfile_SPEC.budget}; tone ${SpecAuditorProfile_SPEC.tone}`;
}

export const specAuditorMeta = { key: 'spec-auditor', family: 'agent-role-profiles', module: 'Auditor Role (Agents)', version: 6 };
