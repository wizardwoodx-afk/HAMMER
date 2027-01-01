/**
 * Task-based parallel subagent pool for SelfImpulse.
 *
 * Supports tool-enabled role profiles (coder, explore, reviewer, researcher)
 * with explicit tool allowlists, bounded concurrency, per-task timeouts, and
 * structured result aggregation.
 *
 * The batch is engine-bound when the caller names an engine: a profile whose
 * tools the engine cannot run is refused per task instead of silently losing
 * its writes or shell, and the single-agent Personal engine holds the batch to
 * a smaller concurrency than the team-capable Work engine.
 */

import type { EngineId } from '@shared/engines'
import { resolveEngine } from '@shared/engines'
import type { EngineDefinition } from '@shared/engines/schema'

export type SubagentProfileId = 'coder' | 'explore' | 'reviewer' | 'researcher'

export interface SubagentProfile {
  id: SubagentProfileId
  label: string
  description: string
  allowedTools: readonly string[]
  readOnly: boolean
  maxTurns: number
}

export const SUBAGENT_PROFILES: Record<SubagentProfileId, SubagentProfile> = {
  coder: {
    id: 'coder',
    label: 'Coder',
    description: 'Implements code changes, runs tests, and verifies builds.',
    allowedTools: ['read_file', 'write_file', 'edit_file', 'run_command', 'search_files'],
    readOnly: false,
    maxTurns: 25
  },
  explore: {
    id: 'explore',
    label: 'Explorer',
    description: 'Searches and maps codebases, symbols, and architecture.',
    allowedTools: ['read_file', 'search_files', 'list_directory'],
    readOnly: true,
    maxTurns: 15
  },
  reviewer: {
    id: 'reviewer',
    label: 'Reviewer',
    description: 'Audits diffs, security boundaries, and test coverage.',
    allowedTools: ['read_file', 'search_files', 'run_command'],
    readOnly: true,
    maxTurns: 12
  },
  researcher: {
    id: 'researcher',
    label: 'Researcher',
    description: 'Gathers documentation and synthesizes technical findings.',
    allowedTools: ['read_file', 'search_files', 'web_search'],
    readOnly: true,
    maxTurns: 15
  }
}

export interface SubagentTaskInput {
  id: string
  profile: SubagentProfileId
  prompt: string
  context?: Record<string, unknown>
  timeoutMs?: number
}

export interface SubagentTaskResult {
  id: string
  profile: SubagentProfileId
  ok: boolean
  output: string
  durationMs: number
  error?: string
}

export type SubagentExecutor = (
  task: SubagentTaskInput,
  profile: SubagentProfile,
  signal: AbortSignal
) => Promise<string>

export interface ParallelDelegationOptions {
  maxConcurrency?: number
  signal?: AbortSignal
  /**
   * The engine the batch runs under. Its runtime capabilities decide which
   * profiles may run at all (a writing or executing profile needs workspace
   * and shell), and its orchestration posture bounds concurrency: the
   * team-capable Work engine keeps the pool's default of four, the
   * single-agent Personal engine holds it to two.
   */
  engineId?: EngineId
}

/**
 * Why one profile cannot run under an engine, or null when it can. The pool
 * never widens an engine's runtime: a profile that writes or executes needs
 * the workspace and shell capabilities the engine may not grant, and a
 * command-running profile needs shell even when it is otherwise read-only.
 */
export function profileEngineRefusal(
  profile: SubagentProfile,
  engine: EngineDefinition
): string | null {
  if (!profile.readOnly && (!engine.runtime.workspace || !engine.runtime.shell)) {
    return `Profile "${profile.id}" writes or executes, and the ${engine.id} engine does not grant the workspace and shell capabilities. Use the work engine or a read-only profile.`
  }
  if (profile.allowedTools.includes('run_command') && !engine.runtime.shell) {
    return `Profile "${profile.id}" can run commands, and the ${engine.id} engine does not grant the shell capability.`
  }
  return null
}

/**
 * Execute a batch of task-based subagents with bounded concurrency and
 * per-task timeout isolation.
 */
export async function runParallelSubagents(
  tasks: readonly SubagentTaskInput[],
  executor: SubagentExecutor,
  options: ParallelDelegationOptions = {}
): Promise<SubagentTaskResult[]> {
  if (tasks.length === 0) return []
  const engine = options.engineId === undefined ? undefined : resolveEngine(options.engineId)
  /* The engine's orchestration posture is an upper bound on the batch: team
   * orchestration keeps four, single-agent orchestration holds two. A caller
   * may ask for less, never more. */
  const engineConcurrency = engine === undefined ? 4 : engine.orchestration.teamAllowed ? 4 : 2
  const maxConcurrency = Math.max(
    1,
    Math.min(options.maxConcurrency ?? engineConcurrency, engineConcurrency, tasks.length)
  )
  const results: SubagentTaskResult[] = new Array(tasks.length)
  let nextIndex = 0

  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIndex++
      if (idx >= tasks.length) return
      const task = tasks[idx]
      const profile = SUBAGENT_PROFILES[task.profile]
      const started = Date.now()

      if (options.signal?.aborted) {
        results[idx] = {
          id: task.id,
          profile: task.profile,
          ok: false,
          output: '',
          durationMs: Date.now() - started,
          error: 'Aborted before execution'
        }
        continue
      }

      const engineRefusal = engine === undefined ? null : profileEngineRefusal(profile, engine)
      if (engineRefusal !== null) {
        results[idx] = {
          id: task.id,
          profile: task.profile,
          ok: false,
          output: '',
          durationMs: Date.now() - started,
          error: engineRefusal
        }
        continue
      }

      const controller = new AbortController()
      const onParentAbort = (): void => controller.abort()
      options.signal?.addEventListener('abort', onParentAbort, { once: true })

      const timeoutMs = task.timeoutMs ?? 120_000
      const timer = setTimeout(() => controller.abort(), timeoutMs)

      try {
        const output = await executor(task, profile, controller.signal)
        results[idx] = {
          id: task.id,
          profile: task.profile,
          ok: true,
          output,
          durationMs: Date.now() - started
        }
      } catch (err) {
        results[idx] = {
          id: task.id,
          profile: task.profile,
          ok: false,
          output: '',
          durationMs: Date.now() - started,
          error: err instanceof Error ? err.message : String(err)
        }
      } finally {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onParentAbort)
      }
    }
  }

  await Promise.all(Array.from({ length: maxConcurrency }, () => worker()))
  return results
}
