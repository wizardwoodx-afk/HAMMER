/**
 * The task's engine, and the compatibility mode that travels with it.
 *
 * A task persisted before engines existed carries only `mode`. A task written
 * now carries `engineId` and the matching `mode`, derived from the engine, so
 * older code paths and stored data keep working unchanged. Reading is always
 * tolerant (`engineId` first, then the old mode, then personal); writing is
 * always engine-first and never rewrites history just by loading it.
 */
import { engineForMode, modeForEngine, resolvedEngineId } from '@shared/engines'
import type { EngineId } from '@shared/engines'
import { assertEngineUnchanged } from './policy'

/** Every shape that may carry an engine or the old mode. */
export interface EngineBearingTask {
  engineId?: EngineId | string
  mode?: string
}

/** The engine a task resolves to. Never mutates the task or its file. */
export function taskEngineId(task: EngineBearingTask | undefined): EngineId {
  return resolvedEngineId(task)
}

/** The fields a new task is written with: the engine, then the mode it implies. */
export function engineFieldsFor(engineId: EngineId): { engineId: EngineId; mode: 'chat' | 'cowork' } {
  return { engineId, mode: modeForEngine(engineId) }
}

/**
 * The engine a create/update request asks for. An explicit `engineId` wins;
 * an old caller that only sends `mode` still lands on the matching engine.
 */
export function requestedEngine(input: EngineBearingTask | undefined): EngineId {
  return resolvedEngineId(input)
}

/**
 * Refuse a task update that would move an existing task to another engine.
 * The engine decides the data boundary, credentials and toolbelt, so a
 * re-label in place would silently move the task's data. Returns the engine
 * the task stays on.
 */
export function assertTaskEngineUnchanged(
  task: EngineBearingTask,
  requested: EngineBearingTask
): EngineId {
  const current = taskEngineId(task)
  const next =
    requested.engineId !== undefined
      ? resolvedEngineId({ engineId: requested.engineId })
      : requested.mode !== undefined
        ? engineForMode(requested.mode)
        : current
  assertEngineUnchanged(current, next)
  return current
}
