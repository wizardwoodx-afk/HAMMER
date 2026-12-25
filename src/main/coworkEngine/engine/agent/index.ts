/**
 * Agent module barrel: the public surface for tool contracts, budget guards,
 * context assembly and postcondition verification.
 */

export { err, ok } from './types';
export type { Err, Ok, Result } from './types';

export {
  argBool,
  argNumber,
  argString,
  asRecord,
  pcFailed,
  pcPassed,
  searchQueryFrom,
  tierLabel,
  tokenize,
  toolCatalogSummary,
  toolTier,
} from './tools/shared';
export type {
  AgentToolContext,
  PolicyDecision,
  PreApprovedInfo,
  ToolArtifactHint,
  ToolArtifactRef,
  ToolExecOutput,
  ToolExecuteInput,
  ToolExecution,
  ToolInboxHint,
  ToolPostcondition,
  ToolSpec,
} from './tools/shared';

export { createBudgetEnforcer, isSameUtcDay, warningCrossing } from './budget-enforcer';
export type {
  BudgetEnforcer,
  BudgetEnforcerDeps,
  BudgetWarningEvent,
  CostEvent,
  LoopEvent,
  LoopSignatureResult,
  MeterStepResult,
  PreFlightRun,
  PreFlightVerdict,
  WorkspaceBudget,
} from './budget-enforcer';

export { assembleContext, frequencyDigest, mapRole, matchGlossary, scorePath } from './context-assembler';
export type {
  AssembleContextInput,
  AssemblyConstraint,
  AssemblyFile,
  AssemblyGlossary,
  AssemblyMessage,
  AssemblySource,
  AssemblyWorkspace,
  AssembledContext,
} from './context-assembler';

export { rollupSummary, verifyRollup, verifyToolStep } from './postcondition-verifier';
export type {
  SnapshotRef,
  StepUpdate,
  StepVerification,
  VerifyDeps,
  VerifyRollup,
  VerifiedStepRow,
} from './postcondition-verifier';
