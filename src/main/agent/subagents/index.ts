import type {
  SubagentResult,
  SubagentRole,
  SubagentRun,
  SubagentStaffRole,
  TaskMode
} from '@shared/types'
import { SubagentRegistry } from './registry'
import { FileSubagentRunStore } from './runStore'
import {
  SubagentRunner,
  type ResumeSubagentInput,
  type RunSubagentInput
} from './runner'

export { SubagentRegistry, MAX_RUNS_PER_TASK, MAX_RUNS_TOTAL } from './registry'
export {
  SubagentRunner,
  SubagentRunError,
  boundRunContext,
  formatCompactResult,
  resolveSubagentModelTarget,
  DEFAULT_SUBAGENT_TIMEOUT_MS,
  MAX_CONTEXT_CHARS,
  MAX_CONTEXT_TURNS
} from './runner'
export {
  HandoffGuardError,
  HandoffLedger,
  SubagentHandoffSchema,
  SubagentReportSchema,
  DEFAULT_DELEGATION_POLICY,
  DEFAULT_SPEND_CAP_TOKENS,
  MAX_CYCLE_ITERATIONS,
  MAX_DELEGATION_DEPTH,
  handoffFingerprint,
  parseHandoff,
  parseReport
} from './guards'
export type {
  DelegationDepthPolicy,
  HandoffGuardCode,
  SubagentHandoff,
  SubagentReport
} from './guards'
export {
  AUTHORITY_GUARDRAILS,
  COMMON_GUARDRAILS,
  LEAD_GUARDRAILS,
  SUBAGENT_ROLES,
  SUBAGENT_ROLE_IDS,
  getRole,
  isSubagentRole,
  listRoles,
  modeToolCategories,
  resolveToolCategories
} from './roles'
export type {
  SubagentRoleDefinition,
  SubagentRoleTier,
  SubagentToolCategory
} from './roles'
export {
  MemorySubagentRunStore,
  FileSubagentRunStore,
  SUBAGENT_RUNS_DIR,
  parseStoredRun,
  runFileName,
  snapshotRun
} from './runStore'
export type { SubagentRunStore } from './runStore'
export {
  inheritPermissions,
  narrowPermissionMode
} from './permissions'
export {
  DEFAULT_EPHEMERAL_MAX_CONCURRENCY,
  DEFAULT_EPHEMERAL_TTL_MS,
  EPHEMERAL_READ_ONLY_TOOLS,
  EPHEMERAL_TRIGGER_KINDS,
  EphemeralSubagentError,
  EphemeralSubagentManager,
  MAX_EPHEMERAL_HISTORY,
  MAX_EPHEMERAL_INSTRUCTION_CHARS,
  MAX_EPHEMERAL_TTL_MS,
  MIN_EPHEMERAL_TTL_MS,
  ephemeralSubagentManager,
  resolveEphemeralTools
} from './ephemeral'
export type {
  EphemeralAuditWriter,
  EphemeralExecutionContext,
  EphemeralExecutionOutput,
  EphemeralLifecycleListener,
  EphemeralSubagentErrorCode,
  EphemeralSubagentExecutor,
  EphemeralSubagentLifecycleNotification,
  EphemeralSubagentManagerOptions,
  EphemeralToolScopeResult
} from './ephemeral'
export type {
  ParentPermissionSnapshot,
  SubagentPermissionGrant,
  SubagentPermissionRequest
} from './permissions'
export type { ResumeSubagentInput, RunSubagentInput, SubagentModelTarget, SubagentRunErrorCode } from './runner'

/**
 * The single service used by both modes. The main agent calls `run` as a tool;
 * the renderer only ever sees `list` and `cancel` through IPC. There is no
 * per-mode copy and no recursive delegation path.
 *
 * Run records are durable: the registry writes them under the app's durable
 * directory, so `resume` can continue a run the rail no longer holds, even
 * after a restart. `start` is the background door: it returns the run record
 * and lets the provider call finish on its own.
 */
class SubagentService {
  readonly registry: SubagentRegistry
  private readonly runner: SubagentRunner

  constructor(registry: SubagentRegistry = new SubagentRegistry(new FileSubagentRunStore())) {
    this.registry = registry
    this.runner = new SubagentRunner(registry)
  }

  /** Runs observed for one task, oldest first; every task when no task given. */
  list(taskId?: string): SubagentRun[] {
    return this.registry.list(taskId)
  }

  /** Ask a running sub-agent to stop. Aborts its provider call. */
  cancel(id: string): boolean {
    return this.registry.cancel(id)
  }

  /** Read one run by id, from the rail or from its durable record. */
  async get(id: string): Promise<SubagentRun | undefined> {
    return this.registry.load(id)
  }

  /** Delegate one bounded, isolated job and get back a compact report. */
  run(input: RunSubagentInput): Promise<SubagentResult> {
    return this.runner.run(input)
  }

  /** Start a run in the background and return its record (and stable id). */
  start(input: RunSubagentInput): SubagentRun {
    return this.runner.start(input)
  }

  /** Continue a run by id with a follow-up instruction; only its own turns carry over. */
  resume(input: ResumeSubagentInput): Promise<SubagentResult> {
    return this.runner.resume(input)
  }

  /** Await a background run's report by id. */
  wait(id: string): Promise<SubagentResult> {
    return this.runner.wait(id)
  }

  /** Stop all in-flight runs and close the registry. */
  dispose(): void {
    this.registry.dispose()
  }
}

export const subagentService = new SubagentService()

/** Convenience re-exports for callers that want the value types by name. */
export type {
  SubagentResult,
  SubagentRole,
  SubagentRun,
  SubagentStaffRole,
  TaskMode
}
