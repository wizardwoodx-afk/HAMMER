// ============================================================================
// WORKSPACE SEARCH — filename matching with optional content grep
// ----------------------------------------------------------------------------
// Filename matching is always on: exact-name hits outrank prefix hits, which
// outrank substring hits (100 / 80 / 60), with a lower 30-point tier for
// matches found only in the containing path. When contentSearch is enabled,
// small text files are additionally line-scanned (case-insensitive) and each
// matching file scores 40 + a hit-count bonus capped at 10 — so a pure
// content hit can never outrank even a substring name match.
//
// Binary files are skipped during content scans using the persisted
// classification (structuralKind), with a NUL-byte heuristic fallback for
// unclassified nodes.
// ============================================================================

import { getVfsPorts, type VfsRepository } from './types';
function repo(): VfsRepository { return getVfsPorts().repo; }
import type { VfsNodeSummary } from '../shared/apiContracts';
import { err, ok, type Result, Errors } from './types';
import { naturalCompare } from './path-utils';
import {
  childCountsByParentId,
  guardVfs,
  toNodeSummary,
  toUserPath,
  type ClassifiableNode,
} from './nodes';
import { decodeTextBytes } from './blobs';

/** Files above this size are excluded from content scans. */
const CONTENT_SEARCH_MAX_BYTES = 512 * 1024;
/** Per-file content hits collected before stopping the line scan. */
const CONTENT_HITS_PER_FILE = 50;
/** Hit-count bonus cap added to the base content score of 40. */
const CONTENT_BONUS_CAP = 10;

export interface SearchOptions {
  contentSearch?: boolean;
  limit?: number;
}

/** Name-match rank tiers. */
const RANK_EXACT = 100;
const RANK_PREFIX = 80;
const RANK_CONTAINS = 60;
const RANK_PATH_CONTAINS = 30;
const RANK_CONTENT_BASE = 40;

interface ContentHit {
  path: string;
  line: number;
  preview: string;
}

interface ScoredNode {
  node: ClassifiableNode;
  score: number;
}

/** Structural kinds whose bytes may hold scannable text. */
function isTextualKind(structuralKind: string): boolean {
  return structuralKind === 'text' || structuralKind === 'unknown';
}

/**
 * Line-scan a file's decoded content for a case-insensitive query,
 * collecting up to CONTENT_HITS_PER_FILE {line, preview} records.
 */
async function scanContentHits(node: ClassifiableNode, needle: string): Promise<ContentHit[]> {
  if (node.isDirectory || node.blobId === null || node.byteSize > CONTENT_SEARCH_MAX_BYTES) {
    return [];
  }
  const classification = node.classification ?? null;
  if (classification !== null && !isTextualKind(classification.structuralKind)) {
    return [];
  }
  const blob = await repo().fileBlob.findUnique({ where: { id: node.blobId } });
  if (blob === null) return [];
  const decoded = decodeTextBytes(new Uint8Array(blob.content));
  if (decoded.text === null) return [];

  const hits: ContentHit[] = [];
  const path = toUserPath(node.workspaceId, node.path);
  const lines = decoded.text.split('\n');
  for (let i = 0; i < lines.length && hits.length < CONTENT_HITS_PER_FILE; i += 1) {
    const line = lines[i];
    const at = line.toLowerCase().indexOf(needle);
    if (at === -1) continue;
    const start = Math.max(0, at - 48);
    const preview = line
      .slice(start, at + needle.length + 96)
      .trim()
      .slice(0, 160);
    hits.push({ path, line: i + 1, preview });
  }
  return hits;
}

/**
 * Search a workspace. Filename matching always applies; pass
 * { contentSearch: true } to additionally grep small text files. Results are
 * VfsNodeSummary records ordered by rank (name match > content hits), then
 * path.
 */
export async function searchWorkspace(
  workspaceId: string,
  query: string,
  opts: SearchOptions = {},
): Promise<Result<VfsNodeSummary[]>> {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return err(Errors.invalidInput('Search query must be non-empty.', 'query'));
  }
  if (trimmed.length > 256) {
    return err(Errors.invalidInput('Search query exceeds 256 characters.', 'query'));
  }
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const contentSearch = opts.contentSearch ?? false;

  return guardVfs(async () => {
    const workspace = await repo().workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true },
    });
    if (workspace === null) return err(Errors.notFound('Workspace', workspaceId));

    const nodes = await repo().vfsNode.findMany({
      where: { workspaceId },
      include: { classification: true },
    });
    const needle = trimmed.toLowerCase();

    const scored: ScoredNode[] = [];
    for (const node of nodes) {
      const nameLower = node.name.toLowerCase();
      const pathLower = toUserPath(workspaceId, node.path).toLowerCase();
      let rank = 0;
      if (nameLower === needle) rank = RANK_EXACT;
      else if (nameLower.startsWith(needle)) rank = RANK_PREFIX;
      else if (nameLower.includes(needle)) rank = RANK_CONTAINS;
      else if (pathLower.includes(needle)) rank = RANK_PATH_CONTAINS;

      let contentScore = 0;
      if (contentSearch) {
        const hits = await scanContentHits(node, needle);
        if (hits.length > 0) contentScore = RANK_CONTENT_BASE + Math.min(hits.length, CONTENT_BONUS_CAP);
      }

      const score = rank + contentScore;
      if (score > 0) scored.push({ node, score });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const cmp = naturalCompare(a.node.path, b.node.path);
      return cmp !== 0 ? cmp : a.node.path < b.node.path ? -1 : 1;
    });

    const counts = childCountsByParentId(nodes);
    return ok(
      scored.slice(0, limit).map(({ node }) =>
        toNodeSummary(node, node.isDirectory ? (counts.get(node.id) ?? 0) : null),
      ),
    );
  });
}
