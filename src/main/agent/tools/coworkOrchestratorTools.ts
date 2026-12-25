import { z } from 'zod'
import { defineTool, toolResultError } from './types'
import type { CoworkPlanStatus } from '../../services/coworkOrchestrator'

/**
 * cowork_orchestrate — the coordinator's door onto supervisor-style
 * multi-teammate planning. A goal becomes a modality-routed plan
 * (researcher/browser, operator/computer, builder/file, coordinator/
 * text, reviewer/verify); steps become ready only when their
 * dependencies are done, computer-use steps need a human approval to
 * claim and screenshot evidence to complete, and failures either retry
 * under the primary teammate or block the plan honestly.
 *
 * Execution stays with the existing doors (teammate handoffs, sub-
 * agents, browser tools, computer tools); this tool plans and tracks.
 * The shared orchestrator instance comes from services/agentSystems,
 * imported lazily inside execute() to keep the registry cycle-free.
 */

function renderStatus(status: CoworkPlanStatus): string {
  const lines: string[] = [
    `Plan ${status.planId} — ${status.status} (${status.doneCount}/${status.totalCount} steps done)`,
    `Goal: ${status.goal}`
  ]
  for (const step of status.steps) {
    lines.push(
      `- ${step.stepId}: ${step.status}${step.assignee ? ` · ${step.assignee}` : ''} · ${step.attempts} attempt(s)` +
        (step.evidencePath ? ` · evidence: ${step.evidencePath}` : '') +
        (step.verificationId ? ` · verification: ${step.verificationId}` : '') +
        (step.outcomeId ? ` · outcome: ${step.outcomeId}` : '') +
        (step.lastNote ? ` · ${step.lastNote}` : '')
    )
  }
  return lines.join('\n')
}

export const coworkOrchestrateTool = defineTool({
  name: 'cowork_orchestrate',
  title: 'Cowork Orchestration',
  description:
    'Supervisor-style multi-teammate planning. Actions: plan (decompose a goal into modality-routed steps: researcher/browser, operator/computer, builder/file, coordinator/text, reviewer/verify; pass outcomeId when the goal carries a definition of done, and the verify step then completes only with an independent verificationId from outcome_verify), list, status (render a plan with per-step state), ready (steps whose dependencies are done), claim (take a ready step; computer-use steps need approvedBy — the human who approved driving the desktop), complete (computer steps need evidencePath, the screenshot proving the result; verify steps on an outcome plan need verificationId), fail (retry under the primary by default, or block the step honestly). Use plan first for any multi-surface job, then work the ready steps through the teammate/browser/computer doors and record each outcome here.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('plan'),
      goal: z.string().trim().min(1).max(2000),
      outcomeId: z.string().min(1).max(200).optional().describe('Goal id carrying outcome criteria, linked for independent verification.')
    }),
    z.object({ action: z.literal('list') }),
    z.object({ action: z.literal('status'), planId: z.string().min(1) }),
    z.object({ action: z.literal('ready'), planId: z.string().min(1) }),
    z.object({
      action: z.literal('claim'),
      planId: z.string().min(1),
      stepId: z.string().min(1),
      assignee: z.string().trim().min(1).max(200),
      approvedBy: z.string().trim().min(1).max(200).optional()
    }),
    z.object({
      action: z.literal('complete'),
      planId: z.string().min(1),
      stepId: z.string().min(1),
      note: z.string().max(1000).optional(),
      evidencePath: z.string().min(1).max(1000).optional(),
      outcomeId: z.string().min(1).max(200).optional(),
      verificationId: z.string().min(1).max(200).optional().describe('Independent verification record id (required to complete the verify step on an outcome plan).')
    }),
    z.object({
      action: z.literal('fail'),
      planId: z.string().min(1),
      stepId: z.string().min(1),
      reason: z.string().trim().min(1).max(1000),
      fallback: z.enum(['reassign-primary', 'block']).optional()
    })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    try {
      const { coworkOrchestrator } = await import('../../services/agentSystems')
      switch (args.action) {
        case 'plan': {
          const plan = coworkOrchestrator.createPlan(
            args.goal,
            args.outcomeId ? { outcomeId: args.outcomeId } : undefined
          )
          const lines = plan.steps.map(
            (step) =>
              `- ${step.id}: ${step.title} [${step.modality} → ${step.assigneeRole}]` +
              `${step.dependsOn.length ? ` after ${step.dependsOn.join(', ')}` : ''}` +
              `${step.requiresApproval ? ' · needs approval' : ''} · verify: ${step.verifyWith}`
          )
          return {
            content: [
              `Cowork plan ${plan.id} created for: ${plan.goal}` +
                `${plan.outcomeId ? ` (outcome ${plan.outcomeId} — its verify step needs an independent verificationId)` : ''}`,
              ...lines,
              'Work the ready steps with teammate/browser/computer tools, then claim/complete each step here.'
            ].join('\n')
          }
        }
        case 'list': {
          const plans = coworkOrchestrator.listPlans()
          if (!plans.length) return { content: 'No cowork plans yet. Create one with action "plan".' }
          return {
            content: plans.map((plan) => `${plan.id} — ${plan.goal}`).join('\n')
          }
        }
        case 'status':
          return { content: renderStatus(coworkOrchestrator.status(args.planId)) }
        case 'ready': {
          const ready = coworkOrchestrator.readySteps(args.planId)
          if (!ready.length) return { content: `No ready steps in plan ${args.planId}.` }
          return {
            content: ready
              .map(
                (step) =>
                  `- ${step.id}: ${step.title} [${step.modality} → ${step.assigneeRole}]` +
                  `${step.requiresApproval ? ' · needs human approval (approvedBy)' : ''} — ${step.summary}`
              )
              .join('\n')
          }
        }
        case 'claim': {
          const state = coworkOrchestrator.claimStep(args.planId, args.stepId, {
            assignee: args.assignee,
            approvedBy: args.approvedBy
          })
          return { content: `Claimed ${state.stepId} for ${state.assignee} (attempt ${state.attempts}).` }
        }
        case 'complete': {
          const state = coworkOrchestrator.completeStep(args.planId, args.stepId, {
            note: args.note,
            evidencePath: args.evidencePath,
            ...(args.outcomeId ? { outcomeId: args.outcomeId } : {}),
            ...(args.verificationId ? { verificationId: args.verificationId } : {})
          })
          return {
            content:
              `Completed ${state.stepId}.` +
              (state.evidencePath ? ` Evidence: ${state.evidencePath}.` : '') +
              (state.verificationId ? ` Verification: ${state.verificationId}.` : '') +
              ' Check ready steps for what unlocked next.'
          }
        }
        case 'fail': {
          const state = coworkOrchestrator.failStep(args.planId, args.stepId, {
            reason: args.reason,
            fallback: args.fallback
          })
          return {
            content:
              state.status === 'blocked'
                ? `Step ${state.stepId} is blocked: ${state.lastNote ?? args.reason}`
                : `Step ${state.stepId} failed (${state.lastNote ?? args.reason}) and is queued for retry under the primary teammate.`
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  }
})

export const coworkOrchestratorTools = [coworkOrchestrateTool]
