import { z } from 'zod'
import { defineTool, type AgentTool } from './types'

/**
 * schedule_reminder — the chat-native scheduling door.
 *
 * The person says when; the agent creates the schedule directly (cron
 * registration happens now, not at next boot). One-time schedules
 * auto-disable after firing; recurring ones follow their cron. The
 * scheduler module is imported lazily inside execute(): it imports the
 * agentruntime back, and a static cycle here would TDZ at startup
 * (same reason the runtime finish-seam uses a dynamic import).
 */
const scheduleReminder = defineTool({
  name: 'schedule_reminder',
  title: 'Schedule a future run',
  description:
    'Create a scheduled agent run from natural language timing. Use when the person asks to be reminded, ' +
    'woken, pinged, or wants something done later ("wake me at 9am tomorrow to check the build", ' +
    '"every weekday at 8:30 summarize my inbox"). One-time schedules fire once and switch themselves off.',
  schema: z.object({
    when: z
      .string()
      .trim()
      .min(3)
      .max(120)
      .describe('When it should fire: "in 10 minutes", "tomorrow at 9am", "every weekday at 8:30", "every hour".'),
    prompt: z.string().trim().min(3).max(2000).describe('What the agent should do when it fires, one clear instruction.')
  }),
  sideEffect: 'write',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    const { scheduler } = await import('../../services/scheduler')
    const text = `remind me ${args.when} to ${args.prompt}`
    const created = await scheduler.createFromText(text, {
      folders: ctx.task.folders ?? [],
      permissionMode: ctx.task.permissionMode
    })
    if (!created) {
      return {
        content: `I could not parse a time from "${args.when}". Try "in 10 minutes", "tomorrow at 9am", or "every weekday at 8:30".`,
        isError: true
      }
    }
    const { record, intent, existing } = created
    return {
      content: existing
        ? `That schedule already exists: "${record.title}" (${intent.whenLabel}).`
        : `Scheduled. "${record.title}" will run ${intent.whenLabel} (cron ${record.cron}). It is listed under Schedule.`
    }
  },
  summarize: (args) => `${args.when}: ${args.prompt}`
})

export const scheduleTools: AgentTool[] = [scheduleReminder]
