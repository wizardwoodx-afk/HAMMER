// ============================================================================
// TERMINAL COMMAND ENGINE — sort / uniq (line ordering & dedupe)
// ----------------------------------------------------------------------------
// sort: -r reverse, -n numeric, -u unique, -k N[,M] sort field (whitespace
// fields, 1-based). uniq: -c count prefix, -d duplicates only, -u unique
// only — adjacent-line semantics (pipe through sort first), reading a file
// or piped stdin.
// ============================================================================

import { parseArgs } from '../args';
import { resolvePath } from '../paths';
import { decodeUtf8, looksBinary, splitLines } from '../text';
import type { CommandContext, CommandSpec } from '../types';

// ---------------------------------------------------------------------------
// Shared input collection
// ---------------------------------------------------------------------------

interface CollectedInput {
  readonly lines: string[];
  readonly hadError: boolean;
}

async function collectInput(
  ctx: CommandContext,
  name: string,
  files: readonly string[],
): Promise<CollectedInput | null> {
  if (files.length === 0) {
    if (ctx.stdin === null) {
      ctx.stderr(`${name}: no input (pass files or pipe text in)`);
      return null;
    }
    return { lines: splitLines(ctx.stdin), hadError: false };
  }
  const lines: string[] = [];
  let hadError = false;
  for (const given of files) {
    const abs = resolvePath(ctx.cwd.value, given);
    const res = await ctx.vfs.readNodeBytes(abs);
    if (!res.ok) {
      ctx.stderr(`${name}: cannot read: ${given}: No such file or directory`);
      hadError = true;
      continue;
    }
    if (looksBinary(res.value.bytes)) {
      ctx.stderr(`${name}: ${given}: binary file`);
      hadError = true;
      continue;
    }
    lines.push(...splitLines(decodeUtf8(res.value.bytes)));
  }
  return { lines, hadError };
}

// ---------------------------------------------------------------------------
// sort
// ---------------------------------------------------------------------------

interface SortKey {
  readonly start: number; // 1-based inclusive
  readonly end: number; // 1-based inclusive, -1 = through end of line
}

function parseKeyFlag(raw: string): SortKey | null {
  const match = /^(\d+)(?:,(\d+))?$/.exec(raw);
  if (match === null) return null;
  const start = Number.parseInt(match[1], 10);
  const end = match[2] === undefined ? -1 : Number.parseInt(match[2], 10);
  if (start < 1 || (end !== -1 && end < start)) return null;
  return { start, end };
}

function keyOf(line: string, key: SortKey | null): string {
  if (key === null) return line;
  const fields = line.trimStart().split(/\s+/);
  const from = key.start - 1;
  const to = key.end === -1 ? fields.length : key.end;
  return fields.slice(from, to).join(' ');
}

function numericValue(text: string): number {
  const match = /^\s*-?(?:\d+\.?\d*|\.\d+)/.exec(text);
  if (match === null) return 0;
  const value = Number.parseFloat(match[0]);
  return Number.isFinite(value) ? value : 0;
}

export const sortSpec: CommandSpec = {
  name: 'sort',
  summary: 'Sort lines (-r reverse, -n numeric, -u unique, -k N field)',
  usage: 'sort [-r] [-n] [-u] [-k N[,M]] [file ...]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {
      flags: ['r', 'n', 'u'],
      options: ['k', 't'],
      alias: { reverse: 'r', 'numeric-sort': 'n', unique: 'u', key: 'k' },
    });
    for (const e of parsed.errors) ctx.stderr(`sort: ${e}`);
    if (parsed.errors.length > 0) return 2;
    if (parsed.options.has('t')) {
      ctx.stderr('sort: -t (field separator) is not supported; fields split on whitespace');
      return 2;
    }

    let key: SortKey | null = null;
    if (parsed.options.has('k')) {
      key = parseKeyFlag(parsed.options.get('k') ?? '');
      if (key === null) {
        ctx.stderr(`sort: failed to parse key '${parsed.options.get('k') ?? ''}'`);
        return 2;
      }
    }

    const input = await collectInput(ctx, 'sort', parsed.positional);
    if (input === null) return 2;
    const lines = [...input.lines];

    const numeric = parsed.flags.has('n');
    const compare = (a: string, b: string): number => {
      if (numeric) {
        const delta = numericValue(keyOf(a, key)) - numericValue(keyOf(b, key));
        if (delta !== 0) return delta;
      }
      const ka = keyOf(a, key);
      const kb = keyOf(b, key);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    };
    lines.sort(compare);
    if (parsed.flags.has('r')) lines.reverse();

    if (parsed.flags.has('u')) {
      const unique: string[] = [];
      for (const line of lines) {
        if (unique.length > 0 && compare(unique[unique.length - 1], line) === 0) continue;
        unique.push(line);
      }
      for (const line of unique) ctx.stdout(line);
    } else {
      for (const line of lines) ctx.stdout(line);
    }
    return input.hadError ? 2 : 0;
  },
};

// ---------------------------------------------------------------------------
// uniq
// ---------------------------------------------------------------------------

export const uniqSpec: CommandSpec = {
  name: 'uniq',
  summary: 'Collapse adjacent duplicate lines (-c count, -d duplicates, -u unique)',
  usage: 'uniq [-c] [-d] [-u] [file]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {
      flags: ['c', 'd', 'u'],
      alias: { count: 'c', repeated: 'd', unique: 'u' },
    });
    for (const e of parsed.errors) ctx.stderr(`uniq: ${e}`);
    if (parsed.errors.length > 0) return 1;

    const input = await collectInput(ctx, 'uniq', parsed.positional);
    if (input === null) return 1;

    // Group adjacent identical lines.
    interface Group {
      text: string;
      count: number;
    }
    const groups: Group[] = [];
    for (const line of input.lines) {
      const last = groups[groups.length - 1];
      if (last !== undefined && last.text === line) last.count += 1;
      else groups.push({ text: line, count: 1 });
    }

    for (const group of groups) {
      if (parsed.flags.has('d') && group.count < 2) continue;
      if (parsed.flags.has('u') && group.count > 1) continue;
      if (parsed.flags.has('c')) {
        ctx.stdout(`${String(group.count).padStart(7)} ${group.text}`);
      } else {
        ctx.stdout(group.text);
      }
    }
    return 0;
  },
};
