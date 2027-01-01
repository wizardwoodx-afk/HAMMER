/**
 * Learned ping policy - the attention learner the proactive loop reads.
 *
 * The proactive engine already owns the machinery of interrupting: quiet
 * hours, the wake budget, the daily surface budget, one batched toast per
 * look. This module does not duplicate any of that. It is the LEARNING layer
 * underneath: it watches how a person answers pings and derives a bounded
 * policy (quiet hours, per-kind rates, backoff) plus a per-situation
 * recommendation with a reason.
 *
 * ## What is learned
 *
 * A situation - (kind, risk band, time band, novelty) - hashes to a closed
 * cell key. Each cell keeps a score on an x100 integer scale, a streak of
 * consecutive accepts, response counters, a hard floor and a backoff level:
 *
 * - `accepted`  +3400, streak +1, backoff cleared - the ping was welcome.
 * - `ignored`   -1200 (never below 0), streak reset, backoff +1 - shown and
 *               swatted away is a mild negative, not a rejection.
 * - `dismissed` score 0, streak reset, HARD FLOOR (ask -> off, auto -> ask),
 *               backoff +1 - the human said stop; floors never lift.
 * - `snoozed`   score unchanged, streak preserved, backoff +1 - "not now" is
 *               a delay, not a verdict.
 *
 * Scores halve per full 30-day half-life since the last response (integer
 * floor arithmetic, no floats in stored state). Auto requires a decayed score
 * of at least 40.00 AND three consecutive accepts - the taper exists because
 * approval fatigue is the failure mode a "learn everything fast" policy
 * creates.
 *
 * ## The decision ladder (every step has a reason)
 *
 *   1. critical risk                      -> ask  (architectural floor, forever)
 *   2. cell floor 'off'                   -> off
 *   3. cell floor 'ask'                   -> ask
 *   4. learned quiet window covers now     -> off
 *   5. active backoff after unanswered     -> off
 *   6. hourly/daily rate for the kind spent-> off
 *   7. decayed score >= 40.00 and streak>=3-> auto
 *   8. routine risk and a repeat          -> auto (cold start)
 *   9. otherwise                          -> ask (cold start)
 *
 * ## Persistence
 *
 * `<root>/ping-policy/state.json` - one plain JSON document (counters and
 * keys, no message content), written atomically, mutations serialized, and
 * swapped into memory only after the write lands. A corrupt document is
 * REFUSED with a typed error and left byte-for-byte unchanged; it is never
 * silently reset. `load()` is lazy, so importing this module never touches
 * the filesystem.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { canonicalJson } from '@shared/contracts'
import { domainHash256, toHex, utf8 } from '../../ciphercore'
import { atomicWriteFile } from '../../atomic'
import { getPaths } from '../../paths'
import { PingPolicyError } from './errors'
import {
  deriveAttentionPolicy,
  backoffMsForLevel,
  quietWindowAt,
  type AttentionPolicy
} from './attentionPolicy'
import {
  PING_KINDS,
  PING_RESPONSES,
  PING_RISK_BANDS,
  PING_TIME_BANDS,
  type PingCellRecord,
  type PingDecisionRecord,
  type PingHourStats,
  type PingKind,
  type PingKindStats,
  type PingMode,
  type PingPolicyState,
  type PingResponse,
  type PingSituation
} from './types'

/* ── Tunables (documented in the header; exported for tests and surfaces) ── */

/** Score decay half-life: 30 days. */
export const PING_HALF_LIFE_MS = 30 * 24 * 60 * 60 * 1000
/** Stored score scale: x100 (40.00 -> 4000). */
export const PING_SCORE_SCALE = 100
/** Minimum decayed score before a cell may decide auto. */
export const PING_AUTO_SCORE_MIN = 4000
/** Score ceiling (100.00). */
export const PING_SCORE_MAX = 10_000
/** Points one accepted ping adds. */
export const PING_ACCEPT_BONUS = 3400
/** Points one ignored ping removes. */
export const PING_IGNORE_PENALTY = 1200
/** Consecutive accepts required before auto. */
export const PING_AUTO_STREAK_MIN = 3
/** Decision explanation ring bound. */
export const PING_RECENT_MAX = 200

