/**
 * Secured Memory — the password-locked credential vault.
 *
 * A second memory beside plain memory, for the one class of thing plain
 * memory must never hold: login credentials the person states in chat. The
 * file on disk is ciphertext only:
 *
 *   <root>/secure-memory/vault.enc.json
 *   { version: 1,
 *     kdf:    { salt (base64), N, r, p },
 *     cipher: { iv, tag, data } }                     (all base64)
 *
 * scrypt (N=32768, r=8, p=1, 32-byte key) derives the key from the vault
 * password; AES-256-GCM seals JSON `{ entries }` where each entry is
 * { id, label, username?, secret, notes?, createdAt, updatedAt }.
 *
 * Locked by default at boot (only the file's existence is known until a
 * password is entered). init()/unlock() populate the in-memory key + entry
 * cache; lock() zeroes the key and drops the cache. Every mutation
 * re-encrypts the whole payload with a fresh IV and rewrites the file
 * atomically (see ../atomic).
 *
 * Boundary that matters: nothing here ever hands a secret back out.
 * list()/add()/update() return views WITHOUT the secret field, and there is
 * deliberately no reveal/read-secret method — a stored credential can be
 * labelled and listed, never read into model context through this service.
 *
 * A corrupt vault file is never silently deleted or overwritten: unlock()
 * and init() refuse with a typed error that says the vault cannot be
 * opened, and the bytes on disk are left exactly as found.
 */
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import { existsSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId, nowIso } from '../util'
import type {
  SecureMemoryAddInput,
  SecureMemoryEntryView,
  SecureMemoryStatus,
  SecureMemoryUpdateInput
} from '@shared/types'

const scryptAsync = promisify(scrypt) as unknown as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number }
) => Promise<Buffer>

const ALGORITHM = 'aes-256-gcm'
const KEY_BYTES = 32
const SALT_BYTES = 16
const IV_BYTES = 12
const KDF_DEFAULTS = { N: 32768, r: 8, p: 1 } as const
/** N=32768,r=8 needs ~34 MiB; Node's 32 MiB default maxmem would refuse it. */
const SCRYPT_MAXMEM = 128 * 1024 * 1024

/* ── Typed errors ────────────────────────────────────────────────────────── */

export class SecureMemoryError extends Error {
  override readonly name: string = 'SecureMemoryError'
}

/** The chosen vault password does not meet the policy. */
export class SecureMemoryPolicyError extends SecureMemoryError {
  override readonly name = 'SecureMemoryPolicyError'
}

/** An operation needed the vault, but it is locked. */
export class SecureMemoryLockedError extends SecureMemoryError {
  override readonly name = 'SecureMemoryLockedError'
  constructor(
    message = 'Secured Memory is locked. Unlock it with its password before using it.'
  ) {
    super(message)
  }
}

/** unlock() could not authenticate the vault with the supplied password. */
export class SecureMemoryIncorrectPasswordError extends SecureMemoryError {
  override readonly name = 'SecureMemoryIncorrectPasswordError'
  constructor(message = 'Incorrect password. Secured Memory could not be unlocked with that password.') {
    super(message)
  }
}

/**
 * The vault file exists but cannot be opened (unreadable, malformed, or its
 * plaintext is not a valid entries payload). The file is left untouched.
 */
export class SecureMemoryCorruptError extends SecureMemoryError {
  override readonly name = 'SecureMemoryCorruptError'
  constructor(detail?: string) {
    super(
      `Secured Memory cannot be opened: the vault file is corrupt or unreadable${
        detail ? ` (${detail})` : ''
      }. It was left unchanged — nothing was deleted or overwritten.`
    )
  }
}

/** update() named an entry id that does not exist. */
export class SecureMemoryNotFoundError extends SecureMemoryError {
  override readonly name = 'SecureMemoryNotFoundError'
}

/* ── Storage shapes ──────────────────────────────────────────────────────── */

interface SecureMemoryEntry {
  id: string
  label: string
  username?: string
  secret: string
  notes?: string
  createdAt: string
  updatedAt: string
}

interface VaultFile {
  version: 1
  kdf: { salt: string; N: number; r: number; p: number }
  cipher: { iv: string; tag: string; data: string }
}

