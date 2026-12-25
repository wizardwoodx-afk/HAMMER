/**
 * SelfImpulse — the semantic loop guard: an agent that keeps doing the same
 * thing must be stopped before it burns the budget.
 *
 * Long-horizon agents fail in a characteristic way: they repeat an action
 * (click the same button, re-run the same search, rewrite the same file)
 * convinced each time that this attempt will be different. The loop guard
 * watches the *semantic* stream of actions — action name plus a signature
 * digest of the normalized arguments — and trips on two signals:
 *
 * 1. **Exact tail repetition.** The action stream is decomposed into
 *    consecutive bigrams and trigrams (n-grams, n ∈ {2, 3}). When the tail
 *    of the stream is k consecutive copies of one n-gram and k reaches
 *    `repetitionThreshold` (default 4), the guard trips. `[a,b]` four times
 *    in a row, or a single action eight times in a row (bigram `[a,a]`
 *    repeated 4×), both trip.
 * 2. **Window similarity.** The sliding window of observations is split
 *    into two consecutive halves; the Jaccard similarity of their
 *    semantic-token sets measures how much the second half repeats the
 *    first. A similarity strictly above `similarityThreshold` (default
 *    0.92) earns a strike; `similarityStrikes` strikes in a row (default
 *    2) trip the guard.
 *
 * The policy decides what a trip means: `'halted'` (stop the run),
 * `'deescalated'` (drop autonomy a level), or `'flagged'` (keep going, but
 * tell the human). After an alert the window and strikes reset, so a
 * flagged run must rebuild a fresh pattern before it can trip again.
 *
 * The module is a pure core (`analyzeLoopWindow`, `extractNgrams`,
 * `jaccardSimilarity`, `countTailRepetitions`) plus a stateful, persisted
 * wrapper (`LoopGuard`) that keeps the observation window and alert
 * history per run and survives restarts.
 *
 * Public surface: `LoopGuardConfig`, `DEFAULT_LOOP_GUARD_CONFIG`,
 * `validateLoopGuardConfig`, `ActionObservation`, `LoopSignal`,
 * `LoopAlert`, `extractNgrams`, `jaccardSimilarity`, `countTailRepetitions`,
 * `analyzeLoopWindow`, `LoopGuardCore`, `LoopGuard`.
 */
import { join } from 'node:path'
import { SelfImpulseError } from '@shared/sovereign'
import { isId, newId } from '../sovereign-support/contracts'
import type { LoopAlert as LoopAlertContract, LoopAlertId, RunId } from '@shared/sovereign'
import { assertNonEmptyString, isRecord, nowIso } from '../sovereign-support/fs-utils'
import { AtomicJsonFile } from '../sovereign-support/atomic-json'

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** What the guard does when it trips. */
export type LoopAction = 'halted' | 'deescalated' | 'flagged'

/** Tuning knobs of the loop guard. */
export interface LoopGuardConfig {
  /** Sliding window of observations kept for analysis (8 … 256). */
  windowSize: number
  /** Consecutive copies of one n-gram that trip (≥ 2). */
  repetitionThreshold: number
  /** Jaccard similarity above which a strike is earned (0 … 1). */
  similarityThreshold: number
  /** Consecutive high-similarity strikes that trip (≥ 1). */
  similarityStrikes: number
  /** The configured response to a trip. */
  action: LoopAction
}

/** Production defaults: 4 repetitions, or > 0.92 similarity twice. */
export const DEFAULT_LOOP_GUARD_CONFIG: LoopGuardConfig = {
  windowSize: 32,
  repetitionThreshold: 4,
  similarityThreshold: 0.92,
  similarityStrikes: 2,
  action: 'halted'
}

/**
 * Validate a (possibly partial) loop-guard configuration against its
 * bounds, filling unspecified members from `DEFAULT_LOOP_GUARD_CONFIG`.
 * Throws `INVALID_INPUT` naming the offending field.
 */
