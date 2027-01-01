import type { AgUiEvent, AgUiIpcIntent } from './types'

/**
 * The transport seam.
 *
 * This slice deliberately ships no transport: no SSE endpoint, no WebSocket
 * server, no MessagePort listener, no port of any kind. The project's
 * no-new-ports invariant means a future transport is a decision made where the
 * runtime is wired, not a side effect of the mapper. What is fixed here is the
 * contract such a transport would implement, so the mapping code above can be
 * built and tested against it today.
 *
 * A transport owns framing and connection lifetime; it never reorders or
 * rewrites events. The mapper owns meaning and ordering.
 */

export type AgUiTransportKind = 'sse' | 'websocket' | 'message-port'

export type AgUiTransportCloseReason = 'client-closed' | 'run-finished' | 'error'

/**
 * One connected client stream. `send` receives events already in causal order,
 * `onCommand` hands raw parsed JSON from the client to the inbound mapper, and
 * `close` ends the stream.
 */
export type AgUiTransport = {
  readonly kind: AgUiTransportKind
  send(events: readonly AgUiEvent[]): Promise<void>
  onCommand(handler: (raw: unknown) => void): () => void
  close(reason?: AgUiTransportCloseReason): Promise<void>
}

/**
 * How a transport adapter executes a mapped intent. `window.selfimpulse` is
 * the only door to the main process, so the adapter is a thin switch over the
 * intent's `method`; the intent already names the exact preload method and
 * IPC channel.
 */
export type AgUiPreloadInvoker = (intent: AgUiIpcIntent) => Promise<unknown>

/** What a bridge instance would need from its host, once one is wired. */
export type AgUiBridgeHost = {
  transport: AgUiTransport
  invoke: AgUiPreloadInvoker
}