const CELL_KEY_PATTERN = /^[0-9a-f]{64}$/

/* ── Cell key ─────────────────────────────────────────────────────────── */

/**
 * Hash a situation to its closed cell key: a domain-separated sha256 over the
 * canonical tuple. Pure and total - the same situation always lands on the
 * same cell, byte for byte, across processes.
 */
export function cellKeyOf(situation: PingSituation): string {
  return toHex(
    domainHash256(
      'selfimpulse/ping-policy/cell',
      utf8(canonicalJson([situation.kind, situation.riskBand, situation.timeBand, situation.novelty]))
    )
  )
}

/** Fail-closed situation validation: every feature must come from its closed set. */
export function assertSituation(situation: PingSituation): void {
  const fail = (field: string, value: unknown, allowed: ReadonlyArray<string>): never => {
    throw new PingPolicyError('pingPolicy/invalid-situation', `${field} "${String(value)}" is not in the closed set`, {
      field,
      allowed: [...allowed]
    })
  }
  if (!(PING_KINDS as ReadonlyArray<string>).includes(situation.kind)) fail('kind', situation.kind, PING_KINDS)
  if (!(PING_RISK_BANDS as ReadonlyArray<string>).includes(situation.riskBand)) {
    fail('riskBand', situation.riskBand, PING_RISK_BANDS)
  }
  if (!(PING_TIME_BANDS as ReadonlyArray<string>).includes(situation.timeBand)) {
    fail('timeBand', situation.timeBand, PING_TIME_BANDS)
  }
  if (situation.novelty !== 'first' && situation.novelty !== 'repeat') {
    fail('novelty', situation.novelty, ['first', 'repeat'])
  }
}

/* ── Decay ────────────────────────────────────────────────────────────── */

/**
 * Decay a score against the clock: one halving per full half-life elapsed,
 * integer floor division. A future-dated reference (clock skew) reads as zero
 * elapsed - decay never inflates a score.
 */
export function decayScore(score100: number, lastTouchedAt: number, now: number): number {
  if (score100 <= 0) return 0
  const elapsed = now - lastTouchedAt
  if (elapsed <= 0) return score100
  const halfLives = Math.floor(elapsed / PING_HALF_LIFE_MS)
  if (halfLives <= 0) return score100
  return Math.max(0, Math.min(score100, Math.floor(score100 / 2 ** halfLives)))
}

/** Render an x100 score as `40.00` without floats. */
export function renderScore(score100: number): string {
  const whole = Math.floor(score100 / PING_SCORE_SCALE)
  const frac = score100 % PING_SCORE_SCALE
  return `${whole}.${String(frac).padStart(2, '0')}`
}

/* ── Records ──────────────────────────────────────────────────────────── */

export interface PingDecision {
  readonly mode: PingMode
  readonly confidence: number
  readonly learned: boolean
  readonly reason: string
  readonly cellKey: string
  readonly kind: PingKind
  /** True when a learned quiet window covers this decision's hour. */
  readonly quiet: boolean
  /** Backoff owed at decision time (0 when clear). */
  readonly backoffMs: number
}

export interface PingCellReport {
  readonly cellKey: string
  readonly mode: PingMode
  readonly confidence: number
  readonly learned: boolean
  readonly reason: string
  readonly score100: number
  readonly decayedScore100: number
  readonly consecutiveAccepted: number
  readonly floor: PingCellRecord['floor']
  readonly accepted: number
  readonly ignored: number
  readonly dismissed: number
  readonly snoozed: number
  readonly decisions: number
  readonly backoffLevel: number
  readonly lastTouchedAt: number
}

export interface PingReport {
  readonly cells: ReadonlyArray<PingCellReport>
  readonly decisions: number
  readonly policy: AttentionPolicy
}

