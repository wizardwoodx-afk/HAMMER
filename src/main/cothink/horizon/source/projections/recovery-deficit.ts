import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Recovery Deficit: Checks whether the horizon leaves any rest at all once the seventy-five percent rest factor is applied. */
export const recoveryDeficitProjector: ProjectorSpec = {
  id: "recovery-deficit",
  name: "Recovery Deficit",
  description: "Checks whether the horizon leaves any rest at all once the seventy-five percent rest factor is applied.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const recoveryDeficitSeverity = "warning" as const;

/** How far ahead this projector looks, in days. */
export const recoveryDeficitHorizonDays = 14;

/** Usage note. */
export const recoveryDeficitNote: string = "A horizon with zero recovery is a countdown to a crash, not a plan.";

/** Horizon end this projector looks toward, given now. */
export function recoveryDeficitHorizonEnd(now: number): number {
  return now + recoveryDeficitHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const recoveryDeficitNominalSpoonsPerDay = 8;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function recoveryDeficitRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const load = items.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  const capacity = recoveryDeficitNominalSpoonsPerDay * recoveryDeficitHorizonDays * 0.75;
  return Math.min(1, load / Math.max(1, capacity * 1.4));
}

/** Mitigation prose for one contributing item. */
export function recoveryDeficitMitigationFor(item: RunwayItem): string {
  return item.title + " moves out of the horizon or shrinks; a quarter of every horizon belongs to rest.";
}

/** Forward projection: checks whether the horizon leaves any rest at all once the seventy-five percent rest factor is applied. */
export function recoveryDeficitProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const open = items.filter((item) => item.progress < 1);
  const load = open.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  const rawCapacity = recoveryDeficitNominalSpoonsPerDay * recoveryDeficitHorizonDays;
  const capacity = rawCapacity * 0.75; // a quarter of the horizon belongs to rest
  if (load > capacity) {
    const heavy = open.filter((item) => item.spoonCost >= 6).slice(0, 3).map((item) => item.title).join('; ');
    projections.push({
      id: makeProjectionId("recovery-deficit", projections.length),
      projectorId: "recovery-deficit",
      at: now,
      severity: load > capacity * 1.4 ? 'critical' : recoveryDeficitSeverity,
      title: 'Recovery deficit: ' + (load - capacity).toFixed(1) + ' spoons beyond the rest factor',
      detail: 'The horizon holds ' + load.toFixed(1) + ' spoons of work against a ' + capacity.toFixed(1) + '-spoon rest-adjusted capacity. Heaviest: ' + (heavy || 'none flagged') + '.',
      mitigation: 'Cut or defer one heavy item now; recovery taken on schedule is cheaper than recovery taken as collapse.',
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function recoveryDeficitDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function recoveryDeficitPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = recoveryDeficitRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function recoveryDeficitBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = recoveryDeficitProject(items, attempts, now);
  const pressure = recoveryDeficitPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + recoveryDeficitProjector.name + ' over the next ' + String(recoveryDeficitHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function recoveryDeficitTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = recoveryDeficitHorizonEnd(now);
  const days = Math.max(1, recoveryDeficitHorizonDays);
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
export function recoveryDeficitTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function recoveryDeficitDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function recoveryDeficitEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function recoveryDeficitSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = recoveryDeficitTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function recoveryDeficitWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function recoveryDeficitScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= recoveryDeficitHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function recoveryDeficitBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function recoveryDeficitWindowLabel(now: number): string {
  const end = new Date(recoveryDeficitHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(recoveryDeficitHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function recoveryDeficitMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = recoveryDeficitProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const recoveryDeficitExample = {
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
  note: "Recovery Deficit fires on this shape: A horizon with zero recovery is a countdown to a crash, not a plan.",
};

/** Flat export row for notebooks and dashboards. */
export function recoveryDeficitExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function recoveryDeficitComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = recoveryDeficitPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? recoveryDeficitProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + recoveryDeficitProjector.id;
  return { mine, verdict };
}
