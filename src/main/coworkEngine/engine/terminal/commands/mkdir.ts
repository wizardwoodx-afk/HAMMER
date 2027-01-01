// ============================================================================
// TERMINAL COMMAND ENGINE — mkdir / touch (node creation)
// ----------------------------------------------------------------------------
// mkdir -p creates every missing ancestor (existing directories are not an
// error); without -p, existing nodes and missing parents are per-path errors.
// touch creates empty files (origin terminal_write) and prints a timestamp
// note for existing nodes — the VFS derives updatedAt from writes, so there
// is nothing to bump.
// ============================================================================

import { parseArgs } from '../args';
import { normalizePath, resolvePath } from '../paths';
import type { CommandSpec } from '../types';

export const mkdirSpec: CommandSpec = {
  name: 'mkdir',
  summary: 'Create directories (-p creates missing parents)',
  usage: 'mkdir [-p] dir ...',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, { flags: ['p'], alias: { parents: 'p' } });
    for (const e of parsed.errors) ctx.stderr(`mkdir: ${e}`);
    if (parsed.errors.length > 0) return 1;
    if (parsed.positional.length === 0) {
      ctx.stderr('mkdir: missing operand');
      return 1;
    }

    const parents = parsed.flags.has('p');
    let exitCode = 0;
    for (const given of parsed.positional) {
      const abs = resolvePath(ctx.cwd.value, given);
      if (parents) {
        // Create each ancestor from the root down; existing dirs are fine.
        const segments = abs.split('/').filter((s) => s.length > 0);
        let current = '';
        let failed = false;
        for (const segment of segments) {
          current = `${current}/${segment}`;
          const res = await ctx.vfs.createDirectory(normalizePath(current));
          if (!res.ok && res.error.code !== 'ALREADY_EXISTS') {
            ctx.stderr(`mkdir: cannot create directory '${given}': ${res.error.message}`);
            exitCode = 1;
            failed = true;
            break;
          }
          if (res.ok) ctx.mutatedPaths.push(res.value.path);
        }
        if (!failed && segments.length > 0) {
          ctx.mutatedPaths.push(abs);
        }
      } else {
        const res = await ctx.vfs.createDirectory(abs);
        if (!res.ok) {
          const reason =
            res.error.code === 'ALREADY_EXISTS'
              ? 'File exists'
              : res.error.code === 'NOT_FOUND'
                ? 'No such file or directory'
                : res.error.message;
          ctx.stderr(`mkdir: cannot create directory '${given}': ${reason}`);
          exitCode = 1;
          continue;
        }
        ctx.mutatedPaths.push(res.value.path);
      }
    }
    return exitCode;
  },
};

export const touchSpec: CommandSpec = {
  name: 'touch',
  summary: 'Create empty files (existing files get a timestamp note)',
  usage: 'touch file ...',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, { flags: ['c'], alias: { 'no-create': 'c' } });
    for (const e of parsed.errors) ctx.stderr(`touch: ${e}`);
    if (parsed.errors.length > 0) return 1;
    if (parsed.positional.length === 0) {
      ctx.stderr('touch: missing file operand');
      return 1;
    }

    let exitCode = 0;
    for (const given of parsed.positional) {
      const abs = resolvePath(ctx.cwd.value, given);
      const stat = await ctx.vfs.statNode(abs);
      if (stat.ok) {
        if (stat.value.isDirectory) {
          ctx.stderr(`touch: cannot touch '${given}': Is a directory`);
          exitCode = 1;
          continue;
        }
        ctx.stdout(`touch: ${given}: timestamp not changed (VFS updatedAt tracks writes)`);
        continue;
      }
      if (parsed.flags.has('c')) continue; // -c: no create
      const res = await ctx.vfs.writeFile({ path: abs, text: '', origin: 'terminal_write' });
      if (!res.ok) {
        ctx.stderr(`touch: cannot touch '${given}': ${res.error.message}`);
        exitCode = 1;
        continue;
      }
      ctx.mutatedPaths.push(res.value.node.path);
    }
    return exitCode;
  },
};
