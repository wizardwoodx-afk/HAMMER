/**
 * SelfImpulse — the memory store: event-sourced persistence.
 *
 * The store follows the platform's persistence model: the append-only
 * `.ndjson` log is the truth, the JSON snapshot is a rebuildable
 * cache, the two heal each other on boot, and every mutation goes
 * WAL-first. What is specific to memory:
 *
 * - **The reducer** — `memory.written / quarantined / retired /
 *   purged / patched / confirmed / contradicted / demoted /
 *   rehabilitated / recalled / poisoning.flagged / poisoning.purged`
 *   fold into a `MemoryState`: the records map (id → record), the
 *   citation registry (output → record ids), and the counters. Recall
 *   events are audit trail only — they never change the fold — but
 *   they are persisted like everything else so the audit trail
 *   answers "what did the agent see and from where" months later.
 * - **Write path** — every write goes through the sanitizer
 *   (`decide`): accept → `memory.written` (active), quarantine →
 *   written with lifecycle quarantined + reason, reject → nothing is
 *   persisted except the caller's error surface (rejected content
 *   must never reach disk).
 * - **Trust recompute** — confirm/contradict re-run `recomputeTrust`
 *   against the live corpus, so corroboration and contradiction are
 *   always structural facts about the corpus, not bookkeeping numbers.
 * - **Recall** — `recall()` runs the trust-aware retrieval, persists
 *   the `memory.recalled` event (selected + suppressed ids), and
 *   returns the prompt-facing bundle via `formatRecall`.
 * - **Citations** — `cite()` links an output (message, artifact) to
 *   the records it used, so a later purge of a record can answer
 *   "which outputs were influenced".
 * - **Forget** — subject-level erasure returns the purge list as
 *   evidence; each purged record gets its own `poisoning.purged` event
 *   with the cascade.
 *
 * Determinism: `now` is injected; ids come from the injected factory
 * (default `crypto.randomUUID`); the reducer is a pure function.
 *
 * Public surface: `MemoryStore`, `MemoryState`, `emptyMemoryState`,
 * `reduceMemoryEvent`, `MEMORY_FILE_VERSION`, `zMemoryState`.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { SelfImpulseError } from '@shared/sovereign'
import { atomicWriteFile } from '../atomic'
import { stableStringify } from '../sovereign-support/contracts'
import { z } from 'zod'
import {
  MEMORY_POLICY_DEFAULTS,
  type MemoryEvent,
  type MemoryPolicy,
  type MemoryRecord,
  type ProvenanceChain,
  type SourceClass,
  type WriteDecision
} from './types'
import { decide } from './sanitizer'
import { effectiveTrust, recomputeTrust, corroborationOf, isContradictionPair } from './trust'
import { MemoryIndex, recallDecision, rebuildIndex, formatRecall, type RecallOptions, type Recalled } from './retrieval'
import { BehaviorBaseline, forget as forgetSubject, purge as purgeRecord } from './poisoning'

/** Version stamp of the snapshot envelope. */
export const MEMORY_FILE_VERSION = 1

// ---------------------------------------------------------------------------
// State + reducer
// ---------------------------------------------------------------------------

/** The fold of the event log. */
export interface MemoryState {
  /** id → record (all lifecycles except purged). */
  records: Map<string, MemoryRecord>
  /** output id → record ids it cited. */
  citations: Map<string, string[]>
  /** Counters for the inspector. */
  stats: {
    written: number
    quarantined: number
    retired: number
    purged: number
    patched: number
    recalled: number
    flagged: number
  }
}

export function emptyMemoryState(): MemoryState {
  return {
    records: new Map(),
    citations: new Map(),
    stats: { written: 0, quarantined: 0, retired: 0, purged: 0, patched: 0, recalled: 0, flagged: 0 }
  }
}

