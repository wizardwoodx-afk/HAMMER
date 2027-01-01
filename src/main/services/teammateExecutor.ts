/**
 * Teammate Executor — the consumer that actually runs pending handoffs.
 *
 * Creating a handoff (`TeammateRoutines.handoff`) only queues work: it
 * persists a `pending` record and enqueues a `handoff` wake for the
 * receiving teammate. Nothing executed it. This service is that consumer:
 * `drainPending()` walks the teammate roster, and for each ready teammate
 * takes the oldest pending handoff, builds a self-contained run instruction
 * (the teammate's job and standing instructions, its memory digest, and the
 * handoff task), executes it through the shared sub-agent runner, and
 * resolves the handoff with the runner's report — `completed` with the
 * report text when the runner returns one, `rejected` with the failure
 * reason when the runner throws (a typed-door refusal, a guard stop, or a
 * runner error before any report exists).
 *
 * The wake tick calls `drainPending()` after its wake processing (see
 * wakeTick.ts); the pending list is the truth and the wake is only a
 * trigger, so draining is idempotent — a teammate with nothing pending is
 * skipped, and a handoff already resolved by anyone else is never touched
 * again (only `pending` records are taken, and `resolveHandoff` refuses
 * moves out of a terminal state).
 *
 * Two rules keep the queue honest. A handoff addressed to a teammate that
 * can no longer act is rejected (and any pending handoff past its TTL is
 * expired) before work is taken, so nothing waits forever on a paused,
 * terminated, or deleted teammate. And a handoff is leased `accepted`
 * before it runs: if the completion write then fails, the record is left
 * accepted with its outcome retried on a later drain, never executed a
 * second time.
 *
 * Runs go through the one shared sub-agent service (`subagentService`,
 * reached by lazy import; the same door the delegation tool uses): its
 * registry wraps the one durable run store, so teammate runs land in the
 * same rail and store as every other delegation — no parallel store is
 * created here, and no second runner ledger is minted. A teammate with no
 * linked task runs under the handoff's own id as its task id, which keeps
 * each run's guard ledger separate; a handoff carrying a `taskId` runs
 * under that task and inherits its provider, model and folders. The run's
 * mode comes from the teammate's Engine (work → cowork, personal → chat),
 * so a work teammate keeps its workspace reach.
 *
 * The profile and routine singletons are likewise reached through the
 * shared wiring (`agentSystems`) by lazy import inside each drain: the
 * wiring module imports this service for its singleton export, so a static
 * import back would be a cycle, while at drain time the wiring is fully
 * initialized. Tests inject temp-root instances (and a fake runner) through
 * the constructor instead, so no test ever spawns a real provider call.
 *
 * At most one run per teammate is ever in flight in this process: a
 * teammate whose id is in the in-flight set is skipped by overlapping
 * drains, so a wake tick landing mid-run cannot double-execute its handoff.
 */
import type { SubagentResult, SubagentStaffRole, TaskMode } from '@shared/types'
import { modeForEngine, type EngineId } from '@shared/engines'
import type { ParentPermissionSnapshot } from '../agent/subagents/permissions'
import { engineToolCategories } from '../agent/subagents/roles'
import type { RunSubagentInput } from '../agent/subagents/runner'
import { store } from '../store'
import {
  isTeammateReadyToAct,
  type TeammateProfile,
  type TeammateService
} from './teammateProfile'
import type { Handoff, TeammateRoutines } from './teammateRoutines'

export interface TeammateExecutorDeps {
  /** Teammate roster + memory digest; defaults to the shared wiring. */
  profiles?: Pick<TeammateService, 'list' | 'renderMemoryDigest'>
  /** Handoff queue; defaults to the shared wiring. The sweep methods are
   *  optional so a minimal fake still satisfies the dependency. */
  routines?: Pick<TeammateRoutines, 'pendingHandoffs' | 'resolveHandoff'> &
    Partial<Pick<TeammateRoutines, 'expireHandoffs' | 'rejectPendingHandoffs'>>
  /** The one-shot run door; defaults to the shared sub-agent service. */
  runner?: { run(input: RunSubagentInput): Promise<SubagentResult> }
}

export interface TeammateExecutorDrainResult {
  /** Handoffs taken for execution in this drain (completed + failed). */
  executed: number
  completed: number
  failed: number
}

export class TeammateExecutorError extends Error {
  override readonly name: string = 'TeammateExecutorError'
}

const DEFAULT_DRAIN_LIMIT = 3
/** Mirrors the cap `TeammateRoutines` applies to a stored handoff reply. */
const HANDOFF_RESULT_MAX_CHARS = 8000
/** A rejection reason stays a one-line explanation, never a stack dump. */
const HANDOFF_REASON_MAX_CHARS = 500
/**
 * The runner's typed door caps an instruction at 8000 chars
 * (`SubagentHandoffSchema` in subagents/guards.ts); the section caps below
 * keep the assembled instruction inside it with the reply instruction —
 * the last section — always intact.
 */
