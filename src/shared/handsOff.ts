/**
 * Hands-off is a run policy, not a permission level. `permissionMode: 'skip'`
 * already says "do not ask"; this says "keep going until the objective is
 * actually finished, and say honestly why you stopped when you do not."
 */
export interface HandsOffGoal {
  /** What "done" means, written when the run starts. */
  objective: string
  /** Ordered, verifiable checkpoints. The run is not done before they close. */
  criteria: string[]
  startedAt: string
  /** Closed checkpoints, by index into `criteria`. */
  met: number[]
}

/**
 * A person's edit of an open goal's checkpoint list. There is deliberately no
 * arm that marks a checkpoint met: a checkpoint closes only on the model's own
 * verified `HANDS_OFF_MET:` line, and no control here can hand it one.
 */
export type HandsOffAmendment =
  | { op: 'add'; text: string }
  | { op: 'edit'; index: number; text: string }
  | { op: 'remove'; index: number }

/** The amendment as it crosses the bridge, naming the goal it belongs to. */
export type HandsOffAmendInput = HandsOffAmendment & { taskId: string }

/** The bridge hands the amendment over as `unknown`, so main checks the shape
 *  before it writes anything into a goal. */
export function isHandsOffAmendment(value: unknown): value is HandsOffAmendment {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  if (item.op === 'add') return typeof item.text === 'string'
  if (item.op === 'edit') return typeof item.text === 'string' && typeof item.index === 'number'
  return item.op === 'remove' && typeof item.index === 'number'
}

export interface HandsOffBudget {
  /** Model turns the run may spend before it must stop and report. */
  maxTurns: number
  /** Wall-clock ceiling in seconds. */
  maxSeconds: number
  /** Consecutive failed or empty turns before the run gives up. */
  maxStalls: number
}

export const DEFAULT_HANDS_OFF_BUDGET: HandsOffBudget = {
  maxTurns: 60,
  maxSeconds: 1800,
  maxStalls: 3
}

/** What the console draws for the open goal, over the IPC bridge. */
export interface HandsOffLedger {
  goal: HandsOffGoal
  budget: HandsOffBudget
  turns: number
  stalls: number
  /** Actions the run needed approval for and did not get. */
  denials: string[]
  outcome?: HandsOffOutcome
}

export type HandsOffStop = 'complete' | 'budget' | 'stalled' | 'blocked' | 'cancelled' | 'paused'

/** Why a hands-off run ended, in the run's own words. Never left implied. */
export interface HandsOffOutcome {
  stop: HandsOffStop
  reason: string
  at: string
  turns: number
  criteriaMet: number
  criteriaTotal: number
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** The IPC bridge hands the ledger over as `unknown`, so the console checks the
 *  shape it draws rather than trusting a cast across the process boundary. */
export function isHandsOffLedger(value: unknown): value is HandsOffLedger {
  if (!value || typeof value !== 'object') return false
  const ledger = value as Record<string, unknown>
  const goal = ledger.goal as Record<string, unknown> | undefined
  const budget = ledger.budget as Record<string, unknown> | undefined
  if (!goal || !budget || typeof goal.objective !== 'string') return false
  if (!Array.isArray(goal.criteria) || !Array.isArray(goal.met) || !Array.isArray(ledger.denials)) {
    return false
  }
  return isFiniteNumber(ledger.turns) && isFiniteNumber(budget.maxTurns)
}
