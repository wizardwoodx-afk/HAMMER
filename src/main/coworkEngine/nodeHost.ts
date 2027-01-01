/**
 * NodeHost  the environment port for the Work engine.
 *
 * The engine core is deliberately environment-free (see
 * `engine/CONVENTIONS.md`). Everything it needs from Windows, Linux or macOS
 * arrives through this object: files, child processes, hashing, time and the
 * guarded network fetch. Nothing here knows about the renderer.
 */

import { spawn } from 'node:child_process'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { COWORK_VIRTUAL_ROOT, isVirtualWorkspacePath, toRealWorkspacePath } from './workspacePaths'
import { getPaths } from '../paths'
import { resolveSafePath } from '../security'
import type {
  Host,
  HostFileStat,
  HostListEntry,
  HostNet,
  SpawnRequest,
  SpawnResult
} from './engine/host/types'

const MAX_READ_BYTES = 8 * 1024 * 1024
const DEFAULT_SPAWN_TIMEOUT_MS = 120_000
const DEFAULT_MAX_OUTPUT_BYTES = 1 * 1024 * 1024

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function kindOf(dirent: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): HostFileStat['kind'] {
  if (dirent.isFile()) return 'file'
  if (dirent.isDirectory()) return 'dir'
  if (dirent.isSymbolicLink()) return 'symlink'
  return 'other'
}

function isInside(root: string, target: string): boolean {
  const normalizedRoot = root.endsWith(sep) ? root : `${root}${sep}`
  return target === root || target.startsWith(normalizedRoot)
}

/**
 * Canonicalize a path that may not fully exist yet: realpath the nearest
 * existing ancestor (resolving symlinks/junctions along the way), then
 * re-append the non-existing remainder segments lexically.
 */
async function canonicalize(p: string): Promise<string> {
  const rest: string[] = []
  let current = p
  for (;;) {
    try {
      const real = await fs.realpath(current)
      return rest.length ? join(real, ...rest.reverse()) : real
    } catch {
      const parent = dirname(current)
      if (parent === current) return p
      rest.push(basename(current))
      current = parent
    }
  }
}

/**
 * Realpath confinement for host fs operations. The engine's lexical guard
 * (pathGuard) cannot see symlinks: a junction inside the workspace pointing
 * outside looks "inside" lexically while the OS follows it out. This is
 * the host-side second wall — both the workspace root and the candidate
 * are canonicalized through realpath (nearest existing ancestor), and the
 * candidate must land inside the canonical root or the operation refuses.
 * Returns the canonical candidate path, or null when it escapes.
 */
export async function confineRealWorkspacePath(
  rootReal: string,
  candidateReal: string
): Promise<string | null> {
  const rootCanon = await canonicalize(rootReal)
  const candidateCanon = await canonicalize(candidateReal)
  return isInside(rootCanon, candidateCanon) ? candidateCanon : null
}

/** The real workspace root a virtual engine path belongs to. */
function workspaceRootRealFor(virtualPath: string): string | null {
  if (!isVirtualWorkspacePath(virtualPath)) return null
  const rest = virtualPath.slice(COWORK_VIRTUAL_ROOT.length).replace(/^\/+/, '')
  const taskId = rest.split('/')[0] ?? ''
  return toRealWorkspacePath(taskId ? `${COWORK_VIRTUAL_ROOT}/${taskId}` : COWORK_VIRTUAL_ROOT)
}

/**
 * Resolve an engine path to a confined real path, or null when the
 * canonical target escapes its workspace (symlink/junction escape).
 * Non-virtual paths fail closed unless explicitly inside a granted
 * workspace root verified by `resolveSafePath()`.
 */
async function confine(
  path: string,
  mode: 'read' | 'write' | 'delete' = 'write'
): Promise<string | null> {
  const real = toRealWorkspacePath(path)
  const root = workspaceRootRealFor(path)
  if (!root) {
    try {
      const paths = getPaths()
      const grantedRoots = [paths.workspaces, join(paths.cowork, 'agent', 'workspace')]
      return await resolveSafePath(grantedRoots, real, { mode })
    } catch {
      return null
    }
  }
  return confineRealWorkspacePath(root, real)
}