export function validateLoopGuardConfig(partial: Partial<LoopGuardConfig>): LoopGuardConfig {
  const merged: LoopGuardConfig = { ...DEFAULT_LOOP_GUARD_CONFIG, ...partial }
  if (
    !Number.isInteger(merged.windowSize) ||
    merged.windowSize < 8 ||
    merged.windowSize > 256
  ) {
    throw new SelfImpulseError('INVALID_INPUT', 'loop guard windowSize must be an integer in 8..256')
  }
  if (!Number.isInteger(merged.repetitionThreshold) || merged.repetitionThreshold < 2) {
    throw new SelfImpulseError('INVALID_INPUT', 'loop guard repetitionThreshold must be an integer ≥ 2')
  }
  if (typeof merged.similarityThreshold !== 'number' || merged.similarityThreshold < 0 || merged.similarityThreshold > 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'loop guard similarityThreshold must be a number in 0..1')
  }
  if (!Number.isInteger(merged.similarityStrikes) || merged.similarityStrikes < 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'loop guard similarityStrikes must be an integer ≥ 1')
  }
  if (merged.action !== 'halted' && merged.action !== 'deescalated' && merged.action !== 'flagged') {
    throw new SelfImpulseError('INVALID_INPUT', 'loop guard action must be halted, deescalated or flagged')
  }
  return merged
}

// ---------------------------------------------------------------------------
// Pure analysis primitives
// ---------------------------------------------------------------------------

/** One observed action: its name plus a digest of its normalized arguments. */
export interface ActionObservation {
  actionName: string
  /** Stable digest of the semantic signature (caller-computed). */
  signatureDigest: string
  at: string
}

/** The unit separator between action name and signature inside a token. */
const TOKEN_SEPARATOR = '\x1f'

/** The semantic token of an observation: name + signature digest. */
function tokenOf(observation: ActionObservation): string {
  return `${observation.actionName}${TOKEN_SEPARATOR}${observation.signatureDigest}`
}

/**
 * Extract the consecutive n-grams (n ∈ {2, 3}) of a token sequence, in
 * order. `extractNgrams(tokens, 2)` of `[a,b,c]` is `[[a,b],[b,c]]`. Fewer
 * than n tokens yield `[]`.
 */
export function extractNgrams(tokens: readonly string[], n: 2 | 3): string[][] {
  if (n !== 2 && n !== 3) {
    throw new SelfImpulseError('INVALID_INPUT', 'extractNgrams: n must be 2 or 3')
  }
  const grams: string[][] = []
  for (let i = 0; i + n <= tokens.length; i++) {
    grams.push(tokens.slice(i, i + n))
  }
  return grams
}

/**
 * Jaccard similarity `|A ∩ B| / |A ∪ B|` of two token sets: 1 for identical
 * sets, 0 for disjoint ones, and the exact ratio in between.
 */
export function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1
  if (a.size === 0 || b.size === 0) return 0
  let intersection = 0
  for (const value of a) {
    if (b.has(value)) intersection += 1
  }
  const union = a.size + b.size - intersection
  return union === 0 ? 1 : intersection / union
}

/**
 * Count how many times the trailing n-gram of `tokens` repeats
 * consecutively at the end of the sequence: the largest k such that the
 * last k·n tokens are k copies of the final n-gram. Returns `null` when
 * there are fewer than n tokens.
 *
 * Examples: `[a,b,a,b,a,b,a,b]` with n=2 → 4; `[x,a,b,a,b]` with n=2 → 2;
 * `[a,b,c]` with n=2 → 1.
 */
export function countTailRepetitions(tokens: readonly string[], n: 2 | 3): { pattern: string[]; repetitions: number } | null {
  if (tokens.length < n) return null
  const unit = tokens.slice(tokens.length - n)
  let k = 1
  while (tokens.length >= (k + 1) * n) {
    const start = tokens.length - (k + 1) * n
    let matches = true
    for (let i = 0; i < n; i++) {
      if (tokens[start + i] !== unit[i]) {
        matches = false
        break
      }
    }
    if (!matches) break
    k += 1
  }
  return { pattern: [...unit], repetitions: k }
}

/** Why the guard tripped. */
export type LoopSignalReason = 'repetition' | 'similarity'

