/**
 * Diff utilities shared by the patching pipeline: thin re-exports over the
 * core unified-diff engine plus per-file hunk grouping (a single proposal
 * may carry hunks for several files under one `--- / +++` pair, or we treat
 * header paths as the file key).
 */
import { parseDiff, applyDiff, type DiffHunk, type UnifiedDiff } from '../../core/utils/diff.js';

export { parseDiff, applyDiff };
export type { DiffHunk, UnifiedDiff };

/** Normalize a diff header path: strip a/ b/ prefixes and quoting. */
export function normalizeDiffPathSafe(p: string): string {
  return p
    .replace(/^[ab]\//, '')
    .replace(/^"|"$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .trim();
}

/**
 * Group hunks into per-file pseudo-diffs. With plain unified diffs each
 * `---/+++` pair precedes its hunks, but the core parser keeps a single
 * header; here we associate hunks to the header files, or split by explicit
 * per-hunk file headers when present.
 */
export function groupHunksByFile(diff: UnifiedDiff, headerFiles: ReadonlySet<string>): Map<string, UnifiedDiff> {
  const out = new Map<string, UnifiedDiff>();
  const primary = [...headerFiles][0] ?? 'unknown';
  for (const hunk of diff.hunks) {
    const file = hunk.header ? extractFileFromHeader(hunk.header) ?? primary : primary;
    const existing = out.get(file);
    if (existing) existing.hunks.push(hunk);
    else out.set(file, { hunks: [hunk] });
  }
  return out;
}

/** Extract a file path from a hunk header's trailing context (git-style). */
function extractFileFromHeader(header: string): string | null {
  const m = /(?:^|\s)([\w./-]+\.(?:ts|tsx|js|mjs|json|yaml|yml|md|txt))(?:\s|$)/.exec(header);
  return m ? normalizeDiffPathSafe(m[1]!) : null;
}

/**
 * Group parsed multi-file chunks by target path, preserving order. A header
 * pair's `/dev/null` side is a creation/deletion marker, never a real target:
 * deletions are grouped under their old file, creations under their new one.
 */
export function groupChunksByFile(chunks: readonly DiffChunk[]): Map<string, DiffChunk[]> {
  const byFile = new Map<string, DiffChunk[]>();
  for (const chunk of chunks) {
    const newPath = chunk.newFile === undefined ? undefined : normalizeDiffPathSafe(chunk.newFile);
    const oldPath = chunk.oldFile === undefined ? undefined : normalizeDiffPathSafe(chunk.oldFile);
    const raw = newPath !== undefined && newPath !== '/dev/null' ? newPath : oldPath ?? newPath ?? 'unknown';
    const file = normalizeDiffPathSafe(raw);
    const list = byFile.get(file) ?? [];
    list.push(chunk);
    byFile.set(file, list);
  }
  return byFile;
}

/** True when a chunk only ADDS lines (no deletions/context to a base file). */
export function isPureAddition(chunk: DiffChunk): boolean {
  return chunk.diff.hunks.every(
    (h) => h.oldStart === 0 && !h.lines.some((l) => l.startsWith('-') || l.startsWith(' ')),
  );
}

export interface DiffChunk {
  oldFile?: string;
  newFile?: string;
  diff: UnifiedDiff;
}

/**
 * Parse a possibly multi-file unified diff: split on `--- / +++` header
 * pairs, parse each chunk with the core parser, and keep per-file hunks
 * separate so scope checks and dry-runs see every touched file.
 */
export function parseMultiFileDiff(text: string): DiffChunk[] {
  const lines = text.split('\n');
  const chunks: DiffChunk[] = [];
  let current: string[] | null = null;
  let currentOld: string | undefined;
  let currentNew: string | undefined;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const isHeader = line.startsWith('--- ') && i + 1 < lines.length && lines[i + 1]!.startsWith('+++ ');
    if (isHeader) {
      if (current) {
        chunks.push(finishChunk(current, currentOld, currentNew));
      }
      current = [];
      currentOld = line.slice(4);
      currentNew = lines[i + 1]!.slice(4);
      current.push(line, lines[i + 1]!);
      i += 2;
      continue;
    }
    if (current) current.push(line);
    i++;
  }
  if (current) chunks.push(finishChunk(current, currentOld, currentNew));
  return chunks;
}

function finishChunk(lines: string[], oldFile?: string, newFile?: string): DiffChunk {
  return { oldFile, newFile, diff: parseDiff(lines.join('\n')) };
}

/**
 * Apply every chunk cumulatively against the working store, in order.
 * Returns the list of files actually modified (per chunk header).
 */
export async function applyChunksToStore(
  chunks: readonly DiffChunk[],
  readFile: (path: string) => Promise<string>,
  writeFile: (path: string, content: string) => Promise<void>,
): Promise<string[]> {
  const touchedInOrder: string[] = [];
  const byFile = groupChunksByFile(chunks);
  for (const [file, fileChunks] of byFile) {
    let content = '';
    try {
      content = await readFile(file);
    } catch {
      // pure-addition chunks create the file
      content = '';
    }
    for (const chunk of fileChunks) {
      content = applyDiff(content, chunk.diff);
    }
    await writeFile(file, content);
    touchedInOrder.push(file);
  }
  return touchedInOrder;
}
