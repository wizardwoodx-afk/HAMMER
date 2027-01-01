// ============================================================================
// MISC UTILITIES — nl, tee, column, seq, basename/dirname, md5sum/sha1sum,
// true/false, man
// ----------------------------------------------------------------------------
// Dense little commands that round out the coreutils surface against the VFS.
// ============================================================================

import { createHash } from 'node:crypto';
import type { CommandContext, CommandSpec } from '../types';
import { resolvePath, dirname, basename } from '../paths';
import { splitLines, decodeUtf8 } from '../text';

// ---------------------------------------------------------------------------
// nl — number lines
// ---------------------------------------------------------------------------

export const nlSpec: CommandSpec = {
  name: 'nl',
  summary: 'Number lines of files or stdin',
  usage: 'nl [-ba] [file ...]',
  async execute(ctx) {
    const body = ctx.args.includes('a') ? 'a' : ctx.args.some((a) => a.startsWith('-') && a.includes('n')) ? 'n' : 't';
    let number = 1;
    const render = (lines: readonly string[]): void => {
      for (const line of lines) {
        const empty = line.trim().length === 0;
        const show = empty && body === 't' ? '     ' : String(number).padStart(6);
        if (!(empty && body === 't')) number += 1;
        ctx.stdout(`${show}\t${line}`);
      }
    };
    const files = ctx.args.filter((a) => !a.startsWith('-'));
    if (files.length === 0) {
      if (ctx.stdin === null) {
        ctx.stderr('nl: no input (pass files or pipe text in)');
        return 1;
      }
      render(splitLines(ctx.stdin));
      return 0;
    }
    let exit = 0;
    for (const given of files) {
      const read = await ctx.vfs.readNodeBytes(resolvePath(ctx.cwd.value, given));
      if (!read.ok) {
        ctx.stderr(`nl: ${given}: No such file or directory`);
        exit = 1;
        continue;
      }
      render(splitLines(decodeUtf8(read.value.bytes)));
    }
    return exit;
  },
};

// ---------------------------------------------------------------------------
// tee — stdout + file fan-out
// ---------------------------------------------------------------------------

export const teeSpec: CommandSpec = {
  name: 'tee',
  summary: 'Copy stdin to stdout and to one or more files',
  usage: 'tee [-a] [file ...]',
  async execute(ctx) {
    if (ctx.stdin === null) {
      ctx.stderr('tee: no input on stdin');
      return 1;
    }
    const append = ctx.args.includes('-a') || ctx.args.includes('--append');
    const files = ctx.args.filter((a) => !a.startsWith('-'));
    const lines = splitLines(ctx.stdin);
    for (const line of lines) ctx.stdout(line);
    let exit = 0;
    for (const given of files) {
      const target = resolvePath(ctx.cwd.value, given);
      let content = ctx.stdin;
      if (append) {
        const existing = await ctx.vfs.readNodeBytes(target);
        if (existing.ok) content = decodeUtf8(existing.value.bytes) + (ctx.stdin ?? '');
      }
      const wrote = await ctx.vfs.writeFile({ path: target, text: content });
      if (!wrote.ok) {
        ctx.stderr(`tee: ${given}: ${wrote.error.message}`);
        exit = 1;
      }
    }
    return exit;
  },
};

// ---------------------------------------------------------------------------
// column -t — tabulate
// ---------------------------------------------------------------------------