/** What the pure analyzer detected on one observation. */
export interface LoopSignal {
  reason: LoopSignalReason
  /** The repeating n-gram of action names, most recent last (2 … 3 long). */
  pattern: string[]
  /** Consecutive repetitions of the pattern (repetition trips only). */
  repetitions: number
  /** Current window-pair similarity, 0 … 1. */
  similarity: number
  /** High-similarity strikes accumulated so far. */
  strikes: number
  /** Human-readable explanation carried into the alert detail. */
  detail: string
}

/** The result of one `analyzeLoopWindow` pass. */
export interface LoopAnalysis {
  signal: LoopSignal | null
  similarity: number | null
  strikes: number
}

/**
 * The pure loop analyzer: given the full observation window (oldest first)
 * and the accumulated similarity strikes, decide whether this state trips.
 * This function never mutates and never touches disk — the stateful
 * wrapper owns the window and persistence.
 */
export function analyzeLoopWindow(
  observations: readonly ActionObservation[],
  strikesIn: number,
  config: LoopGuardConfig
): LoopAnalysis {
  const tokens = observations.map(tokenOf)
  // Signal 1: exact tail repetition of a bigram or trigram.
  let best: { pattern: string[]; repetitions: number } | null = null
  for (const n of [3, 2] as const) {
    const counted = countTailRepetitions(tokens, n)
    if (counted === null) continue
    if (best === null || counted.repetitions > best.repetitions) {
      best = { pattern: counted.pattern, repetitions: counted.repetitions }
    }
  }
  const repetitionTrip = best !== null && best.repetitions >= config.repetitionThreshold
  // Signal 2: Jaccard similarity between the two consecutive window halves.
  const half = Math.floor(config.windowSize / 2)
  let similarity: number | null = null
  let strikes = strikesIn
  if (observations.length >= half * 2 && half > 0) {
    const recent = observations.slice(observations.length - half)
    const previous = observations.slice(observations.length - half * 2, observations.length - half)
    similarity = jaccardSimilarity(new Set(recent.map(tokenOf)), new Set(previous.map(tokenOf)))
    if (similarity > config.similarityThreshold) {
      strikes += 1
    } else {
      strikes = 0
    }
  }
  if (repetitionTrip && best !== null) {
    const actionNames = observations.slice(observations.length - best.pattern.length).map((o) => o.actionName)
    return {
      signal: {
        reason: 'repetition',
        pattern: actionNames,
        repetitions: best.repetitions,
        similarity: similarity ?? 0,
        strikes,
        detail: `action pattern [${actionNames.join(', ')}] repeated ${best.repetitions} times consecutively (threshold ${config.repetitionThreshold})`
      },
      similarity,
      strikes
    }
  }
  if (similarity !== null && strikes >= config.similarityStrikes) {
    return {
      signal: {
        reason: 'similarity',
        pattern: lastActionNames(observations, 2),
        repetitions: 1,
        similarity,
        strikes,
        detail: `consecutive action windows ${(similarity * 100).toFixed(1)}% similar for ${strikes} observation(s) in a row (threshold ${(config.similarityThreshold * 100).toFixed(1)}%)`
      },
      similarity,
      strikes
    }
  }
  return { signal: null, similarity, strikes }
}

/** The last `count` action names in the window, most recent last. */
function lastActionNames(observations: readonly ActionObservation[], count: number): string[] {
  return observations.slice(Math.max(0, observations.length - count)).map((o) => o.actionName)
}

// ---------------------------------------------------------------------------
// Stateful core (in memory)
// ---------------------------------------------------------------------------

/**
 * The in-memory state machine over one observation window. Holds the
 * sliding window and strike counter; consults `analyzeLoopWindow` on every
 * observation; resets after a trip so one pattern cannot re-fire on every
 * subsequent observation.
 */
export class LoopGuardCore {
  private readonly config: LoopGuardConfig
  private window: ActionObservation[]
  private strikes: number
  private tripCount: number

  constructor(config: Partial<LoopGuardConfig> = {}) {
    this.config = validateLoopGuardConfig(config)
    this.window = []
    this.strikes = 0
    this.tripCount = 0
  }

  /** The effective configuration of this core. */
  readonly configuration = (): LoopGuardConfig => ({ ...this.config })

