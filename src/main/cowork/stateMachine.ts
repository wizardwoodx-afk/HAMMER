import type { CoworkTaskState } from '@shared/cowork'

/**
 * The Work case state machine.
 *
 * WHY THIS EXISTS. `CoworkTaskState` declares fifteen states, and before this
 * module the coordinator simply assigned `state:` at each site. Nothing checked
 * that a move was legal, so `completed` could be followed by `running`, or a
 * case could jump from `draft` straight to `verifying` without ever having been
 * planned. A governance framework that cannot say where a case has been cannot
 * say what was authorised, and a case that can be in any state from any other
 * state is not a state machine — it is a string.
 *
 * THE CONTRACT. Every legal move is listed here, in one place, with the reason
 * it is legal. Everything else is refused, loudly, with the states that *would*
 * have been legal. There is no default-allow: an unlisted transition is a bug,
 * not an oversight to be tolerated.
 *
 * TERMINAL STATES. `completed`, `partial`, `unknown` and `cancelled` are
 * terminal. `failed` is not, because a failed run is the normal way a retry
 * starts. Nothing here reaches into the store — this module answers "may this
 * happen?" and the caller performs it.
 */

/** Every state, in the order a case normally moves through them. */
export const STATE_ORDER: readonly CoworkTaskState[] = [
  'draft',
  'scoped',
  'planned',
  'waiting-input',
  'waiting-approval',
  'waiting-dependency',
  'queued',
  'running',
  'verifying',
  'completed',
  'partial',
  'unknown',
  'blocked',
  'failed',
  'cancelled'
] as const

/** A state no case may leave. Reaching one ends the case. */
export const TERMINAL_STATES: ReadonlySet<CoworkTaskState> = new Set([
  'completed',
  'partial',
  'unknown',
  'cancelled'
])

/** A state in which the case is waiting on someone or something else. */
export const WAITING_STATES: ReadonlySet<CoworkTaskState> = new Set([
  'waiting-input',
  'waiting-approval',
  'waiting-dependency',
  'blocked'
])

/** A state in which the case is making progress on its own. */
export const ACTIVE_STATES: ReadonlySet<CoworkTaskState> = new Set(['queued', 'running', 'verifying'])

/**
 * One legal move, and the human reason it is allowed.
 *
 * The reason is not decoration: it is what an operator reads when an audit asks
 * why a case went from A to B, and it is what the UI shows when it explains the
 * move. An empty reason is a defect.
 */
export interface Transition {
  readonly from: CoworkTaskState
  readonly to: CoworkTaskState
  readonly reason: string
}

const T = (from: CoworkTaskState, to: CoworkTaskState, reason: string): Transition => ({
  from,
  to,
  reason
})

/**
 * The whole table. Order within a `from` group is presentation order for the UI
 * hint, not priority.
 */
