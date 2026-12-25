/**
 * Run Control — run lifecycle, retry policy, and scope flow control.
 *
 * A run handle tracks one named execution of a task:
 *
 *   register ──► running ──recordFailure──► running (retry, attempts left)
 *                  │   ▲                       │
 *                  │   └────── resume ─── paused (pause(), or attempts exhausted
 *                  │                            with onExhausted 'pause')
 *                  ├──► cancelled / killed / completed / failed  (terminal)
 *
 * Terminal states (cancelled, killed, completed, failed) never transition
 * again: every lifecycle call on them refuses with RunControlError.
 * `fail()` is the distinct terminal failure a caller declares itself; it is
 * not the same path as `recordFailure()`, which decides retry vs exhausted.
 *
 * Retry policy: `recordFailure()` increments `attempts`. The failure that
 * brings attempts to `maxAttempts` exhausts the policy — 'pause' parks the
 * run as paused, 'kill' terminates it as killed, both with delayMs 0.
 * Before that, the action is 'retry' with the deterministic capped backoff
 * `backoffMs(policy, attempts)`. `resume()` (paused → running) resets
 * attempts to 0 and clears the pause reason, so a resumed run gets a fresh
 * retry budget.
 *
 * `restartAsNew()` keeps lineage without rewriting history: the old handle
 * keeps its status unchanged (it is NOT marked completed), gets its
 * updatedAt bumped and a reason noting the successor, and the new handle
 * copies taskId/policy with attempts 0, status running, and
 * sourceRunId pointing at the old run.
 *
 * Flow control is in-memory only (tokens do not survive a restart):
 * `tryAcquire()` grants a token while a scope is below its limit,
 * `release()` returns it, and `withLimit()` queues callers FIFO per scope
 * when full, always releasing — including when the guarded function throws.
 * Nested `withLimit()` on the same scope can deadlock by design of the
 * limit; callers must not nest acquisitions they cannot satisfy.
 *
 * Persistence: handles persist to `<rootDir>/run-control.json`, where
 * rootDir defaults to `<profile root>/run-control` resolved lazily through
 * getPaths(). Loading is lazy on first use: a synchronous read when the
 * file exists, or `await init()` for the async path (which first flushes
 * writes queued by other instances of this process for the same file).
 * A store file that cannot be read or parsed refuses with RunControlError
 * and is left exactly as found — never silently overwritten.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile, atomicWriteFileSync } from '../atomic'
import { newId, nowIso } from '../util'

/* ── Typed errors ────────────────────────────────────────────────────────── */

export class RunControlError extends Error {
  override readonly name: string = 'RunControlError'
}

/* ── Retry policy ────────────────────────────────────────────────────────── */

export interface RetryPolicy {
  initialIntervalMs: number
  exponentiationFactor: number
  maxAttempts: number
  maxIntervalMs: number
  onExhausted: 'pause' | 'kill'
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  initialIntervalMs: 50,
  exponentiationFactor: 2,
  maxAttempts: 70,
  maxIntervalMs: 60000,
  onExhausted: 'pause'
}

const MAX_ATTEMPTS_CAP = 10000

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/**
 * Merge a partial policy over the defaults and clamp to sane ranges:
 * maxAttempts into 1..10000, intervals at-or-above 0, exponentiationFactor
 * at-or-above 0 (non-finite values fall back to the default), and
 * onExhausted 'kill' only when literally 'kill'.
 */
function normalizePolicy(partial?: Partial<RetryPolicy>): RetryPolicy {
  const policy = partial ?? {}
  const maxAttempts = Math.min(
    MAX_ATTEMPTS_CAP,
    Math.max(1, Math.floor(finiteOr(policy.maxAttempts, DEFAULT_RETRY_POLICY.maxAttempts)))
  )
  return {
    initialIntervalMs: Math.max(
      0,
      finiteOr(policy.initialIntervalMs, DEFAULT_RETRY_POLICY.initialIntervalMs)
    ),
    exponentiationFactor: Math.max(
      0,
      finiteOr(policy.exponentiationFactor, DEFAULT_RETRY_POLICY.exponentiationFactor)
    ),
    maxAttempts,
    maxIntervalMs: Math.max(
      0,
      finiteOr(policy.maxIntervalMs, DEFAULT_RETRY_POLICY.maxIntervalMs)
    ),
    onExhausted: policy.onExhausted === 'kill' ? 'kill' : 'pause'
  }
}

