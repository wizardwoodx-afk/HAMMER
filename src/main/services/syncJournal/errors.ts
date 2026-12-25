/**
 * Typed failures for the cross-device sync journal.
 *
 * Every failure carries a stable machine code and JSON-safe details (never
 * plaintext, never key material). Codes are namespaced `syncJournal/` so a
 * caller can switch on the family without importing the class.
 */
export type SyncJournalErrorCode =
  | 'syncJournal/invalid-entry'
  | 'syncJournal/invalid-batch'
  | 'syncJournal/batch-too-large'
  | 'syncJournal/journal-corrupt'
  | 'syncJournal/journal-write-failed'
  | 'syncJournal/compaction-failed'
  | 'syncJournal/key-unavailable'
  | 'syncJournal/sealed-store-corrupt'
  | 'syncJournal/cursor-corrupt'
  | 'syncJournal/replay'
  | 'syncJournal/transport-failed'
  | 'syncJournal/exchange-invalid'
  | 'syncJournal/hook-failed'

/** One typed failure from the sync journal family. */
export class SyncJournalError extends Error {
  override readonly name: string = 'SyncJournalError'
  readonly code: SyncJournalErrorCode
  readonly details: Readonly<Record<string, unknown>>

  constructor(code: SyncJournalErrorCode, message: string, details: Record<string, unknown> = {}, cause?: unknown) {
    super(`${code}: ${message}`, cause === undefined ? undefined : { cause })
    this.code = code
    this.details = details
  }
}

/** True when `value` is a sync-journal failure (works across realms by shape). */
export function isSyncJournalError(value: unknown): value is SyncJournalError {
  return value instanceof SyncJournalError
}
