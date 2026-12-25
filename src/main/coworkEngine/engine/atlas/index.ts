// Atlas public surface: shell aggregation read models and pure services.

export { createAtlasEngine } from './engine';
export type { AtlasEngine, CreateAtlasOptions } from './engine';

export { resolveAtlasConfig, DEFAULT_ATLAS_CONFIG } from './config';
export type { AtlasConfig } from './config';

export { createAtlasState, AtlasState } from './state';

export { fuzzyScore, PaletteRegistry } from './palette';
export type { FuzzyMatch, CustomCommandInput } from './palette';
export { BUILT_IN_COMMANDS, KNOWN_COMMAND_KINDS, WRITE_COMMAND_KINDS, executePaletteCommand } from './actions';
export type { ActionRouterDeps, BuiltInCommandSpec } from './actions';

export { OnboardingEngine } from './onboarding';
export { PinService, isPinTargetKind } from './pins';
export { NotesService } from './notes';

export { TimelineIngest, TimelineQuery, extractSummary, encodeTimelineCursor, decodeTimelineCursor } from './timeline';
export type { TimelineEnvelope, TimelineStats } from './timeline';
export { DashboardAggregator } from './dashboard';

export { sectionUnavailable, sectionReady, readSection, ONBOARDING_STEP_IDS, TIMELINE_LEVEL_RANKS, PIN_TARGET_KINDS } from './types';
export { ok, err, domainError, Errors } from './types';
export type {
  Result,
  DomainError,
  ErrorCode,
  JsonPrimitive,
  JsonValue,
  JsonObject,
  Millis,
  SectionAvailability,
  SectionResult,
  MissionCountFacade,
  AgentFacade,
  ApprovalQueueFacade,
  SpendFacade,
  ComputerUseFacade,
  IsolationFacade,
  ObservatoryFacade,
  BusHistoryFacade,
  AtlasOptions,
  TimelineLevel,
  TimelineEntry,
  TimelineQueryFilter,
  TimelineQueryOptions,
  TimelinePage,
  CursorDecode,
  PaletteCommandKind,
  PaletteRisk,
  PaletteCommand,
  PaletteSearchOptions,
  PaletteSearchResult,
  PaletteExecutionResult,
  OnboardingStepId,
  OnboardingStepState,
  OnboardingVia,
  OnboardingStep,
  OnboardingState,
  OnboardingStepRow,
  PinTargetKind,
  PinRecord,
  PinAddInput,
  PinPatch,
  PinCounts,
  NoteRecord,
  NoteUpsertInput,
  NoteSearchOptions,
  MissionStatusCount,
  ActivityBucket,
  DashboardSnapshot,
} from './types';