const RUN_INSTRUCTION_MAX_CHARS = 8000
const NAME_MAX_CHARS = 200
const JOB_MAX_CHARS = 500
const INSTRUCTIONS_MAX_CHARS = 1500
const DIGEST_MAX_CHARS = 2500
const TASK_MAX_CHARS = 1500
/**
 * The staff role every teammate run wears: the generic gather-and-report
 * worker. The teammate's own job and instructions ride in the instruction
 * text, so the role only picks the run's voice, tools and report size.
 */
const TEAMMATE_RUN_ROLE: SubagentStaffRole = 'research'

/** A run outcome that could not be written back yet; retried, never re-run. */
interface PendingHandoffOutcome {
  status: 'completed' | 'rejected'
  result: string
  resolvedBy: string
}

/**
 * The task mode a teammate's Engine writes back as the compatibility field.
 * The engine is the authority: the Work engine reaches the workspace and the
 * shell, the Personal engine does not. Kept as a one-way derivation so older
 * code paths that still read `mode` keep working.
 */
function teammateMode(teammate: Pick<TeammateProfile, 'engineId'>): TaskMode {
  return modeForEngine(teammate.engineId)
}

function cappedText(value: unknown, maxChars: number): string {
  const text = String(value ?? '').trim()
  return text.length > maxChars ? text.slice(0, maxChars) : text
}

function normalizeLimit(limit: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return DEFAULT_DRAIN_LIMIT
  return Math.max(0, Math.trunc(limit))
}

/**
 * The runner's report as the handoff result text: the summary line, then
 * the numbered findings — the same shape the runner carries into a resumed
 * run's own transcript. Bounded to the handoff reply cap.
 */
function resultText(result: SubagentResult): string {
  const summary = String(result?.summary ?? '').trim()
  const findings = (Array.isArray(result?.findings) ? result.findings : [])
    .map((finding) => String(finding ?? '').trim())
    .filter(Boolean)
  const text = [summary, ...findings.map((finding, index) => `${index + 1}. ${finding}`)]
    .filter(Boolean)
    .join('\n')
    .trim()
  return (text || 'Completed.').slice(0, HANDOFF_RESULT_MAX_CHARS)
}

/** One bounded reason for a rejected handoff, from whatever the runner threw. */
function failureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '')
  const reason = message.trim().slice(0, HANDOFF_REASON_MAX_CHARS)
  return reason || 'Teammate execution failed.'
}

/**
 * Build the self-contained instruction one teammate run receives: who the
 * teammate is, its job and standing instructions, what it remembers, the
 * handoff task itself, and the reply contract — the runner's report text
 * becomes the handoff result, so the instruction asks for the outcome
 * plainly. Every section is capped so the whole stays inside the runner
 * door's 8000-char instruction limit.
 */
export function buildTeammateRunInstruction(input: {
  teammate: Pick<TeammateProfile, 'name' | 'job' | 'instructions'>
  digest?: string
  handoff: Pick<Handoff, 'task' | 'fromTeammateId'>
}): string {
  const name = cappedText(input?.teammate?.name, NAME_MAX_CHARS)
  const job = cappedText(input?.teammate?.job, JOB_MAX_CHARS)
  const instructions = cappedText(input?.teammate?.instructions, INSTRUCTIONS_MAX_CHARS)
  const digest = cappedText(input?.digest, DIGEST_MAX_CHARS)
  const task = cappedText(input?.handoff?.task, TASK_MAX_CHARS)
  const from = cappedText(input?.handoff?.fromTeammateId, NAME_MAX_CHARS)

  const lines: string[] = [
    name
      ? `You are ${name}, acting as a teammate in your own right.`
      : 'You are acting as a teammate in your own right.'
  ]
  if (job) lines.push(`Your job: ${job}`)
  if (instructions) lines.push(`Standing instructions:\n${instructions}`)
  if (digest) lines.push(`What you remember:\n${digest}`)
  lines.push(from ? `Handoff task from ${from}:\n${task}` : `Handoff task:\n${task}`)
  lines.push(
    'Do the handoff task and reply with the outcome: what you did, what you found, ' +
      'and anything the sender still needs to know. Your reply becomes the handoff ' +
      'result returned to the sender.'
  )
  const instruction = lines.join('\n\n')
  return instruction.length > RUN_INSTRUCTION_MAX_CHARS
    ? instruction.slice(0, RUN_INSTRUCTION_MAX_CHARS)
    : instruction
}