function toView(entry: SecureMemoryEntry): SecureMemoryEntryView {
  // The view is built field by field so `secret` cannot leak by accident:
  // SecureMemoryEntryView has no secret field at all.
  return {
    id: entry.id,
    label: entry.label,
    ...(entry.username !== undefined ? { username: entry.username } : {}),
    ...(entry.notes !== undefined ? { notes: entry.notes } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    hasSecret: true
  }
}

/** Vault password policy: at least 8 characters, one letter, one digit. */
export function validateSecureMemoryPassword(password: string): void {
  const value = String(password ?? '')
  if (value.length < 8) {
    throw new SecureMemoryPolicyError(
      'Secured Memory password must be at least 8 characters long. Use at least 8 characters with at least one letter and one digit.'
    )
  }
  if (!/[A-Za-z]/.test(value)) {
    throw new SecureMemoryPolicyError(
      'Secured Memory password must include at least one letter. Use at least 8 characters with at least one letter and one digit.'
    )
  }
  if (!/\d/.test(value)) {
    throw new SecureMemoryPolicyError(
      'Secured Memory password must include at least one digit. Use at least 8 characters with at least one letter and one digit.'
    )
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Parse and shape-check a vault file. Anything off-shape is reported as
 * corrupt (cannot be opened), never as a wrong password: a wrong password
 * only reveals itself at AES-GCM authentication, after the shape checked out.
 */
function parseVaultFile(raw: string): VaultFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new SecureMemoryCorruptError('not valid JSON')
  }
  if (!isRecord(parsed) || parsed.version !== 1) {
    throw new SecureMemoryCorruptError('unexpected vault format or version')
  }
  const kdf = isRecord(parsed.kdf) ? parsed.kdf : null
  const cipher = isRecord(parsed.cipher) ? parsed.cipher : null
  const salt = typeof kdf?.salt === 'string' ? kdf.salt : ''
  const N = typeof kdf?.N === 'number' ? kdf.N : NaN
  const r = typeof kdf?.r === 'number' ? kdf.r : NaN
  const p = typeof kdf?.p === 'number' ? kdf.p : NaN
  const iv = typeof cipher?.iv === 'string' ? cipher.iv : ''
  const tag = typeof cipher?.tag === 'string' ? cipher.tag : ''
  const data = typeof cipher?.data === 'string' ? cipher.data : ''
  // Bounds on attacker-controlled KDF params: a swapped-in file must not be
  // able to ask scrypt for gigabytes before authentication even runs.
  const nOk = Number.isInteger(N) && N >= 1024 && N <= 2 ** 20 && (N & (N - 1)) === 0
  const rOk = Number.isInteger(r) && r >= 1 && r <= 32
  const pOk = Number.isInteger(p) && p >= 1 && p <= 32
  if (!salt || !iv || !tag || !data || !nOk || !rOk || !pOk) {
    throw new SecureMemoryCorruptError('missing or invalid kdf/cipher fields')
  }
  if (
    Buffer.from(salt, 'base64').length === 0 ||
    Buffer.from(iv, 'base64').length < 12 ||
    Buffer.from(tag, 'base64').length !== 16 ||
    Buffer.from(data, 'base64').length === 0
  ) {
    throw new SecureMemoryCorruptError('cipher fields are not valid base64')
  }
  return { version: 1, kdf: { salt, N, r, p }, cipher: { iv, tag, data } }
}

function parseEntries(plaintext: string): SecureMemoryEntry[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(plaintext)
  } catch {
    throw new SecureMemoryCorruptError('decrypted payload is not valid JSON')
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) {
    throw new SecureMemoryCorruptError('decrypted payload has no entries list')
  }
  const entries: SecureMemoryEntry[] = []
  for (const raw of parsed.entries as unknown[]) {
    if (
      !isRecord(raw) ||
      typeof raw.id !== 'string' ||
      typeof raw.label !== 'string' ||
      typeof raw.secret !== 'string' ||
      typeof raw.createdAt !== 'string' ||
      typeof raw.updatedAt !== 'string'
    ) {
      throw new SecureMemoryCorruptError('an entry is missing required fields')
    }
    entries.push({
      id: raw.id,
      label: raw.label,
      ...(typeof raw.username === 'string' ? { username: raw.username } : {}),
      secret: raw.secret,
      ...(typeof raw.notes === 'string' ? { notes: raw.notes } : {}),
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt
    })
  }
  return entries
}

