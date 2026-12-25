/**
 * Deterministic next actions for commitments.
 *
 * Given a commitment (and its open drift signals), decide the single most
 * useful next step and rank it by urgency. Every rule is a pure function of
 * the record and the clock - no model call, no randomness. This is what a
 * "what should I do about this?" surface renders, and it always agrees with
 * the drift sentinel because it reads the same signals.
 */

import type { Commitment, DriftSignal } from '@co-think/contracts'

export interface NextAction {
  readonly commitmentId: string
  /** Higher = more urgent. Used to sort a list. */
  readonly priority: number
  readonly action: string
  readonly reason: string
}

const DAY_MS = 86_400_000

function daysPastDue(commitment: Commitment, nowMs: number): number {
  const due = Date.parse(commitment.dueAt)
  if (!Number.isFinite(due) || !Number.isFinite(nowMs) || due >= nowMs) return 0
  return Math.floor((nowMs - due) / DAY_MS)
}

function openSignalsFor(signals: readonly DriftSignal[] | undefined, commitmentId: string): DriftSignal[] {
  return (signals ?? []).filter(
    (signal) => signal.commitmentId === commitmentId && signal.acknowledgedAt === null
  )
}

/**
 * Decide the next action for one commitment. Resolved commitments yield a
 * "nothing to do" action at priority 0 so callers can render a complete list
 * without special-casing.
 */
export function nextActionFor(
  commitment: Commitment,
  signals?: readonly DriftSignal[],
  now?: string
): NextAction {
  const base = { commitmentId: commitment.id }
  if (commitment.status === 'done') {
    return { ...base, priority: 0, action: 'Nothing to do', reason: 'This commitment is complete.' }
  }
  if (commitment.status === 'cancelled') {
    return { ...base, priority: 0, action: 'Nothing to do', reason: 'This commitment was cancelled.' }
  }

  if (!commitment.confirmed) {
    return {
      ...base,
      priority: 95,
      action: 'Confirm the wording',
      reason: 'The promise came from vague language and needs your confirmation before it is watched.'
    }
  }

  const nowMs = now !== undefined ? Date.parse(now) : Date.now()
  const overdueDays = daysPastDue(commitment, nowMs)
  const openSignals = openSignalsFor(signals, commitment.id)
  const kinds = new Set(openSignals.map((signal) => signal.kind))

  if (overdueDays > 0) {
    return {
      ...base,
      priority: 90 + Math.min(overdueDays, 9),
      action: 'Complete, reschedule, or withdraw',
      reason: `This is ${overdueDays} day${overdueDays === 1 ? '' : 's'} past its due time and still open.`
    }
  }

  if (kinds.has('deadline-moved')) {
    return {
      ...base,
      priority: 75,
      action: 'Re-check the real deadline',
      reason: 'The due time has moved repeatedly; set it once or split the promise.'
    }
  }

  if (kinds.has('prerequisite-open')) {
    return {
      ...base,
      priority: 70,
      action: 'Resolve the prerequisites',
      reason: 'A watched prerequisite is still pending as the due time approaches.'
    }
  }

  if (kinds.has('artifact-missing')) {
    return {
      ...base,
      priority: 65,
      action: 'Produce or relocate the artifact',
      reason: 'A promised artifact was not found in the searched scope.'
    }
  }

  if (commitment.status === 'missed') {
    return {
      ...base,
      priority: 60,
      action: 'Recommit or let it go',
      reason: 'This commitment was missed; set a new due time or withdraw it.'
    }
  }

  const due = Date.parse(commitment.dueAt)
  if (Number.isFinite(due) && Number.isFinite(nowMs)) {
    const hoursUntil = (due - nowMs) / 3_600_000
    if (hoursUntil <= 48) {
      return {
        ...base,
        priority: 50,
        action: 'Prepare to finish',
        reason: `Due in ${Math.max(1, Math.round(hoursUntil))} hour${Math.round(hoursUntil) === 1 ? '' : 's'}.`
      }
    }
    return {
      ...base,
      priority: 10,
      action: 'Keep on track',
      reason: `Due ${new Date(due).toISOString().slice(0, 10)}.`
    }
  }

  return { ...base, priority: 20, action: 'Keep on track', reason: 'Open with no urgency signal.' }
}

export interface RankedNextActions {
  readonly actions: readonly NextAction[]
  /** The single most urgent action, or null for an empty list. */
  readonly top: NextAction | null
}

/**
 * Rank the next action for every commitment, most urgent first. Ties break by
 * due time, then by id, so the order is stable across calls.
 */
export function rankNextActions(
  commitments: readonly Commitment[],
  signals?: readonly DriftSignal[],
  now?: string
): RankedNextActions {
  const actions = commitments
    .map((commitment) => nextActionFor(commitment, signals, now))
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority
      return a.commitmentId.localeCompare(b.commitmentId)
    })
  return { actions, top: actions[0] ?? null }
}

/** Only the commitments that still need a human action (priority > 0). */
export function actionable(
  commitments: readonly Commitment[],
  signals?: readonly DriftSignal[],
  now?: string
): readonly NextAction[] {
  return rankNextActions(commitments, signals, now).actions.filter((action) => action.priority > 0)
}