/**
 * SelfImpulse — distributed state locking for the fleet.
 *
 * When several desktop agents across a fleet can mutate the same shared
 * record (a customer in a CRM wrapper, an ERP row, a shared doc), the
 * control plane hands out leases: one holder at a time, an expiry so a
 * crashed holder can never leak a lock, and a monotonically increasing
 * generation counter used as a fencing token — a write carrying a stale
 * generation is refused by `guard`, so the classic lock-then-crash
 * race cannot corrupt shared state even after a lease reclaim.
 */
import { SelfImpulseError, isId } from '../sovereign-support/contracts'
import type { DistributedLock } from '@shared/sovereign'
import { AtomicJsonFile } from '../sovereign-support/atomic-json'
import { nowIso } from '../sovereign-support/fs-utils'

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface LockDoc {
  /** Live locks keyed by lock key. */
  locks: Record<string, DistributedLock>
  /** Highest generation issued per key (fencing token counter). */
  generations: Record<string, number>
}

const EMPTY_DOC: LockDoc = { locks: {}, generations: {} }

/** Default lease duration: 60 seconds, renewable. */
export const DEFAULT_LEASE_MS = 60_000

/** Has a lease expired at `nowMs`? */
export function leaseExpired(lock: DistributedLock, nowMs: number): boolean {
  const until = Date.parse(lock.leaseUntil)
  if (Number.isNaN(until)) return true
  return nowMs >= until
}

// ---------------------------------------------------------------------------
// The lock service
// ---------------------------------------------------------------------------

export interface AcquireOptions {
  /** Lease duration (default 60s). */
  leaseMs?: number
  /** When the key is held by a live lease: throw CONFLICT instead of waiting. */
  nowMs?: number
}

export interface AcquireResult {
  lock: DistributedLock
  /** True when an expired lease from a dead holder was reclaimed. */
  reclaimed: boolean
}

/**
 * The fleet lock service. Acquire, renew, release and the fencing guard
 * — the write-side primitives every shared-record mutation flows through.
 */
export class FleetLockService {
  private readonly file: AtomicJsonFile<LockDoc>

  constructor(storeDir: string) {
    this.file = new AtomicJsonFile<LockDoc>(
      `${storeDir}/fleet/locks.json`,
      (raw: unknown): LockDoc => {
        if (
          typeof raw !== 'object' ||
          raw === null ||
          typeof (raw as LockDoc).locks !== 'object' ||
          (raw as LockDoc).locks === null ||
          typeof (raw as LockDoc).generations !== 'object' ||
          (raw as LockDoc).generations === null
        ) {
          throw new SelfImpulseError('INVALID_INPUT', 'fleet lock state is malformed')
        }
        return raw as LockDoc
      },
      (): LockDoc => ({ locks: {}, generations: {} })
    )
  }

  /** Acquire (or reclaim an expired) lease on a key. */
  async acquire(
    key: string,
    holder: string,
    coworkerId: string | null,
    options: AcquireOptions = {}
  ): Promise<AcquireResult> {
    if (typeof key !== 'string' || key.length === 0 || key.length > 256) {
      throw new SelfImpulseError('INVALID_INPUT', 'lock key must be 1..256 characters')
    }
    if (!isId(holder, 'fln')) {
      throw new SelfImpulseError('INVALID_INPUT', 'lock holder must be an fln_ node id')
    }
    if (coworkerId !== null && !isId(coworkerId, 'cwk')) {
      throw new SelfImpulseError('INVALID_INPUT', 'coworkerId must be a cwk_ identifier or null')
    }
    const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS
    if (!Number.isFinite(leaseMs) || leaseMs < 1_000 || leaseMs > 3_600_000) {
      throw new SelfImpulseError('INVALID_INPUT', 'leaseMs must be within 1s..1h')
    }
    const nowMs = options.nowMs ?? Date.now()

    let result: AcquireResult | null = null
    await this.file.mutate((current: LockDoc): LockDoc => {
      const existing = current.locks[key]
      let reclaimed = false
      if (existing !== undefined) {
        const live = existing.holder === holder || !leaseExpired(existing, nowMs)
        if (live && existing.holder !== holder) {
          throw new SelfImpulseError(
            'CONFLICT',
            `lock '${key}' is held by ${existing.holder} until ${existing.leaseUntil}`
          )
        }
        if (existing.holder !== holder) reclaimed = true
      }
      const generation = (current.generations[key] ?? 0) + 1
      const lock: DistributedLock = {
        key,
        holder,
        coworkerId,
        acquiredAt: nowIso(),
        leaseUntil: new Date(nowMs + leaseMs).toISOString(),
        generation
      }
      result = { lock, reclaimed }
      return {
        locks: { ...current.locks, [key]: lock },
        generations: { ...current.generations, [key]: generation }
      }
    })
    if (result === null) {
      throw new SelfImpulseError('STORAGE_WRITE_FAILED', 'lock acquire produced no record')
    }
    return result
  }

