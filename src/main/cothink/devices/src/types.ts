/**
 * Vocabulary for cross-device orchestration.
 *
 * One account, several machines. The router decides which machine runs each
 * unit of work based on capability, locality, latency, load, cost, heartbeat,
 * forbidden zones, and leases. Everything here is pure data and helpers.
 */

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

export type DeviceId = string;
export type WorkId = string;
export type JournalSeq = number;

/** Stable, simple string hash used for the journal chain. */
export function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** What a machine can do, and how well. */
export const Capability = {
  Compute: "compute",
  Storage: "storage",
  Screen: "screen",
  Input: "input",
  Network: "network",
  Trusted: "trusted",
} as const;
export type CapabilityValue = (typeof Capability)[keyof typeof Capability];

export const CapabilityLevel = {
  None: 0,
  Minimal: 1,
  Adequate: 2,
  Strong: 3,
} as const;
export type CapabilityLevelValue = (typeof CapabilityLevel)[keyof typeof CapabilityLevel];

export const MachineState = {
  Online: "online",
  Stale: "stale",
  Offline: "offline",
} as const;
export type MachineStateValue = (typeof MachineState)[keyof typeof MachineState];

/** One registered machine. */
export interface MachineProfile {
  readonly id: DeviceId;
  readonly name: string;
  readonly deviceClass: string;
  readonly trusted: CapabilityLevelValue;
  readonly capabilities: Readonly<Record<CapabilityValue, CapabilityLevelValue>>;
  /** Cost multiplier: 0.5 cheap to 2 expensive. */
  readonly costProfile: number;
  /** Latency class: 1 fastest, 3 slowest. */
  readonly latencyClass: 1 | 2 | 3;
  readonly availability: readonly { readonly startHour: number; readonly endHour: number }[];
  readonly syncCadenceMin: number;
  readonly forbiddenDefaults: readonly {
    readonly pattern: string;
    readonly scope: "paths" | "apps" | "sites" | "actions";
    readonly reason: string;
  }[];
  readonly description: string;
}

/** A heartbeat observation for a machine. */
export interface DeviceHeartbeat {
  readonly deviceId: DeviceId;
  readonly at: EpochMs;
  readonly load: number;
}

export function heartbeatState(lastSeenAt: EpochMs, now: EpochMs): MachineStateValue {
  const age = now - lastSeenAt;
  if (age <= 5 * 60_000) return "online";
  if (age <= 30 * 60_000) return "stale";
  return "offline";
}

// ---------------------------------------------------------------------------
// Units of work and routing
// ---------------------------------------------------------------------------

export interface WorkUnit {
  readonly id: WorkId;
  readonly title: string;
  readonly detail: string;
  readonly requires: Readonly<Record<CapabilityValue, CapabilityLevelValue>>;
  readonly localityHint: string;
  readonly spoonCost: number;
  readonly leaseMinutes: number;
  readonly tags: readonly string[];
}

export interface RouteCandidate {
  readonly deviceId: DeviceId;
  readonly score: number;
  readonly reasons: readonly string[];
}

export interface RouteDecision {
  readonly workId: WorkId;
  readonly chosen: DeviceId | null;
  readonly ranked: readonly RouteCandidate[];
  readonly excluded: readonly { readonly deviceId: DeviceId; readonly reason: string }[];
  readonly rationale: string;
}

export interface RoutingContext {
  readonly now: EpochMs;
  readonly machines: readonly { readonly profile: MachineProfile; readonly lastSeenAt: EpochMs; readonly load: number }[];
  readonly leases: readonly Lease[];
}

// ---------------------------------------------------------------------------
// Forbidden zones
// ---------------------------------------------------------------------------

export interface ForbiddenZone {
  readonly deviceId: DeviceId;
  readonly pattern: string;
  readonly scope: "paths" | "apps" | "sites" | "actions";
  readonly reason: string;
}

export function zoneViolation(
  zones: readonly ForbiddenZone[],
  deviceId: DeviceId,
  target: string,
): ForbiddenZone | null {
  const lowered = target.toLowerCase();
  for (const zone of zones) {
    if (zone.deviceId !== deviceId) continue;
    if (lowered.includes(zone.pattern.toLowerCase())) return zone;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Journal
// ---------------------------------------------------------------------------

export const JournalKind = {
  Assigned: "assigned",
  Started: "started",
  Finished: "finished",
  Failed: "failed",
  Stolen: "stolen",
  Synced: "synced",
} as const;
export type JournalKindValue = (typeof JournalKind)[keyof typeof JournalKind];

/** One entry in the append-only journal. Its hash chains to the previous one. */
export interface JournalEntry {
  readonly seq: JournalSeq;
  readonly at: EpochMs;
  readonly deviceId: DeviceId;
  readonly workId: WorkId | null;
  readonly kind: JournalKindValue;
  readonly note: string;
  readonly hash: string;
}

// ---------------------------------------------------------------------------
// Leases and handoffs
// ---------------------------------------------------------------------------

export const LeaseState = {
  Held: "held",
  Expired: "expired",
  Stolen: "stolen",
  Released: "released",
} as const;
export type LeaseStateValue = (typeof LeaseState)[keyof typeof LeaseState];

export interface Lease {
  readonly workId: WorkId;
  readonly holder: DeviceId;
  readonly since: EpochMs;
  readonly expiresAt: EpochMs;
  readonly state: LeaseStateValue;
}

export interface Handoff {
  readonly workId: WorkId;
  readonly from: DeviceId;
  readonly to: DeviceId;
  readonly at: EpochMs;
  readonly transferred: readonly string[];
  readonly reverified: readonly string[];
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

export interface DeviceDiagnostics {
  readonly machines: number;
  readonly online: number;
  readonly stale: number;
  readonly offline: number;
  readonly journalEntries: number;
  readonly activeLeases: number;
  readonly zones: number;
}
