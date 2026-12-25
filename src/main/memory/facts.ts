/**
 * SelfImpulse — memory Layer 1: verified facts.
 *
 * The fact layer is the structured half of long-term memory: keyed,
 * sourced, confidence-gated records of things the agent has verified.
 * Three invariants make it auditable rather than a mutable key-value
 * cache:
 *
 * - **History is never lost.** A new fact for an existing key supersedes
 *   the old row — the old row stays on disk with a `supersededBy` link to
 *   its replacement, so any point-in-time view can be reconstructed.
 * - **Conflicts are surfaced, not resolved silently.** When two different
 *   sources supply contradictory values for the same key, BOTH rows are
 *   retained as heads, linked through `conflictsWith`, and exposed via
 *   `conflicts()` — the caller decides how to arbitrate, the layer never
 *   discards evidence.
 * - **Nothing untrusted gets in.** Values must be JSON-safe (validated
 *   eagerly at the boundary) and confidence below `FACT_MIN_CONFIDENCE`
 *   (0.5) is rejected outright — a low-confidence claim belongs in
 *   notes, not in the verified-fact layer.
 *
 * Supersession semantics in one table (new fact N arrives for key K,
 * current heads H):
 *
 * | head value vs N.value | head source vs N.source | outcome |
 * |-----------------------|-------------------------|--------|
 * | deep-equal            | same                    | refresh head (confidence max, new `verifiedAt`) |
 * | deep-equal            | different               | N becomes head, head superseded (corroboration) |
 * | different             | same                    | N supersedes head (self-correction) |
 * | different             | different               | CONFLICT: both retained as heads, linked |
 *
 * Deep equality is order-insensitive for object keys (canonical JSON
 * comparison), so `{ "a": 1, "b": 2 }` equals `{ "b": 2, "a": 1 }`.
 *
 * Persistence: a single `AtomicJsonFile` document (`facts.json` by
 * convention) validated by a zod schema on every read; the in-memory
 * rows are rebuilt from that document on first use.
 *
 * Public surface: `FactStore`, `FactRow`, `FactSearchHit`, `FactConflict`,
 * `FACT_MIN_CONFIDENCE`, `FACT_MAX_KEY_LENGTH`, `isConflictingFact`,
 * `deepEqualJsonValue`.
 */

import { z } from 'zod'
import { newId } from '@shared/sovereign'
import { SelfImpulseError, canonicalJson, zId, zIsoDate, zJson } from '../sovereign-support/contracts'
import type { FactId, VerifiedFact } from '@shared/sovereign'
import { AtomicJsonFile } from '../sovereign-support'

/** Confidence floor: facts below this never enter the layer. */
export const FACT_MIN_CONFIDENCE = 0.5

/** Maximum key length (keys are machine-facing identifiers, not prose). */
export const FACT_MAX_KEY_LENGTH = 160

/** Maximum source label length. */
export const FACT_MAX_SOURCE_LENGTH = 256

/**
 * One persisted fact row. Extends the wire `VerifiedFact` with the
 * conflict web (contradictory same-key rows from different sources).
 */
export interface FactRow extends VerifiedFact {
  /** Other head ids this row contradicts (different source, different value). */
  conflictsWith: string[]
}

/** A fact hit from `FactStore.search` — the fact plus its conflict state. */
export interface FactSearchHit {
  fact: VerifiedFact
  /** True when this key currently has contradictory heads. */
  conflicted: boolean
}

/** A surfaced conflict: every non-superseded row for a contested key. */
export interface FactConflict {
  key: string
  facts: VerifiedFact[]
}

/** Persisted document: every fact row ever written, in arrival order. */
interface FactDoc {
  rows: FactRow[]
}

const zFactRow = z.object({
  id: zId('fct'),
  key: z.string().min(1).max(FACT_MAX_KEY_LENGTH),
  value: zJson,
  source: z.string().min(1).max(FACT_MAX_SOURCE_LENGTH),
  confidence: z.number().min(0).max(1),
  verifiedAt: zIsoDate,
  supersededBy: zId('fct').nullable(),
  conflictsWith: z.array(zId('fct'))
})

const zFactDoc = z.object({ rows: z.array(zFactRow) })

function validateFactDoc(raw: unknown): FactDoc {
  const parsed = zFactDoc.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'fact document failed validation', {
      details: { issues: parsed.error.issues.map((i: { path: PropertyKey[]; message: string }) => ({ path: i.path.join('.'), message: i.message })) }
    })
  }
  return parsed.data
}

