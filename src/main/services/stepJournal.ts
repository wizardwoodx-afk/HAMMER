/**
 * Durable Step Journal — a per-task, append-only record of run steps.
 *
 * One JSONL file per task:
 *
 *   <root>/step-journal/<taskId>.jsonl
 *
 * Each line is one StepRecord, sealed into a SHA-256 hash chain:
 *
 *   hash = sha256(prevHash + canonical record JSON excluding `hash`)
 *
 * where the first record of a task has prevHash '' (the genesis link).
 * `seq` increments per task from whatever is already on disk, so the
 * journal survives restarts and replays. `begin()` appends a 'started'
 * record, `complete()`/`fail()` append a terminal record carrying a
 * fresh seq/hash (the started line is never mutated - the file is
 * append-only: each append is one line written in append mode, with an
 * in-memory tail index holding the parsed records so a step costs one
 * stat plus one append instead of a full re-read and rewrite).
 *
 * Replay: when `begin()` is given an idempotencyKey that already has a
 * completed record for the task, it appends nothing and returns that
 * record with status 'skipped', so a resumed run can reuse the result
 * instead of redoing the step. `lookup()` answers the same question
 * without beginning anything (completed records only).
 *
 * complete()/fail() for a stepId with no started record still append a
 * record, with kind 'note', name set to the stepId, and
 * startedAt === endedAt === now: the terminal fact is worth keeping
 * even when the matching start was lost.
 *
 * Results are bounded: a result whose JSON form exceeds maxResultBytes
 * (default 8192) is stored as { truncated: true, preview } instead.
 * prune() drops older completed/failed records and re-chains the
 * survivors (fresh seqs, hashes) so the chain still verifies.
 *
 * A corrupt (unparseable) line refuses further appends with a typed
 * error rather than silently extending a broken chain; verifyChain()
 * reports where the chain breaks instead of throwing.
 */
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { nowIso } from '../util'

export interface StepRecord {
  seq: number
  taskId: string
  runId: string
  stepId: string
  kind: 'model' | 'tool' | 'state' | 'timer' | 'approval' | 'note'
  name: string
  idempotencyKey?: string
  status: 'started' | 'completed' | 'failed' | 'skipped'
  inputHash?: string
  result?: unknown
  error?: string
  startedAt: string
  endedAt?: string
  prevHash: string
  hash: string
}

export class StepJournalError extends Error {
  override readonly name: string = 'StepJournalError'
}

const DEFAULT_MAX_RESULT_BYTES = 8192
const PREVIEW_CHARS = 2000
/** Bounded-size retention default: prune terminal records past this count. */
const DEFAULT_MAX_RECORDS_PER_TASK = 10_000

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Stable (key-sorted) JSON; circular references collapse to a marker. */
function stableStringify(value: unknown): string {
  const seen = new Set<object>()
  const canonicalize = (input: unknown): unknown => {
    if (Array.isArray(input)) {
      if (seen.has(input)) return '[Circular]'
      seen.add(input)
      const out = input.map(canonicalize)
      seen.delete(input)
      return out
    }
    if (input !== null && typeof input === 'object') {
      if (input instanceof Date) return input.toISOString()
      if (seen.has(input)) return '[Circular]'
      seen.add(input)
      const out: Record<string, unknown> = {}
      for (const key of Object.keys(input).sort()) {
        out[key] = canonicalize((input as Record<string, unknown>)[key])
      }
      seen.delete(input)
      return out
    }
    if (typeof input === 'bigint') return `${input.toString()}n`
    return input
  }
  const text = JSON.stringify(canonicalize(value))
  return text ?? String(value)
}

function hashFor(record: Omit<StepRecord, 'hash'>): string {
  return sha256Hex(record.prevHash + stableStringify(record))
}

/** sha256 hex of the parts joined by '\n' — a stable idempotency key. */
export function stepIdempotencyKey(parts: string[]): string {
  return sha256Hex(parts.join('\n'))
}

/** sha256 of the stable JSON form of a step input; circular-safe. */
export function hashStepInput(value: unknown): string {
  try {
    return sha256Hex(stableStringify(value))
  } catch {
    return sha256Hex(String(value))
  }
}

