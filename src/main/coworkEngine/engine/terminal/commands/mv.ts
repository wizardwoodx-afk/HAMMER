// ============================================================================
// TERMINAL COMMAND ENGINE — mv / cp (move and copy)
// ----------------------------------------------------------------------------
// mv maps onto moveNode (into-directory semantics when the target is an
// existing directory; file targets are overwritten POSIX-style: an existing
// destination is deleted first). cp copies bytes via readNodeBytes +
// writeFile (origin terminal_write); -r walks directory trees with the
// recursive listing and mirrors the structure under the destination.
// ============================================================================

import { parseArgs } from '../args';
import { basename, joinPath, rebasePath, resolvePath } from '../paths';
import { toBase64 } from '../text';
import type { CommandContext, CommandSpec } from '../types';

interface MovePlan {
  readonly fromAbs: string;
  readonly toAbs: string;
  readonly fromGiven: string;
  readonly toGiven: string;
}

/** Resolves src...dst operand lists into concrete moves (POSIX semantics). */
async function planMoves(ctx: CommandContext, operands: readonly string[]): Promise<MovePlan[] | 'usage'> {
  if (operands.length < 2) return 'usage';
  const sources = operands.slice(0, -1);
  const destGiven = operands[operands.length - 1];
  const destAbs = resolvePath(ctx.cwd.value, destGiven);
  const destStat = await ctx.vfs.statNode(destAbs);

  if (destStat.ok && destStat.value.isDirectory) {
    return sources.map((src) => {
      const fromAbs = resolvePath(ctx.cwd.value, src);
      return {
        fromAbs,
        toAbs: joinPath(destAbs, basename(fromAbs)),
        fromGiven: src,
        toGiven: `${destGiven.replace(/\/+$/, '')}/${basename(fromAbs)}`,
      };
    });
  }
  if (sources.length > 1) return 'usage';
  const fromAbs = resolvePath(ctx.cwd.value, sources[0]);
  return [{ fromAbs, toAbs: destAbs, fromGiven: sources[0], toGiven: destGiven }];
}

export const mvSpec: CommandSpec = {
  name: 'mv',
  summary: 'Move or rename nodes (target directory absorbs; files overwrite)',
  usage: 'mv [-f] source ... target',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, { flags: ['f', 'n'], alias: { force: 'f' } });
    for (const e of parsed.errors) ctx.stderr(`mv: ${e}`);
    if (parsed.errors.length > 0) return 1;

    const plan = await planMoves(ctx, parsed.positional);
    if (plan === 'usage') {
      if (parsed.positional.length < 2) {
        ctx.stderr(`mv: missing destination file operand after '${parsed.positional[0] ?? 'mv'}'`);
      } else {
        ctx.stderr(`mv: target '${parsed.positional[parsed.positional.length - 1]}' is not a directory`);
      }
      return 1;
    }

    let exitCode = 0;
    for (const move of plan) {
      const srcStat = await ctx.vfs.statNode(move.fromAbs);
      if (!srcStat.ok) {
        ctx.stderr(`mv: cannot stat '${move.fromGiven}': No such file or directory`);
        exitCode = 1;
        continue;
      }
      // POSIX overwrite: clear an existing destination file, then move.
      const destStat = await ctx.vfs.statNode(move.toAbs);
      if (destStat.ok && !destStat.value.isDirectory && move.toAbs !== move.fromAbs) {
        const removed = await ctx.vfs.deleteNode(move.toAbs);
        if (removed.ok) ctx.mutatedPaths.push(...removed.value.deletedPaths);
      }
      const res = await ctx.vfs.moveNode(move.fromAbs, move.toAbs);
      if (!res.ok) {
        const reason =
          res.error.code === 'ALREADY_EXISTS'
            ? 'target exists'
            : res.error.code === 'NOT_FOUND'
              ? 'No such file or directory'
              : res.error.message;
        ctx.stderr(`mv: cannot move '${move.fromGiven}' to '${move.toGiven}': ${reason}`);
        exitCode = 1;
        continue;
      }
      ctx.mutatedPaths.push(move.fromAbs, res.value.node.path);
    }
    return exitCode;
  },
};

export const cpSpec: CommandSpec = {
  name: 'cp',
  summary: 'Copy files (-r for directory trees); overwrites existing files',
  usage: 'cp [-r] source ... target',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {
      flags: ['r'],
      alias: { recursive: 'r' },
    });
    for (const e of parsed.errors) ctx.stderr(`cp: ${e}`);
    if (parsed.errors.length > 0) return 1;

    const recursive = parsed.flags.has('r');
    const plan = await planMoves(ctx, parsed.positional);
    if (plan === 'usage') {
      if (parsed.positional.length < 2) {
        ctx.stderr(`cp: missing destination file operand after '${parsed.positional[0] ?? 'cp'}'`);
      } else {
        ctx.stderr(`cp: target '${parsed.positional[parsed.positional.length - 1]}' is not a directory`);
      }
      return 1;
    }

    let exitCode = 0;
    for (const copy of plan) {
      const srcStat = await ctx.vfs.statNode(copy.fromAbs);
      if (!srcStat.ok) {
        ctx.stderr(`cp: cannot stat '${copy.fromGiven}': No such file or directory`);
        exitCode = 1;
        continue;
      }
      if (srcStat.value.isDirectory && !recursive) {
        ctx.stderr(`cp: -r not specified; omitting directory '${copy.fromGiven}'`);
        exitCode = 1;
        continue;
      }
      if (srcStat.value.isDirectory) {
        const ok = await copyTree(ctx, copy.fromAbs, copy.toAbs);
        if (!ok) exitCode = 1;
        continue;
      }
      const ok = await copyFile(ctx, copy.fromAbs, copy.toAbs);
      if (!ok) {
        ctx.stderr(`cp: cannot create '${copy.toGiven}': copy failed`);
        exitCode = 1;
      }
    }
    return exitCode;
  },
};

async function copyFile(ctx: CommandContext, fromAbs: string, toAbs: string): Promise<boolean> {
  const read = await ctx.vfs.readNodeBytes(fromAbs);
  if (!read.ok) return false;
  const written = await ctx.vfs.writeFile({
    path: toAbs,
    base64: toBase64(read.value.bytes),
    origin: 'terminal_write',
  });
  if (!written.ok) return false;
  ctx.mutatedPaths.push(written.value.node.path);
  return true;
}

async function copyTree(ctx: CommandContext, fromAbs: string, toAbs: string): Promise<boolean> {
  const listing = await ctx.vfs.listDirectory(fromAbs, { recursive: true });
  if (!listing.ok) return false;
  const created = await ctx.vfs.createDirectory(toAbs);
  if (created.ok) ctx.mutatedPaths.push(created.value.path);

  const nodes = [...listing.value.nodes].sort((a, b) => a.path.length - b.path.length);
  for (const node of nodes) {
    const target = rebasePath(node.path, fromAbs, toAbs);
    if (node.isDirectory) {
      const res = await ctx.vfs.createDirectory(target);
      if (res.ok) ctx.mutatedPaths.push(res.value.path);
    } else {
      const ok = await copyFile(ctx, node.path, target);
      if (!ok) return false;
    }
  }
  return true;
}
