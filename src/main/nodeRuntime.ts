/**
 * Resolving the binary that runs Node code for the app's child processes.
 *
 * In a packaged build the app binary cannot act as Node: the `RunAsNode` fuse is
 * disabled (scripts/afterPack.mjs), so spawning `process.execPath` with
 * `ELECTRON_RUN_AS_NODE=1` no longer runs a script — it opens a second copy of
 * the app. Every spawn of Node code therefore resolves a real Node runtime: the
 * binary bundled at `node/` in the app resources first, then a `node` on the
 * PATH. Only a development Electron binary, which still honours the flag, keeps
 * the `process.execPath` runner.
 */
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { app } from 'electron'

export interface NodeRuntime {
  command: string
  /** Env additions this runner needs. `ELECTRON_RUN_AS_NODE` appears only when
   *  the command is the Electron binary itself; a real Node binary needs none. */
  env: Record<string, string>
}

export const NODE_RUNTIME_UNAVAILABLE =
  'No Node runtime is available to run this script. The packaged app binary cannot act as Node (its RunAsNode fuse is disabled), so install Node on the PATH or put a node executable in the app resources at node/node.exe.'

function nodeFileName(): string {
  return process.platform === 'win32' ? 'node.exe' : 'node'
}

/** A real `node` from the PATH. A `.cmd` shim is never returned: it would need a
 *  shell, and this repo spawns with an argv array only. */
export function nodeOnPath(): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, nodeFileName())
    if (existsSync(candidate)) return candidate
  }
  return null
}

export function resolveNodeRuntime(): NodeRuntime | null {
  // Outside Electron, process.execPath already is a Node binary. (Checked
  // first so plain-Node callers never touch the Electron `app` binding.)
  if (!process.versions.electron) return { command: process.execPath, env: {} }
  // An explicit override wins in DEVELOPMENT only, mirroring
  // SELFIMPULSE_ENGINE_BIN. A packaged build resolves only the bundled
  // node (or PATH node below): a polluted launch env must never choose
  // the executable this function returns.
  const override = !app.isPackaged ? process.env.SELFIMPULSE_NODE_BIN : undefined
  if (override && existsSync(override)) return { command: override, env: {} }
  // A development Electron binary still honours the flag; the packaged one has
  // the fuse removed and must never be asked to act as Node.
  if (!app.isPackaged) return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } }
  const bundled = process.resourcesPath
    ? join(process.resourcesPath, 'node', nodeFileName())
    : ''
  for (const candidate of [bundled, nodeOnPath() ?? '']) {
    if (candidate && existsSync(candidate)) return { command: candidate, env: {} }
  }
  return null
}

export function requireNodeRuntime(): NodeRuntime {
  const runtime = resolveNodeRuntime()
  if (!runtime) throw new Error(NODE_RUNTIME_UNAVAILABLE)
  return runtime
}
