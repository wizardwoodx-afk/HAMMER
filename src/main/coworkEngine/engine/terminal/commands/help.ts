// ============================================================================
// TERMINAL COMMAND ENGINE — help (command reference)
// ----------------------------------------------------------------------------
// Grouped command table built from the live registry plus shell feature and
// keyboard hints. `help <command>` prints usage + summary for one command
// (sandboxed commands show their guidance note).
// ============================================================================

import { SANDBOXED_NOTICE_NAMES } from './sandboxed';
import { parseArgs } from '../args';
import type { CommandSpec } from '../types';

const GROUPS: ReadonlyArray<{ title: string; names: readonly string[] }> = [
  {
    title: 'NAVIGATION & INSPECTION',
    names: ['cd', 'pwd', 'ls', 'tree', 'find', 'du', 'stat', 'file', 'history'],
  },
  {
    title: 'FILE OPERATIONS',
    names: ['cat', 'head', 'tail', 'touch', 'mkdir', 'cp', 'mv', 'rm'],
  },
  {
    title: 'ARCHIVES',
    names: ['tar', 'zip', 'unzip'],
  },
  {
    title: 'TEXT PROCESSING',
    names: ['echo', 'grep', 'sort', 'uniq', 'cut', 'sed', 'wc', 'diff', 'sha256sum', 'sha1sum', 'md5sum', 'base64', 'awk', 'jq', 'nl', 'tee', 'column', 'seq', 'basename', 'dirname'],
  },
  {
    title: 'SESSION & SYSTEM',
    names: ['date', 'whoami', 'which', 'env', 'clear', 'help'],
  },
];

function renderGroup(
  ctx: Parameters<CommandSpec['execute']>[0],
  title: string,
  specs: readonly CommandSpec[],
): void {
  if (specs.length === 0) return;
  ctx.stdout(title);
  const width = Math.max(...specs.map((s) => s.name.length)) + 2;
  for (const spec of specs) {
    ctx.stdout(`  ${spec.name.padEnd(width)}${spec.summary}`);
  }
  ctx.stdout('');
}

export const helpSpec: CommandSpec = {
  name: 'help',
  summary: 'Show the grouped command reference and shell hints',
  usage: 'help [command]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {});
    for (const e of parsed.errors) ctx.stderr(`help: ${e}`);
    if (parsed.errors.length > 0) return 1;

    const all = ctx.registry.list();
    const byName = new Map(all.map((spec) => [spec.name, spec]));

    if (parsed.positional.length > 0) {
      const query = parsed.positional[0];
      const spec = ctx.registry.get(query);
      if (spec === null) {
        ctx.stderr(`help: no help topics match '${query}'`);
        return 1;
      }
      ctx.stdout(`${spec.name}${spec.aliases && spec.aliases.length > 0 ? ` (aliases: ${spec.aliases.join(', ')})` : ''}`);
      ctx.stdout(`  usage: ${spec.usage}`);
      ctx.stdout(`  ${spec.summary}`);
      if (SANDBOXED_NOTICE_NAMES.has(spec.name)) {
        ctx.stdout('  (sandboxed: prints guidance instead of executing; exit code 1)');
      }
      return 0;
    }

    ctx.stdout('cowork-sh — sandboxed command engine (workspace VFS, POSIX-ish)');
    ctx.stdout('');
    for (const group of GROUPS) {
      const specs = group.names
        .map((name) => byName.get(name))
        .filter((spec): spec is CommandSpec => spec !== undefined);
      renderGroup(ctx, group.title, specs);
    }
    const sandboxed = all.filter((spec) => SANDBOXED_NOTICE_NAMES.has(spec.name));
    renderGroup(ctx, 'SANDBOXED (print guidance, never execute)', sandboxed);

    ctx.stdout('SHELL FEATURES');
    ctx.stdout('  pipes (cmd | cmd), redirects (> >> < 2> 2>> 2>&1), chaining (&& || ;),');
    ctx.stdout("  quoting ('literal' \"expanded\"), $VAR / ${VAR} / $? expansion, globs (* ? [..]),");
    ctx.stdout('  FOO=bar assignments persist per session; # starts a comment.');
    ctx.stdout('');
    ctx.stdout('KEYBOARD');
    ctx.stdout('  Up/Down history · Ctrl+L clear · Ctrl+C interrupt · Cmd/Ctrl+K palette.');
    ctx.stdout('  Mutating commands auto-snapshot (pre_terminal) — restore from the snapshot timeline.');
    return 0;
  },
};
