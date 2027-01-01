import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Focus Fragmentation Projector: Detects days where heavy and tiny items interleave until no deep block survives. */
export const focusFragmentationProjectorProjector: ProjectorSpec = {
  id: "focus-fragmentation-projector",
  name: "Focus Fragmentation Projector",
  description: "Detects days where heavy and tiny items interleave until no deep block survives.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const focusFragmentationProjectorSeverity = "info" as const;

/** How far ahead this projector looks, in days. */
export const focusFragmentationProjectorHorizonDays = 7;

/** Usage note. */
export const focusFragmentationProjectorNote: string = "The plan can look full and still produce nothing: interleaving is fragmentation with a calendar excuse.";

/** Horizon end this projector looks toward, given now. */
export function focusFragmentationProjectorHorizonEnd(now: number): number {
  return now + focusFragmentationProjectorHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const focusFragmentationProjectorNominalSpoonsPerDay = 8;

/** Mode bridge: this projector reuses the 'focus' body; its origin-mode helpers alias to this file’s own exports. */
const focusFractureSeverity = focusFragmentationProjectorSeverity;
const focusFractureHorizonEnd = focusFragmentationProjectorHorizonEnd;
const focusFractureHorizonDays = focusFragmentationProjectorHorizonDays;
const focusFractureMitigationFor = focusFragmentationProjectorMitigationFor;
const focusFractureNominalSpoonsPerDay = focusFragmentationProjectorNominalSpoonsPerDay;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function focusFragmentationProjectorRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const dated = items.filter((item) => item.dueAt !== null && item.progress < 1).sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0));
  let fractures = 0;
  for (let i = 1; i < dated.length; i++) {
    const cheapest = Math.min(dated[i - 1].spoonCost, dated[i].spoonCost);
    const heaviest = Math.max(dated[i - 1].spoonCost, dated[i].spoonCost);
    if (cheapest <= 2 && heaviest >= 6) fractures++;
  }
  return Math.min(1, fractures / 5);
}

/** Mitigation prose for one contributing item. */
export function focusFragmentationProjectorMitigationFor(item: RunwayItem): string {
  return item.title + " is paired with meeting gaps, never with deep blocks; heavy seams stay unbroken.";
}

/** Forward projection: detects days where heavy and tiny items interleave until no deep block survives. */
export function focusFragmentationProjectorProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const dated = items.filter((item) => item.dueAt !== null && item.progress < 1).sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0));
  let fractures = 0;
  for (let i = 1; i < dated.length; i++) {
    const pair = [dated[i - 1], dated[i]];
    const cheapest = Math.min(pair[0].spoonCost, pair[1].spoonCost);
    const heaviest = Math.max(pair[0].spoonCost, pair[1].spoonCost);
    if (cheapest <= 2 && heaviest >= 6) fractures++;
  }
  if (fractures >= 3) {
    projections.push({
      id: makeProjectionId("focus-fragmentation-projector", projections.length),
      projectorId: "focus-fragmentation-projector",
      at: now,
      severity: fractures >= 5 ? 'critical' : focusFractureSeverity,
      title: 'The plan fractures ' + String(fractures) + ' times between heavy and tiny work',
      detail: 'Dated items alternate between six-spoon blocks and two-spoon errands; each seam costs a restart the heavy work pays for.',
      mitigation: 'Pair tiny items with meeting gaps, never with deep blocks; keep the heavy seams unbroken.',
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function focusFragmentationProjectorDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function focusFragmentationProjectorPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = focusFragmentationProjectorRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function focusFragmentationProjectorBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = focusFragmentationProjectorProject(items, attempts, now);
  const pressure = focusFragmentationProjectorPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + focusFragmentationProjectorProjector.name + ' over the next ' + String(focusFragmentationProjectorHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function focusFragmentationProjectorTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = focusFragmentationProjectorHorizonEnd(now);
  const days = Math.max(1, focusFragmentationProjectorHorizonDays);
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
export function focusFragmentationProjectorTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function focusFragmentationProjectorDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function focusFragmentationProjectorEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function focusFragmentationProjectorSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = focusFragmentationProjectorTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function focusFragmentationProjectorWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function focusFragmentationProjectorScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= focusFragmentationProjectorHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function focusFragmentationProjectorBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function focusFragmentationProjectorWindowLabel(now: number): string {
  const end = new Date(focusFragmentationProjectorHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(focusFragmentationProjectorHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function focusFragmentationProjectorMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = focusFragmentationProjectorProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const focusFragmentationProjectorExample = {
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
  note: "Focus Fragmentation Projector fires on this shape: The plan can look full and still produce nothing: interleaving is fragmentation with a calendar excuse.",
};

/** Flat export row for notebooks and dashboards. */
export function focusFragmentationProjectorExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function focusFragmentationProjectorComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = focusFragmentationProjectorPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? focusFragmentationProjectorProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + focusFragmentationProjectorProjector.id;
  return { mine, verdict };
}