/**
 * Environment handed to spawned children: an explicit allowlist, never
 * the host's ambient environment. Full inheritance would leak every
 * secret in the app process (api keys, tokens) to any shell command the
 * engine runs. Caller-requested vars (request.env) are merged after —
 * they are deliberate, per-spawn choices by engine code, not ambient leak.
 */
const SPAWN_ENV_ALLOWLIST = [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'windir',
  'ComSpec',
  'TEMP',
  'TMP',
  'OS',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_IDENTIFIER'
] as const

export function spawnEnv(extra?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of SPAWN_ENV_ALLOWLIST) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  // Windows env keys are case-insensitive; PATH often arrives as 'Path'.
  if (env.PATH === undefined && process.env.Path !== undefined) env.PATH = process.env.Path
  return { ...env, ...(extra ?? {}) }
}

const nodeFs: Host['fs'] = {
  async readFile(path, options) {
    try {
      const real = await confine(path, 'read')
      if (!real) return { ok: false, code: 'path_escape', message: 'Path escapes the workspace through a symlink or junction; refused.' }
      const stat = await fs.stat(real)
      const maxBytes = options?.maxBytes ?? MAX_READ_BYTES
      if (stat.size > maxBytes) {
        return {
          ok: false,
          code: 'too_large',
          message: `${basename(real)} is ${stat.size} bytes; this read is capped at ${maxBytes}.`
        }
      }
      const content = await fs.readFile(real, 'utf8')
      return { ok: true, content, bytes: Buffer.byteLength(content) }
    } catch (error) {
      return { ok: false, code: 'read_failed', message: errorText(error) }
    }
  },

  async writeFile(path, content, options) {
    try {
      const real = await confine(path)
      if (!real) return { ok: false, code: 'path_escape', message: 'Path escapes the workspace through a symlink or junction; refused.' }
      if (options?.createDirs !== false) await fs.mkdir(dirname(real), { recursive: true })
      await fs.writeFile(real, content, 'utf8')
      return { ok: true, bytes: Buffer.byteLength(content) }
    } catch (error) {
      return { ok: false, code: 'write_failed', message: errorText(error) }
    }
  },

  async appendFile(path, content) {
    try {
      const real = await confine(path)
      if (!real) return { ok: false, code: 'path_escape', message: 'Path escapes the workspace through a symlink or junction; refused.' }
      await fs.mkdir(dirname(real), { recursive: true })
      await fs.appendFile(real, content, 'utf8')
      return { ok: true }
    } catch (error) {
      return { ok: false, code: 'append_failed', message: errorText(error) }
    }
  },

  async stat(path) {
    try {
      const confined = await confine(path, 'read')
      if (!confined) return null
      const stat = await fs.lstat(confined)
      const kind: HostFileStat['kind'] = stat.isFile()
        ? 'file'
        : stat.isDirectory()
          ? 'dir'
          : stat.isSymbolicLink()
            ? 'symlink'
            : 'other'
      return {
        path,
        kind,
        bytes: stat.size,
        modifiedAt: stat.mtime.toISOString()
      }
    } catch {
      return null
    }
  },

  async list(path) {
    try {
      const virtual = isVirtualWorkspacePath(path)
      const confined = await confine(path, 'read')
      if (!confined) return []
      const entries = await fs.readdir(confined, { withFileTypes: true })
      const out: HostListEntry[] = []
      for (const entry of entries) {
        out.push({
          name: entry.name,
          path: virtual
            ? `${path.replace(/\/+$/, '')}/${entry.name}`
            : join(path, entry.name),
          kind: kindOf(entry)
        })
      }
      return out.sort((left, right) => left.name.localeCompare(right.name))
    } catch {
      return []
    }
  },

  async mkdir(path, options) {
    try {
      const confined = await confine(path)
      if (!confined) return { ok: false, code: 'path_escape', message: 'Path escapes the workspace through a symlink or junction; refused.' }
      await fs.mkdir(confined, { recursive: options?.recursive !== false })
      return { ok: true }
    } catch (error) {
      return { ok: false, code: 'mkdir_failed', message: errorText(error) }
    }
  },

  async rm(path, options) {
    try {
      const confined = await confine(path, 'delete')
      if (!confined) return { ok: false, code: 'path_escape', message: 'Path escapes the workspace through a symlink or junction; refused.' }
      await fs.rm(confined, { recursive: options?.recursive === true, force: true })
      return { ok: true }
    } catch (error) {
      return { ok: false, code: 'rm_failed', message: errorText(error) }
    }
  },

  async rename(from, to) {
    try {
      const confinedFrom = await confine(from)
      const confinedTo = await confine(to)
      if (!confinedFrom || !confinedTo) return { ok: false, code: 'path_escape', message: 'Path escapes the workspace through a symlink or junction; refused.' }
      await fs.rename(confinedFrom, confinedTo)
      return { ok: true }
    } catch (error) {
      return { ok: false, code: 'rename_failed', message: errorText(error) }
    }
  },

  async exists(path) {
    try {
      const confined = await confine(path, 'read')
      if (!confined) return false
      await fs.access(confined)
      return true
    } catch {
      return false
    }
  }
}