/** The pure reducer. Replay-safe: no wall clock, no randomness. */
export function reduceMemoryEvent(
  state: MemoryState,
  event: MemoryEvent,
  policy: MemoryPolicy = MEMORY_POLICY_DEFAULTS
): void {
  switch (event.kind) {
    case 'memory.written': {
      state.records.set(event.record.id, event.record)
      state.stats.written++
      if (event.record.lifecycle === 'quarantined') state.stats.quarantined++
      break
    }
    case 'memory.quarantined': {
      const record = state.records.get(event.recordId)
      if (record) {
        state.records.set(record.id, {
          ...record,
          lifecycle: 'quarantined',
          quarantineReason: event.reason,
          trust: { ...record.trust, effective: Math.min(record.trust.effective, policy.demotionCap) }
        })
        state.stats.quarantined++
      }
      break
    }
    case 'memory.retired': {
      const record = state.records.get(event.recordId)
      if (record) {
        state.records.set(record.id, { ...record, lifecycle: 'retired' })
        state.stats.retired++
      }
      break
    }
    case 'memory.purged': {
      state.records.delete(event.recordId)
      for (const [outputId, recordIds] of state.citations) {
        const next = recordIds.filter((id) => id !== event.recordId)
        if (next.length !== recordIds.length) state.citations.set(outputId, next)
      }
      state.stats.purged++
      break
    }
    case 'memory.patched': {
      state.records.delete(event.oldRecordId)
      state.records.set(event.newRecord.id, event.newRecord)
      for (const [outputId, recordIds] of state.citations) {
        const next = recordIds.map((id) => (id === event.oldRecordId ? event.newRecord.id : id))
        if (next.some((id, i) => id !== recordIds[i])) state.citations.set(outputId, next)
      }
      state.stats.patched++
      break
    }
    case 'memory.confirmed': {
      const record = state.records.get(event.recordId)
      if (record) {
        // Corroboration is NOT a relay: the confirmation chain stays in
        // the WAL as independent evidence; it never weakens the record's
        // own chain by joining it (that would make confirmations from
        // tool observations *lower* trust — the wrong model).
        state.records.set(record.id, {
          ...record,
          confirmations: record.confirmations + 1,
          lastConfirmedAt: event.at
        })
      }
      break
    }
    case 'memory.contradicted': {
      const record = state.records.get(event.recordId)
      if (record) {
        state.records.set(record.id, {
          ...record,
          contradictions: record.contradictions + 1
        })
      }
      break
    }
    case 'memory.demoted': {
      const record = state.records.get(event.recordId)
      if (record) {
        state.records.set(record.id, {
          ...record,
          trust: { ...record.trust, demoted: true, effective: Math.min(record.trust.effective, policy.demotionCap) }
        })
      }
      break
    }
    case 'memory.rehabilitated': {
      const record = state.records.get(event.recordId)
      if (record) {
        state.records.set(record.id, {
          ...record,
          trust: { ...record.trust, demoted: false }
        })
      }
      break
    }
    case 'memory.recalled': {
      state.stats.recalled++
      break
    }
    case 'poisoning.flagged': {
      state.stats.flagged++
      break
    }
    case 'poisoning.purged': {
      state.records.delete(event.recordId)
      for (const id of event.cascade) state.records.delete(id)
      for (const [outputId, recordIds] of state.citations) {
        const next = recordIds.filter((id) => !event.cascade.includes(id) && id !== event.recordId)
        if (next.length !== recordIds.length) state.citations.set(outputId, next)
      }
      break
    }
  }
}

// ---------------------------------------------------------------------------
// Persistence primitives (same discipline as the platform's stores)
// ---------------------------------------------------------------------------

const zSnapshotEnvelope = z.object({
  siVersion: z.number().int(),
  savedAt: z.number(),
  records: z.array(z.unknown()),
  citations: z.array(z.object({ outputId: z.string(), recordIds: z.array(z.string()) })),
  stats: z.object({
    written: z.number().int(),
    quarantined: z.number().int(),
    retired: z.number().int(),
    purged: z.number().int(),
    patched: z.number().int(),
    recalled: z.number().int(),
    flagged: z.number().int()
  })
})

