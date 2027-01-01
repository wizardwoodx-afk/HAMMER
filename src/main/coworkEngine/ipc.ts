/**
 * IPC boundary for the Work agent engine.
 *
 * Every channel is argument-validated at the main-process boundary. Task ids
 * are opaque ids owned by the store, never paths; the service resolves the
 * workspace itself.
 */

import { z } from 'zod'
import { IPC } from '@shared/ipc'
import { handleValidated } from '../ipcValidate'
import { sendCoworkRunEvent } from '../emitter'
import { coWorkAgentService } from './service'

const TaskId = z.object({ taskId: z.string().min(1).max(200) })

const TraceInput = z.object({
  taskId: z.string().min(1).max(200),
  afterSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional()
})

const PermissionInput = z.object({
  taskId: z.string().min(1).max(200),
  questionId: z.string().min(1).max(300),
  choice: z.enum(['allow_once', 'allow_session', 'allow_always_rule', 'deny'])
})

const PlanEditInput = z.object({
  assumptions: z.array(z.string().max(600)).max(30).optional(),
  openQuestions: z.array(z.string().max(600)).max(30).optional()
})

const ApproveInput = z.object({
  taskId: z.string().min(1).max(200),
  edits: PlanEditInput.optional()
})

const RejectInput = z.object({
  taskId: z.string().min(1).max(200),
  feedback: z.string().min(1).max(4000)
})

/** Per-sender live-run subscriptions: senderId → taskId → unsubscribe. */
const runSubscriptions = new Map<number, Map<string, () => void>>()

const PackInput = z.string().min(1).max(100)
const RunIdInput = z.string().min(1).max(200)

export function registerCoWorkAgentIpc(): void {
  handleValidated(IPC.coworkAgentState, TaskId, (_event, input) =>
    coWorkAgentService.state(input.taskId)
  )
  handleValidated(IPC.coworkAgentTrace, TraceInput, (_event, input) =>
    coWorkAgentService.trace(input.taskId, input.afterSeq ?? 0)
  )
  /* Live run-event stream: subscribing forwards this task's mirrored
   * events to the sender's window (eventCoworkRun) until it goes away.
   * Re-subscribing the same task from the same sender replaces the prior
   * listener instead of accumulating them. */
  handleValidated(IPC.coworkRunSubscribe, TaskId, (event, input) => {
    const senderId = event.sender.id
    const prior = runSubscriptions.get(senderId)?.get(input.taskId)
    prior?.()
    const unsubscribe = coWorkAgentService.subscribeRunEvents(input.taskId, (view) => {
      sendCoworkRunEvent(view)
    })
    let byTask = runSubscriptions.get(senderId)
    if (!byTask) {
      byTask = new Map()
      runSubscriptions.set(senderId, byTask)
      event.sender.once('destroyed', () => {
        for (const off of byTask!.values()) off()
        runSubscriptions.delete(senderId)
      })
    }
    byTask.set(input.taskId, unsubscribe)
    return { ok: true as const }
  })
  handleValidated(IPC.coworkAgentApprovePlan, ApproveInput, async (_event, input) => {
    await coWorkAgentService.approvePlan(input.taskId, input.edits)
    return { ok: true as const }
  })
  handleValidated(IPC.coworkAgentRejectPlan, RejectInput, async (_event, input) => {
    await coWorkAgentService.rejectPlan(input.taskId, input.feedback)
    return { ok: true as const }
  })
  handleValidated(IPC.coworkAgentRespondPermission, PermissionInput, async (_event, input) => {
    await coWorkAgentService.respondPermission(input.taskId, input.questionId, input.choice)
    return { ok: true as const }
  })
  handleValidated(IPC.coworkAgentHealth, z.undefined().optional(), () => coWorkAgentService.health())
  handleValidated(IPC.coworkAgentEnterprise, z.undefined().optional(), () =>
    coWorkAgentService.enterpriseSnapshot()
  )
  handleValidated(IPC.coworkAgentEnterprisePacks, z.undefined().optional(), () =>
    coWorkAgentService.enterprisePacks()
  )
  handleValidated(IPC.coworkAgentApplyEnterprisePack, PackInput, (_event, packId) =>
    coWorkAgentService.applyEnterprisePack(packId)
  )
  handleValidated(IPC.coworkAgentExportEvidence, RunIdInput, (_event, runId) =>
    coWorkAgentService.exportEvidence(runId)
  )
}
