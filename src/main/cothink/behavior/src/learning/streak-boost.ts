import type { InteractionFeedbackKindValue } from '../types';

/** Streak Boost: Consecutive accepts compound beyond the base delta. */
export const streakBoostModeId = 'streak-boost';
export const streakBoostFeedbackKind: InteractionFeedbackKindValue = 'accepted';
export const streakBoostDeltaPerEvent: number = 0.1;
export const streakBoostDailyCap = 15;
export const streakBoostDecayPerDay: number = 0.005;

/** Apply one event to a weight in 0..1, clamped. */
export function streakBoostApply(weight: number, magnitude: number): number {
  const effective = streakBoostDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function streakBoostDecay(weight: number, days: number): number {
  if (streakBoostDecayPerDay === 0) return weight;
  const drifted = weight - streakBoostDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function streakBoostCapCheck(appliesToday: number): boolean {
  return appliesToday < streakBoostDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function streakBoostTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = streakBoostApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function streakBoostCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function streakBoostLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${streakBoostModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function streakBoostApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = streakBoostApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function streakBoostHalfLife(weight: number): number {
  return streakBoostDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / streakBoostDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function streakBoostSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = streakBoostDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = streakBoostApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function streakBoostBounds(): Readonly<Record<string, number>> {
  return { delta: streakBoostDeltaPerEvent, dailyCap: streakBoostDailyCap, decayPerDay: streakBoostDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function streakBoostStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = streakBoostApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function streakBoostEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > streakBoostDailyCap;
  const effective = capped ? streakBoostDailyCap : eventsPerDay;
  const dailyGain = effective * streakBoostDeltaPerEvent;
  if (streakBoostDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / streakBoostDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function streakBoostEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(streakBoostDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function streakBoostDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > streakBoostDailyCap;
  const effective = Math.min(eventsPerDay, streakBoostDailyCap);
  return { gainPerDay: effective * streakBoostDeltaPerEvent, capped };
}

/** Note. */
export const streakBoostNote: string = "The third accept in a row is worth more than the first; streaks are trust.";
