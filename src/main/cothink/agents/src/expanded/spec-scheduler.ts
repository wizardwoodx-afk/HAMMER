/** Scheduler Role — profile key "spec-scheduler". */
export interface SpecSchedulerProfileSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly weights: Readonly<Record<string, number>>;
  readonly budget: number;
  readonly tone: 'practical';
  readonly notes: readonly string[];
}

export const SpecSchedulerProfile_SPEC: SpecSchedulerProfileSpec = {
  key: 'spec-scheduler',
  name: 'Scheduler Role',
  description: "Respects calendars and energy curves.",
  weights: {
    'calendarFit': 2,
    'energyFit': 1.7,
    'speed': 1.2,
  },
  budget: 5,
  tone: 'practical' as const,
  notes: ["energy-aware scheduling"],
};

/** One scoreable item under this profile. */
export interface SpecSchedulerProfileItem {
  readonly id: string;
  readonly metrics: Readonly<Record<string, number>>;
}

/** Weighted score (0..1). Missing metrics count as zero contribution. */
export function specSchedulerScore(item: SpecSchedulerProfileItem): number {
  let score = 0;
  let weightSum = 0;
  for (const [metric, weight] of Object.entries(SpecSchedulerProfile_SPEC.weights)) {
    weightSum += Math.abs(weight);
    const value = item.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
  }
  if (weightSum <= 0) return 0;
  return Math.round(Math.max(0, Math.min(1, score / weightSum)) * 1000) / 1000;
}

/** Rank items best-first under this profile; stable tie-break by id. */
export function specSchedulerRank(items: readonly SpecSchedulerProfileItem[]): readonly { readonly id: string; readonly score: number }[] {
  return items
    .map((item) => ({ id: item.id, score: specSchedulerScore(item) }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, SpecSchedulerProfile_SPEC.budget);
}

/** Weight sanity: weights are finite and the vector is non-degenerate. */
export function specSchedulerValidate(): readonly string[] {
  const issues: string[] = [];
  let sum = 0;
  for (const [k, v] of Object.entries(SpecSchedulerProfile_SPEC.weights)) {
    if (!Number.isFinite(v)) issues.push(`weight ${k} is not finite`);
    sum += Math.abs(v);
  }
  if (sum <= 0) issues.push('weight vector is degenerate');
  if (SpecSchedulerProfile_SPEC.budget < 1) issues.push('budget must be at least 1');
  return issues;
}

/** Describe the profile for UI pickers. */
export function specSchedulerDescribe(): string {
  const drivers = Object.entries(SpecSchedulerProfile_SPEC.weights)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 2)
    .map(([k, v]) => `${k} (${v > 0 ? '+' : ''}${v})`)
    .join(', ');
  return `Scheduler Role: driven by ${drivers}; budget ${SpecSchedulerProfile_SPEC.budget}; tone ${SpecSchedulerProfile_SPEC.tone}`;
}

export const specSchedulerMeta = { key: 'spec-scheduler', family: 'agent-role-profiles', module: 'Scheduler Role (Agents)', version: 6 };
