/**
 * Types for a model-agnostic runtime: capability profiles, routing rules,
 * vault-handle key references, local/cloud tiers, and packs that move the
 * whole workspace between machines.
 */

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

export type ProviderId = string;
export type PackId = string;

/** Deterministic 32-bit hash used for ids and pack checksums. */
export function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** What a provider is good at. */
export const Modality = {
  Text: "text",
  Tools: "tools",
  Vision: "vision",
  LongContext: "long-context",
  Cheap: "cheap",
  Fast: "fast",
  Local: "local",
} as const;

export type ModalityValue = (typeof Modality)[keyof typeof Modality];

/** A provider profile: capability metadata only, no network access. */
export interface ProviderProfile {
  readonly id: ProviderId;
  readonly name: string;
  readonly vendor: string;
  readonly description: string;
  readonly modalities: readonly ModalityValue[];
  /** Context window in thousands of tokens. */
  readonly contextK: number;
  /** Cost tier: 1 cheapest, 4 premium. */
  readonly costTier: 1 | 2 | 3 | 4;
  /** Typical first-token latency tier: 1 fastest. */
  readonly latencyTier: 1 | 2 | 3;
  /** Whether a local runtime can serve it. */
  readonly locallyServable: boolean;
  readonly note: string;
}

/** A key reference by vault handle. Never the key material. */
export interface KeyRef {
  readonly providerId: ProviderId;
  /** A vault handle; the runtime never sees the material. */
  readonly handle: string;
  readonly addedAt: EpochMs;
  readonly lastUsedAt?: EpochMs;
  readonly scopedTo: readonly string[];
}

/** Which execution tier a lane prefers. */
export const Tier = {
  Local: "local",
  Cloud: "cloud",
  Either: "either",
} as const;

export type TierValue = (typeof Tier)[keyof typeof Tier];

/** One routing rule: a lane to a provider, with a fallback chain. */
export interface RouteRule {
  readonly workClass: string;
  readonly preferred: ProviderId;
  readonly fallbacks: readonly ProviderId[];
  readonly tier: TierValue;
  readonly reason: string;
}

/** A portability pack: the whole workspace, versioned. */
export interface PortabilityPack {
  readonly id: PackId;
  readonly version: string;
  readonly createdAt: EpochMs;
  readonly includes: readonly string[];
  readonly excludes: readonly string[];
  readonly checksum: string;
}

/** Diagnostics. */
export interface PortableDiagnostics {
  readonly providers: number;
  readonly local: number;
  readonly cloud: number;
  readonly rules: number;
  readonly packs: number;
}