  /** The current observation window (oldest first). */
  currentWindow(): readonly ActionObservation[] {
    return [...this.window]
  }

  /** Current consecutive high-similarity strikes. */
  currentStrikes(): number {
    return this.strikes
  }

  /** How many times this core has tripped since construction (or reset). */
  trips(): number {
    return this.tripCount
  }

  /**
   * Observe one action. Returns the analysis of the resulting state: a
   * non-null `signal` means the guard tripped and the window has been
   * reset (the caller records the alert; further observations start from
   * a clean slate).
   */
  observe(observation: ActionObservation): LoopAnalysis {
    if (!isRecord(observation) || typeof observation.actionName !== 'string' || observation.actionName.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'observe: actionName must be a non-empty string')
    }
    this.window.push(observation)
    if (this.window.length > this.config.windowSize) {
      this.window = this.window.slice(this.window.length - this.config.windowSize)
    }
    const analysis = analyzeLoopWindow(this.window, this.strikes, this.config)
    if (analysis.signal !== null) {
      this.tripCount += 1
      this.window = []
      this.strikes = 0
      return analysis
    }
    this.strikes = analysis.strikes
    return analysis
  }

  /** Rebuild the core from persisted state (window + strikes). */
  restore(window: readonly ActionObservation[], strikes: number, tripCount: number): void {
    if (!Array.isArray(window) || window.length > this.config.windowSize) {
      throw new SelfImpulseError('INVALID_INPUT', 'restore: window exceeds the configured window size')
    }
    this.window = window.map((o) => ({ ...o }))
    this.strikes = strikes
    this.tripCount = tripCount
  }
}

// ---------------------------------------------------------------------------
// Persisted wrapper
// ---------------------------------------------------------------------------

/** The persisted per-run loop-guard state document. */
export interface LoopGuardStateFile {
  runId: string
  config: LoopGuardConfig
  window: ActionObservation[]
  strikes: number
  tripCount: number
  alerts: LoopAlertContract[]
  totalObserved: number
}

/** The wire alert (re-exported under a local alias for clarity). */
export type LoopAlert = LoopAlertContract

/** Path of the per-run loop-guard state file. */
export function loopGuardFileFor(storeDir: string, runId: RunId): string {
  return join(storeDir, 'loopguard', `${runId}.json`)
}

/**
 * The stateful, crash-safe loop guard for one run: wraps a `LoopGuardCore`
 * with `AtomicJsonFile` persistence so the observation window, strike
 * counter and alert history survive restarts, and materializes trips as
 * `LoopAlert` records (lop-prefixed ids, run-linked, policy-stamped).
 *
 * `observe` returns the alert when the guard trips, `null` otherwise —
 * the host is expected to journal a `loop_guard` frame and honor the
 * configured action (halt / de-escalate / flag).
 */
export class LoopGuard {
  readonly runId: RunId
  readonly config: LoopGuardConfig
  private readonly core: LoopGuardCore
  private readonly file: AtomicJsonFile<LoopGuardStateFile>
  private loaded: boolean

  /**
   * @param storeDir root durable-store directory; per-run state lives at
   * `<storeDir>/loopguard/<runId>.json`.
   * @param runId the sovereign run this guard watches.
   * @param config optional overrides of `DEFAULT_LOOP_GUARD_CONFIG`.
   */
  constructor(storeDir: string, runId: RunId, config: Partial<LoopGuardConfig> = {}) {
    if (!isId(runId, 'srun')) {
      throw new SelfImpulseError('INVALID_INPUT', 'LoopGuard: runId must be an srun_ identifier')
    }
    this.runId = runId
    this.config = validateLoopGuardConfig(config)
    this.core = new LoopGuardCore(this.config)
    this.loaded = false
    this.file = new AtomicJsonFile<LoopGuardStateFile>(
      loopGuardFileFor(storeDir, runId),
      (raw): LoopGuardStateFile => validateLoopGuardState(raw, runId),
      (): LoopGuardStateFile => ({ runId, config: { ...this.config }, window: [], strikes: 0, tripCount: 0, alerts: [], totalObserved: 0 })
    )
  }