/**
 * Deterministic capped exponential backoff for attempt >= 1:
 * min(maxIntervalMs, initialIntervalMs * factor^(attempt-1)).
 * Attempts below 1 count as 1; invalid policy fields fall back as in
 * normalizePolicy.
 */
export function backoffMs(policy: RetryPolicy, attempt: number): number {
  const normalized = normalizePolicy(policy)
  const step = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1
  const grown = normalized.initialIntervalMs * normalized.exponentiationFactor ** (step - 1)
  if (!Number.isFinite(grown)) return normalized.maxIntervalMs
  return Math.max(0, Math.min(normalized.maxIntervalMs, grown))
}

/* ── Invocation timeouts ─────────────────────────────────────────────────── */

function sanitizeTimeout(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : fallback
}

/**
 * Clamp invocation timeouts: inactivity defaults to 60000, abort to 600000,
 * negative/non-finite inputs fall back (negatives clamp to 0), and abort is
 * raised to at least the inactivity value so abort >= inactivity always.
 */
export function clampInvocationTimeouts(input: {
  inactivityMs?: number
  abortMs?: number
} = {}): { inactivityMs: number; abortMs: number } {
  const source = input ?? {}
  const inactivityMs = sanitizeTimeout(source.inactivityMs, 60000)
  const abortMs = Math.max(sanitizeTimeout(source.abortMs, 600000), inactivityMs)
  return { inactivityMs, abortMs }
}

/* ── Run handles ─────────────────────────────────────────────────────────── */

export interface RunHandle {
  runId: string
  taskId: string
  status: 'running' | 'paused' | 'cancelled' | 'killed' | 'completed' | 'failed'
  attempts: number
  policy: RetryPolicy
  sourceRunId?: string
  createdAt: string
  updatedAt: string
  reason?: string
}

const RUN_STATUSES: ReadonlySet<string> = new Set([
  'running',
  'paused',
  'cancelled',
  'killed',
  'completed',
  'failed'
])

const TERMINAL_STATUSES: ReadonlySet<RunHandle['status']> = new Set([
  'cancelled',
  'killed',
  'completed',
  'failed'
])

function cloneHandle(handle: RunHandle): RunHandle {
  return { ...handle, policy: { ...handle.policy } }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Shape-check one persisted handle; anything off-shape is a corrupt store. */
function parseStoredHandle(raw: unknown): RunHandle {
  if (!isRecord(raw)) throw new RunControlError('a stored run handle is not an object')
  const runId = typeof raw.runId === 'string' ? raw.runId : ''
  const taskId = typeof raw.taskId === 'string' ? raw.taskId : ''
  const status = typeof raw.status === 'string' && RUN_STATUSES.has(raw.status)
    ? (raw.status as RunHandle['status'])
    : null
  if (!runId || !taskId || status === null) {
    throw new RunControlError('a stored run handle is missing its runId, taskId, or status')
  }
  const attempts = Math.max(0, Math.floor(finiteOr(raw.attempts, 0)))
  const handle: RunHandle = {
    runId,
    taskId,
    status,
    attempts,
    policy: normalizePolicy(isRecord(raw.policy) ? (raw.policy as Partial<RetryPolicy>) : undefined),
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : nowIso(),
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : nowIso()
  }
  if (typeof raw.sourceRunId === 'string' && raw.sourceRunId) handle.sourceRunId = raw.sourceRunId
  if (typeof raw.reason === 'string' && raw.reason) handle.reason = raw.reason
  return handle
}

function parseStore(rawText: string): RunHandle[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText) as unknown
  } catch {
    throw new RunControlError('the store file is not valid JSON')
  }
  const list = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.handles)
      ? parsed.handles
      : null
  if (list === null) throw new RunControlError('the store file has no handles list')
  const handles = list.map((entry) => parseStoredHandle(entry))
  const seen = new Set<string>()
  for (const handle of handles) {
    if (seen.has(handle.runId)) {
      throw new RunControlError(`the store file lists run "${handle.runId}" twice`)
    }
    seen.add(handle.runId)
  }
  return handles
}

/* ── Cross-instance async write chain (one per store file) ──────────────── */

const persistChains = new Map<string, Promise<void>>()

function enqueuePersist(file: string, snapshot: () => string): Promise<void> {
  const previous = persistChains.get(file) ?? Promise.resolve()
  const run = previous.then(
    () => atomicWriteFile(file, snapshot()),
    () => atomicWriteFile(file, snapshot())
  )
  // The chain tail must never keep a rejection alive, and a failed async
  // write never fails the synchronous lifecycle call that scheduled it.
  const tail = run.catch(() => undefined)
  persistChains.set(file, tail)
  void tail.then(() => {
    if (persistChains.get(file) === tail) persistChains.delete(file)
  })
  return tail
}

