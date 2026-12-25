import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Migration Window Storm: Watches attempt pressure around a migration window and warns when churn and slow attempts storm the calendar. */
export const migrationWindowStormProjector: ProjectorSpec = {
  id: "migration-window-storm",
  name: "Migration Window Storm",
  description: "Watches attempt pressure around a migration window and warns when churn and slow attempts storm the calendar.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const migrationWindowStormSeverity = "info" as const;

/** How far ahead this projector looks, in days. */
export const migrationWindowStormHorizonDays = 3;

/** Usage note. */
export const migrationWindowStormNote: string = "Migrations generate their own weather; scheduling anything else through the storm wastes the attempts it eats.";

/** Horizon end this projector looks toward, given now. */
export function migrationWindowStormHorizonEnd(now: number): number {
  return now + migrationWindowStormHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const migrationWindowStormNominalSpoonsPerDay = 6;

/** Mode bridge: this projector reuses the 'calendar' body; its origin-mode helpers alias to this file’s own exports. */
const calendarStormSeverity = migrationWindowStormSeverity;
const calendarStormHorizonEnd = migrationWindowStormHorizonEnd;
const calendarStormHorizonDays = migrationWindowStormHorizonDays;
const calendarStormMitigationFor = migrationWindowStormMitigationFor;
const calendarStormNominalSpoonsPerDay = migrationWindowStormNominalSpoonsPerDay;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function migrationWindowStormRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const windowMs = 48 * 3_600_000;
  const churn = attempts.filter((attempt) => attempt.at >= now - windowMs && attempt.at <= now + windowMs).length;
  return Math.min(1, churn / 20);
}

/** Mitigation prose for one contributing item. */
export function migrationWindowStormMitigationFor(item: RunwayItem): string {
  return item.title + " waits for the next quiet window; scheduling through a storm wastes the attempt it eats.";
}

/** Forward projection: watches attempt pressure around a migration window and warns when churn and slow attempts storm the calendar. */
export function migrationWindowStormProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const windowMs = 24 * 3_600_000;
  const recent = attempts.filter((attempt) => attempt.at >= now - windowMs && attempt.at <= now + windowMs);
  const slow = recent.filter((attempt) => attempt.latencyMs > 3000);
  if (recent.length >= 12) {
    const classes = [...new Set(recent.map((attempt) => attempt.actionClass))].slice(0, 3).join(', ');
    projections.push({
      id: makeProjectionId("migration-window-storm", projections.length),
      projectorId: "migration-window-storm",
      at: now,
      severity: recent.length >= 20 ? 'critical' : calendarStormSeverity,
      title: String(recent.length) + ' attempts churn inside a 48h storm window',
      detail: String(slow.length) + ' attempts ran over three seconds; classes ' + classes + ' dominate the churn.',
      mitigation: 'Batch about ' + String(Math.ceil(recent.length / 3)) + ' of these attempts into one scheduled block instead of drip-firing them.',
    });
  }
  const dated = items.filter((item) => item.dueAt !== null && item.progress < 1 && item.dueAt >= now && item.dueAt <= calendarStormHorizonEnd(now));
  if (dated.length >= 4 && recent.length >= 6) {
    projections.push({
      id: makeProjectionId("migration-window-storm", projections.length),
      projectorId: "migration-window-storm",
      at: now,
      severity: calendarStormSeverity,
      title: String(dated.length) + ' dated items collide with attempt churn',
      detail: dated.slice(0, 3).map((item) => item.title).join('; ') + ' are due while the attempt flow is this dense.',
      mitigation: 'Freeze new attempts on the busiest due day and hold them for the next quiet window.',
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function migrationWindowStormDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function migrationWindowStormPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = migrationWindowStormRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function migrationWindowStormBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = migrationWindowStormProject(items, attempts, now);
  const pressure = migrationWindowStormPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + migrationWindowStormProjector.name + ' over the next ' + String(migrationWindowStormHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function migrationWindowStormTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = migrationWindowStormHorizonEnd(now);
  const days = Math.max(1, migrationWindowStormHorizonDays);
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
export function migrationWindowStormTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function migrationWindowStormDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function migrationWindowStormEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function migrationWindowStormSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = migrationWindowStormTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function migrationWindowStormWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function migrationWindowStormScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= migrationWindowStormHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function migrationWindowStormBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function migrationWindowStormWindowLabel(now: number): string {
  const end = new Date(migrationWindowStormHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(migrationWindowStormHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function migrationWindowStormMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = migrationWindowStormProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const migrationWindowStormExample = {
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
  note: "Migration Window Storm fires on this shape: Migrations generate their own weather; scheduling anything else through the storm wastes the attempts it eats.",
};

/** Flat export row for notebooks and dashboards. */
export function migrationWindowStormExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function migrationWindowStormComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = migrationWindowStormPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? migrationWindowStormProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + migrationWindowStormProjector.id;
  return { mine, verdict };
}
