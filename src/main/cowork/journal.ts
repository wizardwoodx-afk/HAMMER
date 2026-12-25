import { createHash } from 'node:crypto'
import type { CoworkTaskState } from '@shared/cowork'
import { assertTransition, reasonFor } from './stateMachine'

/**
 * The Work case journal.
 *
 * WHY A JOURNAL AND NOT A FIELD. A case's `state` says where it is. It cannot
 * say how it got there, who moved it, or what was true when it did. Those are
 * the questions an audit asks, and a mutable field cannot answer them — it only
 * ever holds the present.
 *
 * THE SHAPE. Each entry records the move, the actor, the moment, the reason, and
 * the hash of the entry before it. The chain is the point: changing or removing
 * an entry breaks every hash after it, so the history cannot be quietly edited.
 *
 * WHAT IT IS NOT. It is not the authority. `authority.ts` decides whether a move
 * is permitted; this module records that it happened. A journal that could grant
 * permission would be a second gate, and two gates is how one of them gets
 * forgotten.
 */

/** Who moved the case. A principal id, or the system acting on its own. */
export type JournalActorKind = 'person' | 'engine' | 'system' | 'scheduler'

export interface JournalActor {
  kind: JournalActorKind
  id: string
}

export interface JournalEntry {
  /** Sequence within the case, starting at 1. */
  readonly seq: number
  readonly caseId: string
  readonly from: CoworkTaskState
  readonly to: CoworkTaskState
  readonly reason: string
  readonly actor: JournalActor
  /** ISO-8601 UTC. Supplied by the caller so the journal has no clock of its own. */
  readonly at: string
  /** Correlation id tying this entry to the request or run that caused it. */
  readonly correlationId?: string
  /** Hash of the previous entry, or the genesis marker for the first. */
  readonly prevHash: string
  /** Hash of this entry, excluding itself. */
  readonly hash: string
}

export const GENESIS_HASH = 'genesis'

/** The fields that are hashed. Everything else is context for a human reader. */
function digest(entry: Omit<JournalEntry, 'hash'>): string {
  const canonical = JSON.stringify([
    entry.seq,
    entry.caseId,
    entry.from,
    entry.to,
    entry.reason,
    entry.actor.kind,
    entry.actor.id,
    entry.at,
    entry.correlationId ?? null,
    entry.prevHash
  ])
  return createHash('sha256').update(canonical).digest('hex')
}

export interface AppendInput {
  caseId: string
  from: CoworkTaskState
  to: CoworkTaskState
  actor: JournalActor
  at: string
  /** Overrides the reason from the transition table. Rare; for cases where the
   *  generic reason would mislead a reader. */
  reason?: string
  correlationId?: string
}

export class JournalError extends Error {
  readonly code: 'empty-case' | 'sequence-gap' | 'broken-chain' | 'unknown-entry' | 'not-appendable'

  constructor(code: JournalError['code'], message: string) {
    super(message)
    this.name = 'JournalError'
    this.code = code
  }
}

/**
 * An in-memory journal for one case.
 *
 * The durable store wraps this: it appends to a file and replays the entries
 * through here on load, so the verification logic has exactly one
 * implementation and the file format cannot drift from it.
 */
export class CaseJournal {
  private readonly entries: JournalEntry[] = []

  /**
   * @param caseId the case this journal belongs to
   * @param startState where the case already stood when this process took over.
   *   Used only as the `from` for the first recorded move — no entry is written
   *   for it, because inventing a record of a move this process never made is
   *   exactly what a journal must not do.
   */
  constructor(
    readonly caseId: string,
    private readonly startState: CoworkTaskState = 'draft'
  ) {}

  /** The current state: the last entry's target, or where it started. */
  get head(): CoworkTaskState {
    const last = this.entries[this.entries.length - 1]
    return last ? last.to : this.startState
  }

  get length(): number {
    return this.entries.length
  }

  all(): readonly JournalEntry[] {
    return this.entries
  }

