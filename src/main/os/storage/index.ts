/**
 * SelfImpulse OS — storage barrel
 *
 * Public entry point for the per-space encrypted storage engine. Services
 * above this line only ever see `SpaceStore`/`SpaceTable` (./types) plus the
 * `openStore`/`testStore`/`closeAll` lifecycle helpers — never a driver, a
 * sink or a filesystem path. Defaults come from `osConfig()` (dataRoot +
 * keySecret), so production and tests differ only in options, never in code.
 */

import { osConfig } from "@/main/os/kernel/config";
import { newId } from "@/main/os/kernel/ids";
import { OsError } from "@/main/os/kernel/errors";
import { isSpace } from "@/main/os/kernel/space";
import type { Space } from "@/main/os/kernel/space";
import { closeAllStores } from "./engine";
import { FILE_STORAGE_DRIVER } from "./drivers/file";
import { MEMORY_STORAGE_DRIVER } from "./drivers/memory";
import type { SpaceStore } from "./types";

export { STORE_ENVELOPE_VERSION, openJson, sealJson } from "./crypto";
export type { VaultRow } from "./crypto";
export {
  closeAllStores,
  FileSink,
  MemorySink,
  VAULT_FILE_NAME,
  VaultSpaceStore,
  VaultSpaceTable,
} from "./engine";
export type { PersistenceSink, VaultOpenOpts } from "./engine";
export { FileStorageDriver, FILE_STORAGE_DRIVER } from "./drivers/file";
export { MemoryStorageDriver, MEMORY_STORAGE_DRIVER } from "./drivers/memory";
export { MIGRATIONS, migrate } from "./migrations";
export type { VaultEnvelope, VaultMigration } from "./migrations";
export type {
  ScanOrder,
  SpaceStore,
  SpaceTable,
  StorageDriver,
  StorageOpenOpts,
  TableQuery,
  TableStats,
} from "./types";

/** Options for `openStore`; every field defaults from `osConfig()`. */
export interface OpenStoreOpts {
  /** Root secret for per-space key derivation (default: config keySecret). */
  rootSecret?: string;
  /** Data root directory (default: config dataRoot). The space dir is nested. */
  root?: string;
  /** Persistence target: 'file' (production, default) or 'memory' (tests). */
  driver?: "file" | "memory";
}

/**
 * Open (or create) one space's encrypted store. `space` must be 'home' or
 * 'desk' (bad_request otherwise); defaults for root secret and data root come
 * from `osConfig()`; the driver defaults to the atomic file sink.
 */
export async function openStore(space: Space, opts: OpenStoreOpts = {}): Promise<SpaceStore> {
  if (!isSpace(space)) {
    throw new OsError("bad_request", `openStore requires space 'home'|'desk', got: ${String(space)}`);
  }
  const cfg = osConfig();
  const rootSecret = opts.rootSecret ?? cfg.keySecret;
  const root = opts.root ?? cfg.dataRoot;
  const driver = opts.driver === "memory" ? MEMORY_STORAGE_DRIVER : FILE_STORAGE_DRIVER;
  return driver.open(space, root, { rootSecret });
}

/**
 * Fresh isolated store for a test: memory driver, a random
 * `.data/os-test-<id>` root (convention from CONTRACTS.md) and, by default,
 * the configured key secret. Every call yields a logically distinct vault —
 * no filesystem is touched and no cross-test bleed is possible.
 */
export async function testStore(
  space: Space,
  opts: { rootSecret?: string } = {}
): Promise<SpaceStore> {
  const root = `.data/os-test-${newId.memoryId()}`;
  return openStore(space, { ...opts, root, driver: "memory" });
}

/**
 * Flush every live store opened in this process (persist + fsync) and clear
 * the registry — test-suite teardown. Data survives; only handles are closed.
 */
export async function closeAll(): Promise<void> {
  await closeAllStores();
}
