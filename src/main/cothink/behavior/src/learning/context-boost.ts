import type { InteractionFeedbackKindValue } from '../types';

/** Context Boost: Evidence from the current context weighs more than stale context. */
export const contextBoostModeId = 'context-boost';
export const contextBoostFeedbackKind: InteractionFeedbackKindValue = 'accepted';
export const contextBoostDeltaPerEvent: number = 0.06;
export const contextBoostDailyCap = 25;
export const contextBoostDecayPerDay: number = 0.008;

/** Apply one event to a weight in 0..1, clamped. */
export function contextBoostApply(weight: number, magnitude: number): number {
  const effective = contextBoostDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function contextBoostDecay(weight: number, days: number): number {
  if (contextBoostDecayPerDay === 0) return weight;
  const drifted = weight - contextBoostDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function contextBoostCapCheck(appliesToday: number): boolean {
  return appliesToday < contextBoostDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function contextBoostTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = contextBoostApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function contextBoostCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function contextBoostLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${contextBoostModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function contextBoostApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = contextBoostApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function contextBoostHalfLife(weight: number): number {
  return contextBoostDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / contextBoostDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function contextBoostSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = contextBoostDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = contextBoostApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function contextBoostBounds(): Readonly<Record<string, number>> {
  return { delta: contextBoostDeltaPerEvent, dailyCap: contextBoostDailyCap, decayPerDay: contextBoostDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function contextBoostStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = contextBoostApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function contextBoostEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > contextBoostDailyCap;
  const effective = capped ? contextBoostDailyCap : eventsPerDay;
  const dailyGain = effective * contextBoostDeltaPerEvent;
  if (contextBoostDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / contextBoostDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function contextBoostEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(contextBoostDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function contextBoostDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > contextBoostDailyCap;
  const effective = Math.min(eventsPerDay, contextBoostDailyCap);
  return { gainPerDay: effective * contextBoostDeltaPerEvent, capped };
}

/** Note. */
export const contextBoostNote: string = "Right-context evidence double-counts, bounded, because context is half the preference.";
