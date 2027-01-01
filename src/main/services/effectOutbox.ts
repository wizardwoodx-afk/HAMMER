/**
 * Durable Effect Outbox — staged intents for consequential effects.
 *
 * A compensable or irreversible tool effect is staged here BEFORE it runs,
 * under the caller's idempotency key, and resolved afterwards: `commit()`
 * when the effect ran cleanly, `fail()` when it errored. A later cancel
 * (from `staged` or from `committed`) marks the intent `cancelled` and hands
 * back the recorded compensation tool so the caller can run the undo; a
 * `failed` intent has nothing to compensate and refuses to cancel.
 *
 * Storage:
 *   <root>/effect-outbox/outbox.json
 *
 * Staging is idempotent by idempotencyKey across every status: re-staging a
 * key that already exists returns the stored intent unchanged — never a
 * duplicate record, and never a resurrection of a failed or cancelled one.
 * State is one JSON file written atomically (see ../atomic), and every
 * operation is serialized per state file through a shared promise chain,
 * mirroring the sibling services: instances backed by the same file cannot
 * interleave a load-modify-save sequence and lose an update.
 *
 * Load is tolerant: a missing file starts empty, and a corrupt file
 * (unparseable JSON, an unexpected top-level shape, or an unsupported version)
 * is quarantined to `<file>.corrupt-<timestamp>` before the store starts empty,
 * so the next write can never replace the only copy of the bytes; malformed
 * entries are skipped and duplicate ids/keys keep the first record. Only a
 * genuine read failure (other than ENOENT) refuses. The first operation on an
 * instance also reconciles: leftover staged intents are logged and reported
 * (never executed automatically) and resolved intents older than the retention
 * window are pruned.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId, nowIso, quarantineFile } from '../util'

export type EffectReversibility = 'compensable' | 'irreversible'

export type EffectIntentStatus = 'staged' | 'committed' | 'failed' | 'cancelled'

export interface EffectIntent {
  id: string
  taskId: string
  tool: string
  reversibility: EffectReversibility
  idempotencyKey: string
  status: EffectIntentStatus
  target?: string
  compensationTool?: string
  detail?: string
  createdAt: string
  updatedAt: string
  resolvedAt?: string
  resolutionNote?: string
}

export class EffectOutboxError extends Error {
  override readonly name: string = 'EffectOutboxError'
}

/** What one startup reconciliation found; nothing here is executed. */
export interface EffectOutboxReconciliation {
  /** Staged intents left over from earlier runs, chronologically. */
  leftover: EffectIntent[]
  /** Resolved intents removed by the retention policy. */
  pruned: number
}

/** Resolved intents are kept this long by default, then pruned at startup. */
export const DEFAULT_RECONCILE_RETENTION_DAYS = 30

interface EffectOutboxState {
  version: 1
  intents: EffectIntent[]
}

/* ── Small text helpers ──────────────────────────────────────────────────── */

