import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Energy Desert: Finds weeks where nothing lighter than four spoons is dated, leaving low-energy days nothing to carry. */
export const energyDesertProjector: ProjectorSpec = {
  id: "energy-desert",
  name: "Energy Desert",
  description: "Finds weeks where nothing lighter than four spoons is dated, leaving low-energy days nothing to carry.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const energyDesertSeverity = "info" as const;

/** How far ahead this projector looks, in days. */
export const energyDesertHorizonDays = 21;

/** Usage note. */
export const energyDesertNote: string = "Low-energy days are guaranteed; a horizon without light work turns them into guilt days.";

/** Horizon end this projector looks toward, given now. */
export function energyDesertHorizonEnd(now: number): number {
  return now + energyDesertHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const energyDesertNominalSpoonsPerDay = 8;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function energyDesertRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const weekMs = 7 * 86_400_000;
  const weekItems = new Map<number, number>();
  for (const item of items) {
    if (item.progress >= 1 || item.dueAt === null || item.dueAt > energyDesertHorizonEnd(now)) continue;
    const weekIndex = Math.max(0, Math.floor((item.dueAt - now) / weekMs));
    weekItems.set(weekIndex, (weekItems.get(weekIndex) ?? 0) + 1);
  }
  let deserts = 0;
  for (const count of weekItems.values()) {
    if (count >= 3) deserts++; // a week with only a few dated items is a desert heuristic
  }
  return Math.min(1, deserts / 2);
}

/** Mitigation prose for one contributing item. */
export function energyDesertMitigationFor(item: RunwayItem): string {
  return item.title + " shares its week with one dated two-spoon item; every week needs something a low-energy day can carry.";
}

/** Forward projection: finds weeks where nothing lighter than four spoons is dated, leaving low-energy days nothing to carry. */
export function energyDesertProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const weekMs = 7 * 86_400_000;
  const buckets = new Map<number, RunwayItem[]>();
  for (const item of items) {
    if (item.progress >= 1 || item.dueAt === null || item.dueAt > energyDesertHorizonEnd(now)) continue;
    const weekIndex = Math.max(0, Math.floor((item.dueAt - now) / weekMs));
    const bucket = buckets.get(weekIndex) ?? [];
    bucket.push(item);
    buckets.set(weekIndex, bucket);
  }
  for (const [weekIndex, bucket] of buckets) {
    const lightest = bucket.reduce((best, item) => (item.spoonCost < best.spoonCost ? item : best), bucket[0]);
    if (lightest.spoonCost >= 4) {
      projections.push({
        id: makeProjectionId("energy-desert", projections.length),
        projectorId: "energy-desert",
        at: now,
        severity: energyDesertSeverity,
        title: 'Week +' + String(weekIndex) + ' is an energy desert: nothing lighter than ' + String(lightest.spoonCost) + ' spoons',
        detail: bucket.map((item) => item.title).join('; ') + ' — low-energy days will arrive and find nothing they can carry.',
        mitigation: 'Date one two-spoon item into that week, even a small one; deserts need an oasis more than they need heroics.',
      });
    }
  }
  return projections;
}

/** Prose rendering of one projection. */
export function energyDesertDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function energyDesertPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = energyDesertRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function energyDesertBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = energyDesertProject(items, attempts, now);
  const pressure = energyDesertPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + energyDesertProjector.name + ' over the next ' + String(energyDesertHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function energyDesertTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = energyDesertHorizonEnd(now);
  const days = Math.max(1, energyDesertHorizonDays);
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
export function energyDesertTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function energyDesertDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function energyDesertEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function energyDesertSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = energyDesertTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function energyDesertWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function energyDesertScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= energyDesertHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function energyDesertBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function energyDesertWindowLabel(now: number): string {
  const end = new Date(energyDesertHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(energyDesertHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function energyDesertMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = energyDesertProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const energyDesertExample = {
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
  note: "Energy Desert fires on this shape: Low-energy days are guaranteed; a horizon without light work turns them into guilt days.",
};

/** Flat export row for notebooks and dashboards. */
export function energyDesertExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function energyDesertComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = energyDesertPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? energyDesertProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + energyDesertProjector.id;
  return { mine, verdict };
}
