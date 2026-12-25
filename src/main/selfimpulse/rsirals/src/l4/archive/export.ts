/**
 * Archive export/import: serialize a variant subtree into a single portable
 * bundle (manifest + inline blob contents) and re-import it into another
 * archive with full hash verification. Used for cross-machine audit, backup
 * and offline review of the DGM variant lineage (arXiv:2505.22954).
 */
import { canonicalize } from '../../core/utils/canonical.js';
import { safeEqual, sha256 } from '../../core/utils/crypto.js';
import { ValidationError } from '../../core/errors/index.js';
import { TamperError } from '../errors.js';
import { exportLineageManifest, signChainHash, verifyLineage } from '../audit/lineage-chain.js';
import type { VariantArchive } from './variant-archive.js';
import { ROOT_VARIANT_ID, type VariantRecord } from '../schemas.js';

export interface ArchiveBundle {
  format: 'rsirals-l4-archive-bundle';
  version: 1;
  /** Root of the exported subtree (usually the champion or an ancestor). */
  rootId: string;
  /** Ancestor chain root->rootId (verified before export). */
  lineage: Array<ReturnType<typeof exportLineageManifest>[number]>;
  /** Full records of every exported variant (minus blob contents). */
  records: VariantRecord[];
  /** Inline blob contents keyed by content hash. */
  blobs: Record<string, string>;
  /** sha256 over canonical(records+blobs+lineage) — bundle integrity. */
  bundleHash: string;
  exportedAt: number;
}

export interface ExportOptions {
  /** Export this variant and its full ancestry (default: champion). */
  variantId?: string;
  /** Also include all descendants of the root (full subtree export). */
  includeDescendants?: boolean;
}

export class ArchiveExporter {
  constructor(private readonly archive: VariantArchive, private readonly signingSecret: string) {}

  /** Build a verified, self-contained bundle for offline transport. */
  async export(options: ExportOptions = {}): Promise<ArchiveBundle> {
    const rootId = options.variantId ?? (await this.archive.champion())?.id;
    if (!rootId) throw new ValidationError('nothing to export: empty archive');
    const lineage = await this.archive.ancestry(rootId);
    // fail-closed: never export a tampered lineage
    verifyLineage(lineage, this.signingSecret);

    const records: VariantRecord[] = [lineage[lineage.length - 1]!];
    if (options.includeDescendants) {
      const descendants = await this.archive.descendants(rootId);
      for (const d of descendants) {
        // every exported record must itself be verifiable against its parent
        const parent = records.find((r) => r.id === d.parentId) ?? lineage.find((r) => r.id === d.parentId);
        if (!parent) throw new TamperError(`descendant ${d.id} references non-exported parent ${d.parentId}`);
        const ok = verifyLineage([...lineage, d], this.signingSecret);
        void ok;
        records.push(d);
      }
    }

    const blobs: Record<string, string> = {};
    for (const record of records) {
      for (const hash of Object.values(record.fileHashes)) {
        if (!blobs[hash]) blobs[hash] = await this.archive.blobs.get(hash);
        const actual = sha256(blobs[hash]!);
        if (!safeEqual(actual, hash)) {
          throw new TamperError(`blob ${hash} content hash mismatch during export`, { variantId: record.id });
        }
      }
    }

    const bundleHash = sha256(
      canonicalize({
        lineage: exportLineageManifest(lineage),
        records,
        blobs: Object.keys(blobs).sort(),
      }) + Object.keys(blobs).sort().map((h) => blobs[h]).join(''),
    );
    return {
      format: 'rsirals-l4-archive-bundle',
      version: 1,
      rootId,
      lineage: exportLineageManifest(lineage),
      records,
      blobs,
      bundleHash,
      exportedAt: Date.now(),
    };
  }
}

export interface ImportResult {
  imported: number;
  skipped: number;
  rootId: string;
}

export class ArchiveImporter {
  constructor(private readonly archive: VariantArchive, private readonly signingSecret: string) {}

