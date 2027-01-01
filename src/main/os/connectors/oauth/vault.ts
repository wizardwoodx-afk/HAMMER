/**
 * SelfImpulse OS — connectors/oauth/vault
 *
 * The per-space OAuth token vault. Tokens are sealed with THE SPACE
 * keyring (`keyringFor(space, osConfig().keySecret)`) and stored in the
 * space store's `secrets` table rows (id = handle, valueEnc = sealed
 * envelope, meta = {provider, account}); the `connections` table rows
 * keep only the handle (`Connection.tokenRef`), never a secret.
 *
 * THE CROSS-SPACE UNIQUENESS RULE — one account cannot be linked to both
 * spaces — is enforced BEFORE any write: `store()` opens the OTHER
 * space's store read-only and looks for the same provider+account.
 *
 * ── THE SINGLE SANCTIONED CROSS-SPACE READ ─────────────────────────────
 * That other-space check is the ONLY place one space's code touches the
 * other space's database. It is read-only, it reads ONLY the `provider`
 * and `account` identity fields (plus `tokenRef` to join the two tables),
 * and it NEVER opens a `valueEnc` envelope — never a byte of content, a
 * subject line or a token from the other side. It exists because the
 * uniqueness rule is itself the wall's edge case: without it, both
 * engines could silently index the same Gmail account.
 * ──────────────────────────────────────────────────────────────────────
 *
 * `destroy()` also stamps `derived` marker rows with IMMEDIATE expiry so
 * the disconnect sweep (disconnect.ts) can find and hard-delete everything
 * derived from the link (Google's 30-day derived-data rule, eff. 1 Feb
 * 2027, enforced by expiry stamps, not promises).
 */

