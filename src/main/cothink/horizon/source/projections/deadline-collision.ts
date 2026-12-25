import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Deadline Collision: Finds items whose due dates cluster into the same day-window and warns before the day breaks. */
export const deadlineCollisionProjector: ProjectorSpec = {
  id: "deadline-collision",
  name: "Deadline Collision",
  description: "Finds items whose due dates cluster into the same day-window and warns before the day breaks.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const deadlineCollisionSeverity = "warning" as const;

/** How far ahead this projector looks, in days. */
export const deadlineCollisionHorizonDays = 7;

/** Usage note. */
export const deadlineCollisionNote: string = "Collisions are the cheapest thing to fix a week early and the most expensive to fix a day late.";

/** Horizon end this projector looks toward, given now. */
export function deadlineCollisionHorizonEnd(now: number): number {
  return now + deadlineCollisionHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const deadlineCollisionNominalSpoonsPerDay = 8;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function deadlineCollisionRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const horizonEnd = deadlineCollisionHorizonEnd(now);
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
export function deadlineCollisionMitigationFor(item: RunwayItem): string {
  return item.title + " keeps only its own morning; the rest of it moves to the next free day so the collision day holds one deadline.";
}

/** Forward projection: finds items whose due dates cluster into the same day-window and warns before the day breaks. */
export function deadlineCollisionProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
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
      id: makeProjectionId("deadline-collision", projections.length),
      projectorId: "deadline-collision",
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
export function deadlineCollisionDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function deadlineCollisionPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = deadlineCollisionRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function deadlineCollisionBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = deadlineCollisionProject(items, attempts, now);
  const pressure = deadlineCollisionPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + deadlineCollisionProjector.name + ' over the next ' + String(deadlineCollisionHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function deadlineCollisionTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = deadlineCollisionHorizonEnd(now);
  const days = Math.max(1, deadlineCollisionHorizonDays);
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
export function deadlineCollisionTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function deadlineCollisionDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function deadlineCollisionEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function deadlineCollisionSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = deadlineCollisionTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function deadlineCollisionWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function deadlineCollisionScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= deadlineCollisionHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function deadlineCollisionBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function deadlineCollisionWindowLabel(now: number): string {
  const end = new Date(deadlineCollisionHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(deadlineCollisionHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function deadlineCollisionMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = deadlineCollisionProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const deadlineCollisionExample = {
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
  note: "Deadline Collision fires on this shape: Collisions are the cheapest thing to fix a week early and the most expensive to fix a day late.",
};

/** Flat export row for notebooks and dashboards. */
export function deadlineCollisionExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function deadlineCollisionComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = deadlineCollisionPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? deadlineCollisionProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + deadlineCollisionProjector.id;
  return { mine, verdict };
}
