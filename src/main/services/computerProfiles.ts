/**
 * Computer Profile Registry — durable browser-profile records per coworker.
 *
 * The registry slice of the computer-use subsystem: every browser
 * profile is one directory under a profiles root, recorded in an atomic
 * `profiles.json` so launches, last page and last error survive restarts.
 * The registry is intentionally browser-free — create/read/update behavior
 * is fully testable without launching anything.
 *
 * Storage (the sibling-service pattern):
 *   <root>/computer-profiles/profiles.json
 *   <root>/computer-profiles/<profileId>/   (the profile directory itself)
 * where <root> is `getPaths().root`, resolved lazily on first use (never at
 * import time), or the test-supplied root. State is one JSON file written
 * atomically (see ../atomic), and every operation is serialized per state
 * file through a shared promise chain: instances backed by the same file
 * cannot interleave a load-modify-save sequence and lose an update.
 *
 * Load is tolerant like the sibling stores: a missing file starts empty,
 * and a corrupt file (unparseable JSON, an unexpected top-level shape, or
 * malformed entries) also starts empty instead of wedging every later call
 * behind a broken store — malformed entries are skipped and duplicate ids
 * keep the first record. Only a genuine read failure (other than ENOENT)
 * refuses. (A stricter registry validator could throw on any malformed
 * document; that strictness is dropped for our house load pattern.)
 *
 * `profileDir` is derived from the id (`join(profilesRoot, id)`) and never
 * stored as authoritative: the record stores
 * it, but the stored value is only shape-checked on
 * load and the canonical derivation wins, so a moved data root (or a
 * tampered path) can never point a profile outside the profiles root.
 *
 * Uniqueness choice: a coworker may hold several profiles. `create` is a
 * get-or-create keyed by (coworkerId, engine, label): re-creating the same
 * triple returns the existing record unchanged, while a different label
 * (or a different engine) mints a new profile. Labels are trimmed with
 * internal whitespace collapsed and compared case-sensitively.
 *
 * Deliberately out of scope for this slice (honestly noted): engine routing
 * / launch itself (CDP/Stagehand/Camoufox session launch), attention
 * arbitration, human-takeover arbitration, screencast, and
 * `stealth`/viewport launch config. `recordLaunch` only stamps the record;
 * the browser team routes launches through the engines later. `remove`
 * deletes the record only — removing the profile directory on disk is left
 * to the caller, who receives the removed record (with its `profileDir`).
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId, nowIso } from '../util'

export type ComputerProfileEngine = 'chromium-cdp' | 'stagehand' | 'camoufox'

export const COMPUTER_PROFILE_ENGINES: readonly ComputerProfileEngine[] = [
  'chromium-cdp',
  'stagehand',
  'camoufox'
]

/** One persisted computer-profile record. */
export interface ComputerProfileRecord {
  /** `bpf_…` id minted via `newId`. */
  id: string
  coworkerId: string
  label: string
  engine: ComputerProfileEngine
  /** Directory under the profiles root: `join(profilesRoot, id)`. */
  profileDir: string
  createdAt: string
  updatedAt: string
  /** ISO time of the last recorded launch, when any. */
  lastLaunchedAt?: string
  /** Last observed page (URL/title text supplied by the caller), when any. */
  lastPage?: string
  /** Last launch failure detail (persisted so a restart still shows it). */
  lastError?: string
  /** How many times this profile has been launched (recorded launches). */
  launchCount: number
}

export interface CreateComputerProfileInput {
  coworkerId: string
  label: string
  engine: ComputerProfileEngine
}

export interface RecordLaunchInput {
  /** Page observed at launch (e.g. URL or `title — url`); caps at 2000 chars. */
  page?: string
  /**
   * Launch failure detail; caps at 2000 chars. Omitting it (a successful
   * launch) clears any stored `lastError`.
   */
  error?: string
}

export class ComputerProfileRegistryError extends Error {
  override readonly name: string = 'ComputerProfileRegistryError'
}

interface ComputerProfileRegistryState {
  version: 1
  profiles: ComputerProfileRecord[]
}

/** Directory under the data root holding the registry + profile dirs. */
export const COMPUTER_PROFILES_DIRNAME = 'computer-profiles'
/** The registry file name under the profiles root. */
export const COMPUTER_PROFILES_FILE = 'profiles.json'

const LABEL_MAX_CHARS = 120
const PAGE_MAX_CHARS = 2_000
const ERROR_MAX_CHARS = 2_000

/* ── Small text helpers ──────────────────────────────────────────────────── */

/** Collapse whitespace so a value stays on one line (ids, labels, pages). */
function singleLine(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new ComputerProfileRegistryError(`${label} is required and must be a string.`)
  }
  return value
}

