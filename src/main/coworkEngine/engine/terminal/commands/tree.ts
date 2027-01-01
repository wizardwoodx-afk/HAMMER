// ============================================================================
// TERMINAL COMMAND ENGINE — tree (depth-limited subtree view)
// ----------------------------------------------------------------------------
// Unicode box-drawing branches, directories first (matching ls), -L N depth
// limit (default 3), -a includes dotfiles, footer counts the printed nodes.
// ============================================================================

import { parseArgs } from '../args';
import { displayPath, resolvePath } from '../paths';
import type { VfsNodeSummary } from '../types';
import type { CommandContext, CommandSpec } from '../types';

interface TreeCounters {
  directories: number;
  files: number;
}

function sortNodes(nodes: VfsNodeSummary[]): VfsNodeSummary[] {
  return nodes.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

async function walk(
  ctx: CommandContext,
  abs: string,
  prefix: string,
  depth: number,
  limit: number,
  all: boolean,
  counters: TreeCounters,
): Promise<void> {
  if (depth >= limit) return;
  const listing = await ctx.vfs.listDirectory(abs);
  if (!listing.ok) return;
  const visible = all ? [...listing.value.nodes] : listing.value.nodes.filter((n) => !n.name.startsWith('.'));
  const nodes = sortNodes(visible);

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const isLast = i === nodes.length - 1;
    const branch = isLast ? '└── ' : '├── ';
    ctx.stdout(`${prefix}${branch}${node.name}${node.isDirectory ? '/' : ''}`);
    if (node.isDirectory) {
      counters.directories += 1;
      await walk(ctx, node.path, `${prefix}${isLast ? '    ' : '│   '}`, depth + 1, limit, all, counters);
    } else {
      counters.files += 1;
    }
  }
}

export const treeSpec: CommandSpec = {
  name: 'tree',
  summary: 'Draw a depth-limited subtree (-L N, default 3; -a shows dotfiles)',
  usage: 'tree [-a] [-L N] [path]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {
      flags: ['a'],
      options: ['L'],
      alias: { all: 'a', depth: 'L' },
    });
    for (const e of parsed.errors) ctx.stderr(`tree: ${e}`);
    if (parsed.errors.length > 0) return 1;

    let limit = 3;
    if (parsed.options.has('L')) {
      const raw = parsed.options.get('L') ?? '';
      const value = Number.parseInt(raw, 10);
      if (!Number.isFinite(value) || String(value) !== raw || value < 0) {
        ctx.stderr(`tree: Invalid depth '${raw}'`);
        return 1;
      }
      limit = value;
    }

    const given = parsed.positional[0] ?? '.';
    const abs = resolvePath(ctx.cwd.value, given);
    const stat = await ctx.vfs.statNode(abs);
    if (!stat.ok) {
      ctx.stderr(`tree: ${given}: No such file or directory`);
      return 1;
    }
    if (!stat.value.isDirectory) {
      ctx.stderr(`tree: ${given}: Not a directory`);
      return 1;
    }

    ctx.stdout(displayPath(given, abs, abs));
    const counters: TreeCounters = { directories: 0, files: 0 };
    await walk(ctx, abs, '', 0, limit, parsed.flags.has('a'), counters);
    ctx.stdout('');
    ctx.stdout(
      `${counters.directories} director${counters.directories === 1 ? 'y' : 'ies'}, ` +
        `${counters.files} file${counters.files === 1 ? '' : 's'}`,
    );
    return 0;
  },
};