/**
 * Order-insensitive deep equality for JSON values, built on canonical
 * JSON: two values are equal when their canonical serializations match.
 * `undefined`/functions/bigints cannot appear (values are validated as
 * JSON-safe first).
 */
export function deepEqualJsonValue(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b)
}

/**
 * Reject values that cannot survive a JSON round trip: `undefined`,
 * functions, symbols, bigints, non-finite numbers, class instances and
 * cyclic structures. This is the eager boundary check — the fact layer
 * stores exactly what it validated.
 */
export function assertFactValueJsonSafe(value: unknown, label = 'fact value'): void {
  walkFactValue(value, label, new Set())
}

function walkFactValue(value: unknown, path: string, seen: Set<object>): void {
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return
    case 'number':
      if (!Number.isFinite(value)) {
        throw new SelfImpulseError('INVALID_INPUT', `${path}: NaN and Infinity are not JSON-safe`)
      }
      return
    case 'object': {
      if (value === null) return
      if (Array.isArray(value)) {
        if (seen.has(value)) {
          throw new SelfImpulseError('INVALID_INPUT', `${path}: cyclic structure`)
        }
        seen.add(value)
        for (let i = 0; i < value.length; i++) walkFactValue(value[i], `${path}[${i}]`, seen)
        seen.delete(value)
        return
      }
      const proto = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null) {
        throw new SelfImpulseError('INVALID_INPUT', `${path}: only plain objects are JSON-safe`)
      }
      if (seen.has(value)) {
        throw new SelfImpulseError('INVALID_INPUT', `${path}: cyclic structure`)
      }
      seen.add(value)
      for (const key of Object.keys(value as Record<string, unknown>)) {
        walkFactValue((value as Record<string, unknown>)[key], `${path}.${key}`, seen)
      }
      seen.delete(value)
      return
    }
    default:
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `${path}: values of type ${typeof value} are not JSON-safe`
      )
  }
}

/** Strip the internal conflict web off a row for wire-shaped output. */
function toVerifiedFact(row: FactRow): VerifiedFact {
  return {
    id: row.id,
    key: row.key,
    value: row.value,
    source: row.source,
    confidence: row.confidence,
    verifiedAt: row.verifiedAt,
    supersededBy: row.supersededBy
  }
}

/** Deterministic head ordering: confidence, then recency, then id. */
function headBetterThan(a: FactRow, b: FactRow): boolean {
  if (a.confidence !== b.confidence) return a.confidence > b.confidence
  if (a.verifiedAt !== b.verifiedAt) return a.verifiedAt > b.verifiedAt
  return a.id > b.id
}

/** True when a row is a live head (not superseded). */
export function isConflictingFact(row: FactRow): boolean {
  return row.supersededBy === null && row.conflictsWith.length > 0
}

/**
 * Layer 1 store: verified, keyed, sourced facts with supersession chains
 * and conflict retention. Single-writer per process (the Electron main
 * process); every mutation updates the in-memory rows and atomically
 * rewrites the persisted document.
 */
export class FactStore {
  private readonly file: AtomicJsonFile<FactDoc>
  private readonly now: () => number
  private rows: FactRow[] = []
  /** key → row ids in arrival order (all rows, superseded included). */
  private readonly byKey: Map<string, string[]> = new Map()
  private readonly byId: Map<string, FactRow> = new Map()
  private ready: Promise<void> | null = null

  constructor(opts: { file: string; now?: () => number }) {
    this.file = new AtomicJsonFile<FactDoc>(opts.file, validateFactDoc, () => ({ rows: [] }))
    this.now = opts.now ?? (() => Date.now())
  }

  /**
   * Load (or lazily create) the persisted document and rebuild the
   * indexes. Idempotent; every public method awaits it.
   */
  async initialize(): Promise<void> {
    if (this.ready === null) {
      const loading = this.load()
      loading.catch(() => undefined)
      this.ready = loading
    }
    await this.ready
  }

  private async load(): Promise<void> {
    const doc = await this.file.read()
    this.rows = doc.rows
    this.byId.clear()
    this.byKey.clear()
    for (const row of doc.rows) {
      this.byId.set(row.id, row)
      const list = this.byKey.get(row.key)
      if (list) list.push(row.id)
      else this.byKey.set(row.key, [row.id])
    }
  }

