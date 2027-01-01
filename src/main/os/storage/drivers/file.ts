/**
 * SelfImpulse OS — storage/drivers/file
 *
 * The production `StorageDriver`: 'vault-file'. One encrypted `db.vault`
 * file per space inside `<root>/<space>/`, written atomically through
 * `FileSink` and sealed with the space keyring derived from the root secret.
 */

import { join } from "node:path";
import type { Space } from "@/main/os/kernel/space";
import { FileSink, VaultSpaceStore, VAULT_FILE_NAME } from "../engine";
import type { SpaceStore, StorageDriver, StorageOpenOpts } from "../types";

/** File-backed driver: atomic, fsynced, one sealed vault file per space. */
export class FileStorageDriver implements StorageDriver {
  readonly id = "vault-file";

  async open(space: Space, root: string, opts: StorageOpenOpts): Promise<SpaceStore> {
    const file = join(root, space, VAULT_FILE_NAME);
    return VaultSpaceStore.open(space, root, new FileSink(file), opts);
  }
}

/** Shared stateless instance (drivers hold no per-open state). */
export const FILE_STORAGE_DRIVER: FileStorageDriver = new FileStorageDriver();