interface LimitWaiter {
  limit: number
  grant: (token: string) => void
}

/* ── The service ─────────────────────────────────────────────────────────── */

export class RunControl {
  private readonly rootOverride?: string
  private readonly nowFn?: () => number
  private readonly handles = new Map<string, RunHandle>()
  private loaded = false

  /** token -> scope, and scope -> live tokens. Runtime only, never persisted. */
  private readonly tokenScopes = new Map<string, string>()
  private readonly scopeTokens = new Map<string, Set<string>>()
  private readonly scopeQueues = new Map<string, LimitWaiter[]>()

  /**
   * @param opts.rootDir Run Control store directory (the file is
   *   `<rootDir>/run-control.json`). Omit to resolve
   *   `join(getPaths().root, 'run-control')` lazily on first use; if that
   *   resolution throws, the store runs in-memory only for this process.
   * @param opts.now Millisecond clock for handle timestamps (tests inject a
   *   deterministic clock).
   */
  constructor(opts?: { rootDir?: string; now?: () => number }) {
    const rootDir = opts?.rootDir
    this.rootOverride = typeof rootDir === 'string' && rootDir.trim() ? rootDir : undefined
    this.nowFn = typeof opts?.now === 'function' ? opts.now : undefined
  }

  private storeFile(): string | null {
    if (this.rootOverride !== undefined) return join(this.rootOverride, 'run-control.json')
    try {
      return join(getPaths().root, 'run-control', 'run-control.json')
    } catch {
      return null
    }
  }

  private timestamp(): string {
    if (this.nowFn) {
      const value = this.nowFn()
      if (typeof value === 'number' && Number.isFinite(value)) {
        return new Date(value).toISOString()
      }
    }
    return nowIso()
  }

  /**
   * Load the persisted store once, synchronously. A missing file is an
   * empty store; an unreadable or off-shape file refuses with
   * RunControlError and is left untouched.
   */
  private ensureLoaded(): void {
    if (this.loaded) return
    const file = this.storeFile()
    if (file === null || !existsSync(file)) {
      this.loaded = true
      return
    }
    let rawText: string
    try {
      rawText = readFileSync(file, 'utf8')
    } catch (error) {
      throw new RunControlError(
        `Run Control cannot read its store file (${error instanceof Error ? error.message : 'unreadable'}). It was left unchanged.`
      )
    }
    let handles: RunHandle[]
    try {
      handles = parseStore(rawText)
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'corrupt store'
      throw new RunControlError(`Run Control cannot open its store file: ${detail}. It was left unchanged.`)
    }
    this.handles.clear()
    for (const handle of handles) this.handles.set(handle.runId, handle)
    this.loaded = true
  }

  /**
   * Flush writes queued by this process for the same store file, then load
   * if not loaded yet. Safe to call repeatedly and before any other use.
   */
  async init(): Promise<void> {
    const file = this.storeFile()
    if (file !== null) {
      const tail = persistChains.get(file)
      if (tail) await tail
    }
    this.ensureLoaded()
  }

  private serialize(): string {
    return JSON.stringify({ version: 1, handles: [...this.handles.values()] }, null, 2)
  }

  /**
   * Persist after a mutation. Lifecycle calls are synchronous, so the
   * durable write is synchronous (the same atomic replace); the async
   * atomicWriteFile is then enqueued with a latest-snapshot callback so
   * `await init()` on any instance in this process can flush it. Disk
   * failures never fail the lifecycle call itself — the in-memory state
   * stays authoritative and the next mutation retries.
   */
  private persist(): void {
    const file = this.storeFile()
    if (file === null) return
    try {
      atomicWriteFileSync(file, this.serialize())
    } catch {
      // Fall through to the enqueued async attempt below.
    }
    enqueuePersist(file, () => this.serialize())
  }

  private requireHandle(runId: string): RunHandle {
    this.ensureLoaded()
    const handle = this.handles.get(runId)
    if (!handle) throw new RunControlError(`Run Control has no run "${runId}".`)
    return handle
  }

  /**
   * Apply `change` to a non-terminal handle and persist. `change` must
   * validate the from-state before mutating, so a refusal changes nothing.
   */
  private mutate(
    runId: string,
    action: string,
    change: (handle: RunHandle) => void
  ): RunHandle {
    const handle = this.requireHandle(runId)
    if (TERMINAL_STATUSES.has(handle.status)) {
      throw new RunControlError(
        `Run Control run "${runId}" is ${handle.status} (terminal); it cannot ${action}.`
      )
    }
    change(handle)
    handle.updatedAt = this.timestamp()
    this.persist()
    return cloneHandle(handle)
  }

