import { z } from 'zod'
import { IPC } from '@shared/ipc'
import { handleValidated, Schemas } from '../ipcValidate'
import {
  admitTriggerDelivery,
  getTriggerRuntimeStatus,
  initTriggerRuntime,
  reloadTriggerRuntime
} from './runtime'
import type { TriggerDelivery } from './index'

/**
 * The renderer-facing trigger surface.
 *
 * `dispatchEvent` is an admission request, not a run request: it goes through
 * the same manifest, filter, dedupe and cooldown checks as any other delivery,
 * and returns the engine's real answer. No handler reports success it did not
 * get.
 */
const DispatchSchema = z.object({
  triggerId: z.string().min(1).max(200),
  /** Webhook deliveries need signed raw bytes, which only the channel service
   *  holds; the renderer may submit app and connector events. */
  kind: z.enum(['app', 'connector']).default('app'),
  app: z.string().min(1).max(200).optional(),
  connector: z.string().min(1).max(200).optional(),
  event: z.string().min(1).max(200).default('dispatch'),
  payload: z.record(z.string(), z.unknown()).optional()
})

async function ensureInitialized(): Promise<void> {
  if (!getTriggerRuntimeStatus().initialized) await initTriggerRuntime()
}

export function registerTriggerIpc(): void {
  handleValidated(IPC.triggerRuntimeStatus, Schemas.noArg, async () => {
    await ensureInitialized()
    return getTriggerRuntimeStatus()
  })

  handleValidated(IPC.triggerRuntimeReload, Schemas.noArg, async () => {
    await ensureInitialized()
    return reloadTriggerRuntime()
  })

  handleValidated(IPC.triggerRuntimeDispatchEvent, DispatchSchema, async (_event, input) => {
    await ensureInitialized()
    const delivery: TriggerDelivery =
      input.kind === 'connector'
        ? {
            kind: 'connector',
            triggerId: input.triggerId,
            connector: input.connector ?? 'selfimpulse',
            event: input.event,
            payload: input.payload ?? {}
          }
        : {
            kind: 'app',
            triggerId: input.triggerId,
            app: input.app ?? 'selfimpulse',
            event: input.event,
            payload: input.payload ?? {}
          }
    return admitTriggerDelivery(delivery)
  })
}
