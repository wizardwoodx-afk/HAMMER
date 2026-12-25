/**
 * Cowork Orchestrator — supervisor-style planning over the teammate crew.
 *
 * A goal arrives as one sentence; this module decomposes it into an
 * ordered plan of steps routed by MODALITY (the kind of surface the work
 * happens on): research and browser steps go to the browsing crew,
 * desktop steps to the computer-use operator, file/code steps to the
 * builder, shell steps to the operator, and text steps (understand,
 * verify, report) to the coordinator/reviewer. Steps form a small DAG:
 * a step becomes READY only when every step it depends on is DONE, so
 * independent research and desktop work can proceed in parallel while
 * the verify step always waits for the work it checks.
 *
 * Computer-use steps carry two hard guardrails that text steps do not:
 *   1. Claiming one requires an explicit human approval recorded on the
 *      claim (`approvedBy`) — the operator never self-approves driving
 *      the real desktop.
 *   2. Completing one requires screenshot evidence (`evidencePath`) —
 *      a desktop action counts as done only when what it produced was
 *      captured and can be looked at. "I clicked it" is not evidence.
 *   3. When the plan carries an outcomeId, the verify step completes only
 *      with a verificationId — an independent check's record for that
 *      outcome. Plans without an outcome keep the plain note completion.
 *
 * A failed step can fall back to reassignment (the coordinator retries
 * it under the primary teammate) or block the plan honestly; blocking
 * propagates: dependents of a blocked step never become ready.
 *
 * Pure in-memory planning/tracking. Execution itself stays with the
 * existing doors: teammate handoffs and sub-agents work the steps,
 * browser tools browse, computer tools drive the desktop (only when
 * the person enabled computer use), and the coordinator records
 * outcomes here. This module never touches the OS itself.
 */
import { newId } from '../util'

export class CoworkOrchestratorError extends Error {
  override readonly name: string = 'CoworkOrchestratorError'
}

/** The surface a step's work happens on; routes it to the right crew. */
export type CoworkModality = 'text' | 'research' | 'browser' | 'computer' | 'file' | 'shell'

export type CoworkVerifyWith = 'screenshot' | 'output' | 'none'

export interface CoworkStepSpec {
  id: string
  title: string
  modality: CoworkModality
  /** Crew role the step is routed to (matches a teammate's job family). */
  assigneeRole: string
  dependsOn: string[]
  requiresApproval: boolean
  verifyWith: CoworkVerifyWith
  summary: string
}

export interface CoworkPlan {
  id: string
  goal: string
  /** Goal whose outcome criteria the verify step must check, when the plan has one. */
  outcomeId?: string
  createdAt: string
  steps: CoworkStepSpec[]
}

export type CoworkStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'blocked'

export interface CoworkStepState {
  stepId: string
  status: CoworkStepStatus
  assignee?: string
  approvedBy?: string
  attempts: number
  evidencePath?: string
  /** Outcome (goal) this step's completion was verified against, when supplied. */
  outcomeId?: string
  /** Id of the independent verification record the verify step completed with. */
  verificationId?: string
  lastNote?: string
  updatedAt: string
}

export interface CoworkPlanStatus {
  planId: string
  goal: string
  status: 'draft' | 'running' | 'done' | 'blocked'
  steps: CoworkStepState[]
  doneCount: number
  totalCount: number
}

const RESEARCH_HINT = /\b(research|look up|find out|browse|web|online|search the|sources?|compare)\b/i
const DESKTOP_HINT = /\b(desktop|screen|click|type|window|app|application|gui|mouse|keyboard|open .*(app|program))\b/i
const CODE_HINT = /\b(code|fix|bug|refactor|implement|function|module|write (a|the) (file|script|program))\b/i
const FILE_HINT = /\b(file|document|spreadsheet|folder|rename|organize|organise)\b/i
const SHELL_HINT = /\b(run|build|install|terminal|command|script|deploy|compile)\b/i

interface PlanDraft {
  title: string
  modality: CoworkModality
  assigneeRole: string
  dependsOnTitles: string[]
  requiresApproval: boolean
  verifyWith: CoworkVerifyWith
  summary: string
}

