import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { z } from 'zod'
import { IPC } from '@shared/ipc'
import { AUDIT_IPC } from '@shared/audit'
import { COTHINK_IPC } from '@shared/cothink'
import { MISSIONS_IPC, NOMOS_IPC, SPHRAGIS_IPC } from '@shared/enterprise'
import { COWORK_CONTROL_IPC } from '@shared/coworkControl'
import { GOVERNANCE_IPC } from '@shared/governance'
import { RSIRALS_IPC } from '@shared/rsirals'
import { SELFIMPULSE_ENTERPRISE_IPC } from '@shared/selfimpulseCowork/ipc'
import { assertTrustedMainFrame } from './ipcTrust'
import { isArgsValidated, validateIpc } from './ipcValidate'
import { IPC_ARG_SCHEMAS, SELF_VALIDATED_CHANNELS } from './ipcArgSchemas'

/**
 * The IPC boundary, enforced once at registration instead of per handler.
 *
 * Two rules carried by every channel, because 116 registrations across `ipc.ts`,
 * `audit`, `backend` and the enterprise stacks each used to decide for itself
 * whether to check the sender and whether the channel was ever declared:
 *
 * 1. a channel must exist in the shared catalog, so a door cannot be opened on a
 *    name the renderer was never given;
 * 2. the sender must be the app's own main frame, because a preload-exposed API
 *    is reachable from any frame inside the renderer, and only one window in this
 *    app loads a preload at all.
 *
 * The frame check runs BEFORE the handler body, which is where the ordering trap
 * in ledger row 48 put it: a rogue frame must be refused before its payload is
 * parsed by anything. Validation of the arguments themselves stays per channel
 * (`handleValidated`, `handleValidatedArgs`) because only the handler knows the
 * shape it expects.
 */
/**
 * The declared surface, as a union of every catalog the app actually ships.
 *
 * A single-object allowlist is not a boundary: the nine groups below are spread
 * across `shared/`, and reading only `IPC` would either reject the audit, Nomos,
 * Sphragis, Missions, governance, RSIRALS and enterprise doors as undeclared — or, if
 * it were never wired up, quietly imply that one catalog covers them all.
 */
const CATALOGS = [
  IPC,
  AUDIT_IPC,
  NOMOS_IPC,
  SPHRAGIS_IPC,
  MISSIONS_IPC,
  COWORK_CONTROL_IPC,
  GOVERNANCE_IPC,
  RSIRALS_IPC,
  SELFIMPULSE_ENTERPRISE_IPC,
  COTHINK_IPC
] as const

const DECLARED_CHANNELS: ReadonlySet<string> = new Set<string>(
  CATALOGS.flatMap((catalog) => Object.values(catalog) as string[])
)

/** Exposed for the guard test, so the surface it protects is measurable. */
export function declaredIpcChannels(): ReadonlySet<string> {
  return DECLARED_CHANNELS
}

type IpcListener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

let installed = false

/** Test seam: whether the chokepoint has already taken over `ipcMain.handle`. */
export function ipcBoundaryInstalled(): boolean {
  return installed
}

export function installIpcBoundary(): void {
  if (installed) return
  installed = true

  const register = ipcMain.handle.bind(ipcMain) as (
    channel: string,
    listener: IpcListener
  ) => typeof ipcMain

  ipcMain.handle = ((channel: string, listener: IpcListener) => {
    if (typeof channel !== 'string' || !DECLARED_CHANNELS.has(channel)) {
      throw new Error(
        `IPC boundary: "${String(channel)}" is not declared in the shared catalog. ` +
          `Add it to src/shared/ipc.ts or use the channel the renderer already calls.`
      )
    }
    if (typeof listener !== 'function') {
      throw new Error(`IPC boundary: channel "${channel}" was registered without a handler.`)
    }
    // Does this registrant read arguments it did not parse itself? Decided once,
    // at registration, so an unaccounted surface fails the boot rather than the
    // first user to hit that path.
    //
    // Stated limitation: `listener.length` cannot see a rest-parameter listener,
    // `(event, ...args)`, so a reader written that way would slip past THIS
    // check. `ipcBoundarySurface.test.ts` closes it statically — every raw
    // rest-argument registrant must be one of the two reviewed wrappers.
    const schemas = IPC_ARG_SCHEMAS[channel]
    if (!isArgsValidated(listener) && listener.length > 1 && !schemas && !SELF_VALIDATED_CHANNELS.has(channel)) {
      throw new Error(
        `IPC boundary: "${channel}" reads ${listener.length - 1} argument(s) but has no entry in ` +
          `ipcArgSchemas.ts and is not listed as self-validated. Add the schema, or list the ` +
          `channel with the reason its body parses.`
      )
    }
    const guarded = (event: IpcMainInvokeEvent, ...args: unknown[]): unknown => {
      // Trust the frame first: a rogue sender must not have its payload parsed
      // by anything, which is the ordering the ledger records as row 48.
      assertTrustedMainFrame(event)
      if (schemas && !isArgsValidated(listener)) {
        // Validated whether or not the registrant declared the arguments
        // positionally, so a rest-parameter listener cannot dodge the schema.
        const count = Math.max(args.length, schemas.length)
        for (let index = 0; index < count; index += 1) {
          // Assign the parsed value back: Zod strips unknown keys, applies
          // defaults and transforms, and a handler that reads `service` when
          // only `website` was declared must not see the raw payload.
          args[index] = validateIpc(schemas[index] as z.ZodType, args[index], `${channel} argument ${index + 1}`)
        }
      }
      return listener(event, ...args)
    }
    return register(channel, guarded as IpcListener)
  }) as typeof ipcMain.handle
}
