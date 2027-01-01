// ============================================================================
// TERMINAL COMMAND ENGINE — sha256sum / base64 (content digests & codec)
// ----------------------------------------------------------------------------
// sha256sum hashes file bytes (node:crypto) in coreutils format
// '<hex>  <name>'; base64 encodes (wrapped at 76 columns) or decodes (-d)
// file or stdin bytes. Both read through readNodeBytes — no host FS access.
// ============================================================================

import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';

import { parseArgs } from '../args';
import { resolvePath } from '../paths';
import { decodeUtf8 } from '../text';
import type { CommandContext, CommandSpec } from '../types';

async function readOperandBytes(
  ctx: CommandContext,
  given: string,
): Promise<Uint8Array | null> {
  const abs = resolvePath(ctx.cwd.value, given);
  const res = await ctx.vfs.readNodeBytes(abs);
  if (!res.ok) return null;
  return res.value.bytes;
}

function stdinBytes(ctx: CommandContext): Uint8Array | null {
  if (ctx.stdin === null) return null;
  return new TextEncoder().encode(ctx.stdin);
}

export const sha256sumSpec: CommandSpec = {
  name: 'sha256sum',
  summary: 'Compute SHA-256 digests of files (or stdin) in coreutils format',
  usage: 'sha256sum [file ...]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, { flags: ['b'], alias: { binary: 'b' } });
    for (const e of parsed.errors) ctx.stderr(`sha256sum: ${e}`);
    if (parsed.errors.length > 0) return 1;

    if (parsed.positional.length === 0) {
      const bytes = stdinBytes(ctx);
      if (bytes === null) {
        ctx.stderr('sha256sum: no input (pass files or pipe text in)');
        return 1;
      }
      ctx.stdout(`${createHash('sha256').update(bytes).digest('hex')}  -`);
      return 0;
    }

    let exitCode = 0;
    for (const given of parsed.positional) {
      const bytes = await readOperandBytes(ctx, given);
      if (bytes === null) {
        ctx.stderr(`sha256sum: ${given}: No such file or directory`);
        exitCode = 1;
        continue;
      }
      ctx.stdout(`${createHash('sha256').update(bytes).digest('hex')}  ${given}`);
    }
    return exitCode;
  },
};

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function wrap76(text: string): string[] {
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += 76) {
    lines.push(text.slice(i, i + 76));
  }
  return lines.length > 0 ? lines : [''];
}

export const base64Spec: CommandSpec = {
  name: 'base64',
  summary: 'Base64-encode (default) or decode (-d) files or stdin',
  usage: 'base64 [-d] [file]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {
      flags: ['d'],
      alias: { decode: 'd' },
    });
    for (const e of parsed.errors) ctx.stderr(`base64: ${e}`);
    if (parsed.errors.length > 0) return 1;

    let bytes: Uint8Array | null;
    let label: string | null;
    if (parsed.positional.length === 0) {
      bytes = stdinBytes(ctx);
    } else {
      label = parsed.positional[0];
      bytes = await readOperandBytes(ctx, label);
      if (bytes === null) {
        ctx.stderr(`base64: ${label}: No such file or directory`);
        return 1;
      }
    }
    if (bytes === null) {
      ctx.stderr('base64: no input (pass a file or pipe text in)');
      return 1;
    }

    if (parsed.flags.has('d')) {
      const compact = decodeUtf8(bytes).replace(/\s+/g, '');
      if (compact.length % 4 !== 0 || !BASE64_RE.test(compact)) {
        ctx.stderr('base64: invalid input');
        return 1;
      }
      const decoded = Buffer.from(compact, 'base64');
      const text = new TextDecoder('utf-8').decode(decoded);
      for (const line of text.split('\n')) ctx.stdout(line);
      return 0;
    }

    const encoded = Buffer.from(bytes).toString('base64');
    for (const line of wrap76(encoded)) ctx.stdout(line);
    return 0;
  },
};
