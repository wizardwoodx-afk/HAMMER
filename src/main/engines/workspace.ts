/**
 * A task's workspace roots, intersected with its engine's data boundary.
 *
 * The engine is the authority for what a task may reach, so the runtime never
 * builds roots as "workspace + every folder on the task" by itself. It asks
 * this module, which:
 *
 *   - always includes the task's own workspace;
 *   - includes the folders granted to the task;
 *   - drops a granted folder that a coworker of the *other* engine also holds
 *     (cross-engine access is denied by every engine definition);
 *   - adds an engine's default roots only when that engine does not require
 *     explicit grants (the work engine starts with none).
 *
 * The canonical read/write check (traversal, symlink escape, cross-engine
 * realpath) stays in `boundary.ts`; this module only decides the root set.
 */
import { resolve } from 'node:path'
import { resolveEngine, resolvedEngineId } from '@shared/engines'
import type { EngineId } from '@shared/engines'
import { withinCanonical } from './boundary'

/** One coworker's engine facts, as the boundary sees them. */
export interface EngineWorkspaceSubject {
  id: string
  engineId: EngineId
  grantedFolders?: string[]
}

export interface EngineWorkspaceOptions {
  /** The task's own workspace: always reachable. */
  workspace: string
  /** Every coworker on this machine, so cross-engine grants can be seen. */
  coworkers?: readonly EngineWorkspaceSubject[]
}

/**
 * The boundary subjects a task list carries. Accepts store summaries or full
 * tasks: the engine resolves from `engineId` first, then the old mode, and the
 * folders are whatever the record holds.
 */
export function workspaceSubjectsFromTasks(
  tasks: ReadonlyArray<{ id: string; engineId?: unknown; mode?: unknown; folders?: string[] }>
): EngineWorkspaceSubject[] {
  return tasks.map((task) => ({
    id: task.id,
    engineId: resolvedEngineId(task),
    grantedFolders: task.folders ?? []
  }))
}

export interface ForeignEngineFolder {
  folder: string
  engineId: EngineId
  coworkerId: string
}

/** Folders held by a coworker of a different engine than `subject`. */
export function foreignEngineFolders(
  subject: EngineWorkspaceSubject,
  coworkers: readonly EngineWorkspaceSubject[] = []
): ForeignEngineFolder[] {
  const out: ForeignEngineFolder[] = []
  for (const coworker of coworkers) {
    if (coworker.id === subject.id) continue
    if (coworker.engineId === subject.engineId) continue
    for (const folder of coworker.grantedFolders ?? []) {
      out.push({ folder: resolve(folder), engineId: coworker.engineId, coworkerId: coworker.id })
    }
  }
  return out
}

/**
 * The final root set for one task. Paths are absolute and de-duplicated; the
 * cross-engine filter is lexical (the canonical check runs again on access).
 *
 * A grant is dropped when it overlaps a folder held by the other engine in
 * either direction. A root list cannot express "this folder minus that
 * subfolder", so keeping a grant that merely *contains* the other engine's
 * folder would hand its data to this task through the parent root.
 */
export function engineWorkspaceRoots(
  subject: EngineWorkspaceSubject,
  options: EngineWorkspaceOptions
): string[] {
  const engine = resolveEngine(subject.engineId)
  const foreign = foreignEngineFolders(subject, options.coworkers)
  const overlapsForeign = (folder: string): boolean =>
    foreign.some(
      (entry) => withinCanonical(entry.folder, folder) || withinCanonical(folder, entry.folder)
    )
  const granted = (subject.grantedFolders ?? []).map((folder) => resolve(folder)).filter((folder) => !overlapsForeign(folder))
  /* Default roots are engine-owned, but the intersection is the rule for every
   * root this module emits: a default that overlaps the other engine's folder
   * is dropped exactly like a grant. */
  const defaults = (
    engine.dataBoundary.rootsRequireExplicitGrant ? [] : engine.dataBoundary.defaultRoots
  )
    .map((folder) => resolve(folder))
    .filter((folder) => !overlapsForeign(folder))
  return [...new Set([resolve(options.workspace), ...defaults, ...granted])]
}

/**
 * Why a folder is missing from a task's roots, when the engine is the reason:
 * held by another engine's coworker, or not granted at all. `undefined` means
 * the folder is in the effective root set (or is the workspace).
 *
 * The answer is derived from {@link engineWorkspaceRoots}, so it can never say
 * a folder is allowed that the root set dropped.
 */
export function engineFolderRefusal(
  subject: EngineWorkspaceSubject,
  options: EngineWorkspaceOptions,
  folder: string
): 'cross-engine' | 'not-granted' | undefined {
  const target = resolve(folder)
  const roots = engineWorkspaceRoots(subject, options)
  if (roots.some((root) => withinCanonical(root, target))) return undefined
  const foreign = foreignEngineFolders(subject, options.coworkers).find((entry) =>
    withinCanonical(entry.folder, target)
  )
  if (foreign) return 'cross-engine'
  return 'not-granted'
}
