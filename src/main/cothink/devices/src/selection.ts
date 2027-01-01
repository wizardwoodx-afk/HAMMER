/**
 * Deterministic selection of a desktop backend.
 *
 * A real backend bound by the host wins. When local-first is off and a
 * desktop-capable device is listed, that device owns the real screen and this
 * process rehearses locally. Otherwise the simulated screen runs so work can
 * still be planned without touching hardware. The chosen driver is returned as
 * a small status record a caller can append to its journal.
 */

/** A failure returned by this module. */
export interface DeviceFailure {
  readonly code: string;
  readonly message: string;
  readonly subsystem: "devices";
}

/** Expected-failure result used by selection and the device coordinator. */
export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DeviceFailure };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function err(error: DeviceFailure): Result<never> {
  return { ok: false, error };
}

/** A single captured frame from a backend. */
export interface ScreenSnapshot {
  readonly width: number;
  readonly height: number;
  readonly label: string;
  readonly capturedAt: number;
}

/** The narrow surface selection and probing need from a backend. */
export interface DesktopBackend {
  readonly capabilities: readonly string[];
  readScreen(): Promise<Result<ScreenSnapshot>>;
}

/** A deterministic in-memory screen used for rehearsal. */
export class SimulatedDesktop implements DesktopBackend {
  readonly capabilities: readonly string[] = [
    "screen.read",
    "screen.observe",
    "input.click",
    "input.type",
  ];

  async readScreen(): Promise<Result<ScreenSnapshot>> {
    return ok({ width: 1280, height: 800, label: "simulated", capturedAt: 0 });
  }
}

export type DesktopDriverKind = "host" | "device" | "simulated";

export interface DesktopSelection {
  readonly backend: DesktopBackend;
  readonly kind: DesktopDriverKind;
  readonly label: string;
  readonly reason: string;
}

export interface DesktopSelectionInput {
  /** A real backend supplied by the host, when this machine supports one. */
  readonly hostBackend?: DesktopBackend;
  /** A desktop-capable device id, when one is available. */
  readonly deviceDesktopId?: string;
  /** Local-first setting from configuration. */
  readonly localFirst: boolean;
}

/** Choose the backend per the precedence above. Pure and deterministic. */
export function selectDesktopBackend(input: DesktopSelectionInput): Result<DesktopSelection> {
  if (input.hostBackend) {
    return ok({
      backend: input.hostBackend,
      kind: "host",
      label: "host desktop",
      reason: "host bound a real DesktopBackend on this machine",
    });
  }
  if (!input.localFirst && input.deviceDesktopId) {
    return ok({
      backend: new SimulatedDesktop(),
      kind: "simulated",
      label: "rehearsal sandpit",
      reason: `device ${input.deviceDesktopId} owns the real screen; this process rehearses locally until a device bridge is bound`,
    });
  }
  return ok({
    backend: new SimulatedDesktop(),
    kind: "simulated",
    label: input.localFirst ? "rehearsal sandpit (local-first)" : "rehearsal sandpit",
    reason: "no real backend bound; actions rehearse against the deterministic simulator",
  });
}

/** Cheap capability handshake, run once at boot. */
export async function probeBackend(backend: DesktopBackend): Promise<Result<readonly string[]>> {
  const screen = await backend.readScreen();
  if (!screen.ok) {
    return err(screen.error);
  }
  return ok(backend.capabilities);
}

/**
 * Probe a host backend before trusting it. A failed probe drops the host from
 * the input and the ordinary precedence selects the rehearsal screen instead.
 */
export async function selectWithProbe(
  input: DesktopSelectionInput,
  probe: (backend: DesktopBackend) => Promise<Result<readonly string[]>> = probeBackend,
): Promise<Result<DesktopSelection>> {
  if (!input.hostBackend) {
    return selectDesktopBackend(input);
  }
  const checked = await probe(input.hostBackend);
  if (checked.ok) {
    return selectDesktopBackend(input);
  }
  const fallback = selectDesktopBackend({ ...input, hostBackend: undefined });
  if (!fallback.ok) {
    return fallback;
  }
  return ok({
    ...fallback.value,
    reason: `host backend failed capability probe (${checked.error.message}); ${fallback.value.reason}`,
  });
}

/** A journal-friendly description of the chosen driver. */
export interface DesktopSelectionStatus {
  readonly kind: DesktopDriverKind;
  readonly label: string;
  readonly reason: string;
  readonly real: boolean;
  readonly at: number;
}

export function selectionStatus(selection: DesktopSelection, at: number): DesktopSelectionStatus {
  return {
    kind: selection.kind,
    label: selection.label,
    reason: selection.reason,
    real: selection.kind !== "simulated",
    at,
  };
}
