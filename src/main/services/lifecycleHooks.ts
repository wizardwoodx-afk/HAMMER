/**
 * Lifecycle Hooks — user-declared shell commands run at agent lifecycle
 * points (session start, prompt submit, before/after each tool call,
 * sub-agent start, query end).
 *
 * A hook is a small record: one event, an optional tool-name glob matcher
 * (Pre/PostToolUse only), and a shell command. Every command is safety
 * scanned at create/update time with deterministic rules (see
 * `scanHookCommand`): download-pipe-to-shell, recursive forced delete,
 * credential-file or secret-store paths, and encoded-payload shells are
 * flagged `needs-attention` with a reason; everything else is `trusted`.
 * The scan is a warning surface, not a gate — the user owns these commands
 * and may enable a flagged one deliberately — but Settings surfaces every
 * enabled flagged hook so nothing risky runs unnoticed.
 *
 * Storage:
 *   <root>/hooks/store.json
 *
 * State is one JSON file written atomically (see ../atomic), and every
 * operation is serialized per state file through a shared promise chain,
 * mirroring the sibling services: instances backed by the same file cannot
 * interleave a load-modify-save sequence and lose an update.
 *
 * Load is tolerant: a missing file starts empty, and a corrupt file
 * (unparseable JSON, an unexpected top-level shape, or malformed entries)
 * also starts empty instead of wedging every later check behind a broken
 * store — malformed entries are skipped and duplicate ids keep the first
 * record. Only a genuine read failure (other than ENOENT) refuses.
 *
 * Execution never imports the agent tool layer (services must not depend
 * on `agent/tools`): enabled hooks run through `node:child_process`
 * `execFile` under the platform shell (`cmd.exe /d /s /c` on Windows,
 * `/bin/sh -c` elsewhere) with a hard timeout, the JSON payload on stdin,
 * and stdout/exit captured. For PreToolUse, a non-zero exit or a stdout
 * verdict of `{"decision":"deny","reason":"..."}` blocks the tool call;
 * every other event is observational.
 */
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId, nowIso } from '../util'

export const HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'SubagentStart',
  'QueryEnd'
] as const

export type HookEvent = (typeof HOOK_EVENTS)[number]

export type HookSafety = 'trusted' | 'needs-attention'

export interface HookRecord {
  id: string
  event: HookEvent
  /** Tool-name glob for Pre/PostToolUse hooks; absent matches every tool. */
  matcher?: string
  command: string
  enabled: boolean
  safety: HookSafety
  safetyReason?: string
  createdAt: string
  updatedAt: string
}

export interface HookRunResult {
  hookId: string
  exitCode: number | null
  stdoutTail: string
  durationMs: number
  error?: string
}

export interface HookRunOutcome {
  blocked?: { hookId: string; reason: string }
  results: HookRunResult[]
}

export class LifecycleHooksError extends Error {
  override readonly name: string = 'LifecycleHooksError'
}

interface LifecycleHooksState {
  version: 1
  hooks: HookRecord[]
}

const COMMAND_MAX_CHARS = 500
const MATCHER_MAX_CHARS = 200
const STDOUT_TAIL_CHARS = 1000
const DEFAULT_TIMEOUT_MS = 10_000

/* ── Safety scan ─────────────────────────────────────────────────────────── */

/**
 * Deterministic command scan, in the spirit of the tool-trust descriptor
 * scanner: fixed-order rules, first match wins, each with a plain-English
 * reason a person can act on. Flags: shell download-pipe patterns
 * (`curl … | sh` and kin), recursive forced deletes, credential-file paths
 * and the profile's own vault/secret stores, and encoded-payload shells
 * (`powershell -enc` and kin). Anything else reads `trusted`.
 */
