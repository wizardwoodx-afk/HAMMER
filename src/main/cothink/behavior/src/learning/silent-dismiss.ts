import type { InteractionFeedbackKindValue } from '../types';

/** Silent Dismiss Mode: A suggestion closed without engagement is a quiet no. */
export const silentDismissModeId = 'silent-dismiss';
export const silentDismissFeedbackKind: InteractionFeedbackKindValue = 'dismissed';
export const silentDismissDeltaPerEvent: number = -0.06;
export const silentDismissDailyCap = 40;
export const silentDismissDecayPerDay: number = 0.003;

/** Apply one event to a weight in 0..1, clamped. */
export function silentDismissApply(weight: number, magnitude: number): number {
  const effective = silentDismissDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function silentDismissDecay(weight: number, days: number): number {
  if (silentDismissDecayPerDay === 0) return weight;
  const drifted = weight - silentDismissDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function silentDismissCapCheck(appliesToday: number): boolean {
  return appliesToday < silentDismissDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function silentDismissTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = silentDismissApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function silentDismissCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function silentDismissLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${silentDismissModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function silentDismissApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = silentDismissApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function silentDismissHalfLife(weight: number): number {
  return silentDismissDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / silentDismissDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function silentDismissSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = silentDismissDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = silentDismissApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function silentDismissBounds(): Readonly<Record<string, number>> {
  return { delta: silentDismissDeltaPerEvent, dailyCap: silentDismissDailyCap, decayPerDay: silentDismissDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function silentDismissStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = silentDismissApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function silentDismissEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > silentDismissDailyCap;
  const effective = capped ? silentDismissDailyCap : eventsPerDay;
  const dailyGain = effective * silentDismissDeltaPerEvent;
  if (silentDismissDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / silentDismissDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function silentDismissEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(silentDismissDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function silentDismissDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > silentDismissDailyCap;
  const effective = Math.min(eventsPerDay, silentDismissDailyCap);
  return { gainPerDay: effective * silentDismissDeltaPerEvent, capped };
}

/** Note. */
export const silentDismissNote: string = "Quiet nos accumulate slowly and never dominate loud feedback.";