  /** Renew a lease the holder still owns (extends the expiry). */
  async renew(
    key: string,
    holder: string,
    options: { leaseMs?: number; nowMs?: number } = {}
  ): Promise<DistributedLock> {
    const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS
    const nowMs = options.nowMs ?? Date.now()
    let renewed: DistributedLock | null = null
    await this.file.mutate((current: LockDoc): LockDoc => {
      const existing = current.locks[key]
      if (existing === undefined) {
        throw new SelfImpulseError('NOT_FOUND', `lock '${key}' does not exist`)
      }
      if (existing.holder !== holder) {
        throw new SelfImpulseError('CONFLICT', `lock '${key}' is held by ${existing.holder}, not ${holder}`)
      }
      if (leaseExpired(existing, nowMs)) {
        throw new SelfImpulseError('CONFLICT', `lock '${key}' lease expired at ${existing.leaseUntil}; re-acquire`)
      }
      const lock: DistributedLock = {
        ...existing,
        leaseUntil: new Date(nowMs + leaseMs).toISOString()
      }
      renewed = lock
      return { locks: { ...current.locks, [key]: lock }, generations: current.generations }
    })
    if (renewed === null) {
      throw new SelfImpulseError('STORAGE_WRITE_FAILED', 'lock renew produced no record')
    }
    return renewed
  }

  /** Release a lease (holder-only). */
  async release(key: string, holder: string, options: { nowMs?: number } = {}): Promise<void> {
    const nowMs = options.nowMs ?? Date.now()
    await this.file.mutate((current: LockDoc): LockDoc => {
      const existing = current.locks[key]
      if (existing === undefined) {
        throw new SelfImpulseError('NOT_FOUND', `lock '${key}' does not exist`)
      }
      if (existing.holder !== holder && !leaseExpired(existing, nowMs)) {
        throw new SelfImpulseError('CONFLICT', `lock '${key}' can only be released by its holder`)
      }
      const locks = { ...current.locks }
      delete locks[key]
      // Generations are kept — fencing tokens must never go backwards.
      return { locks, generations: current.generations }
    })
  }

  /** All live (unexpired) locks. */
  async live(nowMs: number = Date.now()): Promise<DistributedLock[]> {
    const doc = await this.file.read()
    return Object.values(doc.locks)
      .filter((l) => !leaseExpired(l, nowMs))
      .sort((a, b) => a.key.localeCompare(b.key))
  }

  /** All locks including expired ones (the audit view). */
  async all(): Promise<DistributedLock[]> {
    const doc = await this.file.read()
    return Object.values(doc.locks).sort((a, b) => a.key.localeCompare(b.key))
  }

  /**
   * The fencing guard: a write carrying `generation` is only allowed when
   * it is the latest generation for the key. A stale holder that lost its
   * reclaimed lease writes with an older generation and is refused here —
   * the shared record never sees the interleaved write.
   */
  async guard(key: string, generation: number): Promise<void> {
    if (!Number.isInteger(generation) || generation < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'fencing generation must be a positive integer')
    }
    const doc = await this.file.read()
    const latest = doc.generations[key] ?? 0
    if (generation < latest) {
      throw new SelfImpulseError(
        'CONFLICT',
        `fencing token for '${key}' is stale: write carries generation ${generation}, latest is ${latest}`
      )
    }
  }
}

// ---------------------------------------------------------------------------
// Lock manager (client-side convenience over the service)
// ---------------------------------------------------------------------------

/**
 * A lock manager that pairs acquire/renew with automatic renewal timers.
 * Renewals are scheduled with `setTimeout` and cancelled on release —
 * this is the one place the control plane holds in-process timers, and
 * every timer is disposed when the manager closes.
 */
export class LockManager {
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private closed = false

  constructor(
    private readonly service: FleetLockService,
    private readonly holder: string
  ) {}

  /** Acquire a key and start auto-renewal at lease/2 cadence. */
  async acquire(
    key: string,
    coworkerId: string | null,
    leaseMs: number = DEFAULT_LEASE_MS
  ): Promise<DistributedLock> {
    const { lock } = await this.service.acquire(key, this.holder, coworkerId, { leaseMs })
    this.scheduleRenewal(key, leaseMs)
    return lock
  }

  /** Release and stop renewal. */
  async release(key: string): Promise<void> {
    const timer = this.timers.get(key)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.timers.delete(key)
    }
    await this.service.release(key, this.holder).catch(() => undefined)
  }

  /** Stop every timer and release every held key (shutdown path). */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    for (const lock of await this.service.live().catch(() => [] as DistributedLock[])) {
      if (lock.holder === this.holder) {
        await this.service.release(lock.key, this.holder).catch(() => undefined)
      }
    }
  }

  private scheduleRenewal(key: string, leaseMs: number): void {
    const existing = this.timers.get(key)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      void this.service
        .renew(key, this.holder, { leaseMs })
        .then(() => this.scheduleRenewal(key, leaseMs))
        .catch(() => this.timers.delete(key))
    }, Math.max(250, Math.floor(leaseMs / 2)))
    this.timers.set(key, timer)
    // Never keep the process alive for a lease timer.
    if (typeof timer.unref === 'function') timer.unref()
  }
}
