/**
 * SelfImpulse — unified security composition.
 *
 * One object owns the app's "unlocked" state and every secret-holding service
 * behind it. `unlock(passphrase)` opens all attached services in order, all or
 * nothing: if one refuses, the ones already opened are closed again before the
 * error is rethrown. `lock(reason)` closes them in reverse order and is driven
 * by the {@link AppLockController} (idle, suspend, hidden window, explicit
 * user request).
 *
 * What is composed here are the real services of this app, not copies:
 *
 * - the encrypted credential vault (`src/main/security/vault.ts`) through
 *   {@link vaultService} — its key is OS/device bound, so it ignores the
 *   passphrase, but it is still gated by the shell's unlock state;
 * - the password-locked secured memory (`src/main/services/secureMemory.ts`)
 *   through {@link passwordLockedService};
 * - anything else that can honestly answer `unlock(passphrase)` / `lock()`,
 *   attached as an {@link UnlockableService}.
 *
 * The shell also keeps a bounded, sequenced audit tail of unlock/lock
 * transitions (never secret material) that the IPC plan exposes to the UI.
 */

import { resolveClock, type Clock } from '../security/clock'
import { AppLockController, type LockReason, type LockTimerHost } from './appLock'
import {
  SecurityShellError,
  invalidPlanError,
  lockedError,
  serviceUnavailableError
} from './errors'

// ---------------------------------------------------------------------------
// Service port
// ---------------------------------------------------------------------------

/**
 * A service the shell can open with the master passphrase and close again.
 *
 * `unlock` must be all-or-nothing per service; `lock` must drop key material
 * and be safe to call when the service is already closed.
 */
export interface UnlockableService {
  readonly name: string
  /**
   * `full` when lock() really discards key material, `gate-only` when the
   * service cannot be closed in-process and the shell can only stop routing
   * to it. Reported in the status so the difference is never implied away.
   */
  readonly lockCapability?: 'full' | 'gate-only'
  unlock(passphrase: string): Promise<void>
  lock(): void | Promise<void>
}

/** The subset of the credential vault the shell needs (the real Vault fits). */
export interface SecretStoreLike {
  init(): Promise<void>
  get(key: string): Promise<string | null>
  set(key: string, secret: string): Promise<void>
  delete(key: string): Promise<boolean>
  has(key: string): Promise<boolean>
  list(): Promise<Array<{ key: string; updatedAt: string }>>
  status(): { unlocked: boolean; entries: number; backend: string }
  /** Present on stores that can drop their key; the shipped Vault has none yet. */
  lock?(): void
}

/** A password-locked store shaped like the secured memory service. */
export interface PasswordLockedStore {
  unlock(password: string): Promise<unknown>
  lock(): void
}

/**
 * Wrap the credential vault as a shell service.
 *
 * The shipped vault derives its key from the OS keychain or a device key file,
 * so it has no passphrase of its own: `unlock` initializes it and the master
 * passphrase is intentionally not its key. What the shell adds is the routing
 * gate and the lock ordering. When the vault grows a `lock()`, the service
 * reports `full`; until then `gate-only` is the honest label.
 */
export function vaultService(vault: SecretStoreLike, name = 'secret-vault'): UnlockableService {
  return {
    name,
    lockCapability: typeof vault.lock === 'function' ? 'full' : 'gate-only',
    async unlock(_passphrase: string): Promise<void> {
      await vault.init()
    },
    lock(): void {
      vault.lock?.()
    }
  }
}

/** Wrap a password-locked store (secured memory) as a shell service. */
export function passwordLockedService(store: PasswordLockedStore, name = 'secured-memory'): UnlockableService {
  return {
    name,
    lockCapability: 'full',
    async unlock(passphrase: string): Promise<void> {
      await store.unlock(passphrase)
    },
    lock(): void {
      store.lock()
    }
  }
}

// ---------------------------------------------------------------------------
// Audit tail
// ---------------------------------------------------------------------------

export type SecurityShellAuditType = 'unlock' | 'lock' | 'lock-failed' | 'unlock-failed'

/** One recorded transition; no secret ever enters this record. */
export interface SecurityShellAuditEvent {
  readonly seq: number
  readonly at: number
  readonly type: SecurityShellAuditType
  readonly reason?: LockReason
  /** Human summary (service name + failure message), never key material. */
  readonly detail?: string
}

/** Per-service view of the shell state. */
export interface SecurityShellServiceStatus {
  readonly name: string
  readonly unlocked: boolean
  readonly lockCapability: 'full' | 'gate-only'
}

export interface SecurityShellStatus {
  readonly locked: boolean
  readonly lockedReason: LockReason | null
  readonly services: readonly SecurityShellServiceStatus[]
  readonly auditHead: number
}

