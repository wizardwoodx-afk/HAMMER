import type { InteractionFeedbackKindValue } from '../types';

/** Cold Start: Bootstrap priors before evidence exists, retired as samples arrive. */
export const coldStartModeId = 'cold-start';
export const coldStartFeedbackKind: InteractionFeedbackKindValue = 'accepted';
export const coldStartDeltaPerEvent: number = 0.04;
export const coldStartDailyCap = 30;
export const coldStartDecayPerDay: number = 0.02;

/** Apply one event to a weight in 0..1, clamped. */
export function coldStartApply(weight: number, magnitude: number): number {
  const effective = coldStartDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function coldStartDecay(weight: number, days: number): number {
  if (coldStartDecayPerDay === 0) return weight;
  const drifted = weight - coldStartDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function coldStartCapCheck(appliesToday: number): boolean {
  return appliesToday < coldStartDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function coldStartTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = coldStartApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function coldStartCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function coldStartLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${coldStartModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function coldStartApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = coldStartApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function coldStartHalfLife(weight: number): number {
  return coldStartDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / coldStartDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function coldStartSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = coldStartDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = coldStartApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function coldStartBounds(): Readonly<Record<string, number>> {
  return { delta: coldStartDeltaPerEvent, dailyCap: coldStartDailyCap, decayPerDay: coldStartDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function coldStartStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = coldStartApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function coldStartEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > coldStartDailyCap;
  const effective = capped ? coldStartDailyCap : eventsPerDay;
  const dailyGain = effective * coldStartDeltaPerEvent;
  if (coldStartDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / coldStartDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function coldStartEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(coldStartDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function coldStartDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > coldStartDailyCap;
  const effective = Math.min(eventsPerDay, coldStartDailyCap);
  return { gainPerDay: effective * coldStartDeltaPerEvent, capped };
}

/** Note. */
export const coldStartNote: string = "Priors are labeled inferred and lose confidence with every real sample.";
