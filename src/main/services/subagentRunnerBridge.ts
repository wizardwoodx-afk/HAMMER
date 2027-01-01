/**
 * Runner bridge for the Sub-agent Switchboard.
 *
 * The switchboard owns the fences, the mandate and the run ledger; the shared
 * sub-agent service (`agent/subagents`) owns the live provider-backed run
 * rail. This module is the one seam between them: it implements the
 * switchboard's optional `awaitOutcome` port by starting (or observing) one
 * runner run for the hired worker and resolving with that run's report or
 * failure.
 *
 * Rules it keeps:
 * - **Lazy sources.** The runner (and its durable store) is resolved through
 *   a function, so importing the wiring module touches no filesystem or
 *   Electron surface; nothing is imported until a mandate actually runs.
 * - **Observe before start.** One switchboard run maps to at most one runner
 *   run. A repeated await (a retry after a failed settle write) observes the
 *   recorded runner run instead of executing the mandate twice, and a run
 *   that is already terminal is answered from its record: a settled run can
 *   never receive a report, so executing its mandate would be pure waste.
 * - **Fail-soft.** A busy, refusing or crashing runner settles the
 *   switchboard run as failed with the reason; the port never rejects, so the
 *   switchboard always has an outcome to record.
 * - **No invented spend.** The runner reports tokens, not dollars, so
 *   `spentMicros` stays 0 rather than a made-up conversion.
 *
 * The worker's switchboard role is remembered in-process (the run record does
 * not store it) so the runner run wears the closest staff voice and the
 * read-only view can name the role. After a restart the hint is gone and the
 * role reads as null; nothing is guessed from a slot name.
 */
import type { EngineId } from '@shared/engines'
import type { SubagentResult, SubagentRun, SubagentStaffRole } from '@shared/types'
import {
  isRunSettled,
  mandateBrief,
  type SubagentMandate,
  type SubagentOutcome,
  type SubagentRole,
  type SubagentRunRecord
} from './subagentSwitchboard'

/** The runner surface this bridge needs; the shared sub-agent service satisfies it. */
export interface RunnerBridgeRunner {
  start(input: RunnerBridgeRunInput): SubagentRun
  wait(runId: string): Promise<SubagentResult>
  get(runId: string): Promise<SubagentRun | undefined>
  /** Stops a started run by id (the registry's abort controller). */
  cancel?(runId: string): boolean
}

/** The run fields the bridge fills (the runner's own door narrows further). */
export interface RunnerBridgeRunInput {
  taskId: string
  role: SubagentStaffRole
  instruction: string
  engineId?: EngineId
  timeoutMs?: number
  /**
   * The mandate's tool list, enforced by the runner as an attenuation of its
   * read-only grant - not just stated in the instruction. Absent means no
   * extra narrowing.
   */
  allowedTools?: string[]
  /**
   * Whether the hired worker may use the switchboard's own tools. The
   * switchboard is the fence: a spawn from this worker is recorded under the
   * switchboard run below, so the depth cap still decides.
   */
  canDelegate?: boolean
  /** The switchboard run this worker belongs to (spawn lineage). */
  delegationParentRunId?: string | null
}

/** The switchboard read the bridge needs (the parent task and slot name). */
export interface RunnerBridgeBoard {
  getRun(runId: string): Promise<SubagentRunRecord>
}

/** The teammate fields the run instruction and engine resolution use. */
export interface RunnerBridgeTeammate {
  name?: string
  job?: string
  instructions?: string
  engineId?: EngineId
}

export interface RunnerBridgeTeammates {
  get(id: string): Promise<RunnerBridgeTeammate | null>
}

/**
 * Where the bridge reaches its collaborators. Each is a function (or a lazy
 * getter) so the module graph stays cheap at import time and tests can inject
 * fakes without a second singleton.
 */
export interface SubagentRunnerBridgeSources {
  runner(): Promise<RunnerBridgeRunner>
  board(): RunnerBridgeBoard
  teammates(): RunnerBridgeTeammates
}

/** One await from the switchboard's `awaitOutcome` port. */
export interface AwaitOutcomeInput {
  runId: string
  agentId: string
  mandate: SubagentMandate
}

/** The runner's instruction door caps a handoff at this many characters. */
export const RUNNER_INSTRUCTION_MAX_CHARS = 8_000
/** Bound on the in-process role hints and runner-run links (oldest dropped). */
const MAX_REMEMBERED = 500
const NAME_MAX_CHARS = 200
const JOB_MAX_CHARS = 500
const STANDING_MAX_CHARS = 1_500