/** Collapse whitespace so a value stays on one line (ids, tool names). */
function singleLine(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function requireText(value: unknown, label: string): string {
  const text = singleLine(value)
  if (!text) throw new EffectOutboxError(`${label} is required.`)
  return text
}

function optionalSingleLine(value: unknown): string | undefined {
  const text = singleLine(value)
  return text || undefined
}

/** Trimmed text, or undefined when nothing but whitespace was given. */
function optionalTrimmed(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text || undefined
}

/** Trimmed text capped at `maxChars`, or undefined when empty. */
function cappedTrimmed(value: unknown, maxChars: number): string | undefined {
  const text = optionalTrimmed(value)
  if (text === undefined) return undefined
  return text.length > maxChars ? text.slice(0, maxChars) : text
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const RESOLUTION_NOTE_MAX_CHARS = 500
const DAY_MS = 24 * 60 * 60 * 1000

function copyIntent(intent: EffectIntent): EffectIntent {
  return { ...intent }
}

/**
 * Chronological order by `createdAt`. Entries sharing a timestamp keep
 * their stored order (rapid successive stages can share a millisecond, and
 * insertion order is the order they were staged in).
 */
function chronological(intents: EffectIntent[]): EffectIntent[] {
  return intents
    .map((intent, index) => ({ intent, index }))
    .sort((a, b) => {
      const aTime = Date.parse(a.intent.createdAt)
      const bTime = Date.parse(b.intent.createdAt)
      if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
        return aTime - bTime
      }
      if (a.intent.createdAt !== b.intent.createdAt) {
        return a.intent.createdAt < b.intent.createdAt ? -1 : 1
      }
      return a.index - b.index
    })
    .map((entry) => entry.intent)
}

/**
 * Shape-check one persisted intent for the tolerant load. Malformed entries
 * are skipped rather than failing the whole store; optional fields of the
 * wrong shape mark the entry malformed instead of flowing through.
 */
function parseIntent(entry: unknown): EffectIntent | null {
  if (!isRecord(entry)) return null
  const {
    id,
    taskId,
    tool,
    reversibility,
    idempotencyKey,
    status,
    createdAt,
    updatedAt
  } = entry
  const isNonEmptyString = (value: unknown): value is string =>
    typeof value === 'string' && value.trim() !== ''
  if (!isNonEmptyString(id) || !isNonEmptyString(taskId) || !isNonEmptyString(tool)) return null
  if (!isNonEmptyString(idempotencyKey)) return null
  if (reversibility !== 'compensable' && reversibility !== 'irreversible') return null
  if (
    status !== 'staged' &&
    status !== 'committed' &&
    status !== 'failed' &&
    status !== 'cancelled'
  ) {
    return null
  }
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) return null
  if (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))) return null
  const optionalFields = ['target', 'compensationTool', 'detail', 'resolvedAt', 'resolutionNote'] as const
  for (const field of optionalFields) {
    if (entry[field] !== undefined && typeof entry[field] !== 'string') return null
  }
  if (
    typeof entry.resolvedAt === 'string' &&
    !Number.isFinite(Date.parse(entry.resolvedAt))
  ) {
    return null
  }
  return {
    id,
    taskId,
    tool,
    reversibility,
    idempotencyKey,
    status,
    ...(typeof entry.target === 'string' ? { target: entry.target } : {}),
    ...(typeof entry.compensationTool === 'string'
      ? { compensationTool: entry.compensationTool }
      : {}),
    ...(typeof entry.detail === 'string' ? { detail: entry.detail } : {}),
    createdAt,
    updatedAt,
    ...(typeof entry.resolvedAt === 'string' ? { resolvedAt: entry.resolvedAt } : {}),
    ...(typeof entry.resolutionNote === 'string'
      ? { resolutionNote: entry.resolutionNote }
      : {})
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

export class EffectOutbox {
  private readonly rootDirOverride?: string
  private readonly nowFn?: () => number
  /** The one startup reconciliation per instance (see reconcileOnceLocked). */
  private reconciled = false

  constructor(rootDir?: string)
  constructor(opts?: { rootDir?: string; now?: () => number })
  constructor(rootDirOrOpts?: string | { rootDir?: string; now?: () => number }) {
    const opts =
      typeof rootDirOrOpts === 'string' ? { rootDir: rootDirOrOpts } : rootDirOrOpts
    const rootDir = typeof opts?.rootDir === 'string' ? opts.rootDir.trim() : ''
    this.rootDirOverride = rootDir || undefined
    this.nowFn = typeof opts?.now === 'function' ? opts.now : undefined
  }

  private rootDir(): string {
    return this.rootDirOverride ?? getPaths().root
  }

  private statePath(): string {
    return join(this.rootDir(), 'effect-outbox', 'outbox.json')
  }

  private nowMs(): number {
    if (!this.nowFn) return Date.now()
    const value = this.nowFn()
    return Number.isFinite(value) ? value : Date.now()
  }

  private nowTimestamp(): string {
    return this.nowFn ? new Date(this.nowMs()).toISOString() : nowIso()
  }

  /**
   * Tolerant load: a missing store starts empty and a corrupt one is
   * quarantined first (see the header note), so the bytes survive the next
   * write. Entries are shape-checked individually; duplicate ids and
   * duplicate idempotency keys keep only the first record.
   */
  private async loadState(): Promise<EffectOutboxState> {
    const empty = (): EffectOutboxState => ({ version: 1, intents: [] })
    let raw: string
    try {
      raw = await fs.readFile(this.statePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return empty()
      }
      throw new EffectOutboxError('Effect outbox state cannot be read.')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      await this.quarantineState(error)
      return empty()
    }
    if (!isRecord(parsed)) {
      await this.quarantineState(new Error('the state file is not a JSON object'))
      return empty()
    }
    if (parsed.version !== undefined && parsed.version !== 1) {
      await this.quarantineState(
        new Error(`unsupported state version ${String(parsed.version)}`)
      )
      return empty()
    }
    if (!Array.isArray(parsed.intents)) {
      await this.quarantineState(new Error('the state file has an unexpected top-level shape'))
      return empty()
    }
    const intents: EffectIntent[] = []
    const seenIds = new Set<string>()
    const seenKeys = new Set<string>()
    for (const entry of parsed.intents) {
      const intent = parseIntent(entry)
      if (intent === null) continue
      if (seenIds.has(intent.id) || seenKeys.has(intent.idempotencyKey)) continue
      seenIds.add(intent.id)
      seenKeys.add(intent.idempotencyKey)
      intents.push(intent)
    }
    return { version: 1, intents }
  }

  /**
   * Preserve an unreadable store instead of letting the next save replace it.
   * When the file cannot even be moved aside the operation refuses: silently
   * continuing would destroy the only copy on the next write.
   */
  private async quarantineState(cause: unknown): Promise<void> {
    const aside = await quarantineFile(this.statePath(), cause)
    if (aside === null) {
      throw new EffectOutboxError(
        'Effect outbox state is corrupt and could not be quarantined; refusing to overwrite it.'
      )
    }
  }

  private async saveState(state: EffectOutboxState): Promise<void> {
    await atomicWriteFile(this.statePath(), JSON.stringify(state, null, 2))
  }

  /* ── Startup reconciliation ─────────────────────────────────────────── */

  /**
   * Every public operation runs after the instance's one startup
   * reconciliation, inside the same per-file chain, so a leftover staged
   * intent is reported before the operation that might touch it and a
   * corrupt store is quarantined exactly once.
   */
  private runStateOp<T>(operation: () => Promise<T>): Promise<T> {
    return enqueueStateOp(this.statePath(), async () => {
      await this.reconcileOnceLocked()
      return operation()
    })
  }

  private async reconcileOnceLocked(): Promise<void> {
    if (this.reconciled) return
    const report = await this.reconcileLocked(DEFAULT_RECONCILE_RETENTION_DAYS)
    this.reconciled = true
    this.reportReconciliation(report)
  }

  /**
   * Run the startup reconciliation now and report what it found. Safe to
   * call repeatedly: it never executes an effect, it only lists leftovers
   * and prunes old resolved records.
   */
  async reconcile(
    options: { retentionDays?: number } = {}
  ): Promise<EffectOutboxReconciliation> {
    return enqueueStateOp(this.statePath(), () =>
      this.reconcileLocked(options.retentionDays)
    )
  }

  /**
   * Lists leftover staged intents (the surface an operator or agent then
   * reconciles by hand) and prunes resolved intents older than the retention
   * window. Staged intents are never pruned, and nothing is auto-executed:
   * a staged intent may describe an effect that never ran, one that ran
   * without being committed, or one whose outcome is unknown, so deciding
   * belongs to the caller.
   */
  private async reconcileLocked(retentionDays?: number): Promise<EffectOutboxReconciliation> {
    const days =
      retentionDays === undefined ? DEFAULT_RECONCILE_RETENTION_DAYS : retentionDays
    if (typeof days !== 'number' || !Number.isFinite(days) || days < 0) {
      throw new EffectOutboxError('Retention days must be a non-negative number.')
    }
    const state = await this.loadState()
    const leftover = chronological(
      state.intents.filter((intent) => intent.status === 'staged')
    ).map(copyIntent)
    const cutoff = this.nowMs() - days * DAY_MS
    const kept = state.intents.filter((intent) => {
      if (intent.status === 'staged') return true
      const stamp = Date.parse(intent.resolvedAt ?? intent.updatedAt ?? intent.createdAt)
      return !Number.isFinite(stamp) || stamp >= cutoff
    })
    const pruned = state.intents.length - kept.length
    if (pruned > 0) {
      state.intents = kept
      await this.saveState(state)
    }
    return { leftover, pruned }
  }

  private reportReconciliation(report: EffectOutboxReconciliation): void {
    if (report.leftover.length === 0) return
    const shown = report.leftover.slice(0, 10)
    const lines = shown.map(
      (intent) =>
        `  ${intent.id} ${intent.tool} [staged] task=${intent.taskId} key=${intent.idempotencyKey} staged=${intent.createdAt}` +
        `${intent.compensationTool ? ` compensation=${intent.compensationTool}` : ''}`
    )
    if (report.leftover.length > shown.length) {
      lines.push(`  … and ${report.leftover.length - shown.length} more`)
    }
    console.warn(
      `[effect-outbox] ${report.leftover.length} staged effect intent(s) survived a previous run and still need reconciliation ` +
        `(never executed automatically; inspect with effect_outbox list_pending):\n${lines.join('\n')}`
    )
  }

  private findIntent(state: EffectOutboxState, id: string): EffectIntent {
    const intent = state.intents.find((entry) => entry.id === id)
    if (!intent) throw new EffectOutboxError(`No effect intent with id "${id}" exists.`)
    return intent
  }

  /** Stamp a terminal transition; the note describes this resolution. */
  private resolveIntent(
    intent: EffectIntent,
    status: Exclude<EffectIntentStatus, 'staged'>,
    note: string | undefined
  ): void {
    const at = this.nowTimestamp()
    intent.status = status
    intent.updatedAt = at
    intent.resolvedAt = at
    if (note !== undefined) intent.resolutionNote = note
    else delete intent.resolutionNote
  }

  private cancelResult(intent: EffectIntent): {
    intent: EffectIntent
    compensationTool?: string
  } {
    return {
      intent: copyIntent(intent),
      ...(intent.compensationTool ? { compensationTool: intent.compensationTool } : {})
    }
  }

  /**
   * Stage an intent for a not-yet-run effect. Idempotent by
   * idempotencyKey: if an intent with the same key already exists — in any
   * status — it is returned unchanged, so a crash-and-retry finds the one
   * intent instead of creating a second, and a cancelled or failed intent
   * is never resurrected.
   */
  async stage(input: {
    taskId: string
    tool: string
    reversibility: EffectReversibility
    idempotencyKey: string
    target?: string
    compensationTool?: string
    detail?: string
  }): Promise<EffectIntent> {
    return this.runStateOp(() => this.stageLocked(input))
  }

  private async stageLocked(input: {
    taskId: string
    tool: string
    reversibility: EffectReversibility
    idempotencyKey: string
    target?: string
    compensationTool?: string
    detail?: string
  }): Promise<EffectIntent> {
    const taskId = requireText(input?.taskId, 'Task id')
    const tool = requireText(input?.tool, 'Tool')
    const idempotencyKey = requireText(input?.idempotencyKey, 'Idempotency key')
    const reversibility = input?.reversibility
    if (reversibility !== 'compensable' && reversibility !== 'irreversible') {
      throw new EffectOutboxError(
        'Reversibility must be "compensable" or "irreversible".'
      )
    }
    const target = optionalSingleLine(input?.target)
    const compensationTool = optionalSingleLine(input?.compensationTool)
    const detail = optionalTrimmed(input?.detail)
    const state = await this.loadState()
    const existing = state.intents.find((entry) => entry.idempotencyKey === idempotencyKey)
    if (existing) return copyIntent(existing)
    const at = this.nowTimestamp()
    const intent: EffectIntent = {
      id: newId('effect'),
      taskId,
      tool,
      reversibility,
      idempotencyKey,
      status: 'staged',
      ...(target ? { target } : {}),
      ...(compensationTool ? { compensationTool } : {}),
      ...(detail ? { detail } : {}),
      createdAt: at,
      updatedAt: at
    }
    state.intents.push(intent)
    await this.saveState(state)
    return copyIntent(intent)
  }

  /**
   * Move a staged intent to `committed` (the effect ran cleanly). An
   * already-committed intent is returned unchanged; a failed or cancelled
   * intent cannot be committed.
   */
  async commit(id: string, note?: string): Promise<EffectIntent> {
    return this.runStateOp(() => this.commitLocked(id, note))
  }

  private async commitLocked(id: string, note?: string): Promise<EffectIntent> {
    const intentId = requireText(id, 'Effect intent id')
    const state = await this.loadState()
    const intent = this.findIntent(state, intentId)
    if (intent.status === 'committed') return copyIntent(intent)
    if (intent.status !== 'staged') {
      throw new EffectOutboxError(
        `Effect intent "${intentId}" is ${intent.status} and cannot be committed.`
      )
    }
    this.resolveIntent(intent, 'committed', optionalTrimmed(note))
    await this.saveState(state)
    return copyIntent(intent)
  }

  /**
   * Move a staged intent to `failed`, storing the reason (trimmed, capped
   * at 500 chars) as the resolution note. An already-failed intent is
   * returned unchanged; a committed or cancelled intent cannot fail.
   */
  async fail(id: string, reason: string): Promise<EffectIntent> {
    return this.runStateOp(() => this.failLocked(id, reason))
  }

  private async failLocked(id: string, reason: string): Promise<EffectIntent> {
    const intentId = requireText(id, 'Effect intent id')
    const state = await this.loadState()
    const intent = this.findIntent(state, intentId)
    if (intent.status === 'failed') return copyIntent(intent)
    if (intent.status !== 'staged') {
      throw new EffectOutboxError(
        `Effect intent "${intentId}" is ${intent.status} and cannot be failed.`
      )
    }
    this.resolveIntent(
      intent,
      'failed',
      cappedTrimmed(reason, RESOLUTION_NOTE_MAX_CHARS)
    )
    await this.saveState(state)
    return copyIntent(intent)
  }

  /**
   * Cancel a staged or committed intent — undoing a committed compensable
   * effect is the point of cancel — and return the recorded compensation
   * tool so the caller can run it. An already-cancelled intent is returned
   * unchanged; a failed intent cannot be cancelled (nothing to compensate).
   */
  async cancel(
    id: string,
    note?: string
  ): Promise<{ intent: EffectIntent; compensationTool?: string }> {
    return this.runStateOp(() => this.cancelLocked(id, note))
  }

  private async cancelLocked(
    id: string,
    note?: string
  ): Promise<{ intent: EffectIntent; compensationTool?: string }> {
    const intentId = requireText(id, 'Effect intent id')
    const state = await this.loadState()
    const intent = this.findIntent(state, intentId)
    if (intent.status === 'cancelled') return this.cancelResult(intent)
    if (intent.status === 'failed') {
      throw new EffectOutboxError(
        `Effect intent "${intentId}" is failed and cannot be cancelled — nothing was committed to compensate.`
      )
    }
    this.resolveIntent(intent, 'cancelled', optionalTrimmed(note))
    await this.saveState(state)
    return this.cancelResult(intent)
  }

  async get(id: string): Promise<EffectIntent | null> {
    return this.runStateOp(() => this.getLocked(id))
  }

  private async getLocked(id: string): Promise<EffectIntent | null> {
    const intentId = String(id ?? '').trim()
    const state = await this.loadState()
    const intent = state.intents.find((entry) => entry.id === intentId)
    return intent ? copyIntent(intent) : null
  }

  /** Every staged intent (optionally for one task), chronologically. */
  async listPending(taskId?: string): Promise<EffectIntent[]> {
    return this.runStateOp(() => this.listPendingLocked(taskId))
  }

  private async listPendingLocked(taskId?: string): Promise<EffectIntent[]> {
    const filter = taskId !== undefined ? String(taskId).trim() : undefined
    const state = await this.loadState()
    return chronological(
      state.intents.filter(
        (entry) =>
          entry.status === 'staged' && (filter === undefined || entry.taskId === filter)
      )
    ).map(copyIntent)
  }

  /**
   * Every intent for a task, chronologically. `limit` defaults to 200 and
   * is clamped to [1, 1000]; a non-finite limit falls back to the default.
   */
  async listForTask(taskId: string, limit?: number): Promise<EffectIntent[]> {
    return this.runStateOp(() => this.listForTaskLocked(taskId, limit))
  }

  private async listForTaskLocked(
    taskId: string,
    limit?: number
  ): Promise<EffectIntent[]> {
    const filter = String(taskId ?? '').trim()
    const bounded =
      typeof limit === 'number' && Number.isFinite(limit)
        ? Math.min(1000, Math.max(1, Math.trunc(limit)))
        : 200
    const state = await this.loadState()
    return chronological(state.intents.filter((entry) => entry.taskId === filter))
      .slice(0, bounded)
      .map(copyIntent)
  }

  /**
   * Remove resolved (committed/failed/cancelled) intents resolved more
   * than `days` ago and return how many were removed. Staged intents are
   * never removed, however old.
   */
  async pruneOlderThan(days: number): Promise<number> {
    return this.runStateOp(() => this.pruneOlderThanLocked(days))
  }

  private async pruneOlderThanLocked(days: number): Promise<number> {
    if (typeof days !== 'number' || !Number.isFinite(days) || days < 0) {
      throw new EffectOutboxError('Days must be a non-negative number of days to keep.')
    }
    const cutoff = this.nowMs() - days * DAY_MS
    const state = await this.loadState()
    const kept = state.intents.filter((intent) => {
      if (intent.status === 'staged') return true
      const stamp = Date.parse(intent.resolvedAt ?? intent.updatedAt ?? intent.createdAt)
      return !Number.isFinite(stamp) || stamp >= cutoff
    })
    const removed = state.intents.length - kept.length
    if (removed === 0) return 0
    state.intents = kept
    await this.saveState(state)
    return removed
  }
}

export const effectOutbox = new EffectOutbox()
