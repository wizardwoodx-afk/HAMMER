import { IPC } from '@shared/ipc'
import type { ApprovalDecision } from '@shared/types'
import { formatA2uiActionText } from './a2ui'
import { approvalIdFromInterruptId, taskIdFromThreadId } from './ids'
import { AGUI_LIMITS } from './limits'
import { AgUiStatePatchSchema, parseAgUiCommand } from './schemas'
import { truncate } from './sanitize'
import type {
  AgUiBridgeError,
  AgUiClientCommand,
  AgUiCommandMapping,
  AgUiIpcIntent,
  AgUiPreloadMethod,
  AgUiRunAgentInput,
  AgUiStatePatch
} from './types'

/**
 * Inbound mapping: an AG-UI-style command from a client onto the preload
 * methods this app already has. Nothing here calls IPC itself; it returns a
 * typed intent the transport adapter executes against `window.selfimpulse`.
 *
 * Every command is parsed first, so an unknown type, a malformed body or an
 * oversized envelope is refused with a typed error instead of reaching main.
 */

export function mapAgUiCommand(raw: unknown): AgUiCommandMapping {
  const parsed = parseAgUiCommand(raw)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  return toPreloadIntents(parsed.command)
}

export function toPreloadIntents(command: AgUiClientCommand): AgUiCommandMapping {
  switch (command.type) {
    case 'RUN_INPUT':
      return runInputIntents(command.input)
    case 'SEND_MESSAGE':
      return one(sendMessageIntent(command.taskId, command.text))
    case 'STEER':
      return one(intent('steerTask', IPC.taskSteer, [{ taskId: command.taskId, text: command.text }]))
    case 'A2UI_ACTION':
      return one(sendMessageIntent(command.taskId, formatA2uiActionText(command.action)))
    case 'RESOLVE_APPROVAL':
      return approvalIntent(command.approvalId, command.approved, command.always, command.answer)
    case 'RESOLVE_INTERRUPT':
      return interruptIntent(command.interruptId, command.status, command.payload)
    case 'CANCEL':
      return one(intent('stopTask', IPC.taskStop, [command.taskId]))
    case 'RESUME':
      return one(intent('resumeTask', IPC.taskResume, [command.taskId]))
    case 'RETRY':
      return one(intent('retryTask', IPC.taskRetry, [command.taskId]))
    case 'SET_STATE': {
      if (Object.keys(command.patch).length === 0) {
        return refuse('agui/invalid-command', 'The state patch is empty.')
      }
      return one(updateTaskIntent(command.taskId, command.patch))
    }
  }
}

/* ── the AG-UI run request ─────────────────────────────────────────────────── */

/**
 * One RunAgentInput can carry three things this app can act on: resumes for
 * pending approvals, a task-state patch, and the newest user message. They are
 * forwarded in that order - answer what is blocking, adjust the task, then hand
 * over the new turn - and anything else in the envelope is left for the
 * protocol's own extensions.
 */
function runInputIntents(input: AgUiRunAgentInput): AgUiCommandMapping {
  const taskId = taskIdFromThreadId(input.threadId)
  if (!taskId) return refuse('agui/invalid-command', 'The thread id names no task.')
  const intents: AgUiIpcIntent[] = []

  for (const entry of input.resume ?? []) {
    const mapped = interruptIntent(entry.interruptId, entry.status, entry.payload)
    if (!mapped.ok) return mapped
    intents.push(...mapped.intents)
  }

  if (input.state && Object.keys(input.state).length > 0) {
    const patch = AgUiStatePatchSchema.safeParse(input.state)
    if (!patch.success) {
      return refuse(
        'agui/invalid-command',
        'The run input state carries an invalid task field.',
        patch.error.issues.slice(0, 20).map((issue) => ({
          path: issue.path.map(String).join('.'),
          message: truncate(issue.message, 200)
        }))
      )
    }
    if (Object.keys(patch.data).length > 0) {
      intents.push(updateTaskIntent(taskId, patch.data))
    }
  }

  const lastUser = [...(input.messages ?? [])].reverse().find((message) => message.role === 'user')
  if (lastUser) {
    if (lastUser.content.trim().length === 0) {
      return refuse('agui/invalid-command', 'The user message is empty.')
    }
    intents.push(sendMessageIntent(taskId, lastUser.content))
  }

  if (intents.length === 0) {
    return refuse(
      'agui/unsupported-command',
      'The run input carried nothing this bridge can forward.'
    )
  }
  return { ok: true, intents }
}

/* ── approvals and interrupts ─────────────────────────────────────────────── */

function approvalIntent(
  approvalId: string,
  approved: boolean,
  always: boolean | undefined,
  answer: string | undefined
): AgUiCommandMapping {
  if (answer !== undefined && !approved) {
    return refuse('agui/invalid-command', 'An answer can only be sent with approved: true.')
  }
  const decision: ApprovalDecision = {
    id: approvalId,
    approved: answer !== undefined ? true : approved,
    ...(always ? { always: true } : {}),
    ...(answer !== undefined
      ? { answer: truncate(answer, AGUI_LIMITS.maxCommandTextChars) }
      : {})
  }
  return one(intent('respondApproval', IPC.approvalRespond, [decision]))
}

function interruptIntent(
  interruptId: string,
  status: 'resolved' | 'cancelled',
  payload: unknown
): AgUiCommandMapping {
  const approvalId = approvalIdFromInterruptId(interruptId)
  if (!approvalId) {
    return refuse('agui/unknown-interrupt', 'The interrupt is not one this bridge raised.')
  }
  if (status === 'cancelled') {
    return one(intent('respondApproval', IPC.approvalRespond, [{ id: approvalId, approved: false }]))
  }
  if (payload === undefined || payload === null) {
    return refuse('agui/invalid-command', 'A resolved interrupt needs a payload.')
  }
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    return refuse('agui/invalid-command', 'A resolved interrupt payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.answer === 'string' && record.answer.length > 0) {
    return approvalIntent(approvalId, true, undefined, record.answer)
  }
  if (typeof record.approved === 'boolean') {
    return approvalIntent(
      approvalId,
      record.approved,
      record.always === true ? true : undefined,
      undefined
    )
  }
  return refuse(
    'agui/invalid-command',
    'The interrupt payload must carry approved: boolean or answer: string.'
  )
}

/* ── intent constructors ──────────────────────────────────────────────────── */

function intent(method: AgUiPreloadMethod, ipcChannel: string, args: unknown[]): AgUiIpcIntent {
  return { method, ipcChannel, args }
}

function sendMessageIntent(taskId: string, text: string): AgUiIpcIntent {
  return intent('sendMessage', IPC.taskSend, [
    { taskId, text: truncate(text, AGUI_LIMITS.maxCommandTextChars) }
  ])
}

function updateTaskIntent(taskId: string, patch: AgUiStatePatch): AgUiIpcIntent {
  return intent('updateTask', IPC.taskUpdate, [{ taskId, ...patch }])
}

function one(intentValue: AgUiIpcIntent): AgUiCommandMapping {
  return { ok: true, intents: [intentValue] }
}

function refuse(
  code: AgUiBridgeError['code'],
  message: string,
  issues?: AgUiBridgeError['issues']
): AgUiCommandMapping {
  return { ok: false, error: { code, message, ...(issues ? { issues } : {}) } }
}