function requireSingleLine(value: unknown, label: string): string {
  const text = singleLine(requireString(value, label))
  if (!text) throw new ComputerProfileRegistryError(`${label} is required.`)
  return text
}

/** Trimmed text capped at `maxChars`, or undefined when empty. */
function cappedSingleLine(value: unknown, maxChars: number): string | undefined {
  const text = singleLine(value)
  if (!text) return undefined
  return text.length > maxChars ? text.slice(0, maxChars) : text
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isParseableTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** One id segment usable as a directory name under the profiles root. */
function isIdSegment(value: unknown): value is string {
  return (
    isNonEmptyString(value) &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.includes('\0') &&
    value !== '.' &&
    value !== '..'
  )
}

function copyRecord(record: ComputerProfileRecord): ComputerProfileRecord {
  return { ...record }
}

/**
 * Chronological order by `createdAt`. Entries sharing a timestamp keep
 * their stored order (rapid successive creates can share a millisecond, and
 * insertion order is the order they were created in).
 */
function chronological(profiles: ComputerProfileRecord[]): ComputerProfileRecord[] {
  return profiles
    .map((profile, index) => ({ profile, index }))
    .sort((a, b) => {
      const aTime = Date.parse(a.profile.createdAt)
      const bTime = Date.parse(b.profile.createdAt)
      if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
        return aTime - bTime
      }
      if (a.profile.createdAt !== b.profile.createdAt) {
        return a.profile.createdAt < b.profile.createdAt ? -1 : 1
      }
      return a.index - b.index
    })
    .map((entry) => entry.profile)
}

/**
 * Shape-check one persisted record for the tolerant load. Malformed entries
 * are skipped rather than failing the whole store. `profileDir` must be a
 * non-empty string, but the canonical `join(profilesRoot, id)` derivation
 * always wins for the returned record (see the header note).
 */
function parseProfile(entry: unknown, profilesRoot: string): ComputerProfileRecord | null {
  if (!isRecord(entry)) return null
  const { id, coworkerId, label, engine, profileDir, createdAt, updatedAt } = entry
  if (!isIdSegment(id)) return null
  if (!isNonEmptyString(coworkerId) || !isNonEmptyString(label)) return null
  if (typeof engine !== 'string' || !(COMPUTER_PROFILE_ENGINES as readonly string[]).includes(engine)) {
    return null
  }
  if (!isNonEmptyString(profileDir)) return null
  if (!isParseableTimestamp(createdAt) || !isParseableTimestamp(updatedAt)) return null
  if (
    typeof entry.launchCount !== 'number' ||
    !Number.isFinite(entry.launchCount) ||
    !Number.isInteger(entry.launchCount) ||
    entry.launchCount < 0
  ) {
    return null
  }
  if (entry.lastLaunchedAt !== undefined && !isParseableTimestamp(entry.lastLaunchedAt)) {
    return null
  }
  if (entry.lastPage !== undefined && typeof entry.lastPage !== 'string') return null
  if (entry.lastError !== undefined && typeof entry.lastError !== 'string') return null
  return {
    id,
    coworkerId: coworkerId.trim(),
    label: label.trim(),
    engine: engine as ComputerProfileEngine,
    profileDir: join(profilesRoot, id),
    createdAt,
    updatedAt,
    ...(typeof entry.lastLaunchedAt === 'string' ? { lastLaunchedAt: entry.lastLaunchedAt } : {}),
    ...(typeof entry.lastPage === 'string' ? { lastPage: entry.lastPage } : {}),
    ...(typeof entry.lastError === 'string' ? { lastError: entry.lastError } : {}),
    launchCount: entry.launchCount
  }
}

/* ── Serialized state operations ─────────────────────────────────────────── */

/**
 * One promise chain per state file, shared across instances in this
 * process. Every operation loads the state fresh from disk, so without
 * serialization two concurrent load-modify-save sequences (even on the
 * same instance) race: the later save silently drops the earlier update.
 * Cross-process writers still race on the atomic rename — that needs an OS
 * file lock, which this in-process chain cannot provide — but instances in
 * one process, the supported wiring, are safe.
 */
const stateChains = new Map<string, Promise<void>>()

function enqueueStateOp<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = stateChains.get(key) ?? Promise.resolve()
  const current = previous.then(operation, operation)
  const tail = current.then(
    () => undefined,
    () => undefined
  )
  stateChains.set(key, tail)
  void tail.then(() => {
    if (stateChains.get(key) === tail) stateChains.delete(key)
  })
  return current
}

/* ── The service ─────────────────────────────────────────────────────────── */

export class ComputerProfileRegistry {
  private readonly rootDirOverride?: string
  private readonly nowFn?: () => number