export class TeammateExecutor {
  private readonly profilesDep?: TeammateExecutorDeps['profiles']
  private readonly routinesDep?: TeammateExecutorDeps['routines']
  private readonly runnerDep?: TeammateExecutorDeps['runner']
  /** Teammates with a run in flight right now; never two runs at once. */
  private readonly inFlight = new Set<string>()
  /**
   * Outcomes whose resolve write failed, keyed by handoff id. The handoff was
   * already leased `accepted`, so it is never executed again; each later
   * drain retries the write instead.
   */
  private readonly unresolvedOutcomes = new Map<string, PendingHandoffOutcome>()

  constructor(deps?: TeammateExecutorDeps) {
    if (
      deps?.profiles !== undefined &&
      (typeof deps.profiles?.list !== 'function' ||
        typeof deps.profiles?.renderMemoryDigest !== 'function')
    ) {
      throw new TeammateExecutorError(
        'A teammate executor needs profiles with list and renderMemoryDigest.'
      )
    }
    if (
      deps?.routines !== undefined &&
      (typeof deps.routines?.pendingHandoffs !== 'function' ||
        typeof deps.routines?.resolveHandoff !== 'function')
    ) {
      throw new TeammateExecutorError(
        'A teammate executor needs routines with pendingHandoffs and resolveHandoff.'
      )
    }
    if (deps?.runner !== undefined && typeof deps.runner?.run !== 'function') {
      throw new TeammateExecutorError('A teammate executor needs a runner with run.')
    }
    this.profilesDep = deps?.profiles
    this.routinesDep = deps?.routines
    this.runnerDep = deps?.runner
  }

  private async resolveProfiles(): Promise<NonNullable<TeammateExecutorDeps['profiles']>> {
    if (this.profilesDep) return this.profilesDep
    const { teammateService } = await import('./agentSystems')
    return teammateService
  }

  private async resolveRoutines(): Promise<NonNullable<TeammateExecutorDeps['routines']>> {
    if (this.routinesDep) return this.routinesDep
    const { teammateRoutines } = await import('./agentSystems')
    return teammateRoutines
  }

  private async resolveRunner(): Promise<NonNullable<TeammateExecutorDeps['runner']>> {
    if (this.runnerDep) return this.runnerDep
    const { subagentService } = await import('../agent/subagents')
    return subagentService
  }

  /**
   * The teammate's memory digest, best-effort: it is context for the run,
   * not the task, so a digest failure must not sink an otherwise runnable
   * handoff — the run simply proceeds without it.
   */
  private async memoryDigest(
    profiles: NonNullable<TeammateExecutorDeps['profiles']>,
    teammateId: string
  ): Promise<string> {
    try {
      return await profiles.renderMemoryDigest(teammateId)
    } catch {
      return ''
    }
  }

  /**
   * Reject every pending handoff whose receiver can no longer act, and expire
   * the ones past the handoff time-to-live. Best-effort: a sweep failure is
   * warned and never blocks the drain. A handoff to a paused/terminated
   * teammate would otherwise wait forever, and one addressed to a deleted
   * teammate has nobody left to consume it.
   */
  private async sweepHandoffs(
    routines: NonNullable<TeammateExecutorDeps['routines']>,
    teammates: TeammateProfile[]
  ): Promise<void> {
    try {
      await routines.expireHandoffs?.()
    } catch (error) {
      console.warn('[teammateExecutor] could not sweep expired handoffs:', error)
    }
    for (const teammate of teammates) {
      if (!teammate?.id || isTeammateReadyToAct(teammate)) continue
      try {
        await routines.rejectPendingHandoffs?.(
          teammate.id,
          `teammate "${teammate.name || teammate.id}" is ${teammate.status ?? 'not ready to act'}`
        )
      } catch (error) {
        console.warn(
          `[teammateExecutor] could not reject handoffs for teammate "${teammate.id}":`,
          error
        )
      }
    }
  }

  /** Retry outcomes whose resolve write failed on an earlier drain. The
   *  leased handoff is never re-executed, so this only catches the record up. */
  private async retryUnresolvedOutcomes(
    routines: NonNullable<TeammateExecutorDeps['routines']>
  ): Promise<void> {
    for (const [handoffId, outcome] of [...this.unresolvedOutcomes]) {
      try {
        await routines.resolveHandoff(handoffId, outcome.status, outcome.result, outcome.resolvedBy)
        this.unresolvedOutcomes.delete(handoffId)
      } catch {
        /* still not writable; kept for the next drain */
      }
    }
  }

