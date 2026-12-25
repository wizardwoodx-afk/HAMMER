/** Opportunity and constraint radar: collect finds, rank them, surface within budget. */

export * from './types.js';
export { RadarEngine, DEFAULT_RANK_PROFILE, findIdFor, rankWith } from './engine.js';
export type { RadarOptions } from './engine.js';
export {
  RADAR_SOURCES,
  SOURCE_REGISTRY,
  dueSources,
  SOURCE_BRIEFS,
  RANK_PROFILES,
  PROFILE_REGISTRY,
  PROFILE_RANKS,
  PROFILE_RATIONALES,
} from './defaults.js';
export { grantDeadlinesSource, calendarGapsSource } from './defaults.js';
export { balancedProfile, energyLeanProfile } from './defaults.js';
