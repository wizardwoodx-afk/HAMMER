/**
 * SelfImpulse OS — storage/crypto
 *
 * The vault's sealing layer. A whole-database JSON envelope is sealed with the
 * space's content key (AES-256-GCM via `wall/keys` SpaceKeyring) before it ever
 * crosses the persistence boundary, so no sink — file or memory — ever sees a
 * readable byte of either space's data. This module never imports a driver and
 * never touches the filesystem; it only turns JSON <-> sealed envelope.
 */

import { OsError } from "@/main/os/kernel/errors";
import type { SpaceKeyring } from "@/main/os/wall/keys";

/**
 * Current on-disk envelope version. Bump this ONLY together with a new entry
 * in `storage/migrations.ts` MIGRATIONS; older envelopes are stepped forward
 * on open, newer ones are refused as `storage_corrupt`.
 */
export const STORE_ENVELOPE_VERSION = 1;

/**
 * A stored row: a plain JSON object whose `id` (string) is validated by the
 * engine. Content fields inside the row are sealed envelopes by convention
 * (…Enc) — the engine itself never needs to open them.
 */
export type VaultRow = Record<string, unknown>;

/**
 * Seal any JSON-serializable value into a keyring envelope
 * (`iv.tag.ciphertext`, base64 segments joined by dots). Throws raw
 * `TypeError`s from `JSON.stringify` on non-serializable input — callers
 * validate before sealing.
 */
export function sealJson(ring: SpaceKeyring, value: unknown): string {
  return ring.seal(JSON.stringify(value));
}

/**
 * Open a keyring envelope and parse the JSON inside. Throws
 * `OsError('crypto_failure')` (from the keyring) when the envelope was sealed
 * with a different root secret or was tampered with, and
 * `OsError('storage_corrupt')` when the plaintext is not valid JSON.
 */
export function openJson(ring: SpaceKeyring, envelope: string): unknown {
  const plaintext = ring.open(envelope);
  try {
    return JSON.parse(plaintext) as unknown;
  } catch {
    throw new OsError("storage_corrupt", "sealed vault payload is not valid JSON");
  }
}