  private static requireId(value: string, label: string): string {
    if (typeof value !== 'string' || !value) {
      throw new RunControlError(`Run Control ${label} must be a non-empty string.`)
    }
    return value
  }

  private static applyReason(handle: RunHandle, reason?: string): void {
    if (reason !== undefined) {
      if (reason) handle.reason = reason
      else delete handle.reason
    }
  }

  /* ── Lifecycle ─────────────────────────────────────────────────────────── */

  register(taskId: string, runId: string, policy?: Partial<RetryPolicy>): RunHandle {
    this.ensureLoaded()
    RunControl.requireId(taskId, 'taskId')
    RunControl.requireId(runId, 'runId')
    if (this.handles.has(runId)) {
      throw new RunControlError(`Run Control run "${runId}" is already registered.`)
    }
    const stamp = this.timestamp()
    const handle: RunHandle = {
      runId,
      taskId,
      status: 'running',
      attempts: 0,
      policy: normalizePolicy(policy),
      createdAt: stamp,
      updatedAt: stamp
    }
    this.handles.set(runId, handle)
    this.persist()
    return cloneHandle(handle)
  }

  get(runId: string): RunHandle | null {
    this.ensureLoaded()
    const handle = this.handles.get(runId)
    return handle ? cloneHandle(handle) : null
  }

  /**
   * Recent run handles across tasks, newest-updated first — the durable
   * runs view (what is running/pause/killed/completed right now). Copies,
   * never live handles. Bounded by `limit` (default 50, hard cap 500).
   */
  listRuns(limit = 50): RunHandle[] {
    const bounded = Math.min(500, Math.max(1, Math.floor(limit) || 50))
    return [...this.handles.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, bounded)
      .map((h) => ({ ...h, policy: { ...h.policy } }))
  }

  listByTask(taskId: string): RunHandle[] {
    this.ensureLoaded()
    return [...this.handles.values()]
      .filter((handle) => handle.taskId === taskId)
      .map((handle) => cloneHandle(handle))
  }

  recordFailure(runId: string): { action: 'retry' | 'pause' | 'kill'; delayMs: number; handle: RunHandle } {
    const handle = this.requireHandle(runId)
    if (handle.status !== 'running') {
      throw new RunControlError(
        `Run Control run "${runId}" is ${handle.status}; only a running run can record a failure. Resume it first if it is paused.`
      )
    }
    handle.attempts += 1
    let action: 'retry' | 'pause' | 'kill'
    let delayMs: number
    if (handle.attempts >= handle.policy.maxAttempts) {
      action = handle.policy.onExhausted
      delayMs = 0
      handle.status = handle.policy.onExhausted === 'kill' ? 'killed' : 'paused'
      handle.reason =
        `retry attempts exhausted (${handle.attempts}/${handle.policy.maxAttempts}); ` +
        (handle.policy.onExhausted === 'kill' ? 'run killed' : 'run paused')
    } else {
      action = 'retry'
      delayMs = backoffMs(handle.policy, handle.attempts)
    }
    handle.updatedAt = this.timestamp()
    this.persist()
    return { action, delayMs, handle: cloneHandle(handle) }
  }

  pause(runId: string, reason?: string): RunHandle {
    return this.mutate(runId, 'be paused', (handle) => {
      if (handle.status !== 'running') {
        throw new RunControlError(`Run Control run "${runId}" is ${handle.status}; only a running run can be paused.`)
      }
      handle.status = 'paused'
      RunControl.applyReason(handle, reason)
    })
  }

  resume(runId: string): RunHandle {
    return this.mutate(runId, 'resume', (handle) => {
      if (handle.status !== 'paused') {
        throw new RunControlError(`Run Control run "${runId}" is ${handle.status}; only a paused run can resume.`)
      }
      handle.status = 'running'
      handle.attempts = 0
      delete handle.reason
    })
  }

  cancel(runId: string, reason?: string): RunHandle {
    return this.mutate(runId, 'be cancelled', (handle) => {
      handle.status = 'cancelled'
      RunControl.applyReason(handle, reason)
    })
  }

  kill(runId: string, reason?: string): RunHandle {
    return this.mutate(runId, 'be killed', (handle) => {
      handle.status = 'killed'
      RunControl.applyReason(handle, reason)
    })
  }

  complete(runId: string): RunHandle {
    return this.mutate(runId, 'complete', (handle) => {
      handle.status = 'completed'
    })
  }

