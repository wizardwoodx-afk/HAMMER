import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { PermissionMode } from '@shared/types'
import { approvals } from '../../approvals'
import { newId, truncate } from '../../util'
import { defineTool } from './types'

export const updatePlanTool = defineTool({
  name: 'update_plan',
  title: 'Update plan',
  description:
    'Set or update the visible task plan. Call this before starting substantial multi-step work and update it as steps complete. Keep 2–8 concise steps.',
  schema: z.object({
    steps: z.array(z.string().min(1)).min(1).max(10).describe('Ordered plan steps.')
  }),
  sideEffect: 'none',
  execute: async (args, ctx) => {
    ctx.setPlan(args.steps)
    return { content: `Plan updated with ${args.steps.length} steps.` }
  },
  summarize: (args) => args.steps.join(' · ')
})

/**
 * The mode Plan mode hands back to once the plan is approved: the one the user
 * had chosen before entering plan, or manual when there was none (a task that
 * began in plan has no earlier choice to honour). `plan` is never a valid
 * answer - approving the plan must actually leave plan mode.
 */
export function planExitMode(task: { planReturnMode?: PermissionMode }): Exclude<PermissionMode, 'plan'> {
  const mode = task.planReturnMode
  return mode === 'manual' || mode === 'auto' || mode === 'skip' ? mode : 'manual'
}

const APPROVE = 'Approve'
const KEEP_PLANNING = 'Keep planning'
/** Words a person may type instead of picking the option; only an exact one
 *  approves. Anything else is read as feedback and keeps plan mode on. */
const APPROVAL_WORDS = new Set(['approve', 'approved', 'yes'])

/**
 * The one door out of Plan mode.
 *
 * Plan mode is read-only, so the agent cannot demonstrate a plan by doing it;
 * it writes the plan down and asks the person to approve it. This tool is the
 * ask. It is deliberately `sideEffect: 'none'` and `approval: 'never'`: it
 * changes nothing by itself, and Plan mode has to be able to reach it without
 * a second permission prompt standing in front of the first one. The approval
 * for leaving plan mode is the question it raises, not the tool gate.
 *
 * The tool never changes the task's permission mode itself. When the person
 * approves it returns `planExit`, and the runtime - which owns the task and
 * its persistence - applies the switch. That keeps one mutation site for the
 * mode, after one human approval, and makes "no path leaves plan mode without
 * approval" a property of the code rather than of the tool's good manners.
 */
export const exitPlanModeTool = defineTool({
  name: 'exit_plan_mode',
  title: 'Submit the plan for approval',
  description:
    'Ask the user to review the plan you wrote and approve leaving Plan mode. Call it only when the plan is complete: the goal, what you found, the ordered steps with the files and commands each one touches, and every open question the user must settle. On Approve, Plan mode ends and the task continues in the permission mode the user had chosen, so carry the plan out. On Keep planning (or a dismissal) Plan mode stays on: revise the plan and call this again. This is the only way out of Plan mode.',
  schema: z.object({
    plan: z
      .string()
      .trim()
      .min(1)
      .max(20_000)
      .describe('The complete plan as Markdown, written for the user to review.'),
    steps: z
      .array(z.string().min(1))
      .min(1)
      .max(10)
      .optional()
      .describe('The same plan as short ordered steps; mirrors it into the visible task plan.')
  }),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    if (ctx.task.permissionMode !== 'plan') {
      return {
        content:
          'exit_plan_mode only works while Plan mode is on. Nothing was asked and nothing changed; continue the work.',
        isError: true
      }
    }

    /* The plan is persisted before anyone is asked to approve it: an approval
     * of something not written down is an approval of nothing. */
    let savedPath: string
    try {
      const dir = join(ctx.workspace, 'plans')
      await fs.mkdir(dir, { recursive: true })
      savedPath = join(dir, `${newId('plan')}.md`)
      await fs.writeFile(savedPath, `${args.plan.trim()}\n`, 'utf8')
    } catch (error) {
      return {
        content: `The plan could not be saved, so Plan mode stays on and no approval was requested: ${
          error instanceof Error ? error.message : String(error)
        }`,
        isError: true
      }
    }
    if (args.steps?.length) ctx.setPlan(args.steps)
    const artifact = await ctx.addArtifact(savedPath).catch(() => null)
    const artifactNote = artifact ? ` It is saved as the artifact "${artifact.name}".` : ''

    const outcome = await approvals.ask(ctx.task.id, {
      question: 'Approve this plan and leave Plan mode?',
      context: `Review the plan below. Approving ends Plan mode and continues in ${planExitMode(ctx.task)} permission mode; anything else keeps it on.`,
      details: args.plan,
      options: [APPROVE, KEEP_PLANNING],
      ttlMs: ctx.approvalTtlMs,
      tool: 'exit_plan_mode'
    })
    const answer = typeof outcome.answer === 'string' ? outcome.answer.trim() : ''

    if (outcome.approved && APPROVAL_WORDS.has(answer.toLowerCase())) {
      const next = planExitMode(ctx.task)
      return {
        content: `The user approved the plan.${artifactNote} Plan mode is off for the rest of this run and the permission mode is now ${next}: carry out the approved plan, and do not re-plan what was just approved.`,
        planExit: { approved: true }
      }
    }

    if (answer && answer.toLowerCase() !== KEEP_PLANNING.toLowerCase()) {
      return {
        content: `The user did not approve the plan yet and left this feedback:${artifactNote}\n\n${answer}\n\nPlan mode stays on. Revise the plan with update_plan and call exit_plan_mode again when it addresses the feedback.`
      }
    }

    return {
      content: `The user chose to keep planning, so Plan mode stays on.${artifactNote} Revise the plan and call exit_plan_mode again when it is ready.`
    }
  },
  summarize: (args) => truncate(args.plan.split(/\r?\n/).find((line) => line.trim()) ?? 'Plan', 160)
})

export const planTools = [updatePlanTool, exitPlanModeTool]
