import type { HorizonScaleValue, MilestoneLadder, RunwayItem, RunwayPlan, RunwayStrategySpec } from '../types';

/** Constraint bundle every runway planner plans against. */
export interface PromiseMinimumConstraints {
  readonly now: number;
  readonly horizonEnd: number;
  readonly dailySpoons: number;
  readonly meetingLoadMinutes: number;
}

/** The scales this strategy serves. */
export const promiseMinimumScales: readonly HorizonScaleValue[] = ["week"];

/** Promise Minimum: Commits only to the minimum set that survives a bad week, then treats the rest as bonus. */
export const promiseMinimumStrategy: RunwayStrategySpec = {
  id: "promise-minimum",
  name: "Promise Minimum",
  description: "Commits only to the minimum set that survives a bad week, then treats the rest as bonus.",
  scales: promiseMinimumScales,
};

/** The ordering rule, in prose, as shown to the user. */
export const promiseMinimumOrderingRule: string = "Order by due date ascending; commit capacity to the front of the order until sixty percent is spent, and mark the remainder as bonus.";

/** How this strategy typically fails, in prose. */
export const promiseMinimumFailureMode: string = "The bonus pile grows until it is a shadow backlog; cap it or fold it back into the horizon.";

/** Usage note. */
export const promiseMinimumNote: string = "Overpromising is a tax on future trust; promise the minimum and surprise upward.";

/** Pure ordering for this strategy: Order by due date ascending; commit capacity to the front of the order until sixty percent is spent, and mark the remainder as bonus. */
export function promiseMinimumOrder(items: readonly RunwayItem[]): readonly RunwayItem[] {
  return [...items].sort((a, b) => {
    const da = a.dueAt ?? Number.MAX_SAFE_INTEGER;
    const db = b.dueAt ?? Number.MAX_SAFE_INTEGER;
    if (da !== db) return da - db;
    return a.spoonCost - b.spoonCost; // the promised minimum is the front of this order
  });
}

/** 0..1 fit between the plan load and the energy actually available. */
export function promiseMinimumEnergyFit(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints): number {
  const horizonMs = Math.max(86_400_000, constraints.horizonEnd - constraints.now);
  const capacity = constraints.dailySpoons * (horizonMs / 86_400_000);
  const load = items.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  if (load <= 0) return 1;
  const meetingDrag = (constraints.meetingLoadMinutes / 45) * 0.25;
  const reserve = capacity * 0.4; // only the promised minimum may claim capacity
  const effective = Math.max(1, capacity - reserve - meetingDrag);
  const ratio = load / effective;
  if (ratio <= 0.6) return Math.round((1 - ratio * 0.15) * 100) / 100;
  if (ratio <= 1) return Math.round((0.91 - (ratio - 0.6) * 0.5) * 100) / 100;
  return Math.max(0, Math.round((0.71 - (ratio - 1) * 0.6) * 100) / 100);
}

/** Planning-time warnings: overload, overdue, unmet dependencies, horizon overflow. */
export function promiseMinimumWarnings(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints): readonly string[] {
  const warnings: string[] = [];
  const horizonMs = Math.max(0, constraints.horizonEnd - constraints.now);
  const capacity = constraints.dailySpoons * Math.max(1, horizonMs / 86_400_000);
  const load = items.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  if (load > capacity) warnings.push('Load ' + load.toFixed(1) + ' spoons exceeds the ' + capacity.toFixed(1) + '-spoon horizon; something must move out.');
  for (const item of items) {
    if (item.dueAt !== null && item.dueAt < constraints.now && item.progress < 1) warnings.push(item.title + ' is overdue; it plans first or gets renegotiated.');
    if (item.dueAt !== null && item.dueAt > constraints.horizonEnd) warnings.push(item.title + ' lands after the horizon end and will roll over.');
  }
  const byId = new Map(items.map((item) => [item.id, item] as const));
  for (const item of items) {
    for (const dep of item.dependsOn) {
      const upstream = byId.get(dep);
      if (!upstream || upstream.progress < 1) warnings.push(item.title + ' waits on ' + (upstream ? upstream.title : dep) + ', which is not complete.');
    }
  }
  if (constraints.meetingLoadMinutes > 240) warnings.push('Meeting load of ' + String(constraints.meetingLoadMinutes) + ' min crowds the horizon; plan light.');
  const promised = Math.min(items.length, Math.ceil(items.length * 0.6));
  const bonus = items.length - promised;
  if (bonus > 0) warnings.push(String(bonus) + " item(s) ride as bonus; only the promised minimum is committed.");
  return warnings;
}