  /**
   * Verify every bundle record's lineage hash + signature against its
   * parent's chain hash (parents come from the bundle or the local archive).
   * Fail-closed: any tampered record aborts the import before any insert.
   */
  private async verifyBundleRecords(records: readonly VariantRecord[]): Promise<number> {
    const chainById = new Map<string, string>();
    for (const record of await this.archive.query({ limit: 10_000 })) {
      chainById.set(record.id, record.chainHash);
    }
    let checked = 0;
    for (const record of [...records].sort((a, b) => a.generation - b.generation)) {
      const isRoot = record.id === record.parentId && record.id === ROOT_VARIANT_ID;
      if (!isRoot) {
        const prevHash = chainById.get(record.parentId);
        if (prevHash === undefined) {
          throw new TamperError(`bundle record ${record.id} references unknown parent ${record.parentId}`);
        }
        const unsigned = { ...record } as Partial<VariantRecord>;
        delete unsigned.chainHash;
        delete unsigned.signature;
        const expected = sha256(prevHash + canonicalize(unsigned));
        if (!safeEqual(expected, record.chainHash)) {
          throw new TamperError(`bundle record ${record.id} chain hash mismatch`);
        }
      }
      if (!safeEqual(signChainHash(this.signingSecret, record.chainHash), record.signature)) {
        throw new TamperError(`bundle record ${record.id} signature mismatch`);
      }
      chainById.set(record.id, record.chainHash);
      checked++;
    }
    return checked;
  }

  /**
   * Import a bundle: verify bundleHash + every lineage hash/signature, then
   * insert missing records (existing ids are skipped, not overwritten).
   * Blob contents are re-hashed before storing.
   */
  async import(bundle: ArchiveBundle): Promise<ImportResult> {
    if (bundle.format !== 'rsirals-l4-archive-bundle' || bundle.version !== 1) {
      throw new ValidationError('unsupported bundle format');
    }
    const expected = sha256(
      canonicalize({
        lineage: bundle.lineage,
        records: bundle.records,
        blobs: Object.keys(bundle.blobs).sort(),
      }) + Object.keys(bundle.blobs).sort().map((h) => bundle.blobs[h]).join(''),
    );
    if (!safeEqual(expected, bundle.bundleHash)) {
      throw new TamperError('bundle hash mismatch — bundle was modified after export');
    }
    // blob integrity
    for (const [hash, content] of Object.entries(bundle.blobs)) {
      if (!safeEqual(sha256(content), hash)) {
        throw new TamperError(`bundle blob ${hash} failed content verification`);
      }
    }
    // lineage + signature integrity of every imported record (fail-closed)
    await this.verifyBundleRecords(bundle.records);

    let imported = 0;
    let skipped = 0;
    const existingIds = new Set((await this.archive.query({ limit: 10_000 })).map((r) => r.id));
    const ordered = [...bundle.records].sort((a, b) => a.generation - b.generation);
    for (const record of ordered) {
      if (existingIds.has(record.id)) {
        skipped++;
        continue;
      }
      const files: Record<string, string> = {};
      for (const [path, hash] of Object.entries(record.fileHashes)) {
        const content = bundle.blobs[hash];
        if (content === undefined) {
          throw new TamperError(`bundle missing blob ${hash} for ${record.id}/${path}`);
        }
        files[path] = content;
      }
      await this.archive.insert({
        id: record.id,
        name: record.name,
        parentId: record.parentId,
        files,
        patches: record.patches,
        scores: record.scores,
        compositeScore: record.compositeScore,
        metadata: record.metadata,
        status: record.status,
        createdAt: record.createdAt,
        ...(record.acceptedAt !== undefined ? { acceptedAt: record.acceptedAt } : {}),
        ...(record.rejectionReason !== undefined ? { rejectionReason: record.rejectionReason } : {}),
      });
      imported++;
    }
    return { imported, skipped, rootId: bundle.rootId };
  }
}
