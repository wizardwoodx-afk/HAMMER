import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Review Starvation: Watches the attempt flow and warns when reviews have nothing to review — or never ran at all. */
export const reviewStarvationProjector: ProjectorSpec = {
  id: "review-starvation",
  name: "Review Starvation",
  description: "Watches the attempt flow and warns when reviews have nothing to review — or never ran at all.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const reviewStarvationSeverity = "info" as const;

/** How far ahead this projector looks, in days. */
export const reviewStarvationHorizonDays = 14;

/** Usage note. */
export const reviewStarvationNote: string = "A review loop with no attempts is a ritual, not a control.";

/** Horizon end this projector looks toward, given now. */
export function reviewStarvationHorizonEnd(now: number): number {
  return now + reviewStarvationHorizonDays * 86_400_000;
}

/** Theme risk, 0..1, for this projector’s failure mode. */
export function reviewStarvationRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const windowMs = 14 * 86_400_000;
  const recent = attempts.filter((attempt) => attempt.at >= now - windowMs).length;
  return 1 - Math.min(1, recent / 6);
}

/** Mitigation prose for one contributing item. */
export function reviewStarvationMitigationFor(item: RunwayItem): string {
  return item.title + " has no evidence yet — run one small attempt and review it honestly.";
}

/** Forward projection: watches the attempt flow and warns when reviews have nothing to review — or never ran at all. */
export function reviewStarvationProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const windowMs = 14 * 86_400_000;
  const recent = attempts.filter((attempt) => attempt.at >= now - windowMs);
  if (attempts.length === 0) {
    projections.push({
      id: makeProjectionId("review-starvation", projections.length),
      projectorId: "review-starvation",
      at: now,
      severity: 'info',
      title: 'No attempts recorded — the review loop has never closed',
      detail: 'The runway holds ' + String(items.length) + ' items but nothing has been tried, so nothing can be reviewed.',
      mitigation: 'Run one deliberate attempt this week so the next review has evidence to work with.',
    });
    return projections;
  }
  if (recent.length === 0) {
    const last = attempts[attempts.length - 1];
    projections.push({
      id: makeProjectionId("review-starvation", projections.length),
      projectorId: "review-starvation",
      at: now,
      severity: reviewStarvationSeverity,
      title: 'No attempts in the last 14 days — reviews are starving',
      detail: 'The newest attempt is from ' + new Date(last.at).toISOString().slice(0, 10) + '; the loop is technically alive and practically idle.',
      mitigation: 'Schedule a review with the journal of the last attempts before proposing anything new.',
    });
  } else if (recent.length < 3 && items.length >= 6) {
    projections.push({
      id: makeProjectionId("review-starvation", projections.length),
      projectorId: "review-starvation",
      at: now,
      severity: reviewStarvationSeverity,
      title: 'Thin attempt flow for this much runway',
      detail: String(recent.length) + ' attempts in 14 days against ' + String(items.length) + ' open items; reviews will be guessing, not checking.',
      mitigation: 'Raise the attempt floor: one small, finishable attempt per day until evidence accumulates.',
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function reviewStarvationDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function reviewStarvationPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = reviewStarvationRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function reviewStarvationBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = reviewStarvationProject(items, attempts, now);
  const pressure = reviewStarvationPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + reviewStarvationProjector.name + ' over the next ' + String(reviewStarvationHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function reviewStarvationTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = reviewStarvationHorizonEnd(now);
  const days = Math.max(1, reviewStarvationHorizonDays);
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
export function reviewStarvationTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function reviewStarvationDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function reviewStarvationEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function reviewStarvationSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = reviewStarvationTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function reviewStarvationWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function reviewStarvationScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= reviewStarvationHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function reviewStarvationBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function reviewStarvationWindowLabel(now: number): string {
  const end = new Date(reviewStarvationHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(reviewStarvationHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function reviewStarvationMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = reviewStarvationProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const reviewStarvationExample = {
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
  note: "Review Starvation fires on this shape: A review loop with no attempts is a ritual, not a control.",
};

/** Flat export row for notebooks and dashboards. */
export function reviewStarvationExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function reviewStarvationComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = reviewStarvationPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? reviewStarvationProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + reviewStarvationProjector.id;
  return { mine, verdict };
}
