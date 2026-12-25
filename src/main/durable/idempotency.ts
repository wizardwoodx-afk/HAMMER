/**
 * SelfImpulse — idempotency keys: exactly-once effects in a world of retries.
 *
 * Agents retry. Networks hiccup. A user hits "run" twice. When the same
 * effect — same tool, same canonical arguments, same scope — is requested
 * again inside its dedupe window, the registry suppresses the repeat
 * instead of letting the real world absorb a duplicate email, a duplicate
 * file move or a duplicate payment.
 *
 * The key is fully deterministic, so any two processes that agree on
 * (tool, args, scope) agree on the key:
 *
 * ```text
 * key = SHA-256( tool + '\\0' + stableStringify(args) + '\\0' + scope )
 * ```
 *
 * - `tool` — the tool name.
 * - `stableStringify(args)` — key-sorted JSON, so `{a:1,b:2}` and
 *   `{b:2,a:1}` map to the same key (semantically identical calls dedupe).
 * - `scope` — the dedupe namespace: a run id for per-run dedupe, a
 *   workspace id for cross-run dedupe, or any caller-defined string.
 *
 * `registerIfAbsent` is the claim operation: the first claim creates the
 * record and answers `suppressed: false` (the caller may execute the
 * effect); every repeat inside the window answers `suppressed: true` with
 * an incremented counter (the caller must NOT execute). Records carry a
 * TTL — `firstSeenAt + windowMs` — and are evicted lazily on every read,
 * so the store never grows without bound under rotating keys.
 *
 * Receipt linkage ties the dedupe record to the single receipt of the one
 * effect that actually ran: `linkReceipt` records the receipt id once;
 * attempting to attach a different receipt to a claimed key is a
 * `CONFLICT` (two different effects claiming one idempotency key is a
 * correctness violation, never a cache refresh).
 *
 * State is persisted via `AtomicJsonFile` at
 * `<storeDir>/idempotency/records.json`.
 *
 * Public surface: `computeIdempotencyKey`, `IdempotencyRegistry`,
 * `IdempotencyState`, `idempotencyFileFor`.
 */
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { SelfImpulseError } from '@shared/sovereign'
import { isId, stableStringify } from '../sovereign-support/contracts'
import type { IdempotencyRecord, ReceiptId } from '@shared/sovereign'
import { assertNonEmptyString, isRecord } from '../sovereign-support/fs-utils'
import { AtomicJsonFile } from '../sovereign-support/atomic-json'

// ---------------------------------------------------------------------------
// Key computation
// ---------------------------------------------------------------------------

/** The byte that separates the three key components (never appears in a tool or scope literal check). */
const KEY_SEPARATOR = '\x00'

/** Hard ceiling on a dedupe window: two years, plenty for any real policy. */
const MAX_WINDOW_MS = 2 * 365 * 24 * 60 * 60 * 1000

/**
 * The deterministic idempotency key: SHA-256 hex over
 * `tool + '\\0' + stableStringify(args) + '\\0' + scope`. Arguments are
 * key-sorted before hashing, so argument object key order never splits a
 * key. `args` must be JSON-safe (`INVALID_INPUT` otherwise), and `tool` /
 * `scope` must be non-empty strings.
 */
export function computeIdempotencyKey(tool: string, args: unknown, scope: string): string {
  const toolName = assertNonEmptyString(tool, 'tool', 128)
  const scopeName = assertNonEmptyString(scope, 'scope', 256)
  if (typeof args === 'undefined') {
    throw new SelfImpulseError('INVALID_INPUT', 'idempotency args must be present (use null for no arguments)')
  }
  const hashed = stableStringify(args)
  if (typeof hashed !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'idempotency args are not JSON-safe')
  }
  const material = `${toolName}${KEY_SEPARATOR}${hashed}${KEY_SEPARATOR}${scopeName}`
  return createHash('sha256').update(material, 'utf8').digest('hex')
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** The persisted registry document: records keyed by their digest key. */
export interface IdempotencyState {
  records: Record<string, IdempotencyRecord>
}

/** Path of the idempotency store file inside a durable store directory. */
export function idempotencyFileFor(storeDir: string): string {
  return join(storeDir, 'idempotency', 'records.json')
}

