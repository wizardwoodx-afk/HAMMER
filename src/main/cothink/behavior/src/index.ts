export * from './types';
export { BehaviorEngine } from './engine';
export type {
  BehaviorEngineOptions,
  BehaviorState,
  ObserveResult,
  TextObserveResult,
  VoiceParameters,
} from './engine';

export {
  BEHAVIOR_TRACKERS,
  TRACKER_COUNT,
  TRACKER_REGISTRY,
  allTrackerReadings,
  anomalousTrackers,
  trackersForKind,
  TRACKER_NOTES,
} from './trackers/registry';

export {
  BEHAVIOR_SIGNALS,
  SIGNAL_COUNT,
  extractAllSignals,
  PROFILE_BOOTSTRAP_FLOOR,
  SIGNAL_NOTES,
} from './signals/registry';

export {
  STYLE_REGISTERS,
  STYLE_REGISTER_COUNT,
  REGISTER_REGISTRY,
  registersForChannel,
  matchScoreFor,
} from './style/registry';

export {
  VOICE_RECIPES,
  VOICE_RECIPE_COUNT,
  RECIPE_REGISTRY,
  MESSAGE_TYPES,
  draftWithRecipe,
  fallbackWithRecipe,
  subjectWithRecipe,
} from './voice/registry';

export {
  mineAllRhythms,
  RHYTHM_MINER_COUNT,
  strongRhythms,
  rhythmDeviation,
  rhythmCovers,
} from './patterns/registry';

export {
  classifyWorkingStyle,
  WORKING_STYLE_LENS_COUNT,
  settledLensIds,
} from './working/registry';

export {
  LEARNING_MODE_COUNT,
  modesForKind,
  MODE_APPLY,
  MODE_DECAY,
  MODE_NOTES,
} from './learning/registry';

export {
  PRIVACY_GUARDS,
  PRIVACY_GUARD_COUNT,
  screenThroughGuards,
  guardSummary,
} from './privacy/registry';

export {
  auditProfile,
  PROFILE_AUDITOR_COUNT,
  overallAuditScore,
  worstFindings,
} from './profile/registry';
