import type { InteractionFeedbackKindValue } from '../types';

/** Implicit Consistency: Repeated unremarked behavior slowly hardens into preference. */
export const implicitConsistencyModeId = 'implicit-consistency';
export const implicitConsistencyFeedbackKind: InteractionFeedbackKindValue = 'accepted';
export const implicitConsistencyDeltaPerEvent: number = 0.02;
export const implicitConsistencyDailyCap = 60;
export const implicitConsistencyDecayPerDay: number = 0.004;

/** Apply one event to a weight in 0..1, clamped. */
export function implicitConsistencyApply(weight: number, magnitude: number): number {
  const effective = implicitConsistencyDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function implicitConsistencyDecay(weight: number, days: number): number {
  if (implicitConsistencyDecayPerDay === 0) return weight;
  const drifted = weight - implicitConsistencyDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function implicitConsistencyCapCheck(appliesToday: number): boolean {
  return appliesToday < implicitConsistencyDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function implicitConsistencyTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = implicitConsistencyApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function implicitConsistencyCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function implicitConsistencyLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${implicitConsistencyModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function implicitConsistencyApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = implicitConsistencyApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function implicitConsistencyHalfLife(weight: number): number {
  return implicitConsistencyDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / implicitConsistencyDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function implicitConsistencySimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = implicitConsistencyDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = implicitConsistencyApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function implicitConsistencyBounds(): Readonly<Record<string, number>> {
  return { delta: implicitConsistencyDeltaPerEvent, dailyCap: implicitConsistencyDailyCap, decayPerDay: implicitConsistencyDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function implicitConsistencyStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = implicitConsistencyApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function implicitConsistencyEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > implicitConsistencyDailyCap;
  const effective = capped ? implicitConsistencyDailyCap : eventsPerDay;
  const dailyGain = effective * implicitConsistencyDeltaPerEvent;
  if (implicitConsistencyDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / implicitConsistencyDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function implicitConsistencyEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(implicitConsistencyDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function implicitConsistencyDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > implicitConsistencyDailyCap;
  const effective = Math.min(eventsPerDay, implicitConsistencyDailyCap);
  return { gainPerDay: effective * implicitConsistencyDeltaPerEvent, capped };
}

/** Note. */
export const implicitConsistencyNote: string = "Consistency across days weighs more than volume inside one day.";
