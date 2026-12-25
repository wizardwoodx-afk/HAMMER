/** Communicator Role — profile key "spec-communicator". */
export interface SpecCommunicatorProfileSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly weights: Readonly<Record<string, number>>;
  readonly budget: number;
  readonly tone: 'tactful';
  readonly notes: readonly string[];
}

export const SpecCommunicatorProfile_SPEC: SpecCommunicatorProfileSpec = {
  key: 'spec-communicator',
  name: 'Communicator Role',
  description: "Handles asks and follow-ups with people.",
  weights: {
    'diplomacy': 2,
    'brevity': 1.5,
    'speed': 1.1,
  },
  budget: 6,
  tone: 'tactful' as const,
  notes: ["asks are drafts until approved"],
};

/** One scoreable item under this profile. */
export interface SpecCommunicatorProfileItem {
  readonly id: string;
  readonly metrics: Readonly<Record<string, number>>;
}

/** Weighted score (0..1). Missing metrics count as zero contribution. */
export function specCommunicatorScore(item: SpecCommunicatorProfileItem): number {
  let score = 0;
  let weightSum = 0;
  for (const [metric, weight] of Object.entries(SpecCommunicatorProfile_SPEC.weights)) {
    weightSum += Math.abs(weight);
    const value = item.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
  }
  if (weightSum <= 0) return 0;
  return Math.round(Math.max(0, Math.min(1, score / weightSum)) * 1000) / 1000;
}

/** Rank items best-first under this profile; stable tie-break by id. */
export function specCommunicatorRank(items: readonly SpecCommunicatorProfileItem[]): readonly { readonly id: string; readonly score: number }[] {
  return items
    .map((item) => ({ id: item.id, score: specCommunicatorScore(item) }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, SpecCommunicatorProfile_SPEC.budget);
}

/** Weight sanity: weights are finite and the vector is non-degenerate. */
export function specCommunicatorValidate(): readonly string[] {
  const issues: string[] = [];
  let sum = 0;
  for (const [k, v] of Object.entries(SpecCommunicatorProfile_SPEC.weights)) {
    if (!Number.isFinite(v)) issues.push(`weight ${k} is not finite`);
    sum += Math.abs(v);
  }
  if (sum <= 0) issues.push('weight vector is degenerate');
  if (SpecCommunicatorProfile_SPEC.budget < 1) issues.push('budget must be at least 1');
  return issues;
}

/** Describe the profile for UI pickers. */
export function specCommunicatorDescribe(): string {
  const drivers = Object.entries(SpecCommunicatorProfile_SPEC.weights)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 2)
    .map(([k, v]) => `${k} (${v > 0 ? '+' : ''}${v})`)
    .join(', ');
  return `Communicator Role: driven by ${drivers}; budget ${SpecCommunicatorProfile_SPEC.budget}; tone ${SpecCommunicatorProfile_SPEC.tone}`;
}

export const specCommunicatorMeta = { key: 'spec-communicator', family: 'agent-role-profiles', module: 'Communicator Role (Agents)', version: 6 };