/* ── Credential detection in user text ─────────────────────────────────────
 *
 * A "credential statement" is a password assignment
 * (`password|passwd|pwd|passcode` + is|:|= + token) — or an
 * email/password pair (`someone@example.com:Secret123`). Detection for
 * *storage* additionally requires an identifier near the password (an email
 * address, or a gmail/email/login/username/id/account word in the same
 * sentence): that is what makes it a login credential the person is handing
 * over, rather than prose about passwords. Detection for *stripping* is
 * wider — any password assignment is found, stored or not, so the caller
 * can always keep it out of plain memory. */

const PASSWORD_ASSIGNMENT_RE = /\b(password|passwd|pwd|passcode)\s*(?:is|:|=)\s*(\S{3,})/gi
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
const EMAIL_PASSWORD_PAIR_RE = /([\w.+-]+@[\w-]+(?:\.[\w-]+)+)\s*(?:[:/]\s*|[-\u2013]\s+)(\S{3,})/g
const USERNAME_ASSIGNMENT_RE =
  /\b(?:username|user\s*name|login(?:\s*id)?|user|id)\s*(?:is|:|=)\s*(\S{3,})/i
const IDENTIFIER_NEARBY_RE = /\b(gmail|email|login|username|user|id|account)\b/i
const KNOWN_SERVICES = [
  'gmail', 'outlook', 'hotmail', 'yahoo', 'icloud', 'google', 'github', 'gitlab',
  'amazon', 'facebook', 'instagram', 'linkedin', 'discord', 'telegram',
  'whatsapp', 'apple', 'microsoft', 'netflix', 'spotify', 'bank'
]
const LABEL_STOPWORDS = new Set([
  'i', 'my', 'the', 'a', 'an', 'and', 'is', 'for', 'to', 'login', 'email',
  'username', 'user', 'id', 'account', 'password', 'passwd', 'pwd', 'passcode'
])

