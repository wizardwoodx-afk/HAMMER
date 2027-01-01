import { z } from 'zod'
import type { Task } from '@shared/types'
import { attendantStore, normalizedClaim } from '../../attendant/store'
import { attendantForPerson, attendantViews } from '../../attendant/recall'
import { defineTool, type AgentTool } from './types'

/** Evidence has to be locatable, so the model quotes instead of citing. A quote
 *  that is not in this conversation is refused — that is the whole defence
 *  against a confident invention landing in the person's profile. */
function findQuoteEvidence(task: Task, quote: string): string | null {
  const needle = normalizedClaim(quote)
  if (needle.length < 4) return null
  for (const message of task.messages ?? []) {
    if (message.role !== 'user' || message.hidden || typeof message.content !== 'string') continue
    if (normalizedClaim(message.content).includes(needle)) return message.id
  }
  return null
}

const review = defineTool({
  name: 'attendant_review',
  title: 'Review what this app understands about the user',
  description:
    'Read the user model: every observation this app holds about the person it works with, including the ones ' +
    'it is not yet willing to act on, each with its evidence count. Use it when they ask what you think you ' +
    'know about them, or before correcting or deleting anything.',
  schema: z.object({}),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async () => {
    const profile = await attendantStore.getQuietly()
    const views = attendantViews(profile)
    if (!views.length) {
      return { content: 'This app holds no view of the person yet. It forms one only from evidence, and it says so.' }
    }
    return { content: attendantForPerson(profile) }
  },
  summarize: () => 'Review the user model'
})

const record = defineTool({
  name: 'attendant_record',
  title: 'Record or correct something the user said about themselves',
  description:
    'Write to the user model ONLY from what the person just told you, quoting their words so the entry can be ' +
    'traced. Use it for their role, domain, habits, preferences, decisions or goals. If one of their words ' +
    'overturns an existing observation, pass its id in supersedes. Never use it for a guess: a pattern you ' +
    'inferred yourself belongs to no tool — the app learns those by repetition.',
  schema: z.object({
    category: z.enum(['role', 'domain', 'habit', 'preference', 'decision', 'goal']).describe('What kind of thing they told you.'),
    claim: z.string().trim().min(8).max(300).describe('One sentence in your own words, safe for them to read back.'),
    quote: z.string().trim().min(4).max(600).describe('Their words, verbatim, copied from their message.'),
    supersedes: z.string().trim().max(80).optional().describe('Id of the observation this replaces, from attendant_review.')
  }),
  sideEffect: 'write',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    const evidence = findQuoteEvidence(ctx.task, args.quote)
    if (!evidence) {
      return {
        content:
          'Not written: those words are not in this conversation, so there is nothing to trace it to. ' +
          'Ask them plainly, then quote what they actually say.',
        isError: true
      }
    }
    if (args.supersedes) {
      const corrected = await attendantStore.correct(args.supersedes, { claim: args.claim, evidence: [evidence] })
      return corrected.action === 'corrected'
        ? { content: `Corrected. The old line is now marked superseded and unused. New observation ${corrected.observation.id}.` }
        : { content: `Not corrected: ${corrected.reason}`, isError: true }
    }
    const outcome = await attendantStore.record({
      category: args.category,
      claim: args.claim,
      source: 'stated',
      evidence: [evidence]
    })
    if (outcome.action === 'rejected') return { content: `Not written: ${outcome.reason}`, isError: true }
    return {
      content:
        outcome.action === 'seen'
          ? 'Already held — nothing added, since the quote points at evidence this observation already carries.'
          : `Recorded as something they told you, so it is in use now: ${outcome.observation.id}.`
    }
  },
  summarize: (args) => `${args.category}: ${args.claim}`
})

const forget = defineTool({
  name: 'attendant_forget',
  title: 'Delete one observation about the user',
  description:
    'Remove a single observation from the user model when the person asks for it to go. It is gone from the file, ' +
    'not hidden. Use attendant_review first to get the id.',
  schema: z.object({
    id: z.string().trim().min(1).max(80).describe('The observation id, exactly as attendant_review showed it.')
  }),
  sideEffect: 'write',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    const removed = await attendantStore.remove(args.id)
    return removed
      ? { content: `Deleted ${args.id}. Nothing about that line is used or kept any more.` }
      : { content: `No observation with that id — nothing was changed.`, isError: true }
  },
  summarize: (args) => `Forget observation ${args.id}`
})

export const attendantTools: AgentTool[] = [review, record, forget]