function sanitizeTaskId(taskId: string): string {
  const replaced = String(taskId ?? '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^\.+/, (dots) => '_'.repeat(dots.length))
  return replaced || '_task'
}

/**
 * The journal file for one task under a data root (default: the profile
 * root). Exported so the task-deletion cleanup in the store removes exactly
 * the file appends write to.
 */
export function stepJournalFilePath(taskId: string, rootDir?: string): string {
  const root = rootDir ?? getPaths().root
  return join(root, 'step-journal', `${sanitizeTaskId(taskId)}.jsonl`)
}

function boundResult(result: unknown, maxBytes: number): unknown {
  if (result === undefined) return undefined
  let serialized: string
  try {
    const text = JSON.stringify(result)
    if (text === undefined) return result
    serialized = text
  } catch {
    return { truncated: true, preview: String(result).slice(0, PREVIEW_CHARS) }
  }
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
    return { truncated: true, preview: serialized.slice(0, PREVIEW_CHARS) }
  }
  return result
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error) ?? String(error)
  } catch {
    return String(error)
  }
}

function isStepRecord(value: unknown): value is StepRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Partial<StepRecord>
  return (
    typeof record.seq === 'number' &&
    typeof record.taskId === 'string' &&
    typeof record.stepId === 'string' &&
    typeof record.hash === 'string' &&
    typeof record.prevHash === 'string' &&
    typeof record.startedAt === 'string'
  )
}

/** Build the next record (seq/prevHash/hash filled in) from a draft. */
function seal(
  draft: Omit<StepRecord, 'seq' | 'prevHash' | 'hash'>,
  seq: number,
  prevHash: string
): StepRecord {
  const base: Omit<StepRecord, 'hash'> = { seq, ...draft, prevHash }
  return { ...base, hash: hashFor(base) }
}

export class StepJournal {
  private readonly rootDir?: string
  private readonly maxResultBytes: number
  /** One serialized chain per journal file, so appends cannot interleave. */
  private readonly chains = new Map<string, Promise<unknown>>()
  /**
   * Append-only tail index per journal file: the parsed records and the file
   * size they correspond to. Every operation re-stats the file first, so an
   * external writer (another instance, a tampered file, a torn crash line)
   * invalidates the entry and forces a fresh parse instead of silently
   * extending a stale chain. This is what turns begin/complete from
   * read-the-whole-file-and-rewrite-it into one stat plus one append.
   */
  private readonly tails = new Map<string, { records: StepRecord[]; size: number }>()
  /** Journal directories already ensured for an append. */
  private readonly ensuredDirs = new Set<string>()
  /** Records per task before the oldest terminal ones are pruned (0 disables). */
  private readonly maxRecordsPerTask: number

  /**
   * @param opts.rootDir Data root for tests (the analogue of
   *   `getPaths().root`); journals live at `<root>/step-journal/<taskId>.jsonl`.
   *   Omit in production to resolve through getPaths() lazily.
   * @param opts.maxResultBytes Result bound before truncation (default 8192).
   * @param opts.maxRecordsPerTask Bounded-size retention: once a task's journal
   *   exceeds this many records, the oldest terminal records are pruned down to
   *   half (started records always survive, the chain is re-sealed). Default
   *   10000; 0 disables the check.
   */
  constructor(opts?: { rootDir?: string; maxResultBytes?: number; maxRecordsPerTask?: number }) {
    this.rootDir = opts?.rootDir
    const max = opts?.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES
    if (!Number.isFinite(max) || max < 0) {
      throw new StepJournalError(
        'Durable Step Journal: maxResultBytes must be a non-negative number.'
      )
    }
    this.maxResultBytes = max
    const maxRecords = opts?.maxRecordsPerTask ?? DEFAULT_MAX_RECORDS_PER_TASK
    if (!Number.isFinite(maxRecords) || maxRecords < 0) {
      throw new StepJournalError(
        'Durable Step Journal: maxRecordsPerTask must be a non-negative number.'
      )
    }
    this.maxRecordsPerTask = Math.floor(maxRecords)
  }

