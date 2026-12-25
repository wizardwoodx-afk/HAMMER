import type { InteractionFeedbackKindValue } from '../types';

/** Thread Revive Mode: Reopening a dropped thread after returning rewards patient proposing. */
export const threadReviveModeId = 'thread-revive';
export const threadReviveFeedbackKind: InteractionFeedbackKindValue = 'rewarded';
export const threadReviveDeltaPerEvent: number = 0.08;
export const threadReviveDailyCap = 8;
export const threadReviveDecayPerDay: number = 0.004;

/** Apply one event to a weight in 0..1, clamped. */
export function threadReviveApply(weight: number, magnitude: number): number {
  const effective = threadReviveDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function threadReviveDecay(weight: number, days: number): number {
  if (threadReviveDecayPerDay === 0) return weight;
  const drifted = weight - threadReviveDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function threadReviveCapCheck(appliesToday: number): boolean {
  return appliesToday < threadReviveDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function threadReviveTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = threadReviveApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function threadReviveCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function threadReviveLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${threadReviveModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function threadReviveApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = threadReviveApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function threadReviveHalfLife(weight: number): number {
  return threadReviveDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / threadReviveDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function threadReviveSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = threadReviveDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = threadReviveApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function threadReviveBounds(): Readonly<Record<string, number>> {
  return { delta: threadReviveDeltaPerEvent, dailyCap: threadReviveDailyCap, decayPerDay: threadReviveDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function threadReviveStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = threadReviveApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function threadReviveEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > threadReviveDailyCap;
  const effective = capped ? threadReviveDailyCap : eventsPerDay;
  const dailyGain = effective * threadReviveDeltaPerEvent;
  if (threadReviveDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / threadReviveDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function threadReviveEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(threadReviveDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function threadReviveDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > threadReviveDailyCap;
  const effective = Math.min(eventsPerDay, threadReviveDailyCap);
  return { gainPerDay: effective * threadReviveDeltaPerEvent, capped };
}

/** Note. */
export const threadReviveNote: string = "Revives are rare and deliberate; they are weighted like explicit rewards.";
