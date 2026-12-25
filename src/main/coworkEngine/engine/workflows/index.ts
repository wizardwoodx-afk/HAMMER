// ============================================================================
// Workflow module barrel.
// ----------------------------------------------------------------------------
// Versioned JSON-graph definitions, resumable runs persisted per step, human
// approval wait states with correlation keys, drift-safe timer wakes, parallel
// fork/join with completion counters and a tick the host scheduler owns.
//
// define    validates a graph and writes an immutable, versioned definition.
// start     validates the input, claims the correlation key, creates a run and
//           drives the first pass.
// advance   executor.processRun moves every active cursor while progress is
//           possible, writing one step row per attempt and one event per
//           transition.
// park      runs halt at human approval, timer or signal steps instead of
//           blocking a process.
// resume    humanResolution / fireSignal / tick wake a park and processing
//           continues from the persisted cursor.
// replay    workflows.replay rebuilds the chronological decision log.
// ============================================================================

// Lifecycle facade.
export { workflows } from './engine';
export type {
  DefineWorkflowInput,
  ListRunsFilter,
  ReplayEntry,
  ReplayLog,
  StartWorkflowInput,
  WorkflowDefSummary,
  WorkflowDefView,
  WorkflowEventView,
  WorkflowRunSummary,
  WorkflowRunView,
  WorkflowStepRunView,
  WorkflowTickResult,
} from './engine';
export { setToolExecutor } from './engine';

// Step state machine.
export { executor } from './executor';
export type { ProcessRunOutcome, TimerFireOutcome, ToolExecutorFn } from './executor';
export {
  activeCursors,
  asRunStatus,
  deepResolveParams,
  isTerminalRunStatus,
  jsonpathQuery,
  parkedWaitingStep,
  resolvePlaceholders,
  withRunLock,
} from './executor';
export type { CursorRef, ResolutionScope } from './executor';

// Graph vocabulary, validator and pure analytics.
export {
  PARKING_STEP_KINDS,
  WORKFLOW_GRAPH_EXAMPLE,
  graphDepth,
  isParkingKind,
  reachableSteps,
  revisitableSteps,
  stepsFlowingInto,
  validateGraph,
  validateGraphDetailed,
  validateWorkflowInput,
  workflowGraphSchema,
  workflowInputSchemaZod,
} from './graph-schema';
export type {
  GraphValidation,
  WorkflowGraph,
  WorkflowInputPropertySchema,
  WorkflowInputSchema,
  WorkflowInputType,
  WorkflowStepDef,
} from './graph-schema';

// Prebuilt definitions.
export { WORKFLOW_TEMPLATES } from './templates';
export type { WorkflowTemplate } from './templates';

// Injected ports and their bindings.
export {
  getWorkflowLlm,
  getWorkflowStore,
  resetWorkflowPorts,
  setWorkflowLlm,
  setWorkflowStore,
} from './types';
export { domainError, err, Errors, ok } from './types';
export type {
  DomainError,
  ErrorCode,
  NewWorkflowDef,
  NewWorkflowEvent,
  NewWorkflowRun,
  NewWorkflowStepRun,
  Result,
  WorkflowDefRow,
  WorkflowEventRow,
  WorkflowLlm,
  WorkflowRunFull,
  WorkflowRunRow,
  WorkflowRunWithDef,
  WorkflowStepRunRow,
  WorkflowStore,
} from './types';

// In-memory persistence binding.
export { createInMemoryWorkflowStore } from './memory-store';
