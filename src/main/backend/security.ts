import { safeStorage } from 'electron'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * Backend security.
 *
 *  - Secrets at rest are encrypted with the OS keychain (Electron safeStorage).
 *  - The local gateway requires a bearer token and rejects rebound hosts.
 *  - The "ask" permission actually asks: the renderer is prompted and a denial
 *    is the default when nobody answers.
 *
 */

export const SECRET_KEYS = ['apiKey', 'connectorsApiKey', 'connectorsToken', 'subscriptionToken']

interface StoredSecret {
  enc?: string
  plain?: string
}

export class SecretStore {
  readonly file: string
  private cache: Record<string, StoredSecret> | null = null

  constructor(file: string) {
    this.file = file
  }

  read(): Record<string, StoredSecret> {
    if (this.cache) return this.cache
    let text: string
    try {
      text = readFileSync(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') this.quarantine(error)
      this.cache = {}
      return this.cache
    }
    try {
      const parsed: unknown = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('secret store is not a JSON object')
      }
      this.cache = parsed as Record<string, StoredSecret>
    } catch (error) {
      /* A corrupt file used to read back as {} and the next put overwrote
       * every sealed secret with it. Preserve the bytes instead. */
      this.quarantine(error)
      this.cache = {}
    }
    return this.cache
  }

  /** Move an unreadable secret file aside so the next write cannot destroy it. */
  private quarantine(cause: unknown): void {
    const aside = `${this.file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`
    console.error(
      `[backend-secrets] unreadable secret store ${this.file} — quarantined to ${aside}; continuing empty. Cause:`,
      cause instanceof Error ? cause.message : String(cause)
    )
    try {
      renameSync(this.file, aside)
    } catch {
      console.error(`[backend-secrets] could not quarantine ${this.file}; the next save may overwrite it.`)
    }
  }

