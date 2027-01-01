/**
 * SelfImpulse OS — connectors/disconnect
 *
 * Disconnect enforcement. One click on "disconnect <provider>" must
 * actually delete what the link produced — not just drop the token:
 *
 *   1. tokens — every handle for that provider in that space's vault is
 *      destroyed (sealed secret gone; vault.destroy itself stamps the
 *      derived markers with immediate expiry).
 *   2. derived markers — every 'derived' row for provider+space is set to
 *      expiresAt = now, and the provider adapter's live marker registry
 *      (derivedMarkers()) is persisted as expired rows so the scheduled
 *      sweep finds them even after a restart.
 *   3. derived memories — memories with sourceKind 'connector' whose
 *      sourceRef mentions the provider are hard-deleted (content-blind
 *      string match on sourceRef only — never reading contentEnc).
 *
 * The 30-day derived cap for STILL-CONNECTED links is `sweepDerived`:
 * hard-deletes marker rows past expiry plus any memory past its own
 * expiresAt. The scheduler calls it; tests drive it with fixedClock.
 */

import { systemClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { OsError } from "@/main/os/kernel/errors";
import { osId } from "@/main/os/kernel/ids";
import { isSpace } from "@/main/os/kernel/space";
import type { Space } from "@/main/os/kernel/space";
import type { ConnectionProvider, MemoryRecord } from "@/main/os/schemas/shared";
import type { SpaceStore } from "@/main/os/storage/types";
import { connectorTable, type DerivedMarkerRow } from "./internal";
import type { ConnectorProviderAdapter, DerivedDataMarker, DisconnectSweep, TokenVault } from "./types";
import { PROVIDERS } from "./providers";

/** Options for constructing one space's disconnect sweep. */
export interface DisconnectSweepOpts {
  vault: TokenVault;
  store: SpaceStore;
  /** Provider registry the sweep consults for live markers (default PROVIDERS). */
  providers?: Record<string, ConnectorProviderAdapter>;
  clock?: Clock;
}

/** Counts a disconnect returns (the connections screen shows them). */
export interface DisconnectCounts {
  tokensRemoved: number;
  derivedExpired: number;
}

/** Counts the scheduled derived sweep returns. */
export interface SweepCounts {
  markersDeleted: number;
  memoriesDeleted: number;
}

/**
 * The optional extended capability adapters built on the shared skeleton
 * (providers/support.ts) expose: their live derived-marker registry for
 * one space. The frozen `ConnectorProviderAdapter` contract does not
 * include it, so the sweep probes structurally — adapters without the
 * registry simply contribute no live markers.
 */
function derivedMarkersOf(
  adapter: ConnectorProviderAdapter,
  space: Space
): DerivedDataMarker[] {
  const extended = adapter as Partial<{
    derivedMarkers: (space?: Space) => DerivedDataMarker[];
  }>;
  return typeof extended.derivedMarkers === "function" ? extended.derivedMarkers(space) : [];
}

/**
 * Disconnect sweep for one space. `for(provider, space)` must target the
 * sweep's OWN space (the vault and store are space-bound by construction)
 * — sweeping the other space goes through that space's own layer
 * (`connectorLayer(otherSpace)`), which is the wall-honest route.
 */
export class DisconnectSweepImpl implements DisconnectSweep {
  private readonly vault: TokenVault;
  private readonly store: SpaceStore;
  private readonly providers: Record<string, ConnectorProviderAdapter>;
  private readonly clock: Clock;

  constructor(opts: DisconnectSweepOpts) {
    this.vault = opts.vault;
    this.store = opts.store;
    this.providers = opts.providers ?? PROVIDERS;
    this.clock = opts.clock ?? systemClock;
  }

  /**
   * Disconnect one provider in one space: destroy its tokens, expire all
   * its derived markers (store rows + the adapter's live registry, which
   * is persisted as expired rows), and hard-delete the memories it
   * produced (sourceKind 'connector' + sourceRef mentioning the provider
   * — a content-blind match on the sourceRef string only).
   */
  async for(provider: ConnectionProvider, space: Space): Promise<DisconnectCounts> {
    if (!isSpace(space)) {
      throw new OsError("bad_request", "disconnect sweep needs a valid space");
    }
    if (space !== this.vault.space) {
      throw new OsError(
        "bad_request",
        "the sweep is space-scoped: use the other space's own connector layer"
      );
    }

    // 1 — tokens: every handle for this provider in this space's vault.
    let tokensRemoved = 0;
    const handles = await this.vault.handles();
    for (const handle of handles) {
      if (handle.provider === provider) {
        await this.vault.destroy(handle.handle);
        tokensRemoved += 1;
      }
    }

    // 2 — derived markers: expire every store row for provider+space …
    const now = this.clock.iso();
    const derived = this.derivedTable();
    const existing = await derived.find({ where: { provider, space } });
    for (const row of existing) {
      await derived.put({ ...row, expiresAt: now });
    }
    // … and persist the adapter's live markers as expired rows too (a
    // restart between connect and disconnect would otherwise lose them).
    let derivedExpired = existing.length;
    const adapter = this.providers[provider];
    const live: DerivedDataMarker[] = adapter ? derivedMarkersOf(adapter, space) : [];
    for (const marker of live) {
      const alreadyStamped = existing.some((row) => row.note === marker.note && row.expiresAt === now);
      if (!alreadyStamped) {
        const row: DerivedMarkerRow = {
          id: osId("dvm"),
          provider: marker.provider,
          space: marker.space,
          expiresAt: now,
          scope: marker.scope,
          note: `${marker.note} (expired by disconnect)`,
        };
        await derived.put(row);
        derivedExpired += 1;
      }
    }

    // 3 — derived memories: connector-sourced rows whose sourceRef names
    // the provider are hard-deleted (content-blind sourceRef match only).
    await this.deleteConnectorMemories(provider);

    return { tokensRemoved, derivedExpired };
  }

  /**
   * Hard-delete every memory with sourceKind 'connector' whose sourceRef
   * contains the provider name. Reads sourceKind + sourceRef only — the
   * sealed content is never opened, never copied, never logged.
   */
  private async deleteConnectorMemories(provider: ConnectionProvider): Promise<number> {
    const memories = connectorTable<MemoryRecord>(this.store, "memories");
    const rows = await memories.find({ where: { sourceKind: "connector" } });
    let deleted = 0;
    for (const row of rows) {
      if (row.sourceRef !== null && row.sourceRef.includes(provider)) {
        const gone = await memories.delete(row.id);
        if (gone) deleted += 1;
      }
    }
    return deleted;
  }

  /** This space's derived-marker table handle. */
  private derivedTable() {
    return connectorTable<DerivedMarkerRow>(this.store, "derived");
  }
}

/**
 * The 30-day derived-data cap, scheduled: hard-deletes 'derived' marker
 * rows whose expiresAt has lapsed AND memories whose own expiresAt has
 * lapsed (only derived memories ever carry expiresAt). The scheduler
 * calls this on a cadence; tests drive it with fixedClock for determinism.
 * Pure expiry housekeeping — nothing here decides policy.
 */
export async function sweepDerived(store: SpaceStore, clock: Clock): Promise<SweepCounts> {
  const nowMs = clock.epochMs();
  const derived = connectorTable<DerivedMarkerRow>(store, "derived");
  const markers = await derived.all();
  let markersDeleted = 0;
  for (const marker of markers) {
    const at = Date.parse(marker.expiresAt);
    if (Number.isFinite(at) && at <= nowMs) {
      if (await derived.delete(marker.id)) markersDeleted += 1;
    }
  }
  const memories = connectorTable<MemoryRecord>(store, "memories");
  const rows = await memories.all();
  let memoriesDeleted = 0;
  for (const row of rows) {
    if (row.expiresAt === null) continue;
    const at = Date.parse(row.expiresAt);
    if (Number.isFinite(at) && at <= nowMs) {
      if (await memories.delete(row.id)) memoriesDeleted += 1;
    }
  }
  return { markersDeleted, memoriesDeleted };
}
