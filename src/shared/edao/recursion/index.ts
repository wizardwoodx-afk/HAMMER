/**
 * recursion/index.ts — Capability 4 barrel: recursive agent spawning.
 *
 * Exposes the recursion guard (the spawn choke point: depth, fan-out,
 * quotas, throttle, budgets, duplicate signatures, modes), the spawner
 * service (decide → realize, root creation, stats), the spawn forest
 * (ancestry topology + orphan rescue) and the cycle detector (per-root
 * rolling signature windows). The spawner never imports the spawning
 * plane — task/trigger planes inject `SpawnerService` consumers.
 */

export {
  RecursionGuard,
  createRecursionGuard,
  DEFAULT_RECURSION_POLICY,
  DUPLICATE_SIGNATURE_WINDOW_MS,
  MIN_VIABLE_CHILD_TOKENS,
  REALIZE_WINDOW_MS,
  TERMINAL_LIFECYCLE_STATES,
  THROTTLE_WINDOW_MS,
  describeRecursionPolicy,
  explainDenial,
  intersectPolicies,
  missionSignatureOf,
  validateRecursionPolicy,
} from './guard';
export type {
  GuardCounters,
  ProvisioningStartedPayload,
  RecursionGuardDeps,
  SpawnDeniedPayload,
  SpawnFailedPayload,
  SpawnGrantedPayload,
  SpawnerDeps,
  SpawnerStack,
  SpawnerStackDeps,
} from './guard';
export { SpawnerServiceImpl, createSpawner, createSpawnerStack } from './guard';

export {
  SpawnForest,
  createSpawnForest,
  renderReparentRecords,
} from './ancestry';
export type {
  ForestReparentedPayload,
  ForestStats,
  ReparentRecord,
  SpawnForestDeps,
  SpawnLineage,
  SubtreeShape,
} from './ancestry';

export {
  CycleDetector,
  createCycleDetector,
  renderCycleRecord,
} from './cycles';
export type {
  CrossRootDuplicate,
  CycleDetectedPayload,
  CycleDetectorDeps,
  CycleDetectorSnapshot,
  CycleDetectorStats,
  NotedSignature,
  RootHeat,
  WindowInspection,
  WindowStatistics,
} from './cycles';
export {
  // spawn-policy presets
  SPAWN_POLICY_PRESET_IDS,
  SPAWN_POLICY_PRESETS,
  SOLO_LEAF_PRESET,
  NARROW_CHAIN_PRESET,
  WIDE_RESEARCH_PRESET,
  GUARDED_PROBE_PRESET,
  BLAST_RADIUS_CAP_PRESET,
  PYRAMID_PRESET,
  EXPEDITION_PRESET,
  LONE_WOLF_RESEARCHER_PRESET,
  STAFFED_INVESTIGATION_PRESET,
  SWARM_SWEEP_PRESET,
  CONTAINMENT_PRESET,
  MICROSCOPE_PRESET,
  spawnPolicyPresetById,
  mergeSpawnPolicy,
  clampSpawnPolicy,
  spawnPolicySummary,
  spawnPolicyPresetSummaries,
  classifySpawnShape,
  validateSpawnPolicyShape,
  SPAWN_PRESET_RATIONALES,
  spawnPresetRationale,
  spawnPolicyDistance,
  closestSpawnPreset,
  intersectPresetPolicies,
} from './policy-presets';
export type {
  SpawnPolicyProblem,
  SpawnPolicyCeilings,
  SpawnPolicySummary,
  SpawnPolicyShape,
  SpawnPresetRecommendation,
} from './policy-presets';
