import { z } from 'zod'
import { subagentService } from '../subagents'
import { defineTool, toolResultError, type AgentTool } from './types'

/** Keep the report short: the runner already caps this at eight findings. */
const MAX_FINDINGS = 6

/**
 * The one tool the main agent uses to delegate. It is deliberately an ordinary
 * tool in the governed belt: the runtime's executeToolCall path authorizes it,
 * accounts for it as a step, and passes it through the execution gateway like
 * everything else. The sub-agent's own read-only tools cross that same
 * governed path inside the runner (executeGovernedTool), so there is still
 * exactly one policy surface.
 */
export const delegateToSubagentTool: AgentTool = defineTool({
  name: 'delegate_to_subagent',
  title: 'Delegate to a sub-agent',
  description:
    'Give a self-contained task to a focused helper that works in its own context and returns a short report. It cannot see this conversation or talk to the user. The helper has READ-ONLY governed tools only (file reads/search and web, inside the folders this task already has) — no writes, shell, browser control, or vault access. Include everything it needs in the instruction; it can verify claims against files and the web itself, but anything it could not check stays unverified.',
  schema: z.object({
    role: z
      .enum(['research', 'verify', 'analyze'])
      .describe('What the helper should do: research (gather via its read-only tools), verify, or analyze.'),
    instruction: z
      .string()
      .trim()
      .min(1)
      .max(8000)
      .describe('The complete, self-contained task. Include everything the helper needs to know.')
  }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    try {
      const result = await subagentService.run({
        taskId: ctx.task.id,
        role: args.role,
        instruction: args.instruction
      })

      /* The run id is what the task rail keys its status on. The runner emits it
       * on the TaskEvent path; here we read the newest matching run back from
       * the same registry so the report the model sees carries the id too. */
      const run = [...subagentService.list(ctx.task.id)]
        .reverse()
        .find(
          (candidate) =>
            candidate.instruction === args.instruction && candidate.role === args.role
        )

      const lines = [
        `Sub-agent report · run ${run?.id ?? 'unknown'} · role ${args.role}`,
        'Note: read-only governed tools only — findings rest on what those tools returned plus the instruction; anything else is unverified.',
        `Summary: ${result.summary || 'No summary provided.'}`
      ]
      const findings = result.findings.slice(0, MAX_FINDINGS)
      lines.push(findings.length ? 'Findings:' : 'Findings: none')
      findings.forEach((finding, index) => lines.push(`${index + 1}. ${finding}`))

      return {
        content: lines.join('\n'),
        ...(run?.status === 'failed' ? { isError: true } : {})
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `${args.role}: ${args.instruction.slice(0, 120)}`
})

export const subagentTools: AgentTool[] = [delegateToSubagentTool]