  constructor(rootDir?: string)
  constructor(opts?: { rootDir?: string; now?: () => number })
  constructor(rootDirOrOpts?: string | { rootDir?: string; now?: () => number }) {
    const opts =
      typeof rootDirOrOpts === 'string' ? { rootDir: rootDirOrOpts } : rootDirOrOpts
    const rootDir = typeof opts?.rootDir === 'string' ? opts.rootDir.trim() : ''
    this.rootDirOverride = rootDir || undefined
    this.nowFn = typeof opts?.now === 'function' ? opts.now : undefined
  }

  private rootDir(): string {
    return this.rootDirOverride ?? getPaths().root
  }

  /** The directory holding `profiles.json` and every profile directory. */
  profilesRoot(): string {
    return join(this.rootDir(), COMPUTER_PROFILES_DIRNAME)
  }

  private statePath(): string {
    return join(this.profilesRoot(), COMPUTER_PROFILES_FILE)
  }

  /**
   * The on-disk profile directory for a profile id. The id must be a single
   * path segment, so a profile id can never escape the profiles root when a
   * caller later creates or removes `profileDir` on disk.
   */
  profileDir(id: string): string {
    if (!isIdSegment(id)) {
      throw new ComputerProfileRegistryError(
        `Profile id "${String(id ?? '')}" must be a single directory segment.`
      )
    }
    return join(this.profilesRoot(), id)
  }

  private nowMs(): number {
    if (!this.nowFn) return Date.now()
    const value = this.nowFn()
    return Number.isFinite(value) ? value : Date.now()
  }

  private nowTimestamp(): string {
    return this.nowFn ? new Date(this.nowMs()).toISOString() : nowIso()
  }

