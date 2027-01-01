import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Solo Load: Flags horizons where one open item holds more than a third of the total remaining spoons. */
export const soloLoadProjector: ProjectorSpec = {
  id: "solo-load",
  name: "Solo Load",
  description: "Flags horizons where one open item holds more than a third of the total remaining spoons.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const soloLoadSeverity = "warning" as const;

/** How far ahead this projector looks, in days. */
export const soloLoadHorizonDays = 14;

/** Usage note. */
export const soloLoadNote: string = "Concentration is risk: one giant item is one bad day away from carrying the whole week down.";

/** Horizon end this projector looks toward, given now. */
export function soloLoadHorizonEnd(now: number): number {
  return now + soloLoadHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const soloLoadNominalSpoonsPerDay = 8;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function soloLoadRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const open = items.filter((item) => item.progress < 1);
  const load = open.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  if (open.length === 0 || load <= 0) return 0;
  const heaviest = open.reduce((best, item) => (item.spoonCost * (1 - item.progress) > best.spoonCost * (1 - best.progress) ? item : best), open[0]);
  const share = (heaviest.spoonCost * (1 - heaviest.progress)) / load;
  return Math.min(1, Math.max(0, (share - 1 / 3) * 3));
}

/** Mitigation prose for one contributing item. */
export function soloLoadMitigationFor(item: RunwayItem): string {
  return item.title + " is split into two named slices with separate dates; no single item should hold a third of a horizon.";
}

/** Forward projection: Flags horizons where one open item holds more than a third of the total remaining spoons. */
export function soloLoadProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const open = items.filter((item) => item.progress < 1);
  const load = open.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  if (load > 0) {
    const heaviest = open.reduce((best, item) => (item.spoonCost * (1 - item.progress) > best.spoonCost * (1 - best.progress) ? item : best), open[0]);
    const share = (heaviest.spoonCost * (1 - heaviest.progress)) / load;
    if (share > 1 / 3) {
      projections.push({
        id: makeProjectionId("solo-load", projections.length),
        projectorId: "solo-load",
        at: now,
        severity: share > 0.5 ? 'critical' : soloLoadSeverity,
        title: heaviest.title + ' holds ' + Math.round(share * 100) + '% of the remaining horizon',
        detail: heaviest.spoonCost.toFixed(1) + ' spoons of a ' + load.toFixed(1) + '-spoon horizon sit in one item; concentration this high is one bad day from carrying the week down.',
        mitigation: soloLoadMitigationFor(heaviest),
      });
    }
  }
  return projections;
}

/** Prose rendering of one projection. */
export function soloLoadDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function soloLoadPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = soloLoadRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function soloLoadBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = soloLoadProject(items, attempts, now);
  const pressure = soloLoadPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + soloLoadProjector.name + ' over the next ' + String(soloLoadHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function soloLoadTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = soloLoadHorizonEnd(now);
  const days = Math.max(1, soloLoadHorizonDays);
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
export function soloLoadTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function soloLoadDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function soloLoadEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function soloLoadSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = soloLoadTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function soloLoadWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function soloLoadScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= soloLoadHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function soloLoadBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function soloLoadWindowLabel(now: number): string {
  const end = new Date(soloLoadHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(soloLoadHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function soloLoadMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = soloLoadProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const soloLoadExample = {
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
  note: "Solo Load fires on this shape: Concentration is risk: one giant item is one bad day away from carrying the whole week down.",
};

/** Flat export row for notebooks and dashboards. */
export function soloLoadExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function soloLoadComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = soloLoadPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? soloLoadProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + soloLoadProjector.id;
  return { mine, verdict };
}