export const TRANSITIONS: readonly Transition[] = [
  /* ---- scoping ---- */
  T('draft', 'scoped', 'The goal, constraints and success criteria are captured.'),
  T('draft', 'cancelled', 'The case was abandoned before any work was scoped.'),

  /* ---- planning ---- */
  T('scoped', 'planned', 'A plan exists and its steps are known.'),
  T('scoped', 'waiting-input', 'A question was asked that a person must answer before planning.'),
  T('scoped', 'blocked', 'Scoping found something that prevents planning.'),
  T('scoped', 'cancelled', 'The case was abandoned after scoping.'),

  /* ---- waiting states return to planning ---- */
  T('waiting-input', 'planned', 'The person answered, and planning can proceed.'),
  T('waiting-input', 'scoped', 'The answer changed the goal enough to re-scope.'),
  T('waiting-input', 'cancelled', 'The case was abandoned while waiting for input.'),

  T('waiting-approval', 'queued', 'The approval was granted and the case is ready to run.'),
  T('waiting-approval', 'planned', 'The approval changed the plan, so it needs planning again.'),
  T('waiting-approval', 'blocked', 'The approval was refused with conditions that block the work.'),
  T('waiting-approval', 'cancelled', 'The case was abandoned while waiting for approval.'),

  T('waiting-dependency', 'queued', 'The cases this one waited on are all resolved.'),
  T('waiting-dependency', 'blocked', 'A dependency resolved in a way that blocks this case.'),
  T('waiting-dependency', 'cancelled', 'The case was abandoned while waiting on dependencies.'),

  T('blocked', 'planned', 'The blocker was cleared and planning resumes.'),
  T('blocked', 'cancelled', 'The case was abandoned while blocked.'),

  /* ---- planning to run ---- */
  T('planned', 'queued', 'The plan is approved and the case is waiting for capacity.'),
  T('planned', 'waiting-approval', 'The plan needs a human decision before it may run.'),
  T('planned', 'waiting-dependency', 'The plan depends on other cases finishing first.'),
  T('planned', 'waiting-input', 'Planning raised a question for a person.'),
  T('planned', 'blocked', 'Planning found a blocker.'),
  T('planned', 'cancelled', 'The case was abandoned after planning.'),

  /* ---- the run ---- */
  T('queued', 'running', 'The engine accepted the run and started an episode.'),
  T('queued', 'blocked', 'The queue could not dispatch, and the reason blocks the case.'),
  T('queued', 'cancelled', 'The case was cancelled before it started.'),

  T('running', 'verifying', 'The engine finished and the result is being checked.'),
  T('running', 'waiting-approval', 'The run stopped at an action that needs a human.'),
  T('running', 'waiting-input', 'The run stopped with a question for a person.'),
  T('running', 'blocked', 'The run hit a blocker it cannot clear itself.'),
  T('running', 'failed', 'The run ended in an error.'),
  T('running', 'cancelled', 'The run was cancelled by a person.'),

  /* ---- verification ---- */
  T('verifying', 'completed', 'Every success criterion is backed by verified evidence.'),
  T('verifying', 'partial', 'Some criteria are verified and the rest are unresolved.'),
  T('verifying', 'unknown', 'The result could not be determined either way.'),
  T('verifying', 'failed', 'Verification found the work did not meet the criteria.'),
  T('verifying', 'running', 'Verification found a defect and the case is being reworked.'),
  T('verifying', 'cancelled', 'The case was cancelled during verification.'),

  /* ---- recovery ---- */
  T('failed', 'planned', 'A person or the system decided to retry, so the plan is re-entered.'),
  T('failed', 'cancelled', 'The case was abandoned after failing.')
]

const LEGAL: ReadonlyMap<CoworkTaskState, ReadonlyArray<Transition>> = (() => {
  const byFrom = new Map<CoworkTaskState, Transition[]>()
  for (const t of TRANSITIONS) {
    const list = byFrom.get(t.from)
    if (list) list.push(t)
    else byFrom.set(t.from, [t])
  }
  return byFrom
})()

/** Why a transition was refused. Stable, machine-readable, and shown to people. */
export type TransitionRefusalCode =
  | 'unknown-state'
  | 'terminal-state'
  | 'self-transition'
  | 'not-permitted'

export class TransitionError extends Error {
  readonly code: TransitionRefusalCode
  readonly from: CoworkTaskState
  readonly to: CoworkTaskState
  /** The moves that would have been legal, so the caller can suggest one. */
  readonly permitted: readonly CoworkTaskState[]

  constructor(
    code: TransitionRefusalCode,
    from: CoworkTaskState,
    to: CoworkTaskState,
    permitted: readonly CoworkTaskState[],
    message: string
  ) {
    super(message)
    this.name = 'TransitionError'
    this.code = code
    this.from = from
    this.to = to
    this.permitted = permitted
  }
}

/** The states this one may move to, in table order. */
export function nextStates(from: CoworkTaskState): readonly CoworkTaskState[] {
  return (LEGAL.get(from) ?? []).map((t) => t.to)
}

/** The reason attached to a specific legal move, for audit and for the UI. */
export function reasonFor(from: CoworkTaskState, to: CoworkTaskState): string | undefined {
  return (LEGAL.get(from) ?? []).find((t) => t.to === to)?.reason
}

export function isTerminal(state: CoworkTaskState): boolean {
  return TERMINAL_STATES.has(state)
}

export function isWaiting(state: CoworkTaskState): boolean {
  return WAITING_STATES.has(state)
}

export function isActive(state: CoworkTaskState): boolean {
  return ACTIVE_STATES.has(state)
}

/** True when a case in this state may still change without human intervention. */
export function isSettled(state: CoworkTaskState): boolean {
  return isTerminal(state) || isWaiting(state)
}

export type TransitionCheck =
  | { readonly allowed: true; readonly reason: string }
  | {
      readonly allowed: false
      readonly code: TransitionRefusalCode
      readonly message: string
      readonly permitted: readonly CoworkTaskState[]
    }

