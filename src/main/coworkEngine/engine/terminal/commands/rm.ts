// ============================================================================
// TERMINAL COMMAND ENGINE — rm (remove files / directories)
// ----------------------------------------------------------------------------
// -r recursive (required for directories), -f force (silence missing-file
// errors), -i prints an "interactive mode unavailable" note and proceeds
// (the sandbox has no interactive stdin). The workspace root is refused
// outright. Mutations run after the executor's pre_terminal snapshot.
// ============================================================================

import { parseArgs } from '../args';
import { isRoot, resolvePath } from '../paths';
import type { CommandSpec } from '../types';

export const rmSpec: CommandSpec = {
  name: 'rm',
  summary: 'Remove files or directories (-r recursive, -f force; root is refused)',
  usage: 'rm [-r] [-f] [-i] path ...',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, { flags: ['r', 'f', 'i'], alias: { recursive: 'r', force: 'f' } });
    for (const e of parsed.errors) ctx.stderr(`rm: ${e}`);
    if (parsed.errors.length > 0) return 1;
    if (parsed.positional.length === 0) {
      ctx.stderr('rm: missing operand');
      return 1;
    }

    const recursive = parsed.flags.has('r');
    const force = parsed.flags.has('f');
    if (parsed.flags.has('i')) {
      ctx.stderr('rm: interactive confirmation is unavailable in the sandbox; proceeding');
    }

    let exitCode = 0;
    for (const given of parsed.positional) {
      const abs = resolvePath(ctx.cwd.value, given);
      if (isRoot(abs)) {
        ctx.stderr("rm: refusing to remove the workspace root ('/')");
        exitCode = 1;
        continue;
      }
      const stat = await ctx.vfs.statNode(abs);
      if (!stat.ok) {
        if (!force) {
          ctx.stderr(`rm: cannot remove '${given}': No such file or directory`);
          exitCode = 1;
        }
        continue;
      }
      if (stat.value.isDirectory && !recursive) {
        ctx.stderr(`rm: cannot remove '${given}': Is a directory`);
        exitCode = 1;
        continue;
      }
      const res = await ctx.vfs.deleteNode(abs, { recursive: stat.value.isDirectory });
      if (!res.ok) {
        if (!force || res.error.code !== 'NOT_FOUND') {
          ctx.stderr(`rm: cannot remove '${given}': ${res.error.message}`);
          exitCode = 1;
        }
        continue;
      }
      ctx.mutatedPaths.push(...res.value.deletedPaths);
    }
    return exitCode;
  },
};
