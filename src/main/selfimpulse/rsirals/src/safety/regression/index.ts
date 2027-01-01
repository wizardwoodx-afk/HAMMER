/**
 * Regression barrel: frozen-suite snapshots (iron rule #3) + safety
 * regression gate with automatic rejection and recorded reasons.
 */
export { freezeSuite, verifySnapshot, diffSuites, taskContentHash, manifestHash } from './snapshot.js';
export type { SuiteSnapshot, SuiteTask, SuiteTaskSchema } from './snapshot.js';
export { SafetyRegressionGate } from './gate.js';
export type { RegressionDecision, RegressionGateInput, RegressionGateOptions, SuiteTaskResult, EvalScores } from './gate.js';
export { FrozenSuiteRunner } from './runner.js';
export type { TaskExecutor, SuiteRunResult, FrozenSuiteRunnerOptions } from './runner.js';