/**
 * Decompose one goal sentence into a modality-routed step plan.
 * Deterministic keyword routing — the same goal always yields the same
 * plan, so a person can read the plan before anything runs and correct
 * the routing instead of discovering it afterwards.
 */
export function planCowork(goal: string): CoworkStepSpec[] {
  const text = typeof goal === 'string' ? goal.trim() : ''
  if (!text) throw new CoworkOrchestratorError('A cowork plan needs a goal.')
  if (text.length > 2000) throw new CoworkOrchestratorError('Goal is too long for one cowork plan (2000 characters).')

  const wantsResearch = RESEARCH_HINT.test(text) || /\bwebsite|page|url\b/i.test(text)
  const wantsDesktop = DESKTOP_HINT.test(text)
  const wantsCode = CODE_HINT.test(text)
  const wantsFile = FILE_HINT.test(text)
  const wantsShell = SHELL_HINT.test(text)

  const draft: PlanDraft[] = [
    {
      title: 'Understand the goal',
      modality: 'text',
      assigneeRole: 'coordinator',
      dependsOnTitles: [],
      requiresApproval: false,
      verifyWith: 'output',
      summary: 'Restate the goal, name the deliverable, and list what done looks like before any work starts.'
    }
  ]

  if (wantsResearch) {
    draft.push({
      title: 'Gather sources',
      modality: 'browser',
      assigneeRole: 'researcher',
      dependsOnTitles: ['Understand the goal'],
      requiresApproval: false,
      verifyWith: 'output',
      summary: 'Browse and research: collect the sources the work depends on, with links, before acting.'
    })
  }

  if (wantsDesktop) {
    draft.push({
      title: 'Operate the desktop',
      modality: 'computer',
      assigneeRole: 'operator',
      dependsOnTitles: ['Understand the goal'],
      requiresApproval: true,
      verifyWith: 'screenshot',
      summary:
        'Drive the real desktop (windows, clicks, typing) for the parts no tool can reach. Needs human approval to claim and a screenshot as evidence to complete.'
    })
  }

  const workTitle = wantsCode
    ? 'Build the change'
    : wantsFile
      ? 'Do the file work'
      : wantsShell
        ? 'Run the commands'
        : 'Do the work'
  const workModality: CoworkModality = wantsCode || wantsFile ? 'file' : wantsShell ? 'shell' : 'text'
  draft.push({
    title: workTitle,
    modality: workModality,
    assigneeRole: workModality === 'text' ? 'coordinator' : workModality === 'shell' ? 'operator' : 'builder',
    dependsOnTitles: [
      'Understand the goal',
      ...(wantsResearch ? ['Gather sources'] : []),
      ...(wantsDesktop && workModality !== 'text' ? ['Operate the desktop'] : [])
    ],
    requiresApproval: workModality === 'shell',
    verifyWith: 'output',
    summary: 'Produce the deliverable named in the goal.'
  })

  draft.push({
    title: 'Verify the result',
    modality: 'text',
    assigneeRole: 'reviewer',
    dependsOnTitles: [workTitle, ...(wantsDesktop ? ['Operate the desktop'] : [])],
    requiresApproval: false,
    verifyWith: 'output',
    summary: 'Check the deliverable against the goal: re-read it, run its tests, or compare screenshots. Say plainly what passed and what did not.'
  })

  draft.push({
    title: 'Report back',
    modality: 'text',
    assigneeRole: 'coordinator',
    dependsOnTitles: ['Verify the result'],
    requiresApproval: false,
    verifyWith: 'none',
    summary: 'Summarize what was done, what was verified, and anything left blocked — with evidence paths.'
  })

  const idByTitle = new Map<string, string>()
  draft.forEach((step, index) => idByTitle.set(step.title, `step-${index + 1}`))

  return draft.map((step, index) => ({
    id: `step-${index + 1}`,
    title: step.title,
    modality: step.modality,
    assigneeRole: step.assigneeRole,
    dependsOn: step.dependsOnTitles
      .map((title) => idByTitle.get(title))
      .filter((id): id is string => Boolean(id)),
    requiresApproval: step.requiresApproval,
    verifyWith: step.verifyWith,
    summary: step.summary
  }))
}

