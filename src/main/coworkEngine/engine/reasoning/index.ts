// ============================================================================
// DEEP REASONING — public barrel
// ----------------------------------------------------------------------------
// The single import surface for the pure reasoning strategies. Consumers
// import from here; nothing outside this directory reaches into a module file
// directly. Prompts are re-exported wholesale so callers replay the exact
// production prompts and cost model instead of re-deriving them.
// ============================================================================

export { cot } from './chainOfThought';
export { tot } from './tot';
export type { TotSolveInput, ThoughtNode } from './tot';
export { sc } from './self-consistency';
export type { ScSolveInput, ScRoundRecord } from './self-consistency';
export { criticRefine } from './critic-refine';
export type { CriticRefineSolveInput, CriticRoundRecord } from './critic-refine';
export { hypothesisSearch } from './hypothesis';
export type { HypothesisSolveInput, EvaluatedHypothesis } from './hypothesis';

export {
  cotStepPrompt,
  totGeneratePrompt,
  totScorePrompt,
  totConcludePrompt,
  scSolvePrompt,
  criticPrompt,
  refinePrompt,
  hypothesisGeneratePrompt,
  hypothesisEvaluatePrompt,
  consensusVotePrompt,
  promptMessages,
  scVariant,
  SC_VARIANT_EMPHASES,
  SCHEMA_HINTS,
  PROMPT_COST_MODEL,
} from './prompts';
export type {
  ReasoningPrompt,
  CriticIssue,
  HypothesisCandidate,
  TotScoreCandidate,
  ScVariantMeta,
  PromptCostEntry,
} from './prompts';

export {
  domainError,
  Errors,
  err,
  ok,
  persistReasoningTrace,
} from './types';
export type {
  Result,
  Err,
  Ok,
  DomainError,
  ErrorCode,
  TraceRecord,
  ReasoningOutcome,
  CotStep,
  CotSolveInput,
  CotEngine,
  PersistTraceInput,
} from './types';

export { complete, completeJson, setReasoningCompletion } from './llm';
export type {
  ReasoningCompletion,
  ReasoningCompletionInput,
  ReasoningCompletionResult,
} from './llm';