export const columnSpec: CommandSpec = {
  name: 'column',
  summary: 'Columnate input into an aligned table (-t)',
  usage: 'column -t [-s SEP] [file ...]',
  async execute(ctx) {
    if (!ctx.args.includes('-t')) {
      ctx.stderr('column: only -t (table mode) is supported in the sandbox');
      return 2;
    }
    const sIndex = ctx.args.indexOf('-s');
    const sep = sIndex !== -1 && ctx.args[sIndex + 1] ? ctx.args[sIndex + 1] : /\s+/;
    let text = ctx.stdin ?? '';
    const files = ctx.args.filter((a) => !a.startsWith('-') && a !== (sIndex !== -1 ? ctx.args[sIndex + 1] : null));
    if (files.length > 0) {
      const read = await ctx.vfs.readNodeBytes(resolvePath(ctx.cwd.value, files[0]));
      if (read.ok) text = decodeUtf8(read.value.bytes);
    }
    const rows = splitLines(text)
      .filter((l) => l.length > 0)
      .map((line) => (typeof sep === 'string' ? line.split(sep) : line.trim().split(/\s+/)));
    if (rows.length === 0) return 0;
    const colCount = Math.max(...rows.map((r) => r.length));
    const widths = new Array<number>(colCount).fill(0);
    for (const row of rows) {
      row.forEach((cell, i) => {
        widths[i] = Math.max(widths[i], cell.length);
      });
    }
    for (const row of rows) {
      ctx.stdout(row.map((cell, i) => (i === colCount - 1 ? cell : cell.padEnd(widths[i] + 2))).join('').trimEnd());
    }
    return 0;
  },
};

// ---------------------------------------------------------------------------
// seq — sequences
// ---------------------------------------------------------------------------

export const seqSpec: CommandSpec = {
  name: 'seq',
  summary: 'Print a sequence of numbers',
  usage: 'seq [first [incr]] last',
  async execute(ctx) {
    const nums = ctx.args.filter((a) => !a.startsWith('-')).map((v) => Number.parseFloat(v));
    if (nums.some((n) => !Number.isFinite(n)) || nums.length === 0 || nums.length > 3) {
      ctx.stderr('seq: usage: seq [first [incr]] last');
      return 2;
    }
    const last = nums[nums.length - 1];
    const first = nums.length >= 2 ? nums[0] : 1;
    const incr = nums.length === 3 ? nums[1] : 1;
    if (incr === 0) {
      ctx.stderr('seq: increment must not be zero');
      return 1;
    }
    const format = (n: number): string => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(6))));
    let guard = 0;
    if (incr > 0) {
      for (let v = first; v <= last + 1e-9 && guard < 100_000; v += incr, guard += 1) ctx.stdout(format(v));
    } else {
      for (let v = first; v >= last - 1e-9 && guard < 100_000; v += incr, guard += 1) ctx.stdout(format(v));
    }
    return 0;
  },
};

// ---------------------------------------------------------------------------
// basename / dirname
// ---------------------------------------------------------------------------

export const basenameSpec: CommandSpec = {
  name: 'basename',
  summary: 'Print the final path component',
  usage: 'basename PATH [SUFFIX]',
  async execute(ctx) {
    const positional = ctx.args.filter((a) => !a.startsWith('-'));
    if (positional.length === 0) {
      ctx.stderr('basename: missing operand');
      return 2;
    }
    let name = basename(resolvePath(ctx.cwd.value, positional[0]));
    if (positional[1] && name.endsWith(positional[1])) name = name.slice(0, -positional[1].length);
    ctx.stdout(name);
    return 0;
  },
};

export const dirnameSpec: CommandSpec = {
  name: 'dirname',
  summary: 'Print the path minus its final component',
  usage: 'dirname PATH',
  async execute(ctx) {
    const positional = ctx.args.filter((a) => !a.startsWith('-'));
    if (positional.length === 0) {
      ctx.stderr('dirname: missing operand');
      return 2;
    }
    ctx.stdout(dirname(resolvePath(ctx.cwd.value, positional[0])));
    return 0;
  },
};

// ---------------------------------------------------------------------------
// md5sum / sha1sum
// ---------------------------------------------------------------------------

async function digestCommand(ctx: CommandContext, algorithm: 'md5' | 'sha1', label: string): Promise<number> {
  const files = ctx.args.filter((a) => !a.startsWith('-'));
  if (files.length === 0) {
    if (ctx.stdin === null) {
      ctx.stderr(`${label}: no input (pass files or pipe text in)`);
      return 1;
    }
    const hash = createHash(algorithm).update(ctx.stdin, 'utf8').digest('hex');
    ctx.stdout(`${hash}  -`);
    return 0;
  }
  let exit = 0;
  for (const given of files) {
    const read = await ctx.vfs.readNodeBytes(resolvePath(ctx.cwd.value, given));
    if (!read.ok) {
      ctx.stderr(`${label}: ${given}: No such file or directory`);
      exit = 1;
      continue;
    }
    const hash = createHash(algorithm).update(read.value.bytes).digest('hex');
    ctx.stdout(`${hash}  ${given}`);
  }
  return exit;
}