  write(data: Record<string, StoredSecret>): void {
    mkdirSync(dirname(this.file), { recursive: true })
    /* Write through a temporary beside the target and rename over it: a crash
       during `writeFileSync` used to leave a truncated JSON file, which reads
       back as `{}` and silently discards every sealed secret. */
    const tmp = `${this.file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, this.file)
    /* Cache only after the bytes are durable: a failed write must not leave
       get() reporting a secret that disappears on the next launch. */
    this.cache = data
  }

  /** Encrypt a value with the OS keychain. Refuses to persist plaintext. */
  put(key: string, value: string): boolean {
    if (!value) {
      this.remove(key)
      return false
    }
    if (!this.canEncrypt()) {
      throw new Error(
        'Secure storage is unavailable, so the secret was not saved. Unlock the OS keychain and try again.'
      )
    }
    const data = { ...this.read() }
    data[key] = { enc: safeStorage.encryptString(value).toString('base64') }
    this.write(data)
    return true
  }

  get(key: string): string {
    const entry = this.read()[key]
    if (!entry) return ''
    if (entry.enc) {
      try {
        return safeStorage.decryptString(Buffer.from(entry.enc, 'base64'))
      } catch {
        return ''
      }
    }
    // Legacy plaintext profiles are re-sealed as soon as the keychain is ready.
    if (entry.plain) {
      if (this.canEncrypt()) {
        try {
          this.put(key, entry.plain)
        } catch {
          /* Keep returning the readable value even if the re-seal fails. */
        }
      }
      return entry.plain
    }
    return ''
  }

  private canEncrypt(): boolean {
    try {
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  remove(key: string): void {
    const data = { ...this.read() }
    delete data[key]
    this.write(data)
  }

  has(key: string): boolean {
    return Boolean(this.read()[key])
  }
}

/**
 * The gateway's bearer token. Generated once per install, stored encrypted, and
 * required on every request — otherwise any process on the machine could drive
 * the agent (which can write files and run commands).
 */
export class GatewayToken {
  private readonly secrets: SecretStore
  private value = ''

  constructor(secrets: SecretStore) {
    this.secrets = secrets
  }

  ensure(): string {
    if (this.value) return this.value
    let token = this.secrets.get('gatewayToken')
    if (!token) {
      token = randomBytes(32).toString('base64url')
      try {
        this.secrets.put('gatewayToken', token)
      } catch {
        /* Keep it in memory: refusing to write plaintext is correct, and a
         * fresh token next launch beats one stored unprotected. */
      }
    }
    this.value = token
    return token
  }

  /** A non-reversible display identifier; the bearer itself never leaves main. */
  fingerprint(): string {
    return createHash('sha256').update(this.ensure()).digest('hex').slice(0, 12)
  }
}

/** A tiny fixed-window rate limiter, per client address. */
export class RateLimiter {
  private readonly windowMs: number
  private readonly max: number
  private readonly hits = new Map<string, { start: number; count: number }>()

  constructor(options: { windowMs?: number; max?: number } = {}) {
    this.windowMs = options.windowMs ?? 60_000
    this.max = options.max ?? 120
  }

  check(key: string): boolean {
    const now = Date.now()
    const entry = this.hits.get(key)
    if (!entry || now > entry.start + this.windowMs) {
      this.hits.set(key, { start: now, count: 1 })
      /* Housekeeping evicts EXPIRED windows only. The old `hits.clear()`
       * at >500 keys reset every counter at once — a flooder creating
       * 501 keys silently reset their own limit (self-DoS bypass). */
      if (this.hits.size > 500) {
        for (const [k, v] of this.hits) {
          if (now > v.start + this.windowMs) this.hits.delete(k)
        }
        /* Still huge (all live windows): drop oldest-inserted entries. */
        while (this.hits.size > 500) {
          const oldest = this.hits.keys().next().value
          if (oldest === undefined) break
          this.hits.delete(oldest)
        }
      }
      return true
    }
    entry.count += 1
    return entry.count <= this.max
  }
}

export interface PermissionRequest {
  name?: string
  description?: string
  args?: unknown
  [key: string]: unknown
}

export interface PermissionAnswer {
  allowed: boolean
  reason: string
}

/**
 * The "ask" permission broker. The tool waits for the user to answer; if
 * nobody answers within the timeout the action is refused.
 */
export class PermissionBroker {
  private readonly emit: (event: string, payload: unknown) => void
  private readonly timeoutMs: number
  private readonly pending = new Map<string, (answer: PermissionAnswer) => void>()

  constructor(options: { emit?: (event: string, payload: unknown) => void; timeoutMs?: number } = {}) {
    this.emit = options.emit ?? (() => {})
    this.timeoutMs = options.timeoutMs ?? 120_000
  }

  ask(request: PermissionRequest): Promise<PermissionAnswer> {
    const id = `perm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve({ allowed: false, reason: 'No answer — refused by default.' })
      }, this.timeoutMs)
      this.pending.set(id, (answer) => {
        clearTimeout(timer)
        this.pending.delete(id)
        resolve({ allowed: Boolean(answer?.allowed), reason: answer?.reason || '' })
      })
      this.emit('permission:request', { id, ...request })
    })
  }

  answer(id: string, allowed: boolean, reason = ''): { ok: boolean } {
    const resolver = this.pending.get(id)
    if (!resolver) return { ok: false }
    resolver({ allowed, reason })
    return { ok: true }
  }
}

/** Reject anything that is not a plain, safe identifier (skill slugs, refs…). */
const SAFE_REF = /^[A-Za-z0-9@._\-/:]{1,160}$/

export function isSafeRef(ref: unknown): boolean {
  return typeof ref === 'string' && SAFE_REF.test(ref) && !ref.includes('..')
}

/**
 * Names whose value is a credential. Broad on purpose: the old list named six
 * vendors, so an `AWS_SECRET_ACCESS_KEY`, an `AZURE_CLIENT_SECRET` or a
 * `GITLAB_TOKEN` in the parent environment was handed intact to every child
 * process the agent spawns.
 */
const SECRET_NAME =
  /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|PRIVATE|AUTH|BEARER|SIGNATURE)/i

/**
 * Variables that look secret-shaped but are environment plumbing, not
 * credentials. Kept so a child process can still find its session and display.
 */
const ENV_ALLOW = new Set([
  'SSH_AUTH_SOCK',
  'GPG_AGENT_INFO',
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_SESSION_TYPE',
  'XDG_SESSION_ID',
  'SESSIONNAME',
  'COLORTERM'
])

/** Strip credentials from an environment before handing it to a child process. */
export function scrubEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (!ENV_ALLOW.has(key) && SECRET_NAME.test(key)) continue
    env[key] = value
  }
  return { ...env, ...extra }
}

export function secretFileExists(file: string): boolean {
  return existsSync(file)
}
