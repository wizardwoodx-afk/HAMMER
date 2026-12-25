// Atlas configuration with clamped, explicit overrides.

/**
 * Frozen defaults plus a clamping resolver. Every numeric knob has a safety
 * range so a caller cannot push the module into a degenerate state: an
 * unbounded timeline, a zero-row page, or a tiny retention window.
 *
 * The resolver never reads the environment; the composition layer supplies
 * overrides explicitly. That keeps the module deterministic and testable.
 */

import type { Millis } from './types';

/** Resolved atlas configuration. */
export interface AtlasConfig {
  readonly timelineMaxRows: number;
  readonly timelineRetentionMs: Millis;
  readonly sweepIntervalMs: Millis;
  readonly timelinePageLimit: number;
  readonly maxTimelinePageLimit: number;
  readonly backfillMaxEvents: number;
  readonly paletteMaxResults: number;
  readonly paletteRecentCap: number;
  readonly paletteMaxCustomCommands: number;
  readonly notesMaxRows: number;
  readonly noteMaxBodyBytes: number;
  readonly pinsMaxPerKind: number;
  readonly dashboardRecentMissions: number;
  readonly dashboardRecentAlerts: number;
  readonly dashboardActivityDays: number;
}

/** Defaults tuned for a single local workstation. */
export const DEFAULT_ATLAS_CONFIG: AtlasConfig = Object.freeze({
  timelineMaxRows: 8_000,
  timelineRetentionMs: 30 * 24 * 60 * 60 * 1000,
  sweepIntervalMs: 5 * 60 * 1000,
  timelinePageLimit: 50,
  maxTimelinePageLimit: 200,
  backfillMaxEvents: 500,
  paletteMaxResults: 25,
  paletteRecentCap: 12,
  paletteMaxCustomCommands: 50,
  notesMaxRows: 500,
  noteMaxBodyBytes: 64 * 1024,
  pinsMaxPerKind: 24,
  dashboardRecentMissions: 6,
  dashboardRecentAlerts: 5,
  dashboardActivityDays: 7,
});

/** Clamp helper: undefined or non-finite values fall back; others clamp. */
function clampNumber(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.round(value), min), max);
}

const MIN_SWEEP_INTERVAL_MS: Millis = 10_000;
const MIN_TIMELINE_RETENTION_MS: Millis = 24 * 60 * 60 * 1000;

/** Resolve overrides over the defaults, clamping every field. */
export function resolveAtlasConfig(overrides?: Partial<AtlasConfig>): AtlasConfig {
  const d = DEFAULT_ATLAS_CONFIG;
  return Object.freeze({
    timelineMaxRows: clampNumber(overrides?.timelineMaxRows, 500, 1_000_000, d.timelineMaxRows),
    timelineRetentionMs: clampNumber(
      overrides?.timelineRetentionMs,
      MIN_TIMELINE_RETENTION_MS,
      3_650 * 24 * 60 * 60 * 1000,
      d.timelineRetentionMs,
    ),
    sweepIntervalMs: clampNumber(overrides?.sweepIntervalMs, MIN_SWEEP_INTERVAL_MS, 3_600_000, d.sweepIntervalMs),
    timelinePageLimit: clampNumber(overrides?.timelinePageLimit, 1, d.maxTimelinePageLimit, d.timelinePageLimit),
    maxTimelinePageLimit: d.maxTimelinePageLimit,
    backfillMaxEvents: clampNumber(overrides?.backfillMaxEvents, 0, 10_000, d.backfillMaxEvents),
    paletteMaxResults: clampNumber(overrides?.paletteMaxResults, 1, 100, d.paletteMaxResults),
    paletteRecentCap: clampNumber(overrides?.paletteRecentCap, 1, 100, d.paletteRecentCap),
    paletteMaxCustomCommands: clampNumber(overrides?.paletteMaxCustomCommands, 1, 1_000, d.paletteMaxCustomCommands),
    notesMaxRows: clampNumber(overrides?.notesMaxRows, 10, 100_000, d.notesMaxRows),
    noteMaxBodyBytes: clampNumber(overrides?.noteMaxBodyBytes, 1024, 1_048_576, d.noteMaxBodyBytes),
    pinsMaxPerKind: clampNumber(overrides?.pinsMaxPerKind, 1, 500, d.pinsMaxPerKind),
    dashboardRecentMissions: clampNumber(overrides?.dashboardRecentMissions, 1, 50, d.dashboardRecentMissions),
    dashboardRecentAlerts: clampNumber(overrides?.dashboardRecentAlerts, 0, 50, d.dashboardRecentAlerts),
    dashboardActivityDays: clampNumber(overrides?.dashboardActivityDays, 1, 90, d.dashboardActivityDays),
  });
}
