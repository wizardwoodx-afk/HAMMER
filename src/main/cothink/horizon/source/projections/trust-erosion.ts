import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Trust Erosion: Groups attempts by action class and flags classes whose success rate is falling below half. */
export const trustErosionProjector: ProjectorSpec = {
  id: "trust-erosion",
  name: "Trust Erosion",
  description: "Groups attempts by action class and flags classes whose success rate is falling below half.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const trustErosionSeverity = "warning" as const;

/** How far ahead this projector looks, in days. */
export const trustErosionHorizonDays = 14;

/** Usage note. */
export const trustErosionNote: string = "Trust is spent one failed attempt at a time and rebuilt one recovery at a time.";

/** Horizon end this projector looks toward, given now. */
export function trustErosionHorizonEnd(now: number): number {
  return now + trustErosionHorizonDays * 86_400_000;
}

/** Theme risk, 0..1, for this projector’s failure mode. */
export function trustErosionRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const classes = new Map<string, AttemptRecord[]>();
  for (const attempt of attempts) {
    const list = classes.get(attempt.actionClass) ?? [];
    list.push(attempt);
    classes.set(attempt.actionClass, list);
  }
  let worst = 0;
  for (const list of classes.values()) {
    if (list.length < 4) continue;
    const misses = list.filter((attempt) => attempt.outcome === 'failed' || attempt.outcome === 'timeout').length;
    worst = Math.max(worst, misses / list.length);
  }
  return Math.min(1, worst);
}

/** Mitigation prose for one contributing item. */
export function trustErosionMitigationFor(item: RunwayItem): string {
  return item.title + " runs under its fallback path or in shadow mode until its success rate recovers.";
}

/** Forward projection: groups attempts by action class and flags classes whose success rate is falling below half. */
export function trustErosionProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const classes = new Map<string, AttemptRecord[]>();
  for (const attempt of attempts) {
    const list = classes.get(attempt.actionClass) ?? [];
    list.push(attempt);
    classes.set(attempt.actionClass, list);
  }
  for (const [actionClass, list] of classes) {
    if (list.length < 4) continue;
    const misses = list.filter((attempt) => attempt.outcome === 'failed' || attempt.outcome === 'timeout').length;
    const rate = 1 - misses / list.length;
    if (rate >= 0.5) continue;
    const retries = list.reduce((sum, attempt) => sum + attempt.retries, 0);
    projections.push({
      id: makeProjectionId("trust-erosion", projections.length),
      projectorId: "trust-erosion",
      at: now,
      severity: rate < 0.3 ? 'critical' : trustErosionSeverity,
      title: 'Trust eroding for ' + actionClass,
      detail: String(list.length) + ' attempts with ' + Math.round(rate * 100) + '% success and ' + String(retries) + ' retries; the class is costing more than it returns.',
      mitigation: 'Quarantine ' + actionClass + ' until a recovery probe succeeds; surface the failure honestly instead of quietly retrying.',
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function trustErosionDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function trustErosionPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = trustErosionRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function trustErosionBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = trustErosionProject(items, attempts, now);
  const pressure = trustErosionPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + trustErosionProjector.name + ' over the next ' + String(trustErosionHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function trustErosionTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = trustErosionHorizonEnd(now);
  const days = Math.max(1, trustErosionHorizonDays);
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
export function trustErosionTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function trustErosionDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function trustErosionEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function trustErosionSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = trustErosionTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function trustErosionWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function trustErosionScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= trustErosionHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function trustErosionBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function trustErosionWindowLabel(now: number): string {
  const end = new Date(trustErosionHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(trustErosionHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function trustErosionMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = trustErosionProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const trustErosionExample = {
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
  note: "Trust Erosion fires on this shape: Trust is spent one failed attempt at a time and rebuilt one recovery at a time.",
};

/** Flat export row for notebooks and dashboards. */
export function trustErosionExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function trustErosionComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = trustErosionPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? trustErosionProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + trustErosionProjector.id;
  return { mine, verdict };
}
