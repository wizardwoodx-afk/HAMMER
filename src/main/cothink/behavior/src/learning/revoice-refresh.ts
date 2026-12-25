import type { InteractionFeedbackKindValue } from '../types';

/** Revoice Refresh Mode: Re-reading a draft aloud (or re-opening it) refreshes the register evidence. */
export const revoiceRefreshModeId = 'revoice-refresh';
export const revoiceRefreshFeedbackKind: InteractionFeedbackKindValue = 'edited';
export const revoiceRefreshDeltaPerEvent: number = 0.04;
export const revoiceRefreshDailyCap = 12;
export const revoiceRefreshDecayPerDay: number = 0.006;

/** Apply one event to a weight in 0..1, clamped. */
export function revoiceRefreshApply(weight: number, magnitude: number): number {
  const effective = revoiceRefreshDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function revoiceRefreshDecay(weight: number, days: number): number {
  if (revoiceRefreshDecayPerDay === 0) return weight;
  const drifted = weight - revoiceRefreshDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function revoiceRefreshCapCheck(appliesToday: number): boolean {
  return appliesToday < revoiceRefreshDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function revoiceRefreshTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = revoiceRefreshApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function revoiceRefreshCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function revoiceRefreshLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${revoiceRefreshModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function revoiceRefreshApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = revoiceRefreshApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function revoiceRefreshHalfLife(weight: number): number {
  return revoiceRefreshDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / revoiceRefreshDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function revoiceRefreshSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = revoiceRefreshDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = revoiceRefreshApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function revoiceRefreshBounds(): Readonly<Record<string, number>> {
  return { delta: revoiceRefreshDeltaPerEvent, dailyCap: revoiceRefreshDailyCap, decayPerDay: revoiceRefreshDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function revoiceRefreshStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = revoiceRefreshApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function revoiceRefreshEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > revoiceRefreshDailyCap;
  const effective = capped ? revoiceRefreshDailyCap : eventsPerDay;
  const dailyGain = effective * revoiceRefreshDeltaPerEvent;
  if (revoiceRefreshDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / revoiceRefreshDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function revoiceRefreshEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(revoiceRefreshDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function revoiceRefreshDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > revoiceRefreshDailyCap;
  const effective = Math.min(eventsPerDay, revoiceRefreshDailyCap);
  return { gainPerDay: effective * revoiceRefreshDeltaPerEvent, capped };
}

/** Note. */
export const revoiceRefreshNote: string = "Revoice events say the voice still fits; the register gains confidence without appetite changes.";
