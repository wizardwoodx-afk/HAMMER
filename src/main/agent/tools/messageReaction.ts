import { z } from 'zod'
import { isReactionEmoji, REACTION_EMOJI_MAX_LENGTH } from '@shared/reactionSet'
import { reactionSet } from '../../services/reactionSet'
import { toggleMessageReaction } from '../../services/reactions'
import { defineTool, toolResultError } from './types'

/**
 * The agent's own reaction door.
 *
 * A reaction is quiet metadata on one message of THIS conversation: it never
 * becomes a message and never starts a turn. The tool writes through the same
 * persistence the person's picker uses (`services/reactions` + the
 * reaction-set store), with the author recorded as the agent so the chip can
 * say who reacted.
 *
 * The allow-list is the person's configured set, read from the one store the
 * picker writes - a custom emoji the person added works here without a code
 * change, and anything outside the set is refused. The message must be one the
 * current task holds, so another session's id is refused by construction, and
 * the runtime's normal commit after the tool call saves and publishes it.
 */
export const reactToMessageTool = defineTool({
  name: 'react_to_message',
  title: 'React to a message',
  description: [
    'React to one message in this conversation with a single emoji instead of writing a reply.',
    'Use it sparingly - only when the emoji alone adds something a real answer would not:',
    'acknowledge something important (👀 on it), confirm completion (✅ done, 🎉 success, 🚀 shipped),',
    'thank the person (❤️ 🙌 💯), register surprise (😮 🔥), or flag that a decision is needed (🤔).',
    'Never use it to replace a real answer: if the message asked a question or needs work, answer in words,',
    'and react at most as an extra. It only works on messages in the current conversation, and only with',
    "an emoji from the person's configured reaction set - the refusal lists the set when one is rejected."
  ].join(' '),
  schema: z.object({
    messageId: z
      .string()
      .min(1)
      .describe('The id of the message to react to - a message shown in this conversation.'),
    emoji: z
      .string()
      .max(REACTION_EMOJI_MAX_LENGTH)
      .refine(isReactionEmoji, 'one emoji from the configured reaction set')
      .describe('A single emoji from the configured reaction set.'),
    note: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe('Why this reaction, in a few words. Recorded in the run result, not shown as a message.')
  }),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    const allowed = (await reactionSet.get()).reactions
    if (!allowed.includes(args.emoji)) {
      return {
        content: `"${args.emoji}" is not in the person's configured reaction set (${allowed.join(
          ' '
        )}), so nothing was reacted to. Use one of those.`,
        isError: true
      }
    }
    const target = ctx.task.messages.find(
      (message) => message.id === args.messageId && !message.hidden
    )
    if (!target) {
      return {
        content:
          'No visible message with that id exists in this conversation, so nothing was reacted to. A message from another session cannot be reached here.',
        isError: true
      }
    }
    try {
      toggleMessageReaction(ctx.task, args.messageId, args.emoji, 'agent', allowed)
    } catch (error) {
      return toolResultError(error)
    }
    const note = args.note ? ` Note: ${args.note}` : ''
    return { content: `Reacted ${args.emoji} to message ${args.messageId}.${note}` }
  },
  summarize: (args) => `${args.emoji} ${args.messageId}`
})

export const messageReactionTools = [reactToMessageTool]