  fail(runId: string, reason?: string): RunHandle {
    return this.mutate(runId, 'fail', (handle) => {
      handle.status = 'failed'
      RunControl.applyReason(handle, reason)
    })
  }

  /**
   * Start a fresh run carrying the old run's taskId and policy. The old
   * handle keeps its status unchanged; its reason gains a
   * `restarted as <newRunId>` lineage note and its updatedAt is bumped.
   */
  restartAsNew(runId: string, newRunId: string): RunHandle {
    const old = this.requireHandle(runId)
    RunControl.requireId(newRunId, 'newRunId')
    if (this.handles.has(newRunId)) {
      throw new RunControlError(`Run Control run "${newRunId}" is already registered.`)
    }
    const stamp = this.timestamp()
    const fresh: RunHandle = {
      runId: newRunId,
      taskId: old.taskId,
      status: 'running',
      attempts: 0,
      policy: { ...old.policy },
      sourceRunId: runId,
      createdAt: stamp,
      updatedAt: stamp
    }
    const lineage = `restarted as ${newRunId}`
    old.reason = old.reason ? `${old.reason}; ${lineage}` : lineage
    old.updatedAt = stamp
    this.handles.set(newRunId, fresh)
    this.persist()
    return cloneHandle(fresh)
  }

  /* ── Flow control ──────────────────────────────────────────────────────── */

  private grantToken(scope: string): string {
    const token = newId('rc')
    this.tokenScopes.set(token, scope)
    let tokens = this.scopeTokens.get(scope)
    if (!tokens) {
      tokens = new Set<string>()
      this.scopeTokens.set(scope, tokens)
    }
    tokens.add(token)
    return token
  }

  private pumpScope(scope: string): void {
    const queue = this.scopeQueues.get(scope)
    if (!queue) return
    while (queue.length > 0) {
      const head = queue[0]!
      if (this.activeCount(scope) >= head.limit) break
      queue.shift()
      head.grant(this.grantToken(scope))
    }
    if (queue.length === 0) this.scopeQueues.delete(scope)
  }

  /**
   * Grant a token for `scope` while it is below `limit`, else null. While
   * callers are queued in withLimit() for the same scope, an immediate
   * acquirer must not jump the FIFO: a larger limit here would otherwise
   * overtake a waiter still entitled to the next freed slot.
   */
  tryAcquire(scope: string, limit: number): string | null {
    const scopeKey = String(scope ?? '')
    const normalizedLimit = Number.isFinite(limit) ? Math.floor(limit) : 0
    if (normalizedLimit < 1) return null
    if ((this.scopeQueues.get(scopeKey)?.length ?? 0) > 0) return null
    if (this.activeCount(scopeKey) >= normalizedLimit) return null
    return this.grantToken(scopeKey)
  }

  release(token: string): boolean {
    if (!this.tokenScopes.has(token)) return false
    const scope = this.tokenScopes.get(token)!
    this.tokenScopes.delete(token)
    const tokens = this.scopeTokens.get(scope)
    if (tokens) {
      tokens.delete(token)
      if (tokens.size === 0) this.scopeTokens.delete(scope)
    }
    this.pumpScope(scope)
    return true
  }

  activeCount(scope: string): number {
    return this.scopeTokens.get(String(scope ?? ''))?.size ?? 0
  }

  private acquireQueued(scope: string, limit: number): Promise<string> {
    return new Promise<string>((resolve) => {
      const queue = this.scopeQueues.get(scope) ?? []
      queue.push({ limit, grant: resolve })
      this.scopeQueues.set(scope, queue)
      this.pumpScope(scope)
    })
  }

  /**
   * Run `fn` under the scope limit. When the scope is full the caller
   * waits in a strict FIFO queue (the head waiter is granted first, even
   * if a later waiter carries a larger limit). The token is always
   * released, including when `fn` throws or rejects.
   */
  async withLimit<T>(scope: string, limit: number, fn: () => Promise<T>): Promise<T> {
    const normalizedLimit = Number.isFinite(limit) ? Math.floor(limit) : 0
    if (normalizedLimit < 1) {
      throw new RunControlError('Run Control withLimit limit must be at least 1.')
    }
    if (typeof fn !== 'function') {
      throw new RunControlError('Run Control withLimit requires a function to run.')
    }
    const scopeKey = String(scope ?? '')
    const token = await this.acquireQueued(scopeKey, normalizedLimit)
    try {
      return await fn()
    } finally {
      this.release(token)
    }
  }
}