/** One live plan with its per-step execution state. */
interface LivePlan {
  plan: CoworkPlan
  states: Map<string, CoworkStepState>
  started: boolean
}

export class CoworkOrchestrator {
  private readonly plans = new Map<string, LivePlan>()

  constructor(private readonly now: () => Date = () => new Date()) {}

  private stamp(): string {
    return this.now().toISOString()
  }

  createPlan(goal: string, opts?: { outcomeId?: string }): CoworkPlan {
    const steps = planCowork(goal)
    const outcomeId = opts?.outcomeId?.trim() || undefined
    const plan: CoworkPlan = {
      id: newId('cowork-'),
      goal: goal.trim(),
      ...(outcomeId ? { outcomeId } : {}),
      createdAt: this.stamp(),
      steps
    }
    const states = new Map<string, CoworkStepState>()
    for (const step of steps) {
      states.set(step.id, {
        stepId: step.id,
        status: 'pending',
        attempts: 0,
        updatedAt: this.stamp()
      })
    }
    this.plans.set(plan.id, { plan, states, started: false })
    return plan
  }

  listPlans(): CoworkPlan[] {
    return [...this.plans.values()].map((live) => live.plan)
  }

  getPlan(planId: string): CoworkPlan {
    return this.requirePlan(planId).plan
  }

  /**
   * Steps whose dependencies are all DONE and that have not finished —
   * the coordinator's work queue. A failed step whose fallback is a
   * retry becomes ready again; a blocked step never does, and neither
   * does anything downstream of it.
   */
  readySteps(planId: string): CoworkStepSpec[] {
    const live = this.requirePlan(planId)
    return live.plan.steps.filter((step) => {
      const state = live.states.get(step.id)
      if (!state || state.status === 'done' || state.status === 'blocked' || state.status === 'running') {
        return false
      }
      return step.dependsOn.every((dep) => live.states.get(dep)?.status === 'done')
    })
  }

  /**
   * Claim a ready step for a teammate. Computer steps additionally
   * require `approvedBy` (the human who approved driving the desktop);
   * shell steps still go through the normal approval machinery, and are
   * claimed the same way here.
   */
  claimStep(
    planId: string,
    stepId: string,
    input: { assignee: string; approvedBy?: string }
  ): CoworkStepState {
    const live = this.requirePlan(planId)
    const spec = this.requireStep(live, stepId)
    const assignee = input.assignee?.trim()
    if (!assignee) throw new CoworkOrchestratorError('Claiming a step needs the teammate taking it.')
    if (!this.readySteps(planId).some((ready) => ready.id === stepId)) {
      throw new CoworkOrchestratorError(
        `Step "${spec.title}" is not ready: its dependencies are not done yet (or it is already claimed/finished).`
      )
    }
    if (spec.modality === 'computer' && !input.approvedBy?.trim()) {
      throw new CoworkOrchestratorError(
        'Desktop (computer-use) steps need an explicit human approval before they can be claimed: pass approvedBy.'
      )
    }
    const state = live.states.get(stepId) as CoworkStepState
    state.status = 'running'
    state.assignee = assignee
    state.approvedBy = input.approvedBy?.trim() || state.approvedBy
    state.attempts += 1
    state.updatedAt = this.stamp()
    live.started = true
    return { ...state }
  }

