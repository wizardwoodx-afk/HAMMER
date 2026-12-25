/**
 * ProceedJournal — append-only, hash-chained JSONL journal.
 *
 * Each entry is `{seq, prev, at, ...input, hash}` where
 * `hash = sha256hex("${prev}|${seq}|${JSON.stringify({seq, prev, at, ...input})}")`
 * and `prev` is the previous entry's hash (`JOURNAL_GENESIS_HASH` for seq 1).
 * `verify()` recomputes the whole chain and reports any tampering (edited
 * field, broken link, sequence gap) as `false`.
 *
 * Persistence goes through an injected {@link JournalSink}; when no sink is
 * given the journal is purely in-memory. {@link FileJournalSink} uses
 * `node:fs/promises` via dynamic import so importing this module touches no
 * filesystem (lazy-root law).
 *
 * Secrets are never written by the engine: callers pass text through
 * {@link redactSecrets} first.
 */
import { createHash } from 'node:crypto'
import { ProceedError, type ConfirmKind, type ProceedCommand, type ProceedMode } from '@shared/proceeder/core'

export const JOURNAL_GENESIS_HASH = '0'.repeat(64)

export interface JournalEntry {
  seq: number
  prev: string
  hash: string
  at: number
  kind: string
  task?: string
  mode?: ProceedMode
  planner?: string
  index?: number
  label?: string
  outcome?: string
  detail?: string
  raw?: string
  command?: ProceedCommand | null
  capability?: string
  confirmKind?: ConfirmKind
  summary?: string
  approved?: boolean
  ok?: boolean
  error?: string
  frameId?: string
  sent?: boolean
  framesSent?: number
  framesSkipped?: number
  data?: Record<string, unknown>
}

export type JournalEntryInput = Omit<JournalEntry, 'seq' | 'prev' | 'hash' | 'at'>

export interface JournalSink {
  appendLine(line: string): Promise<void>
  readLines(): Promise<string[]>
}

export interface ProceedJournalOptions {
  sink?: JournalSink
  now?: () => number
}

export function computeJournalHash(prev: string, seq: number, payloadJson: string): string {
  return createHash('sha256').update(`${prev}|${seq}|${payloadJson}`).digest('hex')
}

/**
 * Replace secret-looking material with `***`:
 * - `Bearer <token>` headers
 * - `key=value` / `key: value` assignments for password/passcode/api-key/
 *   secret/token/otp-style keys (the whole match becomes `***`)
 * - `sk-...` API tokens
 * - JWT-shaped tokens (`eyJ...`)
 * - credit-card-shaped digit runs (13–19 digits, optional separators)
 * - long token runs (>= 32 chars of `[A-Za-z0-9_-]`)
 */
export function redactSecrets(text: string): string {
  if (!text) return text
  let out = text
  out = out.replace(/\bBearer\s+\S+/gi, '***')
  out = out.replace(
    /\b(?:password|passwd|passcode|pwd|api[_-]?key|apikey|client[_-]?secret|secret|access[_-]?token|auth[_-]?token|token|otp)\s*(?:[:=]|\bis\b)\s*(?:"[^"]*"|'[^']*'|\S+)/gi,
    '***',
  )
  out = out.replace(/\bsk-[A-Za-z0-9_-]{4,}\b/g, '***')
  out = out.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '***')
  out = out.replace(/\b(?:\d[ -]?){13,19}\b/g, '***')
  out = out.replace(/\b[A-Za-z0-9_-]{32,}\b/g, '***')
  return out
}

/** In-memory sink (tests, ephemeral runs). `lines` is exposed for inspection/tamper tests. */
export class MemoryJournalSink implements JournalSink {
  readonly lines: string[] = []

  appendLine(line: string): Promise<void> {
    this.lines.push(line)
    return Promise.resolve()
  }

  readLines(): Promise<string[]> {
    return Promise.resolve([...this.lines])
  }
}

/** Append-only JSONL file sink. The filesystem is only touched inside methods. */
export class FileJournalSink implements JournalSink {
  constructor(readonly path: string) {}

  private async fsPromises(): Promise<typeof import('node:fs/promises')> {
    return import('node:fs/promises')
  }

