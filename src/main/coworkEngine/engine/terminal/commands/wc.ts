// ============================================================================
// TERMINAL COMMAND ENGINE — wc (line, word, byte counts)
// ----------------------------------------------------------------------------
// -l lines, -w words, -c bytes (any subset; default all three). Byte counts
// come from the VFS node's byteSize; stdin counts Buffer.byteLength. Multiple
// operands print a 'total' row (coreutils alignment).
// ============================================================================

import { Buffer } from 'node:buffer';

import { parseArgs } from '../args';
import { resolvePath } from '../paths';
import { decodeUtf8, looksBinary, splitLines } from '../text';
import type { CommandSpec } from '../types';

interface Counts {
  lines: number;
  words: number;
  bytes: number;
}

function countText(text: string): { lines: number; words: number } {
  const lines = splitLines(text);
  const words = text.split(/\s+/).filter((w) => w.length > 0).length;
  return { lines: lines.length, words };
}

export const wcSpec: CommandSpec = {
  name: 'wc',
  summary: 'Count lines, words and bytes (-l -w -c; default prints all three)',
  usage: 'wc [-l] [-w] [-c] [file ...]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {
      flags: ['l', 'w', 'c'],
      alias: { lines: 'l', words: 'w', bytes: 'c', chars: 'c' },
    });
    for (const e of parsed.errors) ctx.stderr(`wc: ${e}`);
    if (parsed.errors.length > 0) return 1;

    const wantLines = parsed.flags.has('l');
    const wantWords = parsed.flags.has('w');
    const wantBytes = parsed.flags.has('c');
    const any = wantLines || wantWords || wantBytes;

    interface Row extends Counts {
      readonly label: string;
    }
    const rows: Row[] = [];
    let exitCode = 0;

    if (parsed.positional.length === 0) {
      if (ctx.stdin === null) {
        ctx.stderr('wc: no input (pass files or pipe text in)');
        return 1;
      }
      const text = ctx.stdin;
      const { lines, words } = countText(text);
      rows.push({ lines, words, bytes: Buffer.byteLength(text, 'utf8'), label: '' });
    } else {
      for (const given of parsed.positional) {
        const abs = resolvePath(ctx.cwd.value, given);
        const res = await ctx.vfs.readNodeBytes(abs);
        if (!res.ok) {
          ctx.stderr(`wc: ${given}: No such file or directory`);
          exitCode = 1;
          continue;
        }
        if (looksBinary(res.value.bytes)) {
          // Bytes still count for binary payloads; text counters report 0.
          rows.push({ lines: 0, words: 0, bytes: res.value.node.byteSize, label: given });
          continue;
        }
        const text = decodeUtf8(res.value.bytes);
        const { lines, words } = countText(text);
        rows.push({ lines, words, bytes: res.value.node.byteSize, label: given });
      }
    }

    const columns: Array<'lines' | 'words' | 'bytes'> = [];
    if (wantLines || !any) columns.push('lines');
    if (wantWords || !any) columns.push('words');
    if (wantBytes || !any) columns.push('bytes');

    const widths = columns.map((col) =>
      Math.max(...rows.map((row) => String(row[col]).length), rows.length > 1 ? 5 : 1),
    );
    const total: Counts = rows.reduce(
      (acc, row) => ({
        lines: acc.lines + row.lines,
        words: acc.words + row.words,
        bytes: acc.bytes + row.bytes,
      }),
      { lines: 0, words: 0, bytes: 0 },
    );

    for (const row of rows) {
      const cells = columns.map((col, i) => String(row[col]).padStart(widths[i]));
      ctx.stdout(`${cells.join(' ')}${row.label ? ` ${row.label}` : ''}`.trimEnd());
    }
    if (rows.length > 1) {
      const cells = columns.map((col, i) => String(total[col]).padStart(widths[i]));
      ctx.stdout(`${cells.join(' ')} total`);
    }
    return exitCode;
  },
};
