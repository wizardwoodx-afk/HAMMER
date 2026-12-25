import { z } from 'zod'
import { defineTool, toolResultError } from './types'
import { workDiscoveryService } from '../../services/workDiscovery'
import { grantedScanRoots } from '../../enterprise/ipc'

export const workDiscoveryScanTool = defineTool({
  name: 'work_discovery_scan',
  title: 'Scan workspace for work cards',
  description:
    'Proactively discover pending tasks, FIXMEs, and high-leverage work opportunities in the workspace. Formats findings as decision-ready cards with cognitive bandwidth demands.',
  schema: z.object({
    workspacePath: z.string().optional().describe('Workspace directory path to scan. Defaults to current workspace.')
  }),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    try {
      const targetPath = args.workspacePath || ctx.workspace
      const cards = await workDiscoveryService.scanWorkspace(targetPath, await grantedScanRoots())
      if (cards.length === 0) {
        return { content: `No pending TODOs or urgent anomalies discovered in ${targetPath}.` }
      }
      const formatted = cards
        .map(
          (c) =>
            `### [${c.urgency.toUpperCase()}] ${c.title}\n` +
            `* **Bandwidth**: ${c.cognitiveBandwidth}\n` +
            `* **Summary**: ${c.summary}\n` +
            `* **Evidence**: ${c.evidence.join('; ')}\n` +
            `* **Plan**: ${c.suggestedPlan.join(' -> ')}\n` +
            `* **Card ID**: \`${c.id}\``
        )
        .join('\n\n')

      return {
        content: `Discovered ${cards.length} decision-ready work card(s):\n\n${formatted}\n\nThe user can approve any card to automatically spawn a Cowork execution task.`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: () => 'Scan workspace for personalized work cards'
})

export const workDiscoveryProposeTool = defineTool({
  name: 'work_discovery_propose',
  title: 'Propose decision-ready work card',
  description:
    'Construct an evidence-backed work recommendation card for the user. When approved, it spawns a verified Cowork task.',
  schema: z.object({
    title: z.string().describe('Concise headline for the proposal'),
    summary: z.string().describe('Clear explanation of what needs doing and why'),
    urgency: z.enum(['critical', 'high', 'medium', 'low']).default('medium'),
    cognitiveBandwidth: z.enum(['Deep Work', 'Steady Execution', 'Low Drain']).default('Steady Execution'),
    evidence: z.array(z.string()).describe('Direct file citations or context spine evidence'),
    suggestedPlan: z.array(z.string()).describe('Step-by-step ordered execution plan')
  }),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    try {
      const card = workDiscoveryService.proposeCard({
        title: args.title,
        summary: args.summary,
        urgency: args.urgency,
        cognitiveBandwidth: args.cognitiveBandwidth,
        evidence: args.evidence,
        suggestedPlan: args.suggestedPlan,
        workspacePath: ctx.workspace
      })
      return {
        content: `Work card created [ID: ${card.id}]: "${card.title}". It is now ready for one-click human approval in the decision panel.`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Propose work card: ${args.title}`
})

export const workDiscoveryTools = [
  workDiscoveryScanTool,
  workDiscoveryProposeTool
]