  /**
   * Tolerant load: a missing or corrupt store starts empty (see the header
   * note). Entries are shape-checked individually; duplicate ids keep only
   * the first record.
   */
  private async loadState(): Promise<ComputerProfileRegistryState> {
    const empty = (): ComputerProfileRegistryState => ({ version: 1, profiles: [] })
    let raw: string
    try {
      raw = await fs.readFile(this.statePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return empty()
      throw new ComputerProfileRegistryError('Computer profile registry state cannot be read.')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return empty()
    }
    if (!isRecord(parsed)) return empty()
    if (parsed.version !== undefined && parsed.version !== 1) return empty()
    if (!Array.isArray(parsed.profiles)) return empty()
    const profilesRoot = this.profilesRoot()
    const profiles: ComputerProfileRecord[] = []
    const seenIds = new Set<string>()
    for (const entry of parsed.profiles) {
      const profile = parseProfile(entry, profilesRoot)
      if (profile === null) continue
      if (seenIds.has(profile.id)) continue
      seenIds.add(profile.id)
      profiles.push(profile)
    }
    return { version: 1, profiles }
  }

  private async saveState(state: ComputerProfileRegistryState): Promise<void> {
    await atomicWriteFile(this.statePath(), JSON.stringify(state, null, 2))
  }

  /**
   * Get-or-create a profile for (coworkerId, engine, label): creating the
   * same triple again returns the existing record unchanged (no duplicate,
   * no `updatedAt` touch), while a different label or engine mints a new
   * `bpf_…` profile. The profile directory itself is not created here —
   * creation happens at (future) launch time; this registry only records.
   */
  async create(input: CreateComputerProfileInput): Promise<ComputerProfileRecord> {
    return enqueueStateOp(this.statePath(), () => this.createLocked(input))
  }

  private async createLocked(input: CreateComputerProfileInput): Promise<ComputerProfileRecord> {
    const coworkerId = requireSingleLine(input?.coworkerId, 'Coworker id')
    const label = requireSingleLine(input?.label, 'Label')
    if (label.length > LABEL_MAX_CHARS) {
      throw new ComputerProfileRegistryError(
        `Label must be at most ${LABEL_MAX_CHARS} characters.`
      )
    }
    const engine = input?.engine
    if (
      typeof engine !== 'string' ||
      !(COMPUTER_PROFILE_ENGINES as readonly string[]).includes(engine)
    ) {
      throw new ComputerProfileRegistryError(
        `Engine must be one of ${COMPUTER_PROFILE_ENGINES.join(' | ')}.`
      )
    }
    const state = await this.loadState()
    const existing = state.profiles.find(
      (entry) =>
        entry.coworkerId === coworkerId && entry.engine === engine && entry.label === label
    )
    if (existing) return copyRecord(existing)
    let id = newId('bpf')
    while (state.profiles.some((entry) => entry.id === id)) id = newId('bpf')
    const at = this.nowTimestamp()
    const record: ComputerProfileRecord = {
      id,
      coworkerId,
      label,
      engine: engine as ComputerProfileEngine,
      profileDir: join(this.profilesRoot(), id),
      createdAt: at,
      updatedAt: at,
      launchCount: 0
    }
    state.profiles.push(record)
    await this.saveState(state)
    return copyRecord(record)
  }

  async get(id: string): Promise<ComputerProfileRecord | null> {
    return enqueueStateOp(this.statePath(), () => this.getLocked(id))
  }

  private async getLocked(id: string): Promise<ComputerProfileRecord | null> {
    const profileId = String(id ?? '').trim()
    const state = await this.loadState()
    const record = state.profiles.find((entry) => entry.id === profileId)
    return record ? copyRecord(record) : null
  }

  /** Every profile, chronologically by creation. */
  async list(): Promise<ComputerProfileRecord[]> {
    return enqueueStateOp(this.statePath(), () => this.listLocked())
  }

  private async listLocked(): Promise<ComputerProfileRecord[]> {
    const state = await this.loadState()
    return chronological(state.profiles).map(copyRecord)
  }

  /** Every profile belonging to one coworker, chronologically. */
  async listForCoworker(coworkerId: string): Promise<ComputerProfileRecord[]> {
    return enqueueStateOp(this.statePath(), () => this.listForCoworkerLocked(coworkerId))
  }

  private async listForCoworkerLocked(coworkerId: string): Promise<ComputerProfileRecord[]> {
    const filter = String(coworkerId ?? '').trim()
    const state = await this.loadState()
    return chronological(state.profiles.filter((entry) => entry.coworkerId === filter)).map(
      copyRecord
    )
  }

  /**
   * Stamp a launch on a profile: increments `launchCount` and sets
   * `lastLaunchedAt`/`updatedAt`. A non-empty `page` replaces `lastPage`
   * (an explicitly empty one clears it; omitting it keeps the previous
   * page). A non-empty `error` sets `lastError`; omitting it (or passing
   * an empty one) clears `lastError` on a successful-launch stamp. Throws for
   * an unknown id.
   */
  async recordLaunch(
    id: string,
    input: RecordLaunchInput = {}
  ): Promise<ComputerProfileRecord> {
    return enqueueStateOp(this.statePath(), () => this.recordLaunchLocked(id, input))
  }

  private async recordLaunchLocked(
    id: string,
    input: RecordLaunchInput
  ): Promise<ComputerProfileRecord> {
    const profileId = requireSingleLine(id, 'Profile id')
    if (input !== undefined && !isRecord(input)) {
      throw new ComputerProfileRegistryError('Launch details must be an object.')
    }
    if (input?.page !== undefined && typeof input.page !== 'string') {
      throw new ComputerProfileRegistryError('Launch page must be a string when given.')
    }
    if (input?.error !== undefined && typeof input.error !== 'string') {
      throw new ComputerProfileRegistryError('Launch error must be a string when given.')
    }
    const state = await this.loadState()
    const record = state.profiles.find((entry) => entry.id === profileId)
    if (!record) {
      throw new ComputerProfileRegistryError(`No computer profile with id "${profileId}" exists.`)
    }
    const at = this.nowTimestamp()
    record.launchCount += 1
    record.lastLaunchedAt = at
    record.updatedAt = at
    if (input?.page !== undefined) {
      const page = cappedSingleLine(input.page, PAGE_MAX_CHARS)
      if (page !== undefined) record.lastPage = page
      else delete record.lastPage
    }
    const error = cappedSingleLine(input?.error, ERROR_MAX_CHARS)
    if (error !== undefined) record.lastError = error
    else delete record.lastError
    await this.saveState(state)
    return copyRecord(record)
  }

  /**
   * Remove one profile record and return the removed copy (or null when no
   * such id exists). Record only: the profile directory at `profileDir` is
   * NOT deleted here — directory removal is left to the caller, who can use
   * the returned record to find it. No other record is touched.
   */
  async remove(id: string): Promise<ComputerProfileRecord | null> {
    return enqueueStateOp(this.statePath(), () => this.removeLocked(id))
  }

  private async removeLocked(id: string): Promise<ComputerProfileRecord | null> {
    const profileId = String(id ?? '').trim()
    const state = await this.loadState()
    const index = state.profiles.findIndex((entry) => entry.id === profileId)
    if (index === -1) return null
    const [removed] = state.profiles.splice(index, 1)
    await this.saveState(state)
    return copyRecord(removed as ComputerProfileRecord)
  }
}

/**
 * The one shared instance for live traffic. Re-exported by `agentSystems`
 * (never constructed a second time there) so the browser team can route
 * through this registry later; lazy root resolution means importing this
 * module never touches `getPaths()` until first use.
 */
export const computerProfiles = new ComputerProfileRegistry()