function capped(value: unknown, maxChars: number): string {
  const text = String(value ?? '').trim()
  return text.length > maxChars ? text.slice(0, maxChars - 1).trimEnd() + '…' : text
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error) ?? String(error)
  } catch {
    return String(error)
  }
}

/**
 * The closest staff voice for one switchboard role. The switchboard role
 * picks the mandate's flavor; the runner role only picks the run's voice,
 * tool categories and report size, so this is a narrowing map, never a
 * promotion.
 */
export function staffRoleFor(role: SubagentRole | null): SubagentStaffRole {
  switch (role) {
    case 'analyst':
      return 'analyze'
    case 'engineer':
      return 'engineering'
    case 'reviewer':
      return 'verify'
    case 'operator':
      return 'operations'
    case 'researcher':
    case 'writer':
    default:
      return 'research'
  }
}

/**
 * The self-contained instruction one runner run receives: who the hired
 * worker is, what it remembers as standing instructions, and the mandate as
 * the brief (objective, context, boundaries, reply contract). Clipped at the
 * runner's door cap when a huge mandate would otherwise be refused.
 */
export function buildRunnerInstruction(input: {
  mandate: SubagentMandate
  slotName: string
  teammate?: RunnerBridgeTeammate | null
}): string {
  const name = capped(input.teammate?.name, NAME_MAX_CHARS)
  const job = capped(input.teammate?.job, JOB_MAX_CHARS)
  const standing = capped(input.teammate?.instructions, STANDING_MAX_CHARS)
  const lines: string[] = [
    name
      ? `You are ${name}${job ? `, ${job}` : ''}, a hired worker acting in your own right.`
      : 'You are a hired worker acting in your own right.'
  ]
  if (standing) lines.push(`Standing instructions:\n${standing}`)
  lines.push(mandateBrief(input.slotName, input.mandate))
  const instruction = lines.join('\n\n')
  return instruction.length > RUNNER_INSTRUCTION_MAX_CHARS
    ? instruction.slice(0, RUNNER_INSTRUCTION_MAX_CHARS)
    : instruction
}

/**
 * The runner run's terminal status as the switchboard's outcome vocabulary.
 * Only a recorded completed run may claim success: an unknown or still-running
 * record (evicted from the rail, a failed durable write) is reported failed,
 * never invented as a success the runner did not record.
 */
function outcomeStatus(run: SubagentRun | undefined): SubagentOutcome['status'] {
  if (run?.status === 'cancelled') return 'cancelled'
  if (run?.status === 'failed') {
    return /timed out/i.test(run.error ?? '') ? 'timed_out' : 'failed'
  }
  if (run?.status === 'completed') return 'succeeded'
  return 'failed'
}

/**
 * The outcome of a switchboard run that is already terminal: the recorded
 * state is the answer, so no runner run is started for it (a settled run is
 * reaped and can never receive a report; executing its mandate anyway would
 * spend budget on work nobody can settle).
 */
function outcomeOfSettledRecord(record: SubagentRunRecord): SubagentOutcome {
  const status =
    record.status === 'succeeded' ||
    record.status === 'failed' ||
    record.status === 'timed_out' ||
    record.status === 'cancelled'
      ? record.status
      : 'failed'
  return {
    status,
    result:
      record.result ?? `the run already settled (${record.status}) before the runner started`,
    spentMicros: record.spentMicros
  }
}

/** The compact report as settle text: summary, numbered findings, runner error. */
function formatOutcome(result: SubagentResult, error?: string): string {
  const summary = String(result?.summary ?? '').trim() || 'The sub-agent returned no summary.'
  const findings = (Array.isArray(result?.findings) ? result.findings : [])
    .map((finding) => String(finding ?? '').trim())
    .filter(Boolean)
    .map((finding, index) => `${index + 1}. ${finding}`)
  const lines = [summary, ...findings]
  const reason = String(error ?? '').trim()
  if (reason) lines.push(`Runner error: ${reason}`)
  return lines.join('\n')
}

export class SubagentRunnerBridge {
  private readonly sources: SubagentRunnerBridgeSources
  /** switchboard run id → the runner run it started (bounded, oldest first). */
  private readonly runnerRunBySwitchboardRun = new Map<string, string>()
  /** One in-flight await per switchboard run: concurrent calls share it. */
  private readonly inFlight = new Map<string, Promise<SubagentOutcome>>()
  /** child agent id → the switchboard role it was hired under (process-local). */
  private readonly hiredRoles = new Map<string, SubagentRole>()

  constructor(sources: SubagentRunnerBridgeSources) {
    this.sources = sources
  }