function freshCell(cellKey: string, kind: PingKind, now: number): PingCellRecord {
  return {
    cellKey,
    kind,
    score100: 0,
    consecutiveAccepted: 0,
    accepted: 0,
    ignored: 0,
    dismissed: 0,
    snoozed: 0,
    floor: 'none',
    lastDecisionMode: 'never',
    lastTouchedAt: now,
    decisions: 0,
    backoffLevel: 0
  }
}

function emptyKindStats(now: number): PingKindStats {
  return {
    pings: 0,
    accepted: 0,
    ignored: 0,
    dismissed: 0,
    snoozed: 0,
    consecutiveNotAccepted: 0,
    lastResponseAt: 0,
    dayKey: utcDayKey(now),
    pingsToday: 0,
    hourKey: utcHourKey(now),
    pingsThisHour: 0
  }
}

function emptyHourStats(): PingHourStats {
  return { pings: 0, accepted: 0, ignored: 0, dismissed: 0, snoozed: 0, lastAt: 0 }
}

function utcDayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

function utcHourKey(now: number): string {
  return new Date(now).toISOString().slice(0, 13)
}

function utcHourOf(now: number): number {
  return new Date(now).getUTCHours()
}

/** The seed document: nothing learned. */
export function emptyPingPolicyState(): PingPolicyState {
  return { version: 1, cells: {}, kindStats: {}, hourStats: {}, decisions: 0, recent: [] }
}

/* ── Structural guards (malformed means refused, never guessed) ────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCountValue(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max
}

function isCellRecord(value: unknown): value is PingCellRecord {
  if (!isRecord(value)) return false
  if (typeof value['cellKey'] !== 'string' || !CELL_KEY_PATTERN.test(value['cellKey'])) return false
  if (!(PING_KINDS as ReadonlyArray<string>).includes(value['kind'] as string)) return false
  for (const field of [
    'score100',
    'consecutiveAccepted',
    'accepted',
    'ignored',
    'dismissed',
    'snoozed',
    'lastTouchedAt',
    'decisions',
    'backoffLevel'
  ] as const) {
    if (!isCountValue(value[field])) return false
  }
  if ((value['score100'] as number) > PING_SCORE_MAX) return false
  if (value['floor'] !== 'none' && value['floor'] !== 'ask' && value['floor'] !== 'off') return false
  const mode = value['lastDecisionMode']
  return mode === 'auto' || mode === 'ask' || mode === 'off' || mode === 'never'
}

function isKindStats(value: unknown): value is PingKindStats {
  if (!isRecord(value)) return false
  for (const field of [
    'pings',
    'accepted',
    'ignored',
    'dismissed',
    'snoozed',
    'consecutiveNotAccepted',
    'lastResponseAt',
    'pingsToday',
    'pingsThisHour'
  ] as const) {
    if (!isCountValue(value[field])) return false
  }
  return typeof value['dayKey'] === 'string' && typeof value['hourKey'] === 'string'
}

function isHourStats(value: unknown): value is PingHourStats {
  if (!isRecord(value)) return false
  for (const field of ['pings', 'accepted', 'ignored', 'dismissed', 'snoozed', 'lastAt'] as const) {
    if (!isCountValue(value[field])) return false
  }
  return true
}

function isDecisionRecord(value: unknown): value is PingDecisionRecord {
  if (!isRecord(value)) return false
  if (!isCountValue(value['at'])) return false
  if (typeof value['cellKey'] !== 'string' || !CELL_KEY_PATTERN.test(value['cellKey'])) return false
  if (!(PING_KINDS as ReadonlyArray<string>).includes(value['kind'] as string)) return false
  if (value['mode'] !== 'auto' && value['mode'] !== 'ask' && value['mode'] !== 'off') return false
  if (!isCountValue(value['confidence'], 100)) return false
  return typeof value['reason'] === 'string' && value['reason'].length > 0
}

/** The whole-document guard: key/record identity drift counts as corruption. */
export function isPingPolicyState(value: unknown): value is PingPolicyState {
  if (!isRecord(value) || value['version'] !== 1) return false
  const cells = value['cells']
  const kindStats = value['kindStats']
  const hourStats = value['hourStats']
  if (!isRecord(cells) || !isRecord(kindStats) || !isRecord(hourStats)) return false
  for (const [key, cell] of Object.entries(cells)) {
    if (!isCellRecord(cell) || cell.cellKey !== key) return false
  }
  for (const [kind, stats] of Object.entries(kindStats)) {
    if (!(PING_KINDS as ReadonlyArray<string>).includes(kind) || !isKindStats(stats)) return false
  }
  for (const [hour, stats] of Object.entries(hourStats)) {
    const parsed = Number(hour)
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 23 || !isHourStats(stats)) return false
  }
  if (!isCountValue(value['decisions'])) return false
  const recent = value['recent']
  if (!Array.isArray(recent) || recent.length > PING_RECENT_MAX) return false
  return recent.every((record) => isDecisionRecord(record))
}

