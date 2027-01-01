import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Deterministic projection id for one finding. */
const makeProjectionId = (key: string, index: number): string => `${key}-${index}`;

/** Energy Deficit: Compares total remaining spoons against the energy the horizon can actually supply. */
export const energyDeficitProjector: ProjectorSpec = {
  id: "energy-deficit",
  name: "Energy Deficit",
  description: "Compares total remaining spoons against the energy the horizon can actually supply.",
};

/** Base severity this projector emits (findings may escalate to critical). */
export const energyDeficitSeverity = "warning" as const;

/** How far ahead this projector looks, in days. */
export const energyDeficitHorizonDays = 14;

/** Usage note. */
export const energyDeficitNote: string = "The deficit is the difference between the plan and the person.";

/** Horizon end this projector looks toward, given now. */
export function energyDeficitHorizonEnd(now: number): number {
  return now + energyDeficitHorizonDays * 86_400_000;
}

/** Capacity model: nominal spoons available per day. */
export const energyDeficitNominalSpoonsPerDay = 8;

/** Theme risk, 0..1, for this projector’s failure mode. */
export function energyDeficitRisk(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): number {
  const load = items.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  const capacity = energyDeficitNominalSpoonsPerDay * energyDeficitHorizonDays;
  return Math.min(1, load / Math.max(1, capacity * 1.4));
}

/** Mitigation prose for one contributing item. */
export function energyDeficitMitigationFor(item: RunwayItem): string {
  return item.title + " needs a strong day: give it the best window in the horizon or push it past the edge deliberately.";
}

/** Forward projection: compares total remaining spoons against the energy the horizon can actually supply. */
export function energyDeficitProject(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const projections: Projection[] = [];
  const horizonEnd = energyDeficitHorizonEnd(now);
  const open = items.filter((item) => item.progress < 1 && (item.dueAt === null || item.dueAt <= horizonEnd));
  const load = open.reduce((sum, item) => sum + item.spoonCost * (1 - item.progress), 0);
  const capacity = energyDeficitNominalSpoonsPerDay * energyDeficitHorizonDays;
  if (load > capacity) {
    const deficit = load - capacity;
    projections.push({
      id: makeProjectionId("energy-deficit", projections.length),
      projectorId: "energy-deficit",
      at: now,
      severity: deficit > capacity * 0.5 ? 'critical' : energyDeficitSeverity,
      title: 'Horizon energy deficit: ' + deficit.toFixed(1) + ' spoons short',
      detail: 'Open work costs ' + load.toFixed(1) + ' spoons but the ' + String(energyDeficitHorizonDays) + '-day horizon supplies about ' + String(capacity) + '; ' + String(attempts.length) + ' attempts add overhead on top.',
      mitigation: 'Cut the smallest-value open item, or push one heavy item past the horizon end — on purpose, not by accident.',
    });
  }
  const heavy = open.filter((item) => item.spoonCost >= 8);
  for (const item of heavy) {
    projections.push({
      id: makeProjectionId("energy-deficit", projections.length),
      projectorId: "energy-deficit",
      at: now,
      severity: energyDeficitSeverity,
      title: 'Eight-spoon item inside the horizon: ' + item.title,
      detail: 'Costs ' + item.spoonCost.toFixed(1) + ' spoons with ' + Math.round((1 - item.progress) * 100) + '% left; it needs a strong day, not a leftover one.',
      mitigation: energyDeficitMitigationFor(item),
    });
  }
  return projections;
}

/** Prose rendering of one projection. */
export function energyDeficitDescribe(projection: Projection): string {
  const tag = projection.severity.toUpperCase();
  const mitigation = projection.mitigation === '' ? '' : ' Mitigation: ' + projection.mitigation;
  return '[' + tag + '] ' + projection.title + ' — ' + projection.detail + mitigation;
}

/** Pressure band for this projector’s theme, from its risk score. */
export function energyDeficitPressure(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): 'calm' | 'elevated' | 'storm' {
  const risk = energyDeficitRisk(items, attempts, now);
  if (risk >= 0.66) return 'storm';
  if (risk >= 0.33) return 'elevated';
  return 'calm';
}

/** One-line brief combining pressure band and finding count. */
export function energyDeficitBrief(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = energyDeficitProject(items, attempts, now);
  const pressure = energyDeficitPressure(items, attempts, now);
  return pressure.toUpperCase() + ': ' + String(findings.length) + ' finding(s) from ' + energyDeficitProjector.name + ' over the next ' + String(energyDeficitHorizonDays) + ' days.';
}

