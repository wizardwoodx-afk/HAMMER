/**
 * HOST BOUNDARY — the Electron main-process implementation of the SelfImpulse
 * engine's host boundary.
 *
 * The engine was written for a renderer: every native fact (storage, secrets,
 * notifications, app identity, provider calls) went through `window.*`. In
 * SelfImpulse the engine runs in the MAIN process, so this module is the one
 * place that answers those questions with Electron APIs. The engine modules
 * (`app/desktop.ts`, `ipc/localDb.ts`, `persist/quotaSafe.ts`,
 * `selfimpulse/ipc/client.ts`) delegate here; no engine file talks to
 * `window` when this host is the one running.
 *
 * Honesty rules kept from the engine: a refused write is reported as refused,
 * a missing provider is a sentence and not an empty string, and nothing is
 * silently downgraded to plaintext unless the OS keychain is unavailable — in
 * which case the receipt says `location: "plain-file"` and names the file.
 */
import { app, Notification, safeStorage } from 'electron'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { atomicWriteFileSync } from '../../atomic'
import { isWithin } from '../../security'
import { approvals } from '../../approvals'

/* ── where the engine's durable state lives ──────────────────────────────── */

/**
 * `<userData>/selfimpulse`. Resolved lazily: `app.getPath` throws before the
 * app is ready, and the engine imports modules (and builds its tool table)
 * before that point in some boots.
 */
export function selfImpulseDir(): string {
  try {
    return join(app.getPath('userData'), 'selfimpulse')
  } catch {
    /* No Electron `app` (headless host, or a test that imported this module
       directly). Fall back to the OS temp directory, never the working tree:
       `process.cwd()` is the repo root under vitest, so a fallback there wrote
       real state into the source tree. This module cannot import `util` — the
       engine reaches it without the app's main-process helpers - so
       the temp path is built inline. */
    return join(tmpdir(), 'selfimpulse', '.selfimpulse')
  }
}

function storeFile(key: string): string {
  const safe = key.replace(/[^a-zA-Z0-9._-]/g, '_')
  return join(selfImpulseDir(), 'store', `${safe}.json`)
}

/** One file per engine key: the engine's large JSON stores stay readable on disk. */
export const nodeStorage = {
  getItem(key: string): string | null {
    try {
      return readFileSync(storeFile(key), 'utf8')
    } catch {
      return null
    }
  },
  setItem(key: string, value: string): void {
    const file = storeFile(key)
    mkdirSync(join(selfImpulseDir(), 'store'), { recursive: true })
    writeFileSync(file, value, 'utf8')
  },
  removeItem(key: string): void {
    rmSync(storeFile(key), { force: true })
  }
}

/* ── secrets: OS keychain first, a named file only when encryption is absent ── */

interface SecretRow {
  enc?: string
  plain?: string
}

function secretsFile(): string {
  return join(selfImpulseDir(), 'secrets.json')
}

function readSecrets(): Record<string, SecretRow> {
  try {
    return JSON.parse(readFileSync(secretsFile(), 'utf8')) as Record<string, SecretRow>
  } catch {
    return {}
  }
}

function writeSecrets(data: Record<string, SecretRow>): void {
  /* Secrets are the one store where a torn write is a security event: a
   * half-written file would look like an empty or partial credential set. */
  atomicWriteFileSync(secretsFile(), JSON.stringify(data, null, 2), { mode: 0o600 })
}

