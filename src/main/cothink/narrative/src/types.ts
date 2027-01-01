/**
 * Types for narrative continuity: return briefings graded by how long the
 * user was away, and the threads that carry a story forward instead of
 * listing everything that happened.
 */

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

export type BriefingId = string;

/** Deterministic 32-bit hash used for local ids. */
export function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** How long the user was away; grades the briefing. */
export const AwayTier = {
  Hours: "hours",
  Overnight: "overnight",
  Weekend: "weekend",
  WeekLong: "week-long",
  Longer: "longer",
} as const;

export type AwayTierValue = (typeof AwayTier)[keyof typeof AwayTier];

/** Classify an absence by its duration. */
export function awayTierFor(absentMs: number): AwayTierValue {
  const hours = absentMs / 3_600_000;
  if (hours < 8) return AwayTier.Hours;
  if (hours < 24) return AwayTier.Overnight;
  if (hours < 24 * 3) return AwayTier.Weekend;
  if (hours < 24 * 7) return AwayTier.WeekLong;
  return AwayTier.Longer;
}

/** One campaign's contribution to a briefing. */
export interface CampaignThread {
  readonly title: string;
  readonly moved: string;
  readonly stalled: string;
  readonly openLoop: string;
  /** Which thread pattern this campaign follows. */
  readonly patternKey?: string;
  /** The beat this campaign is currently on. */
  readonly beat?: string;
}

/** A section of a briefing. */
export interface BriefingSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** One return briefing. */
export interface ReturnBriefing {
  readonly id: BriefingId;
  readonly awayTier: AwayTierValue;
  readonly since: EpochMs;
  readonly now: EpochMs;
  readonly headline: string;
  readonly sections: readonly BriefingSection[];
  readonly openLoopCount: number;
  readonly wordBudget: number;
  /** The absence-graded style applied to this briefing. */
  readonly styleKey: string;
}

/** A thread pattern: how a story usually goes for one kind of campaign. */
export interface ThreadPattern {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly beats: readonly string[];
  readonly stallNarrative: string;
  readonly resumeNarrative: string;
}

/** Diagnostics. */
export interface NarrativeDiagnostics {
  readonly briefings: number;
  readonly byTier: Readonly<Record<string, number>>;
  readonly threads: number;
}
