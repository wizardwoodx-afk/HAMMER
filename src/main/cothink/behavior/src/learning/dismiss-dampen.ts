import type { InteractionFeedbackKindValue } from '../types';

/** Dismiss Dampen: Dismissals weaken the producing pattern faster than accepts build it. */
export const dismissDampenModeId = 'dismiss-dampen';
export const dismissDampenFeedbackKind: InteractionFeedbackKindValue = 'dismissed';
export const dismissDampenDeltaPerEvent: number = -0.1;
export const dismissDampenDailyCap = 20;
export const dismissDampenDecayPerDay: number = 0.01;

/** Apply one event to a weight in 0..1, clamped. */
export function dismissDampenApply(weight: number, magnitude: number): number {
  const effective = dismissDampenDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function dismissDampenDecay(weight: number, days: number): number {
  if (dismissDampenDecayPerDay === 0) return weight;
  const drifted = weight - dismissDampenDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function dismissDampenCapCheck(appliesToday: number): boolean {
  return appliesToday < dismissDampenDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function dismissDampenTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = dismissDampenApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function dismissDampenCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function dismissDampenLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${dismissDampenModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function dismissDampenApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = dismissDampenApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function dismissDampenHalfLife(weight: number): number {
  return dismissDampenDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / dismissDampenDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function dismissDampenSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = dismissDampenDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = dismissDampenApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function dismissDampenBounds(): Readonly<Record<string, number>> {
  return { delta: dismissDampenDeltaPerEvent, dailyCap: dismissDampenDailyCap, decayPerDay: dismissDampenDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function dismissDampenStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = dismissDampenApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function dismissDampenEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > dismissDampenDailyCap;
  const effective = capped ? dismissDampenDailyCap : eventsPerDay;
  const dailyGain = effective * dismissDampenDeltaPerEvent;
  if (dismissDampenDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / dismissDampenDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function dismissDampenEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(dismissDampenDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function dismissDampenDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > dismissDampenDailyCap;
  const effective = Math.min(eventsPerDay, dismissDampenDailyCap);
  return { gainPerDay: effective * dismissDampenDeltaPerEvent, capped };
}

/** Note. */
export const dismissDampenNote: string = "Asymmetry by design: being wrong costs more than being right earns.";
