import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Commitment Pileup: Counts open commitments against the horizon and calls out undated floaters hiding in the pile. */
export const commitmentPileupProjector: ProjectorSpec = {
  id: "commitment-pileup",
  name: "Commitment Pileup",
  description: "Counts open commitments against the horizon and calls out undated floaters hiding in the pile.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const commitmentPileupSeverity = "warning" as const;

/** How far ahead this projector looks, in days. */
export const commitmentPileupHorizonDays = 14;

/** Usage note. */
export const commitmentPileupNote: string = "A pile is fine until it tips; the projector finds the tipping count.";

/** Horizon end this projector looks toward, given now. */
export function commitmentPileupHorizonEnd(now: number): number {
  return now + commitmentPileupHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const commitmentPileupNominalSpoonsPerDay = 10;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function commitmentPileupRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const open = items.filter((item) => item.progress < 1).length;
  return Math.min(1, open / 16);
}

/** Mitigation prose for one contributing item. */
export function commitmentPileupMitigationFor(item: RunwayItem): string {
  return item.title + " gets a date or an explicit parking entry; commitments without dates are how piles start.";
}

/** Forward projection: counts open commitments against the horizon and calls out undated floaters hiding in the pile. */
export function commitmentPileupProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const horizonEnd = commitmentPileupHorizonEnd(now);
  const open = items.filter((item) => item.progress < 1);
  const inbound = open.filter((item) => item.dueAt !== null && item.dueAt >= now && item.dueAt <= horizonEnd);
  const undated = open.filter((item) => item.dueAt === null);
  if (open.length >= 10) {
    const floater = undated.length > 0 ? undated[0].title : 'the oldest open commitment';
    projections.push({
      id: makeProjectionId("commitment-pileup", projections.length),
      projectorId: "commitment-pileup",
      at: now,
      severity: open.length >= 16 ? 'critical' : commitmentPileupSeverity,
      title: String(open.length) + ' open commitments pile up',
      detail: String(inbound.length) + ' land inside the ' + String(commitmentPileupHorizonDays) + '-day horizon and ' + String(undated.length) + ' float undated; ' + String(attempts.length) + ' attempts are already in flight.',
      mitigation: 'Renegotiate or park ' + floater + ' before the pile tips over.',
    });
  }
  if (undated.length >= 5) {
    projections.push({
      id: makeProjectionId("commitment-pileup", projections.length),
      projectorId: "commitment-pileup",
      at: now,
      severity: commitmentPileupSeverity,
      title: String(undated.length) + ' undated commitments hide in the pile',
      detail: undated.slice(0, 4).map((item) => item.title).join('; ') + ' — undated work does not compete for days, so it never loses.',
      mitigation: 'Give each undated commitment a date or an explicit parking lot entry.',
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function commitmentPileupDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function commitmentPileupPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = commitmentPileupRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function commitmentPileupBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = commitmentPileupProject(items, attempts, now);
  const pressure = commitmentPileupPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + commitmentPileupProjector.name + ' over the next ' + String(commitmentPileupHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function commitmentPileupTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = commitmentPileupHorizonEnd(now);
  const days = Math.max(1, commitmentPileupHorizonDays);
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
export function commitmentPileupTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function commitmentPileupDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function commitmentPileupEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function commitmentPileupSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = commitmentPileupTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function commitmentPileupWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function commitmentPileupScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= commitmentPileupHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function commitmentPileupBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function commitmentPileupWindowLabel(now: number): string {
  const end = new Date(commitmentPileupHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(commitmentPileupHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function commitmentPileupMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = commitmentPileupProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const commitmentPileupExample = {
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
  note: "Commitment Pileup fires on this shape: A pile is fine until it tips; the projector finds the tipping count.",
};

/** Flat export row for notebooks and dashboards. */
export function commitmentPileupExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function commitmentPileupComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = commitmentPileupPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? commitmentPileupProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + commitmentPileupProjector.id;
  return { mine, verdict };
}