  /** Load (once) and return the persisted state. */
  private async state(): Promise<LoopGuardStateFile> {
    const state = await this.file.read()
    if (!this.loaded) {
      this.core.restore(state.window, state.strikes, state.tripCount)
      this.loaded = true
    }
    return state
  }

  /**
   * Observe one action of the run. Returns the trip alert when the guard
   * fires (and persists the reset window plus the alert), otherwise `null`.
   */
  async observe(actionName: string, signatureDigest: string): Promise<LoopAlert | null> {
    const name = assertNonEmptyString(actionName, 'actionName', 128)
    const digest = assertNonEmptyString(signatureDigest, 'signatureDigest', 128)
    await this.state()
    const analysis = this.core.observe({ actionName: name, signatureDigest: digest, at: nowIso() })
    if (analysis.signal === null) {
      await this.persist(analysis.strikes, null, 1)
      return null
    }
    const signal = analysis.signal
    const alert: LoopAlert = {
      id: newId<LoopAlertId>('lop'),
      runId: this.runId,
      at: nowIso(),
      pattern: signal.pattern,
      repetitions: signal.repetitions,
      similarity: signal.similarity,
      action: this.config.action,
      detail: signal.detail
    }
    await this.persist(0, alert, 1)
    return alert
  }

  /** Every alert this guard has raised for the run, oldest first. */
  async alerts(): Promise<readonly LoopAlert[]> {
    const state = await this.state()
    return [...state.alerts]
  }

  /** The current in-memory observation window (oldest first). */
  window(): readonly ActionObservation[] {
    return this.core.currentWindow()
  }

  /** Write the core state (and an optional new alert) durably. */
  private async persist(strikes: number, alert: LoopAlert | null, observedDelta: number): Promise<void> {
    await this.file.mutate((current): LoopGuardStateFile => ({
      runId: this.runId,
      config: { ...this.config },
      window: this.core.currentWindow().map((o) => ({ ...o })),
      strikes,
      tripCount: this.core.trips(),
      alerts: alert === null ? current.alerts : [...current.alerts, alert],
      totalObserved: current.totalObserved + observedDelta
    }))
  }
}

/** Validate a decoded loop-guard state document; throws INVALID_INPUT. */
function validateLoopGuardState(raw: unknown, runId: string): LoopGuardStateFile {
  if (!isRecord(raw)) {
    throw new SelfImpulseError('INVALID_INPUT', 'loop guard state must be a plain object')
  }
  if (raw.runId !== runId) {
    throw new SelfImpulseError('INVALID_INPUT', `loop guard state belongs to run ${String(raw.runId)}, expected ${runId}`)
  }
  const config = validateLoopGuardConfig(raw.config as Partial<LoopGuardConfig>)
  if (!Array.isArray(raw.window) || typeof raw.strikes !== 'number' || typeof raw.tripCount !== 'number' || !Array.isArray(raw.alerts) || typeof raw.totalObserved !== 'number') {
    throw new SelfImpulseError('INVALID_INPUT', 'loop guard state has malformed members')
  }
  for (const observation of raw.window) {
    if (!isRecord(observation) || typeof observation.actionName !== 'string' || typeof observation.signatureDigest !== 'string' || typeof observation.at !== 'string') {
      throw new SelfImpulseError('INVALID_INPUT', 'loop guard state window has a malformed observation')
    }
  }
  for (const alert of raw.alerts) {
    if (
      !isRecord(alert) ||
      !isId(alert.id, 'lop') ||
      alert.runId !== runId ||
      !Array.isArray(alert.pattern) ||
      alert.pattern.length < 2 ||
      alert.pattern.length > 12 ||
      typeof alert.repetitions !== 'number' ||
      typeof alert.similarity !== 'number' ||
      (alert.action !== 'halted' && alert.action !== 'deescalated' && alert.action !== 'flagged') ||
      typeof alert.detail !== 'string'
    ) {
      throw new SelfImpulseError('INVALID_INPUT', 'loop guard state has a malformed alert')
    }
  }
  return raw as unknown as LoopGuardStateFile
}