/** Remaining spoon load projected per day across the projector’s horizon. */
export function energyDeficitTrendline(items: readonly RunwayItem[], now: number): readonly number[] {
  const horizonEnd = energyDeficitHorizonEnd(now);
  const days = Math.max(1, energyDeficitHorizonDays);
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
export function energyDeficitTopFinding(projections: readonly Projection[]): Projection | null {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  let best: Projection | null = null;
  for (const projection of projections) {
    if (best === null || (rank[projection.severity] ?? 3) < (rank[best.severity] ?? 3)) best = projection;
  }
  return best;
}

/** Grouped prose digest of a projection list. */
export function energyDeficitDigest(projections: readonly Projection[]): string {
  if (projections.length === 0) return 'No findings; the theme is quiet.';
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const heads = projections.slice(0, 3).map((projection) => projection.title).join('; ');
  return String(projections.length) + ' finding(s) — ' + String(critical) + ' critical, ' + String(warning) + ' warning, ' + String(info) + ' info. Top: ' + heads + '.';
}

/** Escalation verdict for a single finding. */
export function energyDeficitEscalation(projection: Projection): 'none' | 'watch' | 'act-now' {
  if (projection.severity === 'critical') return 'act-now';
  if (projection.severity === 'warning') return 'watch';
  return 'none';
}

/** Severity counts across a projection list, with the top title attached. */
export function energyDeficitSeverityCounts(projections: readonly Projection[]): { critical: number; warning: number; info: number; topTitle: string | null } {
  const critical = projections.filter((projection) => projection.severity === 'critical').length;
  const warning = projections.filter((projection) => projection.severity === 'warning').length;
  const info = projections.filter((projection) => projection.severity === 'info').length;
  const top = energyDeficitTopFinding(projections);
  return { critical, warning, info, topTitle: top === null ? null : top.title };
}

/** Watchlist: the most severe findings as one-line strings, capped. */
export function energyDeficitWatchlist(projections: readonly Projection[], limit: number): readonly string[] {
  const rank: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };
  return [...projections]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
    .slice(0, Math.max(0, limit))
    .map((projection) => '[' + projection.severity + '] ' + projection.title);
}

/** Whether one item sits inside this projector’s scope: open, and dated inside the horizon when dated at all. */
export function energyDeficitScopes(item: RunwayItem, now: number): boolean {
  if (item.progress >= 1) return false;
  if (item.dueAt === null) return true;
  return item.dueAt >= now && item.dueAt <= energyDeficitHorizonEnd(now);
}

/** Bump a severity one notch when a compounding factor agrees. */
export function energyDeficitBumpSeverity(current: 'info' | 'warning' | 'critical', escalate: boolean): 'info' | 'warning' | 'critical' {
  if (!escalate) return current;
  const order: readonly ('info' | 'warning' | 'critical')[] = ['info', 'warning', 'critical'];
  const index = order.indexOf(current);
  return order[Math.min(order.length - 1, index + 1)];
}

/** Prose label for the window this projector watches. */
export function energyDeficitWindowLabel(now: number): string {
  const end = new Date(energyDeficitHorizonEnd(now)).toISOString().slice(0, 10);
  return 'watches ' + String(energyDeficitHorizonDays) + ' day(s) from ' + new Date(now).toISOString().slice(0, 10) + ' to ' + end;
}

/** Mitigation digest: the suggested first moves for the current findings. */
export function energyDeficitMitigationDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const findings = energyDeficitProject(items, attempts, now);
  const moves = findings.slice(0, 3).map((finding) => finding.mitigation).filter((mitigation) => mitigation !== '');
  if (moves.length === 0) return 'No mitigations needed right now.';
  return 'First moves: ' + moves.join(' ');
}

/** Worked example: items that should trip this projector. */
export const energyDeficitExample = {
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
  note: "Energy Deficit fires on this shape: The deficit is the difference between the plan and the person.",
};

/** Flat export row for notebooks and dashboards. */
export function energyDeficitExportRow(projection: Projection): Readonly<Record<string, string | number>> {
  return {
    projector: projection.projectorId,
    at: projection.at,
    severity: projection.severity,
    title: projection.title,
  };
}

/** Prose contrast between this projector’s pressure and another projector’s. */
export function energyDeficitComparePressure(otherId: string, otherPressure: 'calm' | 'elevated' | 'storm', items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): { mine: string; verdict: string } {
  const mine = energyDeficitPressure(items, attempts, now);
  const rank: Readonly<Record<string, number>> = { calm: 0, elevated: 1, storm: 2 };
  const verdict = mine === otherPressure
    ? 'both projectors read ' + mine + ' pressure'
    : (rank[mine] ?? 0) > (rank[otherPressure] ?? 0)
      ? energyDeficitProjector.id + " reads hotter than " + otherId
      : otherId + " reads hotter than " + energyDeficitProjector.id;
  return { mine, verdict };
}
