/**
 * FrameLedger — append-only, hash-chained JSONL ledger for captured frames.
 *
 * Privacy contract: an entry records that a frame existed and where it was
 * allowed to go, never what was on screen. Entries carry the sampled content
 * hash ({@link FrameDiffer.hashFrame}), dimensions, byte count, destination
 * (`'local-only'` or a provider ref such as `'openai:gpt-5'`), the capture
 * decision that produced them, and a `titlePresent` boolean — never image
 * bytes and never a window title (not even hashed).
 *
 * Each entry is `{seq, prev, at, ...input, hash}` where
 * `hash = sha256hex("${prev}|${seq}|${JSON.stringify({seq, prev, at, ...input})}")`
 * and `prev` is the previous entry's hash (`FRAME_LEDGER_GENESIS_HASH` for
 * seq 1) — the same scheme as `journal.ts`, so the two chains verify the
 * same way. `verify()` recomputes the whole chain and reports any tampering
 * (edited field, broken link, sequence gap) as `false`.
 *
 * Persistence goes through an injected {@link FrameLedgerSink} (structurally
 * identical to journal.ts `JournalSink`, so either sink implementation can be
 * reused); with no sink the ledger is purely in-memory.
 * {@link FileFrameLedgerSink} uses `node:fs/promises` via dynamic import so
 * importing this module touches no filesystem (lazy-root law).
 */
import { createHash } from 'node:crypto'
import { ProceedError, type ScreenFrame } from '@shared/proceeder/core'
import { FrameDiffer } from './frameDiffer'

export const FRAME_LEDGER_GENESIS_HASH = '0'.repeat(64)

/** Destination recorded when a frame must never leave the machine. */
export const LOCAL_ONLY_DESTINATION = 'local-only'

export interface FrameLedgerEntry {
  seq: number
  prev: string
  hash: string
  at: number
  /** Sampled sha256 of the frame (see FrameDiffer.hashFrame); '' for decision-only entries (nothing captured). */
  frameHash: string
  width: number
  height: number
  /** PNG byte length of the captured frame; 0 for decision-only entries. */
  bytes: number
  /** `'local-only'` or a provider ref (`<vendor>:<model>`). Never a secret. */
  destination: string
  /** Capture decision that produced this entry: `capture` | `exclude` | `block-sensitive`. */
  decision: string
  /** Whether a foreground title was present at capture time. The title itself is never stored. */
  titlePresent: boolean
  /** Opaque frame id (correlates with journal frame entries); optional for decision-only entries. */
  frameId?: string
  /** Number of masked rectangles applied to this frame; optional, coords are never stored. */
  maskCount?: number
}

export type FrameLedgerEntryInput = Omit<FrameLedgerEntry, 'seq' | 'prev' | 'hash' | 'at'>

export interface FrameLedgerSink {
  appendLine(line: string): Promise<void>
  readLines(): Promise<string[]>
}

export interface FrameLedgerOptions {
  sink?: FrameLedgerSink
  now?: () => number
}

export interface RecordFrameOptions {
  /** `'local-only'` (default) or a provider ref. */
  destination?: string
  /** Capture decision to record; defaults to `'capture'`. */
  decision?: string
  titlePresent?: boolean
  maskCount?: number
  /** Override the computed frame hash (defaults to FrameDiffer.hashFrame). */
  frameHash?: string
}

export function computeFrameLedgerHash(prev: string, seq: number, payloadJson: string): string {
  return createHash('sha256').update(`${prev}|${seq}|${payloadJson}`).digest('hex')
}

