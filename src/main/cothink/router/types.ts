/**
 * The desktop seam. The gateway protocol used to travel over TCP; in the
 * packaged app it never leaves the process. These types are the whole
 * contract between the renderer's IPC surface and the engine: an envelope in,
 * a stream of events out, no ports, no sockets, no localhost.
 */

export type CothinkEnvelope =
  | { kind: 'user-message'; sessionId: string; text: string }
  | { kind: 'approval'; sessionId: string; decision: 'approve' | 'deny' }
  | { kind: 'tool-result'; sessionId: string; toolCallId: string; result: unknown }

export type CothinkEvent =
  | { kind: 'assistant-text'; sessionId: string; text: string }
  | { kind: 'turn-complete'; sessionId: string }
  | { kind: 'error'; sessionId: string; message: string }

export interface AgentTurnRunner {
  run(input: { sessionId: string; text: string }, emit: (e: CothinkEvent) => void): Promise<void>
}

export interface CothinkRouter {
  dispatch(env: CothinkEnvelope): Promise<void>
  subscribe(listener: (e: CothinkEvent) => void): () => void
}