export function promiseMinimumLadder(items: readonly RunwayItem[], now: number): MilestoneLadder | null {
  if (items.length < 2) return null;
  const half = Math.floor(items.length / 2);
  const firstHalf = items.slice(0, half);
  const secondHalf = items.slice(half);
  const rungs = [
    {
      id: "promise-minimum" + '-rung-1',
      title: "Halfway checkpoint",
      targetAt: now + 3 * 86_400_000,
      itemIds: firstHalf.map((item) => item.id),
      complete: firstHalf.length > 0 && firstHalf.every((item) => item.progress >= 1),
    },
    {
      id: "promise-minimum" + '-rung-2',
      title: "Horizon complete",
      targetAt: now + 7 * 86_400_000,
      itemIds: secondHalf.map((item) => item.id),
      complete: secondHalf.length > 0 && secondHalf.every((item) => item.progress >= 1),
    },
  ];
  const completion = rungs.filter((rung) => rung.complete).length / Math.max(1, rungs.length);
  return {
    id: "promise-minimum" + '-ladder-' + String(now),
    templateId: "promise-minimum",
    title: "Checkpoint spine" + ' over ' + String(items.length) + ' items',
    rungs,
    completion,
  };
}

/** Full plan for this strategy over the given items and constraints. */
export function promiseMinimumPlan(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints, now: number): RunwayPlan {
  const orderedItems = promiseMinimumOrder(items);
  const energyFit = promiseMinimumEnergyFit(items, constraints);
  const warnings = promiseMinimumWarnings(items, constraints);
  const ladder = promiseMinimumLadder(orderedItems, now);
  return {
    id: "promise-minimum" + '-plan-' + String(now),
    scale: "week",
    at: now,
    strategyId: "promise-minimum",
    orderedItems,
    ladder,
    energyFit,
    warnings,
    rationale: "Promise-bounded order — " + promiseMinimumOrderingRule,
  };
}

/** Spread ordered items across days, respecting the daily spoon budget. */
export function promiseMinimumDayBuckets(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints): readonly RunwayItem[][] {
  const days = Math.max(1, Math.round((constraints.horizonEnd - constraints.now) / 86_400_000));
  const buckets: RunwayItem[][] = [];
  for (let i = 0; i < days; i++) buckets.push([]);
  const loads = new Array<number>(days).fill(0);
  const bonus: RunwayItem[] = [];
  let committed = 0;
  let dayCursor = 0;
  for (const item of promiseMinimumOrder(items)) {
    const remaining = item.spoonCost * (1 - item.progress);
    let placed = false;
    const promisedCap = Math.max(1, constraints.dailySpoons * 0.6 * days);
    if (committed + remaining <= promisedCap) {
      buckets[dayCursor].push(item);
      loads[dayCursor] += remaining;
      committed += remaining;
      if (loads[dayCursor] >= constraints.dailySpoons && dayCursor < days - 1) dayCursor++;
      placed = true;
    }
    if (!placed) bonus.push(item); // the promised minimum stops; the rest is bonus
  }
  if (bonus.length > 0) buckets.push(bonus); // the trailing bonus bucket is visible, not hidden
  return buckets;
}

/** Items that will not finish inside the horizon and must roll over honestly. */
export function promiseMinimumRollover(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints): readonly RunwayItem[] {
  const capacity = constraints.dailySpoons * Math.max(1, (constraints.horizonEnd - constraints.now) / 86_400_000);
  const kept: RunwayItem[] = [];
  let spent = 0;
  for (const item of promiseMinimumOrder(items)) {
    const cost = item.spoonCost * (1 - item.progress);
    if (spent + cost <= capacity || spent === 0) { spent += cost; continue; }
    kept.push(item);
  }
  return kept;
}

/** One-line brief for a runway item, as the plan renders it. */
export function promiseMinimumItemBrief(item: RunwayItem, now: number): string {
  const due = item.dueAt === null ? 'no due date' : 'due ' + new Date(item.dueAt).toISOString().slice(0, 10);
  const spoons = item.spoonCost.toFixed(1) + ' spoons';
  const left = Math.round((1 - item.progress) * 100) + '% left';
  const late = item.dueAt !== null && item.dueAt < now && item.progress < 1 ? ' (overdue)' : '';
  return item.title + ' — ' + due + ', ' + spoons + ', ' + left + late;
}

