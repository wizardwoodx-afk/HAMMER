// orchestrator/index.ts — public surface of the long-horizon mission module.

/**
 * Mission execution in one pass: plan a task graph, schedule it, carry out the
 * work, reflect on outcomes and correct drift. Consumers import from this file
 * only. All collaborators are bound to injected ports in `createOrchestrator`.
 */

export { createTaskGraph, detectCycle, topologicalOrder } from './taskGraph';
export type {
  AddTaskInput,
  GraphNode,
  GraphSnapshot,
  ReadySweep,
  TaskQuestionHint,
} from './taskGraph';

export { createMissions } from './missions';
export type {
  BlockedTaskInfo,
  MissionCreateInput,
  MissionListFilter,
  MissionProgressReport,
  MissionView,
  TaskStatusCounts,
} from './missions';

export { createAuthority } from './authority';
export type { MandateInput, MandateVerification } from './authority';

export { createReflectionApi, scoreOutcome } from './reflection';
export type {
  OutcomeScore,
  ReflectionWriteInput,
  RunFinishedInput,
} from './reflection';

export { createHandoffs } from './handoff';
export type { HandoffRequestInput } from './handoff';

export { createScheduler, TICK_SECONDS } from './scheduler';
export type { RunSpawner, SchedulerDeps, SchedulerEvents, TickSummary } from './scheduler';

export {
  ACTIVE_TASK_STATUSES,
  TERMINAL_TASK_STATUSES,
  isActive,
  isTerminal,
  windowOpen,
} from './types';
export type {
  CompletionPort,
  DigestPort,
  HandoffMode,
  HandoffStatus,
  HandoffTicketRecord,
  HandoffUrgency,
  JsonRecord,
  MandateRecord,
  MissionRecord,
  MissionTaskRecord,
  OrchestratorDeps,
  OrchestratorStore,
  ReflectionRecord,
  Result,
} from './types';

import { createAuthority } from './authority';
import { createHandoffs } from './handoff';
import { createMissions } from './missions';
import { createReflectionApi } from './reflection';
import { createScheduler, type RunSpawner, type SchedulerEvents } from './scheduler';
import { createTaskGraph } from './taskGraph';
import type { OrchestratorDeps } from './types';

/** Bind every mission collaborator to one set of injected ports. */
export function createOrchestrator(deps: OrchestratorDeps) {
  const tasks = createTaskGraph(deps);
  const handoffs = createHandoffs(deps, tasks);
  return {
    tasks,
    missions: createMissions(deps, tasks),
    authority: createAuthority(deps),
    reflection: createReflectionApi(deps),
    handoffs,
    /** Build a tick loop once the work spawner is available. */
    makeScheduler(spawner: RunSpawner, events?: SchedulerEvents) {
      return createScheduler({ deps, tasks, handoffs, spawner, ...(events ? { events } : {}) });
    },
  };
}
