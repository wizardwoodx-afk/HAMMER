/** A small representative set of radar sources and ranking profiles. */

import { rankWith } from './engine.js';
import type { RadarFind, RadarSource, RankProfile, SurfacingEntry } from './types.js';

// Two sources. Each describes what it may yield and where it is blind.

export const grantDeadlinesSource: RadarSource = {
  id: 'grant-deadlines',
  name: 'Grant Deadlines',
  description: 'Funding windows with real closing dates.',
  cadenceMin: 1440,
  yields: ['opportunity: funding windows', 'constraint: closing dates'],
  blindSpots: ['cannot see internal budgets', 'cannot judge win odds'],
  example: 'The foundation fellowship closes in five weeks; two letters required.',
};
export function grantDeadlinesDueAt(lastSweepAt: number, now: number): boolean {
  return now - lastSweepAt >= 1440 * 60_000;
}
export function grantDeadlinesBrief(findTitle: string): string {
  return `Grant Deadlines: ${findTitle} — funding windows with real closing dates.`;
}

export const calendarGapsSource: RadarSource = {
  id: 'calendar-gaps',
  name: 'Calendar Gaps',
  description: 'Honest gaps the deep work could live in.',
  cadenceMin: 360,
  yields: ['opportunity: protected blocks'],
  blindSpots: ['blind to energy at that hour', 'cannot see travel days'],
  example: 'Tuesday and Thursday mornings are open three weeks running.',
};
export function calendarGapsDueAt(lastSweepAt: number, now: number): boolean {
  return now - lastSweepAt >= 360 * 60_000;
}
export function calendarGapsBrief(findTitle: string): string {
  return `Calendar Gaps: ${findTitle} — honest gaps the deep work could live in.`;
}

export const RADAR_SOURCES: readonly RadarSource[] = [
  grantDeadlinesSource,
  calendarGapsSource,
];

export const SOURCE_REGISTRY: Readonly<Record<string, RadarSource>> = {
  'grant-deadlines': grantDeadlinesSource,
  'calendar-gaps': calendarGapsSource,
};

/** Sources due for a sweep given the last sweep per source. */
export function dueSources(lastSweepAt: Readonly<Record<string, number>>, now: number): readonly string[] {
  return RADAR_SOURCES.filter(
    (s) => (lastSweepAt[s.id] ?? 0) === 0 || now - (lastSweepAt[s.id] ?? 0) >= s.cadenceMin * 60_000,
  ).map((s) => s.id);
}

export const SOURCE_BRIEFS: Readonly<Record<string, (findTitle: string) => string>> = {
  'grant-deadlines': grantDeadlinesBrief,
  'calendar-gaps': calendarGapsBrief,
};

// Two ranking profiles. Weights decide how value, cost, urgency, and alignment trade off.

export const balancedProfile: RankProfile = {
  key: 'balanced',
  name: 'Balanced',
  description: 'Value leads, cost discounts, urgency breaks ties.',
  valueWeight: 3,
  costWeight: 2,
  urgencyWeight: 2,
  alignmentWeight: 1,
  surfaceBudget: 3,
};
export function balancedRank(find: RadarFind): SurfacingEntry {
  return rankWith(find, balancedProfile);
}
export const balancedRationale = 'Nothing dominates; the queue reads like a sensible colleague.';

export const energyLeanProfile: RankProfile = {
  key: 'energy-lean',
  name: 'Energy Lean',
  description: 'Cost dominates; only cheap wins surface.',
  valueWeight: 2,
  costWeight: 5,
  urgencyWeight: 2,
  alignmentWeight: 1,
  surfaceBudget: 2,
};
export function energyLeanRank(find: RadarFind): SurfacingEntry {
  return rankWith(find, energyLeanProfile);
}
export const energyLeanRationale = 'For low-energy weeks: the queue shrinks to what is affordable.';

export const RANK_PROFILES: readonly RankProfile[] = [
  balancedProfile,
  energyLeanProfile,
];

export const PROFILE_REGISTRY: Readonly<Record<string, RankProfile>> = {
  balanced: balancedProfile,
  'energy-lean': energyLeanProfile,
};

export const PROFILE_RANKS: Readonly<Record<string, (find: RadarFind) => SurfacingEntry>> = {
  balanced: balancedRank,
  'energy-lean': energyLeanRank,
};

export const PROFILE_RATIONALES: Readonly<Record<string, string>> = {
  balanced: balancedRationale,
  'energy-lean': energyLeanRationale,
};
