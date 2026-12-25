/**
 * Stateful coordination around the pure device router.
 *
 * The coordinator holds the known machines, their last-seen times and loads,
 * the active leases, and an append-only work journal. It re-verifies the
 * journal chain on every mutation and refuses to route when the chain is
 * broken: a torn journal means a device desynced and work must pause.
 *
 * All time is supplied by the caller, so the same inputs always produce the
 * same state. No process-wide state is kept here.
 */

import { DEVICE_PROFILES, DEVICE_ZONES } from "./defaults.js";
import { deviceDiagnostics, distribute, nextJournalEntry, shouldSteal, verifyJournal } from "./router.js";
import type { DistributeInput, DistributeOutput } from "./router.js";
import { JournalKind } from "./types.js";
import type {
  DeviceDiagnostics,
  DeviceId,
  EpochMs,
  ForbiddenZone,
  JournalEntry,
  JournalKindValue,
  Lease,
  MachineProfile,
  WorkId,
  WorkUnit,
} from "./types.js";
import { err, ok, type DeviceFailure, type Result } from "./selection.js";

export interface DeviceCoordinatorOptions {
  /** Machines beyond the built-in profiles, supplied by the host. */
  readonly extraMachines?: readonly MachineProfile[];
  /** Additional forbidden zones beyond the built-in ones. */
  readonly extraZones?: readonly ForbiddenZone[];
  /** Maximum journal entries retained. */
  readonly journalLimit?: number;
  /** A journal restored from a previous run. */
  readonly initialJournal?: readonly JournalEntry[];
}

interface MachineRuntime {
  readonly profile: MachineProfile;
  lastSeenAt: EpochMs;
  load: number;
}

export function deviceFailure(code: string, message: string): DeviceFailure {
  return { code, message, subsystem: "devices" };
}

/** Stateful device orchestration over the pure router functions. */
export class DeviceCoordinator {
  private readonly machines = new Map<string, MachineRuntime>();
  private readonly zones: readonly ForbiddenZone[];
  private journal: JournalEntry[];
  private leases: Lease[] = [];
  private readonly journalLimit: number;

  constructor(options: DeviceCoordinatorOptions = {}) {
    this.journalLimit = options.journalLimit ?? 5_000;
    this.journal = [...(options.initialJournal ?? [])];
    for (const profile of [...DEVICE_PROFILES, ...(options.extraMachines ?? [])]) {
      if (!this.machines.has(profile.id)) {
        this.machines.set(profile.id, { profile, lastSeenAt: 0, load: 0 });
      }
    }
    this.zones = [...DEVICE_ZONES, ...(options.extraZones ?? [])];
  }

  /** Record a heartbeat from a machine. */
  checkin(deviceId: DeviceId, at: EpochMs, load = 0): boolean {
    const machine = this.machines.get(deviceId);
    if (!machine) return false;
    machine.lastSeenAt = at;
    machine.load = clampLoad(load);
    return true;
  }

  /** Add or replace a machine profile. */
  upsertMachine(profile: MachineProfile, at: EpochMs): void {
    this.machines.set(profile.id, { profile, lastSeenAt: at, load: 0 });
  }

  /**
   * Route a batch of work units. The new leases and the journal entries that
   * justify them are committed together, or neither is.
   */
  distribute(units: readonly WorkUnit[], at: EpochMs): Result<DistributeOutput> {
    const broken = verifyJournal(this.journal);
    if (broken !== null) {
      return err(deviceFailure("devices/conflict", `work journal broken at seq ${broken}; re-sync devices before routing`));
    }
    const input: DistributeInput = {
      now: at,
      units,
      machines: [...this.machines.values()].map((machine) => ({
        profile: machine.profile,
        lastSeenAt: machine.lastSeenAt,
        load: machine.load,
      })),
      leases: [...this.leases],
      zones: this.zones,
      journal: [...this.journal],
    };
    const output = distribute(input);
    this.commit(output, at);
    return ok(output);
  }

