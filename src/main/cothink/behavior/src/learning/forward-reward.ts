import type { InteractionFeedbackKindValue } from '../types';

/** Forward Reward Mode: A draft forwarded onward is the strongest compliment a draft can get. */
export const forwardRewardModeId = 'forward-reward';
export const forwardRewardFeedbackKind: InteractionFeedbackKindValue = 'rewarded';
export const forwardRewardDeltaPerEvent: number = 0.09;
export const forwardRewardDailyCap = 8;
export const forwardRewardDecayPerDay: number = 0.004;

/** Apply one event to a weight in 0..1, clamped. */
export function forwardRewardApply(weight: number, magnitude: number): number {
  const effective = forwardRewardDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function forwardRewardDecay(weight: number, days: number): number {
  if (forwardRewardDecayPerDay === 0) return weight;
  const drifted = weight - forwardRewardDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function forwardRewardCapCheck(appliesToday: number): boolean {
  return appliesToday < forwardRewardDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function forwardRewardTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = forwardRewardApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function forwardRewardCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function forwardRewardLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${forwardRewardModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function forwardRewardApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = forwardRewardApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function forwardRewardHalfLife(weight: number): number {
  return forwardRewardDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / forwardRewardDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function forwardRewardSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = forwardRewardDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = forwardRewardApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function forwardRewardBounds(): Readonly<Record<string, number>> {
  return { delta: forwardRewardDeltaPerEvent, dailyCap: forwardRewardDailyCap, decayPerDay: forwardRewardDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function forwardRewardStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = forwardRewardApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function forwardRewardEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > forwardRewardDailyCap;
  const effective = capped ? forwardRewardDailyCap : eventsPerDay;
  const dailyGain = effective * forwardRewardDeltaPerEvent;
  if (forwardRewardDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / forwardRewardDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function forwardRewardEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(forwardRewardDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function forwardRewardDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > forwardRewardDailyCap;
  const effective = Math.min(eventsPerDay, forwardRewardDailyCap);
  return { gainPerDay: effective * forwardRewardDeltaPerEvent, capped };
}

/** Note. */
export const forwardRewardNote: string = "Forwards mean the voice survived a second audience; weight it near explicit rewards and note the scope.";
