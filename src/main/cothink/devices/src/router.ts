/**
 * Device router and distributor.
 *
 * The router scores every machine for every unit of work: capability fit,
 * locality, latency, load, cost, heartbeat, forbidden zones, and lease
 * conflicts. The distributor turns a set of units into per-machine bundles
 * with leases and a verified journal record. All computation is pure.
 */

import { stableHash, type RoutingContext } from "./types.js";
import type { EpochMs } from "./types.js";
import { Capability, CapabilityLevel, heartbeatState, zoneViolation } from "./types.js";
import type {
  CapabilityValue,
  DeviceDiagnostics,
  DeviceId,
  ForbiddenZone,
  Handoff,
  JournalEntry,
  JournalKindValue,
  Lease,
  MachineProfile,
  RouteCandidate,
  RouteDecision,
  WorkId,
  WorkUnit,
} from "./types.js";

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

export function scoreMachine(
  profile: MachineProfile,
  lastSeenAt: EpochMs,
  load: number,
  work: WorkUnit,
  now: EpochMs,
  zones: readonly ForbiddenZone[],
  leases: readonly Lease[],
): RouteCandidate {
  const reasons: string[] = [];
  let score = 0;

  let fit = 0;
  let required = 0;
  for (const [cap, level] of Object.entries(work.requires)) {
    required += 1;
    const machineLevel = profile.capabilities[cap as CapabilityValue] ?? CapabilityLevel.None;
    if (machineLevel >= level) fit += 1;
    else reasons.push(`lacks ${cap} (needs ${level}, has ${machineLevel})`);
  }
  if (required > 0) {
    score += 40 * (fit / required);
    if (fit < required) reasons.push("capability shortfall caps this machine out of the running");
  }

  if (work.localityHint && profile.deviceClass.includes(work.localityHint.split(" ")[0] ?? "")) {
    score += 15;
    reasons.push("the data lives here");
  } else if (work.localityHint && profile.name.toLowerCase().includes(work.localityHint.toLowerCase())) {
    score += 15;
    reasons.push("the data lives here");
  }

  score += (4 - profile.latencyClass) * 5;
  score += Math.max(0, 20 - profile.costProfile * 10);

  const loadPenalty = Math.round(load * 20);
  score -= loadPenalty;
  if (loadPenalty > 10) reasons.push("already busy");

  const state = heartbeatState(lastSeenAt, now);
  if (state === "offline") {
    reasons.push("offline");
    return { deviceId: profile.id, score: 0, reasons };
  }
  if (state === "stale") {
    score = (score * 2) / 3;
    reasons.push("heartbeat stale");
  }

  if ((work.requires.trusted ?? 0) >= 2 && profile.trusted < 2) {
    reasons.push("not trusted enough for this unit of work");
    score = Math.min(score, 10);
  }

  const violation = zoneViolation(zones, profile.id, `${work.title} ${work.detail}`);
  if (violation) {
    reasons.push(`forbidden zone: ${violation.pattern} (${violation.reason})`);
    return { deviceId: profile.id, score: 0, reasons };
  }

  const conflict = leases.find(
    (lease) =>
      lease.workId === work.id && lease.holder !== profile.id && lease.state === "held" && lease.expiresAt > now,
  );
  if (conflict) {
    reasons.push(`lease held by ${conflict.holder} until ${conflict.expiresAt}`);
    return { deviceId: profile.id, score: 0, reasons };
  }

  return { deviceId: profile.id, score: Math.round(score), reasons: reasons.length > 0 ? reasons : ["clean fit"] };
}

/** Rank, exclude, choose, and explain for one unit of work. */
export function routeWork(
  work: WorkUnit,
  ctx: RoutingContext,
  zones: readonly ForbiddenZone[],
): RouteDecision {
  const ranked: RouteCandidate[] = [];
  const excluded: { deviceId: DeviceId; reason: string }[] = [];
  for (const machine of ctx.machines) {
    const candidate = scoreMachine(
      machine.profile,
      machine.lastSeenAt,
      machine.load,
      work,
      ctx.now,
      zones,
      ctx.leases,
    );
    if (candidate.score <= 0) excluded.push({ deviceId: candidate.deviceId, reason: candidate.reasons.join("; ") });
    else ranked.push(candidate);
  }
  ranked.sort((a, b) => b.score - a.score);
  const chosen = ranked[0]?.deviceId ?? null;
  const rationale = chosen
    ? `${chosen} wins at ${ranked[0].score}: ${ranked[0].reasons.join("; ")}`
    : "no machine qualifies; the unit waits for the host to decide";
  return { workId: work.id, chosen, ranked, excluded, rationale };
}

// ---------------------------------------------------------------------------
// Journal
// ---------------------------------------------------------------------------

export function nextJournalEntry(
  previous: JournalEntry | null,
  deviceId: DeviceId,
  workId: WorkId | null,
  kind: JournalKindValue,
  note: string,
  at: EpochMs,
): JournalEntry {
  const seq = (previous?.seq ?? 0) + 1;
  const chainInput = `${seq}|${at}|${deviceId}|${workId ?? "-"}|${kind}|${note}|${previous?.hash ?? "genesis"}`;
  return { seq, at, deviceId, workId, kind, note, hash: `j${stableHash(chainInput)}` };
}

