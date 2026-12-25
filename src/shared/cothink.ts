/**
 * Home mode IPC surface — the personal-agent mode of SelfImpulse.
 *
 * SelfImpulse ships two modes (see `modes.ts`): Home (personal) and
 * Work (enterprise). This catalog declares the channels the Home
 * engine's surfaces talk over. The engine itself runs in-process in the
 * main (`src/main/cothinkService/service.ts`); the renderer only ever sees
 * the typed preload bridge below, exactly like the standalone Home
 * desktop app's contract — no raw ipcRenderer, every payload schema-checked.
 *
 * Channel naming: the Work mode already owns the `cowork:*` namespace
 * (`shared/ipc.ts`), so the personal mode uses `cothink:*`.
 */

import type { IpcChannel, IpcRequestOf, IpcResponseOf, PushedEvent } from '@co-think/contracts'

export const COTHINK_IPC = {
  /** The single validated door: `{ channel, payload }` dispatched by the engine service. */
  invoke: 'cothink:invoke',
  /** Sync handshake, answered before the renderer's first line runs, so a version mismatch can be refused up front. */
  appInfo: 'cothink:app-info',
  /** Main -> renderer push (run events, invalidation notices). */
  event: 'cothink:event',
  /** One validated door for the systems, keyed by a strict operation union. */
  systems: 'cothink:systems'
} as const

export type CothinkIpcChannelName = (typeof COTHINK_IPC)[keyof typeof COTHINK_IPC]

/** Bumped whenever the invoke contract changes shape; the preload refuses to bridge a mismatch. */
export const COTHINK_API_VERSION = 1

/** What the sync handshake answers. */
export interface CothinkApiHandshake {
  apiVersion: number
}

/** The one shape the `cothink:invoke` door accepts at SelfImpulse's boundary. */
export interface CothinkInvokeRequest {
  channel: string
  payload: unknown
}

/** The generic invoke the Home surfaces call, mirroring the Home contract's `IpcInvoke`. */
export type CothinkInvoke = <C extends IpcChannel>(
  channel: C,
  payload: IpcRequestOf<C>
) => Promise<IpcResponseOf<C>>

/** The exact surface `window.selfimpulse.cothink` exposes. */
export interface CothinkPreloadApi {
  readonly invoke: CothinkInvoke
  readonly onPushedEvent: (handler: (event: PushedEvent) => void) => () => void
  readonly apiVersion: CothinkApiHandshake
}

/** The degraded bridge exposed when the preload's handshake fails its version pin. */
export const COTHINK_UNSUPPORTED_BRIDGE: CothinkPreloadApi = {
  invoke: (async () => ({
    ok: false,
    error: {
      code: 'common/unsupported-version',
      message: 'Home bridge version mismatch. Restart the app.',
      retryable: false
    }
  })) as CothinkInvoke,
  onPushedEvent: () => () => undefined,
  apiVersion: { apiVersion: -1 }
}

/* -------------------------------------------------------------------------- *
 * Systems door
 *
 * This is the contract in one place: the channel constant above, the strict
 * request union, and the bounded response union. Both the IPC validator and
 * the main-process dispatcher read these schemas, so they cannot drift apart.
 * Every field is bounded; renderer-supplied time is never accepted (the
 * runtime's injected clock supplies timestamps), and no result carries a
 * statement, title, path, payload or key handle from the engines.
 * -------------------------------------------------------------------------- */

import type { z } from 'zod'
import type { CothinkSystemsRequestSchema, CothinkSystemsResponseSchema } from './cothinkSchemas'

export type CothinkSystemsRequest = z.infer<typeof CothinkSystemsRequestSchema>
export type CothinkSystemsOperation = CothinkSystemsRequest['op']
export type CothinkSystemsResponse = z.infer<typeof CothinkSystemsResponseSchema>
export type CothinkSystemsSuccess = Extract<CothinkSystemsResponse, { ok: true }>
export type CothinkSystemsFailure = Extract<CothinkSystemsResponse, { ok: false }>