/* ── The state file ───────────────────────────────────────────────────── */

/**
 * The state document on disk: lazy path, load-once, serialized atomic
 * mutations, memory swapped only after a successful write.
 */
export class PingPolicyStateFile {
  private readonly rootDirOverride: string | undefined
  private state: PingPolicyState | null = null
  private loadPromise: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(rootDir?: string) {
    this.rootDirOverride = rootDir
  }

  /** Resolved lazily: importing the module never touches the filesystem. */
  get filePath(): string {
    return join(this.rootDirOverride ?? getPaths().root, 'ping-policy', 'state.json')
  }

  private enqueue<R>(operation: () => Promise<R>): Promise<R> {
    const run = this.queue.then(operation, operation)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async ensureLoaded(): Promise<void> {
    if (this.state !== null) return
    if (this.loadPromise === null) {
      this.loadPromise = this.load().finally(() => {
        this.loadPromise = null
      })
    }
    await this.loadPromise
  }

  private async load(): Promise<void> {
    let raw: string
    try {
      raw = await fs.readFile(this.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.state = emptyPingPolicyState()
        return
      }
      throw new PingPolicyError('pingPolicy/state-corrupt', 'the ping policy file cannot be read; it was left unchanged', {
        path: this.filePath
      })
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new PingPolicyError('pingPolicy/state-corrupt', 'the ping policy file is not valid JSON; it was left unchanged', {
        path: this.filePath
      })
    }
    if (!isPingPolicyState(parsed)) {
      throw new PingPolicyError(
        'pingPolicy/state-corrupt',
        'the ping policy file failed its structural guard; it was left unchanged',
        { path: this.filePath }
      )
    }
    this.state = parsed
  }

  /** The current state (a deep copy). */
  async read(): Promise<PingPolicyState> {
    await this.ensureLoaded()
    return structuredClone(this.state as PingPolicyState)
  }

  /** Serialized read-modify-write; resolves only after the write lands. */
  async mutate(change: (current: PingPolicyState) => PingPolicyState): Promise<PingPolicyState> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const next = change(structuredClone(this.state as PingPolicyState))
      try {
        await atomicWriteFile(this.filePath, JSON.stringify(next, null, 2), { mode: 0o600 })
      } catch (cause) {
        throw new PingPolicyError('pingPolicy/state-write-failed', 'the ping policy write did not reach disk', {
          path: this.filePath
        }, cause)
      }
      this.state = next
      return structuredClone(next)
    })
  }
}

/* ── The engine ──────────────────────────────────────────────────────── */

export interface PingPolicyEngineOptions {
  /** Data root for tests; production resolves the profile root lazily. */
  readonly rootDir?: string
  /** Epoch-ms clock (default `Date.now`). */
  readonly clock?: () => number
}

/** Roll day/hour counters forward when the clock crossed a boundary. */
function rollCounters(state: PingPolicyState, now: number): PingPolicyState {
  const dayKey = utcDayKey(now)
  const hourKey = utcHourKey(now)
  let changed = false
  const kindStats: Record<string, PingKindStats> = {}
  for (const [kind, stats] of Object.entries(state.kindStats)) {
    if (stats.dayKey !== dayKey || stats.hourKey !== hourKey) {
      kindStats[kind] = {
        ...stats,
        dayKey,
        pingsToday: stats.dayKey === dayKey ? stats.pingsToday : 0,
        hourKey,
        pingsThisHour: stats.hourKey === hourKey ? stats.pingsThisHour : 0
      }
      changed = true
    } else {
      kindStats[kind] = stats
    }
  }
  return changed ? { ...state, kindStats } : state
}

