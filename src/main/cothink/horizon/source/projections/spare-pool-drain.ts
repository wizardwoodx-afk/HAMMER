import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Spare Pool Drain: Tracks heavy unstarted work against capacity and warns when the spare pool has quietly emptied. */
export const sparePoolDrainProjector: ProjectorSpec = {
  id: "spare-pool-drain",
  name: "Spare Pool Drain",
  description: "Tracks heavy unstarted work against capacity and warns when the spare pool has quietly emptied.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const sparePoolDrainSeverity = "warning" as const;

/** How far ahead this projector looks, in days. */
export const sparePoolDrainHorizonDays = 14;

/** Usage note. */
export const sparePoolDrainNote: string = "Spare capacity is the shock absorber of the plan; once it drains, every surprise is a crash.";

/** Horizon end this projector looks toward, given now. */
export function sparePoolDrainHorizonEnd(now: number): number {
  return now + sparePoolDrainHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const sparePoolDrainNominalSpoonsPerDay = 8;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function sparePoolDrainRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const load = items.filter((item) => item.progress === 0 && item.spoonCost >= 4).reduce((sum, item) => sum + item.spoonCost, 0);
  const capacity = sparePoolDrainNominalSpoonsPerDay * sparePoolDrainHorizonDays * 0.6;
  return Math.min(1, load / Math.max(1, capacity));
}

/** Mitigation prose for one contributing item. */
export function sparePoolDrainMitigationFor(item: RunwayItem): string {
  return item.title + " starts this week at ten percent; a moving item is a plan, a waiting one is a liability.";
}

/** Forward projection: tracks heavy unstarted work against capacity and warns when the spare pool has quietly emptied. */
export function sparePoolDrainProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const unstarted = items.filter((item) => item.progress === 0 && item.spoonCost >= 4);
  const load = unstarted.reduce((sum, item) => sum + item.spoonCost, 0);
  const capacity = sparePoolDrainNominalSpoonsPerDay * sparePoolDrainHorizonDays;
  if (load > capacity * 0.6) {
    projections.push({
      id: makeProjectionId("spare-pool-drain", projections.length),
      projectorId: "spare-pool-drain",
      at: now,
      severity: load > capacity * 0.9 ? 'critical' : sparePoolDrainSeverity,
      title: 'Spare pool draining: ' + String(unstarted.length) + ' heavy unstarted items hold ' + load.toFixed(1) + ' spoons',
      detail: unstarted.slice(0, 3).map((item) => item.title).join('; ') + ' — past sixty percent of capacity the pool has no shock absorber left.',
      mitigation: 'Start one heavy item this week, even at ten percent; a moving item is a plan, a waiting one is a liability.',
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function sparePoolDrainDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function sparePoolDrainPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = sparePoolDrainRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function sparePoolDrainBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = sparePoolDrainProject(items, attempts, now);
  const pressure = sparePoolDrainPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + sparePoolDrainProjector.name + ' over the next ' + String(sparePoolDrainHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function sparePoolDrainTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = sparePoolDrainHorizonEnd(now);
  const days = Math.max(1, sparePoolDrainHorizonDays);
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
export function sparePoolDrainTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function sparePoolDrainDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function sparePoolDrainEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function sparePoolDrainSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = sparePoolDrainTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function sparePoolDrainWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function sparePoolDrainScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= sparePoolDrainHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function sparePoolDrainBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function sparePoolDrainWindowLabel(now: number): string {
  const end = new Date(sparePoolDrainHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(sparePoolDrainHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function sparePoolDrainMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = sparePoolDrainProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const sparePoolDrainExample = {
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
  note: "Spare Pool Drain fires on this shape: Spare capacity is the shock absorber of the plan; once it drains, every surprise is a crash.",
};

/** Flat export row for notebooks and dashboards. */
export function sparePoolDrainExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function sparePoolDrainComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = sparePoolDrainPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? sparePoolDrainProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + sparePoolDrainProjector.id;
  return { mine, verdict };
}
