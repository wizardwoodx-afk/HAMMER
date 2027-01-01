import type { InteractionFeedbackKindValue } from '../types';

/** Ignore Decay: Ignored suggestions decay slowly — attention debt, not rejection. */
export const ignoreDecayModeId = 'ignore-decay';
export const ignoreDecayFeedbackKind: InteractionFeedbackKindValue = 'ignored';
export const ignoreDecayDeltaPerEvent: number = -0.03;
export const ignoreDecayDailyCap = 30;
export const ignoreDecayDecayPerDay: number = 0.005;

/** Apply one event to a weight in 0..1, clamped. */
export function ignoreDecayApply(weight: number, magnitude: number): number {
  const effective = ignoreDecayDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function ignoreDecayDecay(weight: number, days: number): number {
  if (ignoreDecayDecayPerDay === 0) return weight;
  const drifted = weight - ignoreDecayDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function ignoreDecayCapCheck(appliesToday: number): boolean {
  return appliesToday < ignoreDecayDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function ignoreDecayTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = ignoreDecayApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function ignoreDecayCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function ignoreDecayLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${ignoreDecayModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function ignoreDecayApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = ignoreDecayApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function ignoreDecayHalfLife(weight: number): number {
  return ignoreDecayDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / ignoreDecayDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function ignoreDecaySimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = ignoreDecayDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = ignoreDecayApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function ignoreDecayBounds(): Readonly<Record<string, number>> {
  return { delta: ignoreDecayDeltaPerEvent, dailyCap: ignoreDecayDailyCap, decayPerDay: ignoreDecayDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function ignoreDecayStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = ignoreDecayApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function ignoreDecayEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > ignoreDecayDailyCap;
  const effective = capped ? ignoreDecayDailyCap : eventsPerDay;
  const dailyGain = effective * ignoreDecayDeltaPerEvent;
  if (ignoreDecayDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / ignoreDecayDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function ignoreDecayEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(ignoreDecayDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function ignoreDecayDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > ignoreDecayDailyCap;
  const effective = Math.min(eventsPerDay, ignoreDecayDailyCap);
  return { gainPerDay: effective * ignoreDecayDeltaPerEvent, capped };
}

/** Note. */
export const ignoreDecayNote: string = "Three ignores in a row escalate the dampening beyond the base rate.";
