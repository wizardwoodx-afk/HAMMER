import type { InteractionFeedbackKindValue } from '../types';

/** Edit Adjust: Edits are graded corrections: the delta scales with edit magnitude. */
export const editAdjustModeId = 'edit-adjust';
export const editAdjustFeedbackKind: InteractionFeedbackKindValue = 'edited';
export const editAdjustDeltaPerEvent: number = -0.05;
export const editAdjustDailyCap = 25;
export const editAdjustDecayPerDay: number = 0.008;

/** Apply one event to a weight in 0..1, clamped. */
export function editAdjustApply(weight: number, magnitude: number): number {
  const effective = editAdjustDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude)));
  return Math.max(0, Math.min(1, weight + effective));
}

/** Time-decay of an unrefreshed weight. */
export function editAdjustDecay(weight: number, days: number): number {
  if (editAdjustDecayPerDay === 0) return weight;
  const drifted = weight - editAdjustDecayPerDay * days;
  return Math.max(0.05, Math.min(1, drifted));
}

/** Rate cap: how many applies per day this mode accepts. */
export function editAdjustCapCheck(appliesToday: number): boolean {
  return appliesToday < editAdjustDailyCap;
}

/** Trajectory after n same-sign events, for docs and simulations. */
export function editAdjustTrajectory(weight: number, events: number, magnitude: number): readonly number[] {
  const path: number[] = [weight];
  let current = weight;
  for (let i = 0; i < events; i++) {
    current = editAdjustApply(current, magnitude);
    path.push(current);
  }
  return path;
}

/** Combine this mode's effect with a base weight from another mode. */
export function editAdjustCombine(base: number, weight: number): number {
  const blended = base * 0.5 + weight * 0.5;
  return Math.max(0, Math.min(1, blended));
}

/** Application log line for the audit trail. */
export function editAdjustLogLine(scope: string, before: number, after: number): string {
  const direction = after >= before ? 'up' : 'down';
  return `${editAdjustModeId} on ${scope}: ${before.toFixed(3)} -> ${after.toFixed(3)} (${direction})`;
}

/** Apply a batch of magnitudes; caps still apply via the caller. */
export function editAdjustApplyBatch(weight: number, magnitudes: readonly number[]): number {
  let current = weight;
  for (const magnitude of magnitudes) current = editAdjustApply(current, magnitude);
  return current;
}

/** Days for a weight to decay to half, given the per-day decay. */
export function editAdjustHalfLife(weight: number): number {
  return editAdjustDecayPerDay <= 0 ? Number.POSITIVE_INFINITY : Math.max(0, (weight - 0.5) / editAdjustDecayPerDay);
}

/** Simulate a multi-day feedback schedule into final weight + path. */
export function editAdjustSimulate(weight: number, schedule: readonly { day: number; magnitude: number }[]): { final: number; path: readonly number[] } {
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
    current = editAdjustDecay(current, day - lastDay);
    lastDay = day;
    for (const magnitude of byDay.get(day) ?? []) current = editAdjustApply(current, magnitude);
    path.push(current);
  }
  return { final: current, path };
}

/** Effective bounds for dashboards. */
export function editAdjustBounds(): Readonly<Record<string, number>> {
  return { delta: editAdjustDeltaPerEvent, dailyCap: editAdjustDailyCap, decayPerDay: editAdjustDecayPerDay };
}

/** Streak path: consecutive same-sign events compound like a repeated accept run. */
export function editAdjustStreakPath(weight: number, streakLength: number, magnitude: number): { path: readonly number[]; gain: number } {
  const path: number[] = [];
  let current = weight;
  for (let i = 0; i < streakLength; i++) {
    current = editAdjustApply(current, magnitude);
    path.push(current);
  }
  return { path, gain: current - weight };
}

/** Equilibrium weight under a steady daily feedback rate with decay. */
export function editAdjustEquilibrium(eventsPerDay: number): { equilibrium: number; capped: boolean } {
  const capped = eventsPerDay > editAdjustDailyCap;
  const effective = capped ? editAdjustDailyCap : eventsPerDay;
  const dailyGain = effective * editAdjustDeltaPerEvent;
  if (editAdjustDecayPerDay <= 0) {
    return { equilibrium: dailyGain >= 0 ? 1 : 0.05, capped };
  }
  const raw = 0.5 + dailyGain / editAdjustDecayPerDay;
  return { equilibrium: Math.max(0.05, Math.min(1, raw)), capped };
}

/** Events needed to move a weight from start to target at this mode's rate. */
export function editAdjustEventsToReach(start: number, target: number, magnitude: number): number {
  const step = Math.abs(editAdjustDeltaPerEvent * (magnitude <= 0 ? 1 : Math.max(0.2, Math.min(1, magnitude))));
  if (step === 0) return Number.POSITIVE_INFINITY;
  return Math.ceil(Math.abs(target - start) / step);
}

/** Daily delta under a given event rate, respecting the cap. */
export function editAdjustDailyDelta(eventsPerDay: number): { gainPerDay: number; capped: boolean } {
  const capped = eventsPerDay > editAdjustDailyCap;
  const effective = Math.min(eventsPerDay, editAdjustDailyCap);
  return { gainPerDay: effective * editAdjustDeltaPerEvent, capped };
}

/** Note. */
export const editAdjustNote: string = "Magnitude 0.2 means polish; 0.9 means rewrite — the learning follows.";
