/**
 * Degradation ladders: an ordered set of service levels a subsystem steps
 * down through as capacity fades, and back up only on evidence.
 *
 * Descending is always allowed one rung at a time (never skipped);
 * ascending requires a stated piece of evidence, because a ladder that
 * guesses upward is how a degraded subsystem pretends to be healthy.
 */

import { assertTimestamp } from './clock.js'
import { LadderRefusedError, ResilienceArgumentError, UnknownIdError } from './errors.js'

/** One service level on a ladder. */
export interface LadderRung {
  readonly mode: string
  readonly note: string
}

/** Where a ladder currently stands. */
export interface LadderState {
  readonly subsystem: string
  readonly mode: string
  readonly index: number
  readonly rungs: number
}

export type LadderDirection = 'descend' | 'ascend' | 'reset'

/** One recorded move on a ladder. */
export interface LadderTransition {
  readonly subsystem: string
  readonly from: string
  readonly to: string
  readonly direction: LadderDirection
  readonly reason: string
  readonly at: number
}

/** How many transitions a ladder keeps by default. */
export const LADDER_HISTORY_LIMIT = 50

/** One subsystem's degradation ladder, ordered safest-last. */
export class DegradationLadder {
  readonly subsystem: string

  private readonly rungsList: readonly LadderRung[]
  private readonly historyLimit: number
  private rungIndex = 0
  private transitions: LadderTransition[] = []

  constructor(subsystem: string, rungs: readonly LadderRung[], options: { historyLimit?: number } = {}) {
    if (!subsystem.trim()) throw new ResilienceArgumentError('ladder subsystem must be a non-empty string')
    if (rungs.length === 0) throw new ResilienceArgumentError(`ladder "${subsystem}" needs at least one rung`)
    const modes = new Set<string>()
    for (const rung of rungs) {
      if (!rung.mode.trim()) throw new ResilienceArgumentError(`ladder "${subsystem}" has a rung with an empty mode`)
      if (modes.has(rung.mode)) {
        throw new ResilienceArgumentError(`ladder "${subsystem}" repeats rung mode "${rung.mode}"`, { mode: rung.mode })
      }
      modes.add(rung.mode)
    }
    const historyLimit = options.historyLimit ?? LADDER_HISTORY_LIMIT
    if (!Number.isInteger(historyLimit) || historyLimit < 1) {
      throw new ResilienceArgumentError('historyLimit must be an integer >= 1', { historyLimit })
    }
    this.subsystem = subsystem
    this.rungsList = [...rungs]
    this.historyLimit = historyLimit
  }

  /** The ordered rungs, full service first. */
  rungs(): readonly LadderRung[] {
    return this.rungsList
  }

  /** Current state. */
  current(): LadderState {
    return {
      subsystem: this.subsystem,
      mode: this.rungsList[this.rungIndex].mode,
      index: this.rungIndex,
      rungs: this.rungsList.length
    }
  }

  /** Current mode name. */
  mode(): string {
    return this.rungsList[this.rungIndex].mode
  }

  /** Whether the ladder is at full service. */
  atCeiling(): boolean {
    return this.rungIndex === 0
  }

  /** Whether the ladder is at its last, safest rung. */
  atFloor(): boolean {
    return this.rungIndex === this.rungsList.length - 1
  }

  /** The note attached to the current rung. */
  note(): string {
    return this.rungsList[this.rungIndex].note
  }

  /** Step one rung down (toward safety); clamps at the floor. */
  descend(at: number, reason = 'capacity faded'): LadderState {
    assertTimestamp(at)
    if (this.rungIndex >= this.rungsList.length - 1) return this.current()
    const from = this.mode()
    this.rungIndex++
    this.recordTransition(from, reason, at, 'descend')
    return this.current()
  }

  /** Step one rung up (toward full service); refused without evidence. */
  ascend(at: number, evidence: string): LadderState {
    assertTimestamp(at)
    if (evidence.trim().length === 0) {
      throw new LadderRefusedError(this.subsystem, 'ascending needs evidence; the ladder never guesses upward')
    }
    if (this.rungIndex <= 0) return this.current()
    const from = this.mode()
    this.rungIndex--
    this.recordTransition(from, evidence, at, 'ascend')
    return this.current()
  }

  /** Return to full service (an operator decision, recorded with its reason). */
  reset(at: number, reason = 'operator reset'): LadderState {
    assertTimestamp(at)
    if (!reason.trim()) throw new ResilienceArgumentError('a ladder reset needs a reason')
    if (this.rungIndex === 0) return this.current()
    const from = this.mode()
    this.rungIndex = 0
    this.recordTransition(from, reason, at, 'reset')
    return this.current()
  }

  /** Recorded transitions, oldest first, bounded by the history limit. */
  history(limit = LADDER_HISTORY_LIMIT): readonly LadderTransition[] {
    if (!Number.isInteger(limit) || limit < 0) {
      throw new ResilienceArgumentError('history limit must be an integer >= 0', { limit })
    }
    if (limit === 0) return []
    return this.transitions.slice(-limit)
  }

  private recordTransition(from: string, reason: string, at: number, direction: LadderDirection): void {
    this.transitions.push({ subsystem: this.subsystem, from, to: this.mode(), direction, reason, at })
    if (this.transitions.length > this.historyLimit) this.transitions.shift()
  }
}

/** A named collection of ladders, one per subsystem. */
export class LadderRegistry {
  private readonly ladders = new Map<string, DegradationLadder>()

  /** Add a ladder; subsystem ids are unique. */
  add(ladder: DegradationLadder): void {
    if (this.ladders.has(ladder.subsystem)) {
      throw new ResilienceArgumentError(`ladder "${ladder.subsystem}" is already registered`, {
        subsystem: ladder.subsystem
      })
    }
    this.ladders.set(ladder.subsystem, ladder)
  }

  /** Create-and-add a ladder in one step. */
  create(subsystem: string, rungs: readonly LadderRung[]): DegradationLadder {
    const ladder = new DegradationLadder(subsystem, rungs)
    this.add(ladder)
    return ladder
  }

  get(subsystem: string): DegradationLadder | undefined {
    return this.ladders.get(subsystem)
  }

  require(subsystem: string): DegradationLadder {
    const ladder = this.ladders.get(subsystem)
    if (!ladder) throw new UnknownIdError('ladder', subsystem, this.ids())
    return ladder
  }

  ids(): readonly string[] {
    return [...this.ladders.keys()]
  }

  states(): readonly LadderState[] {
    return [...this.ladders.values()].map((ladder) => ladder.current())
  }

  /** How many ladders sit at full service versus degraded. */
  rollup(): { ladders: number; atFull: number; degraded: number; worst: LadderState | null } {
    const states = this.states()
    const atFull = states.filter((state) => state.index === 0).length
    let worst: LadderState | null = null
    let worstRatio = -1
    for (const state of states) {
      const span = Math.max(1, state.rungs - 1)
      const ratio = state.index / span
      if (ratio > worstRatio) {
        worstRatio = ratio
        worst = state
      }
    }
    return { ladders: states.length, atFull, degraded: states.length - atFull, worst }
  }
}