  /** Write one run outcome back, keeping it for a retry when the write fails. */
  private async settleHandoff(
    routines: NonNullable<TeammateExecutorDeps['routines']>,
    handoffId: string,
    outcome: PendingHandoffOutcome
  ): Promise<void> {
    try {
      await routines.resolveHandoff(handoffId, outcome.status, outcome.result, outcome.resolvedBy)
      this.unresolvedOutcomes.delete(handoffId)
    } catch (error) {
      this.unresolvedOutcomes.set(handoffId, outcome)
      console.warn(
        `[teammateExecutor] could not record the outcome of handoff "${handoffId}"; it will be retried (the run will not execute again).`,
        error
      )
    }
  }

  /**
   * The originating task's reach for one run, when the handoff names a task:
   * the same permission mode, mode categories and folders the task itself
   * runs with. Without a task the run has no parent to inherit from.
   */
  private runPermissions(
    taskId: string | undefined,
    engineId: EngineId
  ): ParentPermissionSnapshot | undefined {
    if (!taskId) return undefined
    const task = store.getTask(taskId)
    if (!task) return undefined
    return {
      permissionMode: task.permissionMode,
      categories: engineToolCategories(engineId),
      grantedTools: [],
      folders: [...(task.folders ?? [])]
    }
  }

  /**
   * Execute up to `limit` pending handoffs (default 3), one per teammate:
   * the oldest pending handoff of each ready teammate on the roster, in
   * roster order. A teammate already executing or with nothing pending is
   * skipped without counting. Before taking work, stale handoffs are swept
   * and any failed outcome writes are retried. Each handoff is leased
   * `accepted` before it runs, so a failed completion write can never lead
   * to a second execution; the outcome is retried on a later drain instead.
   * Per-teammate failures are isolated and the remaining teammates still
   * get their turn.
   */
  async drainPending(limit = 3): Promise<TeammateExecutorDrainResult> {
    const result: TeammateExecutorDrainResult = { executed: 0, completed: 0, failed: 0 }
    const max = normalizeLimit(limit)
    if (max === 0) return result

    const profiles = await this.resolveProfiles()
    const routines = await this.resolveRoutines()
    const teammates = await profiles.list()

    await this.sweepHandoffs(routines, teammates)
    await this.retryUnresolvedOutcomes(routines)

    for (const teammate of teammates) {
      if (result.executed >= max) break
      if (!teammate?.id || !isTeammateReadyToAct(teammate)) continue
      if (this.inFlight.has(teammate.id)) continue
      // Claim the teammate before any await, so an overlapping drain that
      // resumes while this one is reading state or running already sees
      // the claim and skips — check and claim are one synchronous step.
      this.inFlight.add(teammate.id)
      try {
        // Pending handoffs come back in creation order, so the first entry
        // is the oldest waiting handoff for this teammate.
        const pending = await routines.pendingHandoffs(teammate.id)
        const handoff = pending[0]
        if (!handoff) continue

        // The lease: move the handoff out of `pending` before running it.
        // If this write fails nothing runs (a run without a lease could
        // execute twice); if it succeeds a later completion-write failure
        // leaves an `accepted` record, which the next drain never re-runs.
        try {
          await routines.resolveHandoff(handoff.id, 'accepted', undefined, teammate.id)
        } catch (error) {
          console.warn(
            `[teammateExecutor] could not claim handoff "${handoff.id}"; it stays pending for a later drain.`,
            error
          )
          continue
        }

        result.executed += 1
        try {
          const digest = await this.memoryDigest(profiles, teammate.id)
          const instruction = buildTeammateRunInstruction({ teammate, digest, handoff })
          const runner = await this.resolveRunner()
          const mode = teammateMode(teammate)
          const permissions = this.runPermissions(handoff.taskId, teammate.engineId)
          const runResult = await runner.run({
            taskId: handoff.taskId ?? handoff.id,
            role: TEAMMATE_RUN_ROLE,
            instruction,
            engineId: teammate.engineId,
            mode,
            /* A teammate is a coworker acting in its own right, not a leaf:
             * it may use the switchboard's tools, and the switchboard's own
             * fences (engine, mandate, depth, fan-out) still decide each
             * spawn. Without this the read-only grant strips them and every
             * coworker is silently unable to build sub-agents. */
            canDelegate: true,
            ...(permissions ? { permissions } : {})
          })
          await this.settleHandoff(routines, handoff.id, {
            status: 'completed',
            result: resultText(runResult),
            resolvedBy: teammate.id
          })
          result.completed += 1
        } catch (error) {
          result.failed += 1
          await this.settleHandoff(routines, handoff.id, {
            status: 'rejected',
            result: failureReason(error),
            resolvedBy: teammate.id
          })
        }
      } catch (error) {
        console.warn(
          `[teammateExecutor] could not read pending handoffs for teammate "${teammate.id}"; skipping it this round.`,
          error
        )
      } finally {
        this.inFlight.delete(teammate.id)
      }
    }
    return result
  }
}

export const teammateExecutor = new TeammateExecutor()