  /**
   * Insert or supersede a fact.
   *
   * - `confidence < 0.5` → rejected (`INVALID_INPUT`), nothing persisted.
   * - Non-JSON-safe values → rejected (`INVALID_INPUT`).
   * - Same key + equal value + same source → the existing head is
   *   refreshed (confidence takes the max, `verifiedAt` advances) and
   *   returned; no new row is created.
   * - Same key + different value from the same source → new row becomes
   *   the head; old row keeps history with `supersededBy` pointing at it.
   * - Same key + equal value from a different source → new row supersedes
   *   (corroboration; both sources remain visible in the history chain).
   * - Same key + contradictory value from a different source → CONFLICT:
   *   both rows stay heads, linked through `conflictsWith`.
   */
  async upsert(
    key: string,
    value: unknown,
    source: string,
    confidence: number
  ): Promise<VerifiedFact> {
    await this.initialize()
    this.assertKey(key)
    this.assertSource(source)
    this.assertConfidence(confidence)
    assertFactValueJsonSafe(value)

    const existingHeads = this.headsOf(key)
    const sameValueHeads = existingHeads.filter((h) => deepEqualJsonValue(h.value, value))
    const contradictingHeads = existingHeads.filter(
      (h) => !deepEqualJsonValue(h.value, value) && h.source !== source
    )

    // Refresh path: same source repeating the same value.
    const sameSourceSameValue = sameValueHeads.find((h) => h.source === source)
    if (sameSourceSameValue !== undefined && contradictingHeads.length === 0) {
      sameSourceSameValue.confidence = Math.max(sameSourceSameValue.confidence, confidence)
      sameSourceSameValue.verifiedAt = this.isoNow()
      await this.persist()
      return toVerifiedFact(sameSourceSameValue)
    }

    const row: FactRow = {
      id: newId<FactId>('fct'),
      key,
      value,
      source,
      confidence,
      verifiedAt: this.isoNow(),
      supersededBy: null,
      conflictsWith: []
    }

    // Supersede every head the new row replaces: same value (either
    // source — corroboration or refresh) and same-source corrections.
    for (const head of existingHeads) {
      const sameValue = sameValueHeads.includes(head)
      const sameSourceCorrection = head.source === source && !sameValue
      if (sameValue || sameSourceCorrection) {
        head.supersededBy = row.id
        // A superseded row leaves the conflict web; the new head inherits
        // nothing — conflicts are re-derived against remaining heads.
        this.unlinkConflict(head)
      }
    }

    // Conflict path: contradictory value from a different source. Both
    // rows stay heads and link to each other.
    for (const head of existingHeads) {
      if (head.supersededBy === null && !deepEqualJsonValue(head.value, value) && head.source !== source) {
        if (!head.conflictsWith.includes(row.id)) head.conflictsWith.push(row.id)
        if (!row.conflictsWith.includes(head.id)) row.conflictsWith.push(head.id)
      }
    }

    this.rows.push(row)
    this.byId.set(row.id, row)
    const list = this.byKey.get(key)
    if (list) list.push(row.id)
    else this.byKey.set(key, [row.id])
    await this.persist()
    return toVerifiedFact(row)
  }

  /**
   * Resolve the current fact for `key`: among non-superseded heads, the
   * highest confidence wins (ties: most recent, then highest id — the
   * same deterministic order every consumer sees). Returns `null` for
   * an unknown key; conflicted keys still resolve to a head, and
   * `conflicts()` exposes the disagreement.
   */
  async get(key: string): Promise<VerifiedFact | null> {
    await this.initialize()
    const heads = this.headsOf(key)
    if (heads.length === 0) return null
    let best = heads[0]
    for (const head of heads) {
      if (headBetterThan(head, best)) best = head
    }
    return toVerifiedFact(best)
  }

  /** The full supersession chain for `key`, oldest first. History never lost. */
  async history(key: string): Promise<VerifiedFact[]> {
    await this.initialize()
    const ids = this.byKey.get(key) ?? []
    return ids
      .map((id) => this.byId.get(id))
      .filter((row): row is FactRow => row !== undefined)
      .map(toVerifiedFact)
  }

  /** All live heads whose key starts with `prefix`, with conflict flags. */
  async search(prefix: string): Promise<FactSearchHit[]> {
    await this.initialize()
    if (prefix.length === 0) return []
    const out: FactSearchHit[] = []
    for (const key of this.byKey.keys()) {
      if (!key.startsWith(prefix)) continue
      const heads = this.headsOf(key)
      if (heads.length === 0) continue
      const conflicted = heads.some((h) => isConflictingFact(h))
      let best = heads[0]
      for (const head of heads) {
        if (headBetterThan(head, best)) best = head
      }
      out.push({ fact: toVerifiedFact(best), conflicted })
    }
    return out
  }

