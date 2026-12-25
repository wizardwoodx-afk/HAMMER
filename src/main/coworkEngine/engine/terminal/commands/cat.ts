// ============================================================================
// TERMINAL COMMAND ENGINE — cat (concatenate files to stdout)
// ----------------------------------------------------------------------------
// Concatenates files in order; detects binary payloads (NUL / invalid UTF-8
// heuristic) and prints a "binary file" note instead of dumping bytes.
// --number numbers every output line; with no operands cat echoes stdin
// (closing the `... | cat` pipeline idiom).
// ============================================================================

import { parseArgs } from '../args';
import { resolvePath } from '../paths';
import { decodeUtf8, looksBinary } from '../text';
import type { CommandSpec } from '../types';

export const catSpec: CommandSpec = {
  name: 'cat',
  summary: 'Concatenate files (or stdin) to stdout; binary payloads get a note',
  usage: 'cat [-n] [--number] [file ...]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, { flags: ['n'], alias: { number: 'n' } });
    for (const e of parsed.errors) ctx.stderr(`cat: ${e}`);
    if (parsed.errors.length > 0) return 1;
    const number = parsed.flags.has('n');

    if (parsed.positional.length === 0) {
      if (ctx.stdin === null) {
        ctx.stderr('cat: no input (pass files or pipe text in)');
        return 1;
      }
      emitLines(ctx, ctx.stdin, number);
      return 0;
    }

    let exitCode = 0;
    for (const given of parsed.positional) {
      const abs = resolvePath(ctx.cwd.value, given);
      const res = await ctx.vfs.readNodeBytes(abs);
      if (!res.ok) {
        ctx.stderr(`cat: ${given}: ${res.error.code === 'NOT_A_DIRECTORY' ? 'No such file or directory' : res.error.message}`);
        exitCode = 1;
        continue;
      }
      if (looksBinary(res.value.bytes)) {
        ctx.stderr(`cat: ${given}: binary file`);
        continue;
      }
      emitLines(ctx, decodeUtf8(res.value.bytes), number);
    }
    return exitCode;
  },
};

function emitLines(ctx: { stdout: (line: string) => void }, text: string, number: boolean): void {
  if (text.length === 0) return;
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  const lines = body.split('\n');
  const width = String(lines.length).length;
  lines.forEach((line, i) => {
    ctx.stdout(number ? `${String(i + 1).padStart(width)}\t${line}` : line);
  });
}
