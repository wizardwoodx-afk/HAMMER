/**
 * SelfImpulse OS — storage/drivers/memory
 *
 * The test/simulation `StorageDriver`: 'vault-memory'. Behaviourally identical
 * to the file driver — same envelope, same keyring, same migration path — but
 * the sealed bytes live in `MemorySink`'s static map keyed by `space + root`
 * instead of the filesystem. Reopening with the same space+root+secret sees
 * the same (sealed) data; the wrong secret still fails with
 * `OsError('crypto_failure')`.
 */

import type { Space } from "@/main/os/kernel/space";
import { MemorySink, VaultSpaceStore } from "../engine";
import type { SpaceStore, StorageDriver, StorageOpenOpts } from "../types";

/** In-memory driver: sealed blobs in a static map, zero filesystem traffic. */
export class MemoryStorageDriver implements StorageDriver {
  readonly id = "vault-memory";

  async open(space: Space, root: string, opts: StorageOpenOpts): Promise<SpaceStore> {
    const sink = new MemorySink(`${space}::${root}`);
    return VaultSpaceStore.open(space, root, sink, opts);
  }
}

/** Shared stateless instance (drivers hold no per-open state). */
export const MEMORY_STORAGE_DRIVER: MemoryStorageDriver = new MemoryStorageDriver();
