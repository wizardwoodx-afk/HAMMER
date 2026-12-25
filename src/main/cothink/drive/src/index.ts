/**
 * Public surface for the goal-drive package: the facade, every family registry,
 * and the shared types the runtime and the console consume.
 */

export { DriveEngine, DRIVE_VERSION } from './engine';
export type { DriveEngineOptions } from './engine';

export * from './session/registry';
export * from './loop/registry';
export * from './criteria/registry';
export * from './tactics/registry';
export * from './checkpoints/registry';
export * from './report/registry';
export * from './slash/registry';
export * from './expanded/registry';

export * as DriveTypes from './types';

export type {
  DriveSession,
  DriveState,
  DriveCounters,
  DriveStatusValue,
  DriveStep,
  DriveCriterion,
  DriveCriterionKind,
  DriveTactic,
  DriveCheckpoint,
  DriveTickContext,
  DriveTickOutcome,
  DriveSlashCommand,
  DriveGoalPack,
  StallLevelValue,
  CriterionKindValue,
} from './types';
