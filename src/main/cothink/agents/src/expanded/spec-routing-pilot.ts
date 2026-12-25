/** Routing Pilot Role — profile key "spec-routing-pilot". */
export interface SpecRoutingPilotProfileSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly weights: Readonly<Record<string, number>>;
  readonly budget: number;
  readonly tone: 'watchful';
  readonly notes: readonly string[];
}

export const SpecRoutingPilotProfile_SPEC: SpecRoutingPilotProfileSpec = {
  key: 'spec-routing-pilot',
  name: 'Routing Pilot Role',
  description: "Routes and monitors device work.",
  weights: {
    'routing': 2,
    'vigilance': 1.6,
    'speed': 1.1,
  },
  budget: 5,
  tone: 'watchful' as const,
  notes: ["respects zones absolutely"],
};

/** One scoreable item under this profile. */
export interface SpecRoutingPilotProfileItem {
  readonly id: string;
  readonly metrics: Readonly<Record<string, number>>;
}

/** Weighted score (0..1). Missing metrics count as zero contribution. */
export function specRoutingPilotScore(item: SpecRoutingPilotProfileItem): number {
  let score = 0;
  let weightSum = 0;
  for (const [metric, weight] of Object.entries(SpecRoutingPilotProfile_SPEC.weights)) {
    weightSum += Math.abs(weight);
    const value = item.metrics[metric];
    if (value === undefined) continue;
    score += value * weight;
  }
  if (weightSum <= 0) return 0;
  return Math.round(Math.max(0, Math.min(1, score / weightSum)) * 1000) / 1000;
}

/** Rank items best-first under this profile; stable tie-break by id. */
export function specRoutingPilotRank(items: readonly SpecRoutingPilotProfileItem[]): readonly { readonly id: string; readonly score: number }[] {
  return items
    .map((item) => ({ id: item.id, score: specRoutingPilotScore(item) }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, SpecRoutingPilotProfile_SPEC.budget);
}

/** Weight sanity: weights are finite and the vector is non-degenerate. */
export function specRoutingPilotValidate(): readonly string[] {
  const issues: string[] = [];
  let sum = 0;
  for (const [k, v] of Object.entries(SpecRoutingPilotProfile_SPEC.weights)) {
    if (!Number.isFinite(v)) issues.push(`weight ${k} is not finite`);
    sum += Math.abs(v);
  }
  if (sum <= 0) issues.push('weight vector is degenerate');
  if (SpecRoutingPilotProfile_SPEC.budget < 1) issues.push('budget must be at least 1');
  return issues;
}

/** Describe the profile for UI pickers. */
export function specRoutingPilotDescribe(): string {
  const drivers = Object.entries(SpecRoutingPilotProfile_SPEC.weights)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 2)
    .map(([k, v]) => `${k} (${v > 0 ? '+' : ''}${v})`)
    .join(', ');
  return `Routing Pilot Role: driven by ${drivers}; budget ${SpecRoutingPilotProfile_SPEC.budget}; tone ${SpecRoutingPilotProfile_SPEC.tone}`;
}

export const specRoutingPilotMeta = { key: 'spec-routing-pilot', family: 'agent-role-profiles', module: 'Routing Pilot Role (Agents)', version: 6 };
