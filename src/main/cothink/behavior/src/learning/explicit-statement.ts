import type { InteractionFeedbackKindValue } from '../types';

/** Explicit Statement: Stated preferences land at high confidence immediately. */
export const explicitStatementModeId = 'explicit-statement';
export const explicitStatementFeedbackKind: InteractionFeedbackKindValue = 'rewarded';
export const explicitStatementDeltaPerEvent: number = 0.2;
export const explicitStatementDailyCap = 5;
export const explicitStatementDecayPerDay: number = 0.002;

/** Apply one event to a weight in 0..1, clamped. */
export function explicitStatementApply(weight: number, magnitude: number): number {
  const effective = explicitStatementDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function explicitStatementDecay(weight: number, days: number): number {
  if (explicitStatementDecayPerDay === 0) return weight;
  const drifted = weight - explicitStatementDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function explicitStatementCapCheck(appliesToday: number): boolean {
  return appliesToday < explicitStatementDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function explicitStatementTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = explicitStatementApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function explicitStatementCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function explicitStatementLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${explicitStatementModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function explicitStatementApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = explicitStatementApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function explicitStatementHalfLife(weight: number): number {
  return explicitStatementDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / explicitStatementDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function explicitStatementSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = explicitStatementDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = explicitStatementApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function explicitStatementBounds(): Readonly<Record<string, number>> {
  return { delta: explicitStatementDeltaPerEvent, dailyCap: explicitStatementDailyCap, decayPerDay: explicitStatementDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function explicitStatementStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = explicitStatementApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function explicitStatementEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > explicitStatementDailyCap;
  const effective = capped ? explicitStatementDailyCap : eventsPerDay;
  const dailyGain = effective * explicitStatementDeltaPerEvent;
  if (explicitStatementDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / explicitStatementDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function explicitStatementEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(explicitStatementDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function explicitStatementDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > explicitStatementDailyCap;
  const effective = Math.min(eventsPerDay, explicitStatementDailyCap);
  return { gainPerDay: effective * explicitStatementDeltaPerEvent, capped };
}

/** Note. */
export const explicitStatementNote: string = "\"Always do X\" beats forty implicit accepts; stated beats inferred.";
