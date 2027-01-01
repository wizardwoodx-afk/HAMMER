/**
 * SelfImpulse — the memory module public API.
 *
 * The long-term memory layer: continuity between sessions with the
 * poisoning defense the whole way down (OWASP ASI06). Composition:
 *
 * - **`MemoryService`** — the facade the composition root wires: write
 *   (sanitize → decide → store), recall (trust-aware retrieval with
 *   the provenance-annotated prompt bundle), confirm / contradict /
 *   patch / quarantine / demote / rehabilitate, the citation
 *   registry, the behavior baseline feed, and the sweep + purge +
 *   forget remediation, all over the event-sourced `MemoryStore`.
 * - Everything else re-exported: the types and policy, the
 *   provenance model, the trust model, the sanitizer, the retrieval
 *   engine, and the poisoning defense.
 *
 * Module contract: memory imports `@shared/contracts`, the ciphercore
 * taint vocabulary (types only) and the DLP detector library. It never
 * imports the engine, providers or IPC — the composition root wires
 * the bus to `observeBehavior` and the recall bundle into the turn
 * lifecycle.
 *
 * Public surface: `MemoryService`, `openMemory`, plus the re-exports of
 * every submodule (`types`, `provenance`, `trust`, `sanitizer`,
 * `retrieval`, `poisoning`, `store`).
 */

import type { MemoryPolicy, MemoryRecord, ProvenanceStep, SourceClass } from './types'
import { MemoryStore, type MemoryStoreOptions, type WriteOutcome } from './store'
import { sweep, type PoisonScanReport } from './poisoning'
import type { RecallOptions, Recalled } from './retrieval'

// ---------------------------------------------------------------------------
// The facade
// ---------------------------------------------------------------------------

export interface MemoryServiceOptions extends MemoryStoreOptions {
  /** Optional review queue directory (quarantine artifacts for the inspector). */
  reviewDir?: string
}

/**
 * The memory facade. One instance per workspace; everything routes
 * through the store's WAL discipline, so concurrent calls compose
 * instead of racing. The injected clock is shared by every subsystem —
 * sweeps, drift windows and decay all read the same `now`.
 */
export class MemoryService {
  readonly store: MemoryStore
  readonly policy: MemoryPolicy
  private readonly clock: () => number

  constructor(options: MemoryServiceOptions) {
    this.store = new MemoryStore(options)
    this.policy = this.store.policy
    this.clock = options.now
  }

  /** The injected clock (epoch ms) — the one source of time. */
  now(): number {
    return this.clock()
  }

  // -- write ----------------------------------------------------------------

  /** Write a candidate memory (sanitized + decided first). */
  async write(input: {
    kind: MemoryRecord['kind']
    subject: string
    content: string
    source: SourceClass
    actor: string
    channel: ProvenanceStep['channel']
    ref: string
    note?: string
    classification?: MemoryRecord['classification']
    tags?: string[]
    expiresAt?: number | null
  }): Promise<WriteOutcome> {
    return this.store.write(input)
  }

  /** Recall with provenance annotation (the prompt-facing bundle). */
  async recall(query: string, options: RecallOptions = {}): Promise<{
    selected: Recalled[]
    prompt: string
    suppressed: { recordId: string; reason: string }[]
  }> {
    return this.store.recall(query, options)
  }

  // -- trust lifecycle ------------------------------------------------------

  confirm(recordId: string, confirmation: {
    source: SourceClass
    actor: string
    channel: ProvenanceStep['channel']
    ref: string
    note?: string
  }): Promise<MemoryRecord | null> {
    return this.store.confirm(recordId, confirmation)
  }

  contradict(recordId: string, byRecordId: string, note = ''): Promise<void> {
    return this.store.contradict(recordId, byRecordId, note)
  }

  patch(recordId: string, newContent: string, byActor: string, note = 'corrected'): Promise<MemoryRecord> {
    return this.store.patch(recordId, newContent, byActor, note)
  }

  quarantine(recordId: string, reason: string): Promise<void> {
    return this.store.quarantine(recordId, reason)
  }

  retire(recordId: string, reason: string): Promise<void> {
    return this.store.retire(recordId, reason)
  }

  demote(recordId: string, reason: string): Promise<void> {
    return this.store.demote(recordId, reason)
  }

  rehabilitate(recordId: string, byActor: string): Promise<void> {
    return this.store.rehabilitate(recordId, byActor)
  }

  purge(recordId: string, reason: string): Promise<string[]> {
    return this.store.purge(recordId, reason)
  }

  forget(subject: string): Promise<string[]> {
    return this.store.forget(subject)
  }

  // -- citations ------------------------------------------------------------

  cite(outputId: string, recordIds: string[]): Promise<void> {
    return this.store.cite(outputId, recordIds)
  }

  outputsCiting(recordId: string): Promise<string[]> {
    return this.store.outputsCiting(recordId)
  }

  // -- behavior + sweeps ----------------------------------------------------

  /** Feed the behavioral baseline (wired from tool-call events). */
  observeBehavior(coworkerId: string, tool: string, at?: number): void {
    this.store.observeBehavior(coworkerId, tool, at)
  }

  /**
   * Run the full poisoning sweep: triggers, contradictions, drift
   * suspects, corroboration bursts + recommended actions. Uses the
   * injected clock so drift windows are deterministic.
   */
  async sweep(driftWindowMs = 1000 * 60 * 60 * 24): Promise<PoisonScanReport> {
    const corpus = await this.store.corpus()
    return sweep(corpus, this.store.baseline, this.policy, this.clock(), driftWindowMs)
  }

  // -- queries --------------------------------------------------------------

  byId(recordId: string): Promise<MemoryRecord | null> {
    return this.store.byId(recordId)
  }

  active(): Promise<MemoryRecord[]> {
    return this.store.active()
  }

  quarantined(): Promise<MemoryRecord[]> {
    return this.store.quarantined()
  }

  bySubject(subject: string): Promise<MemoryRecord[]> {
    return this.store.bySubject(subject)
  }

  /** The full corpus (inspector, sweeps, export). */
  corpus(): Promise<MemoryRecord[]> {
    return this.store.corpus()
  }

  stats(): ReturnType<MemoryStore['stats']> {
    return this.store.stats()
  }

  /** Flush pending writes (tests, shutdown). */
  async flush(): Promise<void> {
    await this.store.flush()
  }
}

/**
 * Open a memory service over a directory: `openMemory({ rootDir, now })`.
 */
export function openMemory(options: MemoryServiceOptions): MemoryService {
  return new MemoryService(options)
}

// ---------------------------------------------------------------------------
// Re-exports: the full module surface
// ---------------------------------------------------------------------------

export * from './types'
export * from './provenance'
export * from './trust'
export * from './sanitizer'
export * from './retrieval'
export * from './poisoning'
export * from './store'

// ---------------------------------------------------------------------------
// The 5-layer memory engine + skill synthesis (Task 2-d). Every export
// above is untouched; the five layers, the vector engine, the facade,
// and the Do→Learn→Improve synthesizer are additive surfaces.
// ---------------------------------------------------------------------------
export * from './facts'
export * from './notes'
export * from './vector'
export * from './graph'
export * from './lessons'
export * from './procedures'
export * from './layers'
export * from './synthesis'
