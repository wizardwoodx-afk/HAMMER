import type { InteractionFeedbackKindValue } from '../types';

/** Snooze Hold Mode: A snoozed suggestion holds its weight neutral: timing was wrong, not the idea. */
export const snoozeHoldModeId = 'snooze-hold';
export const snoozeHoldFeedbackKind: InteractionFeedbackKindValue = 'ignored';
export const snoozeHoldDeltaPerEvent: number = -0.01;
export const snoozeHoldDailyCap = 25;
export const snoozeHoldDecayPerDay: number = 0.002;

/** Apply one event to a weight in 0..1, clamped. */
export function snoozeHoldApply(weight: number, magnitude: number): number {
  const effective = snoozeHoldDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function snoozeHoldDecay(weight: number, days: number): number {
  if (snoozeHoldDecayPerDay === 0) return weight;
  const drifted = weight - snoozeHoldDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function snoozeHoldCapCheck(appliesToday: number): boolean {
  return appliesToday < snoozeHoldDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function snoozeHoldTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = snoozeHoldApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function snoozeHoldCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function snoozeHoldLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${snoozeHoldModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function snoozeHoldApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = snoozeHoldApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function snoozeHoldHalfLife(weight: number): number {
  return snoozeHoldDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / snoozeHoldDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function snoozeHoldSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = snoozeHoldDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = snoozeHoldApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function snoozeHoldBounds(): Readonly<Record<string, number>> {
  return { delta: snoozeHoldDeltaPerEvent, dailyCap: snoozeHoldDailyCap, decayPerDay: snoozeHoldDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function snoozeHoldStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = snoozeHoldApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function snoozeHoldEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > snoozeHoldDailyCap;
  const effective = capped ? snoozeHoldDailyCap : eventsPerDay;
  const dailyGain = effective * snoozeHoldDeltaPerEvent;
  if (snoozeHoldDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / snoozeHoldDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function snoozeHoldEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(snoozeHoldDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function snoozeHoldDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > snoozeHoldDailyCap;
  const effective = Math.min(eventsPerDay, snoozeHoldDailyCap);
  return { gainPerDay: effective * snoozeHoldDeltaPerEvent, capped };
}

/** Note. */
export const snoozeHoldNote: string = "Snooze is deferred consent; the pattern keeps its strength and tries again in the next lane.";