/** Validate one decoded idempotency record; throws INVALID_INPUT if wrong. */
function assertIdempotencyRecord(record: unknown, label: string): IdempotencyRecord {
  if (!isRecord(record)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be a plain object`)
  }
  if (typeof record.key !== 'string' || !/^[0-9a-f]{64}$/.test(record.key)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.key must be 64 hex characters`)
  }
  if (typeof record.tool !== 'string' || record.tool.length === 0 || record.tool.length > 128) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.tool must be a 1..128 character string`)
  }
  if (typeof record.firstSeenAt !== 'string' || Number.isNaN(Date.parse(record.firstSeenAt))) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.firstSeenAt must be an ISO date string`)
  }
  if (typeof record.windowMs !== 'number' || !Number.isInteger(record.windowMs) || record.windowMs <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.windowMs must be a positive integer`)
  }
  if (typeof record.suppressed !== 'number' || !Number.isInteger(record.suppressed) || record.suppressed < 0) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.suppressed must be a non-negative integer`)
  }
  if (record.receiptId !== null && !isId(record.receiptId, 'rct')) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.receiptId must be an rct_ identifier or null`)
  }
  return record as IdempotencyRecord
}

/** True when `record`'s dedupe window has elapsed at epoch-ms `nowMs`. */
function isExpired(record: IdempotencyRecord, nowMs: number): boolean {
  return Date.parse(record.firstSeenAt) + record.windowMs <= nowMs
}

/** Current wall-clock epoch milliseconds. */
function nowMs(): number {
  return Date.now()
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/**
 * The idempotency ledger. All claims run through the underlying file's
 * serialized read-modify-write chain, so concurrent claims on the same key
 * in one process are strictly ordered — no duplicate suppression misses.
 */
export class IdempotencyRegistry {
  private readonly file: AtomicJsonFile<IdempotencyState>

  /**
   * @param storeDir root durable-store directory; the registry persists at
   * `<storeDir>/idempotency/records.json`.
   */
  constructor(storeDir: string) {
    this.file = new AtomicJsonFile<IdempotencyState>(
      idempotencyFileFor(storeDir),
      (raw): IdempotencyState => {
        if (!isRecord(raw) || !isRecord(raw.records)) {
          throw new SelfImpulseError('INVALID_INPUT', 'idempotency store is malformed')
        }
        const records: Record<string, IdempotencyRecord> = {}
        for (const [key, record] of Object.entries(raw.records)) {
          const validated = assertIdempotencyRecord(record, `idempotency record ${key}`)
          if (validated.key !== key) {
            throw new SelfImpulseError('INVALID_INPUT', `idempotency record ${key} carries key ${validated.key}`)
          }
          records[key] = validated
        }
        return { records }
      },
      (): IdempotencyState => ({ records: {} })
    )
  }

  /**
   * Claim an idempotency key.
   *
   * - No live record → creates one; the answer is
   *   `{ suppressed: false, record }` — the caller may execute the effect
   *   (and should `linkReceipt` the result).
   * - Live record inside its window → the answer is
   *   `{ suppressed: true, record }` with `record.suppressed` incremented
   *   and persisted — the caller must NOT execute the effect again.
   * - Expired record → evicted, then treated as absent (a fresh claim).
   *
   * @param key a 64-hex idempotency key (see `computeIdempotencyKey`).
   * @param windowMs how long the key dedupes, in milliseconds (1 … 2 years).
   * @param tool the tool name recorded on first claim.
   */
  async registerIfAbsent(
    key: string,
    windowMs: number,
    tool: string
  ): Promise<{ suppressed: boolean; record: IdempotencyRecord }> {
    if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) {
      throw new SelfImpulseError('INVALID_INPUT', 'registerIfAbsent: key must be 64 hex characters')
    }
    if (typeof windowMs !== 'number' || !Number.isInteger(windowMs) || windowMs <= 0 || windowMs > MAX_WINDOW_MS) {
      throw new SelfImpulseError('INVALID_INPUT', `registerIfAbsent: windowMs must be an integer in 1..${MAX_WINDOW_MS}`)
    }
    const toolName = assertNonEmptyString(tool, 'tool', 128)
    return this.file.mutate((current): IdempotencyState => {
      const now = nowMs()
      const existing = current.records[key]
      if (existing !== undefined && !isExpired(existing, now)) {
        const updated: IdempotencyRecord = {
          ...existing,
          suppressed: existing.suppressed + 1
        }
        return {
          records: {
            ...evictExpired(current.records, now),
            [key]: updated
          }
        }
      }
      const fresh: IdempotencyRecord = {
        key,
        tool: toolName,
        firstSeenAt: new Date(now).toISOString(),
        windowMs,
        suppressed: 0,
        receiptId: null
      }
      return {
        records: {
          ...evictExpired(current.records, now),
          [key]: fresh
        }
      }
    }).then((state): { suppressed: boolean; record: IdempotencyRecord } => {
      const record = state.records[key]
      if (record === undefined) {
        throw new SelfImpulseError('INTERNAL', 'idempotency claim lost its own record')
      }
      return { suppressed: record.suppressed > 0, record }
    })
  }

  /**
   * Convenience claim that derives the key from the effect itself:
   * `claim(tool, args, scope, windowMs)` is exactly
   * `registerIfAbsent(computeIdempotencyKey(tool, args, scope), windowMs, tool)`.
   */
  async claim(
    tool: string,
    args: unknown,
    scope: string,
    windowMs: number
  ): Promise<{ suppressed: boolean; record: IdempotencyRecord }> {
    return this.registerIfAbsent(computeIdempotencyKey(tool, args, scope), windowMs, tool)
  }

  /**
   * Link the receipt of the one executed effect to its idempotency key.
   * Set-once semantics: linking again with the same receipt is a no-op;
   * linking a *different* receipt to an already-linked key throws
   * `CONFLICT` (two effects behind one key is a correctness violation).
   */
  async linkReceipt(key: string, receiptId: ReceiptId): Promise<IdempotencyRecord> {
    if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) {
      throw new SelfImpulseError('INVALID_INPUT', 'linkReceipt: key must be 64 hex characters')
    }
    if (!isId(receiptId, 'rct')) {
      throw new SelfImpulseError('INVALID_INPUT', 'linkReceipt: receiptId must be an rct_ identifier')
    }
    const state = await this.file.mutate((current): IdempotencyState => {
      const existing = current.records[key]
      if (existing === undefined) {
        throw new SelfImpulseError('NOT_FOUND', `linkReceipt: no idempotency record for key ${key}`)
      }
      if (existing.receiptId !== null && existing.receiptId !== receiptId) {
        throw new SelfImpulseError('CONFLICT', `idempotency key ${key} is already linked to receipt ${existing.receiptId}`)
      }
      if (existing.receiptId === receiptId) {
        return current
      }
      return { records: { ...current.records, [key]: { ...existing, receiptId } } }
    })
    const record = state.records[key]
    if (record === undefined) {
      throw new SelfImpulseError('INTERNAL', 'linkReceipt lost its record')
    }
    return record
  }

  /**
   * Look up a live record by key. Expired records are evicted as part of
   * the read, so the answer is `null` once the window has elapsed.
   */
  async get(key: string): Promise<IdempotencyRecord | null> {
    if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) {
      throw new SelfImpulseError('INVALID_INPUT', 'get: key must be 64 hex characters')
    }
    const before = await this.file.read()
    const record = before.records[key]
    if (record === undefined) return null
    if (!isExpired(record, nowMs())) return record
    const after = await this.file.mutate((current): IdempotencyState => ({ records: evictExpired(current.records, nowMs()) }))
    return after.records[key] ?? null
  }

  /**
   * Evict every expired record now. Returns the number of records
   * evicted. Hosts may call this on idle to keep the store compact.
   */
  async evictExpired(): Promise<number> {
    const before = await this.file.read()
    const count = Object.keys(before.records).length
    const state = await this.file.mutate(
      (current): IdempotencyState => ({ records: evictExpired(current.records, nowMs()) })
    )
    const after = Object.keys(state.records).length
    return count - after
  }

  /**
   * A fresh, never-before-used idempotency key — for callers that mint
   * client-supplied request ids rather than deriving them from arguments.
   */
  static freshKey(): string {
    return computeIdempotencyKey(
      'idem-nonce',
      { nonce: randomBytes(16).toString('hex') },
      'selfimpulse.idempotency.nonce'
    )
  }
}

/**
 * Drop every record whose window elapsed at `nowMs`. Pure; returns a new
 * records object (or the same one when nothing is expired).
 */
function evictExpired(records: Record<string, IdempotencyRecord>, nowMs: number): Record<string, IdempotencyRecord> {
  const survivors: Record<string, IdempotencyRecord> = {}
  let changed = false
  for (const [key, record] of Object.entries(records)) {
    if (isExpired(record, nowMs)) {
      changed = true
      continue
    }
    survivors[key] = record
  }
  return changed ? survivors : records
}
