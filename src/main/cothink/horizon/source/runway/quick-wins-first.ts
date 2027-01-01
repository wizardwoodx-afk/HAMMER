import type { HorizonScaleValue, MilestoneLadder, RunwayItem, RunwayPlan, RunwayStrategySpec } from '../types';

/** Constraint bundle every runway planner plans against. */
export interface QuickWinsFirstConstraints {
  readonly now: number;
  readonly horizonEnd: number;
  readonly dailySpoons: number;
  readonly meetingLoadMinutes: number;
}

/** The scales this strategy serves. */
export const quickWinsFirstScales: readonly HorizonScaleValue[] = ["today", "week"];

/** Quick Wins First: Front-loads nearly-done, cheap items to bank progress before the heavy lifting. */
export const quickWinsFirstStrategy: RunwayStrategySpec = {
  id: "quick-wins-first",
  name: "Quick Wins First",
  description: "Front-loads nearly-done, cheap items to bank progress before the heavy lifting.",
  scales: quickWinsFirstScales,
};

/** The ordering rule, in prose, as shown to the user. */
export const quickWinsFirstOrderingRule: string = "Rank items by a quickness score (unfinished and under three spoons first, then by due date) and plan that order.";

/** How this strategy typically fails, in prose. */
export const quickWinsFirstFailureMode: string = "The quick wins run out and the hard middle is still there; use the banked momentum deliberately, not as avoidance.";

/** Usage note. */
export const quickWinsFirstNote: string = "Bank two small wins before breakfast and the heavy item stops being scary.";

/** Pure ordering for this strategy: Rank items by a quickness score (unfinished and under three spoons first, then by due date) and plan that order. */
export function quickWinsFirstOrder(items: readonly RunwayItem[]): readonly RunwayItem[] {
  const quickness = (item: RunwayItem): number => {
    if (item.progress >= 1) return 3; // done items sink to the end of the runway
    if (item.spoonCost <= 3) return 0; // unfinished and cheap: the true quick wins
    if (item.spoonCost <= 6) return 1;
    return 2;
  };
  return [...items].sort((a, b) => {
    const quickDelta = quickness(a) - quickness(b);
    if (quickDelta !== 0) return quickDelta;
    const da = a.dueAt ?? Number.MAX_SAFE_INTEGER;
    const db = b.dueAt ?? Number.MAX_SAFE_INTEGER;
    return da - db;
  });
}

/** 0..1 fit between the plan load and the energy actually available. */
export function quickWinsFirstEnergyFit(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints): number {
  const horizonMs = Math.max(86_400_000, constraints.horizonEnd - constraints.now);
  const capacity = constraints.dailySpoons * (horizonMs / 86_400_000);
  const load = items.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  if (load <= 0) return 1;
  const meetingDrag = (constraints.meetingLoadMinutes / 45) * 0.25;
  const reserve = 0;
  const effective = Math.max(1, capacity - reserve - meetingDrag);
  const ratio = load / effective;
  if (ratio <= 0.6) return Math.round((1 - ratio * 0.15) * 100) / 100;
  if (ratio <= 1) return Math.round((0.91 - (ratio - 0.6) * 0.5) * 100) / 100;
  return Math.max(0, Math.round((0.71 - (ratio - 1) * 0.6) * 100) / 100);
}

/** Planning-time warnings: overload, overdue, unmet dependencies, horizon overflow. */
export function quickWinsFirstWarnings(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints): readonly string[] {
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
  const quick = items.filter((item) => item.progress < 1 && item.spoonCost <= 3).length;
  if (quick === 0) warnings.push("No quick wins on the runway; the momentum bank starts empty.");
  return warnings;
}

