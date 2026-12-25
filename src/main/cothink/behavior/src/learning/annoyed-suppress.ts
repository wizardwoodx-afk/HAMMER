import type { InteractionFeedbackKindValue } from '../types';

/** Annoyed Suppress: Annoyance signals slam the pattern hard and open a cooldown. */
export const annoyedSuppressModeId = 'annoyed-suppress';
export const annoyedSuppressFeedbackKind: InteractionFeedbackKindValue = 'annoyed';
export const annoyedSuppressDeltaPerEvent: number = -0.2;
export const annoyedSuppressDailyCap = 10;
export const annoyedSuppressDecayPerDay: number = 0.01;

/** Apply one event to a weight in 0..1, clamped. */
export function annoyedSuppressApply(weight: number, magnitude: number): number {
  const effective = annoyedSuppressDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function annoyedSuppressDecay(weight: number, days: number): number {
  if (annoyedSuppressDecayPerDay === 0) return weight;
  const drifted = weight - annoyedSuppressDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function annoyedSuppressCapCheck(appliesToday: number): boolean {
  return appliesToday < annoyedSuppressDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function annoyedSuppressTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = annoyedSuppressApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function annoyedSuppressCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function annoyedSuppressLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${annoyedSuppressModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function annoyedSuppressApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = annoyedSuppressApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function annoyedSuppressHalfLife(weight: number): number {
  return annoyedSuppressDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / annoyedSuppressDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function annoyedSuppressSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = annoyedSuppressDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = annoyedSuppressApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function annoyedSuppressBounds(): Readonly<Record<string, number>> {
  return { delta: annoyedSuppressDeltaPerEvent, dailyCap: annoyedSuppressDailyCap, decayPerDay: annoyedSuppressDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function annoyedSuppressStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = annoyedSuppressApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function annoyedSuppressEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > annoyedSuppressDailyCap;
  const effective = capped ? annoyedSuppressDailyCap : eventsPerDay;
  const dailyGain = effective * annoyedSuppressDeltaPerEvent;
  if (annoyedSuppressDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / annoyedSuppressDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function annoyedSuppressEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(annoyedSuppressDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function annoyedSuppressDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > annoyedSuppressDailyCap;
  const effective = Math.min(eventsPerDay, annoyedSuppressDailyCap);
  return { gainPerDay: effective * annoyedSuppressDeltaPerEvent, capped };
}

/** Note. */
export const annoyedSuppressNote: string = "After an annoyed signal, the producing family cools down for a day.";
