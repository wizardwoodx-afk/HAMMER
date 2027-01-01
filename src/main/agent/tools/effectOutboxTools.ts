import { z } from 'zod'
import { defineTool, toolResultError, type AgentTool } from './types'
import type { EffectIntent } from '../../services/effectOutbox'

/**
 * effect_outbox — the agent's door onto the durable effect-intent outbox
 * (services/effectOutbox.ts, reached through the shared singleton in
 * services/agentSystems.ts).
 *
 * A compensable or irreversible effect is STAGED as a durable intent
 * before it runs (the runtime dispatch seam does this automatically),
 * COMMITTED once the effect has landed cleanly, and FAILED when it
 * errors. Staging dedupes by idempotency key, so a crash + retry finds
 * the one existing intent instead of staging a second. Pending intents
 * survive restarts: list_pending is how unreconciled effects surface
 * again. Cancelling an intent undoes nothing by itself — the outbox
 * records the cancel and names the compensation tool, and running that
 * tool is the agent's next step (the cancel result says so explicitly).
 *
 * The shared instance is imported lazily inside execute() from the
 * wiring module to keep this registry out of startup import cycles.
 */

const ToolName = z.string().trim().min(1).max(200)
const TaskId = z.string().trim().min(1).max(200)
const IntentId = z.string().trim().min(1).max(200)
const Note = z.string().max(500)

/** One intent as a single summary line. */
function renderIntent(intent: EffectIntent): string {
  const detail = intent.resolutionNote ?? intent.detail
  return (
    `${intent.id} — ${intent.tool} [${intent.status}] reversibility=${intent.reversibility}` +
    ` task=${intent.taskId} staged=${intent.createdAt}` +
    `${intent.target ? ` target=${intent.target}` : ''}` +
    `${intent.compensationTool ? ` compensation=${intent.compensationTool}` : ''}` +
    `${intent.resolvedAt ? ` resolved=${intent.resolvedAt}` : ''}` +
    `${detail ? ` — ${detail}` : ''}`
  )
}

