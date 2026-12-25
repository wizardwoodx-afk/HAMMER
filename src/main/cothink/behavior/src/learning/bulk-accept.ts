import type { InteractionFeedbackKindValue } from '../types';

/** Bulk Accept Mode: Many accepts in one sitting weigh less per item than the sum of singles. */
export const bulkAcceptModeId = 'bulk-accept';
export const bulkAcceptFeedbackKind: InteractionFeedbackKindValue = 'accepted';
export const bulkAcceptDeltaPerEvent: number = 0.05;
export const bulkAcceptDailyCap = 30;
export const bulkAcceptDecayPerDay: number = 0.008;

/** Apply one event to a weight in 0..1, clamped. */
export function bulkAcceptApply(weight: number, magnitude: number): number {
  const effective = bulkAcceptDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function bulkAcceptDecay(weight: number, days: number): number {
  if (bulkAcceptDecayPerDay === 0) return weight;
  const drifted = weight - bulkAcceptDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function bulkAcceptCapCheck(appliesToday: number): boolean {
  return appliesToday < bulkAcceptDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function bulkAcceptTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = bulkAcceptApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function bulkAcceptCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function bulkAcceptLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${bulkAcceptModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function bulkAcceptApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = bulkAcceptApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function bulkAcceptHalfLife(weight: number): number {
  return bulkAcceptDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / bulkAcceptDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function bulkAcceptSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
  const byDay = new Map<number, number[]>();
  for (const entry of schedule) {
    const list = byDay.get(entry.day) ?? [];
    list.push(entry.magnitude);
    byDay.set(entry.day, list);
  }
  const days = [...byDay.keys()].sort((a, b) => a - b);
  let current = weight;
  const path: number[] = [current];
  let lastDay = 0;
  for (const day of days) {
    current = bulkAcceptDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = bulkAcceptApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function bulkAcceptBounds(): Readonly<Record<string, number>> {
  return { delta: bulkAcceptDeltaPerEvent, dailyCap: bulkAcceptDailyCap, decayPerDay: bulkAcceptDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function bulkAcceptStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = bulkAcceptApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function bulkAcceptEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > bulkAcceptDailyCap;
  const effective = capped ? bulkAcceptDailyCap : eventsPerDay;
  const dailyGain = effective * bulkAcceptDeltaPerEvent;
  if (bulkAcceptDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / bulkAcceptDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function bulkAcceptEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(bulkAcceptDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function bulkAcceptDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > bulkAcceptDailyCap;
  const effective = Math.min(eventsPerDay, bulkAcceptDailyCap);
  return { gainPerDay: effective * bulkAcceptDeltaPerEvent, capped };
}

/** Note. */
export const bulkAcceptNote: string = "Bulk sessions are mood-heavy; the per-item weight shrinks so one enthusiastic sweep cannot rewire the profile.";