/**
 * The learner and advisor. Every mutation is durable before it resolves;
 * reads hydrate once. One instance per profile.
 */
export class PingPolicyEngine {
  private readonly clock: () => number
  private readonly store: PingPolicyStateFile

  constructor(options: PingPolicyEngineOptions = {}) {
    this.clock = options.clock ?? (() => Date.now())
    this.store = new PingPolicyStateFile(options.rootDir)
  }

  /** Hydrate from disk (idempotent; throws a typed error on corruption). */
  async load(): Promise<true> {
    await this.store.read()
    return true
  }

  /**
   * Decide one situation. Records the decision (counters, explanation ring)
   * and only counts a delivered ping - a suppressed one never reaches a human
   * and must not inflate the evidence for quiet hours or rates.
   */
  async decide(situation: PingSituation): Promise<PingDecision> {
    assertSituation(situation)
    let decided: PingDecision | null = null
    await this.store.mutate((current) => {
      const now = this.clock()
      const state = rollCounters(current, now)
      const cellKey = cellKeyOf(situation)
      const cell = state.cells[cellKey] ?? freshCell(cellKey, situation.kind, now)
      const decayed = decayScore(cell.score100, cell.lastTouchedAt, now)
      const policy = deriveAttentionPolicy({ ...state, cells: { ...state.cells, [cellKey]: cell } }, now)
      const hour = utcHourOf(now)
      const quiet = quietWindowAt(policy, hour)
      const rate = policy.kindRates[situation.kind]
      const kindStats = state.kindStats[situation.kind] ?? emptyKindStats(now)
      const backoffMs = backoffMsForLevel(cell.backoffLevel)
      const backoffActive = backoffMs > 0 && now < cell.lastTouchedAt + backoffMs
      const learned =
        cell.accepted + cell.ignored + cell.dismissed + cell.snoozed > 0 ||
        cell.score100 > 0 ||
        cell.floor !== 'none'
      let mode: PingMode
      let confidence: number
      let reason: string
      if (situation.riskBand === 'critical') {
        mode = 'ask'
        confidence = 100
        reason = 'critical risk never auto-pings'
      } else if (cell.floor === 'off') {
        mode = 'off'
        confidence = 100
        reason = 'human rejected being asked about this - stay silent'
      } else if (cell.floor === 'ask') {
        mode = 'ask'
        confidence = 100
        reason = 'human rejected auto for this - always ask first'
      } else if (quiet !== undefined) {
        mode = 'off'
        confidence = 90
        reason = `learned quiet hour - ${quiet.reason}`
      } else if (backoffActive) {
        mode = 'off'
        confidence = 80
        reason = `backing off ${Math.ceil((cell.lastTouchedAt + backoffMs - now) / 60_000)}m after ${cell.backoffLevel} unanswered ping(s)`
      } else if (rate !== undefined && (kindStats.pingsToday >= rate.perDay || kindStats.pingsThisHour >= rate.perHour)) {
        mode = 'off'
        confidence = 70
        reason = `rate reached for ${situation.kind} (${kindStats.pingsToday}/${rate.perDay} today, ${kindStats.pingsThisHour}/${rate.perHour} this hour)`
      } else if (decayed >= PING_AUTO_SCORE_MIN && cell.consecutiveAccepted >= PING_AUTO_STREAK_MIN) {
        mode = 'auto'
        confidence = Math.max(1, Math.min(100, Math.floor(decayed / PING_SCORE_SCALE)))
        reason = `learned - ${cell.consecutiveAccepted} consecutive accepted, score ${renderScore(decayed)}`
      } else if (situation.riskBand === 'routine' && situation.novelty === 'repeat') {
        mode = 'auto'
        confidence = 50
        reason = 'cold-start routine repeat'
      } else {
        mode = 'ask'
        confidence = 30
        reason = 'cold start - nothing learned for this situation yet'
      }
      const delivered = mode !== 'off'
      const nextCell: PingCellRecord = { ...cell, decisions: cell.decisions + 1, lastDecisionMode: mode }
      const hourStats: PingHourStats = state.hourStats[String(hour)] ?? emptyHourStats()
      const nextKind: PingKindStats = delivered
        ? {
            ...kindStats,
            pings: kindStats.pings + 1,
            pingsToday: kindStats.pingsToday + 1,
            pingsThisHour: kindStats.pingsThisHour + 1
          }
        : kindStats
      const record: PingDecisionRecord = { at: now, cellKey, kind: situation.kind, mode, confidence, reason }
      decided = {
        mode,
        confidence,
        learned,
        reason,
        cellKey,
        kind: situation.kind,
        quiet: quiet !== undefined,
        backoffMs: backoffActive ? backoffMs : 0
      }
      return {
        ...state,
        cells: { ...state.cells, [cellKey]: nextCell },
        kindStats: { ...state.kindStats, [situation.kind]: nextKind },
        hourStats: delivered
          ? { ...state.hourStats, [String(hour)]: { ...hourStats, pings: hourStats.pings + 1 } }
          : state.hourStats,
        decisions: state.decisions + 1,
        recent: [...state.recent, record].slice(-PING_RECENT_MAX)
      }
    })
    // mutate() always runs the change callback exactly once, so the closure
    // assignment above is guaranteed; the cast records that invariant.
    return decided as unknown as PingDecision
  }

