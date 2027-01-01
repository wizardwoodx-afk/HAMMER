/**
 * SelfImpulse OS — core barrel
 *
 * The agent loop's public surface: the context builder (with the zod →
 * parameters walk), the tool executor, the agent loop itself, the Desk
 * verifier, and the runtime/boot wiring. Contract types stay importable
 * from `@/main/os/core/types` — this barrel re-exports them for convenience.
 */

export { ContextBuilder, specsForDefs, zodShapeToParameters } from "./context";
export type { ContextBuilderDeps, LoopCounters, BuildOpts } from "./context";
export { ToolExecutor, resultSummary } from "./tools";
export type { ToolExecutorDeps, ExecuteOutcome } from "./tools";
export { AgentLoop, candidateMemoryProposals } from "./loop";
export type { AgentLoopDeps, AgentModelDeps } from "./loop";
export { DeskVerifier } from "./verify";
export type { DeskVerifierDeps } from "./verify";
export {
  bootOnce,
  buildRuntime,
  deskRuntime,
  homeRuntime,
  resetRuntimesForTests,
} from "./runtime";
export type { BuildRuntimeOpts, SpaceRuntime } from "./runtime";
export type {
  AgentCore,
  ContextBuild,
  LoopEvent,
  LoopListener,
  ProvenanceBuilder as CoreProvenanceBuilder,
  RunRequest,
  RunResult,
  ToolExecutionRecord,
  UntrustedWrap,
  Verifier,
  WrongSpaceHint,
} from "./types";