  /** Remember the role a hire was made under (the run record does not store it). */
  recordHiredRole(agentId: string, role: SubagentRole): void {
    if (!agentId) return
    this.hiredRoles.delete(agentId)
    this.hiredRoles.set(agentId, role)
    this.trim(this.hiredRoles)
  }

  /** The role last hired for this worker, or null when unknown (restart). */
  roleOf(agentId: string): SubagentRole | null {
    return this.hiredRoles.get(agentId) ?? null
  }

  /**
   * The switchboard's `awaitOutcome` port: start or observe the runner run for
   * the hired worker and resolve with its result/error. Never rejects.
   */
  async awaitOutcome(input: AwaitOutcomeInput): Promise<SubagentOutcome> {
    const shared = this.inFlight.get(input.runId)
    if (shared) return shared
    const work = this.startOrObserve(input).finally(() => {
      this.inFlight.delete(input.runId)
    })
    this.inFlight.set(input.runId, work)
    return work
  }

  private async startOrObserve(input: AwaitOutcomeInput): Promise<SubagentOutcome> {
    try {
      const runner = await this.sources.runner()
      const observed = this.runnerRunBySwitchboardRun.get(input.runId)
      if (observed !== undefined) return await this.outcomeOf(runner, observed)
      const record = await this.sources.board().getRun(input.runId)
      /* A run settled while this await was queued (the sweep, or the parent
       * settling by hand) must not start a runner run: its mandate would
       * execute for a record nothing can settle, and the late settle would
       * then only conflict. The recorded outcome is the answer. */
      if (isRunSettled(record)) return outcomeOfSettledRecord(record)
      const teammate = await this.sources
        .teammates()
        .get(input.agentId)
        .catch(() => null)
      const started = runner.start({
        taskId: record.parentId,
        role: staffRoleFor(this.roleOf(input.agentId)),
        instruction: buildRunnerInstruction({
          mandate: input.mandate,
          slotName: record.slotName,
          teammate
        }),
        allowedTools: [...input.mandate.allowedTools],
        /* A hired worker is a coworker, not a leaf: it may use the
         * switchboard's tools, and any spawn it issues is recorded under
         * this run so the depth fence still counts it. */
        canDelegate: true,
        delegationParentRunId: input.runId,
        ...(teammate?.engineId ? { engineId: teammate.engineId } : {}),
        timeoutMs: input.mandate.timeoutMs
      })
      this.runnerRunBySwitchboardRun.delete(input.runId)
      this.runnerRunBySwitchboardRun.set(input.runId, started.id)
      this.trim(this.runnerRunBySwitchboardRun)
      return await this.outcomeOf(runner, started.id)
    } catch (error) {
      /* Fail-soft: a busy, refusing or crashing runner becomes the run's
       * recorded failure instead of a rejection the switchboard cannot settle. */
      return {
        status: 'failed',
        result: `the sub-agent runner could not take the run: ${messageOf(error)}`,
        spentMicros: 0
      }
    }
  }

  private async outcomeOf(
    runner: RunnerBridgeRunner,
    runnerRunId: string
  ): Promise<SubagentOutcome> {
    const result = await runner.wait(runnerRunId)
    const run = await runner.get(runnerRunId).catch(() => undefined)
    return {
      status: outcomeStatus(run),
      result: formatOutcome(
        result,
        run?.error ?? (run === undefined ? 'the runner run record could not be read back' : undefined)
      ),
      resultJson: {
        runnerRunId,
        role: run?.role ?? null,
        runnerStatus: run?.status ?? null,
        artifacts: result.artifacts ?? []
      },
      // The runner accounts in tokens; the switchboard's budget is in
      // micro-dollars. No conversion is honest here, so nothing is claimed.
      spentMicros: 0
    }
  }

  /**
   * The switchboard's `cancelRun` port: stop the runner run started for this
   * switchboard run, when one was recorded. Best-effort by contract - the
   * switchboard logs a failure and still reaps; a run that already finished
   * simply refuses the cancel.
   */
  async cancelRun(input: { runId: string; agentId: string }): Promise<void> {
    const runnerRunId = this.runnerRunBySwitchboardRun.get(input.runId)
    if (runnerRunId === undefined) return
    const runner = await this.sources.runner()
    runner.cancel?.(runnerRunId)
  }

  /** Bound a remembered map without dropping live entries: oldest goes first. */
  private trim(map: Map<string, unknown>): void {
    while (map.size > MAX_REMEMBERED) {
      const oldest = map.keys().next().value
      if (oldest === undefined) return
      map.delete(oldest)
    }
  }
}
