import type { InteractionFeedbackKindValue } from '../types';

/** Drift Follow: The baseline itself drifts; learning follows at a bounded rate. */
export const driftFollowModeId = 'drift-follow';
export const driftFollowFeedbackKind: InteractionFeedbackKindValue = 'accepted';
export const driftFollowDeltaPerEvent: number = 0.01;
export const driftFollowDailyCap = 40;
export const driftFollowDecayPerDay: number = 0;

/** Apply one event to a weight in 0..1, clamped. */
export function driftFollowApply(weight: number, magnitude: number): number {
  const effective = driftFollowDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function driftFollowDecay(weight: number, days: number): number {
  if (driftFollowDecayPerDay === 0) return weight;
  const drifted = weight - driftFollowDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function driftFollowCapCheck(appliesToday: number): boolean {
  return appliesToday < driftFollowDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function driftFollowTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = driftFollowApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function driftFollowCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function driftFollowLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${driftFollowModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function driftFollowApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = driftFollowApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function driftFollowHalfLife(weight: number): number {
  return driftFollowDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / driftFollowDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function driftFollowSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = driftFollowDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = driftFollowApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function driftFollowBounds(): Readonly<Record<string, number>> {
  return { delta: driftFollowDeltaPerEvent, dailyCap: driftFollowDailyCap, decayPerDay: driftFollowDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function driftFollowStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = driftFollowApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function driftFollowEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > driftFollowDailyCap;
  const effective = capped ? driftFollowDailyCap : eventsPerDay;
  const dailyGain = effective * driftFollowDeltaPerEvent;
  if (driftFollowDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / driftFollowDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function driftFollowEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(driftFollowDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function driftFollowDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > driftFollowDailyCap;
  const effective = Math.min(eventsPerDay, driftFollowDailyCap);
  return { gainPerDay: effective * driftFollowDeltaPerEvent, capped };
}

/** Note. */
export const driftFollowNote: string = "Bounded-rate drift keeps the model current without chasing noise.";
