import { z } from 'zod'
import { defineTool, toolResultError } from './types'
import { computerHandoff } from '../../services/computerHandoff'

/**
 * The agent-facing door onto the human-takeover handoff machine
 * (services/computerHandoff.ts) — the shared singleton, never a second
 * instance. Offered beside the computer_* tools under the same Computer use
 * switch; the runtime registration lives with the other desktop tools.
 *
 * The discipline this tool exists for: a login wall is never something to
 * type through. Passwords, passkeys, one-time codes, CAPTCHAs and judgment
 * calls belong to the person at the keyboard. Request the handoff, stand
 * down (computer actions refuse while requested/taken), and resume only
 * after the person hands control back and a screenshot verifies the screen.
 */

export const computerHandoffTool = defineTool({
  name: 'computer_handoff',
  title: 'Hand the desktop to a person (and back)',
  description:
    'Human takeover for the real desktop. Actions: request (ask a person to take control — for a sign-in, passkey, CAPTCHA, or any judgment call), take (record that the person now has the keyboard), release (the person hands control back), status, list. While a handoff is requested or taken, computer_click/type/hotkey/scroll/focus refuse; screenshots and window lists still work. Never type passwords, PINs or one-time codes yourself — at a login wall, request a handoff instead. There is one real desktop: a handoff on the default "desktop" scope blocks every task on this machine. You may cancel your own unanswered request, but a person who has taken control can only be released by that person: the agent never takes control on their behalf nor clears their hold. Call release only when the person has actually handed control back, and it will be refused while they still hold it.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('request'),
      reason: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .describe('What the person is needed for, e.g. "Sign-in needs a passkey" or "CAPTCHA on the login page". Never put a credential in the reason.')
    }),
    z.object({ action: z.literal('take'), by: z.string().trim().min(1).max(200).optional() }),
    z.object({ action: z.literal('release'), reason: z.string().trim().min(1).max(500).optional() }),
    z.object({ action: z.literal('status') }),
    z.object({ action: z.literal('list') })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    try {
      switch (args.action) {
        case 'request': {
          const rec = computerHandoff.request({ reason: args.reason })
          return {
            content: [
              `Handoff requested (${rec.id}, scope "${rec.scope}", expires ${rec.expiresAt}): ${rec.reason}`,
              'Waiting for a person to take control. Computer actions are refused while requested; screenshots still work so you can watch the screen. Do not type any credential — the person signs in themselves.'
            ].join('\n')
          }
        }
        case 'take': {
          const rec = computerHandoff.take({
            actor: 'agent',
            ...(args.by ? { by: args.by } : {})
          })
          return {
            content: `The person has control of the desktop (handoff ${rec.id}, since ${rec.takenAt}). Agent computer actions are refused until computer_handoff release. You may still take screenshots to observe.`
          }
        }
        case 'release': {
          const rec = computerHandoff.release({
            actor: 'agent',
            ...(args.reason ? { reason: args.reason } : {})
          })
          if (!rec) return { content: 'No active handoff on the desktop — the agent already has control.' }
          return {
            content: `Handoff released (${rec.id}). The agent has control again. Take a computer_screenshot now to verify the screen before acting.`
          }
        }
        case 'status': {
          const status = computerHandoff.status()
          if (!status.active) {
            return { content: `No active handoff on scope "${status.scope}" — the agent has control.` }
          }
          const rec = status.active
          return {
            content: [
              `Handoff ${rec.state} on scope "${rec.scope}" (${rec.id}).`,
              `Reason: ${rec.reason}`,
              `Requested ${rec.createdAt}${rec.takenAt ? `, taken ${rec.takenAt}` : ''}; window expires ${rec.expiresAt}.`,
              status.blockReason ?? ''
            ]
              .filter(Boolean)
              .join('\n')
          }
        }
        case 'list': {
          const records = computerHandoff.list()
          if (!records.length) return { content: 'No handoffs recorded in this session.' }
          const lines = records.map(
            (rec) =>
              `- ${rec.state} · scope "${rec.scope}" · requested ${rec.createdAt} · "${rec.reason}" · events: ${rec.events.map((e) => e.event).join(', ')}`
          )
          return { content: ['Desktop handoffs, newest first:', ...lines].join('\n') }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Desktop handoff: ${args.action}`
})

export const computerHandoffTools = [computerHandoffTool]
