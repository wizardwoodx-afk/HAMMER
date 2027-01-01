/**
 * SelfImpulse OS — connectors/internal
 *
 * Shared plumbing for the connector layer only (never exported from the
 * public barrel): the sanctioned widening of `SpaceStore.table` to table
 * names beyond the shared TABLES union ('secrets', 'derived'), plus the
 * vault-side row types those tables hold. The storage engine accepts any
 * string table name — this cast is the one auditable place the connector
 * layer goes through, mirroring the tools-side support helpers so the
 * convention stays greppable.
 */

import type { ConnectionProvider } from "@/main/os/schemas/shared";
import type { DerivedDataMarker } from "./types";
import type { Space } from "@/main/os/kernel/space";
import type { TableName } from "@/main/os/schemas/shared";
import type { SpaceStore, SpaceTable } from "@/main/os/storage/types";

/**
 * Typed handle for a connector-owned table name. The engine's `TableName`
 * union only lists the shared platform tables; the vault keeps two more
 * ('secrets', 'derived') and the engine itself accepts any string — this
 * single widening cast is documented and centralized here.
 */
export function connectorTable<R extends { id: string }>(
  store: SpaceStore,
  name: "secrets" | "derived" | (string & {})
): SpaceTable<R> {
  return store.table<R>(name as TableName);
}

/** A sealed secret row in the space's `secrets` table (id = vault handle). */
export interface SecretRow {
  id: string;
  /** Space stamp — always the owning pool's space. */
  space: Space;
  /** The token itself, sealed with THIS space's keyring. Never plaintext. */
  valueEnc: string;
  /** Provider + account identity of the linked account (uniqueness key). */
  meta: { provider: ConnectionProvider; account: string };
  storedAt: string;
  createdAt: string;
  rotatedAt: string | null;
}

/**
 * A durable derived-data marker row in the space's `derived` table.
 * Same fields as the `DerivedDataMarker` contract plus the row id the
 * storage engine requires; the disconnect sweep and the 30-day TTL sweep
 * both operate on this table.
 */
export interface DerivedMarkerRow extends DerivedDataMarker {
  id: string;
}

/** Convenience alias so the vault and sweep share one row type. */
export type SecretsTable = SpaceTable<SecretRow>;
