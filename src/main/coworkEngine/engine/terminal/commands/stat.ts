// ============================================================================
// TERMINAL COMMAND ENGINE — stat / file (node inspection)
// ----------------------------------------------------------------------------
// stat prints VFS node metadata plus the persisted classification (mime,
// semantic category, language, risk, sha256). file prints a human one-liner
// derived from the classification report ("CSV text data, 14 rows,
// delimited by ','"), falling back to the mime type.
// ============================================================================

import type { ClassificationReport, VfsNodeSummary } from '../types';

import { parseArgs } from '../args';
import { resolvePath } from '../paths';
import { formatIsoMs } from '../text';
import type { CommandSpec } from '../types';

function modeString(node: VfsNodeSummary): string {
  return node.isDirectory ? 'drwxr-xr-x' : '-rw-r--r--';
}

async function renderStat(
  ctx: Parameters<CommandSpec['execute']>[0],
  given: string,
): Promise<boolean> {
  const abs = resolvePath(ctx.cwd.value, given);
  const stat = await ctx.vfs.statNode(abs);
  if (!stat.ok) {
    ctx.stderr(`stat: cannot statx '${given}': No such file or directory`);
    return false;
  }
  const node = stat.value;
  let report: ClassificationReport | null = null;
  if (!node.isDirectory) {
    const read = await ctx.vfs.readFile(abs);
    if (read.ok) report = read.value.classification;
  }

  ctx.stdout(`  File: ${given}`);
  ctx.stdout(`  Size: ${node.byteSize}\tType: ${node.isDirectory ? 'directory' : 'regular file'}`);
  ctx.stdout(`  Mode: ${modeString(node)}\tOrigin: ${node.origin}`);
  ctx.stdout(`Modify: ${formatIsoMs(node.updatedAt)}`);
  if (report !== null) {
    ctx.stdout(`  Mime: ${report.identity.mimeType} (${report.identity.mimeSource})`);
    ctx.stdout(`  Classification: ${report.semantics.category} — ${report.identity.description}`);
    if (report.code !== null) ctx.stdout(`  Language: ${report.code.languageLabel}`);
    ctx.stdout(`  Risk: ${report.risk.score}/100 (${report.risk.band})`);
    ctx.stdout(`  SHA-256: ${report.hashes.sha256}`);
  }
  return true;
}

export const statSpec: CommandSpec = {
  name: 'stat',
  summary: 'Show node metadata and persisted classification (mime, risk, sha256)',
  usage: 'stat file ...',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, { flags: ['L'] });
    for (const e of parsed.errors) ctx.stderr(`stat: ${e}`);
    if (parsed.errors.length > 0) return 1;
    if (parsed.positional.length === 0) {
      ctx.stderr('stat: missing operand');
      return 1;
    }
    let exitCode = 0;
    for (const given of parsed.positional) {
      const ok = await renderStat(ctx, given);
      if (!ok) exitCode = 1;
    }
    return exitCode;
  },
};

/** Builds the file(1)-style one-liner from a classification report. */
function fileOneLiner(report: ClassificationReport): string {
  let line = report.identity.description;
  if (report.data !== null && report.data.recordCount > 0) {
    line += `, ${report.data.recordCount} rows`;
    if (report.data.delimiter !== null) line += `, delimited by '${report.data.delimiter}'`;
  }
  if (report.code !== null) {
    line += `, ${report.code.languageLabel} source, ${report.code.lines.total} lines`;
  } else if (report.text !== null && report.data === null) {
    line += `, ${report.text.lineCount} lines`;
  }
  if (report.risk.isLikelySecretsFile) line += ' (secrets detected)';
  return line;
}

export const fileSpec: CommandSpec = {
  name: 'file',
  summary: 'Print a human one-liner per file from its classification',
  usage: 'file file ...',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, { flags: ['b'] });
    for (const e of parsed.errors) ctx.stderr(`file: ${e}`);
    if (parsed.errors.length > 0) return 1;
    if (parsed.positional.length === 0) {
      ctx.stderr('file: missing operand');
      return 1;
    }

    let exitCode = 0;
    const brief = parsed.flags.has('b');
    for (const given of parsed.positional) {
      const abs = resolvePath(ctx.cwd.value, given);
      const stat = await ctx.vfs.statNode(abs);
      if (!stat.ok) {
        ctx.stderr(`file: cannot open '${given}' (No such file or directory)`);
        exitCode = 1;
        continue;
      }
      if (stat.value.isDirectory) {
        ctx.stdout(`${brief ? '' : `${given}: `}directory`);
        continue;
      }
      const read = await ctx.vfs.readFile(abs);
      const report = read.ok ? read.value.classification : null;
      const description =
        report !== null ? fileOneLiner(report) : (stat.value.mimeType ?? 'data');
      ctx.stdout(`${brief ? '' : `${given}: `}${description}`);
    }
    return exitCode;
  },
};
