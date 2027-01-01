import type { InteractionFeedbackKindValue } from '../types';

/** Tone Match Reward: Drafts that matched the voice and were sent unedited boost the register. */
export const toneMatchRewardModeId = 'tone-match-reward';
export const toneMatchRewardFeedbackKind: InteractionFeedbackKindValue = 'rewarded';
export const toneMatchRewardDeltaPerEvent: number = 0.12;
export const toneMatchRewardDailyCap = 12;
export const toneMatchRewardDecayPerDay: number = 0.004;

/** Apply one event to a weight in 0..1, clamped. */
export function toneMatchRewardApply(weight: number, magnitude: number): number {
  const effective = toneMatchRewardDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function toneMatchRewardDecay(weight: number, days: number): number {
  if (toneMatchRewardDecayPerDay === 0) return weight;
  const drifted = weight - toneMatchRewardDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function toneMatchRewardCapCheck(appliesToday: number): boolean {
  return appliesToday < toneMatchRewardDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function toneMatchRewardTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = toneMatchRewardApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function toneMatchRewardCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function toneMatchRewardLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${toneMatchRewardModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function toneMatchRewardApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = toneMatchRewardApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function toneMatchRewardHalfLife(weight: number): number {
  return toneMatchRewardDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / toneMatchRewardDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function toneMatchRewardSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = toneMatchRewardDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = toneMatchRewardApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function toneMatchRewardBounds(): Readonly<Record<string, number>> {
  return { delta: toneMatchRewardDeltaPerEvent, dailyCap: toneMatchRewardDailyCap, decayPerDay: toneMatchRewardDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function toneMatchRewardStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = toneMatchRewardApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function toneMatchRewardEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > toneMatchRewardDailyCap;
  const effective = capped ? toneMatchRewardDailyCap : eventsPerDay;
  const dailyGain = effective * toneMatchRewardDeltaPerEvent;
  if (toneMatchRewardDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / toneMatchRewardDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function toneMatchRewardEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(toneMatchRewardDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function toneMatchRewardDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > toneMatchRewardDailyCap;
  const effective = Math.min(eventsPerDay, toneMatchRewardDailyCap);
  return { gainPerDay: effective * toneMatchRewardDeltaPerEvent, capped };
}

/** Note. */
export const toneMatchRewardNote: string = "Sent-as-drafted is the strongest possible style confirmation.";