/** Trim tokenising debris (quotes, trailing sentence punctuation) off a captured word. */
function cleanToken(token: string): string {
  return token.replace(/^["'`([{<]+/, '').replace(/["'`)\]}>.,;:!?]+$/, '')
}

function sentenceBounds(text: string, index: number): [number, number] {
  const start = Math.max(
    text.lastIndexOf('\n', index - 1),
    text.lastIndexOf('. ', index - 1) + 1,
    text.lastIndexOf('! ', index - 1) + 1,
    text.lastIndexOf('? ', index - 1) + 1
  )
  const rest = text.slice(index)
  // Sentence-final punctuation only: a dot followed by space/end, so the
  // dots inside an email address or a hostname do not end the sentence.
  const endRelative = rest.search(/[\n.!?](?=\s|$)/)
  const end = endRelative === -1 ? text.length : index + endRelative
  return [Math.max(0, start), end]
}

/**
 * Label from the nearest service word before the credential: a known service
 * name first ("gmail" → "Gmail"), else the nearest capitalised word in the
 * sentence so far, else the generic "Credentials".
 */
function deriveLabel(prefix: string): string {
  let label: string | undefined
  let bestIndex = -1
  const lower = prefix.toLowerCase()
  for (const service of KNOWN_SERVICES) {
    const at = lower.lastIndexOf(service)
    if (at > bestIndex) {
      bestIndex = at
      label = service.charAt(0).toUpperCase() + service.slice(1)
    }
  }
  if (label) return label
  const capitalised = [...prefix.matchAll(/\b([A-Z][A-Za-z0-9]*)\b/g)]
  for (let i = capitalised.length - 1; i >= 0; i -= 1) {
    const word = capitalised[i]![1]!
    if (word.length >= 3 && !LABEL_STOPWORDS.has(word.toLowerCase())) return word
  }
  return 'Credentials'
}

interface DetectedCredential {
  label: string
  username?: string
  secret: string
  /** True when an identifier sits near the password (see the note above). */
  storable: boolean
}

interface CredentialScan {
  /** Any credential pattern at all — the caller's cue to strip. */
  found: boolean
  credentials: DetectedCredential[]
}

function scanCredentials(text: string): CredentialScan {
  const source = String(text ?? '')
  const credentials: DetectedCredential[] = []

  for (const match of source.matchAll(PASSWORD_ASSIGNMENT_RE)) {
    const secret = cleanToken(match[2]!)
    if (secret.length < 3) continue
    const index = match.index
    const [start, end] = sentenceBounds(source, index)
    const sentence = source.slice(start, end)
    const email = sentence.match(EMAIL_RE)?.[0]
    const usernameAssignment = sentence.match(USERNAME_ASSIGNMENT_RE)
    const assignedUsername = usernameAssignment
      ? cleanToken(usernameAssignment[1]!)
      : undefined
    const username =
      email ?? (assignedUsername && assignedUsername.length >= 3 ? assignedUsername : undefined)
    const storable = Boolean(
      email || username || IDENTIFIER_NEARBY_RE.test(sentence)
    )
    credentials.push({
      label: deriveLabel(source.slice(start, index)),
      ...(username ? { username } : {}),
      secret,
      storable
    })
  }

  if (!credentials.length) {
    for (const match of source.matchAll(EMAIL_PASSWORD_PAIR_RE)) {
      const secret = cleanToken(match[2]!)
      if (secret.length < 3) continue
      const [start] = sentenceBounds(source, match.index)
      credentials.push({
        label: deriveLabel(source.slice(start, match.index)),
        username: match[1]!,
        secret,
        storable: true
      })
    }
  }

  return { found: credentials.length > 0, credentials }
}

/* ── The service ─────────────────────────────────────────────────────────── */

export class SecureMemoryService {
  /** Derived vault key + salt while unlocked; null means locked. */
  private key: Buffer | null = null
  private salt: Buffer | null = null
  private kdfParams: { N: number; r: number; p: number } = { ...KDF_DEFAULTS }
  private entries: SecureMemoryEntry[] = []
  /** When the vault was last unlocked (epoch ms); proof-of-password freshness. */
  private lastUnlockedAtMs: number | null = null
  /** Serializes vault mutations; see mutate(). */
  private mutations: Promise<unknown> = Promise.resolve()
  /**
   * Bumped by lock(). A mutation captures it when scheduled and refuses to
   * publish its result if the vault was locked while it was in flight, so a
   * slow write can never repopulate a locked vault's entry cache.
   */
  private generation = 0

  /**
   * @param rootOverride Data root for tests (the analogue of
   *   `getPaths().root`); the vault lives at `<root>/secure-memory/vault.enc.json`.
   *   Omit in production to resolve through getPaths() lazily.
   */
  constructor(private readonly rootOverride?: string) {}

  private vaultPath(): string {
    const root = this.rootOverride ?? getPaths().root
    return join(root, 'secure-memory', 'vault.enc.json')
  }

  private initializedOnDisk(): boolean {
    try {
      return existsSync(this.vaultPath())
    } catch {
      return false
    }
  }

  status(): SecureMemoryStatus {
    return { initialized: this.initializedOnDisk(), locked: this.key === null }
  }

  private requireUnlocked(): Buffer {
    if (this.key === null) throw new SecureMemoryLockedError()
    return this.key
  }

  private async deriveKey(password: string, salt: Buffer, params: { N: number; r: number; p: number }): Promise<Buffer> {
    const key = (await scryptAsync(String(password ?? ''), salt, KEY_BYTES, {
      N: params.N,
      r: params.r,
      p: params.p,
      maxmem: SCRYPT_MAXMEM
    })) as Buffer
    return key
  }

  /** Encrypt `entries` under the derived key and atomically replace the file. */
  private async persist(entries: SecureMemoryEntry[]): Promise<void> {
    const key = this.requireUnlocked()
    if (this.salt === null) throw new SecureMemoryLockedError()
    const iv = randomBytes(IV_BYTES)
    const cipher = createCipheriv(ALGORITHM, key, iv)
    const data = Buffer.concat([
      cipher.update(JSON.stringify({ entries }), 'utf8'),
      cipher.final()
    ])
    const tag = cipher.getAuthTag()
    const file: VaultFile = {
      version: 1,
      kdf: {
        salt: this.salt.toString('base64'),
        N: this.kdfParams.N,
        r: this.kdfParams.r,
        p: this.kdfParams.p
      },
      cipher: {
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
        data: data.toString('base64')
      }
    }
    await atomicWriteFile(this.vaultPath(), JSON.stringify(file, null, 2), { mode: 0o600 })
  }

  /**
   * Commit a mutation: persist first, swap the cache only on success, so a
   * failed write never leaves memory claiming an entry disk does not hold.
   * A lock that happened while the write was in flight wins: the cache is not
   * repopulated and the caller is told the vault locked under it.
   */
  private async commit(next: SecureMemoryEntry[], generation: number): Promise<void> {
    await this.persist(next)
    if (generation !== this.generation || this.key === null) {
      throw new SecureMemoryLockedError(
        'Secured Memory was locked while the change was being saved; the change was not applied to the open vault.'
      )
    }
    this.entries = next
  }

  /**
   * Run one read-modify-write at a time. Two windows (or a double-clicked
   * save) can invoke the vault doors concurrently; without this queue both
   * mutations read the same entries and the later write silently dropped the
   * earlier one. The change callback sees the entries as of its own turn.
   */
  private mutate<T>(
    change: (entries: SecureMemoryEntry[]) => { next: SecureMemoryEntry[]; result: T }
  ): Promise<T> {
    const generation = this.generation
    const run = this.mutations.then(async () => {
      if (generation !== this.generation) throw new SecureMemoryLockedError()
      const { next, result } = change(this.entries)
      if (next !== this.entries) await this.commit(next, generation)
      /* Even a mutation that wrote nothing must not report success from a
         vault that locked while it was running. */
      if (generation !== this.generation) throw new SecureMemoryLockedError()
      return result
    })
    this.mutations = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /**
   * Create the vault with a new password (policy: ≥8 chars, a letter, a
   * digit). Refuses when a vault already exists — an existing or corrupt
   * file is never silently overwritten; unlock it (or fix it) instead.
   */
  async init(password: string): Promise<SecureMemoryStatus> {
    validateSecureMemoryPassword(password)
    if (this.initializedOnDisk()) {
      let raw: string
      try {
        raw = await fs.readFile(this.vaultPath(), 'utf8')
      } catch {
        throw new SecureMemoryCorruptError('the existing vault file cannot be read')
      }
      // Throws SecureMemoryCorruptError when the existing file is unreadable
      // as a vault at all; a well-formed vault means "already initialized".
      parseVaultFile(raw)
      throw new SecureMemoryError(
        'Secured Memory is already initialized. Unlock it with its password instead of creating a new one.'
      )
    }
    const salt = randomBytes(SALT_BYTES)
    const key = await this.deriveKey(password, salt, KDF_DEFAULTS)
    this.key = key
    this.lastUnlockedAtMs = Date.now()
    this.salt = salt
    this.kdfParams = { ...KDF_DEFAULTS }
    this.entries = []
    try {
      await this.persist(this.entries)
    } catch (error) {
      this.lock()
      throw error
    }
    return this.status()
  }

  /**
   * Open an existing vault. Wrong password → SecureMemoryIncorrectPasswordError;
   * a file that cannot be read or parsed → SecureMemoryCorruptError (and the
   * file is left byte-for-byte unchanged either way).
   */
  async unlock(password: string): Promise<SecureMemoryStatus> {
    if (!this.initializedOnDisk()) {
      throw new SecureMemoryError(
        'Secured Memory is not initialized yet. Create a Secured Memory password first.'
      )
    }
    let raw: string
    try {
      raw = await fs.readFile(this.vaultPath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new SecureMemoryError(
          'Secured Memory is not initialized yet. Create a Secured Memory password first.'
        )
      }
      throw new SecureMemoryCorruptError('the vault file cannot be read')
    }
    const file = parseVaultFile(raw)
    const salt = Buffer.from(file.kdf.salt, 'base64')
    const params = { N: file.kdf.N, r: file.kdf.r, p: file.kdf.p }
    const key = await this.deriveKey(password, salt, params)
    let plaintext: string
    try {
      const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(file.cipher.iv, 'base64'))
      decipher.setAuthTag(Buffer.from(file.cipher.tag, 'base64'))
      plaintext = Buffer.concat([
        decipher.update(Buffer.from(file.cipher.data, 'base64')),
        decipher.final()
      ]).toString('utf8')
    } catch {
      key.fill(0)
      throw new SecureMemoryIncorrectPasswordError()
    }
    let entries: SecureMemoryEntry[]
    try {
      entries = parseEntries(plaintext)
    } catch (error) {
      key.fill(0)
      throw error
    }
    this.key = key
    this.lastUnlockedAtMs = Date.now()
    this.salt = salt
    this.kdfParams = params
    this.entries = entries
    return this.status()
  }

  /**
   * True when the vault is unlocked AND was unlocked (password knowledge
   * proven) within `windowMs`. This is the freshness signal the kill-switch
   * release proof consumes: a bare "vault happens to be open" from long ago
   * is not a fresh re-authentication.
   */
  recentlyUnlocked(windowMs = 10 * 60_000): boolean {
    return (
      this.key !== null &&
      this.lastUnlockedAtMs !== null &&
      Date.now() - this.lastUnlockedAtMs <= windowMs
    )
  }

  /** Zero the derived key and drop the entry cache. Idempotent. */
  lock(): SecureMemoryStatus {
    /* Invalidate every mutation already scheduled: when its write finishes it
       must not put entries back into a vault that is now locked. */
    this.generation += 1
    this.key?.fill(0)
    this.key = null
    this.lastUnlockedAtMs = null
    this.salt = null
    this.entries = []
    return this.status()
  }

  /** Entry views without secrets. Throws SecureMemoryLockedError when locked. */
  async list(): Promise<SecureMemoryEntryView[]> {
    this.requireUnlocked()
    return this.entries.map(toView)
  }

  async add(input: SecureMemoryAddInput): Promise<SecureMemoryEntryView> {
    this.requireUnlocked()
    const label = String(input?.label ?? '').trim()
    const secret = String(input?.secret ?? '')
    if (!label) throw new SecureMemoryError('A Secured Memory entry needs a label (for example "Gmail").')
    if (!secret) throw new SecureMemoryError('A Secured Memory entry needs the secret to store.')
    const now = nowIso()
    const entry: SecureMemoryEntry = {
      id: newId('sec'),
      label,
      ...(input.username?.trim() ? { username: input.username.trim() } : {}),
      secret,
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
      createdAt: now,
      updatedAt: now
    }
    return this.mutate((entries) => ({
      next: [...entries, entry],
      result: toView(entry)
    }))
  }

  async update(input: SecureMemoryUpdateInput): Promise<SecureMemoryEntryView> {
    this.requireUnlocked()
    return this.mutate((entries) => {
      const at = entries.findIndex((entry) => entry.id === input?.id)
      if (at === -1) {
        throw new SecureMemoryNotFoundError(
          `No Secured Memory entry with id "${String(input?.id ?? '')}" exists.`
        )
      }
      const current = entries[at]!
      const label = input.label !== undefined ? String(input.label).trim() : current.label
      if (!label) throw new SecureMemoryError('A Secured Memory entry label cannot be empty.')
      if (input.secret !== undefined && !input.secret) {
        throw new SecureMemoryError('A Secured Memory entry secret cannot be empty.')
      }
      // Built field by field (not spread-and-patch) so an explicitly cleared
      // username/notes stays cleared instead of resurrecting from `current`.
      const username =
        input.username !== undefined ? input.username.trim() || undefined : current.username
      const notes = input.notes !== undefined ? input.notes.trim() || undefined : current.notes
      const updated: SecureMemoryEntry = {
        id: current.id,
        label,
        ...(username !== undefined ? { username } : {}),
        secret: input.secret !== undefined ? input.secret : current.secret,
        ...(notes !== undefined ? { notes } : {}),
        createdAt: current.createdAt,
        updatedAt: nowIso()
      }
      const next = [...entries]
      next[at] = updated
      return { next, result: toView(updated) }
    })
  }

  async remove(id: string): Promise<{ deleted: boolean }> {
    this.requireUnlocked()
    return this.mutate<{ deleted: boolean }>((entries) => {
      const next = entries.filter((entry) => entry.id !== id)
      if (next.length === entries.length) return { next: entries, result: { deleted: false } }
      return { next, result: { deleted: true } }
    })
  }

  /**
   * Route credentials stated in user text into the vault.
   *
   * Returns whether a credential pattern was found at all — the caller uses
   * that to strip the spans from anything that goes to plain memory. When
   * the vault is initialized AND unlocked, each storable credential (one
   * with an identifier nearby) is added. When locked or uninitialized,
   * nothing is stored, but a found pattern still reports true so the secret
   * is stripped from plain memory regardless.
   */
  async maybeStoreCredentialsFromUserText(text: string): Promise<boolean> {
    const scan = scanCredentials(text)
    if (!scan.found) return false
    if (this.key === null || !this.initializedOnDisk()) return true
    for (const credential of scan.credentials) {
      if (!credential.storable) continue
      const alreadyStored = this.entries.some(
        (entry) =>
          entry.label === credential.label &&
          entry.username === credential.username &&
          entry.secret === credential.secret
      )
      if (alreadyStored) continue
      await this.add({
        label: credential.label,
        ...(credential.username ? { username: credential.username } : {}),
        secret: credential.secret
      })
    }
    return true
  }
}

/** The process-wide vault the IPC doors, runtime, and agent tool share. */
export const secureMemory = new SecureMemoryService()
