/**
 * feat-if-then-plan (P10, implementation intentions) - state machine.
 *
 * Turns a goal plus cue/action pairs into normalized if-then plans and tracks
 * each plan through a strict lifecycle: draft -> armed -> done. A plan is only
 * an implementation intention when it names both a concrete cue (the situation)
 * and the action that cue should trigger, so a plan missing either is rejected
 * rather than half-recorded.
 *
 * Deterministic: no clock, no randomness, no I/O. The capability grants no
 * permissions - it only structures and validates what the person supplies.
 */
import { z } from 'zod'
import type { CapabilityContext, CapabilityOutcome, ExecutableCapability } from '../capability'

export const IF_THEN_PLAN_STATES = ['draft', 'armed', 'done'] as const
export type IfThenPlanState = (typeof IF_THEN_PLAN_STATES)[number]

/** Legal lifecycle: nothing skips a step and a completed plan never reopens. */
export const IF_THEN_LEGAL_TRANSITIONS: Readonly<Record<IfThenPlanState, readonly IfThenPlanState[]>> = {
  draft: ['armed'],
  armed: ['done'],
  done: [],
}

const TRANSITION_TARGETS = { arm: 'armed', complete: 'done' } as const
type TransitionCommand = keyof typeof TRANSITION_TARGETS

const PlanInputSchema = z.object({
  id: z.string().min(1).optional(),
  trigger: z.string(),
  action: z.string(),
  state: z.enum(IF_THEN_PLAN_STATES).default('draft'),
})

const CommandInputSchema = z.object({
  planId: z.string().min(1),
  transition: z.enum(['arm', 'complete']),
})

const PlannerInputSchema = z.object({
  goal: z.string(),
  plans: z.array(PlanInputSchema).min(1, 'at least one plan is required'),
  commands: z.array(CommandInputSchema).default([]),
})
export type IfThenPlanInput = z.input<typeof PlannerInputSchema>

export interface IfThenPlan {
  id: string
  /** The normalized cue: the situation that should trigger the action. */
  trigger: string
  action: string
  /** "If <cue>, then <action>." - the implementation intention itself. */
  statement: string
  state: IfThenPlanState
}

/** Strip a leading "if"/"when" and trailing punctuation so statements do not nest. */
function normalizeCue(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(if|when)\b[\s:,-]*/i, '')
    .replace(/[,;:]+$/, '')
    .trim()
}

function normalizeAction(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^then\b[\s:,-]*/i, '')
    .trim()
}

function statementFor(cue: string, action: string): string {
  const statement = `If ${cue}, then ${action}`
  return /[.!?]$/.test(statement) ? statement : `${statement}.`
}

function runIfThenPlan(_context: CapabilityContext, input: unknown): CapabilityOutcome {
  const parsed = PlannerInputSchema.safeParse(input)
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
    return {
      ok: false,
      outputs: { errors },
      rationale: 'The planner needs a goal and a list of plans, each with a trigger and an action.',
      verification: [{ check: 'input-parses', ok: false, detail: errors.join('; ') }],
    }
  }

  const { goal, plans: rawPlans, commands } = parsed.data
  const errors: string[] = []
  if (!goal.trim()) errors.push('goal: a goal is required')

  const seen = new Set<string>()
  const plans: IfThenPlan[] = rawPlans.map((plan, index) => {
    const id = plan.id ?? `plan-${index + 1}`
    if (seen.has(id)) errors.push(`${id}: duplicate plan id`)
    seen.add(id)
    const cue = normalizeCue(plan.trigger)
    const action = normalizeAction(plan.action)
    if (!cue) errors.push(`${id}: a cue is required - name the if/when situation that will trigger the action`)
    if (!action) errors.push(`${id}: an action is required - name what you will do when the cue happens`)
    if (cue && action && cue.toLowerCase() === action.toLowerCase()) {
      errors.push(`${id}: the cue and the action are identical - the cue is a situation, the action is what you do`)
    }
    return {
      id,
      trigger: cue,
      action,
      statement: cue && action ? statementFor(cue, action) : '',
      state: plan.state,
    }
  })

  if (errors.length > 0) {
    return {
      ok: false,
      outputs: { goal: goal.trim(), errors },
      rationale: `The if-then plans were rejected: ${errors.join('; ')}`,
      verification: [
        { check: 'plan-has-cue', ok: plans.every((plan) => plan.trigger.length > 0), detail: 'every plan must name the situation that triggers it' },
        { check: 'plan-has-action', ok: plans.every((plan) => plan.action.length > 0), detail: 'every plan must name what will be done' },
      ],
    }
  }

  const byId = new Map(plans.map((plan) => [plan.id, plan]))
  const applied: Array<{ planId: string; from: IfThenPlanState; to: IfThenPlanState }> = []
  const refused: Array<{ planId: string; transition: TransitionCommand; reason: string }> = []

  for (const command of commands) {
    const plan = byId.get(command.planId)
    if (!plan) {
      refused.push({ planId: command.planId, transition: command.transition, reason: 'unknown plan id' })
      continue
    }
    const target = TRANSITION_TARGETS[command.transition]
    if (!IF_THEN_LEGAL_TRANSITIONS[plan.state].includes(target)) {
      refused.push({ planId: plan.id, transition: command.transition, reason: `cannot ${command.transition} a plan in state ${plan.state}` })
      continue
    }
    const from = plan.state
    plan.state = target
    applied.push({ planId: plan.id, from, to: target })
  }

  const counts: Record<IfThenPlanState, number> = { draft: 0, armed: 0, done: 0 }
  for (const plan of plans) counts[plan.state] += 1

  const ok = refused.length === 0
  return {
    ok,
    outputs: {
      goal: goal.trim(),
      plans,
      counts,
      appliedTransitions: applied,
      refusedTransitions: refused,
    },
    rationale: ok
      ? `Built ${plans.length} if-then plan(s) for "${goal.trim()}": ${counts.draft} draft, ${counts.armed} armed, ${counts.done} done.`
      : `Transitions were refused: ${refused.map((entry) => `${entry.planId} (${entry.reason})`).join('; ')}`,
    verification: [
      { check: 'plan-has-cue', ok: plans.every((plan) => plan.trigger.length > 0), detail: 'every plan names the situation that triggers it' },
      { check: 'plan-has-action', ok: plans.every((plan) => plan.action.length > 0), detail: 'every plan names what will be done' },
      {
        check: 'lifecycle-is-legal',
        ok: refused.length === 0,
        detail: refused.length === 0 ? 'every transition followed draft -> armed -> done' : refused.map((entry) => `${entry.planId}: ${entry.reason}`).join('; '),
      },
    ],
  }
}

export const ifThenPlanCapability: ExecutableCapability = {
  id: 'feat-if-then-plan',
  researchId: 'ev-p10-implementation-intentions',
  capability: 'Turn a goal into cued if-then plans and track their lifecycle',
  implementationType: 'state-machine',
  modes: ['personal'],
  executionConditions: ['if-then', 'if then', 'implementation intention'],
  requiredInputs: ['goal', 'plans', 'commands'],
  expectedOutputs: ['normalized if-then statements', 'plan states'],
  validationTests: [
    'a plan with a cue and an action becomes a draft if-then statement',
    'a plan without a cue is rejected',
    'a plan without an action is rejected',
    'draft arms to armed and only armed completes to done',
    'duplicate plan ids and unknown plan ids are rejected',
  ],
  limitations: [
    "The capability cannot invent a person's cue; it validates and structures what the person supplies.",
    'It is a planning aid, not a guarantee that the goal will be achieved.',
  ],
  run: runIfThenPlan,
}
