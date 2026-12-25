/** Barrel for the L4 evaluation module (frozen benchmarks + gates). */
export {
  FrozenBenchmarkRegistry,
  suiteContentHash,
  taskSeed,
  type FrozenBenchmarkSuite,
  type FrozenBenchmarkTask,
  type RegisterSuiteInput,
} from './benchmark-registry.js';
export { BenchmarkRunner, type RunnerOptions } from './runner.js';
export {
  RegistryAdapter,
  gradeExactMatch,
  AdapterRegistry,
  type SuiteHarnessAdapter,
} from './adapters.js';
export {
  ScoreAggregator,
  compositeScore,
  compareWithParent,
  regressionDeltas,
  type AggregatorOptions,
} from './aggregator.js';
export {
  SwebenchAdapter,
  DeterminismChecker,
  gradeSwebenchInstance,
  parseTestLog,
  specsFromSuite,
  type SwebenchTaskSpec,
  type SwebenchRunResult,
  type SwebenchRunFn,
  type DeterminismReport,
} from './swebench-adapter.js';
export { EvalCache, evalCacheKey, type EvalCacheEntry, type EvalCacheOptions } from './cache.js';