  /**
   * Feed one human response back into its cell. Durable: the write is awaited
   * - a lost dismissal would make the product interrupt a person who said
   * stop, the one error this module exists to prevent.
   */
  async recordResponse(cellKey: string, response: PingResponse): Promise<PingCellRecord> {
    if (!(PING_RESPONSES as ReadonlyArray<string>).includes(response)) {
      throw new PingPolicyError('pingPolicy/invalid-response', `response "${String(response)}" is not in the closed set`, {
        allowed: [...PING_RESPONSES]
      })
    }
    let updated: PingCellRecord | null = null
    await this.store.mutate((current) => {
      const now = this.clock()
      const state = rollCounters(current, now)
      const cell = state.cells[cellKey]
      if (cell === undefined) {
        throw new PingPolicyError('pingPolicy/cell-unknown', `no ping cell "${cellKey}" has ever been decided`, {
          cellKey
        })
      }
      let next: PingCellRecord
      if (response === 'accepted') {
        next = {
          ...cell,
          score100: Math.min(PING_SCORE_MAX, cell.score100 + PING_ACCEPT_BONUS),
          consecutiveAccepted: cell.consecutiveAccepted + 1,
          accepted: cell.accepted + 1,
          backoffLevel: 0,
          lastTouchedAt: now
        }
      } else if (response === 'ignored') {
        next = {
          ...cell,
          score100: Math.max(0, cell.score100 - PING_IGNORE_PENALTY),
          consecutiveAccepted: 0,
          ignored: cell.ignored + 1,
          backoffLevel: Math.min(5, cell.backoffLevel + 1),
          lastTouchedAt: now
        }
      } else if (response === 'dismissed') {
        // The hard floor: rejecting an ask means do not even ask; rejecting
        // an auto means always ask. Floors never lift.
        const floor = cell.lastDecisionMode === 'ask' ? 'off' : 'ask'
        next = {
          ...cell,
          score100: 0,
          consecutiveAccepted: 0,
          dismissed: cell.dismissed + 1,
          floor,
          backoffLevel: Math.min(5, cell.backoffLevel + 1),
          lastTouchedAt: now
        }
      } else {
        next = {
          ...cell,
          snoozed: cell.snoozed + 1,
          backoffLevel: Math.min(5, cell.backoffLevel + 1),
          lastTouchedAt: now
        }
      }
      updated = next
      const kindStats = state.kindStats[cell.kind] ?? emptyKindStats(now)
      const nextKind: PingKindStats = {
        ...kindStats,
        accepted: kindStats.accepted + (response === 'accepted' ? 1 : 0),
        ignored: kindStats.ignored + (response === 'ignored' ? 1 : 0),
        dismissed: kindStats.dismissed + (response === 'dismissed' ? 1 : 0),
        snoozed: kindStats.snoozed + (response === 'snoozed' ? 1 : 0),
        consecutiveNotAccepted: response === 'accepted' ? 0 : kindStats.consecutiveNotAccepted + 1,
        lastResponseAt: now
      }
      const hour = utcHourOf(now)
      const hourStats = state.hourStats[String(hour)] ?? emptyHourStats()
      return {
        ...state,
        cells: { ...state.cells, [cellKey]: next },
        kindStats: { ...state.kindStats, [cell.kind]: nextKind },
        hourStats: {
          ...state.hourStats,
          [String(hour)]: { ...hourStats, [response]: hourStats[response] + 1, lastAt: now }
        }
      }
    })
    return updated as unknown as PingCellRecord
  }

