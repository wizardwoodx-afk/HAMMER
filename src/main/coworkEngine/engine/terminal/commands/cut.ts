// ============================================================================
// TERMINAL COMMAND ENGINE — cut (field extraction)
// ----------------------------------------------------------------------------
// -d DELIM (default TAB), -f LIST (comma-separated 1-based ranges such as
// 1-3,5, open ranges -3 / 5-). Lines without the delimiter print whole
// (POSIX default); selected fields join with the delimiter.
// ============================================================================

import { parseArgs } from '../args';
import { resolvePath } from '../paths';
import { decodeUtf8, looksBinary, splitLines } from '../text';
import type { CommandSpec } from '../types';

interface FieldRange {
  readonly start: number; // 1-based inclusive
  readonly end: number; // 1-based inclusive, -1 = open
}

function parseFieldList(raw: string): FieldRange[] | null {
  const ranges: FieldRange[] = [];
  for (const part of raw.split(',')) {
    if (part.length === 0) return null;
    const match = /^(\d*)-(\d*)$/.exec(part);
    if (match !== null) {
      const start = match[1] === '' ? 1 : Number.parseInt(match[1], 10);
      const end = match[2] === '' ? -1 : Number.parseInt(match[2], 10);
      if (start < 1 || (end !== -1 && end < start)) return null;
      ranges.push({ start, end });
      continue;
    }
    if (!/^\d+$/.test(part)) return null;
    const value = Number.parseInt(part, 10);
    if (value < 1) return null;
    ranges.push({ start: value, end: value });
  }
  return ranges.length > 0 ? ranges : null;
}

function selectFields(fields: string[], ranges: readonly FieldRange[]): string[] {
  const picked: string[] = [];
  for (const range of ranges) {
    const from = range.start - 1;
    const to = range.end === -1 ? fields.length : range.end;
    for (let i = from; i < to && i < fields.length; i += 1) {
      picked.push(fields[i]);
    }
  }
  return picked;
}

export const cutSpec: CommandSpec = {
  name: 'cut',
  summary: 'Extract delimited fields (-d DELIM -f LIST, e.g. -d, -f1-3,5)',
  usage: 'cut -d DELIM -f LIST [file ...]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {
      flags: ['s'],
      options: ['d', 'f'],
      alias: { delimiter: 'd', fields: 'f' },
    });
    for (const e of parsed.errors) ctx.stderr(`cut: ${e}`);
    if (parsed.errors.length > 0) return 1;

    if (!parsed.options.has('f')) {
      ctx.stderr("cut: you must specify a list of fields (-f)");
      return 1;
    }
    const ranges = parseFieldList(parsed.options.get('f') ?? '');
    if (ranges === null) {
      ctx.stderr(`cut: invalid field range '${parsed.options.get('f') ?? ''}'`);
      return 1;
    }
    const delimRaw = parsed.options.get('d') ?? '\t';
    const delim = delimRaw === '\\t' ? '\t' : delimRaw;
    if (delim.length !== 1) {
      ctx.stderr('cut: the delimiter must be a single character');
      return 1;
    }

    let lines: string[];
    let hadError = false;
    if (parsed.positional.length === 0) {
      if (ctx.stdin === null) {
        ctx.stderr('cut: no input (pass files or pipe text in)');
        return 1;
      }
      lines = splitLines(ctx.stdin);
    } else {
      lines = [];
      for (const given of parsed.positional) {
        const abs = resolvePath(ctx.cwd.value, given);
        const res = await ctx.vfs.readNodeBytes(abs);
        if (!res.ok) {
          ctx.stderr(`cut: ${given}: No such file or directory`);
          hadError = true;
          continue;
        }
        if (looksBinary(res.value.bytes)) {
          ctx.stderr(`cut: ${given}: binary file`);
          hadError = true;
          continue;
        }
        lines.push(...splitLines(decodeUtf8(res.value.bytes)));
      }
    }

    const suppressNoDelim = parsed.flags.has('s');
    for (const line of lines) {
      if (!line.includes(delim)) {
        if (!suppressNoDelim) ctx.stdout(line);
        continue;
      }
      const fields = line.split(delim);
      ctx.stdout(selectFields(fields, ranges).join(delim));
    }
    return hadError ? 1 : 0;
  },
};