const HOOK_SCAN_RULES: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern:
      /\b(curl|wget|invoke-webrequest|invoke-expression|iex|bitsadmin|certutil)\b[^|;&]*\|\s*(sudo\s+)?(sh|bash|zsh|powershell|pwsh|cmd(\.exe)?)\b/i,
    reason:
      'Downloads and pipes straight into a shell — remote code would run without ever being read.'
  },
  {
    pattern: /\b(curl|wget)\b[^|;&]*(?:\||&&|;)[^|;&]*\b(sh|bash|zsh|powershell|pwsh)\s+(-|\/dev\/stdin)/i,
    reason: 'Downloads and executes the result in a shell.'
  },
  {
    pattern: /\bdownloadstring\b|\bdownload\s*\(|\binvoke-expression\b[^|;&]*\bhttps?:\/\//i,
    reason: 'Fetches remote text and evaluates it as code.'
  },
  {
    pattern: /\bpowershell(\.exe)?\b[^|;&]*\s-(enc|encodedcommand|e)\b/i,
    reason: 'Runs an encoded PowerShell payload, which cannot be read before it runs.'
  },
  {
    pattern: /\bpwsh\b[^|;&]*\s-(enc|encodedcommand|e)\b/i,
    reason: 'Runs an encoded PowerShell payload, which cannot be read before it runs.'
  },
  {
    pattern: /frombase64string|from-base64|-decode\b[^|;&]*\|\s*(sh|bash|powershell|pwsh|cmd)/i,
    reason: 'Decodes and pipes the result into a shell.'
  },
  {
    pattern: /\brm\s+-[a-z]*r[a-z]*f\b|\brm\s+-[a-z]*f[a-z]*r\b|\brm\s+-[rf]+\s+-[rf]+\b/i,
    reason: 'Recursive forced delete (`rm -rf` style) — an irreversible removal.'
  },
  {
    pattern: /\b(remove-item|ri|del|erase)\b[^|;&]*\s-(recurse|r)\b/i,
    reason: 'Recursive delete — an irreversible removal.'
  },
  {
    pattern: /\bdel\s+\/[sq]+\b|\brd\s+\/s\b|\brmdir\s+\/s\b/i,
    reason: 'Recursive delete — an irreversible removal.'
  },
  {
    pattern: /(\.ssh\b|id_rsa|id_ed25519|\.aws[/\\]|\.gnupg\b|\.kube[/\\]config|credentials?\b.*\.(json|txt|env)|\.env\b|passwd\b|shadow\b|\.pem\b|\.key\b)/i,
    reason: 'Touches a credential file (keys, cloud credentials, or an env/secret file).'
  },
  {
    pattern: /(secure-memory|secret[-_ ]?store|credential[-_ ]?proxy|vault[/\\][^\s"']*(store|vault|secrets)?|\bsecrets?\.json\b|\bkeychain\b)/i,
    reason: 'Reads the profile secret/vault stores, which hold credentials by design.'
  },
  {
    pattern: /\b(sudo|runas)\b/i,
    reason: 'Asks for elevation (sudo/runas) — the command would run with raised privileges.'
  },
  {
    pattern: /\b(chmod\s+777|icacls\b[^|;&]*\s\/grant\b[^|;&]*\bfullcontrol|set-executionpolicy\s+unrestricted)/i,
    reason: 'Widens permissions or disables a platform safety policy.'
  }
]

export function scanHookCommand(command: string): { safety: HookSafety; reason?: string } {
  const text = typeof command === 'string' ? command : ''
  for (const rule of HOOK_SCAN_RULES) {
    if (rule.pattern.test(text)) {
      return { safety: 'needs-attention', reason: rule.reason }
    }
  }
  return { safety: 'trusted' }
}

/* ── Small helpers ───────────────────────────────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isHookEvent(value: unknown): value is HookEvent {
  return typeof value === 'string' && (HOOK_EVENTS as readonly string[]).includes(value)
}

function requireHookEvent(value: unknown): HookEvent {
  if (!isHookEvent(value)) {
    throw new LifecycleHooksError(
      `Event must be one of: ${HOOK_EVENTS.join(', ')}.`
    )
  }
  return value
}

function validateCommand(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new LifecycleHooksError('Command is required (1–500 characters).')
  }
  const command = value.trim()
  if (command.length > COMMAND_MAX_CHARS) {
    throw new LifecycleHooksError('Command is required (1–500 characters).')
  }
  return command
}

function validateMatcher(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new LifecycleHooksError('Matcher must be a string.')
  }
  const matcher = value.trim()
  if (!matcher) return undefined
  if (matcher.length > MATCHER_MAX_CHARS) {
    throw new LifecycleHooksError(`Matcher is too long (max ${MATCHER_MAX_CHARS} characters).`)
  }
  return matcher
}

function copyHook(hook: HookRecord): HookRecord {
  return { ...hook }
}

/**
 * Tool-name glob match: `*` matches any run, `?` any single character,
 * everything else literal, anchored to the whole name. An absent or blank
 * matcher matches every tool.
 */
export function hookMatcherMatches(matcher: string | undefined, tool: string): boolean {
  if (matcher === undefined || matcher.trim() === '') return true
  if (typeof tool !== 'string' || tool === '') return false
  const escaped = matcher
    .trim()
    .split('')
    .map((char) => {
      if (char === '*') return '.*'
      if (char === '?') return '.'
      return char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('')
  return new RegExp(`^${escaped}$`).test(tool)
}

/**
 * Shape-check one persisted hook for the tolerant load. Malformed entries
 * are skipped rather than failing the whole store. A record whose stored
 * safety verdict is missing/invalid is re-scanned from its command, so a
 * hand-edited store can never launder a flagged command into `trusted`.
 */
function parseHook(entry: unknown): HookRecord | null {
  if (!isRecord(entry)) return null
  const { id, event, command, enabled, createdAt, updatedAt } = entry
  const isNonEmptyString = (value: unknown): value is string =>
    typeof value === 'string' && value.trim() !== ''
  if (!isNonEmptyString(id) || !isHookEvent(event) || !isNonEmptyString(command)) return null
  if (typeof enabled !== 'boolean') return null
  if (
    typeof createdAt !== 'string' ||
    !Number.isFinite(Date.parse(createdAt)) ||
    typeof updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(updatedAt))
  ) {
    return null
  }
  if (entry.matcher !== undefined && !isNonEmptyString(entry.matcher)) return null
  if (
    entry.safetyReason !== undefined &&
    typeof entry.safetyReason !== 'string'
  ) {
    return null
  }
  const scanned = scanHookCommand(command)
  const safety: HookSafety =
    entry.safety === 'trusted' || entry.safety === 'needs-attention'
      ? (entry.safety as HookSafety)
      : scanned.safety
  const safetyReason =
    safety === 'needs-attention'
      ? typeof entry.safetyReason === 'string' && entry.safetyReason.trim()
        ? entry.safetyReason
        : scanned.reason
      : undefined
  return {
    id,
    event,
    ...(isNonEmptyString(entry.matcher) ? { matcher: entry.matcher } : {}),
    command,
    enabled,
    safety,
    ...(safetyReason ? { safetyReason } : {}),
    createdAt,
    updatedAt
  }
}

/* ── Serialized state operations ─────────────────────────────────────────── */

/**
 * One promise chain per state file, shared across instances in this
 * process. Every operation loads the state fresh from disk, so without
 * serialization two concurrent load-modify-save sequences (even on the
 * same instance) race: the later save silently drops the earlier update.
 * Cross-process writers still race on the atomic rename — that needs an OS
 * file lock, which this in-process chain cannot provide — but instances in
 * one process, the supported wiring, are safe.
 */
const stateChains = new Map<string, Promise<void>>()

function enqueueStateOp<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = stateChains.get(key) ?? Promise.resolve()
  const current = previous.then(operation, operation)
  const tail = current.then(
    () => undefined,
    () => undefined
  )
  stateChains.set(key, tail)
  void tail.then(() => {
    if (stateChains.get(key) === tail) stateChains.delete(key)
  })
  return current
}

/* ── The service ─────────────────────────────────────────────────────────── */

export class LifecycleHooks {
  private readonly rootDirOverride?: string
  private readonly timeoutMs: number

  constructor(rootDir?: string)
  constructor(opts?: { rootDir?: string; timeoutMs?: number })
  constructor(rootDirOrOpts?: string | { rootDir?: string; timeoutMs?: number }) {
    const opts =
      typeof rootDirOrOpts === 'string' ? { rootDir: rootDirOrOpts } : rootDirOrOpts
    const rootDir = typeof opts?.rootDir === 'string' ? opts.rootDir.trim() : ''
    this.rootDirOverride = rootDir || undefined
    const timeout = opts?.timeoutMs
    this.timeoutMs =
      typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0
        ? Math.min(60_000, Math.trunc(timeout))
        : DEFAULT_TIMEOUT_MS
  }

  private rootDir(): string {
    return this.rootDirOverride ?? getPaths().root
  }

  private statePath(): string {
    return join(this.rootDir(), 'hooks', 'store.json')
  }

  /**
   * Tolerant load: a missing or corrupt store starts empty (see the header
   * note). Entries are shape-checked individually; duplicate ids keep only
   * the first record.
   */
  private async loadState(): Promise<LifecycleHooksState> {
    let raw: string
    try {
      raw = await fs.readFile(this.statePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { version: 1, hooks: [] }
      }
      throw new LifecycleHooksError('Hooks state cannot be read.')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return { version: 1, hooks: [] }
    }
    if (!isRecord(parsed)) return { version: 1, hooks: [] }
    if (parsed.version !== undefined && parsed.version !== 1) {
      return { version: 1, hooks: [] }
    }
    if (!Array.isArray(parsed.hooks)) return { version: 1, hooks: [] }
    const hooks: HookRecord[] = []
    const seenIds = new Set<string>()
    for (const entry of parsed.hooks) {
      const hook = parseHook(entry)
      if (hook === null) continue
      if (seenIds.has(hook.id)) continue
      seenIds.add(hook.id)
      hooks.push(hook)
    }
    return { version: 1, hooks }
  }

  private async saveState(state: LifecycleHooksState): Promise<void> {
    await atomicWriteFile(this.statePath(), JSON.stringify(state, null, 2))
  }

  private findHook(state: LifecycleHooksState, id: string): HookRecord {
    const hook = state.hooks.find((entry) => entry.id === id)
    if (!hook) throw new LifecycleHooksError(`No hook with id "${id}" exists.`)
    return hook
  }

  /** Stamp the fresh safety verdict onto a record from its command. */
  private applySafetyScan(hook: HookRecord): void {
    const scanned = scanHookCommand(hook.command)
    hook.safety = scanned.safety
    if (scanned.reason !== undefined) hook.safetyReason = scanned.reason
    else delete hook.safetyReason
  }

  /**
   * Create an enabled hook. The event must be a known lifecycle event and
   * the command 1–500 characters after trimming; the safety verdict is
   * computed from the command at creation.
   */
  async create(input: {
    event: HookEvent
    matcher?: string
    command: string
  }): Promise<HookRecord> {
    return enqueueStateOp(this.statePath(), () => this.createLocked(input))
  }

  private async createLocked(input: {
    event: HookEvent
    matcher?: string
    command: string
  }): Promise<HookRecord> {
    const event = requireHookEvent(input?.event)
    const command = validateCommand(input?.command)
    const matcher = validateMatcher(input?.matcher)
    const at = nowIso()
    const hook: HookRecord = {
      id: newId('hook'),
      event,
      ...(matcher ? { matcher } : {}),
      command,
      enabled: true,
      safety: 'trusted',
      createdAt: at,
      updatedAt: at
    }
    this.applySafetyScan(hook)
    const state = await this.loadState()
    state.hooks.push(hook)
    await this.saveState(state)
    return copyHook(hook)
  }

  /**
   * Update a hook's event/matcher/command (any field may be omitted to
   * keep the stored value). The safety verdict is always re-scanned from
   * the resulting command, so an edited command can never carry a stale
   * `trusted` verdict.
   */
  async update(
    id: string,
    patch: { event?: HookEvent; matcher?: string | null; command?: string }
  ): Promise<HookRecord> {
    return enqueueStateOp(this.statePath(), () => this.updateLocked(id, patch))
  }

  private async updateLocked(
    id: string,
    patch: { event?: HookEvent; matcher?: string | null; command?: string }
  ): Promise<HookRecord> {
    const hookId = typeof id === 'string' ? id.trim() : ''
    if (!hookId) throw new LifecycleHooksError('Hook id is required.')
    const state = await this.loadState()
    const hook = this.findHook(state, hookId)
    if (patch?.event !== undefined) hook.event = requireHookEvent(patch.event)
    if (patch?.command !== undefined) hook.command = validateCommand(patch.command)
    if (patch?.matcher !== undefined) {
      const matcher = validateMatcher(patch.matcher)
      if (matcher) hook.matcher = matcher
      else delete hook.matcher
    }
    this.applySafetyScan(hook)
    hook.updatedAt = nowIso()
    await this.saveState(state)
    return copyHook(hook)
  }

  /** Every hook, in stored order. */
  async list(): Promise<HookRecord[]> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      return state.hooks.map(copyHook)
    })
  }

  async setEnabled(id: string, enabled: boolean): Promise<HookRecord> {
    return enqueueStateOp(this.statePath(), () => this.setEnabledLocked(id, enabled))
  }

  private async setEnabledLocked(id: string, enabled: boolean): Promise<HookRecord> {
    const hookId = typeof id === 'string' ? id.trim() : ''
    if (!hookId) throw new LifecycleHooksError('Hook id is required.')
    if (typeof enabled !== 'boolean') {
      throw new LifecycleHooksError('enabled must be a boolean.')
    }
    const state = await this.loadState()
    const hook = this.findHook(state, hookId)
    hook.enabled = enabled
    /* Re-scan on every toggle: the stored verdict must describe the
     * command as it stands now, not as it stood when it was created. */
    this.applySafetyScan(hook)
    hook.updatedAt = nowIso()
    await this.saveState(state)
    return copyHook(hook)
  }

  async remove(id: string): Promise<HookRecord> {
    return enqueueStateOp(this.statePath(), () => this.removeLocked(id))
  }

  private async removeLocked(id: string): Promise<HookRecord> {
    const hookId = typeof id === 'string' ? id.trim() : ''
    if (!hookId) throw new LifecycleHooksError('Hook id is required.')
    const state = await this.loadState()
    const hook = this.findHook(state, hookId)
    state.hooks = state.hooks.filter((entry) => entry.id !== hookId)
    await this.saveState(state)
    return copyHook(hook)
  }

  /**
   * Run every enabled hook for `event` whose matcher matches
   * `payload.tool` (matcher applies to Pre/PostToolUse; other events run
   * every enabled hook). Each hook gets the JSON payload on stdin and
   * `timeoutMs` (default 10s) under the platform shell. For PreToolUse a
   * non-zero exit or a `{"decision":"deny"}` stdout verdict blocks, and
   * later hooks do not run; a timeout/spawn failure is recorded as an
   * error result, not a block (hook infrastructure failing open is the
   * caller's posture, a deny verdict is not).
   */
  async runHooks(
    event: HookEvent,
    payload: Record<string, unknown> = {}
  ): Promise<HookRunOutcome> {
    const checkedEvent = requireHookEvent(event)
    const safePayload = isRecord(payload) ? payload : {}
    const state = await enqueueStateOp(this.statePath(), () => this.loadState())
    const candidates = state.hooks.filter((hook) => {
      if (!hook.enabled || hook.event !== checkedEvent) return false
      if (checkedEvent === 'PreToolUse' || checkedEvent === 'PostToolUse') {
        const tool = typeof safePayload.tool === 'string' ? safePayload.tool : ''
        return hookMatcherMatches(hook.matcher, tool)
      }
      return true
    })

    const stdin = JSON.stringify({ ...safePayload, event: checkedEvent })
    const results: HookRunResult[] = []
    let blocked: HookRunOutcome['blocked']
    for (const hook of candidates) {
      const result = await this.executeHook(hook, stdin)
      results.push(result)
      if (checkedEvent === 'PreToolUse') {
        const deny = preToolUseDenial(result)
        if (deny !== undefined) {
          blocked = { hookId: hook.id, reason: deny }
          break
        }
      }
    }
    return blocked ? { blocked, results } : { results }
  }

  private async executeHook(hook: HookRecord, stdin: string): Promise<HookRunResult> {
    const startedAt = Date.now()
    const isWindows = process.platform === 'win32'
    const file = isWindows ? 'cmd.exe' : '/bin/sh'
    const args = isWindows ? ['/d', '/s', '/c', hook.command] : ['-c', hook.command]
    return new Promise<HookRunResult>((resolve) => {
      const child = execFile(
        file,
        args,
        {
          timeout: this.timeoutMs,
          maxBuffer: 1024 * 1024,
          windowsHide: true
        },
        (error, stdout) => {
          const stdoutText = typeof stdout === 'string' ? stdout : String(stdout ?? '')
          const durationMs = Math.max(0, Date.now() - startedAt)
          const tail =
            stdoutText.length > STDOUT_TAIL_CHARS
              ? stdoutText.slice(-STDOUT_TAIL_CHARS)
              : stdoutText
          if (!error) {
            resolve({ hookId: hook.id, exitCode: 0, stdoutTail: tail, durationMs })
            return
          }
          const coded = error as NodeJS.ErrnoException & {
            code?: unknown
            killed?: unknown
          }
          if (typeof coded.code === 'number') {
            resolve({ hookId: hook.id, exitCode: coded.code, stdoutTail: tail, durationMs })
            return
          }
          const killed = coded.killed === true || coded.code === 'ETIMEDOUT'
          resolve({
            hookId: hook.id,
            exitCode: null,
            stdoutTail: tail,
            durationMs,
            error: killed
              ? `Hook timed out after ${this.timeoutMs}ms.`
              : `Hook failed to start: ${error.message}`
          })
        }
      )
      /* The JSON payload rides on stdin; a hook that exits before reading
       * it must not surface an EPIPE as a process-level error. */
      child.stdin?.on('error', () => undefined)
      child.stdin?.end(stdin)
    })
  }
}

