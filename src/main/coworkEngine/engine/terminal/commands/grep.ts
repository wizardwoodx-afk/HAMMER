// ============================================================================
// TERMINAL COMMAND ENGINE — grep (pattern search)
// ----------------------------------------------------------------------------
// Flags: -i ignore case, -n line numbers, -v invert, -r recursive directory
// search, -c count only, -F fixed strings, -e PATTERN. Recursive mode reads
// every file via readNodeBytes + decode (binary payloads are skipped).
// Output: 'path:lineno:match' in recursive / multi-file mode, plain lines
// for a single file. Exit codes: 0 match, 1 no match, 2 error (GNU grep).
// ============================================================================

import { parseArgs } from '../args';
import { resolvePath } from '../paths';
import { decodeUtf8, looksBinary, splitLines } from '../text';
import type { CommandContext, CommandSpec } from '../types';

interface SearchTarget {
  readonly given: string;
  readonly abs: string;
  readonly recursivePrefix: boolean;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function collectTargets(
  ctx: CommandContext,
  files: readonly string[],
  recursive: boolean,
): Promise<{ targets: SearchTarget[]; hadError: boolean } | null> {
  const targets: SearchTarget[] = [];
  let hadError = false;

  const addFile = (given: string, abs: string, recursivePrefix: boolean): void => {
    targets.push({ given, abs, recursivePrefix });
  };

  for (const given of files) {
    const abs = resolvePath(ctx.cwd.value, given);
    const stat = await ctx.vfs.statNode(abs);
    if (!stat.ok) {
      ctx.stderr(`grep: ${given}: No such file or directory`);
      hadError = true;
      continue;
    }
    if (stat.value.isDirectory) {
      if (!recursive) {
        ctx.stderr(`grep: ${given}: Is a directory`);
        hadError = true;
        continue;
      }
      const listing = await ctx.vfs.listDirectory(abs, { recursive: true });
      if (!listing.ok) {
        ctx.stderr(`grep: ${given}: ${listing.error.message}`);
        hadError = true;
        continue;
      }
      const fileNodes = listing.value.nodes.filter((n) => !n.isDirectory);
      fileNodes.sort((a, b) => (a.path < b.path ? -1 : 1));
      for (const node of fileNodes) addFile(node.path, node.path, true);
    } else {
      addFile(given, abs, false);
    }
  }
  return { targets, hadError };
}

async function searchTarget(
  ctx: CommandContext,
  target: SearchTarget,
  regex: RegExp,
  invert: boolean,
  numbered: boolean,
  countOnly: boolean,
  withPath: boolean,
): Promise<number> {
  const res = await ctx.vfs.readNodeBytes(target.abs);
  if (!res.ok) {
    ctx.stderr(`grep: ${target.given}: ${res.error.message}`);
    return -1; // I/O error (exit 2)
  }
  if (looksBinary(res.value.bytes)) return 0; // binary payloads are skipped

  const lines = splitLines(decodeUtf8(res.value.bytes));
  let matched = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const hit = regex.test(lines[i]) !== invert;
    if (!hit) continue;
    matched += 1;
    if (countOnly) continue;
    const prefix = withPath ? `${target.given}:` : '';
    const number = numbered ? `${i + 1}:` : '';
    ctx.stdout(`${prefix}${number}${lines[i]}`);
  }
  if (countOnly && matched > 0) {
    ctx.stdout(withPath ? `${target.given}:${matched}` : String(matched));
  }
  return matched;
}

export const grepSpec: CommandSpec = {
  name: 'grep',
  summary: 'Search patterns in files (-i -n -v -r -c -F -e PATTERN)',
  usage: 'grep [-i] [-n] [-v] [-r] [-c] [-F] [-e PATTERN | PATTERN] [file ...]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {
      flags: ['i', 'n', 'v', 'r', 'c', 'F', 'E', 'H', 'h'],
      options: ['e'],
      alias: {
        'ignore-case': 'i',
        'line-number': 'n',
        'invert-match': 'v',
        recursive: 'r',
        count: 'c',
        'fixed-strings': 'F',
        'extended-regexp': 'E',
      },
    });
    for (const e of parsed.errors) ctx.stderr(`grep: ${e}`);
    if (parsed.errors.length > 0) return 2;

    const pattern = parsed.options.has('e') ? parsed.options.get('e') : parsed.positional[0];
    if (pattern === undefined || pattern.length === 0) {
      ctx.stderr('usage: grep [-i] [-n] [-v] [-r] [-c] [-F] [-e PATTERN] [FILE ...]');
      return 2;
    }
    const files = parsed.options.has('e') ? parsed.positional : parsed.positional.slice(1);

    let regex: RegExp;
    try {
      regex = new RegExp(parsed.flags.has('F') ? escapeRegex(pattern) : pattern, parsed.flags.has('i') ? 'i' : '');
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      ctx.stderr(`grep: invalid regular expression: ${message}`);
      return 2;
    }

    const recursive = parsed.flags.has('r');
    const effectiveFiles =
      files.length === 0 && recursive ? ['.'] : files.length === 0 ? [] : files;

    if (effectiveFiles.length === 0) {
      if (ctx.stdin === null) {
        ctx.stderr('grep: no input (pass files or pipe text in)');
        return 2;
      }
      const lines = splitLines(ctx.stdin);
      let matched = 0;
      for (let i = 0; i < lines.length; i += 1) {
        if (regex.test(lines[i]) === parsed.flags.has('v')) continue;
        matched += 1;
        if (!parsed.flags.has('c')) {
          ctx.stdout(parsed.flags.has('n') ? `${i + 1}:${lines[i]}` : lines[i]);
        }
      }
      if (parsed.flags.has('c')) ctx.stdout(String(matched));
      return matched > 0 ? 0 : 1;
    }

    const collected = await collectTargets(ctx, effectiveFiles, recursive);
    if (collected === null) return 2;
    const withPath = recursive || collected.targets.length > 1 || parsed.flags.has('H');

    let anyMatch = false;
    let hadError = collected.hadError;
    for (const target of collected.targets) {
      const matched = await searchTarget(
        ctx,
        target,
        regex,
        parsed.flags.has('v'),
        parsed.flags.has('n'),
        parsed.flags.has('c'),
        withPath,
      );
      if (matched === -1) hadError = true;
      else if (matched > 0) anyMatch = true;
    }
    if (hadError) return 2;
    return anyMatch ? 0 : 1;
  },
};