  /**
   * Record a legal move.
   *
   * Refuses an illegal transition rather than recording it: a journal that
   * accepts anything is a log, and a log cannot be used to prove what was
   * allowed.
   */
  append(input: AppendInput): JournalEntry {
    const { caseId, from, to, actor, at } = input

    if (!caseId) throw new JournalError('empty-case', 'A journal entry needs a case id.')
    if (caseId !== this.caseId) {
      throw new JournalError(
        'empty-case',
        `This journal belongs to case "${this.caseId}" and cannot record an entry for "${caseId}".`
      )
    }

    const expectedFrom = this.head
    if (from !== expectedFrom) {
      throw new JournalError(
        'sequence-gap',
        `Case "${caseId}" is in "${expectedFrom}", so a move recorded from "${from}" would invent a history.`
      )
    }

    /* Legal moves only. `assertTransition` throws with the permitted set, which
       is exactly what a caller needs to explain the refusal. */
    const transition = assertTransition(from, to)

    const prevHash = this.entries.length > 0 ? this.entries[this.entries.length - 1].hash : GENESIS_HASH
    const base = {
      seq: this.entries.length + 1,
      caseId,
      from,
      to,
      reason: input.reason?.trim() ? input.reason.trim() : reasonFor(from, to) ?? transition.reason,
      actor,
      at,
      correlationId: input.correlationId,
      prevHash
    }

    const entry: JournalEntry = { ...base, hash: digest(base) }
    this.entries.push(entry)
    return entry
  }

  /**
   * Check every link in the chain.
   *
   * Returns the first broken entry rather than a boolean, so a caller can say
   * which entry was altered instead of merely that something was.
   */
  verify(): { ok: true } | { ok: false; brokenAt: number; reason: string } {
    let prevHash = GENESIS_HASH
    for (let i = 0; i < this.entries.length; i += 1) {
      const entry = this.entries[i]
      if (entry.seq !== i + 1) {
        return { ok: false, brokenAt: i, reason: `Entry ${i} claims sequence ${entry.seq}.` }
      }
      if (entry.prevHash !== prevHash) {
        return { ok: false, brokenAt: i, reason: `Entry ${entry.seq} does not link to the entry before it.` }
      }
      const { hash, ...rest } = entry
      if (digest(rest) !== hash) {
        return { ok: false, brokenAt: i, reason: `Entry ${entry.seq} has been altered since it was written.` }
      }
      prevHash = hash
    }
    return { ok: true }
  }

  /** Every distinct state this case has been in, in order of first appearance. */
  history(): readonly CoworkTaskState[] {
    const seen: CoworkTaskState[] = []
    for (const entry of this.entries) {
      if (!seen.includes(entry.to)) seen.push(entry.to)
    }
    return seen
  }

  /** The most recent entry, if any. */
  last(): JournalEntry | undefined {
    return this.entries[this.entries.length - 1]
  }
}

/** A journal that accepts nothing, for a case that has not started. */
export function emptyJournal(caseId: string): CaseJournal {
  return new CaseJournal(caseId)
}

/**
 * Rebuild a journal from persisted entries, refusing a tampered file.
 *
 * Throws rather than returning a partial history: a caller that silently
 * recovered from a broken chain would then act on a history that never
 * happened.
 */
export function replayJournal(caseId: string, persisted: readonly JournalEntry[]): CaseJournal {
  const journal = new CaseJournal(caseId)
  for (const entry of persisted) {
    if (entry.caseId !== caseId) {
      throw new JournalError('empty-case', `Entry belongs to case "${entry.caseId}", not "${caseId}".`)
    }
    /* Push through the public path so the transition is re-checked, then assert
       the recorded hash matches what we would have computed — that is the tamper
       check. */
    const before = journal.length
    journal.append({
      caseId,
      from: entry.from,
      to: entry.to,
      actor: entry.actor,
      at: entry.at,
      reason: entry.reason,
      correlationId: entry.correlationId
    })
    const written = journal.all()[before]
    if (written.hash !== entry.hash || written.seq !== entry.seq) {
      throw new JournalError(
        'broken-chain',
        `Entry ${entry.seq} does not match what the journal would have written; the history has been altered.`
      )
    }
  }
  return journal
}