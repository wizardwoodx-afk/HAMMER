// ============================================================================
// TERMINAL COMMAND ENGINE — ls (list directory contents)
// ----------------------------------------------------------------------------
// Flags: -l long listing (type-derived mode, size, date, name), -a include
// dotfiles, -h human sizes, -R recursive walk, -1 one-per-line, --color
// accepted (never rendered — the UI owns theming). Directories sort first,
// then files, each alphabetically; column output packs at 80 columns.
// ============================================================================

import type { VfsNodeSummary } from '../types';

import { parseArgs } from '../args';
import { resolvePath } from '../paths';
import { formatLsTime, humanSize, padRight } from '../text';
import type { CommandContext, CommandSpec } from '../types';

const TERMINAL_WIDTH = 80;

function modeString(node: VfsNodeSummary): string {
  return node.isDirectory ? 'drwxr-xr-x' : '-rw-r--r--';
}

function nodeSize(node: VfsNodeSummary): number {
  return node.isDirectory ? 4096 : node.byteSize;
}

/** Sorts directories first, then names alphabetically (byte order). */
function sortNodes(nodes: VfsNodeSummary[]): VfsNodeSummary[] {
  return nodes.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

function visibleNodes(nodes: readonly VfsNodeSummary[], all: boolean): VfsNodeSummary[] {
  const filtered = all ? [...nodes] : nodes.filter((n) => !n.name.startsWith('.'));
  return sortNodes(filtered);
}

function formatLong(nodes: readonly VfsNodeSummary[], human: boolean): string[] {
  if (nodes.length === 0) return [];
  const width = human ? 5 : Math.max(...nodes.map((n) => String(nodeSize(n)).length), 1);
  return nodes.map((n) => {
    const size = human ? humanSize(nodeSize(n)) : String(nodeSize(n)).padStart(width);
    return `${modeString(n)} 1 operator operator ${padRight(size, width + 2)}${formatLsTime(n.updatedAt)} ${n.name}`;
  });
}

function formatEntries(
  nodes: readonly VfsNodeSummary[],
  long: boolean,
  human: boolean,
  onePerLine: boolean,
): string[] {
  if (long) return formatLong(nodes, human);
  const names = nodes.map((n) => n.name);
  if (onePerLine || names.length === 0) return names;
  const maxLen = Math.max(...names.map((n) => n.length));
  if (maxLen > 40) return names;
  const colWidth = maxLen + 2;
  const columns = Math.max(1, Math.floor(TERMINAL_WIDTH / colWidth));
  if (columns <= 1) return names;
  const rows: string[] = [];
  const perColumn = Math.ceil(names.length / columns);
  for (let row = 0; row < perColumn; row += 1) {
    const cells: string[] = [];
    for (let col = 0; col < columns; col += 1) {
      const idx = col * perColumn + row;
      if (idx < names.length) {
        const lastInRow = col === columns - 1 || idx + perColumn >= names.length;
        cells.push(lastInRow ? names[idx] : padRight(names[idx], colWidth));
      }
    }
    rows.push(cells.join('').trimEnd());
  }
  return rows;
}

async function listVisible(
  ctx: CommandContext,
  absPath: string,
  all: boolean,
): Promise<VfsNodeSummary[] | string> {
  const res = await ctx.vfs.listDirectory(absPath);
  if (!res.ok) return res.error.message;
  return visibleNodes(res.value.nodes, all);
}

async function runRecursive(
  ctx: CommandContext,
  givenPath: string,
  absPath: string,
  all: boolean,
  long: boolean,
  human: boolean,
  first: boolean,
): Promise<void> {
  const nodes = await listVisible(ctx, absPath, all);
  if (typeof nodes === 'string') {
    ctx.stderr(`ls: cannot access '${givenPath}': ${nodes}`);
    return;
  }
  if (!first) ctx.stdout('');
  ctx.stdout(`${givenPath}:`);
  for (const line of formatEntries(nodes, long, human, false)) ctx.stdout(line);
  const label = givenPath.replace(/\/+$/, '');
  for (const node of nodes) {
    if (node.isDirectory) {
      await runRecursive(ctx, label === '' ? `/${node.name}` : `${label}/${node.name}`, node.path, all, long, human, false);
    }
  }
}

export const lsSpec: CommandSpec = {
  name: 'ls',
  aliases: ['ll'],
  summary: 'List directory contents (dirs first; -l long, -a all, -h human, -R recursive)',
  usage: 'ls [-l] [-a] [-h] [-R] [-1] [--color=never] [path ...]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {
      flags: ['l', 'a', 'h', 'R', '1'],
      options: ['color'],
      alias: { all: 'a', 'human-readable': 'h', recursive: 'R' },
    });
    for (const e of parsed.errors) ctx.stderr(`ls: ${e}`);
    if (parsed.errors.length > 0) return 2;

    const long = parsed.flags.has('l');
    const all = parsed.flags.has('a');
    const human = parsed.flags.has('h');
    const recursive = parsed.flags.has('R');
    const onePerLine = parsed.flags.has('1');
    const paths = parsed.positional.length > 0 ? parsed.positional : ['.'];
    const showHeaders = recursive || paths.length > 1;
    let exitCode = 0;
    let firstTop = true;

    for (const given of paths) {
      const abs = resolvePath(ctx.cwd.value, given);
      const stat = await ctx.vfs.statNode(abs);
      if (!stat.ok) {
        ctx.stderr(`ls: cannot access '${given}': No such file or directory`);
        exitCode = 2;
        continue;
      }
      if (stat.value.isDirectory) {
        if (recursive) {
          await runRecursive(ctx, given.replace(/\/+$/, '') || '/', abs, all, long, human, firstTop);
        } else {
          const nodes = await listVisible(ctx, abs, all);
          if (typeof nodes === 'string') {
            ctx.stderr(`ls: cannot access '${given}': ${nodes}`);
            exitCode = 2;
            firstTop = false;
            continue;
          }
          if (showHeaders) ctx.stdout(`${given.replace(/\/+$/, '') || '/'}:`);
          for (const line of formatEntries(nodes, long, human, onePerLine)) ctx.stdout(line);
        }
      } else {
        // Plain file operand: print its entry (basename when path-qualified).
        const name = given.includes('/') ? (given.replace(/\/+$/, '').split('/').pop() ?? given) : given;
        if (long) {
          for (const line of formatLong([{ ...stat.value, name }], human)) ctx.stdout(line);
        } else {
          ctx.stdout(name);
        }
      }
      firstTop = false;
    }
    return exitCode;
  },
};
