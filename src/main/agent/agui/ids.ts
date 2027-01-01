import type { StepRecord } from '@shared/types'
import type { AgUiRunId, AgUiThreadId } from './types'

/**
 * Stable ids for the bridge.
 *
 * Every id is a pure function of an id our own models already hold, so the
 * same task event maps to the same AG-UI ids on every replay: a client can
 * de-duplicate a re-sent stream, and a test can assert the correlation.
 */

const THREAD_PREFIX = 'task:'
const RUN_PREFIX = 'run:'
const REASONING_PREFIX = 'reasoning:'
const TOOL_RESULT_PREFIX = 'tool-result:'
const APPROVAL_PREFIX = 'approval:'

export function threadIdForTask(taskId: string): AgUiThreadId {
  return `${THREAD_PREFIX}${taskId}` as AgUiThreadId
}

/**
 * Generation 1 is the bare `run:<taskId>`; a resumed run adds its generation,
 * so the first run of a task keeps the readable id and later ones stay distinct.
 */
export function runIdForTask(taskId: string, generation: number): AgUiRunId {
  const n = Math.max(1, Math.trunc(generation))
  return (n === 1 ? `${RUN_PREFIX}${taskId}` : `${RUN_PREFIX}${taskId}:${n}`) as AgUiRunId
}

/** The task a thread id names. The prefix is ours; a bare id is taken as-is. */
export function taskIdFromThreadId(threadId: string): string | null {
  const id = threadId.startsWith(THREAD_PREFIX) ? threadId.slice(THREAD_PREFIX.length) : threadId
  return id.length > 0 ? id : null
}

/** Reasoning streams get their own AG-UI message id, never the answer's. */
export function reasoningMessageIdFor(messageId: string): string {
  return `${REASONING_PREFIX}${messageId}`
}

/** A tool call is the step's own call id when the runtime recorded one. */
export function toolCallIdFor(step: Pick<StepRecord, 'id' | 'callId'>): string {
  return step.callId ?? `tool:${step.id}`
}

export function toolResultMessageIdFor(toolCallId: string): string {
  return `${TOOL_RESULT_PREFIX}${toolCallId}`
}

/** The AG-UI interrupt id for one approval request. */
export function approvalInterruptIdFor(approvalId: string): string {
  return `${APPROVAL_PREFIX}${approvalId}`
}

/** The approval id an interrupt names, or null when it is not ours. */
export function approvalIdFromInterruptId(interruptId: string): string | null {
  if (!interruptId.startsWith(APPROVAL_PREFIX)) return null
  const id = interruptId.slice(APPROVAL_PREFIX.length)
  return id.length > 0 ? id : null
}