  /** Reclaim leases whose holders have gone dark; return the handoff ids. */
  sweepStolen(at: EpochMs): readonly { readonly workId: WorkId; readonly from: DeviceId }[] {
    const stolen: { workId: WorkId; from: DeviceId }[] = [];
    for (const lease of [...this.leases]) {
      if (lease.state !== "held") continue;
      const holder = this.machines.get(lease.holder);
      const lastSeen = holder?.lastSeenAt ?? 0;
      if (shouldSteal(lease, lastSeen, at)) {
        this.leases = this.leases.map((entry) =>
          entry.workId === lease.workId ? { ...entry, state: "stolen" as const } : entry,
        );
        this.appendJournal(lease.holder, lease.workId, JournalKind.Stolen, "absent holder; lease reclaimed", at);
        stolen.push({ workId: lease.workId, from: lease.holder });
      }
    }
    return stolen;
  }

  /** Mark a lease released because the work finished or was cancelled. */
  release(workId: WorkId, at: EpochMs): boolean {
    const lease = this.leases.find((entry) => entry.workId === workId);
    if (!lease) return false;
    this.leases = this.leases.map((entry) =>
      entry.workId === workId ? { ...entry, state: "released" as const } : entry,
    );
    this.appendJournal(lease.holder, workId, JournalKind.Finished, "released", at);
    return true;
  }

  /** Snapshot for dashboards, including journal health. */
  diagnostics(at: EpochMs): DeviceDiagnostics & { readonly chainOk: boolean } {
    const base = deviceDiagnostics({
      now: at,
      machines: [...this.machines.values()].map((machine) => ({
        profile: machine.profile,
        lastSeenAt: machine.lastSeenAt,
      })),
      journal: [...this.journal],
      leases: [...this.leases],
      zones: this.zones,
    });
    return { ...base, chainOk: verifyJournal(this.journal) === null };
  }

  /** Known machines with presence information. */
  machinesList(): readonly {
    readonly id: DeviceId;
    readonly name: string;
    readonly trusted: number;
    readonly lastSeenAt: EpochMs;
    readonly load: number;
  }[] {
    return [...this.machines.values()]
      .map((machine) => ({
        id: machine.profile.id,
        name: machine.profile.name,
        trusted: machine.profile.trusted,
        lastSeenAt: machine.lastSeenAt,
        load: machine.load,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Copy of the lease table. */
  activeLeases(): readonly Lease[] {
    return [...this.leases];
  }

  /** Copy of the journal. */
  journalEntries(): readonly JournalEntry[] {
    return [...this.journal];
  }

  private commit(output: DistributeOutput, at: EpochMs): void {
    this.leases = [
      ...this.leases.filter((lease) => !output.newLeases.some((next) => next.workId === lease.workId)),
      ...output.newLeases,
    ];
    for (const decision of output.decisions) {
      if (decision.chosen) {
        this.appendJournal(decision.chosen, decision.workId, JournalKind.Assigned, decision.rationale, at);
      } else {
        this.appendJournal("", decision.workId, JournalKind.Synced, "unassigned: no capable machine available", at);
      }
    }
    if (this.journal.length > this.journalLimit) {
      this.journal = rechain(this.journal.slice(-this.journalLimit));
    }
  }

  private appendJournal(
    deviceId: DeviceId | "",
    workId: WorkId | null,
    kind: JournalKindValue,
    note: string,
    at: EpochMs,
  ): void {
    const previous = this.journal[this.journal.length - 1] ?? null;
    const entry = nextJournalEntry(previous, (deviceId || "coordinator") as DeviceId, workId, kind, note, at);
    this.journal.push(entry);
  }
}

function clampLoad(load: number): number {
  if (Number.isNaN(load)) return 0;
  return Math.max(0, Math.min(1, load));
}

/** Rebuild hashes for retained entries so a trimmed journal stays verifiable. */
function rechain(entries: readonly JournalEntry[]): JournalEntry[] {
  const out: JournalEntry[] = [];
  let previous: JournalEntry | null = null;
  for (const entry of entries) {
    const rebuilt = nextJournalEntry(previous, entry.deviceId, entry.workId, entry.kind, entry.note, entry.at);
    out.push(rebuilt);
    previous = rebuilt;
  }
  return out;
}
