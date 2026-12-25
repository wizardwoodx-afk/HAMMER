import type { InteractionFeedbackKindValue } from '../types';

/** Style Miss Correct: Voice misses corrected by edits tune the register directly. */
export const styleMissCorrectModeId = 'style-miss-correct';
export const styleMissCorrectFeedbackKind: InteractionFeedbackKindValue = 'edited';
export const styleMissCorrectDeltaPerEvent: number = -0.08;
export const styleMissCorrectDailyCap = 12;
export const styleMissCorrectDecayPerDay: number = 0.005;

/** Apply one event to a weight in 0..1, clamped. */
export function styleMissCorrectApply(weight: number, magnitude: number): number {
  const effective = styleMissCorrectDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function styleMissCorrectDecay(weight: number, days: number): number {
  if (styleMissCorrectDecayPerDay === 0) return weight;
  const drifted = weight - styleMissCorrectDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function styleMissCorrectCapCheck(appliesToday: number): boolean {
  return appliesToday < styleMissCorrectDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function styleMissCorrectTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = styleMissCorrectApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function styleMissCorrectCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function styleMissCorrectLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${styleMissCorrectModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function styleMissCorrectApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = styleMissCorrectApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function styleMissCorrectHalfLife(weight: number): number {
  return styleMissCorrectDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / styleMissCorrectDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function styleMissCorrectSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = styleMissCorrectDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = styleMissCorrectApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function styleMissCorrectBounds(): Readonly<Record<string, number>> {
  return { delta: styleMissCorrectDeltaPerEvent, dailyCap: styleMissCorrectDailyCap, decayPerDay: styleMissCorrectDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function styleMissCorrectStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = styleMissCorrectApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function styleMissCorrectEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > styleMissCorrectDailyCap;
  const effective = capped ? styleMissCorrectDailyCap : eventsPerDay;
  const dailyGain = effective * styleMissCorrectDeltaPerEvent;
  if (styleMissCorrectDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / styleMissCorrectDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function styleMissCorrectEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(styleMissCorrectDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function styleMissCorrectDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > styleMissCorrectDailyCap;
  const effective = Math.min(eventsPerDay, styleMissCorrectDailyCap);
  return { gainPerDay: effective * styleMissCorrectDeltaPerEvent, capped };
}

/** Note. */
export const styleMissCorrectNote: string = "The correction loop feeding the style model itself.";