  async appendLine(line: string): Promise<void> {
    const fs = await this.fsPromises()
    const pathMod = await import('node:path')
    const dir = pathMod.dirname(this.path)
    if (dir && dir !== '.') await fs.mkdir(dir, { recursive: true })
    await fs.appendFile(this.path, line.endsWith('\n') ? line : `${line}\n`, 'utf8')
  }

  async readLines(): Promise<string[]> {
    const fs = await this.fsPromises()
    try {
      const content = await fs.readFile(this.path, 'utf8')
      return content.split(/\r?\n/).filter((l) => l.trim().length > 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return []
      throw error
    }
  }
}

function isJournalEntry(value: unknown): value is JournalEntry {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.seq === 'number' &&
    typeof v.prev === 'string' &&
    typeof v.hash === 'string' &&
    typeof v.at === 'number' &&
    typeof v.kind === 'string'
  )
}

export class ProceedJournal {
  private entriesInternal: JournalEntry[] = []
  private readonly sink?: JournalSink
  private readonly nowFn: () => number
  private loaded = false
  /** Serializes load/append against the sink: a reload must never replace
   * entries a concurrent append already added (that forks the sequence). */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(arg?: JournalSink | ProceedJournalOptions) {
    if (arg && 'appendLine' in arg && 'readLines' in arg) {
      this.sink = arg as JournalSink
      this.nowFn = () => Date.now()
    } else {
      this.sink = (arg as ProceedJournalOptions | undefined)?.sink
      this.nowFn = (arg as ProceedJournalOptions | undefined)?.now ?? (() => Date.now())
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation)
    this.queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  get length(): number {
    return this.entriesInternal.length
  }

  entries(): JournalEntry[] {
    return this.entriesInternal.map((e) => ({ ...e }))
  }

  /**
   * (Re)load entries from the sink. Hash mismatches are preserved so that
   * `verify()` can report tampering; malformed lines throw a typed error.
   */
  async load(): Promise<JournalEntry[]> {
    return this.enqueue(() => this.loadNow())
  }

  private async loadNow(): Promise<JournalEntry[]> {
    if (!this.sink) {
      this.loaded = true
      return this.entries()
    }
    const lines = await this.sink.readLines()
    const parsed: JournalEntry[] = []
    for (const line of lines) {
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        throw new ProceedError('journal', `Malformed journal line: ${line.slice(0, 120)}`)
      }
      if (!isJournalEntry(value)) {
        throw new ProceedError('journal', `Journal line is not a valid entry: ${line.slice(0, 120)}`)
      }
      parsed.push(value)
    }
    this.entriesInternal = parsed
    this.loaded = true
    return this.entries()
  }

  async append(input: JournalEntryInput): Promise<JournalEntry> {
    return this.enqueue(async () => {
      if (this.sink && !this.loaded) await this.loadNow()
      const last = this.entriesInternal[this.entriesInternal.length - 1]
      const seq = last ? last.seq + 1 : 1
      const prev = last ? last.hash : JOURNAL_GENESIS_HASH
      const at = this.nowFn()
      const payload = { seq, prev, at, ...input }
      const hash = computeJournalHash(prev, seq, JSON.stringify(payload))
      const entry: JournalEntry = { ...payload, hash }
      /* Persist first, remember second: an entry that failed to reach the
         sink must not advance the in-memory chain, or every later append
         links to a hash the file never contains (a permanent sequence gap). */
      if (this.sink) await this.sink.appendLine(JSON.stringify(entry))
      this.entriesInternal.push(entry)
      return { ...entry }
    })
  }

  /** Recompute the hash chain in memory. Returns false on any tampering/gap. */
  verify(): boolean {
    let prev = JOURNAL_GENESIS_HASH
    let expectedSeq = 1
    for (const entry of this.entriesInternal) {
      if (entry.prev !== prev) return false
      if (entry.seq !== expectedSeq) return false
      const { hash, ...rest } = entry
      if (computeJournalHash(entry.prev, entry.seq, JSON.stringify(rest)) !== hash) return false
      prev = entry.hash
      expectedSeq++
    }
    return true
  }

  /** Load from the sink (if any) and verify the on-disk chain. */
  async verifyFromSink(): Promise<boolean> {
    if (!this.sink) return this.verify()
    try {
      await this.load()
    } catch {
      return false
    }
    return this.verify()
  }
}
