/**
 * Starting a dependency's own CLI, without a shell.
 *
 * The repo bans the spawn `shell` option outright (`security-sinks.test.ts`), and
 * on Windows an npm-installed command is a `.cmd` shim that Node will not exec on
 * its own — which is exactly the situation a shell would be used to paper over. So
 * the shim is skipped: the package's JS entrypoint is located as a file and run by
 * a Node-compatible binary with an argv array, every argument inert.
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { appResourcePath } from '../../../resources'
import { requireNodeRuntime } from '../../../nodeRuntime'

/** Where a packaged app keeps its dependencies, besides the dev working tree. */
function moduleRoots(): string[] {
  // The app path, not the working directory: a shortcut can launch the app
  // from anywhere, and a dependency lookup that follows the launch directory
  // resolves to nothing (or to an unrelated tree) in production.
  const roots = [appResourcePath('node_modules')]
  if (process.resourcesPath) {
    roots.push(join(process.resourcesPath, 'app.asar', 'node_modules'))
    roots.push(join(process.resourcesPath, 'app.asar.unpacked', 'node_modules'))
  }
  return roots
}

/** `node_modules/<pkg>/<entry>`, or null when this machine does not have it. */
export function packageEntry(pkg: string, entry: string): string | null {
  for (const root of moduleRoots()) {
    const candidate = join(root, pkg, entry)
    if (existsSync(candidate)) return candidate
  }
  return null
}

/** Matches the primary shell tool's sanitizedEnv() baseline. New entries need a
 *  concrete runtime requirement and a security review; ambient inheritance does
 *  not count as one. */
const BASE_ENV_KEYS = [
  'PATH',
  'Path',
  'PATHEXT',
  'SystemRoot',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'ComSpec',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'HOME',
  'LANG',
  'LC_ALL',
  'TERM',
  'SHELL'
] as const

/** The only ambient values reviewed for a specific browser tool. Credentials,
 *  proxies, cloud SDK settings and runtime/loader controls are never additions. */
const TOOL_ENV_KEYS = ['PLAYWRIGHT_BROWSERS_PATH', 'CAMOUFOX_INSTALL_DIR'] as const

/** A minimal, explicit environment for every browser-channel subprocess. */
export function sanitizedEnv(additions: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of BASE_ENV_KEYS) {
    const value = process.env[key]
    if (value) env[key] = value
  }
  for (const key of TOOL_ENV_KEYS) {
    const value = additions[key]
    if (value) env[key] = value
  }
  return env
}

/** The binary that runs a JS entrypoint: a resolved Node runtime, with the env it
 *  needs. Only a development Electron binary acts as Node, through the
 *  ELECTRON_RUN_AS_NODE flag the runner fixes itself — never inherited or
 *  supplied by a caller. A real Node binary ignores the flag and gets it not at
 *  all. Throws when no runtime resolves, so a caller can report it. */
export function nodeRunner(args: string[], extraEnv: NodeJS.ProcessEnv = {}): {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
} {
  const runtime = requireNodeRuntime()
  return {
    command: runtime.command,
    args,
    env: { ...sanitizedEnv(extraEnv), ...runtime.env }
  }
}
