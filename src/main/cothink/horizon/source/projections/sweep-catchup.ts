import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Sweep Catchup: Counts tiny items waiting for a batch sweep and warns when the small stuff grows into a common layer. */
export const sweepCatchupProjector: ProjectorSpec = {
  id: "sweep-catchup",
  name: "Sweep Catchup",
  description: "Counts tiny items waiting for a batch sweep and warns when the small stuff grows into a common layer.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const sweepCatchupSeverity = "info" as const;

/** How far ahead this projector looks, in days. */
export const sweepCatchupHorizonDays = 7;

/** Usage note. */
export const sweepCatchupNote: string = "Small items are cheap individually and expensive as a cloud.";

/** Horizon end this projector looks toward, given now. */
export function sweepCatchupHorizonEnd(now: number): number {
  return now + sweepCatchupHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const sweepCatchupNominalSpoonsPerDay = 8;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function sweepCatchupRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const small = items.filter((item) => item.progress < 1 && item.spoonCost <= 2).length;
  return Math.min(1, small / 16);
}

/** Mitigation prose for one contributing item. */
export function sweepCatchupMitigationFor(item: RunwayItem): string {
  return item.title + " joins the next 45-minute sweep block; small work travels in batches, not alone.";
}

/** Forward projection: counts tiny items waiting for a batch sweep and warns when the small stuff grows into a common layer. */
export function sweepCatchupProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const small = items.filter((item) => item.progress < 1 && item.spoonCost <= 2);
  const spoons = small.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  if (small.length >= 8) {
    const soonest = small.filter((item) => item.dueAt !== null).sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0))[0];
    projections.push({
      id: makeProjectionId("sweep-catchup", projections.length),
      projectorId: "sweep-catchup",
      at: now,
      severity: small.length >= 14 ? 'critical' : sweepCatchupSeverity,
      title: String(small.length) + ' tiny items wait for a sweep',
      detail: String(spoons.toFixed(1)) + ' spoons of small work sit scattered' + (soonest ? ', the nearest due ' + new Date(soonest.dueAt ?? now).toISOString().slice(0, 10) : '') + '; ' + String(attempts.length) + ' attempts are already churning.',
      mitigation: 'Book one 45-minute sweep block and burn the eight cheapest items in due-date order.',
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function sweepCatchupDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function sweepCatchupPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = sweepCatchupRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function sweepCatchupBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = sweepCatchupProject(items, attempts, now);
  const pressure = sweepCatchupPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + sweepCatchupProjector.name + ' over the next ' + String(sweepCatchupHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function sweepCatchupTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = sweepCatchupHorizonEnd(now);
  const days = Math.max(1, sweepCatchupHorizonDays);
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
export function sweepCatchupTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function sweepCatchupDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function sweepCatchupEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function sweepCatchupSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = sweepCatchupTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function sweepCatchupWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function sweepCatchupScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= sweepCatchupHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function sweepCatchupBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function sweepCatchupWindowLabel(now: number): string {
  const end = new Date(sweepCatchupHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(sweepCatchupHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function sweepCatchupMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = sweepCatchupProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const sweepCatchupExample = {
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
  note: "Sweep Catchup fires on this shape: Small items are cheap individually and expensive as a cloud.",
};

/** Flat export row for notebooks and dashboards. */
export function sweepCatchupExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function sweepCatchupComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = sweepCatchupPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? sweepCatchupProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + sweepCatchupProjector.id;
  return { mine, verdict };
}