export const md5sumSpec: CommandSpec = {
  name: 'md5sum',
  summary: 'Compute MD5 digests of files or stdin',
  usage: 'md5sum [file ...]',
  async execute(ctx) {
    return digestCommand(ctx, 'md5', 'md5sum');
  },
};

export const sha1sumSpec: CommandSpec = {
  name: 'sha1sum',
  summary: 'Compute SHA-1 digests of files or stdin',
  usage: 'sha1sum [file ...]',
  async execute(ctx) {
    return digestCommand(ctx, 'sha1', 'sha1sum');
  },
};

// ---------------------------------------------------------------------------
// true / false
// ---------------------------------------------------------------------------

export const trueSpec: CommandSpec = {
  name: 'true',
  summary: 'Exit with status 0',
  usage: 'true',
  async execute() {
    return 0;
  },
};

export const falseSpec: CommandSpec = {
  name: 'false',
  summary: 'Exit with status 1',
  usage: 'false',
  async execute() {
    return 1;
  },
};

// ---------------------------------------------------------------------------
// man — registry-driven manual pages
// ---------------------------------------------------------------------------

const MAN_NOTES: Record<string, string[]> = {
  awk: [
    'AWK (cowork-sh subset) — pattern scanning and processing language.',
    'Supported: BEGIN/END blocks, /regex/ patterns, $N fields, NF/NR/FS/OFS,',
    'user variables, arithmetic, string concat, if/else, while, for,',
    'print/printf (%s %d %f %x), length/substr/index/split/tolower/toupper/',
    'sub/gsub/match. Budget: 50k input lines, 5s runtime. No system()/pipes.',
  ],
  jq: [
    'JQ (cowork-sh subset) — JSON filter language.',
    'Supported: field paths, .[], .[N], slices, pipes, comma, // alternative,',
    'object/array construction, arithmetic, comparisons, and/or/not,',
    'length/keys/values/type, select(), map(), if/then/elif/else/end,',
    'string interpolation \\(...), -r/-c/-n, --arg. Errors carry positions.',
  ],
  tar: [
    'TAR — ustar archives over the VFS.',
    'Create: tar -c -f out.tar DIR...; List: tar -t -f out.tar;',
    'Extract: tar -x -f out.tar. -z is unsupported (plain ustar only).',
    'Extraction restores directories and files with pre-mutation snapshots.',
  ],
  zip: ['ZIP — stored-method archives. Create: zip out.zip PATH...; List: zip -l out.zip.'],
  unzip: ['UNZIP — extract a stored-method ZIP into the current tree (snapshot-guarded).'],
};

export const manSpec: CommandSpec = {
  name: 'man',
  summary: 'Show the manual page for a command',
  usage: 'man COMMAND',
  async execute(ctx) {
    const name = ctx.args.find((a) => !a.startsWith('-'));
    if (!name) {
      ctx.stderr('man: what manual page do you want?');
      return 2;
    }
    const notes = MAN_NOTES[name];
    if (notes) {
      ctx.stdout(`${name.toUpperCase()}(1)`);
      ctx.stdout('');
      for (const line of notes) ctx.stdout(`  ${line}`);
      return 0;
    }
    const spec = ctx.registry.get(name);
    if (spec) {
      ctx.stdout(`${name.toUpperCase()}(1)`);
      ctx.stdout('');
      ctx.stdout(`  NAME    ${spec.name} — ${spec.summary}`);
      ctx.stdout(`  USAGE   ${spec.usage}`);
      return 0;
    }
    ctx.stderr(`man: no manual entry for ${name}`);
    return 1;
  },
};
