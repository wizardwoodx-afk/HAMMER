import { z } from 'zod'
import { defineTool } from './types'
import { approvals } from '../../approvals'

/**
 * Ask the person using the app a question, and wait for the answer.
 *
 * This tool exists because the model had no way to reach the user from its
 * default tool belt. `rook_ask_clarification` does the same job, but it lives in
 * the on-demand `worker` capability group, so the model never receives it unless
 * it has already asked for that group — and it has no reason to ask for a group
 * whose only reason to exist is a tool it cannot see. Asking is not a specialist
 * capability; it belongs next to `update_plan` in the core belt.
 *
 * The transport is the existing approval channel (`approvals.ask`), so a
 * question gets everything a permission already gets for free: a lifetime, an
 * expiry that resolves rather than hangs, cancellation when the turn is aborted,
 * cancellation when the task is stopped, and cancellation when the window goes
 * away on quit. Every one of those resolves this call as "nobody answered",
 * which is why no path here can leave the turn waiting forever.
 */
export const askUserTool = defineTool({
  name: 'ask_user',
  title: 'Ask the user a question',
  description:
    'Pause this turn and put a question to the person using the app, then wait for their answer. ' +
    'Use it when the decision is theirs, not yours: an ambiguous requirement, a fork with real ' +
    'consequences, or a choice you would rather not make on their behalf. Prefer offering a few ' +
    'concrete options over an open question, and ask one thing at a time. Do not use it for ' +
    'anything you can determine yourself, and do not use it to ask for permission to run a tool ' +
    '— that is the approval gate, which happens without you asking. ' +
    'If nobody answers, that comes back as unanswered, never as consent.',
  schema: z.object({
    question: z
      .string()
      .min(1)
      .describe('The question to put to the user, in plain language. One question per call.'),
    context: z
      .string()
      .optional()
      .describe('Why you are asking, and what you will do with each answer. Shown under the question.'),
    options: z
      .array(z.string().min(1))
      .min(2)
      .max(6)
      .optional()
      .describe('Concrete choices, when the answer is a pick rather than free text. The user can still type their own.')
  }),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    const outcome = await approvals.ask(ctx.task.id, {
      question: args.question,
      context: args.context ?? '',
      options: args.options
    })

    const answer = typeof outcome.answer === 'string' ? outcome.answer.trim() : ''

    if (outcome.approved && answer) {
      return { content: `The user answered: ${answer}` }
    }

    if (outcome.approved) {
      return {
        content:
          'The user answered the question but left no words. Proceed on the evidence you have, ' +
          'and state plainly what you assumed.'
      }
    }

    /* Dismissed, cancelled, the window closed, the turn was aborted, or the
       question lapsed unanswered. These are different events with the same
       meaning for this turn: nobody decided. Saying so is the whole point — an
       agent that treats silence as agreement will report a fork as settled
       that no person ever saw. */
    return {
      content:
        'No answer arrived: the question was dismissed, the turn was stopped, or it lapsed unanswered. ' +
        'This fork is NOT settled. Choose the least destructive path, do it, and say plainly that ' +
        'you decided without the user.'
    }
  },
  summarize: (args) => args.question
})

export const askUserTools = [askUserTool]
