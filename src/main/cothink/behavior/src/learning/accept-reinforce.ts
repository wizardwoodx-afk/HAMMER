import type { InteractionFeedbackKindValue } from '../types';

/** Accept Reinforce: Accepted suggestions strengthen the behavior that produced them. */
export const acceptReinforceModeId = 'accept-reinforce';
export const acceptReinforceFeedbackKind: InteractionFeedbackKindValue = 'accepted';
export const acceptReinforceDeltaPerEvent: number = 0.08;
export const acceptReinforceDailyCap = 20;
export const acceptReinforceDecayPerDay: number = 0.01;

/** Apply one event to a weight in 0..1, clamped. */
export function acceptReinforceApply(weight: number, magnitude: number): number {
  const effective = acceptReinforceDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function acceptReinforceDecay(weight: number, days: number): number {
  if (acceptReinforceDecayPerDay === 0) return weight;
  const drifted = weight - acceptReinforceDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function acceptReinforceCapCheck(appliesToday: number): boolean {
  return appliesToday < acceptReinforceDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function acceptReinforceTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = acceptReinforceApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function acceptReinforceCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function acceptReinforceLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${acceptReinforceModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function acceptReinforceApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = acceptReinforceApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function acceptReinforceHalfLife(weight: number): number {
  return acceptReinforceDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / acceptReinforceDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function acceptReinforceSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = acceptReinforceDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = acceptReinforceApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function acceptReinforceBounds(): Readonly<Record<string, number>> {
  return { delta: acceptReinforceDeltaPerEvent, dailyCap: acceptReinforceDailyCap, decayPerDay: acceptReinforceDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function acceptReinforceStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = acceptReinforceApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function acceptReinforceEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > acceptReinforceDailyCap;
  const effective = capped ? acceptReinforceDailyCap : eventsPerDay;
  const dailyGain = effective * acceptReinforceDeltaPerEvent;
  if (acceptReinforceDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / acceptReinforceDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function acceptReinforceEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(acceptReinforceDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function acceptReinforceDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > acceptReinforceDailyCap;
  const effective = Math.min(eventsPerDay, acceptReinforceDailyCap);
  return { gainPerDay: effective * acceptReinforceDeltaPerEvent, capped };
}

/** Note. */
export const acceptReinforceNote: string = "The workhorse: quiet accepts compound into trust.";
