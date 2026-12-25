/**
 * Routing over capability profiles: BYOK through vault handles only, local
 * and cloud tiers, and packs that carry the whole workspace between places.
 */

import { stableHash } from "./types.js";
import { Tier } from "./types.js";
import type {
  EpochMs,
  KeyRef,
  PortableDiagnostics,
  PortabilityPack,
  ProviderId,
  ProviderProfile,
  RouteRule,
  TierValue,
} from "./types.js";

export interface PortableOptions {
  providers?: readonly ProviderProfile[];
  rules?: readonly RouteRule[];
}

/** Checksum of the include/exclude sets in a pack manifest. */
export function packChecksum(includes: readonly string[], excludes: readonly string[]): string {
  return `ck_${stableHash(includes.join(",") + "-" + excludes.join(","))}`;
}

/** One runtime per process. */
export class PortableRuntime {
  private readonly providers: readonly ProviderProfile[];
  private readonly providerMap: Readonly<Record<string, ProviderProfile>>;
  private readonly keyRefs: KeyRef[] = [];
  private readonly packs: PortabilityPack[] = [];
  private rules: readonly RouteRule[];

  constructor(options: PortableOptions = {}) {
    this.providers = options.providers ?? [];
    const map: Record<string, ProviderProfile> = {};
    for (const provider of this.providers) map[provider.id] = provider;
    this.providerMap = map;
    this.rules = options.rules ?? [];
  }

  /** All provider profiles. */
  allProviders(): readonly ProviderProfile[] {
    return this.providers;
  }

  /** Providers that can run locally. */
  localProviders(): readonly ProviderProfile[] {
    return this.providers.filter((provider) => provider.locallyServable);
  }

  /** Route one lane: preferred provider, then fallbacks that exist. */
  route(workClass: string): { preferred: ProviderId | null; chain: readonly ProviderId[]; reason: string } {
    const rule = this.rules.find((entry) => entry.workClass === workClass);
    if (!rule) {
      return { preferred: null, chain: [], reason: `no rule for ${workClass}; the host decides` };
    }
    const chain = [rule.preferred, ...rule.fallbacks].filter((id) => this.providerMap[id] !== undefined);
    return { preferred: chain[0] ?? null, chain, reason: rule.reason };
  }

  /** Add or replace routing rules. */
  setRules(rules: readonly RouteRule[]): void {
    this.rules = rules;
  }

  /** Register a vault handle. The key material never enters the runtime. */
  addKey(ref: KeyRef): boolean {
    if (typeof ref.handle !== "string" || ref.handle.trim().length === 0) return false;
    if (this.keyRefs.some((key) => key.handle === ref.handle)) return false;
    if (this.providers.length > 0 && this.providerMap[ref.providerId] === undefined) return false;
    this.keyRefs.push({ ...ref });
    return true;
  }

  /** Whether a handle has been registered. */
  hasKey(handle: string): boolean {
    return this.keyRefs.some((key) => key.handle === handle);
  }

  /** The provider a handle is scoped to, without exposing any key material. */
  resolveKey(handle: string): ProviderId | null {
    return this.keyRefs.find((key) => key.handle === handle)?.providerId ?? null;
  }

  /** The registered handles only. */
  keyHandles(): readonly string[] {
    return this.keyRefs.map((key) => key.handle);
  }

  /** Presence check over a supplied vault, or over the registered handles. */
  keyPresent(handle: string, vault?: readonly { handle: string; providerId: string }[]): boolean {
    const refs = vault ?? this.keyRefs;
    return refs.some((key) => key.handle === handle);
  }

  /** Choose the tier for a lane: local first when the rule allows it. */
  tierFor(workClass: string): TierValue {
    return this.rules.find((entry) => entry.workClass === workClass)?.tier ?? Tier.Either;
  }

  /** Build a portable pack manifest for export. */
  exportPack(includes: readonly string[], excludes: readonly string[], at: EpochMs): PortabilityPack {
    return {
      id: `pack_${stableHash(includes.join("|") + "|" + at)}`,
      version: `5.0.${new Date(at).toISOString().slice(0, 10).replace(/-/g, "")}`,
      createdAt: at,
      includes: [...includes],
      excludes: [...excludes],
      checksum: packChecksum(includes, excludes),
    };
  }

  /** Alias used by hosts that call the manifest a build. */
  buildPack(includes: readonly string[], excludes: readonly string[], at: EpochMs): PortabilityPack {
    return this.exportPack(includes, excludes, at);
  }

  /** Verify a manifest was not changed between export and import. */
  verifyPack(pack: PortabilityPack): boolean {
    return (
      packChecksum(pack.includes, pack.excludes) === pack.checksum &&
      pack.version.length > 0 &&
      pack.id.startsWith("pack_")
    );
  }

  /** Import a verified manifest into this runtime. */
  importPack(pack: PortabilityPack): boolean {
    if (!this.verifyPack(pack)) return false;
    if (this.packs.some((entry) => entry.id === pack.id)) return false;
    this.packs.push({ ...pack, includes: [...pack.includes], excludes: [...pack.excludes] });
    return true;
  }

  /** Manifests imported into this runtime. */
  importedPacks(): readonly PortabilityPack[] {
    return [...this.packs];
  }

  /** Diagnostics. */
  diagnostics(): PortableDiagnostics {
    return {
      providers: this.providers.length,
      local: this.providers.filter((provider) => provider.locallyServable).length,
      cloud: this.providers.filter((provider) => !provider.locallyServable).length,
      rules: this.rules.length,
      packs: this.packs.length,
    };
  }
}
