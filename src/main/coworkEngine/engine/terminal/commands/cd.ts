// ============================================================================
// TERMINAL COMMAND ENGINE — cd / pwd (working directory)
// ----------------------------------------------------------------------------
// cd resolves the target via normalizePath + statNode (directory check),
// supports `cd -` (previous directory, which is printed like bash), updates
// the shared cwd reference, PWD and the previous-directory slot. pwd prints
// the current working directory.
// ============================================================================

import { parseArgs } from '../args';
import { resolvePath } from '../paths';
import type { CommandSpec } from '../types';

export const cdSpec: CommandSpec = {
  name: 'cd',
  summary: "Change the working directory ('..' and '-' supported; no args goes to the workspace root)",
  usage: 'cd [dir | -]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, { flags: ['L', 'P'] });
    for (const e of parsed.errors) ctx.stderr(`cd: ${e}`);
    if (parsed.errors.length > 0) return 2;

    let target: string | null;
    if (parsed.positional.length === 0) {
      target = '/';
    } else if (parsed.positional[0] === '-') {
      const prev = ctx.env.previousCwd();
      if (prev === null) {
        ctx.stderr('cd: no previous working directory (OLDPWD not set)');
        return 1;
      }
      target = prev;
    } else {
      target = parsed.positional[0];
    }

    const abs = resolvePath(ctx.cwd.value, target);
    const stat = await ctx.vfs.statNode(abs);
    if (!stat.ok) {
      ctx.stderr(`cd: no such file or directory: ${target}`);
      return 1;
    }
    if (!stat.value.isDirectory) {
      ctx.stderr(`cd: not a directory: ${target}`);
      return 1;
    }
    ctx.cwd.value = abs;
    ctx.env.setCwd(abs);
    if (parsed.positional[0] === '-') {
      ctx.stdout(abs);
    }
    return 0;
  },
};

export const pwdSpec: CommandSpec = {
  name: 'pwd',
  summary: 'Print the current working directory',
  usage: 'pwd [-L | -P]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, { flags: ['L', 'P'] });
    for (const e of parsed.errors) ctx.stderr(`pwd: ${e}`);
    if (parsed.errors.length > 0) return 2;
    ctx.stdout(ctx.cwd.value);
    return 0;
  },
};
