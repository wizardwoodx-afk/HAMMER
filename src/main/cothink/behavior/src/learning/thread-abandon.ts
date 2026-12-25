import type { InteractionFeedbackKindValue } from '../types';

/** Thread Abandon Mode: A thread the user never returns to dampens the proposing pattern. */
export const threadAbandonModeId = 'thread-abandon';
export const threadAbandonFeedbackKind: InteractionFeedbackKindValue = 'ignored';
export const threadAbandonDeltaPerEvent: number = -0.04;
export const threadAbandonDailyCap = 20;
export const threadAbandonDecayPerDay: number = 0.005;

/** Apply one event to a weight in 0..1, clamped. */
export function threadAbandonApply(weight: number, magnitude: number): number {
  const effective = threadAbandonDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function threadAbandonDecay(weight: number, days: number): number {
  if (threadAbandonDecayPerDay === 0) return weight;
  const drifted = weight - threadAbandonDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function threadAbandonCapCheck(appliesToday: number): boolean {
  return appliesToday < threadAbandonDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function threadAbandonTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = threadAbandonApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function threadAbandonCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function threadAbandonLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${threadAbandonModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function threadAbandonApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = threadAbandonApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function threadAbandonHalfLife(weight: number): number {
  return threadAbandonDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / threadAbandonDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function threadAbandonSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = threadAbandonDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = threadAbandonApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function threadAbandonBounds(): Readonly<Record<string, number>> {
  return { delta: threadAbandonDeltaPerEvent, dailyCap: threadAbandonDailyCap, decayPerDay: threadAbandonDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function threadAbandonStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = threadAbandonApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function threadAbandonEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > threadAbandonDailyCap;
  const effective = capped ? threadAbandonDailyCap : eventsPerDay;
  const dailyGain = effective * threadAbandonDeltaPerEvent;
  if (threadAbandonDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / threadAbandonDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function threadAbandonEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(threadAbandonDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function threadAbandonDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > threadAbandonDailyCap;
  const effective = Math.min(eventsPerDay, threadAbandonDailyCap);
  return { gainPerDay: effective * threadAbandonDeltaPerEvent, capped };
}

/** Note. */
export const threadAbandonNote: string = "Abandonment is weaker than dismissal but louder than simple ignore.";