  /**
   * Every live head across all keys (the resolving row for each key,
   * with its conflict flag) — the retrieval surface of the layer.
   */
  async heads(): Promise<FactSearchHit[]> {
    await this.initialize()
    const out: FactSearchHit[] = []
    for (const key of this.byKey.keys()) {
      const heads = this.headsOf(key)
      if (heads.length === 0) continue
      const conflicted = heads.some((h) => isConflictingFact(h))
      let best = heads[0]
      for (const head of heads) {
        if (headBetterThan(head, best)) best = head
      }
      out.push({ fact: toVerifiedFact(best), conflicted })
    }
    return out
  }

  /**
   * All keys that currently carry contradictory heads from different
   * sources. Each entry lists every retained row for the key so the
   * caller can arbitrate with full evidence.
   */
  async conflicts(): Promise<FactConflict[]> {
    await this.initialize()
    const out: FactConflict[] = []
    for (const key of this.byKey.keys()) {
      const heads = this.headsOf(key)
      const conflictedHeads = heads.filter((h) => h.conflictsWith.length > 0)
      if (conflictedHeads.length === 0) continue
      out.push({ key, facts: heads.map(toVerifiedFact) })
    }
    return out
  }

  /** True when `key` currently has contradictory non-superseded rows. */
  async isConflicted(key: string): Promise<boolean> {
    await this.initialize()
    return this.headsOf(key).some((h) => h.conflictsWith.length > 0)
  }

  /** The raw internal row (with the conflict web) — inspector surface. */
  async row(rowId: string): Promise<FactRow | null> {
    await this.initialize()
    const row = this.byId.get(rowId)
    return row === undefined ? null : { ...row, conflictsWith: [...row.conflictsWith] }
  }

  /** Total rows (history included) and live head count. */
  async stats(): Promise<{ rows: number; heads: number; keys: number; conflictedKeys: number }> {
    await this.initialize()
    let heads = 0
    let conflictedKeys = 0
    for (const key of this.byKey.keys()) {
      const keyHeads = this.headsOf(key)
      heads += keyHeads.length
      if (keyHeads.some((h) => h.conflictsWith.length > 0)) conflictedKeys++
    }
    return { rows: this.rows.length, heads, keys: this.byKey.size, conflictedKeys }
  }

  // -----------------------------------------------------------------------
  // internals
  // -----------------------------------------------------------------------

  /** Non-superseded rows for `key` (live heads), arrival order. */
  private headsOf(key: string): FactRow[] {
    const ids = this.byKey.get(key) ?? []
    const out: FactRow[] = []
    for (const id of ids) {
      const row = this.byId.get(id)
      if (row !== undefined && row.supersededBy === null) out.push(row)
    }
    return out
  }

  /** Remove a row from every conflict link (used when it gets superseded). */
  private unlinkConflict(row: FactRow): void {
    for (const otherId of row.conflictsWith) {
      const other = this.byId.get(otherId)
      if (other === undefined) continue
      other.conflictsWith = other.conflictsWith.filter((id) => id !== row.id)
    }
    row.conflictsWith = []
  }

  private assertKey(key: string): void {
    if (typeof key !== 'string' || key.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'fact key must be a non-empty string')
    }
    if (key.length > FACT_MAX_KEY_LENGTH) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `fact key exceeds ${FACT_MAX_KEY_LENGTH} characters`
      )
    }
    if (key.includes('\0')) {
      throw new SelfImpulseError('INVALID_INPUT', 'fact key must not contain null bytes')
    }
  }

  private assertSource(source: string): void {
    if (typeof source !== 'string' || source.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'fact source must be a non-empty string')
    }
    if (source.length > FACT_MAX_SOURCE_LENGTH) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `fact source exceeds ${FACT_MAX_SOURCE_LENGTH} characters`
      )
    }
  }

  private assertConfidence(confidence: number): void {
    if (typeof confidence !== 'number' || Number.isNaN(confidence)) {
      throw new SelfImpulseError('INVALID_INPUT', 'fact confidence must be a number')
    }
    if (confidence < 0 || confidence > 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'fact confidence must be within [0, 1]')
    }
    if (confidence < FACT_MIN_CONFIDENCE) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `fact confidence ${confidence} below floor ${FACT_MIN_CONFIDENCE}: put low-confidence observations in notes, not facts`
      )
    }
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString()
  }

  /** Rebuild the document from the live rows and persist atomically. */
  private async persist(): Promise<void> {
    const doc: FactDoc = {
      rows: this.rows.map((row) => ({
        id: row.id,
        key: row.key,
        value: row.value,
        source: row.source,
        confidence: row.confidence,
        verifiedAt: row.verifiedAt,
        supersededBy: row.supersededBy,
        conflictsWith: [...row.conflictsWith]
      }))
    }
    await this.file.write(doc)
  }
}
