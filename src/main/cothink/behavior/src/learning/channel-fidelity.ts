import type { InteractionFeedbackKindValue } from '../types';

/** Channel Fidelity: Preferences that hold per-channel reinforce the channel split. */
export const channelFidelityModeId = 'channel-fidelity';
export const channelFidelityFeedbackKind: InteractionFeedbackKindValue = 'accepted';
export const channelFidelityDeltaPerEvent: number = 0.05;
export const channelFidelityDailyCap = 20;
export const channelFidelityDecayPerDay: number = 0.006;

/** Apply one event to a weight in 0..1, clamped. */
export function channelFidelityApply(weight: number, magnitude: number): number {
  const effective = channelFidelityDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function channelFidelityDecay(weight: number, days: number): number {
  if (channelFidelityDecayPerDay === 0) return weight;
  const drifted = weight - channelFidelityDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function channelFidelityCapCheck(appliesToday: number): boolean {
  return appliesToday < channelFidelityDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function channelFidelityTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = channelFidelityApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function channelFidelityCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function channelFidelityLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${channelFidelityModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function channelFidelityApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = channelFidelityApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function channelFidelityHalfLife(weight: number): number {
  return channelFidelityDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / channelFidelityDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function channelFidelitySimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = channelFidelityDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = channelFidelityApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function channelFidelityBounds(): Readonly<Record<string, number>> {
  return { delta: channelFidelityDeltaPerEvent, dailyCap: channelFidelityDailyCap, decayPerDay: channelFidelityDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function channelFidelityStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = channelFidelityApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function channelFidelityEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > channelFidelityDailyCap;
  const effective = capped ? channelFidelityDailyCap : eventsPerDay;
  const dailyGain = effective * channelFidelityDeltaPerEvent;
  if (channelFidelityDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / channelFidelityDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function channelFidelityEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(channelFidelityDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function channelFidelityDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > channelFidelityDailyCap;
  const effective = Math.min(eventsPerDay, channelFidelityDailyCap);
  return { gainPerDay: effective * channelFidelityDeltaPerEvent, capped };
}

/** Note. */
export const channelFidelityNote: string = "Cross-channel leakage is the most common voice-model failure; this guards it.";