export function quickWinsFirstLadder(items: readonly RunwayItem[], now: number): MilestoneLadder | null {
  if (items.length < 2) return null;
  const half = Math.floor(items.length / 2);
  const firstHalf = items.slice(0, half);
  const secondHalf = items.slice(half);
  const rungs = [
    {
      id: "quick-wins-first" + '-rung-1',
      title: "Halfway checkpoint",
      targetAt: now + 3 * 86_400_000,
      itemIds: firstHalf.map((item) => item.id),
      complete: firstHalf.length > 0 && firstHalf.every((item) => item.progress >= 1),
    },
    {
      id: "quick-wins-first" + '-rung-2',
      title: "Horizon complete",
      targetAt: now + 7 * 86_400_000,
      itemIds: secondHalf.map((item) => item.id),
      complete: secondHalf.length > 0 && secondHalf.every((item) => item.progress >= 1),
    },
  ];
  const completion = rungs.filter((rung) => rung.complete).length / Math.max(1, rungs.length);
  return {
    id: "quick-wins-first" + '-ladder-' + String(now),
    templateId: "quick-wins-first",
    title: "Checkpoint spine" + ' over ' + String(items.length) + ' items',
    rungs,
    completion,
  };
}

/** Full plan for this strategy over the given items and constraints. */
export function quickWinsFirstPlan(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints, now: number): RunwayPlan {
  const orderedItems = quickWinsFirstOrder(items);
  const energyFit = quickWinsFirstEnergyFit(items, constraints);
  const warnings = quickWinsFirstWarnings(items, constraints);
  const ladder = quickWinsFirstLadder(orderedItems, now);
  return {
    id: "quick-wins-first" + '-plan-' + String(now),
    scale: "today",
    at: now,
    strategyId: "quick-wins-first",
    orderedItems,
    ladder,
    energyFit,
    warnings,
    rationale: "Quick-win order — " + quickWinsFirstOrderingRule,
  };
}

/** Spread ordered items across days, respecting the daily spoon budget. */
export function quickWinsFirstDayBuckets(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints): readonly RunwayItem[][] {
  const days = Math.max(1, Math.round((constraints.horizonEnd - constraints.now) / 86_400_000));
  const buckets: RunwayItem[][] = [];
  for (let i = 0; i < days; i++) buckets.push([]);
  const loads = new Array<number>(days).fill(0);
  for (const item of quickWinsFirstOrder(items)) {
    const remaining = item.spoonCost * (1 - item.progress);
    let placed = false;
    for (let d = 0; d < days; d++) {
      if (loads[d] + remaining <= Math.max(1, constraints.dailySpoons)) {
        buckets[d].push(item);
        loads[d] += remaining;
        placed = true;
        break;
      }
    }
    if (!placed) { buckets[days - 1].push(item); loads[days - 1] += remaining; }
  }
  return buckets;
}

/** Items that will not finish inside the horizon and must roll over honestly. */
export function quickWinsFirstRollover(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints): readonly RunwayItem[] {
  const capacity = constraints.dailySpoons * Math.max(1, (constraints.horizonEnd - constraints.now) / 86_400_000);
  const kept: RunwayItem[] = [];
  let spent = 0;
  for (const item of quickWinsFirstOrder(items)) {
    const cost = item.spoonCost * (1 - item.progress);
    if (spent + cost <= capacity || spent === 0) { spent += cost; continue; }
    kept.push(item);
  }
  return kept;
}

/** One-line brief for a runway item, as the plan renders it. */
export function quickWinsFirstItemBrief(item: RunwayItem, now: number): string {
  const due = item.dueAt === null ? 'no due date' : 'due ' + new Date(item.dueAt).toISOString().slice(0, 10);
  const spoons = item.spoonCost.toFixed(1) + ' spoons';
  const left = Math.round((1 - item.progress) * 100) + '% left';
  const late = item.dueAt !== null && item.dueAt < now && item.progress < 1 ? ' (overdue)' : '';
  return item.title + ' — ' + due + ', ' + spoons + ', ' + left + late;
}

/** Prose summary of a finished plan. */
export function quickWinsFirstDescribe(plan: RunwayPlan): string {
  const lines: string[] = [];
  lines.push('Plan ' + plan.id + ' orders ' + String(plan.orderedItems.length) + ' items at the ' + plan.scale + ' scale.');
  if (plan.ladder) lines.push('Ladder ' + plan.ladder.title + ': ' + String(plan.ladder.rungs.length) + ' rungs, ' + Math.round(plan.ladder.completion * 100) + '% complete.');
  if (plan.warnings.length > 0) lines.push('Warnings: ' + plan.warnings.slice(0, 3).join(' '));
  lines.push('Energy fit ' + Math.round(plan.energyFit * 100) + '%. ' + plan.rationale);
  return lines.join('\n');
}

