import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Launch Crunch: Finds launch-adjacent items whose due dates cluster into the same day-window as the launch itself. */
export const launchCrunchProjector: ProjectorSpec = {
  id: "launch-crunch",
  name: "Launch Crunch",
  description: "Finds launch-adjacent items whose due dates cluster into the same day-window as the launch itself.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const launchCrunchSeverity = "warning" as const;

/** How far ahead this projector looks, in days. */
export const launchCrunchHorizonDays = 7;

/** Usage note. */
export const launchCrunchNote: string = "Launch weeks break the same way deadline weeks do: three items scheduled into one day that had room for one.";

/** Horizon end this projector looks toward, given now. */
export function launchCrunchHorizonEnd(now: number): number {
  return now + launchCrunchHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const launchCrunchNominalSpoonsPerDay = 8;

/** Mode bridge: this projector reuses the 'collision' body; its origin-mode helpers alias to this file’s own exports. */
const deadlineCollisionSeverity = launchCrunchSeverity;
const deadlineCollisionHorizonEnd = launchCrunchHorizonEnd;
const deadlineCollisionHorizonDays = launchCrunchHorizonDays;
const deadlineCollisionMitigationFor = launchCrunchMitigationFor;
const deadlineCollisionNominalSpoonsPerDay = launchCrunchNominalSpoonsPerDay;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function launchCrunchRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const horizonEnd = launchCrunchHorizonEnd(now);
  const dated = items
    .filter((item) => item.dueAt !== null && item.progress < 1 && item.dueAt >= now && item.dueAt <= horizonEnd)
    .sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0));
  let collisions = 0;
  for (let i = 1; i < dated.length; i++) {
    if ((dated[i].dueAt ?? 0) - (dated[i - 1].dueAt ?? 0) <= 86_400_000) collisions++;
  }
  return Math.min(1, collisions / 4);
}

/** Mitigation prose for one contributing item. */
export function launchCrunchMitigationFor(item: RunwayItem): string {
  return item.title + " keeps only its own morning; the rest of it moves to the next free day so the collision day holds one deadline.";
}

/** Forward projection: finds launch-adjacent items whose due dates cluster into the same day-window as the launch itself. */
export function launchCrunchProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const horizonEnd = deadlineCollisionHorizonEnd(now);
  const dated = items
    .filter((item) => item.dueAt !== null && item.progress < 1 && item.dueAt >= now && item.dueAt <= horizonEnd)
    .sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0));
  let cluster: RunwayItem[] = [];
  const flush = (): void => {
    if (cluster.length < 2) return;
    const load = cluster.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
    const day = new Date(cluster[0].dueAt ?? now).toISOString().slice(0, 10);
    const worst = cluster[cluster.length - 1];
    projections.push({
      id: makeProjectionId("launch-crunch", projections.length),
      projectorId: "launch-crunch",
      at: now,
      severity: cluster.length >= 3 || load > 12 ? 'critical' : deadlineCollisionSeverity,
      title: String(cluster.length) + ' deadlines collide on ' + day,
      detail: cluster.map((item) => item.title + ' (' + item.spoonCost.toFixed(1) + ' spoons)').join('; ') + ' — ' + load.toFixed(1) + ' spoons land on one day, on top of ' + String(attempts.length) + ' attempts already in flight.',
      mitigation: 'Move ' + worst.title + ' at least one day, or split its remaining ' + Math.round((1 - worst.progress) * 100) + '% into a morning step.',
    });
  };
  for (const item of dated) {
    const lastDue = cluster.length > 0 ? cluster[cluster.length - 1].dueAt ?? now : Number.NaN;
    if (cluster.length > 0 && (item.dueAt ?? now) - lastDue <= 86_400_000) cluster.push(item);
    else { flush(); cluster = [item]; }
  }
  flush();
  return projections;
}

/** Prose rendering of one projection. */
export function launchCrunchDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function launchCrunchPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = launchCrunchRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function launchCrunchBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = launchCrunchProject(items, attempts, now);
  const pressure = launchCrunchPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + launchCrunchProjector.name + ' over the next ' + String(launchCrunchHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function launchCrunchTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = launchCrunchHorizonEnd(now);
  const days = Math.max(1, launchCrunchHorizonDays);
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
export function launchCrunchTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function launchCrunchDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function launchCrunchEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function launchCrunchSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = launchCrunchTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function launchCrunchWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function launchCrunchScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= launchCrunchHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function launchCrunchBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function launchCrunchWindowLabel(now: number): string {
  const end = new Date(launchCrunchHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(launchCrunchHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function launchCrunchMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = launchCrunchProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const launchCrunchExample = {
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
  note: "Launch Crunch fires on this shape: Launch weeks break the same way deadline weeks do: three items scheduled into one day that had room for one.",
};

/** Flat export row for notebooks and dashboards. */
export function launchCrunchExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function launchCrunchComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = launchCrunchPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? launchCrunchProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + launchCrunchProjector.id;
  return { mine, verdict };
}