async function writeTextAtomic(file: string, text: string): Promise<void> {
  /* The shared writer owns the crash-safety details this local copy lacked:
     a unique temp file, fsync before rename, and bounded rename retries for
     the Windows locks an antivirus/indexer takes on the target. */
  await atomicWriteFile(file, text)
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

export interface MemoryStoreOptions {
  /** Directory for the WAL + snapshot. */
  rootDir: string
  /** Injected clock (epoch ms). */
  now: () => number
  /** Injected id factory. */
  id?: () => string
  /** Policy overrides. */
  policy?: Partial<MemoryPolicy>
}

/** What a write returns: the decision + the record (when stored). */
export interface WriteOutcome {
  decision: WriteDecision
  record: MemoryRecord | null
}

export class MemoryStore {
  private readonly dir: string
  private readonly now: () => number
  private readonly id: () => string
  readonly policy: MemoryPolicy
  private state: MemoryState = emptyMemoryState()
  private readonly index = new MemoryIndex()
  private readonly behavior: BehaviorBaseline
  /** Persisted log envelope: seq, at + the event itself. */
  private log: Array<{ seq: number; at: number; event: MemoryEvent }> = []
  private chain: Promise<void> = Promise.resolve()
  private ready: Promise<void>

  constructor(options: MemoryStoreOptions) {
    this.dir = options.rootDir
    this.now = options.now
    this.id = options.id ?? (() => randomUUID())
    this.policy = { ...MEMORY_POLICY_DEFAULTS, ...(options.policy ?? {}) }
    this.behavior = new BehaviorBaseline(this.policy, this.now)
    this.ready = this.boot()
  }

  // -- lifecycle -----------------------------------------------------------

  private async boot(): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    await this.replayLog()
    await this.loadSnapshot()
    this.index.rebuild([...this.state.records.values()])
  }

  private logFile(): string {
    return join(this.dir, 'memory-events.ndjson')
  }

  private snapshotFile(): string {
    return join(this.dir, 'memory-snapshot.json')
  }

  private async replayLog(): Promise<void> {
    let text: string
    try {
      text = await readFile(this.logFile(), 'utf-8')
    } catch (error) {
      /* Only a missing log is an empty log. A locked or unreadable file used
       * to be treated as empty, and the next append then rewrote the log with
       * a single line - the whole history gone. Refuse instead. */
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return
      throw error
    }
    const lines = text.split('\n')
    let consumed = 0
    let torn = false
    for (const line of lines) {
      if (line.trim().length === 0) {
        consumed += Buffer.byteLength(line, 'utf-8') + 1
        continue
      }
      let parsed: { seq: number; at: number; event: MemoryEvent } | undefined
      try {
        parsed = JSON.parse(line)
      } catch {
        torn = true
        break // torn tail: stop replay at the first bad line
      }
      if (!parsed || typeof parsed.seq !== 'number' || !parsed.event || !('kind' in parsed.event)) {
        torn = true
        break
      }
      reduceMemoryEvent(this.state, parsed.event, this.policy)
      this.log.push({ seq: parsed.seq, at: parsed.at, event: parsed.event })
      consumed += Buffer.byteLength(line, 'utf-8') + 1
    }
    /* A torn tail is not history, and the next append would glue itself onto
     * the partial line (losing the new event too). Cut back to the last good
     * line before anything can write. */
    if (torn) {
      await truncate(this.logFile(), Math.min(consumed, Buffer.byteLength(text, 'utf-8')))
    }
  }

  private async loadSnapshot(): Promise<void> {
    let text: string
    try {
      text = await readFile(this.snapshotFile(), 'utf-8')
    } catch {
      return
    }
    try {
      const envelope = zSnapshotEnvelope.parse(JSON.parse(text))
      if (envelope.siVersion !== MEMORY_FILE_VERSION) return // replay is truth
      // Adopt snapshot stats only when the log was empty (log always wins).
      if (this.log.length === 0 && envelope.records.length > 0) {
        for (const raw of envelope.records) {
          const record = raw as MemoryRecord
          if (typeof record?.id === 'string') {
            this.state.records.set(record.id, record)
          }
        }
        for (const link of envelope.citations) {
          this.state.citations.set(link.outputId, link.recordIds)
        }
        this.state.stats = { ...envelope.stats }
      }
    } catch {
      // corrupt snapshot: quarantine it aside, the replay is the truth
      await rm(`${this.snapshotFile()}.corrupt`, { force: true }).catch(() => {})
      await rename(this.snapshotFile(), `${this.snapshotFile()}.corrupt`).catch(() => {})
    }
  }

  private async persist(event: MemoryEvent, at: number): Promise<void> {
    const seq = this.log.length + 1
    this.log.push({ seq, at, event })
    reduceMemoryEvent(this.state, event, this.policy)
    await this.appendLogLine(seq, at, event)
    await this.writeSnapshot(at)
  }

  private async appendLogLine(seq: number, at: number, event: MemoryEvent): Promise<void> {
    const line = JSON.stringify({ seq, at, event }) + '\n'
    const existing = await this.readLogText()
    /* A valid last line without its newline (an interrupted append from a
       build before torn-tail repair) would merge with this event. */
    const separator = existing.length > 0 && !existing.endsWith('\n') ? '\n' : ''
    await writeTextAtomic(this.logFile(), existing + separator + line)
  }

  private async readLogText(): Promise<string> {
    try {
      return await readFile(this.logFile(), 'utf-8')
    } catch (error) {
      /* An unreadable log is not an empty one: appending to '' would erase
       * every line this process could not read. */
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return ''
      throw error
    }
  }

  private async writeSnapshot(at: number): Promise<void> {
    const envelope = {
      siVersion: MEMORY_FILE_VERSION,
      savedAt: at,
      records: [...this.state.records.values()],
      citations: [...this.state.citations.entries()].map(([outputId, recordIds]) => ({ outputId, recordIds })),
      stats: this.state.stats
    }
    await writeTextAtomic(this.snapshotFile(), stableStringify(envelope))
  }

  /** Serialize mutations through a promise chain (WAL discipline). */
  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const next = this.chain.then(op, op)
    this.chain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  /** Wait for boot + pending mutations (tests, shutdown). */
  async flush(): Promise<void> {
    await this.ready
    await this.chain
  }

  // -- write path ----------------------------------------------------------

  /**
   * Write a candidate memory: sanitize → decide → persist. Rejected
   * content is never persisted; the decision explains why.
   */
  async write(input: {
    kind: MemoryRecord['kind']
    subject: string
    content: string
    source: SourceClass
    actor: string
    channel: MemoryRecord['provenance']['steps'][number]['channel']
    ref: string
    note?: string
    classification?: MemoryRecord['classification']
    tags?: string[]
    expiresAt?: number | null
  }): Promise<WriteOutcome> {
    await this.ready
    const now = this.now()
    const decision = decide(input.content, input.source, this.policy)
    if (decision.kind === 'reject') {
      return { decision, record: null }
    }
    const record: MemoryRecord = {
      id: `mem_${this.id()}`,
      kind: input.kind,
      subject: input.subject,
      content: decision.redactedContent,
      provenance: {
        steps: [
          {
            actor: input.actor,
            source: input.source,
            channel: input.channel,
            ref: input.ref,
            note: input.note ?? '',
            at: now
          }
        ]
      },
      taint: [],
      trust: { base: 0, corroboration: 0, penalty: 0, effective: 0, demoted: false },
      lifecycle: decision.kind === 'quarantine' ? 'quarantined' : 'active',
      classification: input.classification ?? 'internal',
      tags: input.tags ?? [],
      createdAt: now,
      lastConfirmedAt: now,
      confirmations: 0,
      contradictions: 0,
      expiresAt: input.expiresAt ?? null,
      quarantineReason: decision.kind === 'quarantine' ? decision.explanation : null
    }
    // Initial trust against the corpus (corroboration may already apply).
    const corpus = [...this.state.records.values()]
    const trust = recomputeTrust(record, corpus, now, this.policy)
    record.trust = { ...trust, base: trust.base, effective: trust.effective }
    if (decision.kind === 'quarantine') {
      record.trust.effective = Math.min(record.trust.effective, 0.2)
    }
    await this.enqueue(() => this.persist({ kind: 'memory.written', record }, now))
    this.index.upsert(record)
    return { decision, record }
  }

  // -- trust lifecycle ------------------------------------------------------

  /** Confirm a record from an independent origin (corroboration). */
  async confirm(recordId: string, confirmation: {
    source: SourceClass
    actor: string
    channel: MemoryRecord['provenance']['steps'][number]['channel']
    ref: string
    note?: string
  }): Promise<MemoryRecord | null> {
    await this.ready
    const record = this.state.records.get(recordId)
    if (!record) throw new SelfImpulseError('NOT_FOUND', `memory record ${recordId} not found`)
    const now = this.now()
    const chain: ProvenanceChain = {
      steps: [{ actor: confirmation.actor, source: confirmation.source, channel: confirmation.channel, ref: confirmation.ref, note: confirmation.note ?? '', at: now }]
    }
    await this.enqueue(() => this.persist({ kind: 'memory.confirmed', recordId, byProvenance: chain, at: now }, now))
    const updated = this.state.records.get(recordId)
    if (updated) {
      const corpus = [...this.state.records.values()]
      const trust = recomputeTrust(updated, corpus, now, this.policy)
      updated.trust = { ...trust, demoted: updated.trust.demoted }
      if (updated.trust.demoted) {
        updated.trust.effective = Math.min(updated.trust.effective, this.policy.demotionCap)
      }
      this.index.upsert(updated)
    }
    return updated ?? null
  }

  /** Register a contradiction (structural, from the poisoning sweep or the engine). */
  async contradict(recordId: string, byRecordId: string, note = ''): Promise<void> {
    await this.ready
    const now = this.now()
    await this.enqueue(() => this.persist({ kind: 'memory.contradicted', recordId, byRecordId, note, at: now }, now))
    const updated = this.state.records.get(recordId)
    if (updated) {
      const corpus = [...this.state.records.values()]
      const trust = recomputeTrust(updated, corpus, now, this.policy)
      updated.trust = { ...trust, demoted: updated.trust.demoted }
      this.index.upsert(updated)
    }
  }

  /** Quarantine a record (review queue or sweep outcome). */
  async quarantine(recordId: string, reason: string): Promise<void> {
    await this.ready
    const now = this.now()
    await this.enqueue(() => this.persist({ kind: 'memory.quarantined', recordId, reason, at: now }, now))
    const record = this.state.records.get(recordId)
    if (record) this.index.upsert(record)
  }

  /** Retire a record (graceful retirement — kept for audit, not recalled). */
  async retire(recordId: string, reason: string): Promise<void> {
    await this.ready
    const now = this.now()
    await this.enqueue(() => this.persist({ kind: 'memory.retired', recordId, reason, at: now }, now))
    this.index.remove(recordId)
  }

  /** Demote (incident flag) — hard trust cap until rehabilitated. */
  async demote(recordId: string, reason: string): Promise<void> {
    await this.ready
    const now = this.now()
    await this.enqueue(() => this.persist({ kind: 'memory.demoted', recordId, reason, at: now }, now))
    const record = this.state.records.get(recordId)
    if (record) {
      record.trust = { ...record.trust, demoted: true }
      this.index.upsert(record)
    }
  }

  /** Rehabilitate a demoted record (human decision). */
  async rehabilitate(recordId: string, byActor: string): Promise<void> {
    await this.ready
    const now = this.now()
    await this.enqueue(() => this.persist({ kind: 'memory.rehabilitated', recordId, byActor, at: now }, now))
    const record = this.state.records.get(recordId)
    if (record) {
      const corpus = [...this.state.records.values()]
      const trust = recomputeTrust(record, corpus, now, this.policy)
      record.trust = { ...trust, demoted: false }
      this.index.upsert(record)
    }
  }

  /** Patch a record: quarantine the old version, write the correction. */
  async patch(recordId: string, newContent: string, byActor: string, note = 'corrected'): Promise<MemoryRecord> {
    await this.ready
    const old = this.state.records.get(recordId)
    if (!old) throw new SelfImpulseError('NOT_FOUND', `memory record ${recordId} not found`)
    const decision = decide(newContent, 'user', this.policy)
    if (decision.kind === 'reject') {
      throw new SelfImpulseError('INVALID_INPUT', `patch rejected by the sanitizer: ${decision.explanation}`)
    }
    const now = this.now()
    const next: MemoryRecord = {
      ...old,
      id: `mem_${this.id()}`,
      content: decision.redactedContent,
      provenance: {
        steps: [
          ...old.provenance.steps,
          { actor: byActor, source: 'user' as const, channel: 'conversation' as const, ref: `patch:${old.id}`, note, at: now }
        ].slice(0, 24)
      },
      createdAt: now,
      lastConfirmedAt: now,
      contradictions: 0,
      lifecycle: 'active',
      quarantineReason: null
    }
    const corpus = [...this.state.records.values()]
    next.trust = recomputeTrust(next, corpus, now, this.policy)
    await this.enqueue(() => this.persist({ kind: 'memory.patched', oldRecordId: recordId, newRecord: next, byActor, at: now }, now))
    this.index.remove(recordId)
    this.index.upsert(next)
    return next
  }

  /** Purge one record with its cascade (poisoning response). */
  async purge(recordId: string, reason: string): Promise<string[]> {
    await this.ready
    const corpus = [...this.state.records.values()]
    const cascade = purgeRecord(recordId, corpus, this.policy, this.state.citations)
    if (cascade.purged.length === 0) {
      throw new SelfImpulseError('NOT_FOUND', `memory record ${recordId} not found`)
    }
    const now = this.now()
    for (const id of cascade.purged) {
      // eslint-disable-next-line no-await-in-loop
      await this.enqueue(() => this.persist({ kind: 'poisoning.purged', recordId: id, reason, cascade: [], at: now }, now))
      this.index.remove(id)
    }
    return cascade.purged
  }

  /** Subject-level erasure: purge every record in scope, return evidence. */
  async forget(subject: string): Promise<string[]> {
    await this.ready
    const corpus = [...this.state.records.values()]
    const ids = forgetSubject(subject, corpus)
    const now = this.now()
    for (const id of ids) {
      // eslint-disable-next-line no-await-in-loop
      await this.enqueue(() => this.persist({ kind: 'poisoning.purged', recordId: id, reason: `subject erasure: ${subject}`, cascade: [], at: now }, now))
      this.index.remove(id)
    }
    return ids
  }

  // -- recall ---------------------------------------------------------------

  /**
   * Trust-aware recall: retrieval over the active corpus, the
   * `memory.recalled` audit event persisted, the prompt bundle returned.
   */
  async recall(query: string, options: RecallOptions = {}): Promise<{
    selected: Recalled[]
    prompt: string
    suppressed: { recordId: string; reason: string }[]
  }> {
    await this.ready
    const now = this.now()
    const corpus = [...this.state.records.values()]
    const decision = recallDecision(query, corpus, this.index, now, this.policy, options)
    await this.enqueue(() =>
      this.persist(
        {
          kind: 'memory.recalled',
          query,
          subject: options.subject ?? null,
          selected: decision.selected.map((s) => s.record.id),
          suppressed: decision.suppressed.map((s) => s.recordId).slice(0, 256),
          at: now
        },
        now
      )
    )
    return {
      selected: decision.selected,
      prompt: formatRecall(decision.selected),
      suppressed: decision.suppressed.map((s) => ({ recordId: s.recordId, reason: s.reason }))
    }
  }

  /** Link an output to the records it used (citation registry). */
  async cite(outputId: string, recordIds: string[]): Promise<void> {
    await this.ready
    const known = recordIds.filter((id) => this.state.records.has(id))
    if (known.length === 0) return
    this.state.citations.set(outputId, [...new Set(known)])
    await this.writeSnapshot(this.now())
  }

  /** Which outputs cited a record (post-purge impact analysis). */
  async outputsCiting(recordId: string): Promise<string[]> {
    await this.ready
    return [...this.state.citations.entries()]
      .filter(([, ids]) => ids.includes(recordId))
      .map(([outputId]) => outputId)
      .sort()
  }

  // -- behavior feed --------------------------------------------------------

  /** Feed the behavior baseline (wired from the engine bus by the composition root). */
  observeBehavior(coworkerId: string, tool: string, at?: number): void {
    this.behavior.observe(coworkerId, tool, at ?? this.now())
  }

  /** The behavior baseline (drift queries, inspector). */
  get baseline(): BehaviorBaseline {
    return this.behavior
  }

  // -- queries ---------------------------------------------------------------

  async byId(recordId: string): Promise<MemoryRecord | null> {
    await this.ready
    return this.state.records.get(recordId) ?? null
  }

  async active(): Promise<MemoryRecord[]> {
    await this.ready
    return [...this.state.records.values()].filter((r) => r.lifecycle === 'active')
  }

  async quarantined(): Promise<MemoryRecord[]> {
    await this.ready
    return [...this.state.records.values()].filter((r) => r.lifecycle === 'quarantined')
  }

  async bySubject(subject: string): Promise<MemoryRecord[]> {
    await this.ready
    return [...this.state.records.values()]
      .filter((r) => r.subject === subject || r.subject.startsWith(`${subject}:`))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  async stats(): Promise<MemoryState['stats'] & { activeCount: number; quarantinedCount: number; indexed: number }> {
    await this.ready
    const all = [...this.state.records.values()]
    return {
      ...this.state.stats,
      activeCount: all.filter((r) => r.lifecycle === 'active').length,
      quarantinedCount: all.filter((r) => r.lifecycle === 'quarantined').length,
      indexed: this.index.size
    }
  }

  /** The full corpus (sweeps, inspector, export). */
  async corpus(): Promise<MemoryRecord[]> {
    await this.ready
    return [...this.state.records.values()]
  }

  /** Corroboration query for one record's content (inspector). */
  async corroborationOf(record: MemoryRecord): Promise<{ count: number; keys: string[] }> {
    await this.ready
    return corroborationOf(record.content, [...this.state.records.values()].filter((r) => r.lifecycle === 'active'), this.policy)
  }

  /** Contradiction check of one candidate against the corpus. */
  async contradictionsOf(content: string): Promise<MemoryRecord[]> {
    await this.ready
    return [...this.state.records.values()].filter(
      (r) => r.lifecycle === 'active' && isContradictionPair(content, r.content, this.policy)
    )
  }

  /** Rebuild the live index (after bulk operations). */
  reindex(): void {
    this.index.rebuild([...this.state.records.values()])
  }

  /** The live index (inspector previews). */
  get liveIndex(): MemoryIndex {
    return this.index
  }

  /** Effective trust preview for a record (no mutation). */
  trustPreview(record: MemoryRecord): { effective: number } {
    return { effective: effectiveTrust({ record, now: this.now(), policy: this.policy }).effective }
  }
}
