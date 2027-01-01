// ============================================================================
// TERMINAL COMMAND ENGINE — find (predicate walk)
// ----------------------------------------------------------------------------
// find [path] [-name PATTERN] [-type f|d] [-size +N[kMG]] [-maxdepth N]
// [-mtime ...ignored with a note]. Walks the VFS breadth-first with depth
// tracking via per-level listDirectory calls; -name uses the glob engine
// (dotfiles included, matching find semantics); -size compares byteSize
// against the threshold. Output paths keep the user-supplied start label.
// ============================================================================

import { parseArgs } from '../args';
import { globMatchName } from '../glob';
import { displayPath, resolvePath } from '../paths';
import type { VfsNodeSummary } from '../types';
import type { CommandSpec } from '../types';

const SIZE_UNITS: Record<string, number> = { '': 1, k: 1024, M: 1024 ** 2, G: 1024 ** 3 };

interface Predicates {
  name: string | null;
  type: 'f' | 'd' | null;
  sizeBytes: number | null;
  maxdepth: number | null;
}

function parseSize(raw: string): number | null | 'invalid' {
  const match = /^\+(\d+)([kMG]?)$/.exec(raw);
  if (match === null) return 'invalid';
  const unit = SIZE_UNITS[match[2]] ?? 1;
  return Number.parseInt(match[1], 10) * unit;
}

function matches(node: VfsNodeSummary, preds: Predicates): boolean {
  if (preds.type !== null) {
    if (preds.type === 'f' && node.isDirectory) return false;
    if (preds.type === 'd' && !node.isDirectory) return false;
  }
  if (preds.name !== null && !globMatchName(preds.name, node.name)) return false;
  if (preds.sizeBytes !== null) {
    if (node.isDirectory || node.byteSize <= preds.sizeBytes) return false;
  }
  return true;
}

function sortChildren(nodes: VfsNodeSummary[]): VfsNodeSummary[] {
  return nodes.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

export const findSpec: CommandSpec = {
  name: 'find',
  summary: 'Walk a subtree filtering by -name glob, -type, -size and -maxdepth',
  usage: 'find [path] [-name PATTERN] [-type f|d] [-size +N[kMG]] [-maxdepth N] [-mtime N:ignored]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {
      options: ['name', 'type', 'size', 'maxdepth', 'mtime'],
      alias: { iname: 'name' },
    });
    for (const e of parsed.errors) {
      ctx.stderr(`find: ${e.replace(/^unrecognized option|invalid option --/, 'unknown predicate')}`);
    }
    if (parsed.errors.length > 0) return 1;

    const preds: Predicates = { name: null, type: null, sizeBytes: null, maxdepth: null };
    if (parsed.options.has('name')) preds.name = parsed.options.get('name') ?? '';
    if (parsed.options.has('type')) {
      const raw = parsed.options.get('type') ?? '';
      if (raw !== 'f' && raw !== 'd') {
        ctx.stderr(`find: invalid argument '${raw}' to '-type'`);
        return 1;
      }
      preds.type = raw;
    }
    if (parsed.options.has('size')) {
      const raw = parsed.options.get('size') ?? '';
      const size = parseSize(raw);
      if (size === 'invalid') {
        ctx.stderr(`find: invalid -size argument '${raw}'`);
        return 1;
      }
      preds.sizeBytes = size;
    }
    if (parsed.options.has('maxdepth')) {
      const raw = parsed.options.get('maxdepth') ?? '';
      const value = Number.parseInt(raw, 10);
      if (!Number.isFinite(value) || String(value) !== raw || value < 0) {
        ctx.stderr(`find: invalid argument '${raw}' to '-maxdepth'`);
        return 1;
      }
      preds.maxdepth = value;
    }
    if (parsed.options.has('mtime')) {
      ctx.stderr('find: -mtime is ignored in the VFS sandbox (nodes carry updatedAt; use stat)');
    }

    const startGiven = parsed.positional[0] ?? '.';
    const startAbs = resolvePath(ctx.cwd.value, startGiven);
    const startStat = await ctx.vfs.statNode(startAbs);
    if (!startStat.ok) {
      ctx.stderr(`find: '${startGiven}': No such file or directory`);
      return 1;
    }

    // The start node itself is visited at depth 0.
    if (matches(startStat.value, preds)) {
      ctx.stdout(displayPath(startGiven, startAbs, startAbs));
    }

    // BFS with depth tracking; -maxdepth prunes deeper listings.
    interface Frame {
      readonly abs: string;
      readonly depth: number;
    }
    const queue: Frame[] = [{ abs: startAbs, depth: 0 }];
    while (queue.length > 0) {
      const frame = queue.shift() ?? null;
      if (frame === null) break;
      if (preds.maxdepth !== null && frame.depth >= preds.maxdepth) continue;
      const listing = await ctx.vfs.listDirectory(frame.abs);
      if (!listing.ok) continue;
      for (const child of sortChildren([...listing.value.nodes])) {
        const shown = displayPath(startGiven, startAbs, child.path);
        if (matches(child, preds)) {
          ctx.stdout(shown);
        }
        if (child.isDirectory) {
          queue.push({ abs: child.path, depth: frame.depth + 1 });
        }
      }
    }
    return 0;
  },
};