// ---------------------------------------------------------------------------
// The shell
// ---------------------------------------------------------------------------

export interface SecurityShellOptions {
  /** Services opened by unlock(), in order, and closed in reverse order. */
  readonly services?: readonly UnlockableService[]
  /** Direct handle for typed vault access through {@link SecurityShell.withVault}. */
  readonly vault?: SecretStoreLike
  /** Idle timeout for the lock watchdog; 0 disables it. Default 5 min. */
  readonly idleTimeoutMs?: number
  /** Lock when the window hides. Default true. */
  readonly lockOnHidden?: boolean
  /** Minimum passphrase length; never below 8. Default 8. */
  readonly minPassphraseLength?: number
  /** Events retained in the audit tail. Default 500. */
  readonly auditLimit?: number
  readonly clock?: Clock
  readonly timer?: LockTimerHost
}

const PASSPHRASE_FLOOR = 8
const PASSPHRASE_CEILING = 1024
const DEFAULT_AUDIT_LIMIT = 500

export class SecurityShell {
  readonly #services: readonly UnlockableService[]
  readonly #servicesByName: ReadonlyMap<string, UnlockableService>
  readonly #vault: SecretStoreLike | undefined
  readonly #minPassphraseLength: number
  readonly #auditLimit: number
  readonly #clock: Clock
  readonly #lock: AppLockController
  readonly #events: SecurityShellAuditEvent[] = []
  readonly #unlockedServices = new Set<string>()

  #unlocked = false
  #unlockedAt: number | null = null
  #lockedReason: LockReason | null = 'startup'
  #openOrder: string[] = []
  #seq = 0

