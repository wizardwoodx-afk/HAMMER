import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Overload Week: Sums remaining spoon cost per week bucket and flags weeks that cannot physically carry the load. */
export const overloadWeekProjector: ProjectorSpec = {
  id: "overload-week",
  name: "Overload Week",
  description: "Sums remaining spoon cost per week bucket and flags weeks that cannot physically carry the load.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const overloadWeekSeverity = "warning" as const;

/** How far ahead this projector looks, in days. */
export const overloadWeekHorizonDays = 28;

/** Usage note. */
export const overloadWeekNote: string = "Overload is arithmetic, not feeling; this projector does the arithmetic early.";

/** Horizon end this projector looks toward, given now. */
export function overloadWeekHorizonEnd(now: number): number {
  return now + overloadWeekHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const overloadWeekNominalSpoonsPerDay = 8;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function overloadWeekRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const weekMs = 7 * 86_400_000;
  const capacity = overloadWeekNominalSpoonsPerDay * 5;
  const buckets = new Map<number, number>();
  for (const item of items) {
    if (item.progress >= 1) continue;
    const anchor = item.dueAt ?? now;
    const weekIndex = Math.max(0, Math.floor((anchor - now) / weekMs));
    buckets.set(weekIndex, (buckets.get(weekIndex) ?? 0) + item.spoonCost * (1 - item.progress));
  }
  const worst = [...buckets.values()].reduce((best, load) => Math.max(best, load), 0);
  return Math.min(1, worst / (capacity * 1.5));
}

/** Mitigation prose for one contributing item. */
export function overloadWeekMitigationFor(item: RunwayItem): string {
  return item.title + " slides one week out, or shrinks to its smallest honest slice before the overloaded week begins.";
}

/** Forward projection: sums remaining spoon cost per week bucket and flags weeks that cannot physically carry the load. */
export function overloadWeekProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const weekMs = 7 * 86_400_000;
  const capacityPerWeek = overloadWeekNominalSpoonsPerDay * 5;
  const buckets = new Map<number, RunwayItem[]>();
  for (const item of items) {
    if (item.progress >= 1) continue;
    const anchor = item.dueAt ?? now;
    if (anchor > now + overloadWeekHorizonDays * 86_400_000) continue;
    const weekIndex = Math.max(0, Math.floor((anchor - now) / weekMs));
    const bucket = buckets.get(weekIndex) ?? [];
    bucket.push(item);
    buckets.set(weekIndex, bucket);
  }
  const orderedWeeks = [...buckets.keys()].sort((a, b) => a - b);
  for (const weekIndex of orderedWeeks) {
    const bucket = buckets.get(weekIndex) ?? [];
    const load = bucket.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
    if (load <= capacityPerWeek) continue;
    const ratio = load / Math.max(1, capacityPerWeek);
    const heaviest = bucket[bucket.length - 1];
    projections.push({
      id: makeProjectionId("overload-week", projections.length),
      projectorId: "overload-week",
      at: now,
      severity: ratio > 1.5 ? 'critical' : overloadWeekSeverity,
      title: 'Week +' + String(weekIndex) + ' carries ' + load.toFixed(1) + ' spoons against ' + String(capacityPerWeek),
      detail: bucket.map((item) => item.title).join('; ') + ' — the week is booked to ' + Math.round(ratio * 100) + '% of what five working days can hold.',
      mitigation: 'Move ' + heaviest.title + ' into the following week, or shrink it before the week starts.',
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function overloadWeekDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function overloadWeekPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = overloadWeekRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function overloadWeekBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = overloadWeekProject(items, attempts, now);
  const pressure = overloadWeekPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + overloadWeekProjector.name + ' over the next ' + String(overloadWeekHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function overloadWeekTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = overloadWeekHorizonEnd(now);
  const days = Math.max(1, overloadWeekHorizonDays);
  const trendline: number[] = [];
  for (let day = 0; day < days; day++) {
    const dayEnd = Math.min(horizonEnd, now + (day + 1) * 86_400_000);
    const open = items.filter((item) => item.progress < 1 && item.dueAt !== null && item.dueAt <= dayEnd);
    const load = open.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
    trendline.push(Math.round(load * 100) / 100);
  }
  return trendline;
}

/** The worst finding in a list: critical first, then warning, then info. */
export function overloadWeekTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function overloadWeekDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function overloadWeekEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function overloadWeekSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = overloadWeekTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function overloadWeekWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function overloadWeekScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= overloadWeekHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function overloadWeekBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function overloadWeekWindowLabel(now: number): string {
  const end = new Date(overloadWeekHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(overloadWeekHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function overloadWeekMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = overloadWeekProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const overloadWeekExample = {
  items: [
    { id: 'ex-1', title: 'Draft the monthly report', dueAt: 12, spoonCost: 4, dependsOn: [], scale: 'week', progress: 0.2 },
    { id: 'ex-2', title: 'Reconcile travel receipts', dueAt: 13, spoonCost: 2, dependsOn: [], scale: 'week', progress: 0 },
    { id: 'ex-3', title: 'Ship the inbox sweep', dueAt: null, spoonCost: 1, dependsOn: [], scale: 'today', progress: 0 },
    { id: 'ex-4', title: 'Renew the insurance policy', dueAt: 9, spoonCost: 3, dependsOn: ['ex-2'], scale: 'month', progress: 0 },
  ] as readonly RunwayItem[],
  attempts: [
    { id: 'ex-a1', actionClass: 'draft-follow-up', at: 0, outcome: 'success', latencyMs: 900, retries: 0 },
    { id: 'ex-a2', actionClass: 'draft-follow-up', at: 60_000, outcome: 'failed', latencyMs: 4100, retries: 1 },
  ] as readonly AttemptRecord[],
  note: "Overload Week fires on this shape: Overload is arithmetic, not feeling; this projector does the arithmetic early.",
};

/** Flat export row for notebooks and dashboards. */
export function overloadWeekExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function overloadWeekComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = overloadWeekPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? overloadWeekProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + overloadWeekProjector.id;
  return { mine, verdict };
}
