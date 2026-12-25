import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Milestone Miss: Checks ladder-style progress: whether each dated item is past sixty percent of its expected share. */
export const milestoneMissProjector: ProjectorSpec = {
  id: "milestone-miss",
  name: "Milestone Miss",
  description: "Checks ladder-style progress: whether each dated item is past sixty percent of its expected share.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const milestoneMissSeverity = "warning" as const;

/** How far ahead this projector looks, in days. */
export const milestoneMissHorizonDays = 14;

/** Usage note. */
export const milestoneMissNote: string = "A missed milestone is a decision point; missing it silently is how projects lie.";

/** Horizon end this projector looks toward, given now. */
export function milestoneMissHorizonEnd(now: number): number {
  return now + milestoneMissHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const milestoneMissNominalSpoonsPerDay = 8;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function milestoneMissRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const horizonEnd = milestoneMissHorizonEnd(now);
  let worst = 0;
  for (const item of items) {
    if (item.dueAt === null || item.progress >= 1 || item.dueAt <= now || item.dueAt > horizonEnd) continue;
    const daysLeft = (item.dueAt - now) / 86_400_000;
    const elapsedShare = Math.max(0.05, Math.min(1, 1 - daysLeft / milestoneMissHorizonDays));
    worst = Math.max(worst, 1 - item.progress / elapsedShare);
  }
  return Math.min(1, Math.max(0, worst));
}

/** Mitigation prose for one contributing item. */
export function milestoneMissMitigationFor(item: RunwayItem): string {
  return item.title + " is re-cut so its next checkpoint is reachable in three days; unreachable checkpoints teach helplessness.";
}

/** Forward projection: checks ladder-style progress: whether each dated item is past sixty percent of its expected share. */
export function milestoneMissProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const horizonEnd = milestoneMissHorizonEnd(now);
  for (const item of items) {
    if (item.dueAt === null || item.progress >= 1 || item.dueAt <= now || item.dueAt > horizonEnd) continue;
    const daysLeft = (item.dueAt - now) / 86_400_000;
    const elapsedShare = Math.max(0.05, Math.min(1, 1 - daysLeft / milestoneMissHorizonDays));
    if (item.progress >= elapsedShare * 0.6) continue;
    projections.push({
      id: makeProjectionId("milestone-miss", projections.length),
      projectorId: "milestone-miss",
      at: now,
      severity: item.progress < elapsedShare * 0.3 ? 'critical' : milestoneMissSeverity,
      title: 'Milestone miss ahead: ' + item.title,
      detail: Math.round(elapsedShare * 100) + '% of the runway has elapsed but only ' + Math.round(item.progress * 100) + '% is done; the next checkpoint will not be reached at this rate.',
      mitigation: milestoneMissMitigationFor(item),
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function milestoneMissDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function milestoneMissPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = milestoneMissRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function milestoneMissBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = milestoneMissProject(items, attempts, now);
  const pressure = milestoneMissPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + milestoneMissProjector.name + ' over the next ' + String(milestoneMissHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function milestoneMissTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = milestoneMissHorizonEnd(now);
  const days = Math.max(1, milestoneMissHorizonDays);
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
export function milestoneMissTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function milestoneMissDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function milestoneMissEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function milestoneMissSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = milestoneMissTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function milestoneMissWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function milestoneMissScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= milestoneMissHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function milestoneMissBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function milestoneMissWindowLabel(now: number): string {
  const end = new Date(milestoneMissHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(milestoneMissHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function milestoneMissMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = milestoneMissProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const milestoneMissExample = {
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
  note: "Milestone Miss fires on this shape: A missed milestone is a decision point; missing it silently is how projects lie.",
};

/** Flat export row for notebooks and dashboards. */
export function milestoneMissExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function milestoneMissComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = milestoneMissPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? milestoneMissProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + milestoneMissProjector.id;
  return { mine, verdict };
}
