/**
 * Lineage hash-chain signing + verification helpers (audit module).
 * The archive stores chainHash per variant; here we provide the standalone
 * verification surface for external tooling (CLI audit, exports) and the
 * rollback command's pre-flight integrity check.
 *
 * Signing: HMAC-SHA256 over the chain hash via core utils (conventions:
 * signature via core utils, secret from frozen config).
 */
import { canonicalize } from '../../core/utils/canonical.js';
import { hmacSha256, safeEqual, sha256 } from '../../core/utils/crypto.js';
import { TamperError } from '../errors.js';
import { ROOT_VARIANT_ID, type VariantRecord } from '../schemas.js';

export const LINEAGE_GENESIS = 'GENESIS';

/** Recompute the chain hash of a record given its parent's chain hash. */
export function computeChainHash(record: VariantRecord, parentChainHash: string): string {
  const unsigned: Partial<VariantRecord> = { ...record };
  delete unsigned.chainHash;
  delete unsigned.signature;
  return sha256(parentChainHash + canonicalize(unsigned));
}

/** Sign a chain hash (HMAC). */
export function signChainHash(secret: string, chainHash: string): string {
  return hmacSha256(secret, chainHash);
}

/** Verify a single record's hash + signature against its parent's hash. */
export function verifyRecord(
  record: VariantRecord,
  parentChainHash: string | null,
  secret: string,
): { ok: boolean; error?: string } {
  const prev = record.id === ROOT_VARIANT_ID ? LINEAGE_GENESIS : parentChainHash;
  if (prev === null) {
    return { ok: false, error: `missing parent chain hash for ${record.parentId}` };
  }
  const expected = computeChainHash(record, prev);
  if (!safeEqual(expected, record.chainHash)) {
    return { ok: false, error: `chain hash mismatch for ${record.id}` };
  }
  if (!safeEqual(signChainHash(secret, record.chainHash), record.signature)) {
    return { ok: false, error: `signature mismatch for ${record.id}` };
  }
  return { ok: true };
}

/**
 * Verify a whole lineage (ancestor chain, oldest first). Fail-closed:
 * throws TamperError with the offending variant id.
 */
export function verifyLineage(lineage: readonly VariantRecord[], secret: string): { checked: number } {
  let prevHash: string | null = LINEAGE_GENESIS;
  for (const record of lineage) {
    const result = verifyRecord(record, record.id === ROOT_VARIANT_ID ? prevHash : prevHash, secret);
    if (!result.ok) {
      throw new TamperError(`lineage tampering detected: ${result.error}`, {
        variantId: record.id,
        parentChainHash: prevHash,
      });
    }
    prevHash = record.chainHash;
  }
  return { checked: lineage.length };
}

/** Signed export of a lineage for offline verification. */
export function exportLineageManifest(lineage: readonly VariantRecord[]): Array<{
  id: string;
  parentId: string;
  chainHash: string;
  signature: string;
  compositeScore: number;
  treeHash: string;
}> {
  return lineage.map((r) => ({
    id: r.id,
    parentId: r.parentId,
    chainHash: r.chainHash,
    signature: r.signature,
    compositeScore: r.compositeScore,
    treeHash: r.treeHash,
  }));
}