/** In-memory sink (tests, ephemeral runs). `lines` is exposed for inspection/tamper tests. */
export class MemoryFrameLedgerSink implements FrameLedgerSink {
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
export class FileFrameLedgerSink implements FrameLedgerSink {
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

function isFrameLedgerEntry(value: unknown): value is FrameLedgerEntry {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.seq === 'number' &&
    typeof v.prev === 'string' &&
    typeof v.hash === 'string' &&
    typeof v.at === 'number' &&
    typeof v.frameHash === 'string' &&
    typeof v.destination === 'string' &&
    typeof v.decision === 'string'
  )
}

/**
 * Normalize an append input into a fixed key order so the hash payload is
 * identical in memory and after a JSONL round-trip, regardless of the
 * caller's property order. Missing fields default fail-safe
 * (destination `local-only`, no title assumed present).
 */
function normalizeInput(input: FrameLedgerEntryInput): Omit<FrameLedgerEntry, 'seq' | 'prev' | 'hash' | 'at'> {
  const normalized: Omit<FrameLedgerEntry, 'seq' | 'prev' | 'hash' | 'at'> = {
    frameHash: input.frameHash ?? '',
    width: input.width ?? 0,
    height: input.height ?? 0,
    bytes: input.bytes ?? 0,
    destination: input.destination ?? LOCAL_ONLY_DESTINATION,
    decision: input.decision ?? 'capture',
    titlePresent: input.titlePresent ?? false,
    ...(input.frameId !== undefined ? { frameId: input.frameId } : {}),
    ...(input.maskCount !== undefined ? { maskCount: input.maskCount } : {})
  }
  return normalized
}

export class FrameLedger {
  private entriesInternal: FrameLedgerEntry[] = []
  private readonly sink?: FrameLedgerSink
  private readonly nowFn: () => number
  private loaded = false
  /** Serializes load/append against the sink: a reload must never replace
   * entries a concurrent append already added (that forks the sequence). */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(arg?: FrameLedgerSink | FrameLedgerOptions) {
    if (arg && 'appendLine' in arg && 'readLines' in arg) {
      this.sink = arg as FrameLedgerSink
      this.nowFn = () => Date.now()
    } else {
      this.sink = (arg as FrameLedgerOptions | undefined)?.sink
      this.nowFn = (arg as FrameLedgerOptions | undefined)?.now ?? (() => Date.now())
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

  entries(): FrameLedgerEntry[] {
    return this.entriesInternal.map((e) => ({ ...e }))
  }

  /**
   * (Re)load entries from the sink. Hash mismatches are preserved so that
   * `verify()` can report tampering; malformed lines throw a typed error.
   */
  async load(): Promise<FrameLedgerEntry[]> {
    return this.enqueue(() => this.loadNow())
  }

  private async loadNow(): Promise<FrameLedgerEntry[]> {
    if (!this.sink) {
      this.loaded = true
      return this.entries()
    }
    const lines = await this.sink.readLines()
    const parsed: FrameLedgerEntry[] = []
    for (const line of lines) {
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        throw new ProceedError('frame-ledger', `Malformed frame ledger line: ${line.slice(0, 120)}`)
      }
      if (!isFrameLedgerEntry(value)) {
        throw new ProceedError('frame-ledger', `Frame ledger line is not a valid entry: ${line.slice(0, 120)}`)
      }
      parsed.push(value)
    }
    this.entriesInternal = parsed
    this.loaded = true
    return this.entries()
  }

  async append(input: FrameLedgerEntryInput): Promise<FrameLedgerEntry> {
    return this.enqueue(async () => {
      if (this.sink && !this.loaded) await this.loadNow()
      const last = this.entriesInternal[this.entriesInternal.length - 1]
      const seq = last ? last.seq + 1 : 1
      const prev = last ? last.hash : FRAME_LEDGER_GENESIS_HASH
      const at = this.nowFn()
      const payload = { seq, prev, at, ...normalizeInput(input) }
      const hash = computeFrameLedgerHash(prev, seq, JSON.stringify(payload))
      const entry: FrameLedgerEntry = { ...payload, hash }
      /* Persist first, remember second: an entry that failed to reach the
         sink must not advance the in-memory chain, or every later append
         links to a hash the file never contains (a permanent sequence gap). */
      if (this.sink) await this.sink.appendLine(JSON.stringify(entry))
      this.entriesInternal.push(entry)
      return { ...entry }
    })
  }

  /**
   * Hash a captured frame (sampled-block hash via {@link FrameDiffer.hashFrame},
   * recomputed from the PNG — a stored `frame.hash` is never trusted) and
   * append its ledger entry. No image bytes and no title are written.
   */
  async recordFrame(frame: ScreenFrame, opts?: RecordFrameOptions): Promise<FrameLedgerEntry> {
    return this.append({
      frameHash: opts?.frameHash ?? FrameDiffer.hashFrame(frame.png, frame.width, frame.height),
      width: frame.width,
      height: frame.height,
      bytes: frame.png.byteLength,
      destination: opts?.destination ?? LOCAL_ONLY_DESTINATION,
      decision: opts?.decision ?? 'capture',
      titlePresent: opts?.titlePresent ?? false,
      frameId: frame.id,
      ...(opts?.maskCount !== undefined ? { maskCount: opts.maskCount } : {})
    })
  }

  /** Recompute the hash chain in memory. Returns false on any tampering/gap. */
  verify(): boolean {
    let prev = FRAME_LEDGER_GENESIS_HASH
    let expectedSeq = 1
    for (const entry of this.entriesInternal) {
      if (entry.prev !== prev) return false
      if (entry.seq !== expectedSeq) return false
      const { hash, ...rest } = entry
      if (computeFrameLedgerHash(entry.prev, entry.seq, JSON.stringify(rest)) !== hash) return false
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

/** Free-function form of {@link FrameLedger.recordFrame} for callers holding a ledger value. */
export async function recordFrame(
  ledger: FrameLedger,
  frame: ScreenFrame,
  opts?: RecordFrameOptions
): Promise<FrameLedgerEntry> {
  return ledger.recordFrame(frame, opts)
}
