/**
 * The live AG-UI mirror of the task-event stream.
 *
 * The mapper (`outbound.ts`) is pure; this holds the per-run state it needs and
 * fans the mapped envelopes out to in-process subscribers. It opens no port and
 * owns no transport: a future SSE/WebSocket/MessagePort transport attaches to
 * `subscribeAgUiEvents`, and nothing else has to change.
 *
 * Every call is defensive by design: a failure in the mirror must never break
 * the task-event broadcast that the renderer depends on.
 */
import type { ApprovalRequest, TaskEvent } from '@shared/types'
import type { AgUiEvent, AgUiStreamState } from './types'
import { initialAgUiStreamState, toAgUiEvents } from './outbound'

/** Bounded so a long-running session cannot grow without limit. */
const MAX_BUFFERED_EVENTS = 500

const states = new Map<string, AgUiStreamState>()
const buffer: AgUiEvent[] = []
const listeners = new Set<(event: AgUiEvent) => void>()

function taskIdOf(input: TaskEvent | ApprovalRequest): string {
  /* TaskEvent is discriminated by `type`; ApprovalRequest is not a member of
     that union, so this check is what lets the compiler narrow. */
  if ('type' in input) {
    if ('taskId' in input && typeof input.taskId === 'string' && input.taskId) {
      return input.taskId
    }
    if (input.type === 'task') return input.task.id
    if (input.type === 'subagent') return input.run.taskId
    return 'unscoped'
  }
  return typeof input.taskId === 'string' && input.taskId ? input.taskId : 'unscoped'
}

/** Map one event and hand the envelopes to every subscriber. Returns what was
 *  emitted so a caller (or a test) can assert on it. */
export function publishAgUiEvent(input: TaskEvent | ApprovalRequest): AgUiEvent[] {
  const taskId = taskIdOf(input)
  const state = states.get(taskId) ?? initialAgUiStreamState()
  const mapped = toAgUiEvents(input, state)
  states.set(taskId, mapped.state)

  for (const event of mapped.events) {
    buffer.push(event)
    if (buffer.length > MAX_BUFFERED_EVENTS) buffer.shift()
    for (const listener of listeners) {
      try {
        listener(event)
      } catch {
        // One bad subscriber must not stop the mirror.
      }
    }
  }
  return mapped.events
}

/** Subscribe to mapped envelopes. Returns the unsubscribe function. */
export function subscribeAgUiEvents(listener: (event: AgUiEvent) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The most recent envelopes, oldest first. */
export function recentAgUiEvents(limit = 50): AgUiEvent[] {
  if (limit <= 0) return []
  return buffer.slice(Math.max(0, buffer.length - limit))
}

/** Test seam: forget every run's state and buffered envelope. */
export function resetAgUiLiveState(): void {
  states.clear()
  buffer.length = 0
  listeners.clear()
}
