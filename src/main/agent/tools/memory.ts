import { z } from 'zod'
import { resolvedEngineId, type EngineId } from '@shared/engines'
import { memoryService } from '../../services/memory'
import { memoryEngine } from '../../services/memoryEngine/engine'
import { MEMORY_BANKS } from '../../services/memoryEngine/types'
import { defineTool, type AgentTool } from './types'

/**
 * Write-time memory law. Restraint at the moment of writing is the only
 * control that cannot be talked around later — once a note exists, every
 * future turn reads it as fact. Both engines refuse credential-shaped text
 * outright (secrets belong in the keychain, never in notes). Home
 * additionally refuses notes that infer a person's inner life — mood,
 * personality, motives, health — because the personal engine stores only
 * facts the person stated themselves, in their own words. Work keeps
 * no such ban: bench notes are operational, and its receipts already
 * force every claim back to a tool result.
 */
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/, // sk-… API keys
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/, // GitHub tokens
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key ids
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, // Slack tokens
  /\bpassword\s*(is|:|=)\s*\S+/i,
  /\b(?:\d[ -]?){13,19}\b/, // card-number shape (13–19 digits)
  /\b\d{3}-\d{2}-\d{4}\b/ // SSN shape
]

const INFERENCE_PATTERNS: RegExp[] = [
  /\b(is|seems|appears|looks|feels?)\s+(depressed|anxious|lonely|stressed|overwhelmed|unhappy|miserable|burned[-\s]out|burnt[-\s]out|fragile|unstable)\b/i,
  /\b(seems|appears)\s+to\s+(be|have|feel)\s+(depressed|anxious|lonely|stressed|overwhelmed|unhappy|miserable|struggling|in\s+denial)\b/i,
  /\b(is|seems|appears)\s+an?\s+(introvert|extrovert|perfectionist|overthinker|people[-\s]?pleaser|control\s+freak)\b/i,
  /\bdeep\s+down\b/i,
  /\bsecretly\s+(wants|needs|feels|is|just)\b/i,
  /\bprobably\s+(just|only|really)\s+(wants|needs|feels|is)\b/i,
  /\b(suffering from|mentally\s+(ill|unwell|unstable))\b/i,
  /\b(has|have\s+been\s+diagnosed\s+with)\s+(depression|anxiety|insomnia|adhd|autism|bipolar)\b/i
]

/** The refusal reason for a note that may not be saved, or null when it may. */
export function memoryWriteRefusal(text: string, engineId: EngineId): string | null {
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(text)) {
      return (
        'Refused: this looks like a credential (API key, password, card number, or national id). ' +
        'Secrets are never written to memory — they belong in the keychain, not in notes. ' +
        'Save the note without the secret, or skip it.'
      )
    }
  }
  if (engineId === 'personal') {
    for (const pattern of INFERENCE_PATTERNS) {
      if (pattern.test(text)) {
        return (
          "Refused by Home memory law: this note infers a person's inner life (mood, personality, motives, or health), " +
          'and Home stores only facts the person stated themselves, in their own words. ' +
          'Re-save it as their exact words — e.g. User said: "..." — or as a plain observable fact, or skip it entirely.'
        )
      }
    }
  }
  return null
}

const remember = defineTool({
  name: 'remember',
  title: 'Remember a durable note',
  description:
    'Save something that will still matter in future tasks: a stable preference, a working convention, ' +
    'or a fact about the user or their projects. Do not save API keys, passwords, personal secrets, ' +
    'one-off details, or anything the user asked you to forget. Write-time restraint is enforced: ' +
    'credential-shaped text is refused outright on every engine, and on Home a note that infers ' +
    'mood, personality, motives, or health is refused too — save the person\'s own words instead.',
  schema: z.object({
    text: z.string().trim().min(4).max(4000).describe('The note, written as one clear statement.'),
    scope: z
      .enum(['global', 'workspace'])
      .default('global')
      .describe('Global notes apply everywhere. Workspace notes apply only in this task’s first granted folder.'),
    tags: z.array(z.string().trim().min(1).max(32)).max(8).optional(),
    retentionDays: z.number().int().min(1).max(3650).optional()
      .describe('Expire after this many days. Omit to retain until explicitly removed.')
  }),
  sideEffect: 'write',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    const refusal = memoryWriteRefusal(args.text, resolvedEngineId(ctx.task))
    if (refusal) return { content: refusal, isError: true }
    const scopeRef = args.scope === 'workspace' ? ctx.task.folders[0] : undefined
    if (args.scope === 'workspace' && !scopeRef) {
      return {
        content: 'This task has no granted folder, so a workspace note has nowhere to belong. Save it as global or skip it.',
        isError: true
      }
    }
    const notes = await memoryService.add(
      { text: args.text, scope: args.scope, scopeRef, tags: args.tags, retentionDays: args.retentionDays },
      'captain'
    )
    return {
      content: `Saved. Memory now holds ${notes.length} note${notes.length === 1 ? '' : 's'}.`
    }
  },
  summarize: (args) => `${args.scope === 'workspace' ? 'Workspace' : 'Global'} · ${args.text}`
})

const recall = defineTool({
  name: 'recall_memory',
  title: 'Recall saved notes',
  description:
    'Search the notes this device has saved for the user. Use it when the user refers to a preference, ' +
    'a decision, or context from earlier work that is not already in this conversation.',
  schema: z.object({
    query: z.string().trim().min(1).max(500).describe('What to look for, in a few words.')
  }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => ({
    content: await memoryService.searchText(args.query, ctx.task.folders)
  }),
  summarize: (args) => args.query
})

const reflect = defineTool({
  name: 'memory_reflect',
  title: 'Reflect over long-term memory',
  description:
    'Answer a question by reasoning over everything retained so far — curated mental models first, ' +
    'then consolidated observations, then raw facts — with citable evidence. Use for "what do I usually…", ' +
    '"what have we learned about…", or any question whose answer lives across past tasks.',
  schema: z.object({
    question: z.string().trim().min(4).max(1000).describe('The question to answer from memory.'),
    bank: z.enum(MEMORY_BANKS).optional().describe('Restrict to one bank: personal, workspace, agent, or organizational.')
  }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    const result = await memoryEngine.reflect(args.question, {
      banks: args.bank ? [args.bank] : undefined
    })
    const cites = result.citations.length ? `\n\nEvidence: ${result.citations.join(', ')}` : ''
    return { content: `${result.answer}${cites}` }
  },
  summarize: (args) => args.question
})

const forget = defineTool({
  name: 'forget_memory',
  title: 'Forget a retained memory',
  description:
    'Permanently delete one retained fact, observation, or mental model by the exact id shown in ' +
    'recall results. Use only when the person asks you to forget something specific.',
  schema: z.object({
    id: z.string().trim().min(4).max(120).describe('The exact memory id (mem_…, obs_…, or model_…) to delete.')
  }),
  sideEffect: 'write',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    const removed = await memoryEngine.forget(args.id)
    return {
      content: removed
        ? 'Forgotten. The memory and its evidence links are gone.'
        : 'Nothing with that id exists in the active vault’s memory.',
      ...(removed ? {} : { isError: true })
    }
  },
  summarize: (args) => args.id
})

export const memoryTools: AgentTool[] = [remember, recall, reflect, forget]