  /** The derived attention policy at the current clock (pure read). */
  async policyView(): Promise<AttentionPolicy> {
    const state = await this.store.read()
    return deriveAttentionPolicy(state, this.clock())
  }

  /** One cell by key (undefined when never decided). */
  async cell(cellKey: string): Promise<PingCellRecord | undefined> {
    const cell = (await this.store.read()).cells[cellKey]
    return cell === undefined ? undefined : { ...cell }
  }

  /** The bounded explanation ring, newest first. */
  async recentDecisions(limit = 20): Promise<ReadonlyArray<PingDecisionRecord>> {
    const state = await this.store.read()
    const bounded = Math.max(1, Math.min(PING_RECENT_MAX, Math.trunc(limit)))
    return state.recent.slice(-bounded).reverse()
  }

  /**
   * The settings-surface report: every cell with its current recommendation
   * (floors and the learned-auto bar; quiet hours and rates live in the
   * policy view) plus the derived policy itself.
   */
  async report(): Promise<PingReport> {
    const state = await this.store.read()
    const now = this.clock()
    const rows: PingCellReport[] = Object.keys(state.cells)
      .sort()
      .map((cellKey) => {
        const cell = state.cells[cellKey] as PingCellRecord
        const decayed = decayScore(cell.score100, cell.lastTouchedAt, now)
        const learned =
          cell.accepted + cell.ignored + cell.dismissed + cell.snoozed > 0 ||
          cell.score100 > 0 ||
          cell.floor !== 'none'
        let mode: PingMode
        let confidence: number
        let reason: string
        if (cell.floor === 'off') {
          mode = 'off'
          confidence = 100
          reason = 'human rejected being asked about this - stay silent'
        } else if (cell.floor === 'ask') {
          mode = 'ask'
          confidence = 100
          reason = 'human rejected auto for this - always ask first'
        } else if (decayed >= PING_AUTO_SCORE_MIN && cell.consecutiveAccepted >= PING_AUTO_STREAK_MIN) {
          mode = 'auto'
          confidence = Math.max(1, Math.min(100, Math.floor(decayed / PING_SCORE_SCALE)))
          reason = `learned - ${cell.consecutiveAccepted} consecutive accepted, score ${renderScore(decayed)}`
        } else {
          mode = 'ask'
          confidence = 30
          reason = `not at the auto bar yet (needs ${PING_AUTO_STREAK_MIN} consecutive accepted and a live score of 40.00)`
        }
        return {
          cellKey,
          mode,
          confidence,
          learned,
          reason,
          score100: cell.score100,
          decayedScore100: decayed,
          consecutiveAccepted: cell.consecutiveAccepted,
          floor: cell.floor,
          accepted: cell.accepted,
          ignored: cell.ignored,
          dismissed: cell.dismissed,
          snoozed: cell.snoozed,
          decisions: cell.decisions,
          backoffLevel: cell.backoffLevel,
          lastTouchedAt: cell.lastTouchedAt
        }
      })
    return { cells: rows, decisions: state.decisions, policy: deriveAttentionPolicy(state, now) }
  }
}