/** Quote one Windows command argument for the `cmd.exe` fallback path.
 *  cmd.exe has no backslash escaping: a literal `"` is written as `""`, and
 *  the whole `/c` payload is wrapped in an outer pair of quotes that `/s`
 *  strips. Wrapping each argument in quotes neutralises `& | < > ^ ( )`, and
 *  doubling embedded quotes stops an argument from breaking out of its quoted
 *  region. `%` is doubled so a value such as `%PATH%` is not expanded. */
function quoteForCmd(value: string): string {
  if (value === '') return '""'
  if (!/[\s"&|<>^()%!]/.test(value)) return value
  return `"${value.replace(/"/g, '""').replace(/%/g, '%%')}"`
}

function isBatch(command: string): boolean {
  return /\.(cmd|bat)$/i.test(command) || /^(npm|npx|pnpm|yarn|bun)$/i.test(command)
}

async function runSpawn(request: SpawnRequest): Promise<SpawnResult> {
  const [command, ...args] = request.command
  if (!command) throw new Error('A command is required.')
  /* Absolute engine paths in argv are virtual (`/co-work/<task>/&`). Map only
   * arguments that are themselves such a path; arbitrary strings are never
   * rewritten. */
  const mappedArgs = args.map((arg) => (isVirtualWorkspacePath(arg) ? toRealWorkspacePath(arg) : arg))
  const cwd = request.cwd ? toRealWorkspacePath(request.cwd) : undefined

  const started = Date.now()
  const timeoutMs = request.timeoutMs ?? DEFAULT_SPAWN_TIMEOUT_MS
  const maxOutputBytes = request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  let timedOut = false
  let aborted = request.signal?.aborted === true

  /* Batch files cannot be executed by CreateProcess. They need cmd.exe, so the
   * argv array is quoted individually rather than handed over as one string.
   * Direct executables (node.exe, git.exe, &) never take this path. */
  const useCmd = process.platform === 'win32' && isBatch(command)
  const executable = useCmd ? process.env.ComSpec || 'cmd.exe' : command
  /* The `/s` flag strips the outer quotes, so the joined, individually-quoted
   * argv is wrapped in one extra pair. `windowsVerbatimArguments` stops Node
   * from re-quoting that payload with C-runtime rules and corrupting it. */
  const execArgs = useCmd
    ? ['/d', '/s', '/c', `"${[command, ...mappedArgs].map(quoteForCmd).join(' ')}"`]
    : mappedArgs

  return new Promise<SpawnResult>((resolve) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const child = spawn(executable, execArgs, {
      cwd,
      env: spawnEnv(request.env),
      windowsHide: true,
      shell: false,
      windowsVerbatimArguments: useCmd
    })

    const finish = (code: number | null, signal: string | null): void => {
      if (settled) return
      settled = true
      resolve({
        code,
        signal,
        stdout,
        stderr,
        timedOut,
        durationMs: Date.now() - started
      })
    }

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            child.kill()
            setTimeout(() => child.kill('SIGKILL'), 1_500).unref()
          }, timeoutMs)
        : null

    const onAbort = (): void => {
      aborted = true
      child.kill()
    }
    request.signal?.addEventListener('abort', onAbort, { once: true })

    const append = (target: 'stdout' | 'stderr', chunk: Buffer): void => {
      const current = target === 'stdout' ? stdout : stderr
      if (Buffer.byteLength(current) >= maxOutputBytes) return
      const remaining = maxOutputBytes - Buffer.byteLength(current)
      const text = chunk.subarray(0, remaining).toString('utf8')
      if (target === 'stdout') stdout += text
      else stderr += text
    }

    child.stdout?.on('data', (chunk: Buffer) => append('stdout', chunk))
    child.stderr?.on('data', (chunk: Buffer) => append('stderr', chunk))
    child.on('error', (error) => {
      if (timer) clearTimeout(timer)
      request.signal?.removeEventListener('abort', onAbort)
      stderr += errorText(error)
      finish(null, null)
    })
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer)
      request.signal?.removeEventListener('abort', onAbort)
      if (aborted && !timedOut) {
        stderr += '\nCommand interrupted.'
      }
      finish(code, signal)
    })
  })
}