  private fileFor(taskId: string): string {
    return stepJournalFilePath(taskId, this.rootDir)
  }

  private enqueue<T>(file: string, action: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(file) ?? Promise.resolve()
    const current = previous.then(action, action)
    const tail = current.then(
      () => undefined,
      () => undefined
    )
    this.chains.set(file, tail)
    void current.catch(() => undefined)
    // Drop the settled tail so the map does not grow by one entry per task
    // for the life of the process.
    void tail.then(() => {
      if (this.chains.get(file) === tail) this.chains.delete(file)
    })
    return current
  }

  private async readLines(file: string): Promise<string[]> {
    let raw: string
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return []
      throw new StepJournalError(
        `Durable Step Journal: cannot read "${file}": ${errorMessage(error)}`
      )
    }
    return raw.split('\n').filter((line) => line.trim() !== '')
  }

  private parseLines(lines: string[], file: string): StepRecord[] {
    const records: StepRecord[] = []
    lines.forEach((line, index) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        throw new StepJournalError(
          `Durable Step Journal: corrupt line ${index + 1} in "${file}" — refusing to extend a broken chain.`
        )
      }
      if (!isStepRecord(parsed)) {
        throw new StepJournalError(
          `Durable Step Journal: line ${index + 1} in "${file}" is not a step record — refusing to extend a broken chain.`
        )
      }
      records.push(parsed)
    })
    return records
  }

  private async readRecords(taskId: string): Promise<StepRecord[]> {
    const file = this.fileFor(taskId)
    return this.parseLines(await this.readLines(file), file)
  }

  /** File size on disk, or null when it does not exist. */
  private async sizeOf(file: string): Promise<number | null> {
    try {
      return (await fs.stat(file)).size
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw new StepJournalError(
        `Durable Step Journal: cannot stat "${file}": ${errorMessage(error)}`
      )
    }
  }

  /**
   * The records of one journal, served from the tail index when the file is
   * exactly as this instance left it. Any size change means someone else
   * wrote (or a line was torn): re-read and re-parse, which keeps the
   * corrupt-line refusal honest.
   */
  private async indexedRecords(taskId: string): Promise<StepRecord[]> {
    const file = this.fileFor(taskId)
    const size = await this.sizeOf(file)
    const cached = this.tails.get(file)
    if (cached && size !== null && cached.size === size) return cached.records
    const records = await this.readRecords(taskId)
    this.tails.set(file, { records, size: size ?? 0 })
    return records
  }

  /**
   * Append one sealed record to the file and the tail index. The file is
   * opened in append mode, so the write is O(record), not O(journal): the
   * previous implementation rewrote every record on every begin/complete.
   */
  private async appendLine(taskId: string, records: StepRecord[], record: StepRecord): Promise<StepRecord> {
    const file = this.fileFor(taskId)
    const dir = dirname(file)
    if (!this.ensuredDirs.has(dir)) {
      await fs.mkdir(dir, { recursive: true })
      this.ensuredDirs.add(dir)
    }
    const line = `${JSON.stringify(record)}\n`
    await fs.appendFile(file, line, 'utf8')
    records.push(record)
    const cached = this.tails.get(file)
    if (cached && cached.records === records) {
      cached.size += Buffer.byteLength(line, 'utf8')
    } else {
      this.tails.set(file, { records, size: (await this.sizeOf(file)) ?? 0 })
    }
    return record
  }

  /**
   * Bounded-size retention after an append: when the journal is over
   * maxRecordsPerTask, drop the oldest terminal records down to half the cap
   * (started records always survive) and re-seal the survivors. Rare by
   * design - the check is one length comparison on the normal path.
   */
  private async enforceRetention(taskId: string, records: StepRecord[]): Promise<void> {
    if (this.maxRecordsPerTask <= 0 || records.length <= this.maxRecordsPerTask) return
    const keepTarget = Math.max(1, Math.floor(this.maxRecordsPerTask / 2))
    const terminal = records.filter(
      (record) => record.status === 'completed' || record.status === 'failed'
    )
    const excess = records.length - keepTarget
    if (excess <= 0) return
    const drop = new Set(terminal.slice(0, excess).map((record) => record.seq))
    if (drop.size === 0) return
    const kept = records.filter((record) => !drop.has(record.seq))
    const rechained = this.rechain(kept)
    const file = this.fileFor(taskId)
    const content = rechained.length
      ? `${rechained.map((entry) => JSON.stringify(entry)).join('\n')}\n`
      : ''
    await atomicWriteFile(file, content)
    this.tails.set(file, { records: rechained, size: Buffer.byteLength(content, 'utf8') })
    records.splice(0, records.length, ...rechained)
  }

  /** Re-seal a record list from the genesis link: fresh seqs and hashes. */
  private rechain(records: StepRecord[]): StepRecord[] {
    let prevHash = ''
    return records.map((record, index) => {
      const { hash: _oldHash, ...rest } = record
      const base: Omit<StepRecord, 'hash'> = { ...rest, seq: index + 1, prevHash }
      const sealedRecord = { ...base, hash: hashFor(base) }
      prevHash = sealedRecord.hash
      return sealedRecord
    })
  }

  private nextSeqAndPrev(records: StepRecord[]): { seq: number; prevHash: string } {
    const last = records[records.length - 1]
    return {
      seq: last && Number.isFinite(last.seq) ? last.seq + 1 : records.length + 1,
      prevHash: last?.hash ?? ''
    }
  }

  private requireIds(taskId: string, stepId: string): void {
    if (!String(taskId ?? '')) throw new StepJournalError('Durable Step Journal: a taskId is required.')
    if (!String(stepId ?? '')) {
      throw new StepJournalError('Durable Step Journal: a stepId is required.')
    }
  }

  /**
   * Append a 'started' record — unless a completed record already carries
   * the same idempotencyKey for this task, in which case nothing is
   * appended and that completed record is returned with status 'skipped'
   * (the replay hit: the caller reuses its result instead of redoing work).
   */
  async begin(
    taskId: string,
    runId: string,
    stepId: string,
    kind: StepRecord['kind'],
    name: string,
    opts?: { idempotencyKey?: string; input?: unknown }
  ): Promise<StepRecord> {
    this.requireIds(taskId, stepId)
    const file = this.fileFor(taskId)
    return this.enqueue(file, async () => {
      const records = await this.indexedRecords(taskId)
      if (opts?.idempotencyKey !== undefined) {
        const done = records.find(
          (record) => record.status === 'completed' && record.idempotencyKey === opts.idempotencyKey
        )
        if (done) return { ...done, status: 'skipped' as const }
      }
      const { seq, prevHash } = this.nextSeqAndPrev(records)
      const record = seal(
        {
          taskId: String(taskId),
          runId: String(runId ?? ''),
          stepId: String(stepId),
          kind,
          name: String(name ?? ''),
          ...(opts?.idempotencyKey !== undefined ? { idempotencyKey: opts.idempotencyKey } : {}),
          status: 'started',
          ...(opts?.input !== undefined ? { inputHash: hashStepInput(opts.input) } : {}),
          startedAt: nowIso()
        },
        seq,
        prevHash
      )
      const appended = await this.appendLine(taskId, records, record)
      await this.enforceRetention(taskId, records)
      return appended
    })
  }

  /** The started record a terminal record inherits kind/name/key from. */
  private priorFor(records: StepRecord[], stepId: string): StepRecord | undefined {
    return (
      [...records].reverse().find((r) => r.stepId === stepId && r.status === 'started') ??
      [...records].reverse().find((r) => r.stepId === stepId)
    )
  }

  /**
   * Append a 'completed' record for a step. Inherits kind, name,
   * idempotencyKey, inputHash and startedAt from its started record when
   * one exists; for an unknown stepId the record is still appended with
   * kind 'note', name = stepId and startedAt === endedAt === now.
   * Oversized results are stored truncated (see header).
   */
  async complete(taskId: string, runId: string, stepId: string, result: unknown): Promise<StepRecord> {
    this.requireIds(taskId, stepId)
    const file = this.fileFor(taskId)
    return this.enqueue(file, async () => {
      const records = await this.indexedRecords(taskId)
      const prior = this.priorFor(records, stepId)
      const now = nowIso()
      const bounded = boundResult(result, this.maxResultBytes)
      const { seq, prevHash } = this.nextSeqAndPrev(records)
      const record = seal(
        {
          taskId: String(taskId),
          runId: String(runId ?? ''),
          stepId: String(stepId),
          kind: prior?.kind ?? 'note',
          name: prior?.name ?? String(stepId),
          ...(prior?.idempotencyKey !== undefined ? { idempotencyKey: prior.idempotencyKey } : {}),
          status: 'completed',
          ...(prior?.inputHash !== undefined ? { inputHash: prior.inputHash } : {}),
          ...(bounded !== undefined ? { result: bounded } : {}),
          startedAt: prior?.startedAt ?? now,
          endedAt: now
        },
        seq,
        prevHash
      )
      const appended = await this.appendLine(taskId, records, record)
      await this.enforceRetention(taskId, records)
      return appended
    })
  }

  /** Append a 'failed' record; same inheritance as complete(). */
  async fail(taskId: string, runId: string, stepId: string, error: unknown): Promise<StepRecord> {
    this.requireIds(taskId, stepId)
    const file = this.fileFor(taskId)
    return this.enqueue(file, async () => {
      const records = await this.indexedRecords(taskId)
      const prior = this.priorFor(records, stepId)
      const now = nowIso()
      const { seq, prevHash } = this.nextSeqAndPrev(records)
      const record = seal(
        {
          taskId: String(taskId),
          runId: String(runId ?? ''),
          stepId: String(stepId),
          kind: prior?.kind ?? 'note',
          name: prior?.name ?? String(stepId),
          ...(prior?.idempotencyKey !== undefined ? { idempotencyKey: prior.idempotencyKey } : {}),
          status: 'failed',
          ...(prior?.inputHash !== undefined ? { inputHash: prior.inputHash } : {}),
          error: errorMessage(error),
          startedAt: prior?.startedAt ?? now,
          endedAt: now
        },
        seq,
        prevHash
      )
      const appended = await this.appendLine(taskId, records, record)
      await this.enforceRetention(taskId, records)
      return appended
    })
  }

  /** The completed record carrying this idempotencyKey, or null. */
  async lookup(taskId: string, idempotencyKey: string): Promise<StepRecord | null> {
    const records = await this.indexedRecords(taskId)
    return (
      records.find(
        (record) => record.status === 'completed' && record.idempotencyKey === idempotencyKey
      ) ?? null
    )
  }

  /**
   * The completed record carrying this idempotencyKey for this task, or
   * null — the dispatch seam's replay lookup. Only a `completed` record
   * matches: a `started` (pending) or `failed` record with the same key
   * returns null, because a started-but-not-completed attempt may not
   * have run its effect, so it must never short-circuit a retry.
   * The returned record carries the bounded `result` that complete()
   * stored for the step.
   */
  async findCompletedByKey(taskId: string, idempotencyKey: string): Promise<StepRecord | null> {
    return this.lookup(taskId, idempotencyKey)
  }

  /** Every record for the task, in file (seq) order. Missing file = empty. */
  async list(taskId: string): Promise<StepRecord[]> {
    return this.readRecords(taskId)
  }

  /**
   * Re-walk the hash chain. `brokenAt` is the seq of the first record
   * whose seq, prevHash link, or hash does not check out; `count` is the
   * number of record lines in the file. Never throws on tampered data.
   */
  /**
   * Auditor export for one task: the newest `limit` records plus the
   * chain verdict over the WHOLE journal (truncation never hides a break
   * earlier in the file — `verified` always covers every record).
   */
  async exportVerified(
    taskId: string,
    limit = 200
  ): Promise<{
    taskId: string
    count: number
    verified: boolean
    brokenAt?: number
    records: StepRecord[]
  }> {
    const bounded = Math.min(1000, Math.max(1, Math.floor(limit) || 200))
    const verification = await this.verifyChain(taskId)
    let records: StepRecord[]
    try {
      records = await this.list(taskId)
    } catch {
      // A torn/corrupt line makes list() refuse loudly (correct for appends),
      // but an auditor export must still report the break and salvage the
      // parseable records rather than throw the evidence away.
      const lines = await this.readLines(this.fileFor(taskId))
      records = []
      for (const line of lines) {
        try {
          const parsed: unknown = JSON.parse(line)
          if (isStepRecord(parsed)) records.push(parsed)
        } catch {
          // Unparseable lines are counted in `count` via the verification
          // walk and located by `brokenAt`; they contribute no record here.
        }
      }
    }
    return {
      taskId,
      // verification.count is the number of record LINES in the file, which
      // equals records.length on a clean journal and includes a torn final
      // line on a broken one.
      count: verification.count,
      verified: verification.ok,
      ...(verification.brokenAt !== undefined ? { brokenAt: verification.brokenAt } : {}),
      records: records.slice(-bounded)
    }
  }

  async verifyChain(taskId: string): Promise<{ ok: boolean; brokenAt?: number; count: number }> {
    const lines = await this.readLines(this.fileFor(taskId))
    let prevHash = ''
    for (let index = 0; index < lines.length; index += 1) {
      const brokenAt = index + 1
      let parsed: unknown
      try {
        parsed = JSON.parse(lines[index]!)
      } catch {
        const seqMatch = lines[index]!.match(/"seq"\s*:\s*(\d+)/)
        return { ok: false, brokenAt: seqMatch ? Number(seqMatch[1]) : brokenAt, count: lines.length }
      }
      if (!isStepRecord(parsed)) return { ok: false, brokenAt, count: lines.length }
      if (parsed.seq !== brokenAt || parsed.prevHash !== prevHash) {
        return { ok: false, brokenAt: parsed.seq, count: lines.length }
      }
      const { hash, ...withoutHash } = parsed
      if (hashFor(withoutHash) !== hash) {
        return { ok: false, brokenAt: parsed.seq, count: lines.length }
      }
      prevHash = parsed.hash
    }
    return { ok: true, count: lines.length }
  }

  /**
   * Drop completed/failed records that ended before `olderThanIso`
   * (started records are always kept), re-sequence and re-hash the
   * survivors from the genesis link, and rewrite the file atomically.
   * Returns how many records were removed.
   */
  async prune(taskId: string, olderThanIso: string): Promise<number> {
    const cutoff = Date.parse(olderThanIso)
    if (!Number.isFinite(cutoff)) {
      throw new StepJournalError(
        `Durable Step Journal: cannot prune before "${olderThanIso}" — not a parseable timestamp.`
      )
    }
    const file = this.fileFor(taskId)
    return this.enqueue(file, async () => {
      const records = await this.readRecords(taskId)
      const kept = records.filter((record) => {
        if (record.status !== 'completed' && record.status !== 'failed') return true
        const ended = Date.parse(record.endedAt ?? record.startedAt)
        return !(ended < cutoff)
      })
      const removed = records.length - kept.length
      if (removed === 0) return 0
      const rechained = this.rechain(kept)
      const content = rechained.length
        ? `${rechained.map((entry) => JSON.stringify(entry)).join('\n')}\n`
        : ''
      await atomicWriteFile(file, content)
      this.tails.set(file, { records: rechained, size: Buffer.byteLength(content, 'utf8') })
      return removed
    })
  }

  /**
   * Delete one task's journal (the task-deletion cleanup). Serialized with
   * this instance's appends; a concurrent append from another instance in
   * the same process could re-create the file after the unlink, so callers
   * delete only once the task's runs are stopped (the store's deleteTask is
   * called after the runtime stops the task).
   */
  async removeTask(taskId: string): Promise<boolean> {
    if (!String(taskId ?? '')) throw new StepJournalError('Durable Step Journal: a taskId is required.')
    const file = this.fileFor(taskId)
    return this.enqueue(file, async () => {
      try {
        await fs.rm(file, { force: true })
        this.tails.delete(file)
        return true
      } catch (error) {
        throw new StepJournalError(
          `Durable Step Journal: cannot remove "${file}": ${errorMessage(error)}`
        )
      }
    })
  }
}