/** Composite risk score, 0..1, for running this horizon as planned. */
export function quickWinsFirstRiskScore(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints): number {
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
export function quickWinsFirstSlack(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints): { slack: number; ratio: number; verdict: string } {
  const load = items.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  const horizonMs = Math.max(0, constraints.horizonEnd - constraints.now);
  const capacity = constraints.dailySpoons * Math.max(1, horizonMs / 86_400_000);
  const slack = capacity - load;
  const ratio = capacity > 0 ? load / capacity : 1;
  const verdict = ratio > 1 ? 'over capacity: something must move out' : ratio > 0.85 ? 'tight: buffers are already spent' : ratio > 0.6 ? 'loaded but workable' : 'room to promise more';
  return { slack: Math.round(slack * 10) / 10, ratio: Math.round(ratio * 100) / 100, verdict };
}

/** Required completion velocity in spoons per day to finish inside the horizon. */
export function quickWinsFirstVelocity(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints): number {
  const days = Math.max(1, (constraints.horizonEnd - constraints.now) / 86_400_000);
  const load = items.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  return Math.round((load / days) * 100) / 100;
}

/** Remaining spoon load per day across the horizon, packed in strategy order. */
export function quickWinsFirstLoadCurve(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints): readonly number[] {
  const days = Math.max(1, Math.round((constraints.horizonEnd - constraints.now) / 86_400_000));
  const curve = new Array<number>(days).fill(0);
  let cursor = 0;
  for (const item of quickWinsFirstOrder(items)) {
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
export function quickWinsFirstMomentumCurve(items: readonly RunwayItem[]): readonly number[] {
  const curve: number[] = [];
  let total = 0;
  for (const item of quickWinsFirstOrder(items)) {
    total += item.spoonCost * (1 - item.progress);
    curve.push(Math.round(total * 100) / 100);
  }
  return curve;
}

/** The heaviest open item, or null when the horizon is clear. */
export function quickWinsFirstTopHeavy(items: readonly RunwayItem[]): RunwayItem | null {
  let best: RunwayItem | null = null;
  for (const item of items) {
    if (item.progress >= 1) continue;
    if (best === null || item.spoonCost * (1 - item.progress) > best.spoonCost * (1 - best.progress)) best = item;
  }
  return best;
}

/** The first items in strategy order that fit a spoon cap: the focus set. */
export function quickWinsFirstFocusSet(items: readonly RunwayItem[], spoonCap: number): readonly RunwayItem[] {
  const focus: RunwayItem[] = [];
  let spent = 0;
  for (const item of quickWinsFirstOrder(items)) {
    const cost = item.spoonCost * (1 - item.progress);
    if (spent + cost > spoonCap) continue;
    focus.push(item);
    spent += cost;
  }
  return focus;
}

/** The heaviest open item split into two honest halves, when it dominates the horizon. */
export function quickWinsFirstSplitHeaviest(items: readonly RunwayItem[]): readonly RunwayItem[] {
  const heaviest = quickWinsFirstTopHeavy(items);
  if (heaviest === null || heaviest.spoonCost < 6) return items;
  const halfCost = Math.round((heaviest.spoonCost / 2) * 10) / 10;
  const firstHalf: RunwayItem = { ...heaviest, id: heaviest.id + '-a', title: heaviest.title + ' (first half)', spoonCost: halfCost };
  const secondHalf: RunwayItem = { ...heaviest, id: heaviest.id + '-b', title: heaviest.title + ' (second half)', spoonCost: heaviest.spoonCost - halfCost, dependsOn: [heaviest.id + '-a'], progress: 0 };
  const rest = items.filter((item) => item.id !== heaviest.id);
  return [firstHalf, secondHalf, ...rest];
}

/** Plan health check: does the plan survive its own warnings? */
export function quickWinsFirstHealthCheck(plan: RunwayPlan): { verdict: 'sound' | 'strained' | 'overloaded'; issues: readonly string[] } {
  const issues: string[] = [];
  if (plan.warnings.length >= 3) issues.push(String(plan.warnings.length) + ' warnings ride on this plan');
  if (plan.energyFit < 0.6) issues.push('energy fit is ' + Math.round(plan.energyFit * 100) + '%');
  if (plan.ladder !== null && plan.ladder.completion === 0 && plan.ladder.rungs.length > 0) issues.push('no rung of the ladder has started');
  const verdict = issues.length >= 2 ? 'overloaded' : issues.length === 1 ? 'strained' : 'sound';
  return { verdict, issues };
}

/** Prose contrast between this plan and another strategy’s plan. */
export function quickWinsFirstContrast(plan: RunwayPlan, other: RunwayPlan): string {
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
export function quickWinsFirstReport(plan: RunwayPlan): string {
  const lines: string[] = [];
  lines.push('Strategy: ' + plan.strategyId + '.');
  lines.push('Order:');
  plan.orderedItems.slice(0, 5).forEach((item, index) => {
    lines.push('  ' + String(index + 1) + '. ' + quickWinsFirstItemBrief(item, plan.at));
  });
  if (plan.orderedItems.length > 5) lines.push('  ... and ' + String(plan.orderedItems.length - 5) + ' more.');
  if (plan.ladder) lines.push('Ladder: ' + plan.ladder.title + ' (' + String(plan.ladder.rungs.length) + ' rungs, ' + Math.round(plan.ladder.completion * 100) + '% complete).');
  const health = quickWinsFirstHealthCheck(plan);
  lines.push('Verdict: ' + health.verdict + (health.issues.length > 0 ? ' — ' + health.issues.join('; ') : ''));
  return lines.join('\n');
}

/** Prose brief for the items this horizon must roll over honestly. */
export function quickWinsFirstCarryBrief(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints): string {
  const carried = quickWinsFirstRollover(items, constraints);
  if (carried.length === 0) return 'Nothing rolls over; the horizon carries its own weight.';
  const spoons = carried.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  return String(carried.length) + ' item(s) (' + spoons.toFixed(1) + ' spoons) roll over, led by ' + carried[0].title + '; name them in the next horizon on purpose.';
}

/** Worked example: the shape of a healthy plan under this strategy. */
export const quickWinsFirstExample = {
  items: [
    { id: 'ex-1', title: 'Draft the monthly report', dueAt: 12, spoonCost: 4, dependsOn: [], scale: 'week', progress: 0.2 },
    { id: 'ex-2', title: 'Reconcile travel receipts', dueAt: 5, spoonCost: 2, dependsOn: [], scale: 'week', progress: 0 },
    { id: 'ex-3', title: 'Ship the inbox sweep', dueAt: null, spoonCost: 1, dependsOn: [], scale: 'week', progress: 0.9 },
    { id: 'ex-4', title: 'Renew the insurance policy', dueAt: 9, spoonCost: 3, dependsOn: ['ex-2'], scale: 'month', progress: 0 },
  ] as readonly RunwayItem[],
  constraints: { now: 0, horizonEnd: 7 * 86_400_000, dailySpoons: 8, meetingLoadMinutes: 180 } as QuickWinsFirstConstraints,
  expect: "The cheap sweep and receipts bank two wins before the report gets its day.",
};

/** Flat export row for notebooks and dashboards. */
export function quickWinsFirstExportRow(plan: RunwayPlan): Readonly<Record<string, string | number>> {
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
export function quickWinsFirstLoadPercentile(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints): { p50: number; p90: number; peak: number } {
  const curve = quickWinsFirstLoadCurve(items, constraints);
  const active = curve.filter((v) => v > 0).sort((a, b) => a - b);
  if (active.length === 0) return { p50: 0, p90: 0, peak: 0 };
  const at = (p: number) => active[Math.min(active.length - 1, Math.floor(active.length * p))];
  return { p50: at(0.5), p90: at(0.9), peak: active[active.length - 1] };
}

/** Capacity ledger: what the plan spends against the daily spoon budget. */
export function quickWinsFirstCapacityLedger(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints): { capacity: number; booked: number; free: number; utilization: number; note: string } {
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
export function quickWinsFirstDayLoadTable(items: readonly RunwayItem[], constraints: QuickWinsFirstConstraints): readonly { day: number; load: number; capacity: number; overBudget: boolean }[] {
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
