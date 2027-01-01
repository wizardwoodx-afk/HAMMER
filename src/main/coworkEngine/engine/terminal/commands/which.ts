// ============================================================================
// TERMINAL COMMAND ENGINE — whoami / which / env (session identity & lookup)
// ----------------------------------------------------------------------------
// whoami prints the session user (operator). which resolves names against
// the builtin registry (aliases included; sandboxed commands are flagged).
// env prints the sorted per-session variable snapshot.
// ============================================================================

import { SANDBOXED_NOTICE_NAMES } from './sandboxed';
import { parseArgs } from '../args';
import type { CommandSpec } from '../types';

export const whoamiSpec: CommandSpec = {
  name: 'whoami',
  summary: 'Print the effective session user (operator)',
  usage: 'whoami',
  async execute(ctx) {
    ctx.stdout(ctx.env.get('USER') ?? 'operator');
    return 0;
  },
};

export const whichSpec: CommandSpec = {
  name: 'which',
  summary: 'Resolve command names against the cowork-sh builtin registry',
  usage: 'which command ...',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, { flags: ['a'] });
    for (const e of parsed.errors) ctx.stderr(`which: ${e}`);
    if (parsed.errors.length > 0) return 2;
    if (parsed.positional.length === 0) {
      ctx.stderr('which: missing operand');
      return 1;
    }

    let exitCode = 0;
    for (const name of parsed.positional) {
      const spec = ctx.registry.get(name);
      if (spec === null) {
        ctx.stderr(`which: no ${name} in (/usr/local/bin:/usr/bin:/bin)`);
        exitCode = 1;
        continue;
      }
      const aliasNote = spec.name !== name ? ` (alias of ${spec.name})` : '';
      const sandboxedNote = SANDBOXED_NOTICE_NAMES.has(spec.name) ? ' [sandboxed: prints guidance]' : '';
      ctx.stdout(`${name} is an cowork-sh builtin${aliasNote}${sandboxedNote}`);
    }
    return exitCode;
  },
};

export const envSpec: CommandSpec = {
  name: 'env',
  summary: 'Print the session environment (sorted KEY=value pairs)',
  usage: 'env',
  async execute(ctx) {
    if (ctx.args.length > 0) {
      ctx.stderr("env: running commands with a modified environment is not supported; use 'NAME=value command'");
      return 1;
    }
    for (const [key, value] of ctx.env.snapshot()) {
      ctx.stdout(`${key}=${value}`);
    }
    return 0;
  },
};
