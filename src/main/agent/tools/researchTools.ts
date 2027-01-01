import { z } from 'zod'
import { defineTool, toolResultError, type AgentTool } from './types'
import {
  SourceUrlSchema,
  researchAndProfileStore,
  sourceUrlProblem
} from '../research/sourceLinkedResearch'

/**
 * Model-facing access to the source-linked research store.
 *
 * Saving is a write to the app's own profile, never to the person's folders,
 * so it stays low risk; the one hard rule is that nothing is saved without an
 * http(s) source. Listing is a plain read. Both tools are offered in the
 * Home (chat) and Work lists so research made in either mode survives
 * the task it was made in.
 */

const saveResearchFinding = defineTool({
  name: 'save_research_finding',
  title: 'Save a source-linked research finding',
  description:
    'Save what you learned from a web page, together with the page it came from. Use it after reading a source so the finding survives this task and can be quoted later. A finding without an http(s) source URL is refused: the summary alone cannot be checked.',
  schema: z.object({
    topic: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe('Short subject the finding belongs to, e.g. "electron ipc" or "pricing".'),
    summary: z
      .string()
      .trim()
      .min(1)
      .max(20_000)
      .describe('What was learned, in your own words, with enough detail to be useful without the page.'),
    sourceUrl: SourceUrlSchema.describe(
      'The http(s) URL of the page the finding came from. Required: nothing is saved without a source.'
    )
  }),
  sideEffect: 'write',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    const problem = sourceUrlProblem(args.sourceUrl)
    if (problem) return { content: problem, isError: true }
    try {
      const finding = await researchAndProfileStore.saveFinding(args.topic, args.summary, args.sourceUrl)
      return {
        content: `Saved finding ${finding.id} on "${finding.topic}" from ${finding.sourceUrl}.`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `${args.topic} · ${args.sourceUrl}`
})

const listResearchFindings = defineTool({
  name: 'list_research_findings',
  title: 'List saved research findings',
  description:
    'List the source-linked findings saved earlier, oldest first. Pass a topic to narrow it. Each entry carries its source URL, so a later answer can cite where it came from.',
  schema: z.object({
    topic: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe('Only findings whose topic contains this text (case-insensitive). Omit for everything.')
  }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    try {
      const findings = await researchAndProfileStore.listFindings(args.topic)
      if (!findings.length) {
        return {
          content: args.topic
            ? `No research findings match "${args.topic}".`
            : 'No research findings have been saved yet.'
        }
      }
      const lines = findings.map(
        (finding, index) =>
          `${index + 1}. [${finding.topic}] ${finding.summary}\n   source: ${finding.sourceUrl}\n   saved: ${finding.capturedAt} · ${finding.id}`
      )
      return {
        content: `${findings.length} research finding${findings.length === 1 ? '' : 's'}${args.topic ? ` matching "${args.topic}"` : ''}:\n\n${lines.join('\n')}`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => (args.topic ? `Findings about ${args.topic}` : 'All research findings')
})

export const researchTools: AgentTool[] = [saveResearchFinding, listResearchFindings]
export { saveResearchFinding, listResearchFindings }