/** The PreToolUse block reason for one result, or undefined when it allows. */
function preToolUseDenial(result: HookRunResult): string | undefined {
  const trimmed = result.stdoutTail.trim()
  if (trimmed) {
    /* A hook may print log lines around its verdict, so accept either the
     * whole stdout as JSON or the outermost `{...}` span inside it. Shell
     * quoting layers (notably `cmd.exe`) also commonly escape the inner
     * quotes, so the unescaped form is tried too. */
    const unescaped = trimmed.replace(/\\"/g, '"')
    const candidates = [trimmed, unescaped]
    for (const source of [trimmed, unescaped]) {
      const span = source.match(/\{[\s\S]*\}/)
      if (span && !candidates.includes(span[0])) candidates.push(span[0])
    }
    for (const candidate of candidates) {
      try {
        const parsed: unknown = JSON.parse(candidate)
        if (isRecord(parsed) && parsed.decision === 'deny') {
          const reason =
            typeof parsed.reason === 'string' && parsed.reason.trim()
              ? parsed.reason.trim()
              : 'denied by hook'
          return reason.slice(0, 500)
        }
      } catch {
        /* stdout is not JSON — the exit code decides below */
      }
    }
  }
  if (result.exitCode !== null && result.exitCode !== 0) {
    const detail = trimmed ? `: ${trimmed.slice(0, 300)}` : ''
    return `hook exited with code ${result.exitCode}${detail}`.slice(0, 500)
  }
  return undefined
}

export const lifecycleHooks = new LifecycleHooks()
