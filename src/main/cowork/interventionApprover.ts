import { approvals } from '../approvals'
import { computerHandoff } from '../services/computerHandoff'
import type { InterventionApprover } from './policyArbiter'
import type { HumanInterventionRequest } from './types'

/**
 * The human-approval door for Cowork quarantine holds.
 *
 * Cowork's arbiter routes every non-reasoning step here, so without a reading of
 * the task's own permission mode this would ask a person to approve every click
 * even in a task that already grants effectful action — and would then block the
 * agent for five minutes waiting on a dialog nobody was going to answer. The
 * subsystem gate and the task gate are two different questions:
 *
 * - `manual` (and an unknown mode, the safer reading) asks the person;
 * - `auto` and `skip` have already granted effectful action, so the step runs
 *   with the reason recorded rather than a second prompt;
 * - `plan` refuses: reasoning is allowed, actuating the OS is not.
 *
 * It lives in the cowork layer rather than `engine/coworkBridge` because the
 * agent's tools and the bridge each build their own kernel, and an approver
 * imported from either one would tie those two layers together. A hold
 * registered on one gate with an approver on another is what made gated work
 * fail closed as "no approver is registered".
 */
export const coworkInterventionApprover: InterventionApprover = async (req) => {
  const mode = req.permissionMode ?? 'manual'

  if (mode === 'plan') {
    return {
      approved: false,
      reason: 'Refused in plan mode: this task may reason about the action, not perform it.'
    }
  }

  /* Takeover integration: a task's auto/skip grant must not wave a step
   * through while a person holds the desktop (this session's scope or the
   * desktop scope). The person is at the keyboard already; there is nobody
   * to approve for, and no step may actuate under their hands. */
  const takeover = computerHandoff.blockReason() ?? computerHandoff.blockReason(req.sessionId)
  if (takeover !== null) {
    return {
      approved: false,
      reason: `Refused while a person has control of the desktop: ${takeover}`
    }
  }

  if (mode === 'auto' || mode === 'skip') {
    return {
      approved: true,
      reason: `Granted by the task's own ${mode} permission mode; Cowork policy, divergence and blast-radius checks still applied.`
    }
  }

  const outcome = await approvals.ask(req.sessionId, {
    question: `Allow Cowork action '${actionLabel(req)}'?`,
    context: req.reason
  })
  return {
    approved: outcome.approved,
    reason: outcome.approved
      ? 'Approved by user'
      : outcome.answer || 'Rejected or timed out'
  }
}

/** The action name the arbiter put in the surface, with a fallback that never says `undefined`. */
function actionLabel(req: HumanInterventionRequest): string {
  const named = req.component?.props?.actionName
  return typeof named === 'string' && named ? named : req.reason
}
