import type { InteractionFeedbackKindValue } from '../types';

/** Contradict Resolve: When evidence conflicts, newer higher-confidence evidence wins. */
export const contradictResolveModeId = 'contradict-resolve';
export const contradictResolveFeedbackKind: InteractionFeedbackKindValue = 'accepted';
export const contradictResolveDeltaPerEvent: number = 0.05;
export const contradictResolveDailyCap = 12;
export const contradictResolveDecayPerDay: number = 0.003;

/** Apply one event to a weight in 0..1, clamped. */
export function contradictResolveApply(weight: number, magnitude: number): number {
  const effective = contradictResolveDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function contradictResolveDecay(weight: number, days: number): number {
  if (contradictResolveDecayPerDay === 0) return weight;
  const drifted = weight - contradictResolveDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function contradictResolveCapCheck(appliesToday: number): boolean {
  return appliesToday < contradictResolveDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function contradictResolveTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = contradictResolveApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function contradictResolveCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function contradictResolveLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${contradictResolveModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function contradictResolveApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = contradictResolveApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function contradictResolveHalfLife(weight: number): number {
  return contradictResolveDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / contradictResolveDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function contradictResolveSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = contradictResolveDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = contradictResolveApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function contradictResolveBounds(): Readonly<Record<string, number>> {
  return { delta: contradictResolveDeltaPerEvent, dailyCap: contradictResolveDailyCap, decayPerDay: contradictResolveDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function contradictResolveStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = contradictResolveApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function contradictResolveEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > contradictResolveDailyCap;
  const effective = capped ? contradictResolveDailyCap : eventsPerDay;
  const dailyGain = effective * contradictResolveDeltaPerEvent;
  if (contradictResolveDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / contradictResolveDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function contradictResolveEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(contradictResolveDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function contradictResolveDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > contradictResolveDailyCap;
  const effective = Math.min(eventsPerDay, contradictResolveDailyCap);
  return { gainPerDay: effective * contradictResolveDeltaPerEvent, capped };
}

/** Note. */
export const contradictResolveNote: string = "The old value is kept as history, never silently deleted.";
