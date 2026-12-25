import type { InteractionFeedbackKindValue } from '../types';

/** Silent Accept Mode: A draft used without comment is a quiet accept. */
export const silentAcceptModeId = 'silent-accept';
export const silentAcceptFeedbackKind: InteractionFeedbackKindValue = 'accepted';
export const silentAcceptDeltaPerEvent: number = 0.05;
export const silentAcceptDailyCap = 40;
export const silentAcceptDecayPerDay: number = 0.003;

/** Apply one event to a weight in 0..1, clamped. */
export function silentAcceptApply(weight: number, magnitude: number): number {
  const effective = silentAcceptDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function silentAcceptDecay(weight: number, days: number): number {
  if (silentAcceptDecayPerDay === 0) return weight;
  const drifted = weight - silentAcceptDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function silentAcceptCapCheck(appliesToday: number): boolean {
  return appliesToday < silentAcceptDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function silentAcceptTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = silentAcceptApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function silentAcceptCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function silentAcceptLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${silentAcceptModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function silentAcceptApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = silentAcceptApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function silentAcceptHalfLife(weight: number): number {
  return silentAcceptDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / silentAcceptDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function silentAcceptSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = silentAcceptDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = silentAcceptApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function silentAcceptBounds(): Readonly<Record<string, number>> {
  return { delta: silentAcceptDeltaPerEvent, dailyCap: silentAcceptDailyCap, decayPerDay: silentAcceptDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function silentAcceptStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = silentAcceptApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function silentAcceptEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > silentAcceptDailyCap;
  const effective = capped ? silentAcceptDailyCap : eventsPerDay;
  const dailyGain = effective * silentAcceptDeltaPerEvent;
  if (silentAcceptDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / silentAcceptDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function silentAcceptEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(silentAcceptDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function silentAcceptDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > silentAcceptDailyCap;
  const effective = Math.min(eventsPerDay, silentAcceptDailyCap);
  return { gainPerDay: effective * silentAcceptDeltaPerEvent, capped };
}

/** Note. */
export const silentAcceptNote: string = "Low weight per event, high volume: silence across many sends is still evidence.";
