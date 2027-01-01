/**
 * A small starter set of capture defaults. Hosts can override any option when
 * they construct the engine.
 */

import type { CaptureOptions } from "./types.js";

/** Days raw media survives before reduction. */
export const RAW_RETENTION_DAYS = 21;

/** Upper bound on derived facts kept in one day bundle. */
export const MAX_FACTS_PER_DAY = 200;

/** Smallest permitted fact cap when a host supplies options. */
export const MAX_FACTS_FLOOR = 1;

/** Salience assigned to an unclassified quick capture. */
export const QUICK_IMPORTANCE = 0.6;

/** Apps whose windows are never read by the eyes channel. */
export const DEFAULT_EYES_EXCLUDED_APPS: readonly RegExp[] = [
  /password/i,
  /private/i,
  /authenticator/i,
  /banking/i,
];

export const DEFAULT_CAPTURE_OPTIONS: CaptureOptions = {
  rawRetentionDays: RAW_RETENTION_DAYS,
  eyesEnabled: true,
  earsEnabled: true,
  eyesExcludedApps: DEFAULT_EYES_EXCLUDED_APPS,
  maxFactsPerDay: MAX_FACTS_PER_DAY,
};