import { osConfig } from "@/main/os/kernel/config";
import { isoPlusDays, systemClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { OsError } from "@/main/os/kernel/errors";
import { otherSpace } from "@/main/os/kernel/space";
import type { Space } from "@/main/os/kernel/space";
import { osId } from "@/main/os/kernel/ids";
import { keyringFor } from "@/main/os/wall/keys";
import type { SpaceKeyring } from "@/main/os/wall/keys";
import { openStore } from "@/main/os/storage";
import type { SpaceStore } from "@/main/os/storage/types";
import type { ConnectionProvider } from "@/main/os/schemas/shared";
import { connectorTable, type DerivedMarkerRow, type SecretRow } from "../internal";
import type { TokenVault } from "../types";

/** Options for constructing a vault bound to one space. */
export interface VaultTokenVaultOpts {
  /** This space's store — the vault's ONLY writable database. */
  store: SpaceStore;
  /** Injectable clock (expiry stamps, rotatedAt); default systemClock. */
  clock?: Clock;
  /** Root secret for THIS space's keyring (default: osConfig().keySecret). */
  rootSecret?: string;
  /**
   * How the other space's store is opened for the read-only uniqueness
   * check. Default: `openStore(otherSpace)` via osConfig(). Tests inject
   * their own handle so no second pool handle is opened. The function is
   * ONLY ever used read-only — the vault never writes through it.
   */
  openOther?: (space: Space) => Promise<SpaceStore>;
}

/** Marker note stamped when a token is destroyed (content-blind). */
const DESTROY_NOTE = "token destroyed; derived data expires immediately";

/**
 * Sealed token vault for one space. `space` is fixed at construction and
 * every row this class writes carries that stamp — the engine refuses
 * anything else. All writes land in THIS space's store only; the other
 * space's store is touched exactly once per `store()` call, read-only,
 * for the uniqueness rule (see file header).
 */
export class VaultTokenVault implements TokenVault {
  readonly space: Space;
  private readonly storeHandle: SpaceStore;
  private readonly clock: Clock;
  private readonly ring: SpaceKeyring;
  private readonly openOther: (space: Space) => Promise<SpaceStore>;

  constructor(space: Space, opts: VaultTokenVaultOpts) {
    this.space = space;
    this.storeHandle = opts.store;
    this.clock = opts.clock ?? systemClock;
    this.ring = keyringFor(space, opts.rootSecret ?? osConfig().keySecret);
    this.openOther =
      opts.openOther ??
      ((other: Space) => openStore(other, { rootSecret: opts.rootSecret ?? osConfig().keySecret }));
  }

  /**
   * Store (or refresh) a sealed token under `handle`. Before writing, the
   * OTHER space's store is opened read-only and checked for the same
   * provider+account — one account cannot be linked to both spaces, so a
   * collision refuses with OsError('connector_scope') and nothing is
   * written. The check reads identity fields only (see file header).
   */
  async store(
    handle: string,
    secret: string,
    meta: { provider: ConnectionProvider; account: string }
  ): Promise<void> {
    await this.assertNotLinkedAcrossSpaces(meta.provider, meta.account);
    const now = this.clock.iso();
    const existing = await this.secrets().get(handle);
    const row: SecretRow = {
      id: handle,
      space: this.space,
      valueEnc: this.ring.seal(secret),
      meta: { provider: meta.provider, account: meta.account },
      storedAt: now,
      createdAt: existing?.createdAt ?? now,
      rotatedAt: null,
    };
    await this.secrets().put(row);
  }

  /** Resolve a sealed token back to plaintext, or null when absent. */
  async resolve(handle: string): Promise<string | null> {
    const row = await this.secrets().get(handle);
    if (row === null) return null;
    return this.ring.open(row.valueEnc);
  }

  /** Rotate the secret under an existing handle (refresh-token exchange). */
  async rotate(handle: string, newSecret: string): Promise<void> {
    const row = await this.secrets().get(handle);
    if (row === null) {
      throw new OsError("not_found", `no sealed token for handle '${handle}'`);
    }
    await this.secrets().put({ ...row, valueEnc: this.ring.seal(newSecret), rotatedAt: this.clock.iso() });
  }

  /**
   * One-click disconnect for one handle: removes the sealed token and
   * stamps `derived` marker rows with IMMEDIATE expiry (expiresAt = now)
   * so the disconnect sweep can find and hard-delete everything derived
   * from the link. Existing markers for the provider are expired in
   * place; when none exist a fresh expired marker is written so the sweep
   * always has a row to act on.
   */
  async destroy(handle: string): Promise<void> {
    const row = await this.secrets().get(handle);
    if (row === null) {
      throw new OsError("not_found", `no sealed token for handle '${handle}'`);
    }
    const now = this.clock.iso();
    await this.secrets().delete(handle);
    const derived = this.derivedTable();
    const rows = await derived.find({ where: { provider: row.meta.provider, space: this.space } });
    for (const existing of rows) {
      await derived.put({ ...existing, expiresAt: now });
    }
    if (rows.length === 0) {
      const marker: DerivedMarkerRow = {
        id: osId("dvm"),
        provider: row.meta.provider,
        space: this.space,
        expiresAt: now,
        scope: "all",
        note: DESTROY_NOTE,
      };
      await derived.put(marker);
    }
  }

  /** All handles in this space's vault (identity fields only). */
  async handles(): Promise<
    { handle: string; provider: ConnectionProvider; account: string; storedAt: string }[]
  > {
    const rows = await this.secrets().all();
    return rows.map((row) => ({
      handle: row.id,
      provider: row.meta.provider,
      account: row.meta.account,
      storedAt: row.storedAt,
    }));
  }

  /**
   * The cross-space uniqueness check — read-only, identity fields only.
   * Scans the OTHER space's `secrets` rows for a matching provider+account
   * and joins its `connections` rows by tokenRef for the same purpose. A
   * same-provider link whose account cannot be determined (dangling
   * tokenRef) is NOT refused — different work/personal accounts of one
   * provider are explicitly allowed across spaces.
   */
  private async assertNotLinkedAcrossSpaces(
    provider: ConnectionProvider,
    account: string
  ): Promise<void> {
    const other = otherSpace(this.space);
    const otherStore = await this.openOther(other);
    const otherSecrets = await connectorTable<SecretRow>(otherStore, "secrets").all();
    for (const row of otherSecrets) {
      if (
        row.meta?.provider === provider &&
        sameAccount(row.meta?.account, account)
      ) {
        throw new OsError(
          "connector_scope",
          "one account cannot be linked to both spaces"
        );
      }
    }
    // Join through connections rows (tokenRef → secrets.meta): catches
    // accounts whose secrets row was renamed but the connection persists.
    const otherConnections = await connectorTable<{
      id: string;
      provider: ConnectionProvider;
      tokenRef: string;
      status: string;
    }>(otherStore, "connections").find({ where: { provider } });
    for (const connection of otherConnections) {
      const linked = await connectorTable<SecretRow>(otherStore, "secrets").get(connection.tokenRef);
      if (linked !== null && linked.meta && sameAccount(linked.meta.account, account)) {
        throw new OsError(
          "connector_scope",
          "one account cannot be linked to both spaces"
        );
      }
    }
  }

  /** This space's secrets table handle. */
  private secrets() {
    return connectorTable<SecretRow>(this.storeHandle, "secrets");
  }

  /** This space's derived-marker table handle. */
  private derivedTable() {
    return connectorTable<DerivedMarkerRow>(this.storeHandle, "derived");
  }
}

/** Case-insensitive account equality (emails are domain-case-blind). */
function sameAccount(a: string | undefined, b: string): boolean {
  if (a === undefined) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Helper for callers/tests: the 30-day derived-data cap as an ISO stamp
 * (Google rule: derived indexes, profiles and embeddings live at most 30
 * days; the expiry stamp is what makes it enforceable).
 */
export function derivedUntilStamp(clock: Clock, days = 30): string {
  return isoPlusDays(clock.iso(), days);
}