function canEncrypt(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

export function hostSecretSet(ref: string, value: string) {
  if (!value) {
    hostSecretDelete(ref)
    return { stored: false, location: 'absent' as const, survivesRestart: false, warning: 'an empty value removes the credential; nothing was stored.' }
  }
  const data = readSecrets()
  const encrypted = canEncrypt()
  data[ref] = encrypted
    ? { enc: safeStorage.encryptString(value).toString('base64') }
    : { plain: value }
  writeSecrets(data)
  return {
    stored: true,
    location: encrypted ? ('keychain' as const) : ('absent' as const),
    survivesRestart: true,
    warning: encrypted
      ? undefined
      : `the OS credential store is unavailable, so the credential was written to ${secretsFile()} — readable by this user account.`
  }
}

export function hostSecretGet(ref: string): string | null {
  const row = readSecrets()[ref]
  if (!row) return null
  if (row.enc) {
    try {
      return safeStorage.decryptString(Buffer.from(row.enc, 'base64'))
    } catch {
      return null
    }
  }
  return row.plain ?? null
}

export function hostSecretDelete(ref: string) {
  const data = readSecrets()
  if (!(ref in data)) return { removed: false }
  delete data[ref]
  writeSecrets(data)
  return { removed: true }
}

export function hostSecretExists(refs: string[]) {
  const data = readSecrets()
  const encrypted = canEncrypt()
  return Object.fromEntries(
    refs.map((ref) => [
      ref,
      data[ref]
        ? {
            exists: true,
            location: encrypted || data[ref].enc ? ('keychain' as const) : ('absent' as const),
            survivesRestart: true
          }
        : { exists: false, location: 'absent' as const, survivesRestart: false }
    ])
  )
}

/* ── filesystem + process: what the engine's mission core actually uses ──────
 * Containment rule (2026-11 fix): hostFs* and hostShellExec are engine-facing.
 * They must never touch arbitrary host paths. All file ops are confined
 * under selfImpulseDir() or the engine workspace. Anything outside is
 * refused with a reason — no silent fallback, no broader default path.
 *
 * hostShellExec is a capability seam, NOT a containment boundary. The
 * allowlist and the blocked-token list are defense in depth against
 * accidents, not a sandbox: interpreter binaries (node, powershell, cmd,
 * python, npm, …) can do anything the user account can, and a token list is
 * bypassed by spelling. Interpreter invocations therefore pass through the
 * governed approval queue (the same broker run_command asks through) before
 * a process is spawned; plain allowlisted binaries keep the allowlist-only
 * path. Nothing here should be treated as OS-level confinement. */

/** The deepest existing ancestor of `p` resolved through every link it has.
 *  A path that does not exist yet is judged by the directory it would land
 *  in, so a write cannot create its way out of the sandbox either. */
function realpathOfDeepestExisting(p: string): string {
  let existing = p
  for (;;) {
    try {
      return realpathSync(existing)
    } catch {
      const parent = dirname(existing)
      if (parent === existing) return existing
      existing = parent
    }
  }
}

/** The sandbox roots, resolved and real. */
function sandboxRoots(): { lexical: string[]; real: string[] } {
  const lexical = [selfImpulseDir(), engineWorkspace()].map((root) => resolve(root))
  const real = lexical.map((root) => {
    try {
      return realpathSync(root)
    } catch {
      return root
    }
  })
  return { lexical, real }
}

/**
 * Containment on RESOLVED paths, in two passes.
 *
 * The lexical pass folds `..` away first: comparing the raw string let
 * `<sandbox>/../../Windows` pass because it merely *started with* the root.
 * The real-path pass then follows links: a junction planted inside the
 * sandbox must not hand out a file that lives outside it. Both passes must
 * agree, so neither an unresolved spelling nor a link can escape.
 */
function isContained(p: string): boolean {
  const { lexical, real } = sandboxRoots()
  const target = resolve(p)
  if (!lexical.some((root) => isWithin(root, target))) return false
  const realTarget = realpathOfDeepestExisting(target)
  return real.some((root) => isWithin(root, realTarget))
}

/** True when both paths name the same location (case-insensitive on win32). */
function samePath(a: string, b: string): boolean {
  return isWithin(a, b) && isWithin(b, a)
}

function containedPath(p: string): string | null {
  if (!p || p.length > 1024) return null
  if (p.includes('\0')) return null
  const absolute = isAbsolute(p) ? p : join(selfImpulseDir(), p)
  return isContained(absolute) ? resolve(absolute) : null
}

export function hostFsRead(path: string) {
  const safe = containedPath(path)
  if (!safe) return { ok: false, path, content: '', bytesRead: 0, reason: 'path outside engine sandbox refused' }
  try {
    const buf = readFileSync(safe)
    return { ok: true, path: safe, content: buf.toString('utf8'), bytesRead: buf.length }
  } catch (e) {
    return { ok: false, path, content: '', bytesRead: 0, reason: String((e as Error)?.message ?? e) }
  }
}

export function hostFsList(path: string) {
  const safe = containedPath(path)
  if (!safe) return { ok: false, path, entries: [], reason: 'path outside engine sandbox refused' }
  try {
    const entries = readdirSync(safe, { withFileTypes: true }).map((d) => ({
      name: d.name,
      path: join(safe, d.name),
      dir: d.isDirectory()
    }))
    return { ok: true, path: safe, entries }
  } catch (e) {
    return { ok: false, path, entries: [], reason: String((e as Error)?.message ?? e) }
  }
}

export function hostFsWrite(path: string, content: string) {
  const safe = containedPath(path)
  if (!safe) return { ok: false, path, bytesWritten: 0, reason: 'path outside engine sandbox refused' }
  try {
    mkdirSync(dirname(safe), { recursive: true })
    writeFileSync(safe, content, 'utf8')
    return { ok: true, path: safe, bytesWritten: Buffer.byteLength(content) }
  } catch (e) {
    return { ok: false, path, bytesWritten: 0, reason: String((e as Error)?.message ?? e) }
  }
}

export function hostFsMkdir(path: string) {
  const safe = containedPath(path)
  if (!safe) return { ok: false, path, reason: 'path outside engine sandbox refused' }
  try {
    mkdirSync(safe, { recursive: true })
    return { ok: true, path: safe }
  } catch (e) {
    return { ok: false, path, reason: String((e as Error)?.message ?? e) }
  }
}

export function hostFsRemove(path: string, recursive: boolean) {
  const safe = containedPath(path)
  if (!safe) return { ok: false, path, reason: 'path outside engine sandbox refused' }
  /* Compared on the resolved path: `<root>/.` and `<root>` are the same
   * directory, and the raw-string guard let the dotted spelling delete the
   * sandbox root it was meant to protect. */
  if (samePath(safe, selfImpulseDir()) || samePath(safe, engineWorkspace())) {
    return { ok: false, path: safe, reason: 'refused to delete sandbox root' }
  }
  try {
    rmSync(safe, { recursive, force: false })
    return { ok: true, path: safe }
  } catch (e) {
    return { ok: false, path, reason: String((e as Error)?.message ?? e) }
  }
}

export function hostPathExists(path: string): boolean {
  const safe = containedPath(path)
  if (!safe) return false
  try {
    statSync(safe)
    return true
  } catch {
    return false
  }
}

/* ── the engine workspace: real files, on this machine ────────────────────── */

let workspaceOverride: string | null = null

/** The facade points this at `<userData>/selfimpulse/workspace` before tools run. */
export function setEngineWorkspace(dir: string): void {
  workspaceOverride = dir
}

export function engineWorkspace(): string {
  return workspaceOverride ?? join(selfImpulseDir(), 'workspace')
}

/* One segment, no traversal, no Windows-reserved punctuation. A file the engine
 * cannot name plainly is refused by name rather than silently rewritten: the
 * caller asked for something specific, so it must hear that it did not happen. */
const PLAIN_FILE_NAME = /^[^<>:"/\\|?*\u0000-\u001f]+$/

function workspaceFile(name: string): string | null {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > 200) return null
  if (trimmed === '.' || trimmed === '..') return null
  if (!PLAIN_FILE_NAME.test(trimmed)) return null
  return join(engineWorkspace(), trimmed)
}

function charsIn(file: string, fallback: number): number {
  try {
    return readFileSync(file, 'utf8').length
  } catch {
    return fallback
  }
}

export function engineWorkspaceList(): Array<{ name: string; chars: number; updated: string }> {
  const dir = engineWorkspace()
  try {
    mkdirSync(dir, { recursive: true })
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = join(dir, entry.name)
        const stat = statSync(file)
        return { name: entry.name, chars: charsIn(file, stat.size), updated: stat.mtime.toISOString() }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    return []
  }
}

/** `null` when the file is absent or the name is not a plain file name. */
export function engineWorkspaceStat(name: string): { chars: number } | null {
  const file = workspaceFile(name)
  if (!file) return null
  try {
    const stat = statSync(file)
    if (!stat.isFile()) return null
    return { chars: charsIn(file, stat.size) }
  } catch {
    return null
  }
}

export function engineWorkspaceRead(name: string): string | null {
  const file = workspaceFile(name)
  if (!file) return null
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

export function engineWorkspaceWrite(
  name: string,
  content: string
): { ok: true; name: string; chars: number } | { ok: false; reason: string } {
  const trimmed = name.trim()
  const file = workspaceFile(trimmed)
  if (!file) {
    return {
      ok: false,
      reason: `"${trimmed || name}" is not a plain file name — nothing was written`
    }
  }
  try {
    mkdirSync(engineWorkspace(), { recursive: true })
    writeFileSync(file, content, 'utf8')
    return { ok: true, name: trimmed, chars: content.length }
  } catch (error) {
    return { ok: false, reason: (error as Error)?.message ?? String(error) }
  }
}

const SHELL_ALLOWLIST = new Set(['git', 'node', 'npm', 'npx', 'python', 'python3', 'pip', 'powershell', 'cmd'])
const SHELL_BLOCKED_TOKENS = ['rm -rf /', 'format ', 'mkfs', 'dd if=', 'powershell -enc']

/**
 * Allowlisted programs that execute arbitrary caller-supplied code (or a
 * caller-supplied script). An allowlist entry for these is not a capability
 * limit, so they are routed through the approval queue instead.
 */
const SHELL_INTERPRETERS = new Set(['node', 'npm', 'npx', 'python', 'python3', 'pip', 'powershell', 'cmd'])

/**
 * Ask the same approval broker `run_command` asks through. The invocation is
 * not task-scoped (this seam has no task id), so it is filed under the
 * `engine-host` scope; a denied, lapsed or errored request is a refusal,
 * never a default yes.
 */
async function requestInterpreterApproval(program: string, args: string[], cwd?: string): Promise<boolean> {
  const command = [program, ...args].join(' ')
  try {
    return await approvals.request('engine-host', {
      tool: 'engine.shell',
      title: `Allow the engine to run ${program}?`,
      summary: command.slice(0, 240),
      details: cwd === undefined ? command : `${command}\n(cwd: ${cwd})`,
      risk: 'high',
      allowAlways: false
    })
  } catch {
    // The approval system failing is a denial, not permission.
    return false
  }
}

export async function hostShellExec(program: string, args: string[], cwd?: string, timeoutSecs?: number) {
  const refusal = (stderr: string) => ({ stdout: '', stderr, code: 126 as number | null })
  const base = program.toLowerCase().replace(/\.exe$/i, '')
  if (!SHELL_ALLOWLIST.has(base)) {
    return refusal(`shell refused: "${program}" not in engine allowlist`)
  }
  if (args.some(a => SHELL_BLOCKED_TOKENS.some(t => a.toLowerCase().includes(t)))) {
    return refusal('shell refused: blocked token in args')
  }
  const safeCwd = cwd ? containedPath(cwd) : undefined
  if (cwd && !safeCwd) {
    return refusal('shell refused: cwd outside engine sandbox')
  }
  if (SHELL_INTERPRETERS.has(base)) {
    const approved = await requestInterpreterApproval(program, args, safeCwd ?? undefined)
    if (!approved) {
      return refusal(`shell refused: running "${base}" requires approval and none was granted`)
    }
  }
  return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve) => {
    execFile(
      program,
      args,
      {
        cwd: safeCwd || engineWorkspace(),
        timeout: Math.max(1, Math.min(timeoutSecs ?? 120, 300)) * 1000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        const code = error ? Number((error as { code?: unknown }).code) : 0
        resolve({
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          code: Number.isFinite(code) ? code : 1
        })
      }
    )
  })
}