  constructor(options: SecurityShellOptions = {}) {
    const services = options.services ?? []
    const byName = new Map<string, UnlockableService>()
    for (const service of services) {
      if (typeof service?.name !== 'string' || service.name.length === 0) {
        throw invalidPlanError('every service needs a non-empty name')
      }
      if (byName.has(service.name)) {
        throw invalidPlanError(`service ${service.name} is attached twice`, { service: service.name })
      }
      if (typeof service.unlock !== 'function' || typeof service.lock !== 'function') {
        throw invalidPlanError(`service ${service.name} must implement unlock() and lock()`, {
          service: service.name
        })
      }
      byName.set(service.name, service)
    }

    const min = options.minPassphraseLength ?? PASSPHRASE_FLOOR
    if (!Number.isInteger(min) || min < PASSPHRASE_FLOOR || min > PASSPHRASE_CEILING) {
      throw invalidPlanError(`minPassphraseLength must be an integer in [${PASSPHRASE_FLOOR}, ${PASSPHRASE_CEILING}]`, {
        minPassphraseLength: min
      })
    }
    const auditLimit = options.auditLimit ?? DEFAULT_AUDIT_LIMIT
    if (!Number.isInteger(auditLimit) || auditLimit < 1) {
      throw invalidPlanError('auditLimit must be a positive integer', { auditLimit })
    }

    this.#services = [...services]
    this.#servicesByName = byName
    this.#vault = options.vault
    this.#minPassphraseLength = min
    this.#auditLimit = auditLimit
    this.#clock = resolveClock(options.clock)
    this.#lock = new AppLockController({
      doLock: (reason) => this.#close(reason),
      idleTimeoutMs: options.idleTimeoutMs,
      lockOnHidden: options.lockOnHidden,
      clock: this.#clock,
      timer: options.timer
    })
  }

  get isUnlocked(): boolean {
    return this.#unlocked
  }

  get appLock(): AppLockController {
    return this.#lock
  }

  /** The shell's clock reading (the same clock the lock controller uses). */
  now(): number {
    return this.#clock.now()
  }

  /**
   * Open every attached service with one passphrase.
   *
   * Resolves with the unlock timestamp. On any service failure, everything
   * opened so far is closed in reverse order and the error is rethrown as a
   * typed `unlock-failed` carrying the failing service and rollback outcome.
   */
  async unlock(passphrase: string): Promise<number> {
    if (this.#unlocked) {
      throw new SecurityShellError('already-unlocked', 'CONFLICT', 'the security shell is already unlocked; lock it first')
    }
    this.#assertPassphraseShape(passphrase)

    const opened: string[] = []
    for (const service of this.#services) {
      try {
        await service.unlock(passphrase)
      } catch (error) {
        const rollbackFailures: string[] = []
        for (const name of [...opened].reverse()) {
          this.#unlockedServices.delete(name)
          try {
            await this.#servicesByName.get(name)?.lock()
          } catch {
            rollbackFailures.push(name)
          }
        }
        const message = error instanceof Error ? error.message : String(error)
        this.#append({ type: 'unlock-failed', detail: `${service.name}: ${message}` })
        throw new SecurityShellError('unlock-failed', 'INTERNAL', `unlock failed at ${service.name}: ${message}`, {
          service: service.name,
          rollbackFailures
        })
      }
      opened.push(service.name)
      this.#unlockedServices.add(service.name)
    }

    this.#unlocked = true
    this.#unlockedAt = this.#clock.now()
    this.#lockedReason = null
    this.#openOrder = opened
    this.#lock.markUnlocked()
    this.#append({ type: 'unlock' })
    return this.#unlockedAt
  }

  /**
   * Lock through the controller: idempotent while locked, coalesced while a
   * wipe is in flight. Resolves once the wipe settled.
   */
  async lock(reason: LockReason = 'user'): Promise<void> {
    await this.#lock.lock(reason)
  }

  /** User activity heartbeat for the idle watchdog. */
  activity(): void {
    this.#lock.activity()
  }

  /** Run an operation against the vault only while the shell is unlocked. */
  async withVault<T>(operation: (vault: SecretStoreLike) => T | Promise<T>): Promise<T> {
    if (!this.#unlocked) throw lockedError('the security shell')
    if (this.#vault === undefined) throw serviceUnavailableError('the secret store')
    return await operation(this.#vault)
  }

  status(): SecurityShellStatus {
    return {
      locked: !this.#unlocked,
      lockedReason: this.#lockedReason,
      services: this.#services.map((service) => ({
        name: service.name,
        unlocked: this.#unlockedServices.has(service.name),
        lockCapability: service.lockCapability ?? 'full'
      })),
      auditHead: this.#seq
    }
  }

  /** Read the audit tail: events with `seq >= fromSeq`, at most `limit`. */
  auditTail(fromSeq = 0, limit = 100): { events: readonly SecurityShellAuditEvent[]; head: number } {
    if (!Number.isInteger(fromSeq) || fromSeq < 0) {
      throw new SecurityShellError('invalid-payload', 'INVALID_INPUT', 'fromSeq must be a non-negative integer', {
        fromSeq
      })
    }
    if (!Number.isInteger(limit) || limit < 1) {
      throw new SecurityShellError('invalid-payload', 'INVALID_INPUT', 'limit must be a positive integer', { limit })
    }
    return {
      events: this.#events.filter((event) => event.seq >= fromSeq).slice(0, limit),
      head: this.#seq
    }
  }

  /** Stop the watchdog and drop lock listeners. */
  dispose(): void {
    this.#lock.dispose()
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  #assertPassphraseShape(passphrase: string): void {
    if (typeof passphrase !== 'string') {
      throw new SecurityShellError('bad-passphrase', 'INVALID_INPUT', 'passphrase must be a string')
    }
    if (passphrase.includes('\0')) {
      throw new SecurityShellError('bad-passphrase', 'INVALID_INPUT', 'passphrase must not contain NUL')
    }
    if (passphrase.length < this.#minPassphraseLength) {
      throw new SecurityShellError('bad-passphrase', 'INVALID_INPUT', 'passphrase is too short', {
        minLength: this.#minPassphraseLength
      })
    }
    if (passphrase.length > PASSPHRASE_CEILING) {
      throw new SecurityShellError('bad-passphrase', 'INVALID_INPUT', 'passphrase is too long', {
        maxLength: PASSPHRASE_CEILING
      })
    }
  }

  /**
   * The controller's wipe callback. State flips to locked first (fail closed),
   * then every opened service is closed in reverse order; failures are
   * reported but never flip the state back.
   */
  async #close(reason: LockReason): Promise<void> {
    this.#unlocked = false
    this.#unlockedAt = null
    this.#lockedReason = reason
    const opened = [...this.#openOrder].reverse()
    this.#openOrder = []

    const failures: string[] = []
    for (const name of opened) {
      this.#unlockedServices.delete(name)
      const service = this.#servicesByName.get(name)
      if (!service) continue
      try {
        await service.lock()
      } catch {
        failures.push(name)
      }
    }

    if (failures.length > 0) {
      this.#append({ type: 'lock-failed', reason, detail: failures.join(', ') })
      throw new SecurityShellError('lock-failed', 'INTERNAL', `lock failed for ${failures.join(', ')}`, {
        reason,
        failed: failures
      })
    }
    this.#append({ type: 'lock', reason })
  }

  #append(event: Omit<SecurityShellAuditEvent, 'seq' | 'at'>): void {
    this.#seq += 1
    this.#events.push({ seq: this.#seq, at: this.#clock.now(), ...event })
    if (this.#events.length > this.#auditLimit) {
      this.#events.splice(0, this.#events.length - this.#auditLimit)
    }
  }
}
