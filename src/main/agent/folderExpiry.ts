import type { Task } from '@shared/types'

/** Folders whose time-box has not lapsed, compared at the given instant. */
export function liveFolders(task: Task, now = new Date()): string[] {
  const cutoff = now.toISOString()
  return task.folders.filter((folder) => {
    const until = task.folderExpiries?.[folder]
    return !until || until > cutoff
  })
}
