/**
 * Small representative defaults for the device layer.
 *
 * Three machine profiles cover the common shapes (laptop, server, phone)
 * and two routing policies show how candidates can be re-ranked. Hosts can
 * replace these with their own machines and policies without touching the
 * router.
 */

import type {
  CapabilityLevelValue,
  DeviceId,
  ForbiddenZone,
  MachineProfile,
  RouteCandidate,
  WorkUnit,
} from "./types.js";

function caps(
  compute: CapabilityLevelValue,
  storage: CapabilityLevelValue,
  screen: CapabilityLevelValue,
  input: CapabilityLevelValue,
  network: CapabilityLevelValue,
  trusted: CapabilityLevelValue,
): MachineProfile["capabilities"] {
  return { compute, storage, screen, input, network, trusted };
}

export const localLaptopProfile: MachineProfile = {
  id: "local-laptop",
  name: "Personal Laptop",
  deviceClass: "laptop",
  trusted: 2,
  capabilities: caps(2, 2, 2, 3, 2, 2),
  costProfile: 1,
  latencyClass: 1,
  availability: [{ startHour: 8, endHour: 22 }],
  syncCadenceMin: 30,
  forbiddenDefaults: [],
  description: "A capable, trusted machine for everyday interactive work.",
};

export const homeServerProfile: MachineProfile = {
  id: "home-server",
  name: "Home Server",
  deviceClass: "server",
  trusted: 3,
  capabilities: caps(3, 3, 0, 0, 2, 3),
  costProfile: 0.7,
  latencyClass: 2,
  availability: [{ startHour: 0, endHour: 24 }],
  syncCadenceMin: 15,
  forbiddenDefaults: [
    { pattern: "local-finance", scope: "paths", reason: "money records stay off the shared server" },
  ],
  description: "Always-on storage and compute; no screen or direct input.",
};

export const phonePrimaryProfile: MachineProfile = {
  id: "phone-primary",
  name: "Phone",
  deviceClass: "phone",
  trusted: 1,
  capabilities: caps(1, 1, 2, 2, 3, 1),
  costProfile: 1.4,
  latencyClass: 2,
  availability: [{ startHour: 0, endHour: 24 }],
  syncCadenceMin: 60,
  forbiddenDefaults: [],
  description: "Reachable everywhere; weak for heavy compute and untrusted for sensitive work.",
};

export const DEVICE_PROFILES: readonly MachineProfile[] = [
  localLaptopProfile,
  homeServerProfile,
  phonePrimaryProfile,
];

export const DEVICE_BY_ID: Readonly<Record<DeviceId, MachineProfile>> = {
  "local-laptop": localLaptopProfile,
  "home-server": homeServerProfile,
  "phone-primary": phonePrimaryProfile,
};

export const DEVICE_CLASSES: readonly string[] = [...new Set(DEVICE_PROFILES.map((profile) => profile.deviceClass))];

export const DEVICES_BY_CLASS: Readonly<Record<string, readonly MachineProfile[]>> = {
  laptop: DEVICE_PROFILES.filter((profile) => profile.deviceClass === "laptop"),
  server: DEVICE_PROFILES.filter((profile) => profile.deviceClass === "server"),
  phone: DEVICE_PROFILES.filter((profile) => profile.deviceClass === "phone"),
};

export const DEVICE_ZONES: readonly ForbiddenZone[] = DEVICE_PROFILES.flatMap((profile) =>
  profile.forbiddenDefaults.map((rule) => ({
    deviceId: profile.id,
    pattern: rule.pattern,
    scope: rule.scope,
    reason: rule.reason,
  })),
);

/** Machines typically available at an hour of the day. */
export function availableAt(hour: number): readonly MachineProfile[] {
  return DEVICE_PROFILES.filter((profile) =>
    profile.availability.some((window) => hour >= window.startHour && hour < window.endHour),
  );
}

export function describeDevice(profile: MachineProfile): string {
  const strong = Object.entries(profile.capabilities)
    .filter(([, level]) => level >= 2)
    .map(([name]) => name)
    .join(", ");
  return `${profile.name}: ${strong.length > 0 ? strong : "minimal capabilities"}; ${profile.description}`;
}

// ---------------------------------------------------------------------------
// Routing policies
// ---------------------------------------------------------------------------

export const CAPABILITY_FIRST_RANK = (candidates: readonly RouteCandidate[]): readonly RouteCandidate[] =>
  [...candidates].sort((a, b) => b.score - a.score);

export const LOCALITY_FIRST_RANK = (candidates: readonly RouteCandidate[]): readonly RouteCandidate[] =>
  [...candidates].sort((a, b) => {
    const localA = a.reasons.some((reason) => reason.includes("data lives here")) ? 1 : 0;
    const localB = b.reasons.some((reason) => reason.includes("data lives here")) ? 1 : 0;
    return localB - localA || b.score - a.score;
  });

export const CAPABILITY_FIRST_ALLOWS = (unit: WorkUnit): boolean => unit.requires.trusted < 3;

export const LOCALITY_FIRST_ALLOWS = (unit: WorkUnit): boolean => unit.localityHint.length > 0;

export const ROUTING_POLICY_RANKS: Readonly<Record<string, (candidates: readonly RouteCandidate[]) => readonly RouteCandidate[]>> = {
  "capability-first": CAPABILITY_FIRST_RANK,
  "locality-first": LOCALITY_FIRST_RANK,
};

export const ROUTING_POLICY_ALLOWS: Readonly<Record<string, (unit: WorkUnit) => boolean>> = {
  "capability-first": CAPABILITY_FIRST_ALLOWS,
  "locality-first": LOCALITY_FIRST_ALLOWS,
};

export const ROUTING_POLICY_RATIONALES: Readonly<Record<string, string>> = {
  "capability-first": "Fit beats everything; the strongest machine wins.",
  "locality-first": "Prefer the machine that already holds the data.",
};

export const ROUTING_POLICY_KEYS: readonly string[] = ["capability-first", "locality-first"];