export const effectOutboxTool = defineTool({
  name: 'effect_outbox',
  title: 'Effect Outbox',
  description:
    'Durable staged intents for compensable/irreversible effects. Stage an intent BEFORE the effect runs, commit it once the effect lands cleanly, fail it when the effect errors; the runtime dispatch seam stages/commits/fails automatically, and this door is how you inspect and reconcile by hand. Staging dedupes by idempotency key (minted from taskId + tool + args, exactly like the step journal seam, when you omit one), so a crash + retry finds the one intent. Actions: stage, list_pending (staged but not yet committed/failed/cancelled — including after a restart), list_task, get, commit, fail, cancel, prune. Cancelling only records the cancel: when the intent names a compensation tool, the result instructs you to run that tool next to undo the effect — the outbox never runs it for you.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('stage'),
      taskId: TaskId,
      tool: ToolName,
      reversibility: z.enum(['compensable', 'irreversible']),
      idempotencyKey: z.string().trim().min(1).max(500).optional(),
      args: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          'The intended tool arguments. Used only to mint the default idempotency key (same taskId + tool + args hash the step journal seam uses) when idempotencyKey is omitted; identical arguments re-stage to the same key and dedupe.'
        ),
      target: z.string().max(500).optional(),
      compensationTool: ToolName.optional(),
      detail: z.string().max(1000).optional()
    }),
    z.object({ action: z.literal('list_pending'), taskId: TaskId.optional() }),
    z.object({
      action: z.literal('list_task'),
      taskId: TaskId,
      limit: z.number().int().min(1).max(500).optional()
    }),
    z.object({ action: z.literal('get'), id: IntentId }),
    z.object({ action: z.literal('commit'), id: IntentId, note: Note.optional() }),
    z.object({
      action: z.literal('fail'),
      id: IntentId,
      reason: z.string().trim().min(1).max(1000)
    }),
    z.object({ action: z.literal('cancel'), id: IntentId, note: Note.optional() }),
    z.object({ action: z.literal('prune'), days: z.number().int().min(0).max(3650) })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    try {
      const { effectOutbox, stepIdempotencyKey, hashStepInput } =
        await import('../../services/agentSystems')
      switch (args.action) {
        case 'stage': {
          const idempotencyKey =
            args.idempotencyKey ??
            stepIdempotencyKey([args.taskId, args.tool, hashStepInput(args.args ?? {})])
          const intent = await effectOutbox.stage({
            taskId: args.taskId,
            tool: args.tool,
            reversibility: args.reversibility,
            idempotencyKey,
            ...(args.target ? { target: args.target } : {}),
            ...(args.compensationTool ? { compensationTool: args.compensationTool } : {}),
            ...(args.detail ? { detail: args.detail } : {})
          })
          return {
            content: [
              `Staged effect intent ${intent.id} for ${args.tool} (${args.reversibility}). Idempotency key: ${idempotencyKey}.`,
              'Staging is idempotent by key: re-staging the same key returns the existing intent instead of creating a second one.',
              renderIntent(intent),
              'Commit it with action "commit" once the effect has landed cleanly (the runtime seam commits automatically on a clean dispatch).'
            ].join('\n')
          }
        }
        case 'list_pending': {
          const pending = await effectOutbox.listPending(args.taskId)
          if (!pending.length) {
            return {
              content: args.taskId
                ? `No pending effect intents for task ${args.taskId}.`
                : 'No pending effect intents.'
            }
          }
          return { content: pending.map(renderIntent).join('\n') }
        }
        case 'list_task': {
          const intents = await effectOutbox.listForTask(args.taskId, args.limit)
          if (!intents.length) return { content: `No effect intents for task ${args.taskId}.` }
          return { content: intents.map(renderIntent).join('\n') }
        }
        case 'get': {
          const intent = await effectOutbox.get(args.id)
          if (!intent) return { content: `No effect intent with id ${args.id}.` }
          return { content: `${renderIntent(intent)}\n${JSON.stringify(intent, null, 2)}` }
        }
        case 'commit': {
          const intent = await effectOutbox.commit(args.id, args.note)
          return { content: `Committed effect intent ${args.id}.\n${renderIntent(intent)}` }
        }
        case 'fail': {
          const intent = await effectOutbox.fail(args.id, args.reason)
          return { content: `Failed effect intent ${args.id}: ${args.reason}\n${renderIntent(intent)}` }
        }
        case 'cancel': {
          const result = await effectOutbox.cancel(args.id, args.note)
          const intent = result.intent
          const compensationTool = result.compensationTool ?? intent.compensationTool
          if (compensationTool) {
            return {
              content: [
                `Cancelled effect intent ${intent.id}.`,
                `NEXT STEP: run the compensation tool "${compensationTool}" now to undo the effect of intent ${intent.id}. The outbox recorded the cancellation only — it does not run the compensation itself, so the effect is NOT undone until you run ${compensationTool}.`
              ].join('\n')
            }
          }
          return {
            content: `Cancelled effect intent ${intent.id}. No compensation tool is recorded for this intent, so there is no registered undo to run next.`
          }
        }
        case 'prune': {
          const pruned = await effectOutbox.pruneOlderThan(args.days)
          return {
            content: `Pruned ${pruned} resolved effect intent(s) older than ${args.days} day(s). Staged intents are never pruned.`
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'stage':
        return `Stage effect intent for ${args.tool} (${args.reversibility})`
      case 'commit':
        return `Commit effect intent ${args.id}`
      case 'fail':
        return `Fail effect intent ${args.id}: ${args.reason.slice(0, 80)}`
      case 'cancel':
        return `Cancel effect intent ${args.id}`
      case 'prune':
        return `Prune effect intents older than ${args.days} day(s)`
      default:
        return `Effect outbox ${args.action.replaceAll('_', ' ')}`
    }
  }
})

export const effectOutboxTools: AgentTool[] = [effectOutboxTool]
