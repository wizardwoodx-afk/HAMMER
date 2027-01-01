/**
 * Rook's default workspace.
 *
 * The process working directory is not a workspace: a desktop shortcut can
 * launch the app in `C:\Windows\System32`, and a file tool that resolved there
 * would edit the operating system. The app's own workspace tree is explicit,
 * per-user and disposable; the temp directory is the last resort for hosts with
 * no Electron profile (probes, unit tests).
 */
import { tmpdir } from 'node:os'
import { getPaths } from '../paths'

export function defaultWorkspace(): string {
  try {
    const workspace = getPaths()?.workspaces
    if (typeof workspace === 'string' && workspace.length > 0) return workspace
  } catch {
    /* no Electron profile in this host */
  }
  return tmpdir()
}