/**
 * May a case move from `from` to `to`?
 *
 * Returns a refusal rather than throwing, so a caller that wants to explain the
 * situation in a sentence can do so without a try/catch. Use `assertTransition`
 * when a refusal should abort.
 */
export function canTransition(from: CoworkTaskState, to: CoworkTaskState): TransitionCheck {
  if (!STATE_ORDER.includes(from)) {
    return {
      allowed: false,
      code: 'unknown-state',
      message: `"${String(from)}" is not a Work case state.`,
      permitted: []
    }
  }
  if (!STATE_ORDER.includes(to)) {
    return {
      allowed: false,
      code: 'unknown-state',
      message: `"${String(to)}" is not a Work case state.`,
      permitted: nextStates(from)
    }
  }
  if (from === to) {
    return {
      allowed: false,
      code: 'self-transition',
      message: `A case is already "${from}"; recording the same state again would hide whether anything changed.`,
      permitted: nextStates(from)
    }
  }
  const reason = reasonFor(from, to)
  if (reason !== undefined) return { allowed: true, reason }
  const permitted = nextStates(from)
  if (isTerminal(from)) {
    return {
      allowed: false,
      code: 'terminal-state',
      message: `A case in "${from}" is finished and cannot move to "${to}".`,
      permitted
    }
  }
  return {
    allowed: false,
    code: 'not-permitted',
    message:
      permitted.length > 0
        ? `"${from}" cannot move directly to "${to}". From there a case may go to: ${permitted.join(', ')}.`
        : `"${from}" cannot move to "${to}".`,
    permitted
  }
}

/** Throw unless the move is legal. */
export function assertTransition(from: CoworkTaskState, to: CoworkTaskState): Transition {
  const check = canTransition(from, to)
  if (!check.allowed) {
    throw new TransitionError(check.code, from, to, check.permitted, check.message)
  }
  /* The table is built from `TRANSITIONS`, so a legal move always has a reason.
     If this ever fails the table itself is malformed. */
  const reason = reasonFor(from, to)
  if (reason === undefined) {
    throw new TransitionError(
      'not-permitted',
      from,
      to,
      nextStates(from),
      `Internal error: "${from}" to "${to}" is marked legal but carries no reason.`
    )
  }
  return { from, to, reason }
}

/**
 * Every state a case could reach from `from`, following only legal moves.
 *
 * Used by the UI to say "this case is stuck" rather than leaving a dead row, and
 * by tests to prove no state is unreachable.
 */
export function reachableFrom(from: CoworkTaskState): ReadonlySet<CoworkTaskState> {
  const seen = new Set<CoworkTaskState>([from])
  const queue: CoworkTaskState[] = [from]
  while (queue.length > 0) {
    const current = queue.shift() as CoworkTaskState
    for (const next of nextStates(current)) {
      if (!seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }
  return seen
}

/**
 * The shortest legal route from `from` to `to`, including both ends, or
 * undefined when no legal route exists.
 *
 * A caller that wants a case in a state must walk the states the machine
 * allows instead of asserting the last edge as if it were the first: starting a
 * fresh case asks for `running` from `scoped`, and the honest route is
 * scoped -> planned -> queued -> running. Breadth-first keeps it minimal; ties
 * keep the table's order.
 */
export function pathBetween(
  from: CoworkTaskState,
  to: CoworkTaskState
): CoworkTaskState[] | undefined {
  if (from === to) return [from]
  const previous = new Map<CoworkTaskState, CoworkTaskState>()
  const seen = new Set<CoworkTaskState>([from])
  const queue: CoworkTaskState[] = [from]
  while (queue.length > 0) {
    const current = queue.shift() as CoworkTaskState
    for (const next of nextStates(current)) {
      if (seen.has(next)) continue
      seen.add(next)
      previous.set(next, current)
      if (next === to) {
        const route: CoworkTaskState[] = [to]
        let cursor: CoworkTaskState | undefined = to
        while (cursor !== undefined && cursor !== from) {
          cursor = previous.get(cursor)
          if (cursor !== undefined) route.unshift(cursor)
        }
        return route
      }
      queue.push(next)
    }
  }
  return undefined
}

/**
 * A state that no legal move leaves and that is not terminal — a trap.
 *
 * `draft` is the only intended one: a case sits there until someone scopes it.
 * Any other would mean a case can get stuck forever, which is a defect this
 * function exists to catch in tests.
 */
export function isDeadEnd(state: CoworkTaskState): boolean {
  return !isTerminal(state) && nextStates(state).length === 0
}