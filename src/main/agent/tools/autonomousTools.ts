import { z } from 'zod'
import { defineTool, toolResultError } from './types'
import { selfImpulseAutonomousEngine } from '../../services/autonomousEngine'

export const autonomousScheduleRoutineTool = defineTool({
  name: 'autonomous_schedule_routine',
  title: 'Schedule 24/7 background routine',
  description:
    'Schedule a persistent 24/7 autonomous background routine that runs at a designated interval.',
  schema: z.object({
    name: z.string().describe('Descriptive name for the routine, e.g. "Hourly Test & Build Health Check"'),
    intervalMinutes: z.number().int().min(5).max(10080).default(60).describe('Interval in minutes (min: 5)'),
    taskObjective: z.string().describe('Clear objective prompt executed by the agent on each trigger'),
    triggerType: z.enum(['schedule', 'file_change', 'git_commit', 'webhook', 'event']).optional().describe('Event or schedule trigger type'),
    eventPattern: z.string().optional().describe('Event pattern filter (e.g. "git_commit", "src/**")'),
    mode: z.enum(['cowork', 'chat']).default('cowork').describe('Execution mode')
  }),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'never',
  execute: async (args, ctx) => {
    try {
      const routine = await selfImpulseAutonomousEngine.scheduleRoutine({
        name: args.name,
        intervalMinutes: args.intervalMinutes,
        taskObjective: args.taskObjective,
        triggerType: args.triggerType,
        eventPattern: args.eventPattern,
        mode: args.mode,
        workspacePath: ctx.workspace
      })
      return {
        content: `Scheduled 24/7 Autonomous Routine [ID: ${routine.id}]:\n` +
          `* **Name**: ${routine.name}\n` +
          `* **Trigger**: ${routine.triggerType || 'schedule'} (${routine.eventPattern || `Every ${routine.intervalMinutes}m`})\n` +
          `* **Next Run**: ${routine.nextRun}`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Schedule 24/7 routine: ${args.name}`
})

export const autonomousTriggerEventTool = defineTool({
  name: 'autonomous_trigger_event',
  title: 'Fire autonomous event trigger',
  description: 'Trigger autonomous routines matching an event name, hook, or webhook vector.',
  schema: z.object({
    eventName: z.string().describe('Name of the event (e.g. "git_commit", "build_finished", "security_alert")'),
    vector: z.enum(['message', 'heartbeat', 'cron', 'hook', 'webhook']).default('hook').describe('Event vector')
  }),
  sideEffect: 'execute',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    try {
      const triggered = await selfImpulseAutonomousEngine.triggerEvent(args.vector, args.eventName)
      return {
        content: `Dispatched event "${args.eventName}" (${args.vector}). Triggered ${triggered.length} routines:\n` +
          (triggered.length > 0 ? triggered.map(r => `* **${r.name}**`).join('\n') : '* None matching active filters.')
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Trigger autonomous event: ${args.eventName}`
})

export const autonomousListRoutinesTool = defineTool({
  name: 'autonomous_list_routines',
  title: 'List 24/7 background routines',
  description: 'List all currently active 24/7 background routines and their upcoming run times.',
  schema: z.object({}),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async () => {
    try {
      const list = await selfImpulseAutonomousEngine.listRoutines()
      if (list.length === 0) {
        return { content: 'No 24/7 background routines are currently scheduled.' }
      }
      const formatted = list
        .map(
          (r) =>
            `- **${r.name}** [ID: \`${r.id}\`]\n` +
            `  Interval: Every ${r.intervalMinutes}m | Next Run: ${r.nextRun} | Mode: ${r.mode}`
        )
        .join('\n\n')
      return {
        content: `Active 24/7 Autonomous Routines (${list.length}):\n\n${formatted}`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: () => 'List 24/7 background routines'
})

export const autonomousCancelRoutineTool = defineTool({
  name: 'autonomous_cancel_routine',
  title: 'Cancel 24/7 background routine',
  description: 'Cancel an active 24/7 background routine by its ID.',
  schema: z.object({
    id: z.string().describe('The routine ID to cancel')
  }),
  sideEffect: 'write',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    try {
      const ok = await selfImpulseAutonomousEngine.cancelRoutine(args.id)
      return {
        content: ok ? `Successfully cancelled routine ${args.id}.` : `Routine ${args.id} was not found.`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Cancel routine ${args.id}`
})

export const autonomousTools = [
  autonomousScheduleRoutineTool,
  autonomousTriggerEventTool,
  autonomousListRoutinesTool,
  autonomousCancelRoutineTool
]
