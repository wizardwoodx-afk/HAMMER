// ============================================================================
// TERMINAL COMMAND ENGINE — head / tail (line windows)
// ----------------------------------------------------------------------------
// head prints the first N lines (default 10), tail the last N. Reads files
// via readNodeBytes + decode (small files fall through the same path — the
// VFS is content-addressed, no streaming needed); with no operands stdin is
// used; multiple files get '==> name <==' headers. Binary payloads get a
// note instead of a byte dump.
// ============================================================================

import { parseArgs } from '../args';
import { resolvePath } from '../paths';
import { decodeUtf8, looksBinary, splitLines } from '../text';
import type { CommandContext, CommandSpec } from '../types';

interface WindowOptions {
  readonly count: number;
  readonly files: readonly string[];
  /** tail -n +K: print from line K (1-based) to the end. */
  readonly fromLine: number | null;
}

function parseWindow(ctx: CommandContext, name: string, defaultCount: number): WindowOptions | null {
  // Legacy attached-count flags (POSIX historic form): head -3 / tail -20.
  const normalizedArgs: string[] = [];
  let legacyCount: number | null = null;
  for (const arg of ctx.args) {
    const legacy = /^-(\d+)$/.exec(arg);
    if (legacy !== null) {
      legacyCount = Number.parseInt(legacy[1], 10);
      continue;
    }
    normalizedArgs.push(arg);
  }
  const parsed = parseArgs(normalizedArgs, {
    flags: ['q', 'v'],
    options: ['n', 'c'],
    alias: { lines: 'n', bytes: 'c', quiet: 'q', silent: 'q' },
  });
  for (const e of parsed.errors) {
    ctx.stderr(`${name}: ${e}`);
  }
  if (parsed.errors.length > 0) return null;

  let count = defaultCount;
  let fromLine: number | null = null;
  if (legacyCount !== null) {
    count = legacyCount;
  }
  if (parsed.options.has('n')) {
    const raw = parsed.options.get('n') ?? '';
    // tail -n +K prints from line K (1-based) through the end.
    if (raw.startsWith('+')) {
      const plus = Number.parseInt(raw.slice(1), 10);
      if (!Number.isFinite(plus) || String(plus) !== raw.slice(1) || plus < 1) {
        ctx.stderr(`${name}: invalid number of lines: '${raw}'`);
        return null;
      }
      fromLine = plus;
    } else {
      const value = Number.parseInt(raw, 10);
      if (!Number.isFinite(value) || String(value) !== raw || value < 0) {
        ctx.stderr(`${name}: invalid number of lines: '${raw}'`);
        return null;
      }
      count = value;
    }
  }
  if (parsed.options.has('c')) {
    ctx.stderr(`${name}: -c (bytes) is not supported; the sandbox terminal is line-oriented`);
    return null;
  }
  return { count, files: parsed.positional, fromLine };
}

async function readLines(
  ctx: CommandContext,
  name: string,
  given: string,
): Promise<string[] | null> {
  const abs = resolvePath(ctx.cwd.value, given);
  const res = await ctx.vfs.readNodeBytes(abs);
  if (!res.ok) {
    ctx.stderr(`${name}: cannot open '${given}' for reading: No such file or directory`);
    return null;
  }
  if (looksBinary(res.value.bytes)) {
    ctx.stderr(`${name}: ${given}: binary file`);
    return null;
  }
  return splitLines(decodeUtf8(res.value.bytes));
}

function printWindow(
  ctx: CommandContext,
  lines: readonly string[],
  mode: 'head' | 'tail',
  count: number,
  fromLine: number | null = null,
): void {
  const window =
    fromLine !== null
      ? lines.slice(fromLine - 1)
      : mode === 'head'
        ? lines.slice(0, count)
        : lines.slice(Math.max(0, lines.length - count));
  for (const line of window) ctx.stdout(line);
}

async function runWindow(ctx: CommandContext, mode: 'head' | 'tail'): Promise<number> {
  const options = parseWindow(ctx, mode, 10);
  if (options === null) return 1;
  const { count, files } = options;

  if (files.length === 0) {
    if (ctx.stdin === null) {
      ctx.stderr(`${mode}: no input (pass files or pipe text in)`);
      return 1;
    }
    printWindow(ctx, splitLines(ctx.stdin), mode, count, options.fromLine);
    return 0;
  }

  let exitCode = 0;
  for (let i = 0; i < files.length; i += 1) {
    const given = files[i];
    if (files.length > 1) {
      if (i > 0) ctx.stdout('');
      ctx.stdout(`==> ${given} <==`);
    }
    const lines = await readLines(ctx, mode, given);
    if (lines === null) {
      exitCode = 1;
      continue;
    }
    printWindow(ctx, lines, mode, count, options.fromLine);
  }
  return exitCode;
}

export const headSpec: CommandSpec = {
  name: 'head',
  summary: 'Print the first lines of files or stdin (default 10)',
  usage: 'head [-n N] [file ...]',
  async execute(ctx) {
    return runWindow(ctx, 'head');
  },
};

export const tailSpec: CommandSpec = {
  name: 'tail',
  summary: 'Print the last lines of files or stdin (default 10)',
  usage: 'tail [-n N] [file ...]',
  async execute(ctx) {
    return runWindow(ctx, 'tail');
  },
};