  /**
   * Mark a running step done. Computer steps must attach screenshot
   * evidence (`evidencePath`) — the verification loop refuses to count
   * an unevidenced desktop action as complete.
   */
  completeStep(
    planId: string,
    stepId: string,
    input: { note?: string; evidencePath?: string; outcomeId?: string; verificationId?: string }
  ): CoworkStepState {
    const live = this.requirePlan(planId)
    const spec = this.requireStep(live, stepId)
    const state = live.states.get(stepId) as CoworkStepState
    if (state.status !== 'running') {
      throw new CoworkOrchestratorError(`Step "${spec.title}" is not running, so it cannot be completed.`)
    }
    if (spec.verifyWith === 'screenshot' && !input.evidencePath?.trim()) {
      throw new CoworkOrchestratorError(
        'Desktop steps complete only with screenshot evidence: capture the result and pass evidencePath.'
      )
    }
    // When the plan (or this completion) names an outcome, the verify step
    // may only complete with a verification record for that outcome — a
    // worker's own "looks done" note does not close a checked plan.
    const suppliedOutcomeId = input.outcomeId?.trim() || undefined
    const planOutcomeId = live.plan.outcomeId
    if (suppliedOutcomeId && planOutcomeId && suppliedOutcomeId !== planOutcomeId) {
      throw new CoworkOrchestratorError(
        `Verification outcome "${suppliedOutcomeId}" does not match this plan's outcome "${planOutcomeId}".`
      )
    }
    const outcomeId = suppliedOutcomeId ?? planOutcomeId
    const isVerifyStep = spec.title === 'Verify the result'
    const verificationId = input.verificationId?.trim() || undefined
    if (isVerifyStep && outcomeId && !verificationId) {
      throw new CoworkOrchestratorError(
        'Verify steps on a plan with an outcome complete only with an independent verification result: pass verificationId for outcome ' +
          outcomeId +
          '.'
      )
    }
    state.status = 'done'
    state.evidencePath = input.evidencePath?.trim() || state.evidencePath
    if (verificationId) state.verificationId = verificationId
    if (outcomeId && (isVerifyStep || verificationId || suppliedOutcomeId)) state.outcomeId = outcomeId
    state.lastNote = input.note?.trim() || state.lastNote
    state.updatedAt = this.stamp()
    return { ...state }
  }

  /**
   * Record a failure. `fallback: 'reassign-primary'` returns the step to
   * the ready queue for the primary teammate to retry (attempts keep
   * counting); `'block'` stops the step — and therefore the plan —
   * honestly instead of pretending progress.
   */
  failStep(
    planId: string,
    stepId: string,
    input: { reason: string; fallback?: 'reassign-primary' | 'block' }
  ): CoworkStepState {
    const live = this.requirePlan(planId)
    const spec = this.requireStep(live, stepId)
    const state = live.states.get(stepId) as CoworkStepState
    if (state.status !== 'running') {
      throw new CoworkOrchestratorError(`Step "${spec.title}" is not running, so it cannot be failed.`)
    }
    const reason = input.reason?.trim()
    if (!reason) throw new CoworkOrchestratorError('Failing a step needs the reason it failed.')
    state.lastNote = reason
    state.updatedAt = this.stamp()
    if (input.fallback === 'block') {
      state.status = 'blocked'
    } else {
      state.status = 'pending'
      state.assignee = undefined
    }
    return { ...state }
  }

  status(planId: string): CoworkPlanStatus {
    const live = this.requirePlan(planId)
    const states = live.plan.steps.map((step) => ({ ...(live.states.get(step.id) as CoworkStepState) }))
    const doneCount = states.filter((state) => state.status === 'done').length
    const hasBlocked = states.some((state) => state.status === 'blocked')
    const ready = this.readySteps(planId)
    const anyRunning = states.some((state) => state.status === 'running')
    let status: CoworkPlanStatus['status'] = 'draft'
    if (doneCount === states.length) status = 'done'
    else if (hasBlocked && ready.length === 0 && !anyRunning) status = 'blocked'
    else if (live.started) status = 'running'
    return {
      planId,
      goal: live.plan.goal,
      status,
      steps: states,
      doneCount,
      totalCount: states.length
    }
  }

  private requirePlan(planId: string): LivePlan {
    const live = typeof planId === 'string' ? this.plans.get(planId) : undefined
    if (!live) throw new CoworkOrchestratorError(`Unknown cowork plan "${String(planId)}".`)
    return live
  }

  private requireStep(live: LivePlan, stepId: string): CoworkStepSpec {
    const spec = live.plan.steps.find((step) => step.id === stepId)
    if (!spec) throw new CoworkOrchestratorError(`Plan has no step "${String(stepId)}".`)
    return spec
  }
}
