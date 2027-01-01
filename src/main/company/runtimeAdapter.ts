/**
 * The real `CompanyRuntimePort`: an admitted heartbeat becomes an ordinary
 * Work task through the app's existing task pipeline
 * (`store.createTask` -> `agentRuntime.sendMessage`, which hands a cowork task
 * to `coWorkAgentService.submit`).
 *
 * Two rules keep it honest:
 *
 *   - `accepted` means the run was admitted, not that it succeeded. The
 *     heartbeat records the task id as its `runId`; what the task later did is
 *     read back from the task store by the heartbeat pass, not guessed here.
 *   - a dispatch is idempotent per heartbeat. The task objective carries a
 *     marker with the heartbeat id, so a process that created the task but died
 *     before the heartbeat was settled adopts that task on restart instead of
 *     starting a second run for the same wake.
 *
 * The dependencies are injected so this module stays free of Electron/store
 * imports and can be tested in a bare Node process; the boot wiring in
 * `src/main/index.ts` supplies the real ones.
 */
import type { CreateTaskInput, PermissionMode } from '@shared/types'
import type { CompanyRuntimePort, HeartbeatDispatchRequest, HeartbeatDispatchResult } from './ports'
import type { HeartbeatTrigger } from './schemas'

const TRIGGER_LABEL: Record<HeartbeatTrigger, string> = {
  'approval-resolution': 'an approval was resolved',
  comment: 'a comment is waiting',
  assignment: 'work was assigned',
  manual: 'an operator asked for a wake',
  schedule: 'a scheduled wake is due'
}

/** A task already created for this heartbeat by an earlier, interrupted dispatch. */
export interface CompanyRuntimeTaskView {
  id: string
  status: string
}

export interface CompanyRuntimeAdapterDeps {
  createTask(input: CreateTaskInput): Promise<{ id: string }>
  /** Send the instruction; for a cowork task this starts the Work run. */
  runTask(taskId: string, text: string): Promise<void>
  permissionMode(): PermissionMode
  /** Looks for a task carrying this heartbeat's marker (crash reconciliation). */
  findTaskByMarker?(marker: string): CompanyRuntimeTaskView | undefined
  /** Best-effort cleanup of a task created for a dispatch that then failed. */
  abandonTask?(taskId: string): Promise<void>
}

export function heartbeatTaskMarker(heartbeatId: string): string {
  return `[company-heartbeat:${heartbeatId}]`
}

export function heartbeatTaskTitle(request: HeartbeatDispatchRequest): string {
  const title = `${request.agent.name} · ${request.agent.title}`
  return title.length > 120 ? `${title.slice(0, 117)}...` : title
}

/** The prompt the agent wakes up to. Deterministic, so a reconciled dispatch
 *  can rebuild the same text it would have sent. */
export function heartbeatTaskObjective(request: HeartbeatDispatchRequest): string {
  const ref = request.triggerRef ? ` (ref: ${request.triggerRef})` : ''
  const capabilities =
    request.agent.capabilities.length > 0
      ? request.agent.capabilities.join(', ')
      : 'none labelled'
  return [
    heartbeatTaskMarker(request.heartbeatId),
    '',
    `You are ${request.agent.name}, ${request.agent.title} (role: ${request.agent.role}) in the company control plane.`,
    `Organization: ${request.organizationId}. Heartbeat: ${request.heartbeatId}.`,
    `You were woken because ${TRIGGER_LABEL[request.trigger]}${ref}.`,
    request.detail ? `The control plane adds: ${request.detail}` : 'The control plane left no extra detail.',
    `Capability labels on your role: ${capabilities}. The runtime's permission gates still decide what you may actually do.`,
    '',
    'Do the work this wake is about. When you are done, say plainly what you did and what still needs a human decision.'
  ].join('\n')
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export function createCompanyRuntimeAdapter(deps: CompanyRuntimeAdapterDeps): CompanyRuntimePort {
  return {
    async dispatchHeartbeat(request: HeartbeatDispatchRequest): Promise<HeartbeatDispatchResult> {
      const marker = heartbeatTaskMarker(request.heartbeatId)
      const objective = heartbeatTaskObjective(request)
      let taskId: string | null = null
      let adopted = false
      try {
        const existing = deps.findTaskByMarker?.(marker)
        if (existing) {
          taskId = existing.id
          adopted = true
          // A draft never got its first turn; anything later already has one.
          if (existing.status === 'draft') await deps.runTask(existing.id, objective)
          return { accepted: true, runId: existing.id }
        }
        const task = await deps.createTask({
          title: heartbeatTaskTitle(request),
          objective,
          mode: 'cowork',
          permissionMode: deps.permissionMode()
        })
        taskId = task.id
        await deps.runTask(task.id, objective)
        return { accepted: true, runId: task.id }
      } catch (error) {
        if (taskId && !adopted) {
          try {
            await deps.abandonTask?.(taskId)
          } catch {
            // The refusal is the answer; a task that will not stop is logged by
            // the runtime itself and must not turn into a second failure here.
          }
        }
        return { accepted: false, reason: `The heartbeat could not be started: ${errorMessage(error)}` }
      }
    }
  }
}
