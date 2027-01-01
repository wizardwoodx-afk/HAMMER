import type { InteractionFeedbackKindValue } from '../types';

/** Weekend Edit Mode: Edits made on weekends weigh differently: rest context, not work context. */
export const weekendEditModeId = 'weekend-edit';
export const weekendEditFeedbackKind: InteractionFeedbackKindValue = 'edited';
export const weekendEditDeltaPerEvent: number = -0.06;
export const weekendEditDailyCap = 10;
export const weekendEditDecayPerDay: number = 0.004;

/** Apply one event to a weight in 0..1, clamped. */
export function weekendEditApply(weight: number, magnitude: number): number {
  const effective = weekendEditDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function weekendEditDecay(weight: number, days: number): number {
  if (weekendEditDecayPerDay === 0) return weight;
  const drifted = weight - weekendEditDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function weekendEditCapCheck(appliesToday: number): boolean {
  return appliesToday < weekendEditDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function weekendEditTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = weekendEditApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function weekendEditCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function weekendEditLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${weekendEditModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function weekendEditApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = weekendEditApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function weekendEditHalfLife(weight: number): number {
  return weekendEditDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / weekendEditDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function weekendEditSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = weekendEditDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = weekendEditApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function weekendEditBounds(): Readonly<Record<string, number>> {
  return { delta: weekendEditDeltaPerEvent, dailyCap: weekendEditDailyCap, decayPerDay: weekendEditDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function weekendEditStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = weekendEditApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function weekendEditEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > weekendEditDailyCap;
  const effective = capped ? weekendEditDailyCap : eventsPerDay;
  const dailyGain = effective * weekendEditDeltaPerEvent;
  if (weekendEditDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / weekendEditDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function weekendEditEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(weekendEditDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function weekendEditDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > weekendEditDailyCap;
  const effective = Math.min(eventsPerDay, weekendEditDailyCap);
  return { gainPerDay: effective * weekendEditDeltaPerEvent, capped };
}

/** Note. */
export const weekendEditNote: string = "A weekend edit often means the weekday register leaked into personal time; dampen gently and re-check on Monday.";
