/**
 * VariantComparer — structural diff between two archived variants' harness
 * source trees (DGM arXiv:2505.22954 audit surface; feeds HITL review so a
 * human sees exactly what changed before approving a high-risk patch).
 * Uses the content-addressed blob store: unchanged files never decoded,
 * changed files diffed line-by-line via core diffLines.
 */
import { diffLines, renderDiff, type DiffHunk, type UnifiedDiff } from '../../core/utils/diff.js';
import { ValidationError } from '../../core/errors/index.js';
import type { VariantArchive } from './variant-archive.js';

export interface FileChange {
  path: string;
  change: 'added' | 'removed' | 'modified';
  addedLines: number;
  removedLines: number;
}

export interface VariantDiff {
  fromVariantId: string;
  toVariantId: string;
  /** From-variant tree hash for audit provenance. */
  fromTreeHash: string;
  toTreeHash: string;
  changes: FileChange[];
  added: number;
  removed: number;
  modified: number;
}

export interface DiffDetailOptions {
  /** Include unified diff text per modified file (for HITL rendering). */
  withDiffs?: boolean;
  /** Context lines around changes (default 3). */
  context?: number;
  /** Max modified files rendered with unified diffs (default 20). */
  maxDiffFiles?: number;
}

export interface DetailedVariantDiff extends VariantDiff {
  /** Unified diffs per modified file (only when withDiffs). */
  fileDiffs: Record<string, string>;
}

export class VariantComparer {
  constructor(private readonly archive: VariantArchive) {}

  /** Structural diff of two variants' file trees (by blob content hash). */
  async compare(fromVariantId: string, toVariantId: string): Promise<VariantDiff> {
    const from = await this.archive.require(fromVariantId);
    const to = await this.archive.require(toVariantId);
    const changes: FileChange[] = [];
    const paths = new Set([...Object.keys(from.fileHashes), ...Object.keys(to.fileHashes)]);
    for (const path of [...paths].sort()) {
      const a = from.fileHashes[path];
      const b = to.fileHashes[path];
      if (a === b) continue; // identical content (or missing in both)
      if (a !== undefined && b === undefined) {
        changes.push({ path, change: 'removed', addedLines: 0, removedLines: await lineCount(this.archive, a) });
      } else if (a === undefined && b !== undefined) {
        changes.push({ path, change: 'added', addedLines: await lineCount(this.archive, b), removedLines: 0 });
      } else {
        const [oldText, newText] = await Promise.all([
          this.archive.blobs.get(a!),
          this.archive.blobs.get(b!),
        ]);
        const hunks = diffLines(oldText, newText, 0);
        const added = hunks.reduce((acc, h) => acc + h.lines.filter((l) => l.startsWith('+')).length, 0);
        const removed = hunks.reduce((acc, h) => acc + h.lines.filter((l) => l.startsWith('-')).length, 0);
        changes.push({ path, change: 'modified', addedLines: added, removedLines: removed });
      }
    }
    return {
      fromVariantId,
      toVariantId,
      fromTreeHash: from.treeHash,
      toTreeHash: to.treeHash,
      changes,
      added: changes.filter((c) => c.change === 'added').length,
      removed: changes.filter((c) => c.change === 'removed').length,
      modified: changes.filter((c) => c.change === 'modified').length,
    };
  }

  /**
   * Compare with per-file unified diff texts. Refuses absurdly large
   * renderings unless explicitly forced (HITL surfaces stay readable).
   */
  async compareDetailed(
    fromVariantId: string,
    toVariantId: string,
    options: DiffDetailOptions = {},
  ): Promise<DetailedVariantDiff> {
    const base = await this.compare(fromVariantId, toVariantId);
    const fileDiffs: Record<string, string> = {};
    if (options.withDiffs) {
      const context = options.context ?? 3;
      const maxDiffFiles = options.maxDiffFiles ?? 20;
      if (base.modified > maxDiffFiles) {
        throw new ValidationError(`${base.modified} modified files exceed diff-render limit ${maxDiffFiles}; raise maxDiffFiles explicitly`);
      }
      const fromRec = await this.archive.require(fromVariantId);
      const toRec = await this.archive.require(toVariantId);
      for (const change of base.changes) {
        if (change.change !== 'modified') continue;
        const oldText = await this.archive.blobs.get(fromRec.fileHashes[change.path]!);
        const newText = await this.archive.blobs.get(toRec.fileHashes[change.path]!);
        const hunks = diffLines(oldText, newText, context);
        const diff: UnifiedDiff = { hunks };
        fileDiffs[change.path] = renderDiff(diff);
      }
    }
    return { ...base, fileDiffs };
  }
}

async function lineCount(archive: VariantArchive, hash: string): Promise<number> {
  const content = await archive.blobs.get(hash);
  return content === '' ? 0 : content.split('\n').length - (content.endsWith('\n') ? 1 : 0);
}

export type { DiffHunk };
