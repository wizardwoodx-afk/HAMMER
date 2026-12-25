// ============================================================================
// TERMINAL COMMAND ENGINE — du (disk usage per directory)
// ----------------------------------------------------------------------------
// Sums file byteSize per directory of a subtree (raw bytes by default,
// -h human-readable). Every directory under each operand is printed with its
// aggregate total, deepest-last ordering by path.
// ============================================================================

import { parseArgs } from '../args';
import { displayPath, normalizePath, resolvePath } from '../paths';
import { humanSize } from '../text';
import type { CommandSpec } from '../types';

export const duSpec: CommandSpec = {
  name: 'du',
  summary: 'Summarize byte totals per directory (-h human-readable)',
  usage: 'du [-h] [path ...]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {
      flags: ['h', 's'],
      alias: { 'human-readable': 'h', summarize: 's' },
    });
    for (const e of parsed.errors) ctx.stderr(`du: ${e}`);
    if (parsed.errors.length > 0) return 1;

    const human = parsed.flags.has('h');
    const summarize = parsed.flags.has('s');
    const paths = parsed.positional.length > 0 ? parsed.positional : ['.'];
    let exitCode = 0;

    for (const given of paths) {
      const abs = resolvePath(ctx.cwd.value, given);
      const stat = await ctx.vfs.statNode(abs);
      if (!stat.ok) {
        ctx.stderr(`du: cannot access '${given}': No such file or directory`);
        exitCode = 1;
        continue;
      }

      if (!stat.value.isDirectory) {
        const size = human ? humanSize(stat.value.byteSize) : String(stat.value.byteSize);
        ctx.stdout(`${size}\t${given}`);
        continue;
      }

      const listing = await ctx.vfs.listDirectory(abs, { recursive: true });
      if (!listing.ok) {
        ctx.stderr(`du: cannot read '${given}': ${listing.error.message}`);
        exitCode = 1;
        continue;
      }

      // Aggregate: every file adds its size to each ancestor directory
      // (and itself) within the operand subtree.
      const totals = new Map<string, number>([[abs, 0]]);
      for (const node of listing.value.nodes) {
        if (node.isDirectory) {
          if (!totals.has(node.path)) totals.set(node.path, 0);
          continue;
        }
        let dir = normalizePath(`${node.path}/..`);
        while (true) {
          totals.set(dir, (totals.get(dir) ?? 0) + node.byteSize);
          if (dir === abs) break;
          const parent = normalizePath(`${dir}/..`);
          if (parent.length < abs.length) break;
          dir = parent;
        }
      }

      const render = (dirAbs: string): void => {
        const total = totals.get(dirAbs) ?? 0;
        const size = human ? humanSize(total) : String(total);
        ctx.stdout(`${size}\t${displayPath(given, abs, dirAbs)}`);
      };
      if (summarize) {
        render(abs);
      } else {
        const dirs = Array.from(totals.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        for (const dir of dirs) render(dir);
      }
    }
    return exitCode;
  },
};
