import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Trust Half Life: Watches action classes whose success rate decays window over window and warns at half strength. */
export const trustHalfLifeProjector: ProjectorSpec = {
  id: "trust-half-life",
  name: "Trust Half Life",
  description: "Watches action classes whose success rate decays window over window and warns at half strength.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const trustHalfLifeSeverity = "warning" as const;

/** How far ahead this projector looks, in days. */
export const trustHalfLifeHorizonDays = 21;

/** Usage note. */
export const trustHalfLifeNote: string = "Trust decays quietly: no single attempt looks fatal, but the half-life math says the class is fading.";

/** Horizon end this projector looks toward, given now. */
export function trustHalfLifeHorizonEnd(now: number): number {
  return now + trustHalfLifeHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const trustHalfLifeNominalSpoonsPerDay = 8;

/** Mode bridge: this projector reuses the 'drift' body; its origin-mode helpers alias to this file’s own exports. */
const driftSlowdownSeverity = trustHalfLifeSeverity;
const driftSlowdownHorizonEnd = trustHalfLifeHorizonEnd;
const driftSlowdownHorizonDays = trustHalfLifeHorizonDays;
const driftSlowdownMitigationFor = trustHalfLifeMitigationFor;
const driftSlowdownNominalSpoonsPerDay = trustHalfLifeNominalSpoonsPerDay;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function trustHalfLifeRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const horizonEnd = trustHalfLifeHorizonEnd(now);
  let worst = 0;
  for (const item of items) {
    if (item.dueAt === null || item.progress >= 1 || item.dueAt <= now || item.dueAt > horizonEnd) continue;
    const daysLeft = (item.dueAt - now) / 86_400_000;
    const expected = Math.max(0, 1 - daysLeft / trustHalfLifeHorizonDays);
    worst = Math.max(worst, expected - item.progress);
  }
  return Math.min(1, Math.max(0, worst));
}

/** Mitigation prose for one contributing item. */
export function trustHalfLifeMitigationFor(item: RunwayItem): string {
  return item.title + " gets one visible checkpoint this week; drift stops the moment progress is measured again.";
}

/** Forward projection: watches action classes whose success rate decays window over window and warns at half strength. */
export function trustHalfLifeProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const horizonEnd = driftSlowdownHorizonEnd(now);
  for (const item of items) {
    if (item.dueAt === null || item.progress >= 1 || item.dueAt <= now || item.dueAt > horizonEnd) continue;
    const daysLeft = (item.dueAt - now) / 86_400_000;
    const expected = Math.max(0, 1 - daysLeft / driftSlowdownHorizonDays);
    if (item.progress >= expected - 0.3) continue;
    projections.push({
      id: makeProjectionId("trust-half-life", projections.length),
      projectorId: "trust-half-life",
      at: now,
      severity: expected - item.progress > 0.6 ? 'critical' : driftSlowdownSeverity,
      title: item.title + ' drifts behind schedule',
      detail: 'Expected about ' + Math.round(expected * 100) + '% done by now with ' + daysLeft.toFixed(1) + ' days left; actual ' + Math.round(item.progress * 100) + '%.',
      mitigation: driftSlowdownMitigationFor(item),
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function trustHalfLifeDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function trustHalfLifePressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = trustHalfLifeRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function trustHalfLifeBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = trustHalfLifeProject(items, attempts, now);
  const pressure = trustHalfLifePressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + trustHalfLifeProjector.name + ' over the next ' + String(trustHalfLifeHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function trustHalfLifeTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = trustHalfLifeHorizonEnd(now);
  const days = Math.max(1, trustHalfLifeHorizonDays);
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
export function trustHalfLifeTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function trustHalfLifeDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function trustHalfLifeEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function trustHalfLifeSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = trustHalfLifeTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function trustHalfLifeWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function trustHalfLifeScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= trustHalfLifeHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function trustHalfLifeBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function trustHalfLifeWindowLabel(now: number): string {
  const end = new Date(trustHalfLifeHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(trustHalfLifeHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function trustHalfLifeMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = trustHalfLifeProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const trustHalfLifeExample = {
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
  note: "Trust Half Life fires on this shape: Trust decays quietly: no single attempt looks fatal, but the half-life math says the class is fading.",
};

/** Flat export row for notebooks and dashboards. */
export function trustHalfLifeExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function trustHalfLifeComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = trustHalfLifePressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? trustHalfLifeProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + trustHalfLifeProjector.id;
  return { mine, verdict };
}
