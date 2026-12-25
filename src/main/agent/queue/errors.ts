/**
 * Typed failures for the durable agent task queue.
 *
 * Every rejection is one of these codes, so a caller (the runtime, an IPC
 * handler or a test) can branch on `error.code` instead of matching message
 * text. Messages are for the log; the code is the contract.
 */
export type AgentQueueErrorCode =
  | 'queue/invalid-agent'
  | 'queue/invalid-item'
  | 'queue/invalid-task'
  | 'queue/invalid-artifact'
  | 'queue/invalid-owner'
  | 'queue/invalid-config'
  | 'queue/invalid-state'
  | 'queue/full'
  | 'queue/not-found'
  | 'queue/duplicate'
  | 'queue/not-claimable'
  | 'queue/lease-mismatch'
  | 'queue/terminal'
  | 'queue/same-agent'
  | 'queue/corrupt'
  | 'queue/agent-mismatch'

export class AgentQueueError extends Error {
  readonly code: AgentQueueErrorCode

  constructor(code: AgentQueueErrorCode, message: string) {
    super(message)
    this.name = 'AgentQueueError'
    this.code = code
  }
}
