import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Scope Leak: Detects quarter-scale items due inside the week horizon — big goals squeezed into small containers. */
export const scopeLeakProjector: ProjectorSpec = {
  id: "scope-leak",
  name: "Scope Leak",
  description: "Detects quarter-scale items due inside the week horizon — big goals squeezed into small containers.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const scopeLeakSeverity = "warning" as const;

/** How far ahead this projector looks, in days. */
export const scopeLeakHorizonDays = 7;

/** Usage note. */
export const scopeLeakNote: string = "A quarter goal scheduled like a week task is not compressed, it is crushed; scale mismatch is a leak.";

/** Horizon end this projector looks toward, given now. */
export function scopeLeakHorizonEnd(now: number): number {
  return now + scopeLeakHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const scopeLeakNominalSpoonsPerDay = 8;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function scopeLeakRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const horizonEnd = scopeLeakHorizonEnd(now);
  const squeezed = items.filter((item) => item.scale === 'quarter' && item.progress < 1 && item.dueAt !== null && item.dueAt >= now && item.dueAt <= horizonEnd).length;
  return Math.min(1, squeezed / 3);
}

/** Mitigation prose for one contributing item. */
export function scopeLeakMitigationFor(item: RunwayItem): string {
  return item.title + " is re-cut into a week-sized slice; the rest keeps its quarter date and its dignity.";
}

/** Forward projection: detects quarter-scale items due inside the week horizon — big goals squeezed into small containers. */
export function scopeLeakProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const horizonEnd = scopeLeakHorizonEnd(now);
  const squeezed = items.filter((item) => item.scale === 'quarter' && item.progress < 1 && item.dueAt !== null && item.dueAt >= now && item.dueAt <= horizonEnd);
  if (squeezed.length >= 1) {
    projections.push({
      id: makeProjectionId("scope-leak", projections.length),
      projectorId: "scope-leak",
      at: now,
      severity: squeezed.length >= 3 ? 'critical' : scopeLeakSeverity,
      title: String(squeezed.length) + ' quarter-scale item(s) due inside a week',
      detail: squeezed.slice(0, 4).map((item) => item.title).join('; ') + ' — quarter goals scheduled like week tasks are not compressed, they are crushed.',
      mitigation: 'Re-cut the quarter item into a week-sized slice with its own name, and let the rest of it keep its quarter date.',
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function scopeLeakDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function scopeLeakPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = scopeLeakRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function scopeLeakBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = scopeLeakProject(items, attempts, now);
  const pressure = scopeLeakPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + scopeLeakProjector.name + ' over the next ' + String(scopeLeakHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function scopeLeakTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = scopeLeakHorizonEnd(now);
  const days = Math.max(1, scopeLeakHorizonDays);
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
export function scopeLeakTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function scopeLeakDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function scopeLeakEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function scopeLeakSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = scopeLeakTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function scopeLeakWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function scopeLeakScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= scopeLeakHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function scopeLeakBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function scopeLeakWindowLabel(now: number): string {
  const end = new Date(scopeLeakHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(scopeLeakHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function scopeLeakMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = scopeLeakProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const scopeLeakExample = {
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
  note: "Scope Leak fires on this shape: A quarter goal scheduled like a week task is not compressed, it is crushed; scale mismatch is a leak.",
};

/** Flat export row for notebooks and dashboards. */
export function scopeLeakExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function scopeLeakComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = scopeLeakPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? scopeLeakProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + scopeLeakProjector.id;
  return { mine, verdict };
}
