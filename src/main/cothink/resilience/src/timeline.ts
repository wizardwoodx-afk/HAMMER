/**
 * Reliability timelines: an append-only, bounded log of structured records.
 *
 * Record types declare their fields once; every later record of that kind
 * renders those fields in that order, with 'unknown' for anything missing.
 * Undeclared kinds render whatever keys they were given. The log keeps the
 * newest `capacity` records and drops the oldest, like the archive's
 * timeline did, so a long-running engine cannot grow it without bound.
 */

import { assertTimestamp } from './clock.js'
import { ResilienceArgumentError } from './errors.js'

/** A value a timeline record may carry. */
export type TimelineValue = string | number | boolean | null | undefined

/** One recorded line. */
export interface TimelineRecord {
  readonly recordId: string
  readonly kind: string
  readonly line: string
  readonly at: number
}

/** Default number of records the timeline keeps. */
export const TIMELINE_CAPACITY = 500

/** Render one field value for a record line. */
export function timelineValueText(value: TimelineValue): string {
  if (value === undefined) return 'unknown'
  if (value === null) return 'null'
  return String(value)
}

/** Append-only bounded record log. */
export class Timeline {
  private readonly capacity: number
  private readonly entries: TimelineRecord[] = []
  private readonly fields = new Map<string, readonly string[]>()
  private sequence = 0

  constructor(options: { capacity?: number } = {}) {
    const capacity = options.capacity ?? TIMELINE_CAPACITY
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new ResilienceArgumentError('timeline capacity must be an integer >= 1', { capacity })
    }
    this.capacity = capacity
  }

  /** Declare the ordered fields of one record kind; kinds are declared once. */
  defineRecordType(kind: string, fields: readonly string[]): void {
    if (!kind.trim()) throw new ResilienceArgumentError('record kind must be a non-empty string')
    if (fields.length === 0) throw new ResilienceArgumentError(`record kind "${kind}" needs at least one field`)
    const seen = new Set<string>()
    for (const field of fields) {
      if (!field.trim()) throw new ResilienceArgumentError(`record kind "${kind}" has an empty field name`)
      if (seen.has(field)) {
        throw new ResilienceArgumentError(`record kind "${kind}" repeats field "${field}"`, { field })
      }
      seen.add(field)
    }
    if (this.fields.has(kind)) {
      throw new ResilienceArgumentError(`record kind "${kind}" is already defined`, { kind })
    }
    this.fields.set(kind, [...fields])
  }

  /** Record one entry; declared kinds render their declared fields in order. */
  record(kind: string, values: Readonly<Record<string, TimelineValue>>, at: number): TimelineRecord {
    assertTimestamp(at)
    if (!kind.trim()) throw new ResilienceArgumentError('record kind must be a non-empty string')
    const fields = this.fields.get(kind) ?? Object.keys(values)
    const line = fields.map((field) => `${field}=${timelineValueText(values[field])}`).join(' | ')
    this.sequence++
    const entry: TimelineRecord = { recordId: `${kind}-${at}-${this.sequence}`, kind, line, at }
    this.entries.push(entry)
    if (this.entries.length > this.capacity) this.entries.shift()
    return entry
  }

  /** The newest `limit` records, oldest first. */
  recent(limit: number): readonly TimelineRecord[] {
    if (!Number.isInteger(limit) || limit < 0) {
      throw new ResilienceArgumentError('recent(limit) needs an integer >= 0', { limit })
    }
    if (limit === 0) return []
    return this.entries.slice(-limit)
  }

  /** Every kept record, oldest first. */
  all(): readonly TimelineRecord[] {
    return [...this.entries]
  }

  /** Records of one kind, oldest first. */
  byKind(kind: string): readonly TimelineRecord[] {
    return this.entries.filter((entry) => entry.kind === kind)
  }

  /** Records stamped in [fromAt, toAt], oldest first. */
  between(fromAt: number, toAt: number): readonly TimelineRecord[] {
    assertTimestamp(fromAt, 'fromAt')
    assertTimestamp(toAt, 'toAt')
    return this.entries.filter((entry) => entry.at >= fromAt && entry.at <= toAt)
  }

  /** How many records are kept right now. */
  size(): number {
    return this.entries.length
  }

  /** How many records the timeline may keep. */
  capacityOf(): number {
    return this.capacity
  }

  /** Drop every kept record (record types stay defined). */
  clear(): void {
    this.entries.length = 0
  }
}