/** Prose summary of a finished plan. */
export function promiseMinimumDescribe(plan: RunwayPlan): string {
  const lines: string[] = [];
  lines.push('Plan ' + plan.id + ' orders ' + String(plan.orderedItems.length) + ' items at the ' + plan.scale + ' scale.');
  if (plan.ladder) lines.push('Ladder ' + plan.ladder.title + ': ' + String(plan.ladder.rungs.length) + ' rungs, ' + Math.round(plan.ladder.completion * 100) + '% complete.');
  if (plan.warnings.length > 0) lines.push('Warnings: ' + plan.warnings.slice(0, 3).join(' '));
  lines.push('Energy fit ' + Math.round(plan.energyFit * 100) + '%. ' + plan.rationale);
  return lines.join('\n');
}

/** Composite risk score, 0..1, for running this horizon as planned. */
export function promiseMinimumRiskScore(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints): number {
  const load = items.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  const horizonMs = Math.max(86_400_000, constraints.horizonEnd - constraints.now);
  const capacity = constraints.dailySpoons * (horizonMs / 86_400_000);
  const overloadRisk = capacity > 0 ? Math.min(1, load / (capacity * 1.5)) : 1;
  const overdue = items.filter((item) => item.dueAt !== null && item.dueAt < constraints.now && item.progress < 1).length;
  const overdueRisk = Math.min(1, overdue / 3);
  const heavyShare = items.length === 0 ? 0 : items.filter((item) => item.spoonCost >= 6 && item.progress < 1).length / items.length;
  const heavyRisk = Math.min(1, heavyShare * 1.5);
  const blended = overloadRisk * 0.5 + overdueRisk * 0.3 + heavyRisk * 0.2;
  return Math.round(Math.min(1, Math.max(0, blended)) * 100) / 100;
}

/** Slack between the load and the horizon capacity, with a verdict. */
export function promiseMinimumSlack(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints): { slack: number; ratio: number; verdict: string } {
  const load = items.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  const horizonMs = Math.max(0, constraints.horizonEnd - constraints.now);
  const capacity = constraints.dailySpoons * Math.max(1, horizonMs / 86_400_000);
  const slack = capacity - load;
  const ratio = capacity > 0 ? load / capacity : 1;
  const verdict = ratio > 1 ? 'over capacity: something must move out' : ratio > 0.85 ? 'tight: buffers are already spent' : ratio > 0.6 ? 'loaded but workable' : 'room to promise more';
  return { slack: Math.round(slack * 10) / 10, ratio: Math.round(ratio * 100) / 100, verdict };
}

/** Required completion velocity in spoons per day to finish inside the horizon. */
export function promiseMinimumVelocity(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints): number {
  const days = Math.max(1, (constraints.horizonEnd - constraints.now) / 86_400_000);
  const load = items.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  return Math.round((load / days) * 100) / 100;
}

/** Remaining spoon load per day across the horizon, packed in strategy order. */
export function promiseMinimumLoadCurve(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints): readonly number[] {
  const days = Math.max(1, Math.round((constraints.horizonEnd - constraints.now) / 86_400_000));
  const curve = new Array<number>(days).fill(0);
  let cursor = 0;
  for (const item of promiseMinimumOrder(items)) {
    let remaining = item.spoonCost * (1 - item.progress);
    while (remaining > 0.001 && cursor < days) {
      const room = Math.max(0, constraints.dailySpoons - curve[cursor]);
      if (room <= 0) { cursor++; continue; }
      const applied = Math.min(room, remaining);
      curve[cursor] = Math.round((curve[cursor] + applied) * 100) / 100;
      remaining -= applied;
      if (applied === room) cursor++;
    }
  }
  return curve;
}

/** Cumulative remaining spoons by order position: the climb this strategy asks for. */
export function promiseMinimumMomentumCurve(items: readonly RunwayItem[]): readonly number[] {
  const curve: number[] = [];
  let total = 0;
  for (const item of promiseMinimumOrder(items)) {
    total += item.spoonCost * (1 - item.progress);
    curve.push(Math.round(total * 100) / 100);
  }
  return curve;
}

/** The heaviest open item, or null when the horizon is clear. */
export function promiseMinimumTopHeavy(items: readonly RunwayItem[]): RunwayItem | null {
  let best: RunwayItem | null = null;
  for (const item of items) {
    if (item.progress >= 1) continue;
    if (best === null || item.spoonCost * (1 - item.progress) > best.spoonCost * (1 - best.progress)) best = item;
  }
  return best;
}

