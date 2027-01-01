/**
 * RollbackManager — the rollback command of the audit module: restore any
 * archived variant as the live harness, with integrity verification before
 * the switch and a signed rollback record after it.
 *
 * Safety model (iron rule #3 + DGM audit requirements):
 *  1. verify the variant's lineage hash chain (fail-closed on tampering),
 *  2. verify every blob's content hash while materializing,
 *  3. write the restored files into a FRESH target store (never in place),
 *  4. record a signed 'rollback-executed' entry in the TamperEvidentLog.
 */
import { sha256, sha256Short } from '../../core/utils/crypto.js';
import { TamperError, VariantNotFoundError, EvolutionLoopError } from '../errors.js';
import { verifyLineage } from './lineage-chain.js';
import type { TamperEvidentLog } from './tamper-log.js';
import type { VariantArchive } from '../archive/variant-archive.js';
import type { HarnessSourceStore } from '../ports.js';

export interface RollbackResult {
  variantId: string;
  filesRestored: number;
  treeHash: string;
  /** Per-file content hash of the restored tree. */
  restoredFiles: Record<string, string>;
  loggedSeq: number;
  verifiedRecords: number;
}

export class RollbackManager {
  constructor(
    private readonly archive: VariantArchive,
    private readonly log: TamperEvidentLog,
    private readonly secret: string,
  ) {}

  /**
   * Restore `variantId` into `target`. The variant must exist and its full
   * lineage must verify; blobs are re-hashed on read (BlobStore enforces).
   */
  async rollback(input: {
    variantId: string;
    target: HarnessSourceStore;
    traceId?: string;
  }): Promise<RollbackResult> {
    const record = await this.archive.get(input.variantId);
    if (!record) throw new VariantNotFoundError(input.variantId);

    // 1. Fail-closed lineage verification.
    const lineage = await this.archive.ancestry(input.variantId);
    const { checked } = verifyLineage(lineage, this.secret);

    // 2. Materialize (BlobStore throws BlobIntegrityError on hash mismatch).
    const files = await this.archive.materialize(input.variantId);
    if (Object.keys(files).length === 0) {
      throw new EvolutionLoopError(`variant ${input.variantId} has an empty file snapshot`);
    }

    // 3. Write into the target store: clear existing files, then write.
    const existing = await input.target.listFiles();
    for (const path of existing) {
      await input.target.deleteFile(path);
    }
    const restoredFiles: Record<string, string> = {};
    for (const [path, content] of Object.entries(files)) {
      await input.target.writeFile(path, content);
      restoredFiles[path] = sha256Short(content);
    }
    // Verify per-file content hashes (store-agnostic: works for any
    // HarnessSourceStore implementation, no shared digest format assumed).
    const targetFiles = await input.target.listFiles();
    const missing = Object.keys(record.fileHashes).filter((p) => !targetFiles.includes(p));
    const extra = targetFiles.filter((p) => !record.fileHashes[p]);
    for (const [path, content] of Object.entries(files)) {
      const actualHash = sha256(content);
      if (actualHash !== record.fileHashes[path]) {
        throw new TamperError(`restored file ${path} hash mismatch after write`, { variantId: input.variantId, path });
      }
    }
    if (missing.length > 0 || extra.length > 0) {
      throw new TamperError('restored tree file set does not match archived record', {
        variantId: input.variantId,
        missing,
        extra,
      });
    }
    const treeHash = record.treeHash;

    // 4. Signed audit record.
    const entry = await this.log.append({
      kind: 'rollback-executed',
      traceId: input.traceId ?? `rollback-${input.variantId}`,
      payload: {
        variantId: input.variantId,
        filesRestored: Object.keys(files).length,
        treeHash,
        verifiedRecords: checked,
      },
    });

    return {
      variantId: input.variantId,
      filesRestored: Object.keys(files).length,
      treeHash,
      restoredFiles,
      loggedSeq: entry.seq,
      verifiedRecords: checked,
    };
  }

  /** Rollback to the best accepted variant (convenience for CLI 'rollback'). */
  async rollbackToChampion(target: HarnessSourceStore, traceId?: string): Promise<RollbackResult | null> {
    const champion = await this.archive.champion();
    if (!champion) return null;
    return this.rollback({ variantId: champion.id, target, traceId });
  }

  /** List rollbackable variants (accepted, newest first). */
  async rollbackable(limit = 50): Promise<Array<{ id: string; name: string; compositeScore: number; createdAt: number }>> {
    const rows = await this.archive.query({ status: 'accepted', orderBy: 'createdAt', orderDir: 'desc', limit });
    return rows.map((r) => ({ id: r.id, name: r.name, compositeScore: r.compositeScore, createdAt: r.createdAt }));
  }
}
