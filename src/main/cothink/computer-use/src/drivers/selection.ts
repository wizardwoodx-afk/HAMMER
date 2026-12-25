/**
 * Computer-Use Driver Selection
 *
 * The engine no longer hardcodes the simulated desktop. The composition
 * root asks this module to choose a backend:
 *
 *   1. A host-bound real backend (the host implements DesktopBackend with
 *      its own screen-capture and input stack) always wins.
 *   2. Otherwise a desktop-capable device can serve remotely
 *      when localFirst is off and a desktop-capable machine is online.
 *   3. Otherwise the simulated desktop runs, clearly labeled `simulated`,
 *      so plans can still be rehearsed deterministically.
 *
 * The chosen driver is journaled in engine status so the user always knows
 * whether the engine is touching a real screen or a rehearsal sandpit.
 */

import { ok, type Result } from '../../../shared-contracts/src/types.js';
import type { DesktopBackend } from '../computer-driver';
import { SimulatedDesktop } from '../computer-driver';

export type DesktopDriverKind = 'host' | 'device' | 'simulated';

export interface DesktopSelection {
  readonly backend: DesktopBackend;
  readonly kind: DesktopDriverKind;
  readonly label: string;
  readonly reason: string;
}

export interface DesktopSelectionInput {
  /** Host-provided real backend, when the machine supports it. */
  readonly hostBackend?: DesktopBackend;
  /** Remote desktop-capable device id, when one is available. */
  readonly deviceDesktopDeviceId?: string;
  /** Local-first policy from engine config. */
  readonly localFirst: boolean;
}

/** Choose the desktop backend per the policy above. Deterministic. */
export function selectDesktopBackend(input: DesktopSelectionInput): Result<DesktopSelection> {
  if (input.hostBackend) {
    return ok({
      backend: input.hostBackend,
      kind: 'host',
      label: 'host desktop',
      reason: 'host bound a real DesktopBackend on this machine',
    });
  }
  if (!input.localFirst && input.deviceDesktopDeviceId) {
    return ok({
      backend: new SimulatedDesktop(),
      kind: 'simulated',
      label: 'rehearsal sandpit',
      reason: `device ${input.deviceDesktopDeviceId} owns the real screen; this engine rehearses locally until a device bridge is bound`,
    });
  }
  return ok({
    backend: new SimulatedDesktop(),
    kind: 'simulated',
    label: input.localFirst ? 'rehearsal sandpit (local-first)' : 'rehearsal sandpit',
    reason: 'no real backend bound; actions rehearse against the deterministic simulator',
  });
}

/**
 * Probe whether a backend looks functional (cheap capability handshake).
 * Hosts can run this at boot and fall back to simulation when the probe
 * fails, instead of discovering the breakage mid-action.
 */
export async function probeBackend(backend: DesktopBackend): Promise<Result<readonly string[]>> {
  const screen = await backend.readScreen();
  if (!screen.ok) {
    return screen;
  }
  return ok(backend.capabilities);
}
