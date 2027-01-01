import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import type { ExplorerEntry, ExplorerListing } from '@shared/types'
import { store } from '../store'
import { taskWorkspace } from '../paths'
import { isWithin, PathAccessError, resolveSafePath } from '../security'
import { liveFolders } from '../agent/folderExpiry'
import { classifyPath } from './fileKinds'

/** Directories that are noise when browsing a task's files. Dot-directories
 *  (.git, .cache, tool state) are filtered separately in isHiddenDirectory. */
const SKIP_DIRECTORIES = new Set(['node_modules', 'dist', 'release'])

/** The most rows a single directory may hand back. Beyond it the listing is
 *  truncated so one giant folder cannot swallow the panel. */
const MAX_ENTRIES = 2000

function isHiddenDirectory(name: string): boolean {
  return name.startsWith('.') || SKIP_DIRECTORIES.has(name)
}

/** Never let a raw filesystem error reach the renderer: translate the codes a
 *  person can act on into a short label. A PathAccessError is already written
 *  for a human, so it passes through untouched. */
function friendlyError(error: unknown): Error {
  if (error instanceof PathAccessError) return new Error(error.message)
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (code === 'ENOENT') return new Error('That folder no longer exists.')
  if (code === 'EACCES' || code === 'EPERM') return new Error('This folder cannot be read.')
  if (code === 'ENOTDIR') return new Error('That is not a folder.')
  return new Error('Could not read this folder.')
}

async function realOf(path: string): Promise<string> {
  try {
    return await fs.realpath(path)
  } catch {
    return path
  }
}

/**
 * Reads one directory into explorer rows. A child that is a symlink escaping
 *  the granted folders is dropped here, so it can never be walked into; the
 *  real containment check runs again, on both sides, when it is expanded.
 *
 *  The candidate count is kept separately from the row cap. Once the cap is
 *  reached the remaining names are counted but never statted or classified — a
 *  single huge folder must not turn one panel refresh into thousands of stats.
 */
async function readEntries(
  dirAbs: string,
  realRoots: string[]
): Promise<{ entries: ExplorerEntry[]; candidates: number }> {
  const dirents = await fs.readdir(dirAbs, { withFileTypes: true })
  const entries: ExplorerEntry[] = []
  let candidates = 0

  for (const dirent of dirents) {
    const name = dirent.name
    if (dirent.isDirectory() && isHiddenDirectory(name)) continue
    candidates += 1
    if (entries.length >= MAX_ENTRIES) continue

    const childAbs = join(dirAbs, name)
    const realChild = await fs.realpath(childAbs).catch(() => null)
    if (!realChild) continue
    if (!realRoots.some((root) => isWithin(root, realChild))) continue

    let stats
    try {
      stats = await fs.stat(childAbs)
    } catch {
      continue
    }

    entries.push({
      name,
      relPath: childAbs,
      kind: stats.isDirectory() ? 'directory' : 'file',
      fileKind: stats.isDirectory() ? undefined : classifyPath(childAbs),
      size: stats.isDirectory() ? 0 : stats.size,
      modifiedAt: stats.mtime.toISOString()
    })
  }

  return { entries, candidates }
}

/** Directories first, then by name without regard to case. */
function sortEntries(entries: ExplorerEntry[]): ExplorerEntry[] {
  return entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
    const an = a.name.toLowerCase()
    const bn = b.name.toLowerCase()
    if (an === bn) return 0
    return an < bn ? -1 : 1
  })
}

function finish(path: string, entries: ExplorerEntry[], candidates: number): ExplorerListing {
  const sorted = sortEntries(entries)
  return {
    path,
    entries: sorted.slice(0, MAX_ENTRIES),
    truncated: candidates > MAX_ENTRIES
  }
}

/**
 * Lists one governed directory for the in-app file explorer. The allowed roots
 * are the task's own workspace plus the folder grants that have not lapsed. The
 * empty path is the explorer's top: one node for the workspace and one for each
 * live grant — an expired grant is filtered by `liveFolders`, so it never
 * appears. Any other path is resolved through `resolveSafePath`, so anything
 * outside the grants — or behind a symlink that leaves them — is refused before
 * a single entry is read.
 */
export async function listExplorerDirectory(taskId: string, relPath: string): Promise<ExplorerListing> {
  const task = store.getTask(taskId)
  if (!task) throw new Error('Task not found.')

  const workspace = taskWorkspace(taskId)
  const granted = liveFolders(task)
  const roots = [workspace, ...granted]
  const realRoots = await Promise.all(roots.map(realOf))

  if (!relPath) {
    const workspaceStats = await fs.stat(workspace).catch(() => null)
    const workspaceNode: ExplorerEntry = {
      name: basename(workspace) || workspace,
      relPath: '.',
      kind: 'directory',
      size: 0,
      modifiedAt: (workspaceStats?.mtime ?? new Date()).toISOString()
    }

    const grantNodes: ExplorerEntry[] = []
    for (const folder of granted) {
      const realFolder = await realOf(folder)
      if (!realRoots.some((root) => isWithin(root, realFolder))) continue
      const stats = await fs.stat(folder).catch(() => null)
      grantNodes.push({
        name: basename(folder) || folder,
        relPath: folder,
        kind: 'directory',
        size: 0,
        modifiedAt: (stats?.mtime ?? new Date()).toISOString()
      })
    }

    return { path: workspace, entries: [workspaceNode, ...grantNodes], truncated: false }
  }

  let dirAbs: string
  try {
    dirAbs = await resolveSafePath(roots, relPath, { mode: 'read' })
  } catch (error) {
    throw friendlyError(error)
  }

  let read: { entries: ExplorerEntry[]; candidates: number }
  try {
    read = await readEntries(dirAbs, realRoots)
  } catch (error) {
    throw friendlyError(error)
  }

  return finish(dirAbs, read.entries, read.candidates)
}