/* ── build facts + the human-gate notification ───────────────────────────── */

export function hostAppInfo() {
  return {
    name: app.getName() || 'SelfImpulse',
    version: app.getVersion() || 'unknown',
    platform: process.platform,
    native: true
  }
}

export function hostNotify(title: string, body: string) {
  try {
    if (!Notification.isSupported()) {
      return { sent: false, supported: false, reason: 'this operating system exposes no notification service' }
    }
    new Notification({ title, body }).show()
    return { sent: true, supported: true }
  } catch (e) {
    return { sent: false, supported: false, reason: String((e as Error)?.message ?? e) }
  }
}

/* ── the model call: SelfImpulse's provider is the one that spends the key ─────── */

export interface HostChatRequest {
  provider: string
  base_url?: string
  model: string
  messages: Array<{ role: string; content: string }>
  system?: string
  max_tokens?: number
  temperature?: number
  secret_ref: string
}

export interface HostChatResponse {
  content: string
  model: string
  usage: { input_tokens: number; output_tokens: number }
  duration_ms: number
}

type ChatImpl = (req: HostChatRequest) => Promise<HostChatResponse>

let chatImpl: ChatImpl | null = null

/**
 * The wiring layer injects the provider here once, at boot. The engine never
 * reaches into SelfImpulse's settings itself — that keeps one owner for the key and
 * one place where failover happens.
 */
export function setHostChat(fn: ChatImpl | null): void {
  chatImpl = fn
}

export async function hostChat(req: HostChatRequest): Promise<HostChatResponse> {
  if (!chatImpl) {
    throw new Error(
      'no model provider is wired to the SelfImpulse engine yet — the run refused instead of answering with nothing.'
    )
  }
  return chatImpl(req)
}
