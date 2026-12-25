/**
 * The engine's path namespace.
 *
 * The supplied engine deliberately rejects Windows drive letters: inside the
 * engine, every path is POSIX and every path is inside the run's workspace.
 * SelfImpulse runs on Windows, so the host adapter gives the engine a small
 * virtual tree (`/co-work/<taskId>`) and maps it onto the real task folder
 * (`%APPDATA%/.../workspaces/<taskId>`). The engine's confinement checks keep
 * working unchanged; only the last mile, the operating-system calls, sees a
 * real Windows path.
 */

import { join } from 'node:path'
import { getPaths, taskWorkspace } from '../paths'

export const COWORK_VIRTUAL_ROOT = '/co-work'

export function virtualTaskWorkspace(taskId: string): string {
  return `${COWORK_VIRTUAL_ROOT}/${taskId}`
}

export function isVirtualWorkspacePath(input: string): boolean {
  return input === COWORK_VIRTUAL_ROOT || input.startsWith(`${COWORK_VIRTUAL_ROOT}/`)
}

export function toRealWorkspacePath(input: string): string {
  if (input === COWORK_VIRTUAL_ROOT) {
    return join(getPaths().cowork, 'agent', 'workspace')
  }
  if (!input.startsWith(`${COWORK_VIRTUAL_ROOT}/`)) return input
  const rest = input.slice(`${COWORK_VIRTUAL_ROOT}/`.length)
  if (!rest) return join(getPaths().cowork, 'agent', 'workspace')
  const [taskId, ...segments] = rest.split('/')
  const root = taskWorkspace(taskId ?? '')
  return segments.length ? join(root, ...segments) : root
}
