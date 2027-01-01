import type { InteractionFeedbackKindValue } from '../types';

/** Streak Break: A dismissal after a streak corrects harder than a lone dismissal. */
export const streakBreakModeId = 'streak-break';
export const streakBreakFeedbackKind: InteractionFeedbackKindValue = 'dismissed';
export const streakBreakDeltaPerEvent: number = -0.15;
export const streakBreakDailyCap = 15;
export const streakBreakDecayPerDay: number = 0.005;

/** Apply one event to a weight in 0..1, clamped. */
export function streakBreakApply(weight: number, magnitude: number): number {
  const effective = streakBreakDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function streakBreakDecay(weight: number, days: number): number {
  if (streakBreakDecayPerDay === 0) return weight;
  const drifted = weight - streakBreakDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function streakBreakCapCheck(appliesToday: number): boolean {
  return appliesToday < streakBreakDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function streakBreakTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = streakBreakApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function streakBreakCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function streakBreakLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${streakBreakModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function streakBreakApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = streakBreakApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function streakBreakHalfLife(weight: number): number {
  return streakBreakDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / streakBreakDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function streakBreakSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = streakBreakDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = streakBreakApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function streakBreakBounds(): Readonly<Record<string, number>> {
  return { delta: streakBreakDeltaPerEvent, dailyCap: streakBreakDailyCap, decayPerDay: streakBreakDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function streakBreakStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = streakBreakApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function streakBreakEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > streakBreakDailyCap;
  const effective = capped ? streakBreakDailyCap : eventsPerDay;
  const dailyGain = effective * streakBreakDeltaPerEvent;
  if (streakBreakDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / streakBreakDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function streakBreakEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(streakBreakDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function streakBreakDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > streakBreakDailyCap;
  const effective = Math.min(eventsPerDay, streakBreakDailyCap);
  return { gainPerDay: effective * streakBreakDeltaPerEvent, capped };
}

/** Note. */
export const streakBreakNote: string = "Streaks raise the stakes; breaking one is real information.";