/** The first items in strategy order that fit a spoon cap: the focus set. */
export function promiseMinimumFocusSet(items: readonly RunwayItem[], spoonCap: number): readonly RunwayItem[] {
  const focus: RunwayItem[] = [];
  let spent = 0;
  for (const item of promiseMinimumOrder(items)) {
    const cost = item.spoonCost * (1 - item.progress);
    if (spent + cost > spoonCap) continue;
    focus.push(item);
    spent += cost;
  }
  return focus;
}

/** The heaviest open item split into two honest halves, when it dominates the horizon. */
export function promiseMinimumSplitHeaviest(items: readonly RunwayItem[]): readonly RunwayItem[] {
  const heaviest = promiseMinimumTopHeavy(items);
  if (heaviest === null || heaviest.spoonCost < 6) return items;
  const halfCost = Math.round((heaviest.spoonCost / 2) * 10) / 10;
  const firstHalf: RunwayItem = { ...heaviest, id: heaviest.id + '-a', title: heaviest.title + ' (first half)', spoonCost: halfCost };
  const secondHalf: RunwayItem = { ...heaviest, id: heaviest.id + '-b', title: heaviest.title + ' (second half)', spoonCost: heaviest.spoonCost - halfCost, dependsOn: [heaviest.id + '-a'], progress: 0 };
  const rest = items.filter((item) => item.id !== heaviest.id);
  return [firstHalf, secondHalf, ...rest];
}

/** Plan health check: does the plan survive its own warnings? */
export function promiseMinimumHealthCheck(plan: RunwayPlan): { verdict: 'sound' | 'strained' | 'overloaded'; issues: readonly string[] } {
  const issues: string[] = [];
  if (plan.warnings.length >= 3) issues.push(String(plan.warnings.length) + ' warnings ride on this plan');
  if (plan.energyFit < 0.6) issues.push('energy fit is ' + Math.round(plan.energyFit * 100) + '%');
  if (plan.ladder !== null && plan.ladder.completion === 0 && plan.ladder.rungs.length > 0) issues.push('no rung of the ladder has started');
  const verdict = issues.length >= 2 ? 'overloaded' : issues.length === 1 ? 'strained' : 'sound';
  return { verdict, issues };
}

/** Prose contrast between this plan and another strategy’s plan. */
export function promiseMinimumContrast(plan: RunwayPlan, other: RunwayPlan): string {
  const head = plan.orderedItems[0];
  const otherHead = other.orderedItems[0];
  const lines: string[] = [];
  if (head && otherHead && head.id !== otherHead.id) {
    lines.push('This strategy opens with ' + head.title + '; ' + other.strategyId + ' opens with ' + otherHead.title + '.');
  } else if (head && otherHead) {
    lines.push('Both strategies open with ' + head.title + '; the difference is in what follows.');
  } else {
    lines.push('The two plans cannot be contrasted on their heads; compare the item counts instead.');
  }
  lines.push('Energy fit: this plan ' + Math.round(plan.energyFit * 100) + '% vs ' + other.strategyId + ' at ' + Math.round(other.energyFit * 100) + '%.');
  lines.push('Warnings: ' + String(plan.warnings.length) + ' vs ' + String(other.warnings.length) + '.');
  return lines.join(' ');
}

/** Full prose report for a finished plan: order, ladder, warnings, verdict. */
export function promiseMinimumReport(plan: RunwayPlan): string {
  const lines: string[] = [];
  lines.push('Strategy: ' + plan.strategyId + '.');
  lines.push('Order:');
  plan.orderedItems.slice(0, 5).forEach((item, index) => {
    lines.push('  ' + String(index + 1) + '. ' + promiseMinimumItemBrief(item, plan.at));
  });
  if (plan.orderedItems.length > 5) lines.push('  ... and ' + String(plan.orderedItems.length - 5) + ' more.');
  if (plan.ladder) lines.push('Ladder: ' + plan.ladder.title + ' (' + String(plan.ladder.rungs.length) + ' rungs, ' + Math.round(plan.ladder.completion * 100) + '% complete).');
  const health = promiseMinimumHealthCheck(plan);
  lines.push('Verdict: ' + health.verdict + (health.issues.length > 0 ? ' — ' + health.issues.join('; ') : ''));
  return lines.join('\n');
}