/** Verify the hash chain; return the first broken sequence number, or null. */
export function verifyJournal(entries: readonly JournalEntry[]): number | null {
  let previous: JournalEntry | null = null;
  for (const entry of entries) {
    const rebuilt = nextJournalEntry(previous, entry.deviceId, entry.workId, entry.kind, entry.note, entry.at);
    if (rebuilt.hash !== entry.hash || rebuilt.seq !== entry.seq) return entry.seq;
    previous = entry;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Leases and handoffs
// ---------------------------------------------------------------------------

export function shouldSteal(lease: Lease, holderLastSeenAt: EpochMs, now: EpochMs): boolean {
  if (lease.state !== "held") return false;
  if (lease.expiresAt > now) return false;
  const holderState = heartbeatState(holderLastSeenAt, now);
  return holderState !== "online" || now - lease.expiresAt > 5 * 60_000;
}

export function handoffFor(work: WorkUnit, lease: Lease, to: DeviceId, now: EpochMs): Handoff {
  return {
    workId: work.id,
    from: lease.holder,
    to,
    at: now,
    transferred: ["work state", "journal suffix"],
    reverified: ["prerequisites", "forbidden zones on the new machine"],
    reason: "the lease expired with the holder dark; the work moves, the record stays",
  };
}

// ---------------------------------------------------------------------------
// Distributor
// ---------------------------------------------------------------------------

export interface DistributeInput {
  readonly now: EpochMs;
  readonly units: readonly WorkUnit[];
  readonly machines: readonly { readonly profile: MachineProfile; readonly lastSeenAt: EpochMs; readonly load: number }[];
  readonly leases: readonly Lease[];
  readonly zones: readonly ForbiddenZone[];
  readonly journal: readonly JournalEntry[];
}

export interface WorkBundle {
  readonly deviceId: DeviceId;
  readonly units: readonly WorkUnit[];
  readonly notes: readonly string[];
}

export interface DistributeOutput {
  readonly bundles: readonly WorkBundle[];
  readonly decisions: readonly RouteDecision[];
  readonly newLeases: readonly Lease[];
  readonly newJournal: readonly JournalEntry[];
  readonly unassigned: readonly WorkUnit[];
}

export function distribute(input: DistributeInput): DistributeOutput {
  const decisions: RouteDecision[] = [];
  const newLeases: Lease[] = [];
  const unassigned: WorkUnit[] = [];
  const byMachine = new Map<DeviceId, { units: WorkUnit[]; notes: string[] }>();
  let journal: JournalEntry[] = [...input.journal];

  for (const unit of input.units) {
    const decision = routeWork(
      unit,
      { now: input.now, machines: input.machines, leases: [...input.leases, ...newLeases] },
      input.zones,
    );
    decisions.push(decision);
    if (!decision.chosen) {
      unassigned.push(unit);
      journal = [
        ...journal,
        nextJournalEntry(
          journal.at(-1) ?? null,
          "coordinator",
          unit.id,
          "failed",
          "no machine qualified",
          input.now,
        ),
      ];
      continue;
    }
    const bundle = byMachine.get(decision.chosen) ?? { units: [], notes: [] };
    bundle.units.push(unit);
    bundle.notes.push(decision.rationale);
    byMachine.set(decision.chosen, bundle);
    newLeases.push({
      workId: unit.id,
      holder: decision.chosen,
      since: input.now,
      expiresAt: input.now + unit.leaseMinutes * 60_000,
      state: "held",
    });
    journal = [
      ...journal,
      nextJournalEntry(journal.at(-1) ?? null, decision.chosen, unit.id, "assigned", decision.rationale, input.now),
    ];
  }

  return {
    bundles: [...byMachine.entries()].map(([deviceId, bundle]) => ({
      deviceId,
      units: bundle.units,
      notes: bundle.notes,
    })),
    decisions,
    newLeases,
    newJournal: journal.slice(input.journal.length),
    unassigned,
  };
}

export function deviceDiagnostics(input: {
  now: EpochMs;
  machines: readonly { profile: MachineProfile; lastSeenAt: EpochMs }[];
  journal: readonly JournalEntry[];
  leases: readonly Lease[];
  zones: readonly ForbiddenZone[];
}): DeviceDiagnostics {
  let online = 0;
  let stale = 0;
  let offline = 0;
  for (const machine of input.machines) {
    const state = heartbeatState(machine.lastSeenAt, input.now);
    if (state === "online") online += 1;
    else if (state === "stale") stale += 1;
    else offline += 1;
  }
  return {
    machines: input.machines.length,
    online,
    stale,
    offline,
    journalEntries: input.journal.length,
    activeLeases: input.leases.filter((lease) => lease.state === "held").length,
    zones: input.zones.length,
  };
}
