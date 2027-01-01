import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Knowledge Staleness: Flags undated docs and notes whose scale promised more lifetime than they got. */
export const knowledgeStalenessProjector: ProjectorSpec = {
  id: "knowledge-staleness",
  name: "Knowledge Staleness",
  description: "Flags undated docs and notes whose scale promised more lifetime than they got.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const knowledgeStalenessSeverity = "info" as const;

/** How far ahead this projector looks, in days. */
export const knowledgeStalenessHorizonDays = 14;

/** Usage note. */
export const knowledgeStalenessNote: string = "A document nobody has touched since its scale expired is either an archive candidate or a lie the wiki still tells.";

/** Horizon end this projector looks toward, given now. */
export function knowledgeStalenessHorizonEnd(now: number): number {
  return now + knowledgeStalenessHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const knowledgeStalenessNominalSpoonsPerDay = 6;

/** Mode bridge: this projector reuses the 'stale' body; its origin-mode helpers alias to this file’s own exports. */
const staleScaleSeverity = knowledgeStalenessSeverity;
const staleScaleHorizonEnd = knowledgeStalenessHorizonEnd;
const staleScaleHorizonDays = knowledgeStalenessHorizonDays;
const staleScaleMitigationFor = knowledgeStalenessMitigationFor;
const staleScaleNominalSpoonsPerDay = knowledgeStalenessNominalSpoonsPerDay;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function knowledgeStalenessRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const stale = items.filter((item) => item.progress < 1 && item.dueAt === null && (item.scale === 'week' || item.scale === 'month') && item.spoonCost >= 3).length;
  return Math.min(1, stale / 5);
}

/** Mitigation prose for one contributing item. */
export function knowledgeStalenessMitigationFor(item: RunwayItem): string {
  return item.title + " gets a week and a date, or moves up to month scale; scale without a date is decoration.";
}

/** Forward projection: Flags undated docs and notes whose scale promised more lifetime than they got. */
export function knowledgeStalenessProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const stale = items.filter((item) => item.progress < 1 && item.dueAt === null && (item.scale === 'week' || item.scale === 'month') && item.spoonCost >= 3);
  if (stale.length >= 2) {
    const spoons = stale.reduce((sum, item) => sum + item.spoonCost, 0);
    projections.push({
      id: makeProjectionId("knowledge-staleness", projections.length),
      projectorId: "knowledge-staleness",
      at: now,
      severity: stale.length >= 5 ? 'critical' : staleScaleSeverity,
      title: String(stale.length) + ' undated week-scale items have outlived their scale',
      detail: stale.slice(0, 4).map((item) => item.title).join('; ') + ' — a week-scale item without a week is a decoration, and these cost ' + spoons.toFixed(1) + ' spoons of decoration.',
      mitigation: 'Date each one into a named week, or move it up to month scale where it can breathe.',
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function knowledgeStalenessDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function knowledgeStalenessPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = knowledgeStalenessRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function knowledgeStalenessBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = knowledgeStalenessProject(items, attempts, now);
  const pressure = knowledgeStalenessPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + knowledgeStalenessProjector.name + ' over the next ' + String(knowledgeStalenessHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function knowledgeStalenessTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = knowledgeStalenessHorizonEnd(now);
  const days = Math.max(1, knowledgeStalenessHorizonDays);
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
export function knowledgeStalenessTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function knowledgeStalenessDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function knowledgeStalenessEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function knowledgeStalenessSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = knowledgeStalenessTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function knowledgeStalenessWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function knowledgeStalenessScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= knowledgeStalenessHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function knowledgeStalenessBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function knowledgeStalenessWindowLabel(now: number): string {
  const end = new Date(knowledgeStalenessHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(knowledgeStalenessHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function knowledgeStalenessMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = knowledgeStalenessProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const knowledgeStalenessExample = {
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
  note: "Knowledge Staleness fires on this shape: A document nobody has touched since its scale expired is either an archive candidate or a lie the wiki still tells.",
};

/** Flat export row for notebooks and dashboards. */
export function knowledgeStalenessExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function knowledgeStalenessComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = knowledgeStalenessPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? knowledgeStalenessProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + knowledgeStalenessProjector.id;
  return { mine, verdict };
}