const nodeProcess: Host['process'] = {
  async spawn(request) {
    try {
      return { ok: true, result: await runSpawn(request) }
    } catch (error) {
      return { ok: false, code: 'spawn_failed', message: errorText(error) }
    }
  }
}

const nodeCrypto: Host['crypto'] = {
  sha256Hex(input) {
    return createHash('sha256').update(input, 'utf8').digest('hex')
  },
  sha256HexOfParts(parts) {
    const hash = createHash('sha256')
    for (const part of parts) hash.update(part, 'utf8')
    return hash.digest('hex')
  },
  hmacSha256Hex(key, input) {
    return createHmac('sha256', key).update(input, 'utf8').digest('hex')
  },
  randomBytes(count) {
    return randomBytes(count)
  },
  randomUuid() {
    return randomUUID()
  },
  timingSafeEqual(a, b) {
    const left = Buffer.from(a, 'utf8')
    const right = Buffer.from(b, 'utf8')
    return left.length === right.length && timingSafeEqual(left, right)
  },
  base64Encode(input) {
    return Buffer.from(input, 'utf8').toString('base64')
  },
  base64Decode(input) {
    return Buffer.from(input, 'base64').toString('utf8')
  }
}

const nodeTime: Host['time'] = {
  nowIso() {
    return new Date().toISOString()
  },
  monotonicMs() {
    return Number(process.hrtime.bigint() / 1_000_000n)
  }
}

const MAX_NET_BODY = 5 * 1024 * 1024

const nodeNet: HostNet = {
  async fetch(input, init) {
    const controller = new AbortController()
    const timeoutMs = init?.timeoutMs ?? 30_000
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onAbort = (): void => controller.abort()
    init?.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const response = await fetch(input, {
        method: init?.method ?? 'GET',
        headers: init?.headers,
        body: init?.body,
        signal: controller.signal,
        /* Never follow a redirect here: the egress guard above this port
         * re-checks every Location hop before it fetches it. Following
         * blindly would let an allowlisted host bounce the request (and its
         * auth headers) to a host the allowlist never approved. */
        redirect: 'manual'
      })
      const body = await response.text()
      const headers: Record<string, string> = {}
      response.headers.forEach((value, key) => {
        headers[key] = value
      })
      return {
        ok: true,
        status: response.status,
        headers,
        body: body.length > MAX_NET_BODY ? body.slice(0, MAX_NET_BODY) : body
      }
    } catch (error) {
      return { ok: false, code: 'net_failed', message: errorText(error) }
    } finally {
      clearTimeout(timer)
      init?.signal?.removeEventListener('abort', onAbort)
    }
  }
}

export const nodeHost: Host = {
  fs: nodeFs,
  process: nodeProcess,
  crypto: nodeCrypto,
  time: nodeTime,
  net: nodeNet
}

export { isInside }
