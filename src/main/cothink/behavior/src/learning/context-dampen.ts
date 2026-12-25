import type { InteractionFeedbackKindValue } from '../types';

/** Context Dampen: Evidence from an unrelated context discounts instead of counts. */
export const contextDampenModeId = 'context-dampen';
export const contextDampenFeedbackKind: InteractionFeedbackKindValue = 'dismissed';
export const contextDampenDeltaPerEvent: number = -0.04;
export const contextDampenDailyCap = 25;
export const contextDampenDecayPerDay: number = 0.006;

/** Apply one event to a weight in 0..1, clamped. */
export function contextDampenApply(weight: number, magnitude: number): number {
  const effective = contextDampenDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function contextDampenDecay(weight: number, days: number): number {
  if (contextDampenDecayPerDay === 0) return weight;
  const drifted = weight - contextDampenDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function contextDampenCapCheck(appliesToday: number): boolean {
  return appliesToday < contextDampenDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function contextDampenTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = contextDampenApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function contextDampenCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function contextDampenLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${contextDampenModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function contextDampenApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = contextDampenApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function contextDampenHalfLife(weight: number): number {
  return contextDampenDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / contextDampenDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function contextDampenSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = contextDampenDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = contextDampenApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function contextDampenBounds(): Readonly<Record<string, number>> {
  return { delta: contextDampenDeltaPerEvent, dailyCap: contextDampenDailyCap, decayPerDay: contextDampenDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function contextDampenStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = contextDampenApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function contextDampenEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > contextDampenDailyCap;
  const effective = capped ? contextDampenDailyCap : eventsPerDay;
  const dailyGain = effective * contextDampenDeltaPerEvent;
  if (contextDampenDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / contextDampenDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function contextDampenEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(contextDampenDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function contextDampenDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > contextDampenDailyCap;
  const effective = Math.min(eventsPerDay, contextDampenDailyCap);
  return { gainPerDay: effective * contextDampenDeltaPerEvent, capped };
}

/** Note. */
export const contextDampenNote: string = "A chat dismissal should not fully punish an email behavior; dampen, do not delete.";