/** Prose brief for the items this horizon must roll over honestly. */
export function promiseMinimumCarryBrief(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints): string {
  const carried = promiseMinimumRollover(items, constraints);
  if (carried.length === 0) return 'Nothing rolls over; the horizon carries its own weight.';
  const spoons = carried.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  return String(carried.length) + ' item(s) (' + spoons.toFixed(1) + ' spoons) roll over, led by ' + carried[0].title + '; name them in the next horizon on purpose.';
}

/** Worked example: the shape of a healthy plan under this strategy. */
export const promiseMinimumExample = {
  items: [
    { id: 'ex-1', title: 'Draft the monthly report', dueAt: 12, spoonCost: 4, dependsOn: [], scale: 'week', progress: 0.2 },
    { id: 'ex-2', title: 'Reconcile travel receipts', dueAt: 5, spoonCost: 2, dependsOn: [], scale: 'week', progress: 0 },
    { id: 'ex-3', title: 'Ship the inbox sweep', dueAt: null, spoonCost: 1, dependsOn: [], scale: 'week', progress: 0.9 },
    { id: 'ex-4', title: 'Renew the insurance policy', dueAt: 9, spoonCost: 3, dependsOn: ['ex-2'], scale: 'month', progress: 0 },
  ] as readonly RunwayItem[],
  constraints: { now: 0, horizonEnd: 7 * 86_400_000, dailySpoons: 8, meetingLoadMinutes: 180 } as PromiseMinimumConstraints,
  expect: "Only the front of the order is committed; the rest rides as clearly-labeled bonus.",
};

/** Flat export row for notebooks and dashboards. */
export function promiseMinimumExportRow(plan: RunwayPlan): Readonly<Record<string, string | number>> {
  return {
    strategy: plan.strategyId,
    at: plan.at,
    scale: plan.scale,
    items: plan.orderedItems.length,
    warnings: plan.warnings.length,
    energyFit: Number(plan.energyFit.toFixed(4)),
    ladderRungs: plan.ladder === null ? 0 : plan.ladder.rungs.length,
  };
}

/** Percentile profile of the per-day load curve this strategy packs. */
export function promiseMinimumLoadPercentile(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints): { p50: number; p90: number; peak: number } {
  const curve = promiseMinimumLoadCurve(items, constraints);
  const active = curve.filter((v) => v > 0).sort((a, b) => a - b);
  if (active.length === 0) return { p50: 0, p90: 0, peak: 0 };
  const at = (p: number) => active[Math.min(active.length - 1, Math.floor(active.length * p))];
  return { p50: at(0.5), p90: at(0.9), peak: active[active.length - 1] };
}

/** Capacity ledger: what the plan spends against the daily spoon budget. */
export function promiseMinimumCapacityLedger(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints): { capacity: number; booked: number; free: number; utilization: number; note: string } {
  const capacity = Math.max(1, constraints.dailySpoons);
  const booked = items.filter((item) => item.progress < 1).reduce((sum, item) => sum + item.spoonCost, 0);
  const free = Math.max(0, capacity - booked);
  const utilization = Math.min(1, booked / capacity);
  const note = utilization > 0.9
    ? 'the plan spends nearly the whole daily budget; slack is gone'
    : utilization < 0.5 ? 'the plan under-spends the budget; heavy items may be waiting for a better day' : 'the plan spends the budget at a sustainable rate';
  return { capacity, booked, free, utilization: Math.round(utilization * 100) / 100, note };
}

/** Day load table: remaining spoons per day against the daily budget, over budget first. */
export function promiseMinimumDayLoadTable(items: readonly RunwayItem[], constraints: PromiseMinimumConstraints): readonly { day: number; load: number; capacity: number; overBudget: boolean }[] {
  const horizonMs = Math.max(1, constraints.horizonEnd - constraints.now);
  const days = Math.min(14, Math.max(1, Math.ceil(horizonMs / 86_400_000)));
  const out: { day: number; load: number; capacity: number; overBudget: boolean }[] = [];
  for (let day = 0; day < days; day++) {
    const dayEnd = constraints.now + (day + 1) * 86_400_000;
    const load = items
      .filter((item) => item.progress < 1 && item.dueAt !== null && item.dueAt <= dayEnd)
      .reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
    out.push({ day, load: Math.round(load * 100) / 100, capacity: constraints.dailySpoons, overBudget: load > constraints.dailySpoons });
  }
  return out;
}
