/**
 * Patch revert — inverse-diff application for working-copy recovery
 * (DGM arXiv:2505.22954 keeps rejected experiments disposable; ReHarness
 * arXiv:2610.12668 requires that any applied-but-unaccepted change be
 * reversible). Computes the inverse of a validated unified diff and applies
 * it to the forked HarnessSourceStore; scope-guarded exactly like a forward
 * patch, so a revert can never smuggle edits into forbidden paths.
 */
import { renderDiff, applyDiffText } from '../../core/utils/diff.js';
import { groupChunksByFile, isPureAddition, type DiffChunk } from './diff-util.js';
import { PatchValidationError } from '../errors.js';
import { PatchScopeGuard, type ScopeLimits } from './scope-guard.js';
import type { HarnessSourceStore } from '../ports.js';

export interface RevertResult {
  files: Array<{ path: string; action: 'restored' | 'deleted' | 'rewritten' }>;
  /** Tree hash after the revert (conflict-detection key for follow-ups). */
  revertedTreeHash: string;
}

/**
 * Invert one chunk's diff text: context stays, '+' becomes '-', '-' becomes
 * '+', and the @@ range counts are swapped. The core applier locates hunks
 * by context matching, so approximate range headers still apply correctly.
 */
export function invertChunk(chunk: DiffChunk): string {
  const src = renderDiff(chunk.diff);
  const out: string[] = [];
  if (chunk.oldFile !== undefined) out.push(`+++ ${chunk.oldFile}`);
  if (chunk.newFile !== undefined) out.push(`--- ${chunk.newFile}`);
  for (const line of src.split('\n')) {
    if (line === '' || line.startsWith('---') || line.startsWith('+++')) continue;
    if (line.startsWith('@@')) {
      const m = /^@@\s*-(\d+)(?:,(\d+))?\s*\+(\d+)(?:,(\d+))?\s*@@(.*)$/.exec(line);
      if (m) {
        const a = m[1]!;
        const b = m[2] ?? '1';
        const c = m[3]!;
        const d = m[4] ?? '1';
        out.push(`@@ -${c},${d} +${a},${b} @@${m[5] ?? ''}`);
      } else {
        out.push(line);
      }
      continue;
    }
    if (line.startsWith('+')) out.push('-' + line.slice(1));
    else if (line.startsWith('-')) out.push('+' + line.slice(1));
    else out.push(line);
  }
  return out.join('\n') + '\n';
}

export class PatchReverter {
  private readonly guard: PatchScopeGuard;

  constructor(limits: ScopeLimits) {
    this.guard = new PatchScopeGuard(limits);
  }

  /**
   * Revert an applied patch on a working copy. Files the patch created are
   * deleted; files it modified are rewritten with the inverse hunks.
   */
  async revert(diffText: string, sources: HarnessSourceStore): Promise<RevertResult> {
    // The forward scope guard is authoritative for both directions.
    const scope = this.guard.check(diffText);
    const perFile = groupChunksByFile(scope.chunks);
    const files: RevertResult['files'] = [];

    for (const [file, fileChunks] of perFile) {
      const patchCreatedFile = fileChunks.every(isPureAddition)
        && (await hasFile(sources, file) === false || fileChunks.every((c) => c.oldFile === undefined));
      let current: string | null = null;
      try {
        current = await sources.readFile(file);
      } catch {
        current = null;
      }
      if (current === null) {
        if (patchCreatedFile) {
          // Patch-created file already absent: revert is a no-op, recorded.
          files.push({ path: file, action: 'restored' });
          continue;
        }
        throw new PatchValidationError(`cannot revert ${file}: file missing from working copy`, { file });
      }
      let reverted = current;
      for (const chunk of fileChunks) {
        reverted = applyDiffText(reverted, invertChunk(chunk));
      }
      if (reverted.trim() === '' && patchCreatedFile) {
        await sources.deleteFile(file);
        files.push({ path: file, action: 'deleted' });
      } else {
        await sources.writeFile(file, reverted);
        files.push({ path: file, action: patchCreatedFile ? 'restored' : 'rewritten' });
      }
    }
    return { files, revertedTreeHash: await sources.treeHash() };
  }
}

async function hasFile(sources: HarnessSourceStore, file: string): Promise<boolean> {
  return (await sources.listFiles()).includes(file);
}
